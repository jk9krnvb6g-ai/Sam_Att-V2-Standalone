[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$WorkspaceRoot,
    [Parameter(Mandatory = $true)][string]$RunnerTempDir,
    [Parameter(Mandatory = $true)][string]$SelfContainedZipPath,
    [int]$TestHttpsPort = 14101,
    [string]$TestServiceName = "SamAttV2CiLive",
    [string]$TestLegacyServiceName = "SamAttV2CiLegacy"
)

$ErrorActionPreference = "Stop"

$resolvedWorkspace = [System.IO.Path]::GetFullPath($WorkspaceRoot).TrimEnd('\', '/')
$resolvedZip = [System.IO.Path]::GetFullPath($SelfContainedZipPath)
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

$bootstrapPath = Join-Path $resolvedWorkspace "scripts\BootstrapRuntime.ps1"
$rootResolverPath = Join-Path $resolvedWorkspace "scripts\RootResolver.ps1"
. $bootstrapPath
. $rootResolverPath

if (-not (Test-Path -LiteralPath $resolvedZip -PathType Leaf)) {
    throw "LIVE_CI_ZIP_MISSING: Self-contained ZIP not found at '$resolvedZip'."
}

function Assert-LiveCondition {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) {
        throw "LIVE_CI_ASSERTION_FAILED: $Message"
    }
}

function Invoke-LiveNegativeExpectFail {
    param(
        [string]$TestId,
        [string]$ExpectedPattern,
        [scriptblock]$Action
    )
    $failed = $false
    $errMsg = ""
    try {
        & $Action
    } catch {
        $failed = $true
        $errMsg = $_.Exception.Message
    }
    if (-not $failed) {
        throw "LIVE_CI_NEGATIVE_UNEXPECTED_PASS ($TestId): Expected failure matching '$ExpectedPattern' but command succeeded."
    }
    if ((-not [string]::IsNullOrWhiteSpace($ExpectedPattern)) -and ($errMsg -notmatch $ExpectedPattern)) {
        throw "LIVE_CI_NEGATIVE_WRONG_ERROR ($TestId): Expected error matching '$ExpectedPattern', got '$errMsg'."
    }
    Write-Host "[PASS] $TestId rejected safely: $errMsg" -ForegroundColor Green
}

function Format-CiWindowsArgument {
    param([AllowEmptyString()][string]$Arg)
    if ($null -eq $Arg -or $Arg.Length -eq 0) {
        return '""'
    }
    if ($Arg -notmatch '[\s"]') {
        return $Arg
    }
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append('"')
    $backslashes = 0
    for ($i = 0; $i -lt $Arg.Length; $i++) {
        $ch = $Arg[$i]
        if ($ch -eq '\') {
            $backslashes++
        } elseif ($ch -eq '"') {
            if ($backslashes -gt 0) {
                [void]$sb.Append('\', ($backslashes * 2))
                $backslashes = 0
            }
            [void]$sb.Append('\"')
        } else {
            if ($backslashes -gt 0) {
                [void]$sb.Append('\', $backslashes)
                $backslashes = 0
            }
            [void]$sb.Append($ch)
        }
    }
    if ($backslashes -gt 0) {
        [void]$sb.Append('\', ($backslashes * 2))
    }
    [void]$sb.Append('"')
    return $sb.ToString()
}

function Invoke-CiNativeProcessSafe {
    param(
        [Parameter(Mandatory = $true)][string]$Executable,
        [string[]]$Arguments = @(),
        [string]$WorkingDirectory = "",
        [string]$FailureCode = "LIVE_CI_CERT_GEN_FAILED"
    )
    if ([string]::IsNullOrWhiteSpace($Executable) -or (-not [System.IO.Path]::IsPathRooted($Executable))) {
        throw "${FailureCode}: Executable must be an absolute path, got '$Executable'."
    }
    $resolvedExe = [System.IO.Path]::GetFullPath($Executable)
    if (-not (Test-Path -LiteralPath $resolvedExe -PathType Leaf)) {
        throw "${FailureCode}: Executable not found at '$resolvedExe'."
    }
    $resolvedWorkDir = if ([string]::IsNullOrWhiteSpace($WorkingDirectory)) {
        Split-Path -Parent $resolvedExe
    } else {
        [System.IO.Path]::GetFullPath($WorkingDirectory)
    }
    if (-not (Test-Path -LiteralPath $resolvedWorkDir -PathType Container)) {
        throw "${FailureCode}: Working directory not found at '$resolvedWorkDir'."
    }

    $quotedArgs = (@($Arguments) | ForEach-Object { Format-CiWindowsArgument -Arg ([string]$_) }) -join ' '
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $resolvedExe
    $psi.Arguments = $quotedArgs
    $psi.WorkingDirectory = $resolvedWorkDir
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    try {
        if (-not $proc.Start()) {
            throw "${FailureCode}: Failed to launch native process '$resolvedExe'."
        }
        $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
        $stderrTask = $proc.StandardError.ReadToEndAsync()
        $proc.WaitForExit()
        $stdoutText = $stdoutTask.GetAwaiter().GetResult()
        $stderrText = $stderrTask.GetAwaiter().GetResult()
        $exitCode = [int]$proc.ExitCode
        $global:LASTEXITCODE = $exitCode
        return [PSCustomObject]@{
            ExitCode = $exitCode
            StdOut   = $stdoutText
            StdErr   = $stderrText
        }
    } finally {
        $proc.Dispose()
    }
}

function Protect-CiDiagnosticOutput {
    param([AllowEmptyString()][string]$Text)
    if ([string]::IsNullOrWhiteSpace($Text)) { return "" }
    $clean = [System.Text.RegularExpressions.Regex]::Replace(
        $Text,
        '-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----',
        '[REDACTED_PRIVATE_KEY]'
    )
    if (Get-Command Protect-SamAttLogText -CommandType Function -ErrorAction SilentlyContinue) {
        $clean = Protect-SamAttLogText -Text $clean
    }
    return $clean.Trim()
}

function Test-CiTlsFixtureWithPrivateNode {
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [Parameter(Mandatory = $true)][string]$CertPath,
        [Parameter(Mandatory = $true)][string]$KeyPath,
        [string]$TempDir = ""
    )
    if ([string]::IsNullOrWhiteSpace($NodeExe) -or (-not [System.IO.Path]::IsPathRooted($NodeExe)) -or (-not (Test-Path -LiteralPath $NodeExe -PathType Leaf))) {
        throw "LIVE_CI_CERT_GEN_FAILED: Absolute private Node.js executable not found at '$NodeExe'."
    }
    if ([string]::IsNullOrWhiteSpace($CertPath) -or (-not (Test-Path -LiteralPath $CertPath -PathType Leaf))) {
        throw "LIVE_CI_CERT_GEN_FAILED: Generated certificate file missing at '$CertPath'."
    }
    if ([string]::IsNullOrWhiteSpace($KeyPath) -or (-not (Test-Path -LiteralPath $KeyPath -PathType Leaf))) {
        throw "LIVE_CI_CERT_GEN_FAILED: Generated private key file missing at '$KeyPath'."
    }
    $certLen = (Get-Item -LiteralPath $CertPath).Length
    $keyLen = (Get-Item -LiteralPath $KeyPath).Length
    if ($certLen -le 0 -or $keyLen -le 0) {
        throw "LIVE_CI_CERT_GEN_FAILED: Generated TLS fixture is empty (certBytes=$certLen, keyBytes=$keyLen)."
    }

    $effectiveTempDir = if (-not [string]::IsNullOrWhiteSpace($TempDir)) { $TempDir } else { [System.IO.Path]::GetTempPath() }
    if (-not (Test-Path -LiteralPath $effectiveTempDir -PathType Container)) {
        New-Item -ItemType Directory -Path $effectiveTempDir -Force | Out-Null
    }
    $verifyScriptPath = Join-Path $effectiveTempDir ("sam_att_ci_certverify_" + [Guid]::NewGuid().ToString("N") + ".js")
    $verifyJs = @'
'use strict';
const fs = require('fs');
const crypto = require('crypto');
const tls = require('tls');

const [certPath, keyPath] = process.argv.slice(2);
if (!certPath || !keyPath) {
  console.error('MISSING_VERIFY_ARGUMENTS');
  process.exit(2);
}

const certPem = fs.readFileSync(certPath, 'utf8');
const keyPem = fs.readFileSync(keyPath, 'utf8');
if (!certPem.trim() || !keyPem.trim()) {
  console.error('EMPTY_TLS_FIXTURE_CONTENT');
  process.exit(3);
}

const x509 = new crypto.X509Certificate(certPem);
const privateKey = crypto.createPrivateKey(keyPem);
if (!x509.checkPrivateKey(privateKey)) {
  console.error('CERT_PRIVATE_KEY_MISMATCH');
  process.exit(4);
}

const subject = String(x509.subject || '');
if (!/(?:^|[\r\n,])\s*CN\s*=\s*localhost\b/i.test(subject)) {
  console.error('CERT_SUBJECT_NOT_LOCALHOST:' + subject);
  process.exit(5);
}

const nowMs = Date.now();
const validFromMs = Date.parse(x509.validFrom);
const validToMs = Date.parse(x509.validTo);
if (!Number.isFinite(validFromMs) || !Number.isFinite(validToMs) || nowMs < validFromMs || nowMs >= validToMs) {
  console.error('CERT_VALIDITY_WINDOW_INVALID:' + x509.validFrom + '..' + x509.validTo);
  process.exit(6);
}

tls.createSecureContext({ cert: certPem, key: keyPem });
console.log('TLS_FIXTURE_VERIFIED|' + subject.replace(/\r?\n/g, ',') + '|' + x509.validFrom + '|' + x509.validTo);
'@

    try {
        [System.IO.File]::WriteAllText($verifyScriptPath, ($verifyJs.Replace("`r`n", "`n") + "`n"), $utf8NoBom)
        $res = Invoke-CiNativeProcessSafe -Executable $NodeExe -Arguments @($verifyScriptPath, [System.IO.Path]::GetFullPath($CertPath), [System.IO.Path]::GetFullPath($KeyPath)) -WorkingDirectory $effectiveTempDir -FailureCode "LIVE_CI_CERT_GEN_FAILED"
        if ($res.ExitCode -ne 0 -or ($res.StdOut -notmatch 'TLS_FIXTURE_VERIFIED\|')) {
            $safeOut = Protect-CiDiagnosticOutput -Text $res.StdOut
            $safeErr = Protect-CiDiagnosticOutput -Text $res.StdErr
            throw "LIVE_CI_CERT_GEN_FAILED: TLS fixture validation failed (Exit=$($res.ExitCode)). StdOut=$safeOut StdErr=$safeErr"
        }
    } finally {
        if (Test-Path -LiteralPath $verifyScriptPath -PathType Leaf) {
            Remove-Item -LiteralPath $verifyScriptPath -Force -ErrorAction SilentlyContinue
        }
    }
}

function New-CiSelfSignedCertViaNode {
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [Parameter(Mandatory = $true)][string]$CertPath,
        [Parameter(Mandatory = $true)][string]$KeyPath,
        [string]$TempDir = ""
    )
    if ([string]::IsNullOrWhiteSpace($NodeExe) -or (-not [System.IO.Path]::IsPathRooted($NodeExe)) -or (-not (Test-Path -LiteralPath $NodeExe -PathType Leaf))) {
        throw "LIVE_CI_CERT_GEN_FAILED: Absolute private Node.js executable not found at '$NodeExe'."
    }
    if ([string]::IsNullOrWhiteSpace($CertPath) -or [string]::IsNullOrWhiteSpace($KeyPath)) {
        throw "LIVE_CI_CERT_GEN_FAILED: Certificate path and private key path are required."
    }

    $resolvedNodeExe = [System.IO.Path]::GetFullPath($NodeExe)
    $resolvedCertPath = [System.IO.Path]::GetFullPath($CertPath)
    $resolvedKeyPath = [System.IO.Path]::GetFullPath($KeyPath)
    $certParent = Split-Path -Parent $resolvedCertPath
    $keyParent = Split-Path -Parent $resolvedKeyPath
    if (-not (Test-Path -LiteralPath $certParent -PathType Container)) {
        throw "LIVE_CI_CERT_GEN_FAILED: Certificate output directory not found at '$certParent'."
    }
    if (-not (Test-Path -LiteralPath $keyParent -PathType Container)) {
        throw "LIVE_CI_CERT_GEN_FAILED: Private key output directory not found at '$keyParent'."
    }

    $effectiveTempDir = if (-not [string]::IsNullOrWhiteSpace($TempDir)) { $TempDir } else { [System.IO.Path]::GetTempPath() }
    if (-not (Test-Path -LiteralPath $effectiveTempDir -PathType Container)) {
        New-Item -ItemType Directory -Path $effectiveTempDir -Force | Out-Null
    }

    $certExistedBefore = Test-Path -LiteralPath $resolvedCertPath -PathType Leaf
    $keyExistedBefore = Test-Path -LiteralPath $resolvedKeyPath -PathType Leaf
    $tempScriptPath = Join-Path $effectiveTempDir ("sam_att_ci_certgen_" + [Guid]::NewGuid().ToString("N") + ".js")
    $succeeded = $false

    $certScript = @'
'use strict';
const fs = require('fs');
const crypto = require('crypto');

const [certP, keyP] = process.argv.slice(2);
if (!certP || !keyP) {
  console.error('MISSING_CERT_OR_KEY_PATH');
  process.exit(2);
}

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'der' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
});
fs.writeFileSync(keyP, privateKey, 'utf8');

