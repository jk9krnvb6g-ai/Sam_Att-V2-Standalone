[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$WorkspaceRoot,
    [Parameter(Mandatory = $true)][string]$RunnerTempDir,
    [Parameter(Mandatory = $true)][string]$SelfContainedZipPath,
    [int]$TestHttpsPort = 14101,
    [string]$TestServiceName = "SamAttV2CiLive",
    [string]$TestLegacyServiceName = "SamAttV2CiLegacy",
    [ValidateSet("All", "Live13MigrationOnly")][string]$TestScope = "All"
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

function Write-LiveServiceStateCheckpoint {
    param(
        [Parameter(Mandatory = $true)][string]$Milestone,
        [Parameter(Mandatory = $true)][string]$ServiceName,
        [Parameter(Mandatory = $true)][string]$ApplicationRoot,
        [int]$HttpsPort = 0,
        [string]$NodeExecutablePath = "",
        [string]$TempDir = "",
        [switch]$IncludeHttpsHealthProbe,
        [switch]$IncludeScmEvents
    )
    $snap = Get-SamAttLiveServiceSnapshot `
        -ServiceName $ServiceName `
        -ApplicationRoot $ApplicationRoot `
        -HttpsPort $HttpsPort `
        -NodeExecutablePath $NodeExecutablePath `
        -TempDir $TempDir `
        -IncludeHttpsHealthProbe:$IncludeHttpsHealthProbe `
        -IncludeScmEvents:$IncludeScmEvents
    Write-Host ("[TIMELINE][{0}] {1}" -f $Milestone, $snap.FormattedSummary) -ForegroundColor DarkCyan
    return $snap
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
        [string]$TempDir = "",
        [switch]$VerifyHttpsHandshake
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
const https = require('https');

const args = process.argv.slice(2);
const certPath = args[0];
const keyPath = args[1];
const verifyHandshake = args.includes('--verify-handshake');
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

const san = String(x509.subjectAltName || '');
if (!/\bDNS:localhost\b/i.test(san) || (typeof x509.checkHost === 'function' && !x509.checkHost('localhost'))) {
  console.error('CERT_SAN_LOCALHOST_MISSING:' + san);
  process.exit(6);
}

const nowMs = Date.now();
const validFromMs = Date.parse(x509.validFrom);
const validToMs = Date.parse(x509.validTo);
if (!Number.isFinite(validFromMs) || !Number.isFinite(validToMs) || nowMs < validFromMs || nowMs >= validToMs) {
  console.error('CERT_VALIDITY_WINDOW_INVALID:' + x509.validFrom + '..' + x509.validTo);
  process.exit(7);
}

tls.createSecureContext({ cert: certPem, key: keyPem });

const summaryPrefix = 'TLS_FIXTURE_VERIFIED|' + subject.replace(/\r?\n/g, ',') + '|' + san + '|' + x509.validFrom + '|' + x509.validTo;
if (!verifyHandshake) {
  console.log(summaryPrefix);
  process.exit(0);
}

const server = https.createServer({ cert: certPem, key: keyPem }, (_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true }));
});
server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  const req = https.request(
    {
      host: '127.0.0.1',
      port: addr.port,
      path: '/',
      method: 'GET',
      ca: certPem,
      servername: 'localhost',
      rejectUnauthorized: true
    },
    (res) => {
      res.resume();
      res.on('end', () => {
        server.close(() => {
          if (res.statusCode !== 200) {
            console.error('HTTPS_HANDSHAKE_BAD_STATUS:' + String(res.statusCode));
            process.exit(8);
          }
          console.log(summaryPrefix + '|HANDSHAKE=HTTP_200');
          process.exit(0);
        });
      });
    }
  );
  req.on('error', (err) => {
    server.close(() => {
      console.error('HTTPS_HANDSHAKE_ERROR:' + (err && err.message ? err.message : String(err)));
      process.exit(9);
    });
  });
  req.end();
});
'@

    try {
        [System.IO.File]::WriteAllText($verifyScriptPath, ($verifyJs.Replace("`r`n", "`n") + "`n"), $utf8NoBom)
        $verifyArgs = @($verifyScriptPath, [System.IO.Path]::GetFullPath($CertPath), [System.IO.Path]::GetFullPath($KeyPath))
        if ($VerifyHttpsHandshake) {
            $verifyArgs += "--verify-handshake"
        }
        $res = Invoke-CiNativeProcessSafe -Executable $NodeExe -Arguments $verifyArgs -WorkingDirectory $effectiveTempDir -FailureCode "LIVE_CI_CERT_GEN_FAILED"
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
        [string]$TempDir = "",
        [switch]$VerifyHttpsHandshake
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
const sanExt = seq([
  oid([0x55, 0x1d, 0x11]),
  tag(0x04, seq([
    tag(0x82, Buffer.from('localhost', 'ascii')),
    tag(0x87, Buffer.from([127, 0, 0, 1]))
  ]))
]);
const tbs = seq([
  tag(0xa0, intB(Buffer.from([2]))),
  intB(serial),
  alg,
  name,
  seq([utc(now), utc(later)]),
  name,
  publicKey,
  tag(0xa3, seq([sanExt]))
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
        Test-CiTlsFixtureWithPrivateNode -NodeExe $resolvedNodeExe -CertPath $resolvedCertPath -KeyPath $resolvedKeyPath -TempDir $effectiveTempDir -VerifyHttpsHandshake:$VerifyHttpsHandshake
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

$script:CiTrustedTestCertThumbprints = New-Object System.Collections.Generic.List[string]

function Import-CiTestCertToLocalMachineRoot {
    param([Parameter(Mandatory = $true)][string]$CertPath)
    $resolvedCert = [System.IO.Path]::GetFullPath($CertPath)
    if (-not (Test-Path -LiteralPath $resolvedCert -PathType Leaf)) {
        throw "LIVE_CI_CERT_TRUST_MISSING: Cannot trust missing test certificate '$resolvedCert'."
    }
    $certObj = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($resolvedCert)
    $store = New-Object System.Security.Cryptography.X509Certificates.X509Store("Root", "LocalMachine")
    try {
        $thumb = ([string]$certObj.Thumbprint).Trim().ToUpperInvariant()
        if ([string]::IsNullOrWhiteSpace($thumb)) {
            throw "LIVE_CI_CERT_TRUST_INVALID: Test certificate '$resolvedCert' has empty thumbprint."
        }
        $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
        $existing = $store.Certificates.Find([System.Security.Cryptography.X509Certificates.X509FindType]::FindByThumbprint, $thumb, $false)
        if ($existing.Count -eq 0) {
            [void]$store.Add($certObj)
            if (-not $script:CiTrustedTestCertThumbprints.Contains($thumb)) {
                [void]$script:CiTrustedTestCertThumbprints.Add($thumb)
            }
        }
    } finally {
        try { $store.Close() } catch {}
        try { $certObj.Reset() } catch {}
    }
}

function Remove-CiTestCertsFromLocalMachineRoot {
    if ($null -eq $script:CiTrustedTestCertThumbprints -or $script:CiTrustedTestCertThumbprints.Count -eq 0) {
        return
    }
    $store = New-Object System.Security.Cryptography.X509Certificates.X509Store("Root", "LocalMachine")
    try {
        $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
        foreach ($thumb in @($script:CiTrustedTestCertThumbprints)) {
            if ([string]::IsNullOrWhiteSpace($thumb)) { continue }
            $matches = $store.Certificates.Find([System.Security.Cryptography.X509Certificates.X509FindType]::FindByThumbprint, $thumb, $false)
            foreach ($m in @($matches)) {
                try { $store.Remove($m) } catch {}
            }
        }
    } catch {
        # best effort cleanup in finally
    } finally {
        try { $store.Close() } catch {}
        $script:CiTrustedTestCertThumbprints.Clear()
    }
}

Write-Host "=== SAM-DEV V1.4 Live Windows Lifecycle & Negative Test Suite ===" -ForegroundColor Cyan

$ciLiveSandbox = Resolve-SamAttAuthoritativeSandboxRoot `
    -RequestedTempDir $RunnerTempDir `
    -SandboxPrefix "samdev_v14_live" `
    -FailureCode "LIVE_CI_TEMP_CONTRACT_FAILED"
$ciLiveRoot = $ciLiveSandbox.SandboxDir
$ciLivePreDiag = Get-SamAttTempContractDiagnostics -RequestedTempDir $RunnerTempDir -SandboxRoot $ciLiveRoot
Write-SamAttTempContractDiagnostics -Diagnostics $ciLivePreDiag -Context "LiveLifecycle-PreExtract"
$spaceAppRoot = Join-Path $ciLiveRoot "Hospital Apps\Sam Att Live Test"
$legacyRoot = Join-Path $ciLiveRoot "Legacy MultiRoot\Sam_Att"
$migratedRoot = Join-Path $ciLiveRoot "Unified Target\Sam Att Migrated"
$inPlaceRoot = Join-Path $ciLiveRoot "InPlace Target\Sam Att InPlace"
$masterRoot = Join-Path $ciLiveRoot "Master Target\Sam Att Master"

$tcpBlocker = $null
$livePaths = $null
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
    $ciExtractPrivNode = Join-Path $extractVerify "Runtime\Node\node.exe"
    if (Test-Path -LiteralPath $ciExtractPrivNode -PathType Leaf) {
        [void](Resolve-SamAttAuthoritativeSandboxRoot -NodeExe $ciExtractPrivNode -RequestedTempDir $ciLiveRoot -RequireRequestedWithinOsTemp -FailureCode "LIVE_CI_NODE_TEMP_CONTRACT_FAILED")
        $ciPostExtractDiag = Get-SamAttTempContractDiagnostics -NodeExe $ciExtractPrivNode -RequestedTempDir $RunnerTempDir -SandboxRoot $ciLiveRoot
        Write-SamAttTempContractDiagnostics -Diagnostics $ciPostExtractDiag -Context "LiveLifecycle-PostExtract"
    }

    if ($TestScope -eq "All") {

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
    Import-CiTestCertToLocalMachineRoot -CertPath $livePaths.TlsCertPath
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
    Import-CiTestCertToLocalMachineRoot -CertPath $livePaths.TlsCertPath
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
    $repairObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $repairProc -RequireObject -Context "LIVE-03b Install.ps1 -Json" -FailureCode "LIVE03B_JSON_CONTRACT_FAILED"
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
    $hcOut = (& (Join-Path $spaceAppRoot "HealthCheck.ps1") -ApplicationRoot $spaceAppRoot -ServiceName $TestServiceName -HttpsPort $TestHttpsPort -RequirePrivateRuntime -SkipHttpProbe -Json | Out-String)
    $hcExit04 = $LASTEXITCODE
    Assert-LiveCondition ($hcExit04 -eq 0) "LIVE-04: HealthCheck.ps1 -RequirePrivateRuntime failed"
    $hcObj = ConvertFrom-SamAttStrictJsonOutput -Text $hcOut -ExitCode $hcExit04 -RequireObject -Context "LIVE-04 HealthCheck.ps1 -Json" -FailureCode "LIVE04_HEALTHCHECK_JSON_FAILED"
    Assert-LiveCondition ($hcObj.healthy -eq $true -and $hcObj.runtime.IsPrivate -eq $true -and $hcObj.serviceStatus -eq "Running") "LIVE-04: HealthCheck must report healthy=true, IsPrivate=true, Running"

    $mngRaw = (& (Join-Path $spaceAppRoot "Manage.ps1") -ApplicationRoot $spaceAppRoot -Action Status -ServiceName $TestServiceName -Json | Out-String)
    $mngStatus = ConvertFrom-SamAttStrictJsonOutput -Text $mngRaw -ExitCode $LASTEXITCODE -RequireObject -Context "LIVE-04 Manage.ps1 Status -Json" -FailureCode "LIVE04_MANAGE_JSON_FAILED"
    Assert-LiveCondition ($mngStatus.serviceStatus -eq "Running" -and $mngStatus.policyValid -eq $true -and $mngStatus.autoUpdateDisabled -eq $true -and $mngStatus.privateRuntimeActive -eq $true) "LIVE-04: Manage.ps1 Status must verify Running + PrivateRuntime + autoUpdate=false"

    & (Join-Path $spaceAppRoot "Manage.ps1") -ApplicationRoot $spaceAppRoot -Action Restart -ServiceName $TestServiceName -Json | Out-Null
    Assert-LiveCondition ($LASTEXITCODE -eq 0) "LIVE-04: Manage.ps1 Restart failed"

    $cfgRaw = (& (Join-Path $spaceAppRoot "Configure.ps1") -ApplicationRoot $spaceAppRoot -Mode Validate -ServiceName $TestServiceName -HttpsPort $TestHttpsPort -Json | Out-String)
    $cfgVal = ConvertFrom-SamAttStrictJsonOutput -Text $cfgRaw -ExitCode $LASTEXITCODE -RequireObject -Context "LIVE-05 Configure.ps1 Validate -Json" -FailureCode "LIVE05_CONFIG_JSON_FAILED"
    Assert-LiveCondition ($cfgVal.valid -eq $true -and $cfgVal.secretConfiguredMap.JWT_SECRET -eq $true) "LIVE-05: Configure.ps1 Validate must pass"
    Write-Host "[PASS] LIVE-04/05: Manage.ps1, HealthCheck.ps1 (-RequirePrivateRuntime), and Configure.ps1 verified live." -ForegroundColor Green

    # -------------------------------------------------------------------------
    # LIVE-06, LIVE-07, LIVE-08: Backup.ps1 (Plain + Encrypted + Protected) & Restore.ps1
    # -------------------------------------------------------------------------
    $bkPlainRaw = (& (Join-Path $spaceAppRoot "Backup.ps1") -BackupType Full -ApplicationRoot $spaceAppRoot -ProtectSnapshot -RetentionCount 1 -Json | Out-String)
    $bkPlainOut = ConvertFrom-SamAttStrictJsonOutput -Text $bkPlainRaw -ExitCode $LASTEXITCODE -RequireObject -Context "LIVE-06 Backup.ps1 Full -Json" -FailureCode "LIVE06_BACKUP_JSON_FAILED"
    Assert-LiveCondition ($bkPlainOut.ok -eq $true -and (Test-Path -LiteralPath $bkPlainOut.archivePath) -and (Test-Path -LiteralPath ($bkPlainOut.archivePath + ".protected"))) "LIVE-06: Protected Full backup must create archive and .protected marker"

    Start-Sleep -Seconds 2
    $bkEncRaw = (& (Join-Path $spaceAppRoot "Backup.ps1") -BackupType Application -ApplicationRoot $spaceAppRoot -Encrypt -RetentionCount 1 -Json | Out-String)
    $bkEncOut = ConvertFrom-SamAttStrictJsonOutput -Text $bkEncRaw -ExitCode $LASTEXITCODE -RequireObject -Context "LIVE-06 Backup.ps1 Encrypted -Json" -FailureCode "LIVE06_ENC_BACKUP_JSON_FAILED"
    Assert-LiveCondition ($bkEncOut.ok -eq $true -and $bkEncOut.encrypted -eq $true -and (Test-Path -LiteralPath $bkEncOut.archivePath)) "LIVE-06: Encrypted Application backup must succeed"
    # Verify protected full backup survived retention
    Assert-LiveCondition (Test-Path -LiteralPath $bkPlainOut.archivePath) "LIVE-06: Protected snapshot must NOT be deleted by retention cleanup"

    $rstIsoRaw = (& (Join-Path $spaceAppRoot "Restore.ps1") -Mode IsolatedRecoveryTest -BackupPath $bkPlainOut.archivePath -ApplicationRoot $spaceAppRoot -TargetDatabase "sam_att_ci_recovery_iso" -Json | Out-String)
    $rstIsoOut = ConvertFrom-SamAttStrictJsonOutput -Text $rstIsoRaw -ExitCode $LASTEXITCODE -RequireObject -Context "LIVE-07 Restore.ps1 IsolatedRecoveryTest -Json" -FailureCode "LIVE07_ISO_RESTORE_JSON_FAILED"
    Assert-LiveCondition ($rstIsoOut.ok -eq $true -and $rstIsoOut.recoveryVerified -eq $true -and $rstIsoOut.isolatedDbVerified -eq $true -and $rstIsoOut.liveSystemModified -eq $false) "LIVE-07: IsolatedRecoveryTest must verify archive + isolated SQLite DB without mutating live system"

    $rstEncRaw = (& (Join-Path $spaceAppRoot "Restore.ps1") -Mode Verify -BackupPath $bkEncOut.archivePath -ApplicationRoot $spaceAppRoot -Json | Out-String)
    $rstEncVerify = ConvertFrom-SamAttStrictJsonOutput -Text $rstEncRaw -ExitCode $LASTEXITCODE -RequireObject -Context "LIVE-07 Restore.ps1 Verify Encrypted -Json" -FailureCode "LIVE07_ENC_VERIFY_JSON_FAILED"
    Assert-LiveCondition ($rstEncVerify.ok -eq $true -and $rstEncVerify.encrypted -eq $true -and $rstEncVerify.sha256Verified -eq $true) "LIVE-07: Encrypted backup Verify must succeed"

    # Modify marker file in live App dir, then RestoreApplication and confirm restoration + service restart!
    $markerFile = Join-Path $livePaths.AppDir "ci_restore_probe.txt"
    [System.IO.File]::WriteAllText($markerFile, "TEMP_MODIFIED", $utf8NoBom)
    $rstAppOut = (& (Join-Path $spaceAppRoot "Restore.ps1") -Mode RestoreApplication -BackupPath $bkPlainOut.archivePath -ApplicationRoot $spaceAppRoot -ServiceName $TestServiceName -ConfirmRestore -Json | Out-String) | ConvertFrom-Json
    Assert-LiveCondition ($rstAppOut.ok -eq $true -and $rstAppOut.liveSystemModified -eq $true -and (-not (Test-Path -LiteralPath $markerFile))) "LIVE-08: RestoreApplication must restore clean App tree and restart service"
    [void](Write-LiveServiceStateCheckpoint -Milestone "After-LIVE-08-RestoreApplication" -ServiceName $TestServiceName -ApplicationRoot $spaceAppRoot -HttpsPort $TestHttpsPort -NodeExecutablePath $installedPrivateNode -TempDir $ciLiveRoot)
    Write-Host "[PASS] LIVE-06/07/08: Backup (plain, encrypted, protected retention) & Restore (Verify, IsolatedRecoveryTest, live RestoreApplication) verified." -ForegroundColor Green

    # Stop primary test service before migration & negative port tests (explicitly logged & verified)
    & (Join-Path $spaceAppRoot "Manage.ps1") -ApplicationRoot $spaceAppRoot -Action Stop -ServiceName $TestServiceName -Json | Out-Null
    Assert-LiveCondition ($LASTEXITCODE -eq 0) "LIVE-08->09: Manage.ps1 Stop for '$TestServiceName' failed"
    $svcAfterExplicitStop = Write-LiveServiceStateCheckpoint -Milestone "After-Explicit-Stop-Before-LIVE-09" -ServiceName $TestServiceName -ApplicationRoot $spaceAppRoot -HttpsPort $TestHttpsPort -NodeExecutablePath $installedPrivateNode -TempDir $ciLiveRoot
    Assert-LiveCondition ($svcAfterExplicitStop.ServiceStatus -eq "Stopped" -and $svcAfterExplicitStop.WinSWProcessId -eq 0) "LIVE-08->09: Service '$TestServiceName' must reach Stopped state (WinSWPid=0) before LIVE-09"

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
    [void](Write-LiveServiceStateCheckpoint -Milestone "After-LIVE-09-10" -ServiceName $TestServiceName -ApplicationRoot $spaceAppRoot -HttpsPort $TestHttpsPort -NodeExecutablePath $installedPrivateNode -TempDir $ciLiveRoot)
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
    $masterObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $live11Proc -RequireObject -Context "LIVE-11 Master_Migrate_SamAtt.ps1 -Json" -FailureCode "LIVE11_JSON_CONTRACT_FAILED"
    $live11ManualStep = @($masterObj.steps | Where-Object { $_.stepId -eq "STEP_07_MANUAL" }) | Select-Object -First 1
    Assert-LiveCondition ($masterObj.overallStatus -eq "PASS") "LIVE-11: Master Migration overallStatus must be PASS"
    Assert-LiveCondition ($null -ne $live11ManualStep -and $live11ManualStep.status -eq "MANUAL_REQUIRED") "LIVE-11: STEP_07_MANUAL must honestly report MANUAL_REQUIRED"
    Assert-LiveCondition (Test-Path -LiteralPath $masterReportJsonPath -PathType Leaf) "LIVE-11: JSON migration report must be generated"
    Assert-LiveCondition (Test-Path -LiteralPath (Join-Path $masterRoot "State\master-migration-report.md") -PathType Leaf) "LIVE-11: Markdown migration report must be generated"
    [void](Write-LiveServiceStateCheckpoint -Milestone "After-LIVE-11" -ServiceName $TestServiceName -ApplicationRoot $spaceAppRoot -HttpsPort $TestHttpsPort -NodeExecutablePath $installedPrivateNode -TempDir $ciLiveRoot)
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
    [void](Write-LiveServiceStateCheckpoint -Milestone "After-NEG-16" -ServiceName $TestServiceName -ApplicationRoot $spaceAppRoot -HttpsPort $TestHttpsPort -NodeExecutablePath $installedPrivateNode -TempDir $ciLiveRoot)

    # -------------------------------------------------------------------------
    # LIVE-12: Controlled Prebuilt Staging (Path B) Using Actual CI-Generated Self-Contained Artifact
    # -------------------------------------------------------------------------
    # Establish mandatory LIVE-12 active live service preconditions BEFORE running DryRun / Path B:
    # The service was explicitly stopped prior to LIVE-09 and must now be cleanly started & verified Running/healthy.
    & (Join-Path $spaceAppRoot "Manage.ps1") -ApplicationRoot $spaceAppRoot -Action Start -ServiceName $TestServiceName -Json | Out-Null
    Assert-LiveCondition ($LASTEXITCODE -eq 0) "LIVE-12-Precondition: Manage.ps1 Start for '$TestServiceName' failed"
    $expectedLiveWinSwExe = Join-Path $livePaths.ServiceWinSWDir ($TestServiceName + ".exe")
    $live12BaselineSnap = Wait-SamAttLiveServiceReady `
        -ServiceName $TestServiceName `
        -ApplicationRoot $spaceAppRoot `
        -HttpsPort $TestHttpsPort `
        -ExpectedExecutablePath $expectedLiveWinSwExe `
        -NodeExecutablePath $installedPrivateNode `
        -TempDir $ciLiveRoot `
        -TimeoutSeconds 60 `
        -RequirePrivateNode `
        -RequireHttpsHealth `
        -FailureCode "LIVE12_PRECONDITION_SERVICE_UNHEALTHY"
    Write-Host ("[TIMELINE][LIVE-12-Precondition-Ready] {0}" -f $live12BaselineSnap.FormattedSummary) -ForegroundColor DarkCyan

    $resolvedZipSha12 = (Get-FileHash -LiteralPath $resolvedZip -Algorithm SHA256).Hash.ToLowerInvariant()
    $resolvedZipProv12 = "$resolvedZip.provenance.json"
    Assert-LiveCondition (Test-Path -LiteralPath $resolvedZipProv12 -PathType Leaf) "LIVE-12: Archive-bound provenance sidecar '$resolvedZipProv12' must exist alongside CI self-contained ZIP"
    $zipProvObj12 = ([System.IO.File]::ReadAllText($resolvedZipProv12, $utf8NoBom)) | ConvertFrom-Json
    Assert-LiveCondition (([string]$zipProvObj12.releasePackageSha256).Trim().ToLowerInvariant() -eq $resolvedZipSha12) "LIVE-12: Archive-bound provenance sidecar releasePackageSha256 must match CI ZIP SHA-256"

    $extRelMan12 = ([System.IO.File]::ReadAllText((Join-Path $extractVerify "release-manifest.json"), $utf8NoBom)) | ConvertFrom-Json
    $live12Commit = ([string]$extRelMan12.commitSha).Trim().ToLowerInvariant()
    Assert-LiveCondition ($live12Commit -match '^[a-f0-9]{40}$') "LIVE-12: Extracted CI artifact release-manifest.json must declare 40-hex commitSha"

    $live12Root       = Join-Path $ciLiveRoot "live12_prebuilt_stage"
    $live12SamRoot    = Join-Path $live12Root "Sam_Att"
    $live12DeployDir  = Join-Path $live12Root "Deployments"
    $live12CfgDir     = Join-Path $live12SamRoot "Config"
    $live12CertsDir   = Join-Path $live12SamRoot "Certs"
    $live12DataDir    = Join-Path $live12SamRoot "Data"
    $live12AppDir     = Join-Path $live12SamRoot "App"
    New-Item -ItemType Directory -Path $live12CfgDir, $live12CertsDir, $live12DataDir, $live12AppDir, $live12DeployDir -Force | Out-Null

    $live12SqlitePath = (Join-Path $live12DataDir "live12_preflight.sqlite").Replace('\', '/')
    $live12EnvPath    = Join-Path $live12CfgDir ".env"
    $live12EnvContent = @(
        "NODE_ENV=development",
        "SAM_ATT_DB_ENGINE=sqlite_sandbox",
        "SAM_ATT_DATA_MODE=DEMO",
        "SAM_ATT_SQLITE_PATH=$live12SqlitePath",
        'JWT_SECRET="live12_prebuilt_stage_ephemeral_secret_32b_ok"',
        'SAM_ATT_DB_PASSWORD="Live12#Protected#Secret"'
    ) -join "`r`n"
    [System.IO.File]::WriteAllText($live12EnvPath, ($live12EnvContent + "`r`n"), $utf8NoBom)
    $live12PreEnvSha = (Get-FileHash -LiteralPath $live12EnvPath -Algorithm SHA256).Hash.ToLowerInvariant()

    # Initialize SQLite schema using the CI artifact's own private Node.js runtime
    $live12PrivNode = Join-Path $extractVerify "Runtime\Node\node.exe"
    $live12TsxLoaderUri = ConvertTo-SamAttNodeFileUri -Path (Join-Path $extractVerify "node_modules\tsx\dist\loader.mjs")
    $live12TempDiag = Get-SamAttTempContractDiagnostics -NodeExe $live12PrivNode -RequestedTempDir $RunnerTempDir -SandboxRoot $ciLiveRoot -EnvFilePath $live12EnvPath -SqlitePath $live12SqlitePath -NodeEnvValue "development"
    Write-SamAttTempContractDiagnostics -Diagnostics $live12TempDiag -Context "LIVE-12-PreMigrate"
    Assert-LiveCondition ($live12TempDiag.EnvFileWithinAuthoritativeOsTemp -and $live12TempDiag.SqliteWithinAuthoritativeOsTemp) "LIVE-12: live12EnvPath and live12SqlitePath must reside inside authoritative os.tmpdir() '$($live12TempDiag.AuthoritativeOsTempRoot)'"
    $migInitOut12 = Invoke-SamAttNativeCommand `
        -Executable $live12PrivNode `
        -Arguments @("--import", $live12TsxLoaderUri, (Join-Path $extractVerify "backend\src\database\cli-migrate.ts")) `
        -WorkingDirectory $extractVerify `
        -IsolateSamAttEnvironment `
        -EnvironmentOverrides @{ SAM_ATT_ENV_PATH = $live12EnvPath } `
        -FailureCode "LIVE12_SQLITE_INIT_FAILED" `
        -AllowNonZeroExit
    Assert-LiveCondition ($migInitOut12.ExitCode -eq 0) "LIVE-12: SQLite preflight DB init failed: $(Protect-CiDiagnosticOutput -Text $migInitOut12.StdErr)"

    $live12PolicyPath = Join-Path $live12DeployDir "approved-releases.json"
    $live12PolicyObj = [ordered]@{
        schemaVersion     = 1
        autoUpdate        = $false
        allowedRepository = "jk9krnvb6g-ai/Sam_Att-V2-Standalone"
        allowedBranch     = "main"
        updatedAt         = (Get-Date).ToUniversalTime().ToString("o")
        approvedReleases  = @(
            [ordered]@{
                id                = "rel-live12-selfcontained"
                version           = [string]$extRelMan12.version
                releaseTag        = ("v" + [string]$extRelMan12.version)
                commitSha         = $live12Commit
                artifactSha256    = $resolvedZipSha12
                minSchemaVersion  = "006"
                publishedAt       = (Get-Date).ToUniversalTime().ToString("o")
                provenance        = "github-actions:live12-ci-selfcontained"
                notesThai         = "LIVE-12 actual CI self-contained artifact Path B staging test"
                rollbackAllowed   = $true
                releaseCapability = "SCANNER_TIME_CAPABLE"
            }
        )
    }
    [System.IO.File]::WriteAllText($live12PolicyPath, (($live12PolicyObj | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom)

    # Verify Upgrade_Production_Safe.ps1 -DryRun -Json from extracted CI artifact (all 12 real read-only checks + zero mutation)
    $upgSafeCi12 = Join-Path $extractVerify "scripts\Upgrade_Production_Safe.ps1"
    Assert-LiveCondition (Test-Path -LiteralPath $upgSafeCi12 -PathType Leaf) "LIVE-12: Extracted CI artifact must include scripts\Upgrade_Production_Safe.ps1"
    $upgDryProc12 = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments @(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $upgSafeCi12,
        "-SamAttRoot", $live12SamRoot,
        "-DeploymentsDir", $live12DeployDir,
        "-SourceArchivePath", $resolvedZip,
        "-ApprovedReleaseId", "rel-live12-selfcontained",
        "-ApprovedReleasesPath", $live12PolicyPath,
        "-TargetCommit", $live12Commit,
        "-DryRun", "-Json"
    ) -WorkingDirectory $extractVerify -FailureCode "LIVE12_UPGRADE_SAFE_DRYRUN_FAILED"
    Assert-LiveCondition ($upgDryProc12.ExitCode -eq 0) "LIVE-12: Upgrade_Production_Safe.ps1 -DryRun failed (Exit=$($upgDryProc12.ExitCode)): $($upgDryProc12.StdErr)"
    $upgDryJson12 = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $upgDryProc12 -RequireObject -Context "LIVE-12 Upgrade_Production_Safe.ps1 -DryRun -Json" -FailureCode "LIVE12_DRYRUN_JSON_FAILED"
    Assert-LiveCondition ($upgDryJson12.ok -eq $true -and $upgDryJson12.dryRun -eq $true -and $upgDryJson12.readOnlyVerified -eq $true -and $upgDryJson12.allPreconditionsVerified -eq $true -and $upgDryJson12.packageMode -eq "VERIFIED_SELF_CONTAINED") "LIVE-12: Upgrade_Production_Safe.ps1 -DryRun must verify all 12 checks and classify VERIFIED_SELF_CONTAINED"
    Assert-LiveCondition ($upgDryJson12.checks.buildProvenance.sidecarChecked -eq $true -and $upgDryJson12.checks.migrationInventoryAndPreflight.currentSchemaVersion -eq "008" -and (-not (Test-Path -LiteralPath (Join-Path $live12DeployDir "lifecycle.lock")))) "LIVE-12: DryRun must verify archive provenance sidecar, schema 008, and leave lifecycle.lock absent"

    # Negative DryRun Cases D, E, G against actual CI artifact
    # Case D: Tampered archive SHA-256 -> DryRun exit 1 with artifactSha256 failed
    $badShaZip12 = Join-Path $live12Root "caseD_tampered.zip"
    Copy-Item -LiteralPath $resolvedZip -Destination $badShaZip12 -Force
    Add-Content -LiteralPath $badShaZip12 -Value "tamper" -NoNewline
    $caseDProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments @(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $upgSafeCi12,
        "-SamAttRoot", $live12SamRoot, "-DeploymentsDir", $live12DeployDir,
        "-SourceArchivePath", $badShaZip12, "-ApprovedReleaseId", "rel-live12-selfcontained",
        "-ApprovedReleasesPath", $live12PolicyPath, "-TargetCommit", $live12Commit, "-DryRun", "-Json"
    ) -WorkingDirectory $extractVerify -FailureCode "LIVE12_CASED_EXEC"
    $caseDJson = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $caseDProc -RequireObject -Context "LIVE-12 Case D -Json" -FailureCode "LIVE12_CASED_JSON_FAILED"
    Assert-LiveCondition ($caseDProc.ExitCode -eq 1 -and $caseDJson.ok -eq $false -and ($caseDJson.failedChecks -contains "artifactSha256")) "LIVE-12 Case D: Invalid artifact SHA-256 must fail closed in DryRun"

    # Case E: Tampered provenance sidecar -> DryRun exit 1 with buildProvenance failed
    $caseEZip = Join-Path $live12Root "caseE_badprov.zip"
    Copy-Item -LiteralPath $resolvedZip -Destination $caseEZip -Force
    [System.IO.File]::WriteAllText("$caseEZip.provenance.json", '{"commitSha":"0000000000000000000000000000000000000000","releasePackageSha256":"0000000000000000000000000000000000000000000000000000000000000000"}', $utf8NoBom)
    $caseEProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments @(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $upgSafeCi12,
        "-SamAttRoot", $live12SamRoot, "-DeploymentsDir", $live12DeployDir,
        "-SourceArchivePath", $caseEZip, "-ApprovedReleaseId", "rel-live12-selfcontained",
        "-ApprovedReleasesPath", $live12PolicyPath, "-TargetCommit", $live12Commit, "-DryRun", "-Json"
    ) -WorkingDirectory $extractVerify -FailureCode "LIVE12_CASEE_EXEC"
    $caseEJson = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $caseEProc -RequireObject -Context "LIVE-12 Case E -Json" -FailureCode "LIVE12_CASEE_JSON_FAILED"
    Assert-LiveCondition ($caseEProc.ExitCode -eq 1 -and $caseEJson.ok -eq $false -and ($caseEJson.failedChecks -contains "buildProvenance")) "LIVE-12 Case E: Tampered provenance sidecar must fail closed in DryRun"

    # Case G: Unapproved release ID -> DryRun exit 1 with approvedReleasePolicy failed
    $caseGProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments @(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $upgSafeCi12,
        "-SamAttRoot", $live12SamRoot, "-DeploymentsDir", $live12DeployDir,
        "-SourceArchivePath", $resolvedZip, "-ApprovedReleaseId", "rel-unapproved-999",
        "-ApprovedReleasesPath", $live12PolicyPath, "-TargetCommit", $live12Commit, "-DryRun", "-Json"
    ) -WorkingDirectory $extractVerify -FailureCode "LIVE12_CASEG_EXEC"
    $caseGJson = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $caseGProc -RequireObject -Context "LIVE-12 Case G -Json" -FailureCode "LIVE12_CASEG_JSON_FAILED"
    Assert-LiveCondition ($caseGProc.ExitCode -eq 1 -and $caseGJson.ok -eq $false -and ($caseGJson.failedChecks -contains "approvedReleasePolicy")) "LIVE-12 Case G: Unapproved release ID must fail closed in DryRun"

    $live12PostDrySnap = Write-LiveServiceStateCheckpoint -Milestone "LIVE-12-After-DryRun-And-Negatives" -ServiceName $TestServiceName -ApplicationRoot $spaceAppRoot -HttpsPort $TestHttpsPort -NodeExecutablePath $installedPrivateNode -TempDir $ciLiveRoot -IncludeHttpsHealthProbe -IncludeScmEvents
    [void](Assert-SamAttLiveServiceUnchanged `
        -BeforeSnapshot $live12BaselineSnap `
        -AfterSnapshot $live12PostDrySnap `
        -ExpectedStatus "Running" `
        -CheckScmTransitions `
        -RequireHealthyIfRunning `
        -Context "LIVE-12-DryRun-And-Negatives" `
        -FailureCode "LIVE12_DRYRUN_SERVICE_ISOLATION_VIOLATION")

    # Run Stage_Build_Sam_Att.ps1 Path B directly against the actual CI-generated self-contained ZIP
    # Capture fresh live WinSW/Node process & SCM baseline immediately before Path B staging
    $live12BeforePathBSnap = Write-LiveServiceStateCheckpoint -Milestone "LIVE-12-Before-PathB" -ServiceName $TestServiceName -ApplicationRoot $spaceAppRoot -HttpsPort $TestHttpsPort -NodeExecutablePath $installedPrivateNode -TempDir $ciLiveRoot -IncludeHttpsHealthProbe -IncludeScmEvents
    $stageResult12 = Join-Path $live12Root "live12_stage_result.json"
    $stageLog12    = Join-Path $live12Root "live12_stage_build.log"
    $stageProc12 = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments @(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", (Join-Path $extractVerify "scripts\Stage_Build_Sam_Att.ps1"),
        "-SamAttRoot", $live12SamRoot,
        "-DeploymentsDir", $live12DeployDir,
        "-ApprovedReleasesPath", $live12PolicyPath,
        "-ApprovedReleaseId", "rel-live12-selfcontained",
        "-TargetCommit", $live12Commit,
        "-SourceArchivePath", $resolvedZip,
        "-NodeExecutablePath", $live12PrivNode,
        "-LogFilePath", $stageLog12,
        "-ResultJsonPath", $stageResult12
    ) -WorkingDirectory $extractVerify -FailureCode "LIVE12_STAGE_BUILD_FAILED"
    if ($stageProc12.ExitCode -ne 0) {
        Write-Host ("[DIAG] LIVE-12 Stage_Build_Sam_Att.ps1 StdOut:`n" + (Protect-CiDiagnosticOutput -Text $stageProc12.StdOut)) -ForegroundColor Yellow
        Write-Host ("[DIAG] LIVE-12 Stage_Build_Sam_Att.ps1 StdErr:`n" + (Protect-CiDiagnosticOutput -Text $stageProc12.StdErr)) -ForegroundColor Yellow
    }
    Assert-LiveCondition ($stageProc12.ExitCode -eq 0) "LIVE-12: Stage_Build_Sam_Att.ps1 exited with $($stageProc12.ExitCode) instead of 0"
    Assert-LiveCondition (Test-Path -LiteralPath $stageResult12 -PathType Leaf) "LIVE-12: Stage_Build_Sam_Att.ps1 did not produce ResultJsonPath '$stageResult12'"

    $stageMeta12 = ([System.IO.File]::ReadAllText($stageResult12, $utf8NoBom)) | ConvertFrom-Json
    $diag12 = Get-SamAttStagingResultDiagnostics -StageResult $stageMeta12 -ExitCode $stageProc12.ExitCode -ResultJsonPath $stageResult12
    Write-Host ("[DIAG] LIVE-12 Staging Result Contract: {0}" -f $diag12.FormattedSummary) -ForegroundColor DarkCyan

    Assert-LiveCondition ($null -ne $stageMeta12) "LIVE-12: Parsed live12_stage_result.json must not be null"
    Assert-LiveCondition ($stageMeta12.ok -is [bool] -and $stageMeta12.ok -eq $true) "LIVE-12: Stage_Build_Sam_Att.ps1 result field 'ok' must be [bool] true (got $($diag12.FormattedSummary))"
    Assert-LiveCondition ($stageMeta12.builtAsSystem -is [bool] -and $stageMeta12.builtAsSystem -eq $false) "LIVE-12: Stage_Build_Sam_Att.ps1 result field 'builtAsSystem' must be [bool] false (got $($diag12.FormattedSummary))"
    Assert-LiveCondition ($stageMeta12.packageMode -ceq "VERIFIED_SELF_CONTAINED") "LIVE-12: Stage_Build_Sam_Att.ps1 result field 'packageMode' must equal 'VERIFIED_SELF_CONTAINED' (got '$($diag12.PackageMode)')"
    Assert-LiveCondition ($stageMeta12.prebuiltVerified -is [bool] -and $stageMeta12.prebuiltVerified -eq $true) "LIVE-12: Stage_Build_Sam_Att.ps1 result field 'prebuiltVerified' must be [bool] true (got $($diag12.PrebuiltVerified) [$($diag12.PrebuiltVerifiedType)])"
    Assert-LiveCondition ($stageMeta12.selfContained -is [bool] -and $stageMeta12.selfContained -eq $true) "LIVE-12: Stage_Build_Sam_Att.ps1 result field 'selfContained' must be [bool] true (got $($diag12.SelfContained) [$($diag12.SelfContainedType)])"
    Assert-LiveCondition ($stageMeta12.metadataVerificationMode -ceq "MODERN_AUTHORITATIVE") "LIVE-12: Stage_Build_Sam_Att.ps1 result field 'metadataVerificationMode' must equal 'MODERN_AUTHORITATIVE' (got '$($diag12.MetadataVerificationMode)')"
    Assert-LiveCondition ($stageMeta12.provenanceVerified -is [bool] -and $stageMeta12.provenanceVerified -eq $true) "LIVE-12: Stage_Build_Sam_Att.ps1 result field 'provenanceVerified' must be [bool] true (got $($diag12.ProvenanceVerified))"
    Assert-LiveCondition ($stageMeta12.scannerManifestVerified -is [bool] -and $stageMeta12.scannerManifestVerified -eq $true) "LIVE-12: Stage_Build_Sam_Att.ps1 result field 'scannerManifestVerified' must be [bool] true (got $($diag12.ScannerManifestVerified))"
    Assert-LiveCondition (([string]$stageMeta12.commitSha).Trim().ToLowerInvariant() -ceq $live12Commit) "LIVE-12: Stage_Build_Sam_Att.ps1 result field 'commitSha' must equal '$live12Commit' (got '$($diag12.CommitSha)')"
    Assert-LiveCondition (([string]$stageMeta12.artifactSha256).Trim().ToLowerInvariant() -ceq $resolvedZipSha12) "LIVE-12: Stage_Build_Sam_Att.ps1 result field 'artifactSha256' must equal '$resolvedZipSha12' (got '$($diag12.ArtifactSha256)')"
    [void](Assert-SamAttStagingResultContract `
        -StageResult $stageMeta12 `
        -ExpectedPackageMode "VERIFIED_SELF_CONTAINED" `
        -ExpectedCommitSha $live12Commit `
        -ExpectedArtifactSha256 $resolvedZipSha12 `
        -RequireProvenanceVerified `
        -RequireScannerManifestVerified `
        -RequireExistingDirectories `
        -Context "LIVE-12" `
        -FailureCode "LIVE12_STAGING_CONTRACT_FAILED")

    Assert-LiveCondition (Test-Path -LiteralPath $stageLog12 -PathType Leaf) "LIVE-12: Expected staging log file at '$stageLog12'"
    $stageLogText12 = [System.IO.File]::ReadAllText($stageLog12, $utf8NoBom)
    Assert-LiveCondition ($stageLogText12.Contains("[Stage 3/6] Verified Prebuilt Path B")) "LIVE-12: Path B staging log must confirm Verified Prebuilt Path B execution"
    Assert-LiveCondition (-not $stageLogText12.Contains("[Stage 4c/6] Running Production Vite Build")) "LIVE-12: Path B staging log must NOT execute source vite build"
    Assert-LiveCondition (-not $stageLogText12.Contains("npm ci --include=dev")) "LIVE-12: Path B staging log must NOT run source npm ci --include=dev"

    $live12PostEnvSha = (Get-FileHash -LiteralPath $live12EnvPath -Algorithm SHA256).Hash.ToLowerInvariant()
    Assert-LiveCondition ($live12PostEnvSha -eq $live12PreEnvSha) "LIVE-12: Isolated Path B staging must leave Config\.env byte-for-byte untouched"
    $svcBeforeLive13 = Get-Service -Name $TestServiceName -ErrorAction SilentlyContinue
    Assert-LiveCondition ($null -ne $svcBeforeLive13 -and $svcBeforeLive13.Status -eq [System.ServiceProcess.ServiceControllerStatus]::Running) "LIVE-12: Isolated Path B staging must leave active live WinSW service '$TestServiceName' Running and untouched"

    $live12AfterPathBSnap = Write-LiveServiceStateCheckpoint -Milestone "LIVE-12-After-PathB" -ServiceName $TestServiceName -ApplicationRoot $spaceAppRoot -HttpsPort $TestHttpsPort -NodeExecutablePath $installedPrivateNode -TempDir $ciLiveRoot -IncludeHttpsHealthProbe -IncludeScmEvents
    [void](Assert-SamAttLiveServiceUnchanged `
        -BeforeSnapshot $live12BeforePathBSnap `
        -AfterSnapshot $live12AfterPathBSnap `
        -ExpectedStatus "Running" `
        -CheckScmTransitions `
        -RequireHealthyIfRunning `
        -Context "LIVE-12-PathB-Staging" `
        -FailureCode "LIVE12_PATHB_SERVICE_ISOLATION_VIOLATION")
    Write-Host "[PASS] LIVE-12: Controlled Path B isolated staging, strict Result JSON Contract, active WinSW/Node process isolation, & real 12-check DryRun verified." -ForegroundColor Green
    } else {
        Write-Host "=== Running Targeted Live Migration Scope (Live13MigrationOnly) ===" -ForegroundColor Cyan
        $ps51Exe = Join-Path $PSHOME "powershell.exe"
        $live12PrivNode = Join-Path $extractVerify "Runtime\Node\node.exe"
        $live12TsxLoaderUri = ConvertTo-SamAttNodeFileUri -Path (Join-Path $extractVerify "node_modules\tsx\dist\loader.mjs")
        $upgSafeCi12 = Join-Path $extractVerify "scripts\Upgrade_Production_Safe.ps1"
        Assert-LiveCondition (Test-Path -LiteralPath $live12PrivNode -PathType Leaf) "LIVE13_ONLY: Missing private Node.exe in extracted CI package"
        Assert-LiveCondition (Test-Path -LiteralPath $upgSafeCi12 -PathType Leaf) "LIVE13_ONLY: Missing scripts\Upgrade_Production_Safe.ps1 in extracted CI package"

        $resolvedZipSha12 = (Get-FileHash -LiteralPath $resolvedZip -Algorithm SHA256).Hash.ToLowerInvariant()
        $extRelMan12 = ([System.IO.File]::ReadAllText((Join-Path $extractVerify "release-manifest.json"), $utf8NoBom)) | ConvertFrom-Json
        $live12Commit = ([string]$extRelMan12.commitSha).Trim().ToLowerInvariant()
        Assert-LiveCondition ($live12Commit -match '^[a-f0-9]{40}$') "LIVE13_ONLY: Extracted CI artifact release-manifest.json must declare 40-hex commitSha"

        $livePaths = Get-SamAttUnifiedPaths -ApplicationRoot $spaceAppRoot -CallerScriptRoot $resolvedWorkspace
        New-Item -ItemType Directory -Path $livePaths.CertsDir -Force | Out-Null
        New-SamAttSelfSignedTlsFixtureViaNode -NodeExe $live12PrivNode -CertPath $livePaths.TlsCertPath -KeyPath $livePaths.TlsKeyPath -TempDir $ciLiveRoot -VerifyHttpsHandshake
        Import-CiTestCertToLocalMachineRoot -CertPath $livePaths.TlsCertPath
        $sqliteDbPath = Join-Path $livePaths.DataDir "ci_live_test.sqlite"

        $jwtSecret = ([Guid]::NewGuid().ToString("N") + [Guid]::NewGuid().ToString("N"))
        $scannerTok = ([Guid]::NewGuid().ToString("N") + [Guid]::NewGuid().ToString("N"))
        $envLines13 = @(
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
        $freshOnlyProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", (Join-Path $extractVerify "Install.ps1"),
            "-InstallMode", "Fresh",
            "-ApplicationRoot", $spaceAppRoot,
            "-SourcePackagePath", $resolvedZip,
            "-ServiceName", $TestServiceName,
            "-HttpsPort", [string]$TestHttpsPort,
            "-DbEngine", "sqlite_sandbox",
            "-ConfirmDatabaseTarget", "-SkipServiceRegistration", "-NonInteractive", "-Json"
        ) -WorkingDirectory $extractVerify -FailureCode "LIVE13_ONLY_FRESH_INSTALL"
        Assert-LiveCondition ($freshOnlyProc.ExitCode -eq 0) "LIVE13_ONLY: Fresh Install.ps1 failed (Exit=$($freshOnlyProc.ExitCode)): $(Protect-CiDiagnosticOutput -Text $freshOnlyProc.StdErr)"

        New-SamAttSelfSignedTlsFixtureViaNode -NodeExe $live12PrivNode -CertPath $livePaths.TlsCertPath -KeyPath $livePaths.TlsKeyPath -TempDir $ciLiveRoot -VerifyHttpsHandshake
        Import-CiTestCertToLocalMachineRoot -CertPath $livePaths.TlsCertPath
        [System.IO.File]::WriteAllText($livePaths.EnvFilePath, ($envLines13 + "`n"), $utf8NoBom)

        $repairOnlyProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", (Join-Path $extractVerify "Install.ps1"),
            "-InstallMode", "Repair",
            "-ApplicationRoot", $spaceAppRoot,
            "-SourcePackageDir", $extractVerify,
            "-ServiceName", $TestServiceName,
            "-HttpsPort", [string]$TestHttpsPort,
            "-DbEngine", "sqlite_sandbox",
            "-ServiceAccount", "NT AUTHORITY\LocalSystem",
            "-ConfirmDatabaseTarget", "-NonInteractive", "-Json"
        ) -WorkingDirectory $extractVerify -FailureCode "LIVE13_ONLY_REPAIR_INSTALL"
        Assert-LiveCondition ($repairOnlyProc.ExitCode -eq 0) "LIVE13_ONLY: Repair Install.ps1 failed (Exit=$($repairOnlyProc.ExitCode)): $(Protect-CiDiagnosticOutput -Text $repairOnlyProc.StdErr)"

        $installedPrivateNode = Join-Path $livePaths.RuntimeNodeDir "node.exe"
        $expectedLiveWinSwExe = Join-Path $livePaths.ServiceWinSWDir ($TestServiceName + ".exe")
        $live12PolicyDir = Join-Path $ciLiveRoot "live13_only_policy"
        New-Item -ItemType Directory -Path $live12PolicyDir -Force | Out-Null
        $live12PolicyPath = Join-Path $live12PolicyDir "approved-releases.json"
        $live12PolicyObj = [ordered]@{
            schemaVersion     = 1
            autoUpdate        = $false
            allowedRepository = "jk9krnvb6g-ai/Sam_Att-V2-Standalone"
            allowedBranch     = "main"
            updatedAt         = (Get-Date).ToUniversalTime().ToString("o")
            approvedReleases  = @(
                [ordered]@{
                    id                = "rel-live12-selfcontained"
                    version           = [string]$extRelMan12.version
                    releaseTag        = ("v" + [string]$extRelMan12.version)
                    commitSha         = $live12Commit
                    artifactSha256    = $resolvedZipSha12
                    minSchemaVersion  = "006"
                    publishedAt       = (Get-Date).ToUniversalTime().ToString("o")
                    provenance        = "github-actions:live13-only-ci"
                    notesThai         = "LIVE-13 targeted migration & recovery acceptance"
                    rollbackAllowed   = $true
                    releaseCapability = "SCANNER_TIME_CAPABLE"
                }
            )
        }
        [System.IO.File]::WriteAllText($live12PolicyPath, (($live12PolicyObj | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom)

        $live12AfterPathBSnap = Wait-SamAttLiveServiceReady `
            -ServiceName $TestServiceName `
            -ApplicationRoot $spaceAppRoot `
            -HttpsPort $TestHttpsPort `
            -ExpectedExecutablePath $expectedLiveWinSwExe `
            -NodeExecutablePath $installedPrivateNode `
            -TempDir $ciLiveRoot `
            -TimeoutSeconds 60 `
            -RequirePrivateNode `
            -RequireHttpsHealth `
            -FailureCode "LIVE13_ONLY_PRECONDITION_SERVICE_UNHEALTHY"
    }

    # -------------------------------------------------------------------------
    # LIVE-13: Full End-to-End Upgrade_Production_Safe.ps1 Lifecycle on Live WinSW Service
    # Covers: Case B (007->008 Migration approval + backup ack + execution + index verify),
    #         Worker+Bootstrap hash-verified recovery on injected failure, real WinSW restart
    #         + strict HealthCheck, and Case A (idempotent re-run at schema 008)
    # -------------------------------------------------------------------------
    $live13UpdateDir  = $livePaths.UpdateDir
    $live13BackupsDir = $livePaths.BackupsDir
    $live13WorkerDir  = Join-Path $live13UpdateDir "worker"
    $live13BootDir    = Join-Path $live13UpdateDir "bootstrap\runtime"
    $live13PolicyPath = Join-Path $live13UpdateDir "approved-releases.json"
    New-Item -ItemType Directory -Path (Join-Path $live13WorkerDir "scripts"), $live13BootDir -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $extractVerify "scripts\LifecycleLock.ps1") -Destination (Join-Path $live13WorkerDir "scripts\LifecycleLock.ps1") -Force
    [System.IO.File]::WriteAllText((Join-Path $live13WorkerDir "live13_worker_marker.txt"), "pre-upgrade-worker-state", $utf8NoBom)
    [System.IO.File]::WriteAllText((Join-Path $live13BootDir ".bootstrap-stamp.json"), '{"commit":"cd04898cb9d94ca67aaa0c2d880c7da73da8c2c4"}', $utf8NoBom)
    Copy-Item -LiteralPath $live12PolicyPath -Destination $live13PolicyPath -Force

    # Stop live WinSW service cleanly to reset isolated CI SQLite DB to schema 007 (001..007)
    [void](Write-LiveServiceStateCheckpoint -Milestone "Before-LIVE-13-DB-Reset" -ServiceName $TestServiceName -ApplicationRoot $spaceAppRoot -HttpsPort $TestHttpsPort -NodeExecutablePath $installedPrivateNode -TempDir $ciLiveRoot)
    & (Join-Path $spaceAppRoot "Manage.ps1") -ApplicationRoot $spaceAppRoot -Action Stop -ServiceName $TestServiceName -Json | Out-Null
    Assert-LiveCondition ($LASTEXITCODE -eq 0) "LIVE-13: Stopping '$TestServiceName' prior to schema 007 DB setup failed"
    $svcStopped13 = Write-LiveServiceStateCheckpoint -Milestone "LIVE-13-Stopped-For-DB-007-Setup" -ServiceName $TestServiceName -ApplicationRoot $spaceAppRoot -HttpsPort $TestHttpsPort -NodeExecutablePath $installedPrivateNode -TempDir $ciLiveRoot
    Assert-LiveCondition ($svcStopped13.ServiceStatus -eq "Stopped" -and $svcStopped13.WinSWProcessId -eq 0) "LIVE-13: Service '$TestServiceName' must reach Stopped state before deleting SQLite file"
    foreach ($dbCleanPath in @($sqliteDbPath, ($sqliteDbPath + "-wal"), ($sqliteDbPath + "-shm"))) {
        if (Test-Path -LiteralPath $dbCleanPath -PathType Leaf) {
            Remove-Item -LiteralPath $dbCleanPath -Force
        }
    }
    $live13Mig007Dir = Join-Path $ciLiveRoot "live13_migrations_007"
    New-Item -ItemType Directory -Path $live13Mig007Dir -Force | Out-Null
    $mig001To007Files = @(Get-ChildItem -LiteralPath (Join-Path $extractVerify "database\migrations") -File | Where-Object { $_.Extension -ieq ".sql" -and (-not $_.Name.StartsWith("008_")) } | Sort-Object Name)
    foreach ($mf13 in $mig001To007Files) {
        Copy-Item -LiteralPath $mf13.FullName -Destination (Join-Path $live13Mig007Dir $mf13.Name) -Force
    }
    $mig001To007Csv = (@($mig001To007Files | ForEach-Object { $_.Name })) -join ","
    $live13TempDiag = Get-SamAttTempContractDiagnostics -NodeExe $live12PrivNode -RequestedTempDir $RunnerTempDir -SandboxRoot $ciLiveRoot -EnvFilePath $livePaths.EnvFilePath -SqlitePath $sqliteDbPath -NodeEnvValue "test"
    Write-SamAttTempContractDiagnostics -Diagnostics $live13TempDiag -Context "LIVE-13-PreSeed"
    Assert-LiveCondition ($live13TempDiag.EnvFileWithinAuthoritativeOsTemp -and $live13TempDiag.SqliteWithinAuthoritativeOsTemp) "LIVE-13: EnvFilePath and SqlitePath must reside inside authoritative os.tmpdir() '$($live13TempDiag.AuthoritativeOsTempRoot)'"
    $seed007Proc = Invoke-SamAttNativeCommand `
        -Executable $live12PrivNode `
        -Arguments @("--import", $live12TsxLoaderUri, (Join-Path $extractVerify "backend\src\database\cli-migrate.ts"), ("--migrations-dir=" + $live13Mig007Dir), ("--approved-migrations=" + $mig001To007Csv), "--no-seed", "--json") `
        -WorkingDirectory $extractVerify `
        -IsolateSamAttEnvironment `
        -EnvironmentOverrides @{ SAM_ATT_ENV_PATH = $livePaths.EnvFilePath } `
        -FailureCode "LIVE13_SEED_007_FAILED" `
        -AllowNonZeroExit
    Assert-LiveCondition ($seed007Proc.ExitCode -eq 0) "LIVE-13: Seeding isolated SQLite DB to schema 007 failed: $($seed007Proc.StdErr)"

    # Verify DB is genuinely at schema 007 with 008 pending before running Cases B-1..B-3
    $ver007Proc = Invoke-SamAttNativeCommand `
        -Executable $live12PrivNode `
        -Arguments @("--import", $live12TsxLoaderUri, (Join-Path $extractVerify "backend\src\database\cli-migrate.ts"), "--verify-schema", ("--migrations-dir=" + $live13Mig007Dir), "--json") `
        -WorkingDirectory $extractVerify `
        -IsolateSamAttEnvironment `
        -EnvironmentOverrides @{ SAM_ATT_ENV_PATH = $livePaths.EnvFilePath } `
        -FailureCode "LIVE13_VERIFY_007_FAILED" `
        -AllowNonZeroExit
    Assert-LiveCondition ($ver007Proc.ExitCode -eq 0) "LIVE-13: cli-migrate --verify-schema on baseline 007 DB failed"
    $ver007Obj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $ver007Proc -RequireObject -Context "LIVE-13 cli-migrate --verify-schema 007" -FailureCode "LIVE13_VERIFY_007_JSON_FAILED"
    Assert-LiveCondition ((@($ver007Obj.appliedVersions) -contains "007") -and (-not (@($ver007Obj.appliedVersions) -contains "008"))) "LIVE-13: Baseline DB must contain applied version 007 and NOT 008"

    $pre007Proc = Invoke-SamAttNativeCommand `
        -Executable $live12PrivNode `
        -Arguments @("--import", $live12TsxLoaderUri, (Join-Path $extractVerify "backend\src\database\cli-preflight.ts"), "--json") `
        -WorkingDirectory $extractVerify `
        -IsolateSamAttEnvironment `
        -EnvironmentOverrides @{ SAM_ATT_ENV_PATH = $livePaths.EnvFilePath } `
        -FailureCode "LIVE13_PREFLIGHT_007_FAILED" `
        -AllowNonZeroExit
    $pre007Obj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $pre007Proc -RequireObject -Context "LIVE-13 cli-preflight 007" -FailureCode "LIVE13_PREFLIGHT_007_JSON_FAILED"
    Assert-LiveCondition ($pre007Proc.ExitCode -eq 1 -and $pre007Obj.ok -eq $false -and $pre007Obj.categories.databaseConnection.status -eq "PASS" -and (@($pre007Obj.pendingMigrations) -contains "008_department_shift_submissions.sql") -and (@($pre007Obj.missingTables) -contains "departments")) "LIVE-13: Pre-008 preflight must report DB connectivity PASS and detect pending migration 008_department_shift_submissions.sql + missing 008 tables before upgrade"

    $chk007Proc = Invoke-SamAttNativeCommand `
        -Executable $live12PrivNode `
        -Arguments @("--import", $live12TsxLoaderUri, (Join-Path $extractVerify "backend\src\database\cli-migrate.ts"), "--check-only", "--json") `
        -WorkingDirectory $extractVerify `
        -IsolateSamAttEnvironment `
        -EnvironmentOverrides @{ SAM_ATT_ENV_PATH = $livePaths.EnvFilePath } `
        -FailureCode "LIVE13_CHECK_ONLY_007_FAILED" `
        -AllowNonZeroExit
    Assert-LiveCondition ($chk007Proc.ExitCode -eq 0) "LIVE-13: cli-migrate --check-only on baseline 007 DB must succeed"
    $chk007Obj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $chk007Proc -RequireObject -Context "LIVE-13 cli-migrate --check-only 007" -FailureCode "LIVE13_CHECK_ONLY_007_JSON_FAILED"
    Assert-LiveCondition ((@($chk007Obj.pendingFiles) -contains "008_department_shift_submissions.sql") -and (-not (@($chk007Obj.appliedVersions) -contains "008"))) "LIVE-13: cli-migrate --check-only must confirm 008_department_shift_submissions.sql is pending on baseline 007 DB"

    $live13PreEnvSha   = (Get-FileHash -LiteralPath $livePaths.EnvFilePath -Algorithm SHA256).Hash.ToLowerInvariant()
    $live13PreCertSha  = (Get-FileHash -LiteralPath $livePaths.TlsCertPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $live13PreKeySha   = (Get-FileHash -LiteralPath $livePaths.TlsKeyPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $live13PreWkrSha   = (Get-FileHash -LiteralPath (Join-Path $live13WorkerDir "live13_worker_marker.txt") -Algorithm SHA256).Hash.ToLowerInvariant()
    $live13PreBootSha  = (Get-FileHash -LiteralPath (Join-Path $live13BootDir ".bootstrap-stamp.json") -Algorithm SHA256).Hash.ToLowerInvariant()

    # Prepare genuine forward-only ancestry state (HEAD~1 -> HEAD) with HMAC-signed ancestry proof
    $prevCommit13 = (& git -C $resolvedWorkspace rev-parse HEAD~1 2>$null | Out-String).Trim().ToLowerInvariant()
    $live13AncestryProofPath = Join-Path $live13UpdateDir "live13_ancestry_proof.json"
    $live13InstalledManifest = Join-Path $livePaths.AppDir "release-manifest.json"
    $live13AncestryArgs = @()
    function New-Live13FreshAncestryProof {
        param([string]$StageLabel = "Initial")
        if (-not ($prevCommit13 -match '^[a-f0-9]{40}$' -and $prevCommit13 -ne $live12Commit)) {
            return @()
        }
        $proofGenProc13 = Invoke-SamAttNativeCommand `
            -Executable $live12PrivNode `
            -Arguments @(
                "--import", $live12TsxLoaderUri,
                (Join-Path $extractVerify "backend\src\modules\deployment\cli-stage.ts"),
                "create-ancestry-proof",
                "--policy", $live13PolicyPath,
                "--installed-commit", $prevCommit13,
                "--target-commit", $live12Commit,
                "--git-repo-dir", $resolvedWorkspace,
                "--env-file", $livePaths.EnvFilePath,
                "--out", $live13AncestryProofPath,
                "--no-github-compare"
            ) `
            -WorkingDirectory $extractVerify `
            -IsolateSamAttEnvironment `
            -EnvironmentOverrides @{ SAM_ATT_ENV_PATH = $livePaths.EnvFilePath } `
            -FailureCode "LIVE13_PROOF_GEN_FAILED" `
            -AllowNonZeroExit
        Assert-LiveCondition ($proofGenProc13.ExitCode -eq 0 -and (Test-Path -LiteralPath $live13AncestryProofPath -PathType Leaf)) "LIVE-13 ($StageLabel): Creating signed forward-only ancestry proof failed: $($proofGenProc13.StdErr) $($proofGenProc13.StdOut)"
        return @("-AncestryProofPath", $live13AncestryProofPath)
    }

    if ($prevCommit13 -match '^[a-f0-9]{40}$' -and $prevCommit13 -ne $live12Commit) {
        $prevManifest13Json = ([ordered]@{
            serviceName    = "Sam_Att V2 Standalone"
            version        = "2.1.17"
            releaseId      = "rel-live13-prev"
            commitSha      = $prevCommit13
            buildTimestamp = (Get-Date).ToUniversalTime().ToString("o")
            provenance     = "ci-live13-baseline"
            autoUpdate     = $false
        } | ConvertTo-Json -Depth 4) + "`n"
        [System.IO.File]::WriteAllText($live13InstalledManifest, $prevManifest13Json, $utf8NoBom)
        $live13AncestryArgs = New-Live13FreshAncestryProof -StageLabel "CaseB1"
    } else {
        # Shallow clone without HEAD~1: remove installed release-manifest.json so baseline acts as initial install
        if (Test-Path -LiteralPath $live13InstalledManifest -PathType Leaf) {
            Remove-Item -LiteralPath $live13InstalledManifest -Force
        }
    }

    # Case B-1: Refusal without -ApproveSchemaMigration
    $caseB1Proc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments (@(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $upgSafeCi12,
        "-SamAttRoot", $spaceAppRoot, "-DeploymentsDir", $live13UpdateDir, "-BackupRootDir", $live13BackupsDir,
        "-ServiceName", $TestServiceName, "-HostName", "localhost", "-HttpsPort", ([string]$TestHttpsPort),
        "-SourceArchivePath", $resolvedZip, "-ApprovedReleaseId", "rel-live12-selfcontained",
        "-ApprovedReleasesPath", $live13PolicyPath, "-TargetCommit", $live12Commit, "-Json"
    ) + $live13AncestryArgs) -WorkingDirectory $extractVerify -FailureCode "LIVE13_CASEB1_EXEC"
    $caseB1Obj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $caseB1Proc -RequireObject -Context "LIVE-13 Case B-1 Upgrade_Production_Safe.ps1 -Json" -FailureCode "LIVE13_CASEB1_JSON_FAILED"
    Assert-LiveCondition ($caseB1Proc.ExitCode -eq 1 -and $caseB1Obj.ok -eq $false -and ($caseB1Obj.error -match "MIGRATION_APPROVAL_REQUIRED")) "LIVE-13 Case B-1: Pending Migration 008 without -ApproveSchemaMigration must fail closed with MIGRATION_APPROVAL_REQUIRED"
    $postB1Pre = Invoke-SamAttNativeCommand -Executable $live12PrivNode -Arguments @("--import", $live12TsxLoaderUri, (Join-Path $extractVerify "backend\src\database\cli-preflight.ts"), "--json") -WorkingDirectory $extractVerify -IsolateSamAttEnvironment -EnvironmentOverrides @{ SAM_ATT_ENV_PATH = $livePaths.EnvFilePath } -FailureCode "LIVE13_CASEB1_PREFLIGHT" -AllowNonZeroExit
    $postB1PreObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $postB1Pre -RequireObject -Context "LIVE-13 Case B-1 cli-preflight" -FailureCode "LIVE13_CASEB1_PREFLIGHT_JSON_FAILED"
    Assert-LiveCondition ($postB1Pre.ExitCode -eq 1 -and $postB1PreObj.ok -eq $false -and (@($postB1PreObj.pendingMigrations) -contains "008_department_shift_submissions.sql") -and (@($postB1PreObj.missingTables) -contains "departments")) "LIVE-13 Case B-1: DB must remain untouched at schema 007 after refusal"

    # Case B-2: Refusal without -AcknowledgeNoDatabaseBackup or -DatabaseBackupVerified
    $caseB2Proc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments (@(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $upgSafeCi12,
        "-SamAttRoot", $spaceAppRoot, "-DeploymentsDir", $live13UpdateDir, "-BackupRootDir", $live13BackupsDir,
        "-ServiceName", $TestServiceName, "-HostName", "localhost", "-HttpsPort", ([string]$TestHttpsPort),
        "-SourceArchivePath", $resolvedZip, "-ApprovedReleaseId", "rel-live12-selfcontained",
        "-ApprovedReleasesPath", $live13PolicyPath, "-TargetCommit", $live12Commit,
        "-ApproveSchemaMigration", "-ApprovedMigrations", "008_department_shift_submissions.sql", "-Json"
    ) + $live13AncestryArgs) -WorkingDirectory $extractVerify -FailureCode "LIVE13_CASEB2_EXEC"
    $caseB2Obj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $caseB2Proc -RequireObject -Context "LIVE-13 Case B-2 Upgrade_Production_Safe.ps1 -Json" -FailureCode "LIVE13_CASEB2_JSON_FAILED"
    Assert-LiveCondition ($caseB2Proc.ExitCode -eq 1 -and $caseB2Obj.ok -eq $false -and ($caseB2Obj.error -match "DATABASE_BACKUP_ACK_REQUIRED")) "LIVE-13 Case B-2: Pending Migration 008 without backup acknowledgement must fail closed with DATABASE_BACKUP_ACK_REQUIRED"
    $postB2Pre = Invoke-SamAttNativeCommand -Executable $live12PrivNode -Arguments @("--import", $live12TsxLoaderUri, (Join-Path $extractVerify "backend\src\database\cli-preflight.ts"), "--json") -WorkingDirectory $extractVerify -IsolateSamAttEnvironment -EnvironmentOverrides @{ SAM_ATT_ENV_PATH = $livePaths.EnvFilePath } -FailureCode "LIVE13_CASEB2_PREFLIGHT" -AllowNonZeroExit
    $postB2PreObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $postB2Pre -RequireObject -Context "LIVE-13 Case B-2 cli-preflight" -FailureCode "LIVE13_CASEB2_PREFLIGHT_JSON_FAILED"
    Assert-LiveCondition ($postB2Pre.ExitCode -eq 1 -and $postB2PreObj.ok -eq $false -and (@($postB2PreObj.pendingMigrations) -contains "008_department_shift_submissions.sql") -and (@($postB2PreObj.missingTables) -contains "departments")) "LIVE-13 Case B-2: DB must remain untouched at schema 007 after refusal"

    # Case B-3 (Full Live 007 -> 008 Upgrade + Path B Staging + ActivateOnly + Real WinSW Restart + Strict HealthCheck)
    $live13AncestryArgs = New-Live13FreshAncestryProof -StageLabel "CaseB3"
    $caseB3Proc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments (@(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $upgSafeCi12,
        "-SamAttRoot", $spaceAppRoot, "-DeploymentsDir", $live13UpdateDir, "-BackupRootDir", $live13BackupsDir,
        "-ServiceName", $TestServiceName, "-HostName", "localhost", "-HttpsPort", ([string]$TestHttpsPort),
        "-SourceArchivePath", $resolvedZip, "-ApprovedReleaseId", "rel-live12-selfcontained",
        "-ApprovedReleasesPath", $live13PolicyPath, "-TargetCommit", $live12Commit,
        "-ApproveSchemaMigration", "-ApprovedMigrations", "008_department_shift_submissions.sql",
        "-AcknowledgeNoDatabaseBackup", "-Json"
    ) + $live13AncestryArgs) -WorkingDirectory $extractVerify -FailureCode "LIVE13_CASEB3_EXEC"
    if ($caseB3Proc.ExitCode -ne 0) {
        Write-Host ("[DIAG] LIVE-13 Case B-3 StdOut:`n" + (Protect-CiDiagnosticOutput -Text $caseB3Proc.StdOut)) -ForegroundColor Yellow
        Write-Host ("[DIAG] LIVE-13 Case B-3 StdErr:`n" + (Protect-CiDiagnosticOutput -Text $caseB3Proc.StdErr)) -ForegroundColor Yellow
    }
    Assert-LiveCondition ($caseB3Proc.ExitCode -eq 0) "LIVE-13 Case B-3: Full live Upgrade_Production_Safe.ps1 (007->008 + WinSW restart + HealthCheck) failed"
    $caseB3Obj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $caseB3Proc -RequireObject -Context "LIVE-13 Case B-3 Upgrade_Production_Safe.ps1 -Json" -FailureCode "LIVE13_CASEB3_JSON_FAILED"
    Assert-LiveCondition ($caseB3Obj.ok -eq $true -and $caseB3Obj.protectedUntouched -is [bool] -and $caseB3Obj.protectedUntouched -eq $true -and $caseB3Obj.packageMode -ceq "VERIFIED_SELF_CONTAINED" -and ([string]$caseB3Obj.commitSha).Trim().ToLowerInvariant() -ceq $live12Commit -and ([string]$caseB3Obj.artifactSha256).Trim().ToLowerInvariant() -ceq $resolvedZipSha12 -and $caseB3Obj.migrationSummary.initialSchemaVersion -eq "007" -and ($caseB3Obj.migrationSummary.executedMigrations -contains "008_department_shift_submissions.sql") -and ($caseB3Obj.migrationSummary.verifiedAppliedVersions -contains "008") -and [int]$caseB3Obj.migrationSummary.verifiedTablesCount -gt 0 -and [int]$caseB3Obj.migrationSummary.verifiedIndexesCount -gt 0 -and $caseB3Obj.migrationSummary.databaseBackupRiskStatus -eq "EXPLICITLY_SKIPPED_ACKNOWLEDGED_BY_OPERATOR") "LIVE-13 Case B-3: Migration 008 execution, version/table/index verification, commit/artifact parity, and backup-risk acknowledgement must be recorded"
    Assert-LiveCondition ((-not [string]::IsNullOrWhiteSpace([string]$caseB3Obj.updaterBackupDir)) -and (Test-Path -LiteralPath ([string]$caseB3Obj.updaterBackupDir) -PathType Container)) "LIVE-13 Case B-3: updaterBackupDir must exist"
    Assert-LiveCondition (@(Get-ChildItem -LiteralPath $live13BackupsDir -Directory -ErrorAction SilentlyContinue).Count -ge 1) "LIVE-13 Case B-3: Application snapshot backup directory must exist under Backups"
    Assert-LiveCondition (Test-Path -LiteralPath $live13InstalledManifest -PathType Leaf) "LIVE-13 Case B-3: Installed App\release-manifest.json must exist"
    $b3InstalledMan = ([System.IO.File]::ReadAllText($live13InstalledManifest, $utf8NoBom)) | ConvertFrom-Json
    Assert-LiveCondition (([string]$b3InstalledMan.commitSha).Trim().ToLowerInvariant() -ceq $live12Commit) "LIVE-13 Case B-3: Installed release-manifest.json commitSha must match target '$live12Commit'"
    Assert-LiveCondition ((Get-FileHash -LiteralPath $livePaths.EnvFilePath -Algorithm SHA256).Hash.ToLowerInvariant() -eq $live13PreEnvSha) "LIVE-13 Case B-3: Config\.env must remain byte-for-byte untouched"
    Assert-LiveCondition ((Get-FileHash -LiteralPath $livePaths.TlsCertPath -Algorithm SHA256).Hash.ToLowerInvariant() -eq $live13PreCertSha) "LIVE-13 Case B-3: Certs\server.crt must remain byte-for-byte untouched"
    Assert-LiveCondition ((Get-FileHash -LiteralPath $livePaths.TlsKeyPath -Algorithm SHA256).Hash.ToLowerInvariant() -eq $live13PreKeySha) "LIVE-13 Case B-3: Certs\server.key must remain byte-for-byte untouched"
    Assert-LiveCondition (-not (Test-Path -LiteralPath (Join-Path $live13UpdateDir "lifecycle.lock"))) "LIVE-13 Case B-3: lifecycle.lock must be cleaned up after completion"

    $postB3MigVerProc = Invoke-SamAttNativeCommand -Executable $live12PrivNode -Arguments @("--import", $live12TsxLoaderUri, (Join-Path $extractVerify "backend\src\database\cli-migrate.ts"), "--verify-schema", "--json") -WorkingDirectory $extractVerify -IsolateSamAttEnvironment -EnvironmentOverrides @{ SAM_ATT_ENV_PATH = $livePaths.EnvFilePath } -FailureCode "LIVE13_CASEB3_SCHEMA_VERIFY" -AllowNonZeroExit
    Assert-LiveCondition ($postB3MigVerProc.ExitCode -eq 0) "LIVE-13 Case B-3: Independent cli-migrate --verify-schema must pass after 007->008 migration"
    $postB3MigVerObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $postB3MigVerProc -RequireObject -Context "LIVE-13 Case B-3 cli-migrate --verify-schema" -FailureCode "LIVE13_CASEB3_SCHEMA_JSON_FAILED"
    Assert-LiveCondition ($postB3MigVerObj.ok -eq $true -and $postB3MigVerObj.schemaVerification.ok -eq $true -and (@($postB3MigVerObj.appliedVersions) -contains "008") -and @($postB3MigVerObj.pendingFiles).Count -eq 0 -and @($postB3MigVerObj.checksumMismatches).Count -eq 0) "LIVE-13 Case B-3: Independent schema verification must confirm applied version 008, zero pendingFiles, and zero checksum mismatches"
    foreach ($req008Table in @("departments", "shift_submission_batches", "shift_submission_items", "hr_shift_batch_runs")) {
        Assert-LiveCondition (@($postB3MigVerObj.schemaVerification.verifiedTables) -contains $req008Table) "LIVE-13 Case B-3: Independent schema verification must confirm Migration 008 table '$req008Table'"
    }
    Assert-LiveCondition (@($postB3MigVerObj.schemaVerification.missingTables).Count -eq 0) "LIVE-13 Case B-3: Independent schema verification must report zero missingTables"
    $canSubmitColOk = @($postB3MigVerObj.schemaVerification.verifiedColumns | Where-Object { $_.table -eq "users" -and $_.column -eq "can_submit_department_shift" -and $_.status -eq "OK" }).Count -eq 1
    Assert-LiveCondition $canSubmitColOk "LIVE-13 Case B-3: Independent schema verification must confirm column users.can_submit_department_shift with status OK"
    foreach ($req008Idx in @("idx_departments_active_name", "uq_ssb_dept_rev", "uq_ssb_active_slot", "uq_ssb_idempotency", "idx_ssb_period_status", "idx_ssb_dept_period", "idx_ssi_batch_valid", "idx_ssi_person_date", "uq_hsbr_idempotency", "idx_hsbr_period_created")) {
        $idxMatchedOk = @($postB3MigVerObj.schemaVerification.verifiedIndexes | Where-Object { $_.indexName -eq $req008Idx -and $_.status -eq "OK" }).Count -eq 1
        Assert-LiveCondition $idxMatchedOk "LIVE-13 Case B-3: Independent schema verification must confirm Migration 008 index '$req008Idx' with status OK"
    }
    Assert-LiveCondition (@($postB3MigVerObj.schemaVerification.missingIndexes).Count -eq 0 -and @($postB3MigVerObj.schemaVerification.mismatchedIndexes).Count -eq 0) "LIVE-13 Case B-3: Independent schema verification must report zero missingIndexes and zero mismatchedIndexes"

    $postB3PreProc = Invoke-SamAttNativeCommand -Executable $live12PrivNode -Arguments @("--import", $live12TsxLoaderUri, (Join-Path $extractVerify "backend\src\database\cli-preflight.ts"), "--json") -WorkingDirectory $extractVerify -IsolateSamAttEnvironment -EnvironmentOverrides @{ SAM_ATT_ENV_PATH = $livePaths.EnvFilePath } -FailureCode "LIVE13_CASEB3_PREFLIGHT" -AllowNonZeroExit
    Assert-LiveCondition ($postB3PreProc.ExitCode -eq 0) "LIVE-13 Case B-3: Independent cli-preflight --json must exit 0 after 007->008 migration"
    $postB3PreObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $postB3PreProc -RequireObject -Context "LIVE-13 Case B-3 cli-preflight post" -FailureCode "LIVE13_CASEB3_PREFLIGHT_JSON_FAILED"
    Assert-LiveCondition ($postB3PreObj.ok -eq $true -and @($postB3PreObj.missingTables).Count -eq 0 -and @($postB3PreObj.missingColumns).Count -eq 0 -and @($postB3PreObj.pendingMigrations).Count -eq 0) "LIVE-13 Case B-3: Post-008 preflight must report ok=true with zero missingTables, missingColumns, and pendingMigrations"

    $postB3SvcSnap = Wait-SamAttLiveServiceReady `
        -ServiceName $TestServiceName `
        -ApplicationRoot $spaceAppRoot `
        -HttpsPort $TestHttpsPort `
        -ExpectedExecutablePath $expectedLiveWinSwExe `
        -NodeExecutablePath $installedPrivateNode `
        -TempDir $ciLiveRoot `
        -TimeoutSeconds 60 `
        -RequirePrivateNode `
        -RequireHttpsHealth `
        -FailureCode "LIVE13_CASEB3_SERVICE_UNHEALTHY"
    Assert-LiveCondition ($postB3SvcSnap.WinSWProcessId -gt 0 -and $postB3SvcSnap.WinSWProcessId -ne $live12AfterPathBSnap.WinSWProcessId) "LIVE-13 Case B-3: Real WinSW activation must restart '$TestServiceName' to a live new WinSW PID"
    Write-Host ("[TIMELINE][After-LIVE-13-CaseB3] {0}" -f $postB3SvcSnap.FormattedSummary) -ForegroundColor DarkCyan

    # Reset installed release-manifest.json back to ancestor commit (DB remains at 008) for Recovery & Case A forward-only runs
    if ($prevCommit13 -match '^[a-f0-9]{40}$' -and $prevCommit13 -ne $live12Commit) {
        [System.IO.File]::WriteAllText($live13InstalledManifest, $prevManifest13Json, $utf8NoBom)
    } else {
        if (Test-Path -LiteralPath $live13InstalledManifest -PathType Leaf) {
            Remove-Item -LiteralPath $live13InstalledManifest -Force
        }
    }

    # Case H/Recovery: Inject failure after Worker+Bootstrap refresh and verify BOTH restore with verified SHA-256 hashes (no false DB rollback claim)
    [System.IO.File]::WriteAllText((Join-Path $live13WorkerDir "live13_worker_marker.txt"), "pre-upgrade-worker-state", $utf8NoBom)
    [System.IO.File]::WriteAllText((Join-Path $live13BootDir ".bootstrap-stamp.json"), '{"commit":"cd04898cb9d94ca67aaa0c2d880c7da73da8c2c4"}', $utf8NoBom)
    $live13AncestryArgs = New-Live13FreshAncestryProof -StageLabel "CaseRecovery"
    $caseRecProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments (@(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $upgSafeCi12,
        "-SamAttRoot", $spaceAppRoot, "-DeploymentsDir", $live13UpdateDir, "-BackupRootDir", $live13BackupsDir,
        "-ServiceName", $TestServiceName, "-HostName", "localhost", "-HttpsPort", ([string]$TestHttpsPort),
        "-SourceArchivePath", $resolvedZip, "-ApprovedReleaseId", "rel-live12-selfcontained",
        "-ApprovedReleasesPath", $live13PolicyPath, "-TargetCommit", $live12Commit,
        "-FaultInjectStage", "AfterWorkerBootstrapRefresh", "-AllowTestFaultInjection", "-Json"
    ) + $live13AncestryArgs) -WorkingDirectory $extractVerify -FailureCode "LIVE13_RECOVERY_EXEC"
    $caseRecObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $caseRecProc -RequireObject -Context "LIVE-13 Recovery Upgrade_Production_Safe.ps1 -Json" -FailureCode "LIVE13_RECOVERY_JSON_FAILED"
    Assert-LiveCondition ($caseRecProc.ExitCode -eq 1 -and $caseRecObj.ok -eq $false -and $caseRecObj.recovery.attempted -eq $true -and $caseRecObj.recovery.ok -eq $true -and $caseRecObj.recovery.allHashesVerified -eq $true -and [int]$caseRecObj.recovery.worker.verifiedFileCount -gt 0 -and [int]$caseRecObj.recovery.bootstrap.verifiedFileCount -gt 0 -and (-not [string]::IsNullOrWhiteSpace([string]$caseRecObj.recovery.reportPath)) -and (Test-Path -LiteralPath ([string]$caseRecObj.recovery.reportPath) -PathType Leaf)) "LIVE-13 Recovery: Injected failure must restore & SHA-256 verify BOTH Worker and Bootstrap with report written"
    $recReportRaw = [System.IO.File]::ReadAllText([string]$caseRecObj.recovery.reportPath, $utf8NoBom)
    Assert-LiveCondition (-not ($recReportRaw -match '"databaseRollback"\s*:\s*true|"dbRolledBack"\s*:\s*true')) "LIVE-13 Recovery: Recovery report must never falsely claim automated database rollback"
    Assert-LiveCondition ((Get-FileHash -LiteralPath (Join-Path $live13WorkerDir "live13_worker_marker.txt") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $live13PreWkrSha) "LIVE-13 Recovery: Worker marker file must match pre-upgrade SHA-256"
    Assert-LiveCondition ((Get-FileHash -LiteralPath (Join-Path $live13BootDir ".bootstrap-stamp.json") -Algorithm SHA256).Hash.ToLowerInvariant() -eq $live13PreBootSha) "LIVE-13 Recovery: Bootstrap .bootstrap-stamp.json must match pre-upgrade SHA-256"
    Assert-LiveCondition (-not (Test-Path -LiteralPath (Join-Path $live13UpdateDir "lifecycle.lock"))) "LIVE-13 Recovery: lifecycle.lock must be cleaned up on failure rollback"
    Assert-LiveCondition ((Get-FileHash -LiteralPath $livePaths.EnvFilePath -Algorithm SHA256).Hash.ToLowerInvariant() -eq $live13PreEnvSha) "LIVE-13 Recovery: Config\.env must remain byte-for-byte untouched"
    $postRecMigVerProc = Invoke-SamAttNativeCommand -Executable $live12PrivNode -Arguments @("--import", $live12TsxLoaderUri, (Join-Path $extractVerify "backend\src\database\cli-migrate.ts"), "--verify-schema", "--json") -WorkingDirectory $extractVerify -IsolateSamAttEnvironment -EnvironmentOverrides @{ SAM_ATT_ENV_PATH = $livePaths.EnvFilePath } -FailureCode "LIVE13_RECOVERY_SCHEMA_VERIFY" -AllowNonZeroExit
    Assert-LiveCondition ($postRecMigVerProc.ExitCode -eq 0) "LIVE-13 Recovery: Database schema 008 must remain compatible and intact after failure rollback"
    $postRecMigVerObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $postRecMigVerProc -RequireObject -Context "LIVE-13 Recovery cli-migrate --verify-schema" -FailureCode "LIVE13_RECOVERY_SCHEMA_JSON_FAILED"
    Assert-LiveCondition ($postRecMigVerObj.ok -eq $true -and (@($postRecMigVerObj.appliedVersions) -contains "008") -and @($postRecMigVerObj.pendingFiles).Count -eq 0) "LIVE-13 Recovery: Schema verification after rollback must still confirm applied version 008 and zero pendingFiles"
    [void](Write-LiveServiceStateCheckpoint -Milestone "After-LIVE-13-Recovery" -ServiceName $TestServiceName -ApplicationRoot $spaceAppRoot -HttpsPort $TestHttpsPort -NodeExecutablePath $installedPrivateNode -TempDir $ciLiveRoot -IncludeHttpsHealthProbe)

    # Case A: Re-run live Upgrade_Production_Safe.ps1 when DB is ALREADY at schema 008 (no -ApproveSchemaMigration required)
    $live13AncestryArgs = New-Live13FreshAncestryProof -StageLabel "CaseA"
    $caseAProc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments (@(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", $upgSafeCi12,
        "-SamAttRoot", $spaceAppRoot, "-DeploymentsDir", $live13UpdateDir, "-BackupRootDir", $live13BackupsDir,
        "-ServiceName", $TestServiceName, "-HostName", "localhost", "-HttpsPort", ([string]$TestHttpsPort),
        "-SourceArchivePath", $resolvedZip, "-ApprovedReleaseId", "rel-live12-selfcontained",
        "-ApprovedReleasesPath", $live13PolicyPath, "-TargetCommit", $live12Commit, "-Json"
    ) + $live13AncestryArgs) -WorkingDirectory $extractVerify -FailureCode "LIVE13_CASEA_EXEC"
    Assert-LiveCondition ($caseAProc.ExitCode -eq 0) "LIVE-13 Case A: Live Upgrade_Production_Safe.ps1 when DB is already at schema 008 must succeed"
    $caseAObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $caseAProc -RequireObject -Context "LIVE-13 Case A Upgrade_Production_Safe.ps1 -Json" -FailureCode "LIVE13_CASEA_JSON_FAILED"
    Assert-LiveCondition ($caseAObj.ok -eq $true -and $caseAObj.protectedUntouched -is [bool] -and $caseAObj.protectedUntouched -eq $true -and $caseAObj.packageMode -ceq "VERIFIED_SELF_CONTAINED" -and ([string]$caseAObj.commitSha).Trim().ToLowerInvariant() -ceq $live12Commit -and ([string]$caseAObj.artifactSha256).Trim().ToLowerInvariant() -ceq $resolvedZipSha12 -and $caseAObj.migrationSummary.initialSchemaVersion -eq "008" -and @($caseAObj.migrationSummary.executedMigrations).Count -eq 0 -and $caseAObj.migrationSummary.skippedReason -eq "ALREADY_APPLIED_AT_SCHEMA_008") "LIVE-13 Case A: Schema 008 already applied must skip DDL cleanly, confirm VERIFIED_SELF_CONTAINED commit/artifact parity, and pass full Path B + ActivateOnly + HealthCheck"
    $caseAInstalledMan = ([System.IO.File]::ReadAllText($live13InstalledManifest, $utf8NoBom)) | ConvertFrom-Json
    Assert-LiveCondition (([string]$caseAInstalledMan.commitSha).Trim().ToLowerInvariant() -ceq $live12Commit) "LIVE-13 Case A: Installed release-manifest.json commitSha must match target '$live12Commit'"
    Assert-LiveCondition (-not (Test-Path -LiteralPath (Join-Path $live13UpdateDir "lifecycle.lock"))) "LIVE-13 Case A: lifecycle.lock must be absent after upgrade"
    Assert-LiveCondition ((Get-FileHash -LiteralPath $livePaths.EnvFilePath -Algorithm SHA256).Hash.ToLowerInvariant() -eq $live13PreEnvSha) "LIVE-13 Case A: Config\.env must remain byte-for-byte untouched"
    Assert-LiveCondition ((Get-FileHash -LiteralPath $livePaths.TlsCertPath -Algorithm SHA256).Hash.ToLowerInvariant() -eq $live13PreCertSha) "LIVE-13 Case A: Certs\server.crt must remain byte-for-byte untouched"
    Assert-LiveCondition ((Get-FileHash -LiteralPath $livePaths.TlsKeyPath -Algorithm SHA256).Hash.ToLowerInvariant() -eq $live13PreKeySha) "LIVE-13 Case A: Certs\server.key must remain byte-for-byte untouched"
    $live13FinalSvc = Get-Service -Name $TestServiceName -ErrorAction SilentlyContinue
    Assert-LiveCondition ($null -ne $live13FinalSvc -and $live13FinalSvc.Status -eq [System.ServiceProcess.ServiceControllerStatus]::Running) "LIVE-13 Case A: Live WinSW service '$TestServiceName' must remain Running after upgrade"
    $live13FinalNode = Join-Path $livePaths.RuntimeNodeDir "node.exe"
    $live13FinalHealth = Test-SamAttHttpsHealthViaPrivateNode -NodeExecutablePath $live13FinalNode -TlsCertPath $livePaths.TlsCertPath -HttpsPort $TestHttpsPort -TempDir $ciLiveRoot
    Assert-LiveCondition ($live13FinalHealth.Ready -eq $true -and $live13FinalHealth.StatusCode -eq 200 -and $live13FinalHealth.StatusField -eq "OK") "LIVE-13 Case A: Post-upgrade HTTPS GET /api/Sam_Att/health must return HTTP 200 OK (got HTTP=$($live13FinalHealth.StatusCode) Err=$($live13FinalHealth.Error))"
    $postCaseASvcSnap = Wait-SamAttLiveServiceReady `
        -ServiceName $TestServiceName `
        -ApplicationRoot $spaceAppRoot `
        -HttpsPort $TestHttpsPort `
        -ExpectedExecutablePath $expectedLiveWinSwExe `
        -NodeExecutablePath $live13FinalNode `
        -TempDir $ciLiveRoot `
        -TimeoutSeconds 30 `
        -RequirePrivateNode `
        -RequireHttpsHealth `
        -FailureCode "LIVE13_CASEA_SERVICE_UNHEALTHY"
    Assert-LiveCondition ($postCaseASvcSnap.WinSWProcessId -gt 0 -and $postCaseASvcSnap.WinSWProcessId -ne $postB3SvcSnap.WinSWProcessId) "LIVE-13 Case A: Activation must restart WinSW service cleanly to a new live WinSW PID"
    Write-Host ("[TIMELINE][After-LIVE-13-CaseA-Final] {0}" -f $postCaseASvcSnap.FormattedSummary) -ForegroundColor DarkCyan
    Write-Host "[PASS] LIVE-13: Full end-to-end Upgrade_Production_Safe.ps1 (Cases A, B-1/2/3, Worker+Bootstrap hash-verified rollback, WinSW restart & strict HealthCheck) verified under Windows PowerShell 5.1." -ForegroundColor Green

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
    foreach ($svcToClean in @($TestServiceName, $TestLegacyServiceName)) {
        try {
            $sClean = Get-Service -Name $svcToClean -ErrorAction SilentlyContinue
            if ($null -ne $sClean) {
                if ($sClean.Status -ne [System.ServiceProcess.ServiceControllerStatus]::Stopped) {
                    Stop-Service -Name $svcToClean -Force -ErrorAction SilentlyContinue
                    $cleanSw = [System.Diagnostics.Stopwatch]::StartNew()
                    while ($cleanSw.Elapsed.TotalSeconds -lt 10) {
                        $curClean = Get-Service -Name $svcToClean -ErrorAction SilentlyContinue
                        if ($null -eq $curClean -or $curClean.Status -eq [System.ServiceProcess.ServiceControllerStatus]::Stopped) { break }
                        Start-Sleep -Milliseconds 250
                    }
                }
                & sc.exe delete $svcToClean 2>&1 | Out-Null
                Start-Sleep -Milliseconds 250
            }
        } catch {
            # best effort cleanup
        }
    }
    Remove-CiTestCertsFromLocalMachineRoot
    if (Test-Path -LiteralPath $ciLiveRoot) {
        Remove-Item -LiteralPath $ciLiveRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}

$global:LASTEXITCODE = 0
exit 0