const encLen = (n) => (n < 128 ? Buffer.from([n]) : (n <= 255 ? Buffer.from([0x81, n]) : Buffer.from([0x82, (n >> 8) & 255, n & 255])));
const tag = (t, b) => Buffer.concat([Buffer.from([t]), encLen(b.length), b]);
const seq = (a) => tag(0x30, Buffer.concat(a));
const set = (a) => tag(0x31, Buffer.concat(a));
const intB = (b) => {
  let s = b;
  while (s.length > 1 && s[0] === 0 && (s[1] & 0x80) === 0) s = s.subarray(1);
  if (s[0] & 0x80) s = Buffer.concat([Buffer.from([0]), s]);
  return tag(0x02, s);
};
const oid = (a) => tag(0x06, Buffer.from(a));
const utf = (s) => tag(0x0c, Buffer.from(s, 'utf8'));
const utc = (d) => tag(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z', 'ascii'));

const serial = crypto.randomBytes(8);
serial[0] = (serial[0] & 0x7f) | 0x01;
const alg = seq([oid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]), tag(0x05, Buffer.alloc(0))]);
const name = seq([set([seq([oid([0x55, 0x04, 0x03]), utf('localhost')])])]);
const now = new Date(Date.now() - 300000);
const later = new Date(Date.now() + 86400000 * 365);
const tbs = seq([
  tag(0xa0, intB(Buffer.from([2]))),
  intB(serial),
  alg,
  name,
  seq([utc(now), utc(later)]),
  name,
  publicKey
]);
const sig = crypto.sign('sha256', tbs, privateKey);
const der = seq([tbs, alg, tag(0x03, Buffer.concat([Buffer.from([0]), sig]))]);
const pem = '-----BEGIN CERTIFICATE-----\n' + der.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END CERTIFICATE-----\n';
fs.writeFileSync(certP, pem, 'utf8');
console.log('CERT_GENERATED_OK');
'@

    try {
        [System.IO.File]::WriteAllText($tempScriptPath, ($certScript.Replace("`r`n", "`n") + "`n"), $utf8NoBom)
        $res = Invoke-CiNativeProcessSafe -Executable $resolvedNodeExe -Arguments @($tempScriptPath, $resolvedCertPath, $resolvedKeyPath) -WorkingDirectory $effectiveTempDir -FailureCode "LIVE_CI_CERT_GEN_FAILED"
        if ($res.ExitCode -ne 0) {
            $safeOut = Protect-CiDiagnosticOutput -Text $res.StdOut
            $safeErr = Protect-CiDiagnosticOutput -Text $res.StdErr
            throw "LIVE_CI_CERT_GEN_FAILED: Private Node.js certificate generator exited with code $($res.ExitCode). StdOut=$safeOut StdErr=$safeErr"
        }
        Test-CiTlsFixtureWithPrivateNode -NodeExe $resolvedNodeExe -CertPath $resolvedCertPath -KeyPath $resolvedKeyPath -TempDir $effectiveTempDir
        $succeeded = $true
    } finally {
        if (Test-Path -LiteralPath $tempScriptPath -PathType Leaf) {
            Remove-Item -LiteralPath $tempScriptPath -Force -ErrorAction SilentlyContinue
        }
        if (-not $succeeded) {
            if ((-not $certExistedBefore) -and (Test-Path -LiteralPath $resolvedCertPath -PathType Leaf)) {
                Remove-Item -LiteralPath $resolvedCertPath -Force -ErrorAction SilentlyContinue
            }
            if ((-not $keyExistedBefore) -and (Test-Path -LiteralPath $resolvedKeyPath -PathType Leaf)) {
                Remove-Item -LiteralPath $resolvedKeyPath -Force -ErrorAction SilentlyContinue
            }
        }
    }
}

Write-Host "=== SAM-DEV V1.4 Live Windows Lifecycle & Negative Test Suite ===" -ForegroundColor Cyan

$ciLiveRoot = Join-Path $RunnerTempDir ("samdev_v14_live_" + [Guid]::NewGuid().ToString("N"))
$spaceAppRoot = Join-Path $ciLiveRoot "Hospital Apps\Sam Att Live Test"
$legacyRoot = Join-Path $ciLiveRoot "Legacy MultiRoot\Sam_Att"
$migratedRoot = Join-Path $ciLiveRoot "Unified Target\Sam Att Migrated"
$inPlaceRoot = Join-Path $ciLiveRoot "InPlace Target\Sam Att InPlace"
$masterRoot = Join-Path $ciLiveRoot "Master Target\Sam Att Master"

$tcpBlocker = $null
try {
    New-Item -ItemType Directory -Path $ciLiveRoot -Force | Out-Null

    # -------------------------------------------------------------------------
    # LIVE-01: Verify Self-Contained ZIP Contents & ScannerSyncCli.exe SHA-256
    # -------------------------------------------------------------------------
    $zipSec = Assert-SamAttZipEntriesSafe -ZipPath $resolvedZip -FailureCode "LIVE01_ZIP_SAFE"
    Assert-LiveCondition ($zipSec.FileCount -gt 50) "LIVE-01: Self-contained ZIP must contain application + private runtime + production node_modules"

    $extractVerify = Join-Path $ciLiveRoot "extract_live01"
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($resolvedZip, $extractVerify)

    foreach ($reqRel in @(
        "Runtime\Node\node.exe",
        "Runtime\Node\runtime-manifest.json",
        "Service\WinSW\SamAttV2Standalone.exe",
        "Service\WinSW\WinSW.exe",
        "node_modules",
        "server.ts",
        "dist\index.html",
        "Config\application.config.example.json",
        "Config\winsw-sam-att.template.xml",
        "dependency-manifest.json",
        "build-provenance.json",
        "file-integrity-manifest.json",
        "Master_Migrate_SamAtt.ps1"
    )) {
        Assert-LiveCondition (Test-Path -LiteralPath (Join-Path $extractVerify $reqRel)) "LIVE-01: Missing '$reqRel' in extracted self-contained ZIP"
    }
    $syncSha = (Get-FileHash -LiteralPath (Join-Path $extractVerify "ScannerReader\ScannerSyncCli.exe") -Algorithm SHA256).Hash.ToLowerInvariant()
    Assert-LiveCondition ($syncSha -eq "40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2") "LIVE-01: ScannerSyncCli.exe SHA-256 must stay unchanged"
    Write-Host "[PASS] LIVE-01: Self-contained ZIP inventory, private runtime, WinSW, node_modules, and ScannerSyncCli.exe verified." -ForegroundColor Green

    # -------------------------------------------------------------------------
    # LIVE-02: Offline Private Runtime Boot (PATH completely scrubbed)
    # -------------------------------------------------------------------------
    $privNode = Join-Path $extractVerify "Runtime\Node\node.exe"
    $savedPath = $env:PATH
    $savedNodeEnv = $env:NODE_ENV
    Push-Location $extractVerify
    try {
        $env:PATH = $env:SystemRoot + "\System32;" + $env:SystemRoot
        $env:NODE_ENV = "production"
        $bootOut = & $privNode --import tsx -e "import('./backend/src/app.ts').then((m)=>{ if(typeof m.createExpressApp!=='function') process.exit(2); console.log('LIVE02_OK|' + process.version + '|' + process.arch); }).catch((e)=>{ console.error(e); process.exit(1); });" 2>&1
        Assert-LiveCondition ($LASTEXITCODE -eq 0) "LIVE-02: Private runtime offline boot failed: $($bootOut -join ' ')"
        Assert-LiveCondition (($bootOut -join "`n") -match 'LIVE02_OK\|v26\.13\.1\|x64') "LIVE-02: Unexpected version/arch output"
    } finally {
        $env:PATH = $savedPath
        $env:NODE_ENV = $savedNodeEnv
        Pop-Location
    }
    Write-Host "[PASS] LIVE-02: Offline private Node.js v26.13.1 x64 boot passed with global PATH scrubbed." -ForegroundColor Green

    # -------------------------------------------------------------------------
    # LIVE-02B: TLS Fixture Generator & PS5.1 Native Process Regression Suite (HOTFIX #07.2)
    # -------------------------------------------------------------------------
    $tlsRegTemp = Join-Path $ciLiveRoot "TLS Fixture Temp Dir"
    $tlsRegOutDir = Join-Path $ciLiveRoot "TLS Fixture Output With Spaces"
    New-Item -ItemType Directory -Path $tlsRegTemp -Force | Out-Null
    New-Item -ItemType Directory -Path $tlsRegOutDir -Force | Out-Null

    # Positive: paths with spaces + valid X.509/key match + cleanup on success
    $regCertA = Join-Path $tlsRegOutDir "server pair A.crt"
    $regKeyA = Join-Path $tlsRegOutDir "server pair A.key"
    New-CiSelfSignedCertViaNode -NodeExe $privNode -CertPath $regCertA -KeyPath $regKeyA -TempDir $tlsRegTemp
    Assert-LiveCondition (@(Get-ChildItem -LiteralPath $tlsRegTemp -Filter "sam_att_ci_cert*.js" -File -ErrorAction SilentlyContinue).Count -eq 0) "LIVE-02B: Temp JS scripts must be cleaned up on success"

    # Positive: stdout/stderr & non-zero exit code accurately captured via ProcessStartInfo without NativeCommandError
    $diagProbeJs = Join-Path $tlsRegTemp "diag_probe.js"
    try {
        [System.IO.File]::WriteAllText($diagProbeJs, "console.log('DIAG_STDOUT_OK'); console.error('DIAG_STDERR_OK'); process.exit(17);`n", $utf8NoBom)
        $diagRes = Invoke-CiNativeProcessSafe -Executable $privNode -Arguments @($diagProbeJs) -WorkingDirectory $tlsRegTemp -FailureCode "LIVE_CI_CERT_GEN_FAILED"
        Assert-LiveCondition ($diagRes.ExitCode -eq 17 -and $diagRes.StdOut -match 'DIAG_STDOUT_OK' -and $diagRes.StdErr -match 'DIAG_STDERR_OK') "LIVE-02B: Invoke-CiNativeProcessSafe must report stdout, stderr, and numeric exit code 17"
        $global:LASTEXITCODE = 0
    } finally {
        if (Test-Path -LiteralPath $diagProbeJs -PathType Leaf) { Remove-Item -LiteralPath $diagProbeJs -Force -ErrorAction SilentlyContinue }
    }

    # Negative: missing or non-absolute private Node.exe fails closed
    Invoke-LiveNegativeExpectFail -TestId "TLS-REG-01" -ExpectedPattern "LIVE_CI_CERT_GEN_FAILED" -Action {
        New-CiSelfSignedCertViaNode -NodeExe (Join-Path $ciLiveRoot "missing_node\node.exe") -CertPath (Join-Path $tlsRegOutDir "no_node.crt") -KeyPath (Join-Path $tlsRegOutDir "no_node.key") -TempDir $tlsRegTemp
    }
    Invoke-LiveNegativeExpectFail -TestId "TLS-REG-02" -ExpectedPattern "LIVE_CI_CERT_GEN_FAILED" -Action {
        New-CiSelfSignedCertViaNode -NodeExe "node.exe" -CertPath (Join-Path $tlsRegOutDir "rel_node.crt") -KeyPath (Join-Path $tlsRegOutDir "rel_node.key") -TempDir $tlsRegTemp
    }
    Assert-LiveCondition (@(Get-ChildItem -LiteralPath $tlsRegTemp -Filter "sam_att_ci_cert*.js" -File -ErrorAction SilentlyContinue).Count -eq 0) "LIVE-02B: Temp JS scripts must be cleaned up on missing-node failure"

    # Negative: mismatched cert/key pair and corrupt PEM fail closed (and clean up temp verify script)
    $regCertB = Join-Path $tlsRegOutDir "server pair B.crt"
    $regKeyB = Join-Path $tlsRegOutDir "server pair B.key"
    New-CiSelfSignedCertViaNode -NodeExe $privNode -CertPath $regCertB -KeyPath $regKeyB -TempDir $tlsRegTemp
    Invoke-LiveNegativeExpectFail -TestId "TLS-REG-03" -ExpectedPattern "LIVE_CI_CERT_GEN_FAILED" -Action {
        Test-CiTlsFixtureWithPrivateNode -NodeExe $privNode -CertPath $regCertA -KeyPath $regKeyB -TempDir $tlsRegTemp
    }
    $badPemPath = Join-Path $tlsRegOutDir "corrupt.crt"
    [System.IO.File]::WriteAllText($badPemPath, "NOT_A_VALID_PEM_CERT`n", $utf8NoBom)
    Invoke-LiveNegativeExpectFail -TestId "TLS-REG-04" -ExpectedPattern "LIVE_CI_CERT_GEN_FAILED" -Action {
        Test-CiTlsFixtureWithPrivateNode -NodeExe $privNode -CertPath $badPemPath -KeyPath $regKeyA -TempDir $tlsRegTemp
    }
    Assert-LiveCondition (@(Get-ChildItem -LiteralPath $tlsRegTemp -Filter "sam_att_ci_cert*.js" -File -ErrorAction SilentlyContinue).Count -eq 0) "LIVE-02B: Temp JS scripts must be cleaned up on validation failure"

    # Negative: mid-execution failure (CertPath is a directory -> key written, cert write fails) cleans up temp JS script AND partial key output without deleting unrelated files
    $certIsDirPath = Join-Path $tlsRegOutDir "cert_is_dir_blocker.crt"
    $partialKeyPath = Join-Path $tlsRegOutDir "partial_key_must_cleanup.key"
    New-Item -ItemType Directory -Path $certIsDirPath -Force | Out-Null
    Invoke-LiveNegativeExpectFail -TestId "TLS-REG-05" -ExpectedPattern "LIVE_CI_CERT_GEN_FAILED" -Action {
        New-CiSelfSignedCertViaNode -NodeExe $privNode -CertPath $certIsDirPath -KeyPath $partialKeyPath -TempDir $tlsRegTemp
    }
    Assert-LiveCondition ((-not (Test-Path -LiteralPath $partialKeyPath)) -and (Test-Path -LiteralPath $regCertA -PathType Leaf) -and (@(Get-ChildItem -LiteralPath $tlsRegTemp -Filter "sam_att_ci_cert*.js" -File -ErrorAction SilentlyContinue).Count -eq 0)) "LIVE-02B: Failed fixture generation must clean up temp JS script and partial key output while preserving unrelated files"
    Write-Host "[PASS] LIVE-02B: PS5.1 TLS fixture generation, validation, error reporting, and cleanup regression checks verified." -ForegroundColor Green

    # -------------------------------------------------------------------------
    # LIVE-02C: HOTFIX #07.4 Windows Service SID-Based ACL Compatibility Checks
    # -------------------------------------------------------------------------
    # ACL-REG-01: Canonical SID normalization for well-known service identities
    $sidLocalSys1 = Resolve-SamAttAclPrincipalSid -AccountName "NT AUTHORITY\LocalSystem"
    $sidLocalSys2 = Resolve-SamAttAclPrincipalSid -AccountName "LocalSystem"
    $sidLocalSys3 = Resolve-SamAttAclPrincipalSid -AccountName "SYSTEM"
    $sidLocalSvc  = Resolve-SamAttAclPrincipalSid -AccountName "NT AUTHORITY\LocalService"
    $sidNetSvc    = Resolve-SamAttAclPrincipalSid -AccountName "NT AUTHORITY\NetworkService"
    $sidAdmins    = Resolve-SamAttAclPrincipalSid -AccountName "BUILTIN\Administrators"
    Assert-LiveCondition ($sidLocalSys1.SidValue -eq "S-1-5-18" -and $sidLocalSys1.IcaclsSid -eq "*S-1-5-18" -and $sidLocalSys1.WinSWMode -eq "LocalSystem") "ACL-REG-01: NT AUTHORITY\LocalSystem must normalize to *S-1-5-18 (LocalSystem)"
    Assert-LiveCondition ($sidLocalSys2.SidValue -eq "S-1-5-18" -and $sidLocalSys3.SidValue -eq "S-1-5-18") "ACL-REG-01: LocalSystem and SYSTEM must normalize to S-1-5-18"
    Assert-LiveCondition ($sidLocalSvc.SidValue -eq "S-1-5-19" -and $sidLocalSvc.IcaclsSid -eq "*S-1-5-19") "ACL-REG-01: LocalService must normalize to *S-1-5-19"
    Assert-LiveCondition ($sidNetSvc.SidValue -eq "S-1-5-20" -and $sidNetSvc.IcaclsSid -eq "*S-1-5-20") "ACL-REG-01: NetworkService must normalize to *S-1-5-20"
    Assert-LiveCondition ($sidAdmins.SidValue -eq "S-1-5-32-544" -and $sidAdmins.IcaclsSid -eq "*S-1-5-32-544") "ACL-REG-01: Administrators must normalize to *S-1-5-32-544"

    # ACL-REG-02: SID deduplication preserves SYSTEM FullControl (never downgraded to RX/R/M)
    $dedupTest = Merge-SamAttAclSidGrants -Grants @(
        [PSCustomObject]@{ Sid = "S-1-5-18"; Right = "F" },
        [PSCustomObject]@{ Sid = "S-1-5-32-544"; Right = "F" },
        [PSCustomObject]@{ Sid = "S-1-5-18"; Right = "RX" },
        [PSCustomObject]@{ Sid = "S-1-5-18"; Right = "R" },
        [PSCustomObject]@{ Sid = "S-1-5-18"; Right = "M" }
    )
    Assert-LiveCondition ($dedupTest.Count -eq 2 -and $dedupTest[0].Sid -eq "S-1-5-18" -and $dedupTest[0].Right -eq "F" -and $dedupTest[1].Sid -eq "S-1-5-32-544" -and $dedupTest[1].Right -eq "F") "ACL-REG-02: Duplicate S-1-5-18 grants must deduplicate while preserving FullControl (F)"

    # ACL-REG-03: Live Set-SamAttScopedSecurityAcls with NT AUTHORITY\LocalSystem (S-1-5-18)
    $aclRegRootLs = Join-Path $ciLiveRoot "AclReg LocalSystem"
    $aclPathsLs = Get-SamAttUnifiedPaths -ApplicationRoot $aclRegRootLs -CallerScriptRoot $resolvedWorkspace
    [void](Initialize-SamAttUnifiedDirectoryTree -Paths $aclPathsLs)
    $aclResLs = Set-SamAttScopedSecurityAcls -Paths $aclPathsLs -ServiceAccount "NT AUTHORITY\LocalSystem" -IncludeCurrentUser
    Assert-LiveCondition ($aclResLs.Applied -eq $true -and $aclResLs.VerifiedBySid -eq $true -and $aclResLs.ServiceAccountSid -eq "S-1-5-18" -and $aclResLs.AppliedZones.Count -ge 10) "ACL-REG-03: LocalSystem scoped ACL application and SID verification must succeed"
    foreach ($zCheck in @($aclPathsLs.AppDir, $aclPathsLs.ConfigDir, $aclPathsLs.LogsDir)) {
        $zAcl = Get-Acl -LiteralPath $zCheck
        $sysRules = @($zAcl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]) | Where-Object { $_.IdentityReference.Value -eq "S-1-5-18" -and $_.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow })
        $sysHasFull = $false
        foreach ($sr in $sysRules) {
            if (([Int64]$sr.FileSystemRights -band [Int64][System.Security.AccessControl.FileSystemRights]::FullControl) -eq [Int64][System.Security.AccessControl.FileSystemRights]::FullControl) {
                $sysHasFull = $true
            }
        }
        Assert-LiveCondition $sysHasFull "ACL-REG-03: SYSTEM (S-1-5-18) must retain FullControl on '$zCheck' when ServiceAccount is LocalSystem"
    }

    # ACL-REG-04: Live Set-SamAttScopedSecurityAcls with production default NT AUTHORITY\NetworkService (S-1-5-20)
    $aclRegRootNs = Join-Path $ciLiveRoot "AclReg NetworkService"
    $aclPathsNs = Get-SamAttUnifiedPaths -ApplicationRoot $aclRegRootNs -CallerScriptRoot $resolvedWorkspace
    [void](Initialize-SamAttUnifiedDirectoryTree -Paths $aclPathsNs)
    $aclResNs = Set-SamAttScopedSecurityAcls -Paths $aclPathsNs -ServiceAccount "NT AUTHORITY\NetworkService" -IncludeCurrentUser
    Assert-LiveCondition ($aclResNs.Applied -eq $true -and $aclResNs.VerifiedBySid -eq $true -and $aclResNs.ServiceAccountSid -eq "S-1-5-20") "ACL-REG-04: NetworkService scoped ACL application and SID verification must succeed"

    # ACL-REG-05: Unresolvable identity fails closed BEFORE any ACL mutation
    $aclRegRootBad = Join-Path $ciLiveRoot "AclReg BadIdentity"
    $aclPathsBad = Get-SamAttUnifiedPaths -ApplicationRoot $aclRegRootBad -CallerScriptRoot $resolvedWorkspace
    [void](Initialize-SamAttUnifiedDirectoryTree -Paths $aclPathsBad)
    $beforeBadSddl = (Get-Acl -LiteralPath $aclPathsBad.AppDir).Sddl
    Invoke-LiveNegativeExpectFail -TestId "ACL-REG-05" -ExpectedPattern "ACL_IDENTITY_UNRESOLVED" -Action {
        Set-SamAttScopedSecurityAcls -Paths $aclPathsBad -ServiceAccount "NONEXISTENT_SAM_ATT_DOM\NoSuchSamAttSvc_99999" -IncludeCurrentUser
    }
    $afterBadSddl = (Get-Acl -LiteralPath $aclPathsBad.AppDir).Sddl
    Assert-LiveCondition ($beforeBadSddl -eq $afterBadSddl) "ACL-REG-05: Unresolvable service identity must fail closed before mutating any ACL"

    # ACL-REG-06: DryRun leaves zero ACL mutations on disk
    $aclRegRootDry = Join-Path $ciLiveRoot "AclReg DryRun"
    $aclPathsDry = Get-SamAttUnifiedPaths -ApplicationRoot $aclRegRootDry -CallerScriptRoot $resolvedWorkspace
    [void](Initialize-SamAttUnifiedDirectoryTree -Paths $aclPathsDry)
    $beforeDrySddl = (Get-Acl -LiteralPath $aclPathsDry.AppDir).Sddl
    $aclResDry = Set-SamAttScopedSecurityAcls -Paths $aclPathsDry -ServiceAccount "NT AUTHORITY\NetworkService" -DryRun
    $afterDrySddl = (Get-Acl -LiteralPath $aclPathsDry.AppDir).Sddl
    Assert-LiveCondition ($aclResDry.DryRun -eq $true -and $aclResDry.Applied -eq $false -and $aclResDry.ServiceAccountSid -eq "S-1-5-20" -and ($beforeDrySddl -eq $afterDrySddl)) "ACL-REG-06: DryRun must validate SID and leave directory ACLs unchanged"

    # ACL-REG-07: WinSW XML service account & DB-engine/NODE_ENV rendering stays consistent with resolved SID
    $regTplXml = Join-Path $extractVerify "Config\winsw-sam-att.template.xml"
    $winswLs = Set-SamAttWinSWServiceFiles -Paths $aclPathsLs -TemplateXmlPath $regTplXml -ServiceName "SamAttAclRegLs" -NodeExecutablePath $privNode -HttpsPort $TestHttpsPort -DbEngine "sqlite_sandbox" -ServiceAccount "NT AUTHORITY\LocalSystem"
    $winswLsXml = [System.IO.File]::ReadAllText($winswLs.WinSWXmlPath, $utf8NoBom)
    Assert-LiveCondition ($winswLs.ServiceAccountSid -eq "S-1-5-18" -and $winswLs.ServiceAccountMode -eq "LocalSystem" -and (-not $winswLsXml.Contains("<serviceaccount>"))) "ACL-REG-07: LocalSystem WinSW XML must omit <serviceaccount> for clean SCM LocalSystem registration"
    Assert-LiveCondition ($winswLs.NodeEnv -eq "test" -and $winswLsXml.Contains('<env name="NODE_ENV" value="test" />') -and $winswLsXml.Contains('<env name="SAM_ATT_DB_ENGINE" value="sqlite_sandbox" />') -and $winswLsXml.Contains('<env name="TEMP" value=') -and $winswLsXml.Contains('<env name="TMP" value=')) "ACL-REG-07: Isolated sqlite_sandbox WinSW XML must use NODE_ENV=test with TEMP/TMP scoped to ApplicationRoot"
    $winswNs = Set-SamAttWinSWServiceFiles -Paths $aclPathsNs -TemplateXmlPath $regTplXml -ServiceName "SamAttAclRegNs" -NodeExecutablePath $privNode -HttpsPort $TestHttpsPort -ServiceAccount "NT AUTHORITY\NetworkService"
    $winswNsXml = [System.IO.File]::ReadAllText($winswNs.WinSWXmlPath, $utf8NoBom)
    Assert-LiveCondition ($winswNs.ServiceAccountSid -eq "S-1-5-20" -and $winswNs.NodeEnv -eq "production" -and $winswNsXml.Contains('<env name="NODE_ENV" value="production" />') -and $winswNsXml.Contains('<env name="SAM_ATT_DB_ENGINE" value="mysql" />') -and (-not $winswNsXml.Contains('<env name="TEMP"')) -and $winswNsXml.Contains("<domain>NT AUTHORITY</domain>") -and $winswNsXml.Contains("<user>NetworkService</user>")) "ACL-REG-07: Production default NetworkService WinSW XML must preserve NODE_ENV=production, mysql, and NT AUTHORITY\NetworkService"
    Write-Host "[PASS] LIVE-02C: Windows Service SID-based ACL normalization, deduplication, least-privilege, fail-closed, DryRun, and WinSW parity verified." -ForegroundColor Green

    # -------------------------------------------------------------------------
    # LIVE-03: Live Install.ps1 (Fresh) on Path With Spaces + Real WinSW Service
    # -------------------------------------------------------------------------
    $livePaths = Get-SamAttUnifiedPaths -ApplicationRoot $spaceAppRoot -CallerScriptRoot $resolvedWorkspace
    New-Item -ItemType Directory -Path $livePaths.CertsDir -Force | Out-Null
    New-CiSelfSignedCertViaNode -NodeExe $privNode -CertPath $livePaths.TlsCertPath -KeyPath $livePaths.TlsKeyPath -TempDir $ciLiveRoot
    $sqliteDbPath = Join-Path $livePaths.DataDir "ci_live_test.sqlite"

    $jwtSecret = ([Guid]::NewGuid().ToString("N") + [Guid]::NewGuid().ToString("N"))
    $scannerTok = ([Guid]::NewGuid().ToString("N") + [Guid]::NewGuid().ToString("N"))
    # Isolated CI sandbox service uses NODE_ENV=test + SAM_ATT_DB_ENGINE=sqlite_sandbox so NODE_ENV=production
    # fail-closed MySQL/secret guards remain 100% intact for real hospital deployments.
    $envLines = @(
        "NODE_ENV=test",
        ("PORT=" + $TestHttpsPort),
        ("SAM_ATT_HTTPS_PORT=" + $TestHttpsPort),
        "SAM_ATT_DATA_MODE=REAL",
        "SAM_ATT_DB_ENGINE=sqlite_sandbox",
        ("SAM_ATT_SQLITE_PATH=" + $sqliteDbPath),
        "SAM_ATT_DB_NAME=samchuk_attendance_v2",
        ("JWT_SECRET=" + $jwtSecret),
        ("SCANNER_INGEST_SHARED_TOKEN=" + $scannerTok),
        ("TLS_CERT_PATH=" + $livePaths.TlsCertPath),
        ("TLS_KEY_PATH=" + $livePaths.TlsKeyPath),
        ("SAM_ATT_ROOT=" + $livePaths.ApplicationRoot),
        "SAM_ATT_UNIFIED_ROOT=true"
    ) -join "`n"

    if (Test-Path -LiteralPath $spaceAppRoot) {
        Remove-Item -LiteralPath $spaceAppRoot -Recurse -Force
    }

    $freshOut = & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $extractVerify "Install.ps1") `
        -InstallMode Fresh `
        -ApplicationRoot $spaceAppRoot `
        -SourcePackagePath $resolvedZip `
        -ServiceName $TestServiceName `
        -HttpsPort $TestHttpsPort `
        -DbEngine "sqlite_sandbox" `
        -ConfirmDatabaseTarget `
        -SkipServiceRegistration `
        -NonInteractive `
        -Json
    Assert-LiveCondition ($LASTEXITCODE -eq 0) "LIVE-03a: Clean Fresh Install.ps1 failed (Exit=$LASTEXITCODE)"
    $freshObj = ($freshOut -join "`n") | ConvertFrom-Json
    Assert-LiveCondition ($freshObj.ok -eq $true -and $freshObj.selfContained -eq $true) "LIVE-03a: Fresh install must report ok=true and selfContained=true"

    # NEG-06: Fresh Install MUST reject overwriting existing installation
    Invoke-LiveNegativeExpectFail -TestId "NEG-06" -ExpectedPattern "EXISTING_INSTALLATION_DETECTED" -Action {
        & (Join-Path $extractVerify "Install.ps1") -InstallMode Fresh -ApplicationRoot $spaceAppRoot -SourcePackagePath $resolvedZip -ServiceName $TestServiceName -HttpsPort $TestHttpsPort -ConfirmDatabaseTarget -SkipServiceRegistration -NonInteractive
    }

    # Provision TLS cert/key + real Config/.env for isolated SQLite sandbox, then execute Install.ps1 -InstallMode Repair WITH REAL WinSW Service Registration & Start!
    New-CiSelfSignedCertViaNode -NodeExe $privNode -CertPath $livePaths.TlsCertPath -KeyPath $livePaths.TlsKeyPath -TempDir $ciLiveRoot
    [System.IO.File]::WriteAllText($livePaths.EnvFilePath, ($envLines + "`n"), $utf8NoBom)

    $ps51Exe = Join-Path $PSHOME "powershell.exe"
    $repairArgs = @(
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy", "Bypass",
        "-File", (Join-Path $extractVerify "Install.ps1"),
        "-InstallMode", "Repair",
        "-ApplicationRoot", $spaceAppRoot,
        "-SourcePackageDir", $extractVerify,
        "-ServiceName", $TestServiceName,
        "-HttpsPort", [string]$TestHttpsPort,
        "-DbEngine", "sqlite_sandbox",
        "-ServiceAccount", "NT AUTHORITY\LocalSystem",
        "-ConfirmDatabaseTarget",
        "-NonInteractive",
        "-Json"
    )
    $repairProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments $repairArgs -WorkingDirectory $extractVerify -FailureCode "LIVE_03B_PROCESS_FAILED"
    if ($repairProc.ExitCode -ne 0) {
        Write-Host "[DIAG] LIVE-03b failed (Exit=$($repairProc.ExitCode)). Capturing sanitized startup diagnostics before cleanup..." -ForegroundColor Yellow
        if (-not [string]::IsNullOrWhiteSpace($repairProc.StdErr)) {
            Write-Host ("--- LIVE-03b STDERR (Sanitized) ---`n" + (Protect-SamAttDiagnosticText -Text $repairProc.StdErr)) -ForegroundColor Yellow
        }
        if (-not [string]::IsNullOrWhiteSpace($repairProc.StdOut)) {
            Write-Host ("--- LIVE-03b STDOUT (Sanitized) ---`n" + (Protect-SamAttDiagnosticText -Text $repairProc.StdOut)) -ForegroundColor Yellow
        }
        $diagOnFail = Get-SamAttServiceStartupDiagnostics -Paths $livePaths -ServiceName $TestServiceName -HttpsPort $TestHttpsPort -NodeExecutablePath (Join-Path $livePaths.RuntimeNodeDir "node.exe")
        Write-Host $diagOnFail.FormattedReport -ForegroundColor Yellow
    }
    Assert-LiveCondition ($repairProc.ExitCode -eq 0) "LIVE-03b: Live Repair Install with real WinSW registration/start failed (Exit=$($repairProc.ExitCode)): $(Protect-SamAttDiagnosticText -Text $repairProc.StdErr)"
    $repairObj = $repairProc.StdOut | ConvertFrom-Json
    Assert-LiveCondition ($repairObj.ok -eq $true -and $repairObj.serviceRegistered -eq $true -and $repairObj.serviceStatus -eq "Running" -and $repairObj.httpsListenerActive -eq $true -and $repairObj.httpsHealthVerified -eq $true -and $repairObj.httpsHealthStatusCode -eq 200) "LIVE-03b: Real WinSW service must be registered, Running, listening on HTTPS port $TestHttpsPort, and serving HTTPS /api/Sam_Att/health HTTP 200 OK"

    # Independent live HTTPS /api/Sam_Att/health verification against installed server.crt via installed private Node.js
    $installedPrivateNode = Join-Path $livePaths.RuntimeNodeDir "node.exe"
    $liveHealthProbe = Test-SamAttHttpsHealthViaPrivateNode -NodeExecutablePath $installedPrivateNode -TlsCertPath $livePaths.TlsCertPath -HttpsPort $TestHttpsPort -TempDir $ciLiveRoot
    Assert-LiveCondition ($liveHealthProbe.Ready -eq $true -and $liveHealthProbe.StatusCode -eq 200 -and $liveHealthProbe.StatusField -eq "OK" -and $liveHealthProbe.DatabaseEngine -eq "sqlite_sandbox") "LIVE-03b: Independent HTTPS GET /api/Sam_Att/health must return HTTP 200 OK with sqlite_sandbox (got HTTP=$($liveHealthProbe.StatusCode) Status=$($liveHealthProbe.StatusField) DB=$($liveHealthProbe.DatabaseEngine) Err=$($liveHealthProbe.Error))"

    # Verify real initialized SQLite database file exists at SAM_ATT_SQLITE_PATH with valid 16-byte SQLite format 3\0 header (shared-read while service is running)
    Assert-LiveCondition (Test-Path -LiteralPath $sqliteDbPath -PathType Leaf) "LIVE-03b: Live application startup must initialize real SQLite database at '$sqliteDbPath'"
    $sqliteHeaderBytes = New-Object byte[] 16
    $sqliteFileLength = [Int64]0
    $sqliteHeaderRead = 0
    $sqliteStream = $null
    try {
        $sqliteStream = New-Object System.IO.FileStream($sqliteDbPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $sqliteFileLength = $sqliteStream.Length
        while ($sqliteHeaderRead -lt $sqliteHeaderBytes.Length) {
            $chunkRead = $sqliteStream.Read($sqliteHeaderBytes, $sqliteHeaderRead, ($sqliteHeaderBytes.Length - $sqliteHeaderRead))
            if ($chunkRead -le 0) { break }
            $sqliteHeaderRead += $chunkRead
        }
    } finally {
        if ($null -ne $sqliteStream) {
            $sqliteStream.Dispose()
        }
    }
    Assert-LiveCondition ($sqliteFileLength -ge 100) "LIVE-03b: Initialized SQLite database file must be at least 100 bytes (bytes=$sqliteFileLength)"
    Assert-LiveCondition ($sqliteHeaderRead -eq 16) "LIVE-03b: Expected 16-byte SQLite header read from '$sqliteDbPath' (read=$sqliteHeaderRead)"
    $sqliteMagic = [System.Text.Encoding]::ASCII.GetString($sqliteHeaderBytes, 0, 15)
    Assert-LiveCondition ($sqliteMagic -eq "SQLite format 3" -and $sqliteHeaderBytes[15] -eq [byte]0) "LIVE-03b: SQLite database 16-byte header must be 'SQLite format 3\0' (got prefix='$sqliteMagic', byte15=$($sqliteHeaderBytes[15]))"

    # Verify actual installed zone ACLs via canonical SIDs (S-1-5-18 & S-1-5-32-544 FullControl)
    $liveExpectedBase = @(
        [PSCustomObject]@{ Sid = "S-1-5-18"; Right = "F" },
        [PSCustomObject]@{ Sid = "S-1-5-32-544"; Right = "F" }
    )
    foreach ($liveZonePath in @($livePaths.AppDir, $livePaths.ConfigDir, $livePaths.LogsDir)) {
        $liveAclVer = Test-SamAttPathAclBySid -TargetPath $liveZonePath -ExpectedGrants $liveExpectedBase -IsDirectory -FailureCode "LIVE_03B_ACL_VERIFY_FAILED"
        Assert-LiveCondition ($liveAclVer.Verified -eq $true) "LIVE-03b: Installed directory '$liveZonePath' must pass SID-based ACL verification"
    }
    Write-Host "[PASS] LIVE-03: Live Install.ps1 + real WinSW Windows Service ($TestServiceName) running, HTTPS /api/Sam_Att/health 200 OK on port $TestHttpsPort, and SQLite DB initialized." -ForegroundColor Green

    # -------------------------------------------------------------------------
    # LIVE-04 & LIVE-05: Manage.ps1, HealthCheck.ps1, Configure.ps1
    # -------------------------------------------------------------------------
    $hcOut = & (Join-Path $spaceAppRoot "HealthCheck.ps1") -ApplicationRoot $spaceAppRoot -ServiceName $TestServiceName -HttpsPort $TestHttpsPort -RequirePrivateRuntime -SkipHttpProbe -Json
    Assert-LiveCondition ($LASTEXITCODE -eq 0) "LIVE-04: HealthCheck.ps1 -RequirePrivateRuntime failed"
    $hcObj = ($hcOut -join "`n") | ConvertFrom-Json
    Assert-LiveCondition ($hcObj.healthy -eq $true -and $hcObj.runtime.IsPrivate -eq $true -and $hcObj.serviceStatus -eq "Running") "LIVE-04: HealthCheck must report healthy=true, IsPrivate=true, Running"

    $mngStatus = (& (Join-Path $spaceAppRoot "Manage.ps1") -ApplicationRoot $spaceAppRoot -Action Status -ServiceName $TestServiceName -Json | Out-String) | ConvertFrom-Json
    Assert-LiveCondition ($mngStatus.serviceStatus -eq "Running" -and $mngStatus.policyValid -eq $true -and $mngStatus.autoUpdateDisabled -eq $true -and $mngStatus.privateRuntimeActive -eq $true) "LIVE-04: Manage.ps1 Status must verify Running + PrivateRuntime + autoUpdate=false"

    & (Join-Path $spaceAppRoot "Manage.ps1") -ApplicationRoot $spaceAppRoot -Action Restart -ServiceName $TestServiceName -Json | Out-Null
    Assert-LiveCondition ($LASTEXITCODE -eq 0) "LIVE-04: Manage.ps1 Restart failed"

    $cfgVal = (& (Join-Path $spaceAppRoot "Configure.ps1") -ApplicationRoot $spaceAppRoot -Mode Validate -ServiceName $TestServiceName -HttpsPort $TestHttpsPort -Json | Out-String) | ConvertFrom-Json
    Assert-LiveCondition ($cfgVal.valid -eq $true -and $cfgVal.secretConfiguredMap.JWT_SECRET -eq $true) "LIVE-05: Configure.ps1 Validate must pass"
    Write-Host "[PASS] LIVE-04/05: Manage.ps1, HealthCheck.ps1 (-RequirePrivateRuntime), and Configure.ps1 verified live." -ForegroundColor Green

    # -------------------------------------------------------------------------
    # LIVE-06, LIVE-07, LIVE-08: Backup.ps1 (Plain + Encrypted + Protected) & Restore.ps1
    # -------------------------------------------------------------------------
    $bkPlainOut = (& (Join-Path $spaceAppRoot "Backup.ps1") -BackupType Full -ApplicationRoot $spaceAppRoot -ProtectSnapshot -RetentionCount 1 -Json | Out-String) | ConvertFrom-Json
    Assert-LiveCondition ($bkPlainOut.ok -eq $true -and (Test-Path -LiteralPath $bkPlainOut.archivePath) -and (Test-Path -LiteralPath ($bkPlainOut.archivePath + ".protected"))) "LIVE-06: Protected Full backup must create archive and .protected marker"

    Start-Sleep -Seconds 2
    $bkEncOut = (& (Join-Path $spaceAppRoot "Backup.ps1") -BackupType Application -ApplicationRoot $spaceAppRoot -Encrypt -RetentionCount 1 -Json | Out-String) | ConvertFrom-Json
    Assert-LiveCondition ($bkEncOut.ok -eq $true -and $bkEncOut.encrypted -eq $true -and (Test-Path -LiteralPath $bkEncOut.archivePath)) "LIVE-06: Encrypted Application backup must succeed"
    # Verify protected full backup survived retention
    Assert-LiveCondition (Test-Path -LiteralPath $bkPlainOut.archivePath) "LIVE-06: Protected snapshot must NOT be deleted by retention cleanup"

    $rstIsoOut = (& (Join-Path $spaceAppRoot "Restore.ps1") -Mode IsolatedRecoveryTest -BackupPath $bkPlainOut.archivePath -ApplicationRoot $spaceAppRoot -TargetDatabase "sam_att_ci_recovery_iso" -Json | Out-String) | ConvertFrom-Json
    Assert-LiveCondition ($rstIsoOut.ok -eq $true -and $rstIsoOut.recoveryVerified -eq $true -and $rstIsoOut.isolatedDbVerified -eq $true -and $rstIsoOut.liveSystemModified -eq $false) "LIVE-07: IsolatedRecoveryTest must verify archive + isolated SQLite DB without mutating live system"

    $rstEncVerify = (& (Join-Path $spaceAppRoot "Restore.ps1") -Mode Verify -BackupPath $bkEncOut.archivePath -ApplicationRoot $spaceAppRoot -Json | Out-String) | ConvertFrom-Json
    Assert-LiveCondition ($rstEncVerify.ok -eq $true -and $rstEncVerify.encrypted -eq $true -and $rstEncVerify.sha256Verified -eq $true) "LIVE-07: Encrypted backup Verify must succeed"

    # Modify marker file in live App dir, then RestoreApplication and confirm restoration + service restart!
    $markerFile = Join-Path $livePaths.AppDir "ci_restore_probe.txt"
    [System.IO.File]::WriteAllText($markerFile, "TEMP_MODIFIED", $utf8NoBom)
    $rstAppOut = (& (Join-Path $spaceAppRoot "Restore.ps1") -Mode RestoreApplication -BackupPath $bkPlainOut.archivePath -ApplicationRoot $spaceAppRoot -ServiceName $TestServiceName -ConfirmRestore -Json | Out-String) | ConvertFrom-Json
    Assert-LiveCondition ($rstAppOut.ok -eq $true -and $rstAppOut.liveSystemModified -eq $true -and (-not (Test-Path -LiteralPath $markerFile))) "LIVE-08: RestoreApplication must restore clean App tree and restart service"
    Write-Host "[PASS] LIVE-06/07/08: Backup (plain, encrypted, protected retention) & Restore (Verify, IsolatedRecoveryTest, live RestoreApplication) verified." -ForegroundColor Green

    # Stop primary test service before migration & negative port tests
    & (Join-Path $spaceAppRoot "Manage.ps1") -ApplicationRoot $spaceAppRoot -Action Stop -ServiceName $TestServiceName -Json | Out-Null

    # -------------------------------------------------------------------------
    # LIVE-09 & LIVE-10: Migrate.ps1 (Side-by-Side, In-Place Protected Staging, RollbackToLegacy)
    # -------------------------------------------------------------------------
    New-Item -ItemType Directory -Path (Join-Path $legacyRoot "Config") -Force | Out-Null
    New-Item -ItemType Directory -Path (Join-Path $legacyRoot "Certs") -Force | Out-Null
    New-Item -ItemType Directory -Path (Join-Path $legacyRoot "Data") -Force | Out-Null
    Copy-Item -LiteralPath $livePaths.TlsCertPath -Destination (Join-Path $legacyRoot "Certs\server.crt") -Force
    Copy-Item -LiteralPath $livePaths.TlsKeyPath -Destination (Join-Path $legacyRoot "Certs\server.key") -Force
    [System.IO.File]::WriteAllText((Join-Path $legacyRoot "Config\.env"), ($envLines + "`nLEGACY_SECRET_PRESERVED=KEEP_ME_12345`n"), $utf8NoBom)

    $migOut = (& (Join-Path $extractVerify "Migrate.ps1") -Mode LegacyToUnified -TargetRoot $migratedRoot -SourcePackagePath $resolvedZip -LegacyRootDir $legacyRoot -ServiceName $TestLegacyServiceName -HttpsPort ($TestHttpsPort + 1) -DbEngine "sqlite_sandbox" -ConfirmMigration -SkipServiceRegistration -Json | Out-String) | ConvertFrom-Json
    Assert-LiveCondition ($migOut.ok -eq $true -and $migOut.migrationStrategy -eq "SIDE_BY_SIDE_NON_DESTRUCTIVE") "LIVE-09: Side-by-side migration must succeed"
    $migratedEnvText = [System.IO.File]::ReadAllText((Join-Path $migratedRoot "Config\.env"), $utf8NoBom)
    Assert-LiveCondition ($migratedEnvText.Contains("LEGACY_SECRET_PRESERVED=KEEP_ME_12345")) "LIVE-09: Migration must preserve existing secrets in Config\.env"
    Assert-LiveCondition (Test-Path -LiteralPath (Join-Path $migratedRoot "Runtime\Node\node.exe")) "LIVE-09: Migration must install private runtime"

    # In-place migration (LegacyRootDir == TargetRoot)
    New-Item -ItemType Directory -Path (Join-Path $inPlaceRoot "Config") -Force | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $inPlaceRoot "Config\.env"), "JWT_SECRET=INPLACE_PRESERVED_999`n", $utf8NoBom)
    $inPlaceOut = (& (Join-Path $extractVerify "Migrate.ps1") -Mode LegacyToUnified -TargetRoot $inPlaceRoot -SourcePackagePath $resolvedZip -LegacyRootDir $inPlaceRoot -ServiceName $TestLegacyServiceName -HttpsPort ($TestHttpsPort + 2) -DbEngine "sqlite_sandbox" -ConfirmMigration -SkipServiceRegistration -Json | Out-String) | ConvertFrom-Json
    Assert-LiveCondition ($inPlaceOut.ok -eq $true -and $inPlaceOut.migrationStrategy -eq "IN_PLACE_PROTECTED_STAGING") "LIVE-10: In-place migration must use IN_PLACE_PROTECTED_STAGING without wiping config"
    $inPlaceEnv = [System.IO.File]::ReadAllText((Join-Path $inPlaceRoot "Config\.env"), $utf8NoBom)
    Assert-LiveCondition ($inPlaceEnv.Contains("JWT_SECRET=INPLACE_PRESERVED_999")) "LIVE-10: In-place migration must preserve existing Config\.env"

    # RollbackToLegacy (compatible)
    $rbOut = (& (Join-Path $extractVerify "Migrate.ps1") -Mode RollbackToLegacy -TargetRoot $migratedRoot -LegacyRootDir $legacyRoot -ServiceName $TestLegacyServiceName -SkipServiceRegistration -Json | Out-String) | ConvertFrom-Json
    Assert-LiveCondition ($rbOut.ok -eq $true) "LIVE-09: RollbackToLegacy must succeed when DB schema is compatible"
    Write-Host "[PASS] LIVE-09/10: Side-by-side migration, in-place protected staging migration, and RollbackToLegacy verified." -ForegroundColor Green

    # -------------------------------------------------------------------------
    # LIVE-11: Master_Migrate_SamAtt.ps1 (Gate Block + Approved End-to-End)
    # -------------------------------------------------------------------------
    # NEG-15: Without -ApproveProductionMigration in -NonInteractive mode, must exit 2 (BLOCKED) without creating TargetRoot\App
    $masterScriptPath = Join-Path $extractVerify "Master_Migrate_SamAtt.ps1"
    $masterReportJsonPath = Join-Path $masterRoot "State\master-migration-report.json"
    $neg15Args = @(
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy", "Bypass",
        "-File", $masterScriptPath,
        "-ReleasePackagePath", $resolvedZip,
        "-TargetRoot", $masterRoot,
        "-LegacyRootDir", $legacyRoot,
        "-ServiceName", $TestLegacyServiceName,
        "-HttpsPort", [string]($TestHttpsPort + 3),
        "-DbEngine", "sqlite_sandbox",
        "-SkipServiceRegistration",
        "-NonInteractive",
        "-Json"
    )
    $neg15Proc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments $neg15Args -WorkingDirectory $extractVerify -FailureCode "LIVE_CI_NEG15_EXEC_FAILED"
    if ($neg15Proc.ExitCode -ne 2) {
        Write-Host ("[DIAG] NEG-15 unexpected exit code: " + $neg15Proc.ExitCode) -ForegroundColor Yellow
        $safeNeg15Out = Protect-CiDiagnosticOutput -Text $neg15Proc.StdOut
        $safeNeg15Err = Protect-CiDiagnosticOutput -Text $neg15Proc.StdErr
        if (-not [string]::IsNullOrWhiteSpace($safeNeg15Out)) {
            Write-Host ("[DIAG] NEG-15 StdOut:`n" + $safeNeg15Out) -ForegroundColor Yellow
        }
        if (-not [string]::IsNullOrWhiteSpace($safeNeg15Err)) {
            Write-Host ("[DIAG] NEG-15 StdErr:`n" + $safeNeg15Err) -ForegroundColor Yellow
        }
        if (Test-Path -LiteralPath $masterReportJsonPath -PathType Leaf) {
            $safeNeg15Rpt = Protect-CiDiagnosticOutput -Text ([System.IO.File]::ReadAllText($masterReportJsonPath, $utf8NoBom))
            Write-Host ("[DIAG] NEG-15 master-migration-report.json:`n" + $safeNeg15Rpt) -ForegroundColor Yellow
        }
    }
    Assert-LiveCondition ($neg15Proc.ExitCode -eq 2) "NEG-15: Master_Migrate_SamAtt.ps1 without approval must exit 2 (got $($neg15Proc.ExitCode))"
    Assert-LiveCondition (Test-Path -LiteralPath $masterReportJsonPath -PathType Leaf) "NEG-15: Master Migration JSON report must be written on approval-gate block"
    $neg15ReportObj = ([System.IO.File]::ReadAllText($masterReportJsonPath, $utf8NoBom)) | ConvertFrom-Json
    $neg15PreGateFails = @($neg15ReportObj.steps | Where-Object { $_.stepId -match '^STEP_0[1-5]$' -and $_.status -eq "FAIL" })
    $neg15GateStep = @($neg15ReportObj.steps | Where-Object { $_.stepId -eq "APPROVAL_GATE" }) | Select-Object -First 1
    $neg15Step06 = @($neg15ReportObj.steps | Where-Object { $_.stepId -eq "STEP_06" }) | Select-Object -First 1
    Assert-LiveCondition ($neg15ReportObj.overallStatus -eq "BLOCKED" -and $neg15PreGateFails.Count -eq 0 -and $null -ne $neg15GateStep -and $neg15GateStep.status -eq "BLOCKED" -and $null -ne $neg15Step06 -and $neg15Step06.status -eq "SKIPPED") "NEG-15: Approval gate report must show overallStatus=BLOCKED, zero STEP_01..STEP_05 failures, APPROVAL_GATE=BLOCKED, and STEP_06=SKIPPED"
    Assert-LiveCondition (-not (Test-Path -LiteralPath (Join-Path $masterRoot "App\server.ts"))) "NEG-15: Blocked approval gate must not deploy App files"
    Write-Host "[PASS] NEG-15: Master Migration approval gate blocked cleanly (Exit=2) with zero production mutations." -ForegroundColor Green

    # Approved live Master Migration end-to-end
    $live11Args = @(
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy", "Bypass",
        "-File", $masterScriptPath,
        "-ReleasePackagePath", $resolvedZip,
        "-TargetRoot", $masterRoot,
        "-LegacyRootDir", $legacyRoot,
        "-ServiceName", $TestLegacyServiceName,
        "-HttpsPort", [string]($TestHttpsPort + 3),
        "-DbEngine", "sqlite_sandbox",
        "-ApproveProductionMigration",
        "-SkipServiceRegistration",
        "-NonInteractive",
        "-Json"
    )
    $live11Proc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments $live11Args -WorkingDirectory $extractVerify -FailureCode "LIVE_CI_LIVE11_EXEC_FAILED"
    if ($live11Proc.ExitCode -ne 0) {
        Write-Host ("[DIAG] LIVE-11 unexpected exit code: " + $live11Proc.ExitCode) -ForegroundColor Yellow
        $safeLive11Out = Protect-CiDiagnosticOutput -Text $live11Proc.StdOut
        $safeLive11Err = Protect-CiDiagnosticOutput -Text $live11Proc.StdErr
        if (-not [string]::IsNullOrWhiteSpace($safeLive11Out)) {
            Write-Host ("[DIAG] LIVE-11 StdOut:`n" + $safeLive11Out) -ForegroundColor Yellow
        }
        if (-not [string]::IsNullOrWhiteSpace($safeLive11Err)) {
            Write-Host ("[DIAG] LIVE-11 StdErr:`n" + $safeLive11Err) -ForegroundColor Yellow
        }
        if (Test-Path -LiteralPath $masterReportJsonPath -PathType Leaf) {
            $safeLive11Rpt = Protect-CiDiagnosticOutput -Text ([System.IO.File]::ReadAllText($masterReportJsonPath, $utf8NoBom))
            Write-Host ("[DIAG] LIVE-11 master-migration-report.json:`n" + $safeLive11Rpt) -ForegroundColor Yellow
        }
    }
    Assert-LiveCondition ($live11Proc.ExitCode -eq 0) "LIVE-11: Approved Master_Migrate_SamAtt.ps1 failed (Exit=$($live11Proc.ExitCode))"
    $masterObj = ($live11Proc.StdOut) | ConvertFrom-Json
    $live11ManualStep = @($masterObj.steps | Where-Object { $_.stepId -eq "STEP_07_MANUAL" }) | Select-Object -First 1
    Assert-LiveCondition ($masterObj.overallStatus -eq "PASS") "LIVE-11: Master Migration overallStatus must be PASS"
    Assert-LiveCondition ($null -ne $live11ManualStep -and $live11ManualStep.status -eq "MANUAL_REQUIRED") "LIVE-11: STEP_07_MANUAL must honestly report MANUAL_REQUIRED"
    Assert-LiveCondition (Test-Path -LiteralPath $masterReportJsonPath -PathType Leaf) "LIVE-11: JSON migration report must be generated"
    Assert-LiveCondition (Test-Path -LiteralPath (Join-Path $masterRoot "State\master-migration-report.md") -PathType Leaf) "LIVE-11: Markdown migration report must be generated"
    Write-Host "[PASS] LIVE-11: Master_Migrate_SamAtt.ps1 Steps 01-08 + Approval Gate + JSON/Markdown reports verified." -ForegroundColor Green

    # -------------------------------------------------------------------------
    # NEGATIVE FAIL-CLOSED TESTS (NEG-01 .. NEG-16)
    # -------------------------------------------------------------------------
    # NEG-01: Missing private Runtime\Node\node.exe fails closed
    $noRtPkg = Join-Path $ciLiveRoot "neg_no_runtime_pkg"
    New-Item -ItemType Directory -Path $noRtPkg -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $extractVerify "approved-releases.json") -Destination (Join-Path $noRtPkg "approved-releases.json") -Force
    Invoke-LiveNegativeExpectFail -TestId "NEG-01" -ExpectedPattern "PRIVATE_RUNTIME_MISSING" -Action {
        & (Join-Path $extractVerify "Install.ps1") -InstallMode Fresh -ApplicationRoot (Join-Path $ciLiveRoot "neg01_dst") -SourcePackageDir $noRtPkg -ConfirmDatabaseTarget -SkipServiceRegistration -NonInteractive
    }

    # NEG-02: Tampered private node.exe fails runtime-manifest.json SHA-256 verification
    $tamperRtPkg = Join-Path $ciLiveRoot "neg_tamper_rt"
    New-Item -ItemType Directory -Path (Join-Path $tamperRtPkg "Runtime\Node") -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $extractVerify "Runtime\Node\node.exe") -Destination (Join-Path $tamperRtPkg "Runtime\Node\node.exe") -Force
    [System.IO.File]::WriteAllText((Join-Path $tamperRtPkg "Runtime\Node\runtime-manifest.json"), '{"nodeExeSha256":"0000000000000000000000000000000000000000000000000000000000000000"}', $utf8NoBom)
    Invoke-LiveNegativeExpectFail -TestId "NEG-02" -ExpectedPattern "PRIVATE_RUNTIME_HASH_MISMATCH|PRIVATE_RUNTIME_MISSING" -Action {
        & (Join-Path $extractVerify "Install.ps1") -InstallMode Fresh -ApplicationRoot (Join-Path $ciLiveRoot "neg02_dst") -SourcePackageDir $tamperRtPkg -ConfirmDatabaseTarget -SkipServiceRegistration -NonInteractive
    }

    # NEG-04: ZIP security rejects traversal, Windows reserved names, and case-colliding duplicates
    $badZip = Join-Path $ciLiveRoot "neg_bad_entries.zip"
    $zArch = [System.IO.Compression.ZipFile]::Open($badZip, [System.IO.Compression.ZipArchiveMode]::Create)
    $e1 = $zArch.CreateEntry("App/CON.txt")
    $sw1 = New-Object System.IO.StreamWriter($e1.Open())
    $sw1.Write("bad")
    $sw1.Dispose()
    $zArch.Dispose()
    Invoke-LiveNegativeExpectFail -TestId "NEG-04a" -ExpectedPattern "Windows reserved device name" -Action {
        [void](Assert-SamAttZipEntriesSafe -ZipPath $badZip)
    }

    $dupZip = Join-Path $ciLiveRoot "neg_dup_entries.zip"
    $zArch2 = [System.IO.Compression.ZipFile]::Open($dupZip, [System.IO.Compression.ZipArchiveMode]::Create)
    foreach ($n in @("App/Config.json", "App/config.json")) {
        $eD = $zArch2.CreateEntry($n)
        $swD = New-Object System.IO.StreamWriter($eD.Open())
        $swD.Write("{}")
        $swD.Dispose()
    }
    $zArch2.Dispose()
    Invoke-LiveNegativeExpectFail -TestId "NEG-04b" -ExpectedPattern "Duplicate or case-colliding" -Action {
        [void](Assert-SamAttZipEntriesSafe -ZipPath $dupZip)
    }

    # NEG-05: autoUpdate=true rejected
    $badPolPkg = Join-Path $ciLiveRoot "neg_autoupdate_true"
    New-Item -ItemType Directory -Path $badPolPkg -Force | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $badPolPkg "approved-releases.json"), '{"autoUpdate":true,"allowedRepository":"jk9krnvb6g-ai/Sam_Att-V2-Standalone"}', $utf8NoBom)
    Invoke-LiveNegativeExpectFail -TestId "NEG-05" -ExpectedPattern "AUTO_UPDATE_POLICY_VIOLATION" -Action {
        & (Join-Path $extractVerify "Install.ps1") -InstallMode Fresh -ApplicationRoot (Join-Path $ciLiveRoot "neg05_dst") -SourcePackageDir $badPolPkg -ConfirmDatabaseTarget -AllowLegacySystemRuntime -SkipServiceRegistration -NonInteractive
    }

    # NEG-07: Occupied HTTPS port fails closed in Fresh mode
    $busyPort = $TestHttpsPort + 20
    $tcpBlocker = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $busyPort)
    $tcpBlocker.Start()
    Invoke-LiveNegativeExpectFail -TestId "NEG-07" -ExpectedPattern "HTTPS_PORT_IN_USE" -Action {
        & (Join-Path $extractVerify "Install.ps1") -InstallMode Fresh -ApplicationRoot (Join-Path $ciLiveRoot "neg07_dst") -SourcePackageDir $extractVerify -HttpsPort $busyPort -ConfirmDatabaseTarget -SkipServiceRegistration -NonInteractive
    }
    $tcpBlocker.Stop()
    $tcpBlocker = $null

    # NEG-08: Nested overlapping migration paths rejected
    Invoke-LiveNegativeExpectFail -TestId "NEG-08" -ExpectedPattern "MIGRATION_NESTED_PATH_FORBIDDEN" -Action {
        & (Join-Path $extractVerify "Migrate.ps1") -Mode LegacyToUnified -LegacyRootDir $legacyRoot -TargetRoot (Join-Path $legacyRoot "SubFolderTarget") -DryRun
    }

    # NEG-09: IsolatedRecoveryTest targeting production DB name fails closed
    Invoke-LiveNegativeExpectFail -TestId "NEG-09" -ExpectedPattern "ISOLATED_RECOVERY_PROD_DB_FORBIDDEN" -Action {
        & (Join-Path $spaceAppRoot "Restore.ps1") -Mode IsolatedRecoveryTest -BackupPath $bkPlainOut.archivePath -ApplicationRoot $spaceAppRoot -TargetDatabase "samchuk_attendance_v2"
    }

    # NEG-10: IsolatedRecoveryTest rejects SQL dump with USE <other_db>
    $unsafeSqlDir = Join-Path $ciLiveRoot "neg_unsafe_sql_stage"
    New-Item -ItemType Directory -Path $unsafeSqlDir -Force | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $unsafeSqlDir "backup-manifest.json"), '{"schemaVersion":1,"backupType":"Database","hasDatabaseDump":true}', $utf8NoBom)
    [System.IO.File]::WriteAllText((Join-Path $unsafeSqlDir "dump.sql"), "USE production_db;`nDROP TABLE users;`n", $utf8NoBom)
    $unsafeSqlZip = Join-Path $ciLiveRoot "neg_unsafe_sql.zip"
    [System.IO.Compression.ZipFile]::CreateFromDirectory($unsafeSqlDir, $unsafeSqlZip)
    Invoke-LiveNegativeExpectFail -TestId "NEG-10" -ExpectedPattern "UNSAFE_SQL_DATABASE_SWITCH_BLOCKED" -Action {
        & (Join-Path $spaceAppRoot "Restore.ps1") -Mode IsolatedRecoveryTest -BackupPath $unsafeSqlZip -ApplicationRoot $spaceAppRoot -TargetDatabase "isolated_recovery_ci"
    }

    # NEG-11: RestoreDatabase against archive lacking DB dump fails closed
    Invoke-LiveNegativeExpectFail -TestId "NEG-11" -ExpectedPattern "RESTORE_ARTIFACT_MISSING" -Action {
        & (Join-Path $spaceAppRoot "Restore.ps1") -Mode RestoreDatabase -BackupPath $bkEncOut.archivePath -ApplicationRoot $spaceAppRoot -ConfirmRestore
    }

    # NEG-12: Live Restore without -ConfirmRestore fails closed
    Invoke-LiveNegativeExpectFail -TestId "NEG-12" -ExpectedPattern "RESTORE_CONFIRMATION_REQUIRED" -Action {
        & (Join-Path $spaceAppRoot "Restore.ps1") -Mode RestoreApplication -BackupPath $bkPlainOut.archivePath -ApplicationRoot $spaceAppRoot
    }

    # NEG-13: RollbackToLegacy blocked when dbSchemaCompatible = false
    [System.IO.File]::WriteAllText((Join-Path $migratedRoot "State\pre-migration-rollback.json"), '{"schemaVersion":1,"dbSchemaCompatible":false}', $utf8NoBom)
    Invoke-LiveNegativeExpectFail -TestId "NEG-13" -ExpectedPattern "ROLLBACK_BLOCKED_DB_INCOMPATIBLE" -Action {
        & (Join-Path $extractVerify "Migrate.ps1") -Mode RollbackToLegacy -TargetRoot $migratedRoot -LegacyRootDir $legacyRoot -SkipServiceRegistration
    }

    # NEG-14: Master_Migrate_SamAtt.ps1 with wrong SHA-256 blocks EVEN WHEN -ApproveProductionMigration is supplied (must exit 1, never 0 or 2)
    $neg14Root = Join-Path $ciLiveRoot "neg14_dst"
    $neg14ReportJsonPath = Join-Path $neg14Root "State\master-migration-report.json"
    $neg14Args = @(
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy", "Bypass",
        "-File", $masterScriptPath,
        "-ReleasePackagePath", $resolvedZip,
        "-ExpectedPackageSha256", "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
        "-TargetRoot", $neg14Root,
        "-LegacyRootDir", $legacyRoot,
        "-ApproveProductionMigration",
        "-SkipServiceRegistration",
        "-NonInteractive",
        "-Json"
    )
    $neg14Proc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments $neg14Args -WorkingDirectory $extractVerify -FailureCode "LIVE_CI_NEG14_EXEC_FAILED"
    if ($neg14Proc.ExitCode -ne 1) {
        Write-Host ("[DIAG] NEG-14 unexpected exit code: " + $neg14Proc.ExitCode) -ForegroundColor Yellow
        $safeNeg14Out = Protect-CiDiagnosticOutput -Text $neg14Proc.StdOut
        $safeNeg14Err = Protect-CiDiagnosticOutput -Text $neg14Proc.StdErr
        if (-not [string]::IsNullOrWhiteSpace($safeNeg14Out)) { Write-Host ("[DIAG] NEG-14 StdOut:`n" + $safeNeg14Out) -ForegroundColor Yellow }
        if (-not [string]::IsNullOrWhiteSpace($safeNeg14Err)) { Write-Host ("[DIAG] NEG-14 StdErr:`n" + $safeNeg14Err) -ForegroundColor Yellow }
    }
    Assert-LiveCondition ($neg14Proc.ExitCode -eq 1) "NEG-14: Master_Migrate_SamAtt.ps1 must exit 1 (not 0 or 2) when SHA-256 fails even with -ApproveProductionMigration (got $($neg14Proc.ExitCode))"
    Assert-LiveCondition (Test-Path -LiteralPath $neg14ReportJsonPath -PathType Leaf) "NEG-14: Master Migration JSON report must be written on SHA-256 failure"
    $neg14ReportObj = ([System.IO.File]::ReadAllText($neg14ReportJsonPath, $utf8NoBom)) | ConvertFrom-Json
    $neg14Step01 = @($neg14ReportObj.steps | Where-Object { $_.stepId -eq "STEP_01" }) | Select-Object -First 1
    $neg14GateStep = @($neg14ReportObj.steps | Where-Object { $_.stepId -eq "APPROVAL_GATE" }) | Select-Object -First 1
    $neg14Step06 = @($neg14ReportObj.steps | Where-Object { $_.stepId -eq "STEP_06" }) | Select-Object -First 1
    Assert-LiveCondition ($null -ne $neg14Step01 -and $neg14Step01.status -eq "FAIL" -and $null -ne $neg14GateStep -and $neg14GateStep.status -eq "BLOCKED" -and $null -ne $neg14Step06 -and $neg14Step06.status -eq "SKIPPED") "NEG-14: Failed SHA-256 must fail STEP_01, block APPROVAL_GATE, and skip STEP_06"
    Assert-LiveCondition (-not (Test-Path -LiteralPath (Join-Path $neg14Root "App\server.ts"))) "NEG-14: Failed SHA-256 gate must not deploy App files"
    Write-Host "[PASS] NEG-14: Master Migration failed gate cannot be bypassed by -ApproveProductionMigration (Exit=1)." -ForegroundColor Green

    # NEG-16: Insufficient disk space fails closed in Backup.ps1
    Invoke-LiveNegativeExpectFail -TestId "NEG-16" -ExpectedPattern "INSUFFICIENT_DISK_SPACE" -Action {
        & (Join-Path $spaceAppRoot "Backup.ps1") -BackupType Application -ApplicationRoot $spaceAppRoot -MinimumFreeSpaceMB 99999999
    }

    # =========================================================================
    # HOTFIX #08: WEB UPDATE CENTER PRODUCTION ENABLEMENT LIVE VERIFICATION
    # =========================================================================
    $hf08TestTaskName = "SamAttCiUpdateWorkerTest"

    # HF08-01: Install.ps1 & Migrate.ps1 populate canonical Update\Engine\verifier while keeping Web Update OFF & autoUpdate=false
    $spaceVerifierDir = Join-Path $spaceAppRoot "Update\Engine\verifier"
    $spaceVerCli = Join-Path $spaceVerifierDir "backend\src\modules\deployment\cli-stage.ts"
    $spaceVerTsx = Join-Path $spaceVerifierDir "node_modules\tsx\dist\loader.mjs"
    $migVerifierDir = Join-Path $migratedRoot "Update\Engine\verifier"
    $migVerCli = Join-Path $migVerifierDir "backend\src\modules\deployment\cli-stage.ts"
    $migVerTsx = Join-Path $migVerifierDir "node_modules\tsx\dist\loader.mjs"

    Assert-LiveCondition (Test-Path -LiteralPath (Join-Path $spaceAppRoot "Update\Engine\UpdateWorker.ps1") -PathType Leaf) "HF08-01: Install must populate Update\Engine\UpdateWorker.ps1"
    Assert-LiveCondition (Test-Path -LiteralPath (Join-Path $spaceAppRoot "Update\Engine\Register_UpdateWorker.ps1") -PathType Leaf) "HF08-01: Install must populate Update\Engine\Register_UpdateWorker.ps1"
    Assert-LiveCondition (Test-Path -LiteralPath $spaceVerCli -PathType Leaf) "HF08-01: Install must populate Update\Engine\verifier\backend\src\modules\deployment\cli-stage.ts"
    Assert-LiveCondition (Test-Path -LiteralPath $spaceVerTsx -PathType Leaf) "HF08-01: Install must populate Update\Engine\verifier\node_modules\tsx\dist\loader.mjs"
    Assert-LiveCondition (-not (Test-Path -LiteralPath (Join-Path $spaceVerifierDir "cli-stage.ts"))) "HF08-01: Must NOT stage legacy flattened Update\Engine\verifier\cli-stage.ts"
    foreach ($verCfgRel in @("backend\src\config\release.ts", "backend\src\config\env.ts", "backend\src\config\rootResolver.ts")) {
        Assert-LiveCondition (Test-Path -LiteralPath (Join-Path $spaceAppRoot ("App\" + $verCfgRel)) -PathType Leaf) ("HF08-01: Installed App missing " + $verCfgRel)
        Assert-LiveCondition (Test-Path -LiteralPath (Join-Path $spaceVerifierDir $verCfgRel) -PathType Leaf) ("HF08-01: Installed verifier missing " + $verCfgRel)
        Assert-LiveCondition (Test-Path -LiteralPath (Join-Path $migratedRoot ("App\" + $verCfgRel)) -PathType Leaf) ("HF08-01: Migrated App missing " + $verCfgRel)
        Assert-LiveCondition (Test-Path -LiteralPath (Join-Path $migVerifierDir $verCfgRel) -PathType Leaf) ("HF08-01: Migrated verifier missing " + $verCfgRel)
    }
    Assert-LiveCondition (Test-Path -LiteralPath (Join-Path $spaceVerifierDir "node_modules\esbuild\package.json") -PathType Leaf) "HF08-01: Installed verifier missing node_modules\esbuild\package.json"
    Assert-LiveCondition (Test-Path -LiteralPath (Join-Path $spaceVerifierDir "node_modules\dotenv\package.json") -PathType Leaf) "HF08-01: Installed verifier missing node_modules\dotenv\package.json"
    Assert-LiveCondition (Test-Path -LiteralPath (Join-Path $spaceVerifierDir "node_modules\mysql2\promise.js") -PathType Leaf) "HF08-01: Installed verifier missing node_modules\mysql2\promise.js"
    $spaceEsbuildBins = @(Get-ChildItem -LiteralPath (Join-Path $spaceVerifierDir "node_modules\@esbuild") -Filter "package.json" -Recurse -File -ErrorAction SilentlyContinue)
    Assert-LiveCondition ($spaceEsbuildBins.Count -ge 1) "HF08-01: Installed verifier missing @esbuild platform binary package"
    $leakedAppSecrets = @(Get-ChildItem -LiteralPath (Join-Path $spaceAppRoot "App") -Include @(".env", ".env.local", ".env.production", "*.key", "*.crt") -Recurse -File -Force -ErrorAction SilentlyContinue)
    Assert-LiveCondition ($leakedAppSecrets.Count -eq 0) ("HF08-01: App directory must never receive secret files: " + (($leakedAppSecrets | ForEach-Object { $_.FullName }) -join ", "))
    $spaceVerAudit = Test-SamAttUpdateVerifierComplete -VerifierDir $spaceVerifierDir -CheckNoReparsePoint
    Assert-LiveCondition ($spaceVerAudit.Complete) ("HF08-01: Installed verifier closure incomplete: " + ($spaceVerAudit.MissingItems -join ", "))

    Assert-LiveCondition (Test-Path -LiteralPath (Join-Path $migratedRoot "Update\Engine\UpdateWorker.ps1") -PathType Leaf) "HF08-01: Migrate must populate Update\Engine\UpdateWorker.ps1"
    Assert-LiveCondition (Test-Path -LiteralPath (Join-Path $migratedRoot "Update\Engine\Register_UpdateWorker.ps1") -PathType Leaf) "HF08-01: Migrate must populate Update\Engine\Register_UpdateWorker.ps1"
    Assert-LiveCondition (Test-Path -LiteralPath $migVerCli -PathType Leaf) "HF08-01: Migrate must populate Update\Engine\verifier\backend\src\modules\deployment\cli-stage.ts"
    Assert-LiveCondition (Test-Path -LiteralPath $migVerTsx -PathType Leaf) "HF08-01: Migrate must populate Update\Engine\verifier\node_modules\tsx\dist\loader.mjs"
    Assert-LiveCondition (-not (Test-Path -LiteralPath (Join-Path $migVerifierDir "cli-stage.ts"))) "HF08-01: Migrate must NOT stage legacy flattened Update\Engine\verifier\cli-stage.ts"
    $migVerAudit = Test-SamAttUpdateVerifierComplete -VerifierDir $migVerifierDir -CheckNoReparsePoint
    Assert-LiveCondition ($migVerAudit.Complete) ("HF08-01: Migrated verifier closure incomplete: " + ($migVerAudit.MissingItems -join ", "))

    $hf08PolicyPath = Join-Path $spaceAppRoot "Update\Policy\approved-releases.json"
    Assert-LiveCondition (Test-Path -LiteralPath $hf08PolicyPath -PathType Leaf) "HF08-01: Update\Policy\approved-releases.json must exist"
    $hf08PolicyObj = ([System.IO.File]::ReadAllText($hf08PolicyPath, $utf8NoBom)) | ConvertFrom-Json
    Assert-LiveCondition ($hf08PolicyObj.autoUpdate -eq $false) "HF08-01: autoUpdate must default to false"
    Assert-LiveCondition (Test-Path -LiteralPath (Join-Path $spaceAppRoot "Config\.env") -PathType Leaf) "HF08-01: Protected Config\.env must remain preserved at Config\.env"
    $hf08EnvRaw = [System.IO.File]::ReadAllText((Join-Path $spaceAppRoot "Config\.env"), $utf8NoBom)
    Assert-LiveCondition ($hf08EnvRaw -notmatch '(?m)^SAM_ATT_WEB_UPDATE_ENABLED\s*=\s*true\s*$') "HF08-01: SAM_ATT_WEB_UPDATE_ENABLED must remain false by default"

    # HF08-01 Smoke: Execute installed canonical verifier directly with private Node.js runtime (strictly read-only)
    $spacePrivateNode = Join-Path $spaceAppRoot "Runtime\Node\node.exe"
    $spaceVerLoaderUri = ConvertTo-SamAttNodeFileUri -Path $spaceVerTsx
    $hf08SmokePolicyPath = Join-Path $ciLiveRoot "hf08_verifier_smoke_policy.json"
    $hf08SmokeCommit = "a" * 40
    $hf08SmokeArchiveSha = "b" * 64
    $hf08SmokePolicyJson = '{"schemaVersion":1,"autoUpdate":false,"allowedRepository":"jk9krnvb6g-ai/Sam_Att-V2-Standalone","allowedBranch":"main","updatedAt":"2026-12-16T00:00:00.000Z","approvedReleases":[{"id":"hf08-verifier-smoke","version":"2.0.0","releaseTag":"v2.0.0","commitSha":"' + $hf08SmokeCommit + '","artifactSha256":"' + $hf08SmokeArchiveSha + '","minSchemaVersion":"006","publishedAt":"2026-12-16T00:00:00.000Z","provenance":"hf08-smoke","notesThai":"smoke","rollbackAllowed":true,"releaseCapability":"SCANNER_TIME_CAPABLE"}]}'
    [System.IO.File]::WriteAllText($hf08SmokePolicyPath, $hf08SmokePolicyJson, $utf8NoBom)
    try {
        $verSmokeOkProc = Invoke-CiNativeProcessSafe -Executable $spacePrivateNode -Arguments @(
            "--import", $spaceVerLoaderUri,
            $spaceVerCli,
            "verify-release",
            "--policy", $hf08SmokePolicyPath,
            "--release-id", "hf08-verifier-smoke"
        ) -WorkingDirectory $spaceVerifierDir -FailureCode "LIVE_CI_HF08_01_SMOKE_FAILED"
        Assert-LiveCondition ($verSmokeOkProc.ExitCode -eq 0) ("HF08-01: Private Node verifier smoke must exit 0 (got " + $verSmokeOkProc.ExitCode + "): " + $verSmokeOkProc.StdErr)
        $verSmokeOkObj = ($verSmokeOkProc.StdOut | ConvertFrom-Json)
        Assert-LiveCondition ($verSmokeOkObj.ok -eq $true -and $verSmokeOkObj.approvedEntry.id -eq "hf08-verifier-smoke") "HF08-01: Verifier smoke must return ok=true for approved test entry"

        $verSmokeProdProc = Invoke-CiNativeProcessSafe -Executable $spacePrivateNode -Arguments @(
            "--import", $spaceVerLoaderUri,
            $spaceVerCli,
            "verify-release",
            "--policy", $hf08PolicyPath,
            "--release-id", "__hf08_unapproved_probe__"
        ) -WorkingDirectory $spaceVerifierDir -FailureCode "LIVE_CI_HF08_01_PROD_SMOKE_FAILED"
        Assert-LiveCondition ($verSmokeProdProc.ExitCode -ne 0) "HF08-01: Unapproved release verify-release probe must fail closed"
        $verSmokeProdObj = ($verSmokeProdProc.StdErr | ConvertFrom-Json)
        Assert-LiveCondition ($verSmokeProdObj.errorCode -eq "RELEASE_NOT_APPROVED") ("HF08-01: Production policy verifier probe must fail with RELEASE_NOT_APPROVED (got " + $verSmokeProdProc.StdErr + ")")
    } finally {
        Remove-Item -LiteralPath $hf08SmokePolicyPath -Force -ErrorAction SilentlyContinue
    }
    Write-Host "[PASS] HF08-01: Canonical Update\Engine\verifier populated on Install & Migrate, private Node smoke passed, Web Update OFF, autoUpdate=false." -ForegroundColor Green

    # HF08-02: Register_UpdateWorker.ps1 -Action Register -DryRun -Json on path with spaces
    $hf08RegScript = Join-Path $spaceAppRoot "Update\Engine\Register_UpdateWorker.ps1"
    $hf08DryProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments @(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $hf08RegScript,
        "-Action", "Register",
        "-ApplicationRoot", $spaceAppRoot,
        "-TaskName", $hf08TestTaskName,
        "-ServiceName", $TestServiceName,
        "-DryRun", "-Json"
    ) -WorkingDirectory $spaceAppRoot -FailureCode "LIVE_CI_HF08_02_FAILED"
    Assert-LiveCondition ($hf08DryProc.ExitCode -eq 0) ("HF08-02: DryRun Register_UpdateWorker must exit 0 (got " + $hf08DryProc.ExitCode + "): " + $hf08DryProc.StdErr)
    $hf08DryObj = ($hf08DryProc.StdOut | ConvertFrom-Json)
    Assert-LiveCondition ($hf08DryObj.dryRun -eq $true -and $hf08DryObj.autoUpdate -eq $false -and $hf08DryObj.taskRegistered -eq $false -and $hf08DryObj.runtimeVerified -eq $true -and $hf08DryObj.nodeIsPrivate -eq $true -and $hf08DryObj.nodeVersion -eq "v26.13.1" -and $hf08DryObj.nodeArch -eq "x64" -and $hf08DryObj.securityBoundaryAudited -eq $false -and $hf08DryObj.securityBoundaryPlanned -eq $true -and $hf08DryObj.securityBoundaryPassed -eq $false -and $hf08DryObj.productionReady -eq $false) "HF08-02: DryRun must verify private v26.13.1 x64 runtime, mark security boundary planned/not-audited, keep taskRegistered=false, productionReady=false, and autoUpdate=false"
    Write-Host "[PASS] HF08-02: Register_UpdateWorker.ps1 -DryRun validated path with spaces and Private Runtime." -ForegroundColor Green

    # HF08-03: Live Register_UpdateWorker.ps1 -Action Register + Verify with SID ACLs and Security Boundary Audit
    $hf08RegProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments @(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $hf08RegScript,
        "-Action", "Register",
        "-ApplicationRoot", $spaceAppRoot,
        "-TaskName", $hf08TestTaskName,
        "-ServiceName", $TestServiceName,
        "-Json"
    ) -WorkingDirectory $spaceAppRoot -FailureCode "LIVE_CI_HF08_03_FAILED"
    Assert-LiveCondition ($hf08RegProc.ExitCode -eq 0) ("HF08-03: Register_UpdateWorker Register must exit 0 (got " + $hf08RegProc.ExitCode + "): " + $hf08RegProc.StdErr)
    $hf08RegObj = ($hf08RegProc.StdOut | ConvertFrom-Json)
    Assert-LiveCondition ($hf08RegObj.ok -eq $true -and $hf08RegObj.taskRegistered -eq $true -and $hf08RegObj.securityBoundaryPassed -eq $true -and $hf08RegObj.verifierStaged -eq $true) "HF08-03: Register must pass security boundary with verifierStaged=true and register Scheduled Task"
    $hf08RegStatePath = Join-Path $spaceAppRoot "State\worker-registration.json"
    Assert-LiveCondition (Test-Path -LiteralPath $hf08RegStatePath -PathType Leaf) "HF08-03: State\worker-registration.json must exist"
    Write-Host "[PASS] HF08-03: Live Update Worker registered with SID ACLs and verified security boundary." -ForegroundColor Green

    # HF08-04: Register_UpdateWorker.ps1 -Action Verify
    $hf08VerProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments @(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $hf08RegScript,
        "-Action", "Verify",
        "-ApplicationRoot", $spaceAppRoot,
        "-TaskName", $hf08TestTaskName,
        "-ServiceName", $TestServiceName,
        "-Json"
    ) -WorkingDirectory $spaceAppRoot -FailureCode "LIVE_CI_HF08_04_FAILED"
    Assert-LiveCondition ($hf08VerProc.ExitCode -eq 0) ("HF08-04: Register_UpdateWorker Verify must exit 0 (got " + $hf08VerProc.ExitCode + "): " + $hf08VerProc.StdErr)
    $hf08VerObj = ($hf08VerProc.StdOut | ConvertFrom-Json)
    Assert-LiveCondition ($hf08VerObj.ok -eq $true -and $hf08VerObj.taskRegistered -eq $true -and $hf08VerObj.verifierStaged -eq $true -and $hf08VerObj.autoUpdate -eq $false) "HF08-04: Verify must confirm registered task, complete verifierStaged=true, and autoUpdate=false"
    Write-Host "[PASS] HF08-04: Register_UpdateWorker.ps1 -Action Verify passed." -ForegroundColor Green

    # HF08-05: Execute UpdateWorker.ps1 -SingleRun and verify fresh truthful heartbeat written
    $hf08WorkerScript = Join-Path $spaceAppRoot "Update\Engine\UpdateWorker.ps1"
    $hf08RunProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments @(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $hf08WorkerScript,
        "-ApplicationRoot", $spaceAppRoot,
        "-ServiceName", $TestServiceName,
        "-HttpsPort", "$TestHttpsPort",
        "-SingleRun"
    ) -WorkingDirectory $spaceAppRoot -FailureCode "LIVE_CI_HF08_05_FAILED"
    Assert-LiveCondition ($hf08RunProc.ExitCode -eq 0) ("HF08-05: UpdateWorker.ps1 -SingleRun must exit 0 (got " + $hf08RunProc.ExitCode + "): " + $hf08RunProc.StdErr)
    $hf08HbMain = Join-Path $spaceAppRoot "State\worker_heartbeat.json"
    $hf08HbMirror = Join-Path $spaceAppRoot "Update\state\worker_heartbeat.json"
    Assert-LiveCondition (Test-Path -LiteralPath $hf08HbMain -PathType Leaf) "HF08-05: State\worker_heartbeat.json must be written"
    Assert-LiveCondition (Test-Path -LiteralPath $hf08HbMirror -PathType Leaf) "HF08-05: Update\state\worker_heartbeat.json mirror must be written"
    $hf08HbObj = ([System.IO.File]::ReadAllText($hf08HbMain, $utf8NoBom)) | ConvertFrom-Json
    Assert-LiveCondition ($hf08HbObj.workerStatus -eq "ONLINE" -and $hf08HbObj.autoUpdate -eq $false -and $hf08HbObj.policyValid -eq $true) "HF08-05: Heartbeat must report ONLINE, autoUpdate=false, policyValid=true"
    Write-Host "[PASS] HF08-05: UpdateWorker.ps1 -SingleRun executed cleanly and wrote verified heartbeat." -ForegroundColor Green

    # HF08-06: Repair (restoring deleted worker script, verifier cli-stage.ts, backend\src\config\env.ts, and mysql2 dependency) & Unregister lifecycle
    $spaceVerEnvTs = Join-Path $spaceVerifierDir "backend\src\config\env.ts"
    $spaceVerMysqlPromise = Join-Path $spaceVerifierDir "node_modules\mysql2\promise.js"
    Remove-Item -LiteralPath $hf08WorkerScript -Force
    Remove-Item -LiteralPath $spaceVerCli -Force
    Remove-Item -LiteralPath $spaceVerEnvTs -Force
    Remove-Item -LiteralPath $spaceVerMysqlPromise -Force
    Assert-LiveCondition ((-not (Test-Path -LiteralPath $hf08WorkerScript)) -and (-not (Test-Path -LiteralPath $spaceVerCli)) -and (-not (Test-Path -LiteralPath $spaceVerEnvTs)) -and (-not (Test-Path -LiteralPath $spaceVerMysqlPromise))) "HF08-06: Deleted worker script, verifier cli-stage.ts, backend\src\config\env.ts, and mysql2 dependency before repair"
    $hf08RepairProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments @(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", (Join-Path $extractVerify "scripts\Register_UpdateWorker.ps1"),
        "-Action", "Repair",
        "-ApplicationRoot", $spaceAppRoot,
        "-TaskName", $hf08TestTaskName,
        "-ServiceName", $TestServiceName,
        "-Json"
    ) -WorkingDirectory $extractVerify -FailureCode "LIVE_CI_HF08_06_REPAIR_FAILED"
    Assert-LiveCondition ($hf08RepairProc.ExitCode -eq 0) ("HF08-06: Repair must exit 0 (got " + $hf08RepairProc.ExitCode + "): " + $hf08RepairProc.StdErr)
    $hf08RepairObj = ($hf08RepairProc.StdOut | ConvertFrom-Json)
    Assert-LiveCondition ($hf08RepairObj.verifierStaged -eq $true -and $hf08RepairObj.securityBoundaryPassed -eq $true) "HF08-06: Repair must report verifierStaged=true and securityBoundaryPassed=true"
    Assert-LiveCondition (Test-Path -LiteralPath $hf08WorkerScript -PathType Leaf) "HF08-06: Repair must restore Update\Engine\UpdateWorker.ps1"
    Assert-LiveCondition (Test-Path -LiteralPath $spaceVerCli -PathType Leaf) "HF08-06: Repair must restore Update\Engine\verifier\backend\src\modules\deployment\cli-stage.ts"
    Assert-LiveCondition (Test-Path -LiteralPath $spaceVerEnvTs -PathType Leaf) "HF08-06: Repair must restore Update\Engine\verifier\backend\src\config\env.ts"
    Assert-LiveCondition (Test-Path -LiteralPath $spaceVerMysqlPromise -PathType Leaf) "HF08-06: Repair must restore Update\Engine\verifier\node_modules\mysql2\promise.js"
    $postRepairVerAudit = Test-SamAttUpdateVerifierComplete -VerifierDir $spaceVerifierDir -CheckNoReparsePoint
    Assert-LiveCondition ($postRepairVerAudit.Complete) ("HF08-06: Repair must restore complete verifier closure: " + ($postRepairVerAudit.MissingItems -join ", "))

    $hf08UnregProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments @(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $hf08RegScript,
        "-Action", "Unregister",
        "-ApplicationRoot", $spaceAppRoot,
        "-TaskName", $hf08TestTaskName,
        "-ServiceName", $TestServiceName,
        "-Json"
    ) -WorkingDirectory $spaceAppRoot -FailureCode "LIVE_CI_HF08_06_UNREG_FAILED"
    Assert-LiveCondition ($hf08UnregProc.ExitCode -eq 0) ("HF08-06: Unregister must exit 0 (got " + $hf08UnregProc.ExitCode + "): " + $hf08UnregProc.StdErr)
    $hf08UnregObj = ($hf08UnregProc.StdOut | ConvertFrom-Json)
    Assert-LiveCondition ($hf08UnregObj.taskRegistered -eq $false) "HF08-06: Unregister must remove Scheduled Task cleanly"
    Write-Host "[PASS] HF08-06: Register_UpdateWorker.ps1 Repair and Unregister verified." -ForegroundColor Green

    # HF08-07: Negative security boundary, missing verifier/dependency fail-closed, & explicit DB dump tool checks
    $origPolicyRaw = [System.IO.File]::ReadAllText($hf08PolicyPath, $utf8NoBom)
    try {
        [System.IO.File]::WriteAllText($hf08PolicyPath, '{"schemaVersion":1,"autoUpdate":true,"allowedRepository":"jk9krnvb6g-ai/Sam_Att-V2-Standalone","allowedBranch":"main","approvedReleases":[]}', $utf8NoBom)
        Invoke-LiveNegativeExpectFail -TestId "HF08-07A" -ExpectedPattern "AUTO_UPDATE_POLICY_VIOLATION" -Action {
            & $hf08RegScript -Action Register -ApplicationRoot $spaceAppRoot -TaskName $hf08TestTaskName -ServiceName $TestServiceName
        }
    } finally {
        [System.IO.File]::WriteAllText($hf08PolicyPath, $origPolicyRaw, $utf8NoBom)
    }

    Invoke-LiveNegativeExpectFail -TestId "HF08-07B" -ExpectedPattern "DB_TOOL_EXPLICIT_PATH_NOT_FOUND" -Action {
        $null = Resolve-SamAttDatabaseToolPath -ToolKind "Dump" -ExplicitPath (Join-Path $ciLiveRoot "missing-mariadb-dump.exe") -ApplicationRoot $spaceAppRoot
    }

    $hf08MissingRtRoot = Join-Path $ciLiveRoot "hf08_missing_rt_target"
    Invoke-LiveNegativeExpectFail -TestId "HF08-07C" -ExpectedPattern "WORKER_NODE_RUNTIME_MISSING" -Action {
        & $hf08RegScript -Action Register -ApplicationRoot $hf08MissingRtRoot -TaskName $hf08TestTaskName -ServiceName $TestServiceName -DryRun
    }
    Assert-LiveCondition (-not (Test-Path -LiteralPath $hf08MissingRtRoot)) "HF08-07C: Failed strict DryRun must not create target directory"

    # HF08-07D: Missing verifier cli-stage.ts fails closed at Verify gate
    $hiddenVerCli = $spaceVerCli + ".hf08bak"
    Move-Item -LiteralPath $spaceVerCli -Destination $hiddenVerCli -Force
    try {
        $hf08MissVerProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", $hf08RegScript,
            "-Action", "Verify",
            "-ApplicationRoot", $spaceAppRoot,
            "-TaskName", $hf08TestTaskName,
            "-ServiceName", $TestServiceName,
            "-Json"
        ) -WorkingDirectory $spaceAppRoot -FailureCode "LIVE_CI_HF08_07D_FAILED"
        Assert-LiveCondition ($hf08MissVerProc.ExitCode -ne 0) "HF08-07D: Verify must exit non-zero when verifier cli-stage.ts is missing"
        $hf08MissVerObj = ($hf08MissVerProc.StdOut | ConvertFrom-Json)
        Assert-LiveCondition ((-not $hf08MissVerObj.ok) -and (-not $hf08MissVerObj.verifierStaged) -and (($hf08MissVerObj.securityViolations -join " | ") -match "WORKER_VERIFIER_MISSING")) ("HF08-07D: Missing verifier must report WORKER_VERIFIER_MISSING, got: " + ($hf08MissVerObj.securityViolations -join " | "))
    } finally {
        if (Test-Path -LiteralPath $hiddenVerCli -PathType Leaf) {
            Move-Item -LiteralPath $hiddenVerCli -Destination $spaceVerCli -Force
        }
    }

    # HF08-07E: Missing verifier transitive dependency (mysql2/promise.js) fails closed at Verify gate
    $hiddenMysqlPromise = $spaceVerMysqlPromise + ".hf08bak"
    Move-Item -LiteralPath $spaceVerMysqlPromise -Destination $hiddenMysqlPromise -Force
    try {
        $hf08MissDepProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", $hf08RegScript,
            "-Action", "Verify",
            "-ApplicationRoot", $spaceAppRoot,
            "-TaskName", $hf08TestTaskName,
            "-ServiceName", $TestServiceName,
            "-Json"
        ) -WorkingDirectory $spaceAppRoot -FailureCode "LIVE_CI_HF08_07E_FAILED"
        Assert-LiveCondition ($hf08MissDepProc.ExitCode -ne 0) "HF08-07E: Verify must exit non-zero when verifier mysql2 dependency is missing"
        $hf08MissDepObj = ($hf08MissDepProc.StdOut | ConvertFrom-Json)
        Assert-LiveCondition ((-not $hf08MissDepObj.ok) -and (-not $hf08MissDepObj.verifierStaged) -and (($hf08MissDepObj.securityViolations -join " | ") -match "WORKER_VERIFIER_DEPENDENCY_MISSING")) ("HF08-07E: Missing verifier dependency must report WORKER_VERIFIER_DEPENDENCY_MISSING, got: " + ($hf08MissDepObj.securityViolations -join " | "))
    } finally {
        if (Test-Path -LiteralPath $hiddenMysqlPromise -PathType Leaf) {
            Move-Item -LiteralPath $hiddenMysqlPromise -Destination $spaceVerMysqlPromise -Force
        }
    }

    # HF08-07E2: Missing backend\src\config\env.ts fails closed at Verify AND Register without task registration
    $hiddenVerEnvTs = $spaceVerEnvTs + ".hf08bak"
    Move-Item -LiteralPath $spaceVerEnvTs -Destination $hiddenVerEnvTs -Force
    try {
        $hf08MissCfgProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", $hf08RegScript,
            "-Action", "Verify",
            "-ApplicationRoot", $spaceAppRoot,
            "-TaskName", $hf08TestTaskName,
            "-ServiceName", $TestServiceName,
            "-Json"
        ) -WorkingDirectory $spaceAppRoot -FailureCode "LIVE_CI_HF08_07E2_VERIFY_FAILED"
        Assert-LiveCondition ($hf08MissCfgProc.ExitCode -ne 0) "HF08-07E2: Verify must exit non-zero when verifier backend\src\config\env.ts is missing"
        $hf08MissCfgObj = ($hf08MissCfgProc.StdOut | ConvertFrom-Json)
        Assert-LiveCondition ((-not $hf08MissCfgObj.ok) -and (-not $hf08MissCfgObj.verifierStaged) -and (($hf08MissCfgObj.securityViolations -join " | ") -match 'WORKER_VERIFIER_DEPENDENCY_MISSING') -and (($hf08MissCfgObj.securityViolations -join " | ") -match 'backend\\src\\config\\env\.ts')) ("HF08-07E2: Missing verifier config/env.ts must report WORKER_VERIFIER_DEPENDENCY_MISSING, got: " + ($hf08MissCfgObj.securityViolations -join " | "))
    } finally {
        if (Test-Path -LiteralPath $hiddenVerEnvTs -PathType Leaf) {
            Move-Item -LiteralPath $hiddenVerEnvTs -Destination $spaceVerEnvTs -Force
        }
    }

    $extEnvTs = Join-Path $extractVerify "backend\src\config\env.ts"
    $hiddenExtEnvTs = $extEnvTs + ".hf08bak"
    $hf08BrokenRegTarget = Join-Path $ciLiveRoot "hf08_broken_reg_target"
    $hf08BrokenTaskName = $hf08TestTaskName + "Neg"
    New-Item -ItemType Directory -Path (Join-Path $hf08BrokenRegTarget "Runtime\Node") -Force | Out-Null
    New-Item -ItemType Directory -Path (Join-Path $hf08BrokenRegTarget "Config") -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $spaceAppRoot "Runtime\Node\*") -Destination (Join-Path $hf08BrokenRegTarget "Runtime\Node") -Recurse -Force
    Copy-Item -LiteralPath (Join-Path $spaceAppRoot "Config\.env") -Destination (Join-Path $hf08BrokenRegTarget "Config\.env") -Force
    Move-Item -LiteralPath $extEnvTs -Destination $hiddenExtEnvTs -Force
    try {
        Invoke-LiveNegativeExpectFail -TestId "HF08-07E2-REG" -ExpectedPattern "WORKER_VERIFIER_DEPENDENCY_MISSING" -Action {
            & $hf08RegScript -Action Register -ApplicationRoot $hf08BrokenRegTarget -SourceRoot $extractVerify -TaskName $hf08BrokenTaskName -ServiceName $TestServiceName
        }
        $negTask = Get-ScheduledTask -TaskName $hf08BrokenTaskName -ErrorAction SilentlyContinue
        Assert-LiveCondition ($null -eq $negTask) "HF08-07E2: Failed Register must NOT leave a Scheduled Task registered"
    } finally {
        if (Test-Path -LiteralPath $hiddenExtEnvTs -PathType Leaf) {
            Move-Item -LiteralPath $hiddenExtEnvTs -Destination $extEnvTs -Force
        }
        Remove-Item -LiteralPath $hf08BrokenRegTarget -Recurse -Force -ErrorAction SilentlyContinue
    }

    # Unapproved / malformed request placed in pending must be rejected by UpdateWorker.ps1 into rejected/
    $hf08BadReqPath = Join-Path $spaceAppRoot "Update\Requests\pending\req_hf08_unapproved.json"
    [System.IO.File]::WriteAllText($hf08BadReqPath, '{"schemaVersion":1,"requestId":"req_hf08_bad_0001","jobId":"job_hf08_bad_0001","operation":"UPDATE","approvedReleaseId":"rel-unapproved","repository":"jk9krnvb6g-ai/Sam_Att-V2-Standalone","branch":"main","targetCommitSha":"1111111111111111111111111111111111111111","nonce":"nonce_hf08_bad_0001","requestHash":"0000000000000000000000000000000000000000000000000000000000000000"}', $utf8NoBom)
    $hf08RejProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments @(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $hf08WorkerScript,
        "-ApplicationRoot", $spaceAppRoot,
        "-ServiceName", $TestServiceName,
        "-HttpsPort", "$TestHttpsPort",
        "-SingleRun"
    ) -WorkingDirectory $spaceAppRoot -FailureCode "LIVE_CI_HF08_07F_FAILED"
    Assert-LiveCondition ($hf08RejProc.ExitCode -eq 0) "HF08-07F: UpdateWorker.ps1 must handle bad pending request without crashing"
    Assert-LiveCondition (-not (Test-Path -LiteralPath $hf08BadReqPath)) "HF08-07F: Bad request must be removed from pending/"
    $hf08RejFiles = @(Get-ChildItem -LiteralPath (Join-Path $spaceAppRoot "Update\Requests\rejected") -Filter "*req_hf08_unapproved*" -File -ErrorAction SilentlyContinue)
    Assert-LiveCondition ($hf08RejFiles.Count -ge 1) "HF08-07F: Tampered/unapproved request must be moved into Update\Requests\rejected"
    Write-Host "[PASS] HF08-07: Negative security boundary, missing verifier/dependency fail-closed, missing DB tool, and tampered request rejection passed." -ForegroundColor Green

    Write-Host "=== ALL SAM-DEV V1.4 LIVE WINDOWS LIFECYCLE & NEGATIVE TESTS PASSED ===" -ForegroundColor Green
} catch {
    if ($null -ne $livePaths -and (Test-Path -LiteralPath $livePaths.ApplicationRoot -PathType Container)) {
        try {
            $catchDiag = Get-SamAttServiceStartupDiagnostics -Paths $livePaths -ServiceName $TestServiceName -HttpsPort $TestHttpsPort -NodeExecutablePath (Join-Path $livePaths.RuntimeNodeDir "node.exe")
            Write-Host "[DIAG] Capturing sanitized service diagnostics before CI cleanup..." -ForegroundColor Yellow
            Write-Host $catchDiag.FormattedReport -ForegroundColor Yellow
        } catch {
            # preserve primary error
        }
    }
    throw
} finally {
    if ($null -ne $tcpBlocker) {
        try { $tcpBlocker.Stop() } catch {}
    }
    try {
        $ciWorkerTask = Get-ScheduledTask -TaskName "SamAttCiUpdateWorkerTest" -ErrorAction SilentlyContinue
        if ($null -ne $ciWorkerTask) {
            Unregister-ScheduledTask -TaskName "SamAttCiUpdateWorkerTest" -Confirm:$false -ErrorAction SilentlyContinue
        }
    } catch {
        # best effort cleanup
    }
    foreach ($svcToClean in @($TestServiceName, $TestLegacyServiceName)) {
        try {
            $sClean = Get-Service -Name $svcToClean -ErrorAction SilentlyContinue
            if ($null -ne $sClean) {
                if ($sClean.Status -ne [System.ServiceProcess.ServiceControllerStatus]::Stopped) {
                    Stop-Service -Name $svcToClean -Force -ErrorAction SilentlyContinue
                    Start-Sleep -Seconds 2
                }
                & sc.exe delete $svcToClean 2>&1 | Out-Null
                Start-Sleep -Seconds 1
            }
        } catch {
            # best effort cleanup
        }
    }
    if (Test-Path -LiteralPath $ciLiveRoot) {
        Remove-Item -LiteralPath $ciLiveRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}

exit 0
