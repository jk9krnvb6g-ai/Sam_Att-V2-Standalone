<#
.SYNOPSIS
    Sam_Att V2 Standalone - Targeted Staging Result JSON Contract, TLS Fixture & Live Lifecycle Subset Harness (V1.0.14)
.DESCRIPTION
    Reproduces and guards LIVE-12 DryRun diagnostics, Staging Result JSON contract, PowerShell 5.1 + Node.js TLS
    fixture compatibility, and active WinSW service state isolation under Windows PowerShell 5.1:
    1. Verifies 7-bit ASCII, UTF-8 without BOM, New-Object compliance, PS 5.1 AST param-block compliance,
       zero .NET Core-only cryptography APIs, and zero stale '.isPrebuilt' consumption across consumers.
    2. When -RunTlsFixtureRegression is supplied, executes rapid standalone Windows PowerShell 5.1 + Node.js
       TLS fixture acceptance (RSA PKCS#8 + X.509 v3 DNS:localhost SAN, live HTTPS handshake, negative
       mismatched/corrupt key fail-closed detection, and strict temp cleanup across configured iterations).
    3. Exercises positive Staging Result JSON contracts across all three deployment modes and all 10 negative cases,
       8-case WinSW/Node Service State Isolation Matrix (Cases A..H), and DryRun contract Cases I..L.
    4. When -RunLiveLifecycleSubset is supplied alongside -SelfContainedZipPath, runs isolated WinSW service setup
       (via PS 5.1-compatible Node TLS fixture), full LIVE-12 fixture parity (.env + BOUND_PROOF forward ancestry),
       sanitized DryRun diagnostics via Assert-SamAttLiveDryRunResult, Stage_Build_Sam_Att.ps1 Path B staging,
       12-case negative regression matrix (Cases A..L), and strict service isolation verification.
#>
[CmdletBinding()]
param(
    [string]$WorkspaceRoot = (Split-Path -Parent $PSScriptRoot),
    [string]$SelfContainedZipPath = "",
    [string]$NodeExecutablePath = "",
    [string]$RunnerTempDir = $env:TEMP,
    [ValidateRange(1, 5)]
    [int]$Iterations = 1,
    [switch]$RunLiveLifecycleSubset,
    [switch]$RunTlsFixtureRegression,
    [string]$DiagnosticOutputDir = "",
    [switch]$CollectAllFailures,
    [string]$ResultOutputDir = "",
    [string]$TestIdPrefix = "",
    [string]$ExpectedCommitSha = "",
    [string]$ExpectedArtifactSha256 = "",
    [ValidateSet("All", "PackageIntegrity", "PathBStaging", "ServiceIsolation", "NegativeAcceptance", "WinSwLifecycle")]
    [string]$SubsetScope = "All"
)

$ErrorActionPreference = "Stop"

$resolvedWorkspace = [System.IO.Path]::GetFullPath($WorkspaceRoot).TrimEnd('\', '/')
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

$bootstrapPath = Join-Path $resolvedWorkspace "scripts\BootstrapRuntime.ps1"
$rootResolverPath = Join-Path $resolvedWorkspace "scripts\RootResolver.ps1"
if (-not (Test-Path -LiteralPath $bootstrapPath -PathType Leaf)) {
    throw "STAGING_CONTRACT_CI_MISSING_BOOTSTRAP: scripts\BootstrapRuntime.ps1 not found under '$resolvedWorkspace'."
}
if (-not (Test-Path -LiteralPath $rootResolverPath -PathType Leaf)) {
    throw "STAGING_CONTRACT_CI_MISSING_ROOT_RESOLVER: scripts\RootResolver.ps1 not found under '$resolvedWorkspace'."
}
. $bootstrapPath
. $rootResolverPath

function Assert-StagingContractCondition {
    param(
        [bool]$Condition,
        [string]$Message
    )
    if (-not $Condition) {
        throw "STAGING_CONTRACT_CI_FAILED: $Message"
    }
}

$script:CollectedCaseResults = New-Object System.Collections.Generic.List[object]

function Write-StagingCollectedResultsJson {
    param(
        [Parameter(Mandatory = $true)][string]$FileName
    )
    if ([string]::IsNullOrWhiteSpace($ResultOutputDir)) { return }
    $resDirResolved = [System.IO.Path]::GetFullPath($ResultOutputDir)
    if (-not (Test-Path -LiteralPath $resDirResolved -PathType Container)) {
        New-Item -ItemType Directory -Path $resDirResolved -Force | Out-Null
    }
    $resOutFile = Join-Path $resDirResolved $FileName
    $arrJson = (@($script:CollectedCaseResults.ToArray()) | ConvertTo-Json -Depth 6)
    if ($script:CollectedCaseResults.Count -eq 1 -and -not $arrJson.TrimStart().StartsWith("[")) {
        $arrJson = "[" + $arrJson + "]"
    } elseif ($script:CollectedCaseResults.Count -eq 0) {
        $arrJson = "[]"
    }
    [System.IO.File]::WriteAllText($resOutFile, ($arrJson + "`n"), $utf8NoBom)
}

function Invoke-StagingContractCollectedStep {
    param(
        [Parameter(Mandatory = $true)][string]$TestId,
        [Parameter(Mandatory = $true)][string]$TestName,
        [Parameter(Mandatory = $true)][string]$TestGroup,
        [string]$ExpectedResult = "PASS",
        [string[]]$DependencyIds = @(),
        [string]$CommitSha = "",
        [string]$ArtifactSha256 = "",
        [string]$DiagnosticLogPath = "",
        [bool]$Mandatory = $true,
        [Parameter(Mandatory = $true)][scriptblock]$Action
    )
    $effectiveTestId = if ([string]::IsNullOrWhiteSpace($TestIdPrefix) -or $TestId.StartsWith($TestIdPrefix)) { $TestId } else { $TestIdPrefix + $TestId }
    $effectiveDeps = @($DependencyIds | ForEach-Object {
        if ([string]::IsNullOrWhiteSpace($_)) { $_ }
        elseif ([string]::IsNullOrWhiteSpace($TestIdPrefix) -or $_.StartsWith($TestIdPrefix)) { $_ }
        else { $TestIdPrefix + $_ }
    })
    $blockedDep = $null
    foreach ($depId in @($effectiveDeps)) {
        if ([string]::IsNullOrWhiteSpace($depId)) { continue }
        $depHit = @($script:CollectedCaseResults | Where-Object { $_.testId -eq $depId } | Select-Object -Last 1)
        if ($depHit.Count -gt 0 -and ($depHit[0].status -eq "FAIL" -or $depHit[0].status -eq "BLOCKED")) {
            $blockedDep = $depHit[0]
            break
        }
    }
    $effectiveCommitSha = if (-not [string]::IsNullOrWhiteSpace($CommitSha)) { $CommitSha } else { $ExpectedCommitSha }
    $effectiveArtifactSha = if (-not [string]::IsNullOrWhiteSpace($ArtifactSha256)) { $ArtifactSha256 } else { $ExpectedArtifactSha256 }
    if ($null -ne $blockedDep) {
        $recBlocked = [PSCustomObject]@{
            testId            = $effectiveTestId
            testName          = $TestName
            testGroup         = $TestGroup
            status            = "BLOCKED"
            mandatory         = $Mandatory
            durationMs        = 0
            commitSha         = $effectiveCommitSha
            artifactSha256    = $effectiveArtifactSha
            dependencyIds     = @($effectiveDeps)
            errorCode         = "PREREQUISITE_FAILED"
            errorMessage      = ("Blocked because prerequisite test '{0}' ended with status {1}." -f $blockedDep.testId, $blockedDep.status)
            expectedResult    = $ExpectedResult
            actualResult      = ("BLOCKED by {0} ({1})" -f $blockedDep.testId, $blockedDep.errorCode)
            diagnosticLogPath = if ([string]::IsNullOrWhiteSpace($DiagnosticLogPath)) { $null } else { $DiagnosticLogPath }
            sourceLocation    = "scripts/Test_Staging_Contract_And_Live_CI.ps1"
            reproductionCommand = "powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test_Staging_Contract_And_Live_CI.ps1 -CollectAllFailures"
        }
        [void]$script:CollectedCaseResults.Add($recBlocked)
        Write-Host ("[BLOCKED] {0} ({1}): {2}" -f $effectiveTestId, $TestName, $recBlocked.errorMessage) -ForegroundColor Yellow
        return
    }

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        & $Action
        $sw.Stop()
        $recPass = [PSCustomObject]@{
            testId            = $effectiveTestId
            testName          = $TestName
            testGroup         = $TestGroup
            status            = "PASS"
            mandatory         = $Mandatory
            durationMs        = [int]$sw.ElapsedMilliseconds
            commitSha         = $effectiveCommitSha
            artifactSha256    = $effectiveArtifactSha
            dependencyIds     = @($effectiveDeps)
            errorCode         = $null
            errorMessage      = $null
            expectedResult    = $ExpectedResult
            actualResult      = $ExpectedResult
            diagnosticLogPath = if ([string]::IsNullOrWhiteSpace($DiagnosticLogPath)) { $null } else { $DiagnosticLogPath }
            sourceLocation    = "scripts/Test_Staging_Contract_And_Live_CI.ps1"
            reproductionCommand = "powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test_Staging_Contract_And_Live_CI.ps1 -CollectAllFailures"
        }
        [void]$script:CollectedCaseResults.Add($recPass)
    } catch {
        $sw.Stop()
        $msg = $_.Exception.Message
        $errCode = "STAGING_CASE_FAILED"
        if ($msg -match '^([A-Z0-9_]{3,}):') {
            $errCode = $Matches[1]
        }
        $recFail = [PSCustomObject]@{
            testId            = $effectiveTestId
            testName          = $TestName
            testGroup         = $TestGroup
            status            = "FAIL"
            mandatory         = $Mandatory
            durationMs        = [int]$sw.ElapsedMilliseconds
            commitSha         = $effectiveCommitSha
            artifactSha256    = $effectiveArtifactSha
            dependencyIds     = @($effectiveDeps)
            errorCode         = $errCode
            errorMessage      = $msg
            expectedResult    = $ExpectedResult
            actualResult      = $msg
            diagnosticLogPath = if ([string]::IsNullOrWhiteSpace($DiagnosticLogPath)) { $null } else { $DiagnosticLogPath }
            sourceLocation    = "scripts/Test_Staging_Contract_And_Live_CI.ps1"
            reproductionCommand = "powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Test_Staging_Contract_And_Live_CI.ps1 -CollectAllFailures"
        }
        [void]$script:CollectedCaseResults.Add($recFail)
        if (-not $CollectAllFailures) {
            throw
        }
        $global:LASTEXITCODE = 0
        Write-Host ("[FAIL-COLLECTED] {0} ({1}): {2}" -f $effectiveTestId, $errCode, $msg) -ForegroundColor Red
    }
}

function Invoke-StagingContractExpectFail {
    param(
        [Parameter(Mandatory = $true)][string]$CaseId,
        [Parameter(Mandatory = $true)][string]$ExpectedPattern,
        [Parameter(Mandatory = $true)][scriptblock]$Action
    )
    $failed = $false
    $caughtMsg = ""
    try {
        [void](& $Action)
    } catch {
        $failed = $true
        $caughtMsg = [string]$_.Exception.Message
    }
    Assert-StagingContractCondition $failed "${CaseId}: Expected validator to fail closed matching '$ExpectedPattern', but it succeeded."
    Assert-StagingContractCondition ($caughtMsg -match $ExpectedPattern) "${CaseId}: Expected error matching '$ExpectedPattern', got '$caughtMsg'"
    $global:LASTEXITCODE = 0
    Write-Host "[PASS] $CaseId rejected cleanly: $caughtMsg" -ForegroundColor Green
}

function ConvertThrough-Ps51Json {
    param(
        [Parameter(Mandatory = $true)][object]$PayloadObject
    )
    $jsonText = $PayloadObject | ConvertTo-Json -Depth 6
    return ($jsonText | ConvertFrom-Json)
}

function New-ValidStagingResultMap {
    param(
        [string]$PackageMode = "VERIFIED_SELF_CONTAINED",
        [bool]$PrebuiltVerified = $true,
        [bool]$SelfContained = $true,
        [string]$CommitSha = "1111111111111111111111111111111111111111",
        [string]$ArtifactSha256 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        [string]$StagedReleaseDir = "C:\Staging\release_test",
        [string]$StagedAppDir = "C:\Staging\release_test\app",
        [string]$LogFilePath = "C:\Logs\stage.log",
        [string]$MetadataVerificationMode = "MODERN_AUTHORITATIVE",
        [bool]$Ok = $true,
        [bool]$BuiltAsSystem = $false,
        [bool]$ProvenanceVerified = $true,
        [bool]$ScannerManifestVerified = $true
    )
    $m = New-Object System.Collections.Specialized.OrderedDictionary
    $m["ok"] = $Ok
    $m["stagedReleaseDir"] = $StagedReleaseDir
    $m["stagedAppDir"] = $StagedAppDir
    $m["approvedRelease"] = "rel-contract-test"
    $m["commitSha"] = $CommitSha
    $m["artifactSha256"] = $ArtifactSha256
    $m["version"] = "2.1.18"
    $m["builtAsSystem"] = $BuiltAsSystem
    $m["packageMode"] = $PackageMode
    $m["prebuiltVerified"] = $PrebuiltVerified
    $m["selfContained"] = $SelfContained
    $m["metadataVerificationMode"] = $MetadataVerificationMode
    $m["provenanceVerified"] = $ProvenanceVerified
    $m["scannerManifestVerified"] = $ScannerManifestVerified
    $m["logFilePath"] = $LogFilePath
    return $m
}

function New-TestServiceSnapshot {
    param(
        [string]$ServiceName = "SamAttV2CiLive",
        [bool]$Exists = $true,
        [string]$ServiceStatus = "Running",
        [string]$StartMode = "Auto",
        [string]$ServiceExecutablePath = '"C:\Sam_Att\Service\WinSW\SamAttV2CiLive.exe"',
        [int]$WinSWProcessId = 4120,
        [string]$WinSWProcessCreationUtc = "2026-12-28T07:00:00.0000000Z",
        [int]$NodeChildProcessId = 5120,
        [string]$NodeChildCreationUtc = "2026-12-28T07:00:01.0000000Z",
        [string]$ConfigFingerprint = ("c" * 64),
        [string]$ActiveAppManifestSha256 = ("d" * 64),
        [string]$EnvFileSha256 = ("e" * 64),
        [string]$TlsCertSha256 = ("f" * 64),
        [string]$TlsKeySha256 = ("9" * 64),
        [int]$HttpsPort = 14125,
        [bool]$HttpsListenerActive = $true,
        [bool]$HttpsHealthProbed = $true,
        [bool]$HttpsHealthReady = $true,
        [int]$HttpsHealthStatusCode = 200
    )
    return [PSCustomObject]@{
        CapturedAtUtc           = (Get-Date).ToUniversalTime().ToString("o")
        ServiceName             = $ServiceName
        Exists                  = $Exists
        ServiceStatus           = $ServiceStatus
        StartMode               = $StartMode
        StartName               = "NT AUTHORITY\LocalSystem"
        ServiceExecutablePath   = $ServiceExecutablePath
        WinSWProcessId          = $WinSWProcessId
        WinSWProcessCreationUtc = $WinSWProcessCreationUtc
        NodeChildProcessIds     = @(if ($NodeChildProcessId -gt 0) { $NodeChildProcessId })
        NodeChildIdentities     = $(if ($NodeChildProcessId -gt 0) { "{0}@{1}" -f $NodeChildProcessId, $NodeChildCreationUtc } else { "" })
        NodeChildProcessId      = $NodeChildProcessId
        NodeChildCreationUtc    = $NodeChildCreationUtc
        WinSWConfigSha256       = ("b" * 64)
        ActiveAppManifestSha256 = $ActiveAppManifestSha256
        EnvFileSha256           = $EnvFileSha256
        TlsCertSha256           = $TlsCertSha256
        TlsKeySha256            = $TlsKeySha256
        ConfigFingerprint       = $ConfigFingerprint
        HttpsPort               = $HttpsPort
        HttpsListenerActive     = $HttpsListenerActive
        HttpsHealthProbed       = $HttpsHealthProbed
        HttpsHealthReady        = $HttpsHealthReady
        HttpsHealthStatusCode   = $HttpsHealthStatusCode
        HttpsHealthError        = $(if ($HttpsHealthReady) { "" } else { "PROBE_FAILED" })
        ScmEventsAvailable      = $false
        LatestScmRecordId       = [long]-1
        FormattedSummary        = ("Service={0} Status={1} WinSWPid={2} NodePid={3}" -f $ServiceName, $ServiceStatus, $WinSWProcessId, $NodeChildProcessId)
    }
}

Write-Host ("=== [Staging Result JSON Contract & Service Isolation Acceptance V1.0.12] Workspace={0} Iterations={1} ===" -f $resolvedWorkspace, $Iterations) -ForegroundColor Cyan

# Static AST / ASCII / Zero-stale-isPrebuilt / Service Isolation Contract Verification
$contractScripts = @(
    "scripts\BootstrapRuntime.ps1",
    "scripts\Stage_Build_Sam_Att.ps1",
    "scripts\Test_Live_Lifecycle_CI.ps1",
    "scripts\migration\Deploy_Sam_Att.ps1",
    "scripts\Upgrade_Production_Safe.ps1",
    "scripts\Test_Windows_Upgrade_CI.ps1",
    "scripts\Test_Staging_Contract_And_Live_CI.ps1"
)
foreach ($relScript in $contractScripts) {
    $fullScript = Join-Path $resolvedWorkspace $relScript
    Assert-StagingContractCondition (Test-Path -LiteralPath $fullScript -PathType Leaf) "Missing script '$fullScript'"
    $rawBytes = [System.IO.File]::ReadAllBytes($fullScript)
    if ($rawBytes.Length -ge 3 -and $rawBytes[0] -eq 0xEF -and $rawBytes[1] -eq 0xBB -and $rawBytes[2] -eq 0xBF) {
        Assert-StagingContractCondition $false "$relScript contains forbidden UTF-8 BOM"
    }
    for ($bi = 0; $bi -lt $rawBytes.Length; $bi++) {
        if ($rawBytes[$bi] -gt 0x7F) {
            Assert-StagingContractCondition $false ("$relScript contains non-ASCII byte 0x{0:x2} at offset {1}" -f $rawBytes[$bi], $bi)
        }
    }
    $scriptText = [System.Text.Encoding]::ASCII.GetString($rawBytes)
    $staticCtorPattern = '::' + 'new\('
    if ($relScript -in @("scripts\Test_Live_Lifecycle_CI.ps1", "scripts\migration\Deploy_Sam_Att.ps1", "scripts\Upgrade_Production_Safe.ps1", "scripts\Test_Staging_Contract_And_Live_CI.ps1")) {
        Assert-StagingContractCondition (-not ($scriptText -match $staticCtorPattern)) "$relScript must use New-Object instead of static constructor syntax"
    }
    $tokens = $null
    $parseErrs = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($fullScript, [ref]$tokens, [ref]$parseErrs)
    Assert-StagingContractCondition ($null -eq $parseErrs -or $parseErrs.Count -eq 0) "$relScript failed PS 5.1 AST parse"
    if ($relScript -ne "scripts\BootstrapRuntime.ps1") {
        Assert-StagingContractCondition ($null -ne $ast.ParamBlock) "$relScript must declare top-level param(...) block"
    }
}

$liveCiSrc = [System.IO.File]::ReadAllText((Join-Path $resolvedWorkspace "scripts\Test_Live_Lifecycle_CI.ps1"), $utf8NoBom)
Assert-StagingContractCondition (-not ($liveCiSrc -match 'stageMeta12\s*\.\s*isPrebuilt')) "scripts\Test_Live_Lifecycle_CI.ps1 must never reference non-existent stageMeta12.isPrebuilt"
Assert-StagingContractCondition ($liveCiSrc.Contains("Get-SamAttStagingResultDiagnostics") -and $liveCiSrc.Contains("Assert-SamAttStagingResultContract")) "scripts\Test_Live_Lifecycle_CI.ps1 must log diagnostics and validate Assert-SamAttStagingResultContract in LIVE-12"
Assert-StagingContractCondition ($liveCiSrc.Contains("Wait-SamAttLiveServiceReady") -and $liveCiSrc.Contains("Assert-SamAttLiveServiceUnchanged") -and $liveCiSrc.Contains("LIVE12_PATHB_SERVICE_ISOLATION_VIOLATION")) "scripts\Test_Live_Lifecycle_CI.ps1 must enforce Wait-SamAttLiveServiceReady preconditions and Assert-SamAttLiveServiceUnchanged isolation guards"

$deploySrc = [System.IO.File]::ReadAllText((Join-Path $resolvedWorkspace "scripts\migration\Deploy_Sam_Att.ps1"), $utf8NoBom)
$upgSafeSrc = [System.IO.File]::ReadAllText((Join-Path $resolvedWorkspace "scripts\Upgrade_Production_Safe.ps1"), $utf8NoBom)
Assert-StagingContractCondition (-not ($deploySrc -match 'stageMeta\s*\.\s*isPrebuilt')) "Deploy_Sam_Att.ps1 must not read stageMeta.isPrebuilt"
Assert-StagingContractCondition (-not ($upgSafeSrc -match 'stageMeta\s*\.\s*isPrebuilt')) "Upgrade_Production_Safe.ps1 must not read stageMeta.isPrebuilt"
Assert-StagingContractCondition ($deploySrc.Contains("Assert-SamAttStagingResultContract") -and $upgSafeSrc.Contains("Assert-SamAttStagingResultContract")) "Deploy_Sam_Att.ps1 and Upgrade_Production_Safe.ps1 must enforce Assert-SamAttStagingResultContract"
Assert-StagingContractCondition ($deploySrc.Contains("UNSUPPORTED_BOOTSTRAP_RUNTIME") -and $upgSafeSrc.Contains("UNSUPPORTED_BOOTSTRAP_RUNTIME")) "Deploy_Sam_Att.ps1 and Upgrade_Production_Safe.ps1 must reject unsupported BootstrapRuntime helpers cleanly"
$cryptoAudit = Test-SamAttPs51CryptoApiCompatibility -RepoRoot $resolvedWorkspace -FailureCode "STAGING_CONTRACT_PS51_CRYPTO_FORBIDDEN"
Assert-StagingContractCondition ($cryptoAudit.Ok -and $cryptoAudit.CheckedCount -ge 10) "PowerShell 5.1 cryptography API audit must verify all .ps1 scripts"
Write-Host ("[PASS] Static AST, 7-bit ASCII, UTF-8 no-BOM, PS 5.1 crypto API audit ({0} scripts), staging contract, & service isolation parity checks succeeded." -f $cryptoAudit.CheckedCount) -ForegroundColor Green

function Resolve-StagingContractNodeExe {
    param([string]$ExplicitPath = "")
    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
        $fullExplicit = [System.IO.Path]::GetFullPath($ExplicitPath)
        Assert-StagingContractCondition (Test-Path -LiteralPath $fullExplicit -PathType Leaf) "Explicit -NodeExecutablePath not found at '$fullExplicit'"
        return $fullExplicit
    }
    $cmdNode = Get-Command node -ErrorAction SilentlyContinue
    if ($null -ne $cmdNode -and (-not [string]::IsNullOrWhiteSpace($cmdNode.Source)) -and (Test-Path -LiteralPath $cmdNode.Source -PathType Leaf)) {
        return [System.IO.Path]::GetFullPath($cmdNode.Source)
    }
    throw "TLS_FIXTURE_NODE_MISSING: Node.js executable not found; pass -NodeExecutablePath."
}

function Invoke-Ps51TlsFixtureRegressionAcceptance {
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [Parameter(Mandatory = $true)][string]$WorkBaseDir,
        [int]$RunIterations = 3
    )
    Write-Host ("=== [Windows PowerShell 5.1 TLS Fixture Regression Acceptance V1.0.13] PSVersion={0} CLR={1} Iterations={2} ===" -f $PSVersionTable.PSVersion, $PSVersionTable.CLRVersion, $RunIterations) -ForegroundColor Cyan
    if ($PSVersionTable.PSVersion.Major -lt 5 -or ($PSVersionTable.PSVersion.Major -eq 5 -and $PSVersionTable.PSVersion.Minor -lt 1)) {
        throw ("PS51_TLS_UNSUPPORTED_VERSION: Expected Windows PowerShell 5.1+, got {0}" -f $PSVersionTable.PSVersion)
    }
    $nodeVerRes = Invoke-SamAttNativeCommand -Executable $NodeExe -Arguments @("-v") -WorkingDirectory (Split-Path -Parent $NodeExe) -FailureCode "PS51_TLS_NODE_VERSION"
    Write-Host ("TLS Fixture Node.js Runtime: {0} ({1})" -f $NodeExe, ($nodeVerRes.StdOut | Out-String).Trim()) -ForegroundColor DarkCyan

    $tlsRegRoot = Join-Path $WorkBaseDir ("sam_att_tls_reg_" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
    New-Item -ItemType Directory -Path $tlsRegRoot -Force | Out-Null
    $allTlsOk = $false
    try {
        $prodPolicyShaPre = (Get-FileHash -LiteralPath (Join-Path $resolvedWorkspace "approved-releases.json") -Algorithm SHA256).Hash.ToLowerInvariant()
        for ($tIter = 1; $tIter -le $RunIterations; $tIter++) {
            $iterDir = Join-Path $tlsRegRoot ("iter_" + $tIter + " with space")
            New-Item -ItemType Directory -Path $iterDir -Force | Out-Null
            $certA = Join-Path $iterDir "server.crt"
            $keyA = Join-Path $iterDir "server.key"
            $certB = Join-Path $iterDir "other.crt"
            $keyB = Join-Path $iterDir "other.key"
            $corruptCert = Join-Path $iterDir "corrupt.crt"
            $corruptKey = Join-Path $iterDir "corrupt.key"

            $verA = New-SamAttSelfSignedTlsFixtureViaNode -NodeExe $NodeExe -CertPath $certA -KeyPath $keyA -TempDir $iterDir -VerifyHttpsHandshake -FailureCode ("PS51_TLS_REG_ITER" + $tIter)
            Assert-StagingContractCondition ($verA.Ok -and $verA.HandshakeTested -and $verA.Summary.Contains("DNS:localhost") -and $verA.Summary.Contains("HANDSHAKE=HTTP_200")) "TLS fixture iteration $tIter must verify SAN DNS:localhost and HTTP_200 HTTPS handshake"

            # Verify PEM headers & zero sensitive key leak in summary
            $keyText = [System.IO.File]::ReadAllText($keyA, $utf8NoBom)
            $certText = [System.IO.File]::ReadAllText($certA, $utf8NoBom)
            Assert-StagingContractCondition ($certText.Contains("-----BEGIN CERTIFICATE-----") -and $keyText.Contains("-----BEGIN PRIVATE KEY-----")) "Generated TLS files must be valid PEM"
            Assert-StagingContractCondition (-not $verA.Summary.Contains("BEGIN PRIVATE KEY")) "TLS diagnostics must never leak private key body"

            # Negative 1: Mismatched keypair MUST fail closed
            $null = New-SamAttSelfSignedTlsFixtureViaNode -NodeExe $NodeExe -CertPath $certB -KeyPath $keyB -TempDir $iterDir -FailureCode ("PS51_TLS_REG_PAIRB_ITER" + $tIter)
            Invoke-StagingContractExpectFail -CaseId ("PS51-TLS-NEG-Mismatch-Iter" + $tIter) -ExpectedPattern "CERT_PRIVATE_KEY_MISMATCH" -Action {
                [void](Test-SamAttTlsFixtureViaNode -NodeExe $NodeExe -CertPath $certA -KeyPath $keyB -TempDir $iterDir -VerifyHttpsHandshake -FailureCode "PS51_TLS_MISMATCH_DETECTED")
            }

            # Negative 2: Corrupt certificate PEM MUST fail closed
            [System.IO.File]::WriteAllText($corruptCert, "INVALID_CERT_DATA`n", $utf8NoBom)
            Invoke-StagingContractExpectFail -CaseId ("PS51-TLS-NEG-CorruptCert-Iter" + $tIter) -ExpectedPattern "INVALID_CERT_PEM_HEADER" -Action {
                [void](Test-SamAttTlsFixtureViaNode -NodeExe $NodeExe -CertPath $corruptCert -KeyPath $keyA -TempDir $iterDir -FailureCode "PS51_TLS_CORRUPT_CERT")
            }

            # Negative 3: Corrupt key PEM MUST fail closed
            [System.IO.File]::WriteAllText($corruptKey, "INVALID_KEY_DATA`n", $utf8NoBom)
            Invoke-StagingContractExpectFail -CaseId ("PS51-TLS-NEG-CorruptKey-Iter" + $tIter) -ExpectedPattern "INVALID_KEY_PEM_HEADER" -Action {
                [void](Test-SamAttTlsFixtureViaNode -NodeExe $NodeExe -CertPath $certA -KeyPath $corruptKey -TempDir $iterDir -FailureCode "PS51_TLS_CORRUPT_KEY")
            }

            # Verify no lingering temp sam_att_tls_* scripts in iterDir
            $lingeringScripts = @(Get-ChildItem -LiteralPath $iterDir -Filter "sam_att_tls_*.js" -ErrorAction SilentlyContinue)
            Assert-StagingContractCondition ($lingeringScripts.Count -eq 0) "TLS fixture temporary JS helper scripts must be cleaned up deterministically"
            Write-Host ("[PASS] PS 5.1 TLS Fixture Regression Iter {0}/{1}: {2}" -f $tIter, $RunIterations, $verA.Summary) -ForegroundColor Green
        }
        $prodPolicyShaPost = (Get-FileHash -LiteralPath (Join-Path $resolvedWorkspace "approved-releases.json") -Algorithm SHA256).Hash.ToLowerInvariant()
        Assert-StagingContractCondition ($prodPolicyShaPre -eq $prodPolicyShaPost) "TLS fixture regression must never mutate repository approved-releases.json"
        $allTlsOk = $true
    } finally {
        if (Test-Path -LiteralPath $tlsRegRoot) {
            Remove-Item -LiteralPath $tlsRegRoot -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
    if (-not $allTlsOk -or (Test-Path -LiteralPath $tlsRegRoot)) {
        throw "PS51_TLS_CLEANUP_FAILED: TLS regression temp directory remained at '$tlsRegRoot'."
    }
    Write-Host ("[PASS] Windows PowerShell 5.1 TLS Fixture Regression Acceptance ({0}/{0} iterations, SAN DNS:localhost, live HTTPS handshake, negative mismatch fail-closed, deterministic cleanup) passed." -f $RunIterations) -ForegroundColor Green
}

if ($RunTlsFixtureRegression) {
    Invoke-StagingContractCollectedStep -TestId "TLS-FIXTURE-REG" -TestName "PS 5.1 TLS Fixture Regression Acceptance" -TestGroup "powershell-compatibility" -Action {
        $tlsNode = Resolve-StagingContractNodeExe -ExplicitPath $NodeExecutablePath
        Invoke-Ps51TlsFixtureRegressionAcceptance -NodeExe $tlsNode -WorkBaseDir $RunnerTempDir -RunIterations $Iterations
    }
    if (-not $RunLiveLifecycleSubset) {
        Write-StagingCollectedResultsJson -FileName "tls-regression.results.json"
        $failedTls = @($script:CollectedCaseResults | Where-Object { $_.status -ne "PASS" })
        if ($failedTls.Count -gt 0) {
            $failSummary = ($failedTls | ForEach-Object { "{0}={1}({2})" -f $_.testId, $_.status, $_.errorCode }) -join "; "
            throw "STAGING_CONTRACT_COLLECTED_FAILURES: $($failedTls.Count) TLS check(s) failed: $failSummary"
        }
        Write-Host "=== WINDOWS POWERSHELL 5.1 TLS FIXTURE ACCEPTANCE PASSED ===" -ForegroundColor Green
        $global:LASTEXITCODE = 0
        exit 0
    }
}

$validCommit = "1111111111111111111111111111111111111111"
$validSha256 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
$runTopContractMatrices = (-not $RunLiveLifecycleSubset) -or ($SubsetScope -eq "All")

if ($runTopContractMatrices) {
for ($iter = 1; $iter -le $Iterations; $iter++) {
    Write-Host ("--- [Contract & Service Isolation Matrix Iteration {0}/{1}] ---" -f $iter, $Iterations) -ForegroundColor Cyan

    Invoke-StagingContractCollectedStep -TestId ("SC-POS-MATRIX-ITER" + $iter) -TestName ("Positive Staging Contract Matrix (Iter " + $iter + ")") -TestGroup "dryrun-contracts" -Action {
        # Positive 1: SOURCE_BUILD -> false / false
        $posSource = ConvertThrough-Ps51Json -PayloadObject (New-ValidStagingResultMap -PackageMode "SOURCE_BUILD" -PrebuiltVerified $false -SelfContained $false)
        $resSource = Assert-SamAttStagingResultContract -StageResult $posSource -ExpectedPackageMode "SOURCE_BUILD" -ExpectedCommitSha $validCommit -ExpectedArtifactSha256 $validSha256 -RequireProvenanceVerified -RequireScannerManifestVerified -Context "ContractTest-POS-SOURCE"
        Assert-StagingContractCondition ($resSource.Ok -and $resSource.PackageMode -eq "SOURCE_BUILD" -and (-not $resSource.PrebuiltVerified) -and (-not $resSource.SelfContained)) "SC-POS-01 failed"

        # Positive 2: VERIFIED_PREBUILT -> true / false
        $posPrebuilt = ConvertThrough-Ps51Json -PayloadObject (New-ValidStagingResultMap -PackageMode "VERIFIED_PREBUILT" -PrebuiltVerified $true -SelfContained $false)
        $resPrebuilt = Assert-SamAttStagingResultContract -StageResult $posPrebuilt -ExpectedPackageMode "VERIFIED_PREBUILT" -ExpectedCommitSha $validCommit -ExpectedArtifactSha256 $validSha256 -RequireProvenanceVerified -RequireScannerManifestVerified -Context "ContractTest-POS-PREBUILT"
        Assert-StagingContractCondition ($resPrebuilt.Ok -and $resPrebuilt.PackageMode -eq "VERIFIED_PREBUILT" -and $resPrebuilt.PrebuiltVerified -and (-not $resPrebuilt.SelfContained)) "SC-POS-02 failed"

        # Positive 3: VERIFIED_SELF_CONTAINED -> true / true (+ sanitized diagnostics check)
        $posSelf = ConvertThrough-Ps51Json -PayloadObject (New-ValidStagingResultMap -PackageMode "VERIFIED_SELF_CONTAINED" -PrebuiltVerified $true -SelfContained $true -LogFilePath "C:\Logs\stage_secret=RawLeakValue123.log")
        $resSelf = Assert-SamAttStagingResultContract -StageResult $posSelf -ExpectedPackageMode "VERIFIED_SELF_CONTAINED" -ExpectedCommitSha $validCommit -ExpectedArtifactSha256 $validSha256 -RequireProvenanceVerified -RequireScannerManifestVerified -Context "ContractTest-POS-SELF"
        Assert-StagingContractCondition ($resSelf.Ok -and $resSelf.PackageMode -eq "VERIFIED_SELF_CONTAINED" -and $resSelf.PrebuiltVerified -and $resSelf.SelfContained) "SC-POS-03 failed"
        $diagSelf = Get-SamAttStagingResultDiagnostics -StageResult $posSelf -ExitCode 0 -ResultJsonPath "C:\temp\token=ShouldRedact999.json"
        Assert-StagingContractCondition ($diagSelf.FormattedSummary.Contains("packageMode=VERIFIED_SELF_CONTAINED") -and $diagSelf.FormattedSummary.Contains("prebuiltVerified=True(System.Boolean)") -and $diagSelf.FormattedSummary.Contains("selfContained=True(System.Boolean)") -and (-not $diagSelf.FormattedSummary.Contains("ShouldRedact999"))) "SC-POS-03 diagnostics formatting/redaction check failed"
        Write-Host "[PASS] Positive staging contract matrix (SOURCE_BUILD, VERIFIED_PREBUILT, VERIFIED_SELF_CONTAINED) passed." -ForegroundColor Green
    }

    Invoke-StagingContractCollectedStep -TestId ("SC-NEG-MATRIX-ITER" + $iter) -TestName ("Negative Staging Contract Matrix SC-NEG-01..10 (Iter " + $iter + ")") -TestGroup "dryrun-contracts" -Action {

    # 10 Negative cases
    $m1 = New-ValidStagingResultMap; $m1.Remove("packageMode")
    $n1 = ConvertThrough-Ps51Json -PayloadObject $m1
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-01-MissingPackageMode" -ExpectedPattern "STAGING_CONTRACT_MISSING_FIELD" -Action {
        Assert-SamAttStagingResultContract -StageResult $n1 -Context "SC-NEG-01"
    }

    $m2 = New-ValidStagingResultMap; $m2.Remove("prebuiltVerified")
    $n2 = ConvertThrough-Ps51Json -PayloadObject $m2
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-02-MissingPrebuiltVerified" -ExpectedPattern "STAGING_CONTRACT_MISSING_FIELD" -Action {
        Assert-SamAttStagingResultContract -StageResult $n2 -Context "SC-NEG-02"
    }

    $m3 = New-ValidStagingResultMap; $m3.Remove("selfContained")
    $n3 = ConvertThrough-Ps51Json -PayloadObject $m3
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-03-MissingSelfContained" -ExpectedPattern "STAGING_CONTRACT_MISSING_FIELD" -Action {
        Assert-SamAttStagingResultContract -StageResult $n3 -Context "SC-NEG-03"
    }

    $m4 = New-ValidStagingResultMap; $m4["prebuiltVerified"] = $null
    $n4 = ConvertThrough-Ps51Json -PayloadObject $m4
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-04-NullBooleanField" -ExpectedPattern "STAGING_CONTRACT_INVALID_BOOL_TYPE" -Action {
        Assert-SamAttStagingResultContract -StageResult $n4 -Context "SC-NEG-04"
    }

    $m5a = New-ValidStagingResultMap; $m5a["prebuiltVerified"] = "true"
    $n5a = ConvertThrough-Ps51Json -PayloadObject $m5a
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-05a-StringBooleanType" -ExpectedPattern "STAGING_CONTRACT_INVALID_BOOL_TYPE" -Action {
        Assert-SamAttStagingResultContract -StageResult $n5a -Context "SC-NEG-05a"
    }
    $m5b = New-ValidStagingResultMap; $m5b["selfContained"] = 1
    $n5b = ConvertThrough-Ps51Json -PayloadObject $m5b
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-05b-IntBooleanType" -ExpectedPattern "STAGING_CONTRACT_INVALID_BOOL_TYPE" -Action {
        Assert-SamAttStagingResultContract -StageResult $n5b -Context "SC-NEG-05b"
    }

    $n6a = ConvertThrough-Ps51Json -PayloadObject (New-ValidStagingResultMap -PackageMode "SOURCE_BUILD" -PrebuiltVerified $true -SelfContained $false)
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-06a-ContradictionSourceWithPrebuilt" -ExpectedPattern "STAGING_CONTRACT_CONTRADICTION" -Action {
        Assert-SamAttStagingResultContract -StageResult $n6a -Context "SC-NEG-06a"
    }
    $n6b = ConvertThrough-Ps51Json -PayloadObject (New-ValidStagingResultMap -PackageMode "VERIFIED_PREBUILT" -PrebuiltVerified $true -SelfContained $true)
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-06b-ContradictionPrebuiltWithSelf" -ExpectedPattern "STAGING_CONTRACT_CONTRADICTION" -Action {
        Assert-SamAttStagingResultContract -StageResult $n6b -Context "SC-NEG-06b"
    }
    $n6c = ConvertThrough-Ps51Json -PayloadObject (New-ValidStagingResultMap -PackageMode "VERIFIED_SELF_CONTAINED" -PrebuiltVerified $true -SelfContained $false)
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-06c-ContradictionSelfWithoutFlag" -ExpectedPattern "STAGING_CONTRACT_CONTRADICTION" -Action {
        Assert-SamAttStagingResultContract -StageResult $n6c -Context "SC-NEG-06c"
    }

    $n7 = ConvertThrough-Ps51Json -PayloadObject (New-ValidStagingResultMap -PackageMode "UNTRUSTED_CUSTOM_BUNDLE" -PrebuiltVerified $true -SelfContained $true)
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-07-UnknownPackageMode" -ExpectedPattern "STAGING_CONTRACT_UNKNOWN_PACKAGE_MODE" -Action {
        Assert-SamAttStagingResultContract -StageResult $n7 -Context "SC-NEG-07"
    }

    $n8a = ConvertThrough-Ps51Json -PayloadObject (New-ValidStagingResultMap -Ok $false)
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-08a-OkFalse" -ExpectedPattern "STAGING_CONTRACT_INTEGRITY_FAILED" -Action {
        Assert-SamAttStagingResultContract -StageResult $n8a -Context "SC-NEG-08a"
    }
    $n8b = ConvertThrough-Ps51Json -PayloadObject (New-ValidStagingResultMap -BuiltAsSystem $true)
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-08b-BuiltAsSystem" -ExpectedPattern "STAGING_CONTRACT_INTEGRITY_FAILED" -Action {
        Assert-SamAttStagingResultContract -StageResult $n8b -Context "SC-NEG-08b"
    }
    $n8c = ConvertThrough-Ps51Json -PayloadObject (New-ValidStagingResultMap -ArtifactSha256 "not-a-valid-sha256")
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-08c-InvalidArtifactSha" -ExpectedPattern "STAGING_CONTRACT_INTEGRITY_FAILED" -Action {
        Assert-SamAttStagingResultContract -StageResult $n8c -Context "SC-NEG-08c"
    }

    $n9a = ConvertThrough-Ps51Json -PayloadObject (New-ValidStagingResultMap -ProvenanceVerified $false)
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-09a-ProvenanceFalse" -ExpectedPattern "STAGING_CONTRACT_PROVENANCE_FAILED" -Action {
        Assert-SamAttStagingResultContract -StageResult $n9a -RequireProvenanceVerified -Context "SC-NEG-09a"
    }
    $n9b = ConvertThrough-Ps51Json -PayloadObject (New-ValidStagingResultMap -ScannerManifestVerified $false)
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-09b-ScannerManifestFalse" -ExpectedPattern "STAGING_CONTRACT_PROVENANCE_FAILED" -Action {
        Assert-SamAttStagingResultContract -StageResult $n9b -RequireScannerManifestVerified -Context "SC-NEG-09b"
    }
    $n9c = ConvertThrough-Ps51Json -PayloadObject (New-ValidStagingResultMap -MetadataVerificationMode "UNVERIFIED_MODE")
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-09c-InvalidMetadataMode" -ExpectedPattern "STAGING_CONTRACT_PROVENANCE_FAILED" -Action {
        Assert-SamAttStagingResultContract -StageResult $n9c -Context "SC-NEG-09c"
    }

    $n10a = ConvertThrough-Ps51Json -PayloadObject (New-ValidStagingResultMap -CommitSha ("2" * 40))
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-10a-StaleCommitMismatch" -ExpectedPattern "STAGING_CONTRACT_STALE_MISMATCH" -Action {
        Assert-SamAttStagingResultContract -StageResult $n10a -ExpectedCommitSha $validCommit -Context "SC-NEG-10a"
    }
    $n10b = ConvertThrough-Ps51Json -PayloadObject (New-ValidStagingResultMap -ArtifactSha256 ("b" * 64))
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-10b-StaleArtifactShaMismatch" -ExpectedPattern "STAGING_CONTRACT_STALE_MISMATCH" -Action {
        Assert-SamAttStagingResultContract -StageResult $n10b -ExpectedArtifactSha256 $validSha256 -Context "SC-NEG-10b"
    }
    $n10c = ConvertThrough-Ps51Json -PayloadObject (New-ValidStagingResultMap -PackageMode "VERIFIED_PREBUILT" -PrebuiltVerified $true -SelfContained $false)
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-10c-ExpectedModeMismatch" -ExpectedPattern "STAGING_CONTRACT_STALE_MISMATCH" -Action {
        Assert-SamAttStagingResultContract -StageResult $n10c -ExpectedPackageMode "VERIFIED_SELF_CONTAINED" -Context "SC-NEG-10c"
    }
    }

    Invoke-StagingContractCollectedStep -TestId ("SVC-ISO-MATRIX-ITER" + $iter) -TestName ("Service Isolation Contract Matrix A..H (Iter " + $iter + ")") -TestGroup "service-isolation" -Action {
    # 8-Case Service State Isolation Contract Matrix (Cases A..H)
    $snapRunBefore = New-TestServiceSnapshot
    $snapRunAfterValid = New-TestServiceSnapshot
    $isoCaseA = Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $snapRunBefore -AfterSnapshot $snapRunAfterValid -ExpectedStatus "Running" -RequireHealthyIfRunning -Context "SVC-ISO-CASE-A"
    Assert-StagingContractCondition ($isoCaseA.Ok -and $isoCaseA.WinSWProcessId -eq 4120) "SVC-ISO-CASE-A failed"

    $snapStopBefore = New-TestServiceSnapshot -ServiceStatus "Stopped" -WinSWProcessId 0 -WinSWProcessCreationUtc "" -NodeChildProcessId 0 -NodeChildCreationUtc "" -HttpsListenerActive $false -HttpsHealthProbed $false -HttpsHealthReady $false -HttpsHealthStatusCode 0
    $snapStopAfterValid = New-TestServiceSnapshot -ServiceStatus "Stopped" -WinSWProcessId 0 -WinSWProcessCreationUtc "" -NodeChildProcessId 0 -NodeChildCreationUtc "" -HttpsListenerActive $false -HttpsHealthProbed $false -HttpsHealthReady $false -HttpsHealthStatusCode 0
    $isoCaseB = Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $snapStopBefore -AfterSnapshot $snapStopAfterValid -ExpectedStatus "Stopped" -Context "SVC-ISO-CASE-B"
    Assert-StagingContractCondition ($isoCaseB.Ok -and $isoCaseB.ServiceStatus -eq "Stopped") "SVC-ISO-CASE-B failed"
    Invoke-StagingContractExpectFail -CaseId "SVC-ISO-CASE-B-RejectImplicitStart" -ExpectedPattern "SERVICE_ISOLATION_VIOLATION" -Action {
        Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $snapStopBefore -AfterSnapshot $snapRunAfterValid -ExpectedStatus "Stopped" -Context "SVC-ISO-CASE-B-Start"
    }

    $snapPidReuse = New-TestServiceSnapshot -WinSWProcessCreationUtc "2026-12-28T07:01:00.0000000Z"
    Invoke-StagingContractExpectFail -CaseId "SVC-ISO-CASE-C-DetectPidReuse" -ExpectedPattern "WinSWProcessCreationUtc changed" -Action {
        Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $snapRunBefore -AfterSnapshot $snapPidReuse -ExpectedStatus "Running" -RequireHealthyIfRunning -Context "SVC-ISO-CASE-C"
    }

    $snapNodeRestarted = New-TestServiceSnapshot -NodeChildProcessId 6120 -NodeChildCreationUtc "2026-12-28T07:01:05.0000000Z"
    Invoke-StagingContractExpectFail -CaseId "SVC-ISO-CASE-D-DetectNodeChildSwap" -ExpectedPattern "NodeChildProcessId changed" -Action {
        Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $snapRunBefore -AfterSnapshot $snapNodeRestarted -ExpectedStatus "Running" -RequireHealthyIfRunning -Context "SVC-ISO-CASE-D"
    }

    $snapConfigDrift = New-TestServiceSnapshot -ConfigFingerprint ("1" * 64)
    Invoke-StagingContractExpectFail -CaseId "SVC-ISO-CASE-E-DetectConfigDrift" -ExpectedPattern "ConfigFingerprint changed" -Action {
        Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $snapRunBefore -AfterSnapshot $snapConfigDrift -ExpectedStatus "Running" -RequireHealthyIfRunning -Context "SVC-ISO-CASE-E"
    }

    $snapManifestDrift = New-TestServiceSnapshot -ActiveAppManifestSha256 ("2" * 64)
    Invoke-StagingContractExpectFail -CaseId "SVC-ISO-CASE-F-DetectAppManifestDrift" -ExpectedPattern "ActiveAppManifestSha256 changed" -Action {
        Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $snapRunBefore -AfterSnapshot $snapManifestDrift -ExpectedStatus "Running" -RequireHealthyIfRunning -Context "SVC-ISO-CASE-F"
    }

    $snapDeliberateRestart = New-TestServiceSnapshot -WinSWProcessId 4999 -WinSWProcessCreationUtc "2026-12-28T07:02:00.0000000Z" -NodeChildProcessId 5999 -NodeChildCreationUtc "2026-12-28T07:02:01.0000000Z"
    Invoke-StagingContractExpectFail -CaseId "SVC-ISO-CASE-G-DetectServiceRestart" -ExpectedPattern "WinSWProcessId changed" -Action {
        Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $snapRunBefore -AfterSnapshot $snapDeliberateRestart -ExpectedStatus "Running" -RequireHealthyIfRunning -Context "SVC-ISO-CASE-G"
    }

    $snapUnhealthy = New-TestServiceSnapshot -HttpsHealthReady $false -HttpsHealthStatusCode 503
    Invoke-StagingContractExpectFail -CaseId "SVC-ISO-CASE-H-RejectUnhealthyPrecondition" -ExpectedPattern "SERVICE_ISOLATION_VIOLATION" -Action {
        Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $snapUnhealthy -AfterSnapshot $snapUnhealthy -ExpectedStatus "Running" -RequireHealthyIfRunning -Context "SVC-ISO-CASE-H"
    }
    Write-Host "[PASS] Service State Isolation Contract Matrix (Cases A..H) passed for iteration $iter/$Iterations." -ForegroundColor Green
    }

    Invoke-StagingContractCollectedStep -TestId ("DRYRUN-UNIT-MATRIX-ITER" + $iter) -TestName ("DryRun Unit Matrix Positive & Cases I..L (Iter " + $iter + ")") -TestGroup "dryrun-contracts" -Action {
    # DryRun Result Contract & Sanitization Unit Matrix (Positive + Cases I, J, K, L)
    $buildDryRunJsonPayload = {
        param(
            [bool]$Ok = $true,
            [bool]$DryRun = $true,
            [bool]$ReadOnlyVerified = $true,
            [bool]$AllPreconditionsVerified = $true,
            [string[]]$FailedChecks = @(),
            [string]$ErrorCode = "",
            [string]$ErrorMessage = "",
            [string]$PackageMode = "VERIFIED_SELF_CONTAINED",
            [string]$Commit = $validCommit
        )
        $checksOd = New-Object System.Collections.Specialized.OrderedDictionary
        foreach ($ckName in @(
            "approvedReleasePolicy",
            "releaseIdAndCommitSha",
            "artifactSha256",
            "archiveStructureAndPathSafety",
            "packageClassification",
            "releaseManifest",
            "buildProvenance",
            "fileIntegrityManifest",
            "distAssets",
            "privateRuntimeAndWinSW",
            "migrationInventoryAndPreflight",
            "lifecycleLockAvailability"
        )) {
            $cStatus = if ($ckName -eq "lifecycleLockAvailability") { "AVAILABLE" } elseif ($ckName -eq "migrationInventoryAndPreflight") { "PASS_SCHEMA_UP_TO_DATE" } else { "PASS" }
            $checksOd[$ckName] = [ordered]@{ ok = $true; status = $cStatus; detail = "Verified" }
        }
        $payload = [ordered]@{
            ok                       = $Ok
            dryRun                   = $DryRun
            standaloneSafe           = $true
            readOnlyVerified         = $ReadOnlyVerified
            readOnlyMutations        = @()
            allPreconditionsVerified = $AllPreconditionsVerified
            failedChecks             = @($FailedChecks)
            errorCode                = $ErrorCode
            error                    = $ErrorMessage
            targetCommit             = $Commit
            packageMode              = $PackageMode
            migrationPlan            = [ordered]@{
                currentSchemaVersion     = "008"
                pendingMigrations        = @()
                migration008Status       = "ALREADY_APPLIED"
                databaseBackupRiskStatus = "NOT_REQUIRED_NO_PENDING_MIGRATIONS"
            }
            checks                   = $checksOd
        }
        return ($payload | ConvertTo-Json -Depth 8)
    }

    $posDryProc = [PSCustomObject]@{
        ExitCode   = 0
        StdOut     = (& $buildDryRunJsonPayload)
        StdErr     = ""
        DurationMs = 42
    }
    $posDryVerified = Assert-SamAttLiveDryRunResult -ProcessResult $posDryProc -ExpectedCommitSha $validCommit -ExpectedPackageMode "VERIFIED_SELF_CONTAINED" -RequireReadOnlyVerified -RequireAllPreconditionsVerified -Context "DRYRUN-CONTRACT-POS"
    Assert-StagingContractCondition ($posDryVerified.Ok -and $posDryVerified.ReadOnlyVerified -and $posDryVerified.CurrentSchemaVersion -eq "008") "DRYRUN-CONTRACT-POS failed"

    $redactedText = Protect-SamAttDryRunDiagnosticText -Text 'JWT_SECRET=TopSecret999 SCANNER_INGEST_SHARED_TOKEN="ScannerTok999" ghp_1234567890abcdef12345678'
    Assert-StagingContractCondition ((-not $redactedText.Contains("TopSecret999")) -and (-not $redactedText.Contains("ScannerTok999")) -and (-not $redactedText.Contains("ghp_1234567890"))) "DRYRUN secret redaction helper leaked secret"

    Invoke-StagingContractExpectFail -CaseId "DRYRUN-CASE-I-MalformedJson" -ExpectedPattern "MALFORMED_DRYRUN_JSON" -Action {
        Assert-SamAttLiveDryRunResult -ProcessResult ([PSCustomObject]@{ ExitCode = 1; StdOut = "{broken-json"; StdErr = "boom" }) -Context "DRYRUN-UNIT-CASE-I"
    }
    Invoke-StagingContractExpectFail -CaseId "DRYRUN-CASE-J-NonZeroExitWithValidJson" -ExpectedPattern "NON_ZERO_EXIT_CODE" -Action {
        $failJsonJ = & $buildDryRunJsonPayload -Ok $false -AllPreconditionsVerified $false -FailedChecks @("buildProvenance") -ErrorCode "PROVENANCE_MISMATCH" -ErrorMessage "JWT_SECRET=ShouldRedactCaseJ"
        Assert-SamAttLiveDryRunResult -ProcessResult ([PSCustomObject]@{ ExitCode = 1; StdOut = $failJsonJ; StdErr = "" }) -RequireReadOnlyVerified -RequireAllPreconditionsVerified -Context "DRYRUN-UNIT-CASE-J"
    }
    Invoke-StagingContractExpectFail -CaseId "DRYRUN-CASE-K-ExitZeroFailedPrecondition" -ExpectedPattern "FALSE_GREEN_OR_FAILED_OK" -Action {
        $falseGreenJson = & $buildDryRunJsonPayload -Ok $false -AllPreconditionsVerified $false -FailedChecks @("releaseIdAndCommitSha") -ErrorCode "NO_UPDATE_AVAILABLE" -ErrorMessage "False green zero exit"
        Assert-SamAttLiveDryRunResult -ProcessResult ([PSCustomObject]@{ ExitCode = 0; StdOut = $falseGreenJson; StdErr = "" }) -RequireReadOnlyVerified -RequireAllPreconditionsVerified -Context "DRYRUN-UNIT-CASE-K"
    }
    Invoke-StagingContractExpectFail -CaseId "DRYRUN-CASE-L-EmptyStdout" -ExpectedPattern "EMPTY_DRYRUN_STDOUT" -Action {
        Assert-SamAttLiveDryRunResult -ProcessResult ([PSCustomObject]@{ ExitCode = 0; StdOut = "   "; StdErr = "silent" }) -Context "DRYRUN-UNIT-CASE-L-EMPTY"
    }
    Invoke-StagingContractExpectFail -CaseId "DRYRUN-CASE-L-MissingMandatoryFields" -ExpectedPattern "MISSING_MANDATORY_FIELDS" -Action {
        Assert-SamAttLiveDryRunResult -ProcessResult ([PSCustomObject]@{ ExitCode = 0; StdOut = '{"ok":true,"dryRun":true}'; StdErr = "" }) -Context "DRYRUN-UNIT-CASE-L-FIELDS"
    }
    Write-Host "[PASS] DryRun Result Contract & Diagnostic Redaction Unit Matrix passed for iteration $iter/$Iterations." -ForegroundColor Green
    }
}
}

if (-not $RunLiveLifecycleSubset) {
    Write-StagingCollectedResultsJson -FileName "staging-contract-matrix.results.json"
    $failedMatrix = @($script:CollectedCaseResults | Where-Object { $_.status -ne "PASS" })
    if ($failedMatrix.Count -gt 0) {
        $failSummary = ($failedMatrix | ForEach-Object { "{0}={1}({2})" -f $_.testId, $_.status, $_.errorCode }) -join "; "
        throw "STAGING_CONTRACT_COLLECTED_FAILURES: $($failedMatrix.Count) matrix check(s) failed: $failSummary"
    }
}

if ($RunLiveLifecycleSubset) {
    if ([string]::IsNullOrWhiteSpace($SelfContainedZipPath)) {
        throw "TARGETED_LIVE_ZIP_REQUIRED: -SelfContainedZipPath is required when -RunLiveLifecycleSubset is specified."
    }
    $resolvedZip = [System.IO.Path]::GetFullPath($SelfContainedZipPath)
    Assert-StagingContractCondition (Test-Path -LiteralPath $resolvedZip -PathType Leaf) "Self-contained ZIP not found at '$resolvedZip'"

    $resolvedDiagDir = ""
    if (-not [string]::IsNullOrWhiteSpace($DiagnosticOutputDir)) {
        $resolvedDiagDir = [System.IO.Path]::GetFullPath($DiagnosticOutputDir)
        if (-not (Test-Path -LiteralPath $resolvedDiagDir -PathType Container)) {
            New-Item -ItemType Directory -Path $resolvedDiagDir -Force | Out-Null
        }
    }

    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $ps51Exe = Join-Path $env:WINDIR "System32\WindowsPowerShell\v1.0\powershell.exe"
    $subsetSandboxResolution = Resolve-SamAttAuthoritativeSandboxRoot `
        -RequestedTempDir $RunnerTempDir `
        -SandboxPrefix "sam_att_targeted_live12" `
        -FailureCode "TARGETED_LIVE12_TEMP_CONTRACT_FAILED"
    $subsetRoot = $subsetSandboxResolution.SandboxDir
    $preSubsetTempDiag = Get-SamAttTempContractDiagnostics -RequestedTempDir $RunnerTempDir -SandboxRoot $subsetRoot
    Write-SamAttTempContractDiagnostics -Diagnostics $preSubsetTempDiag -Context "Targeted-LIVE12-PreExtract"
    $subsetSvcName = "SamAttV2CiSubset"
    $subsetHttpsPort = 14125

    try {
        $extractDir = Join-Path $subsetRoot "pkg"
        [System.IO.Compression.ZipFile]::ExtractToDirectory($resolvedZip, $extractDir)
        $zipSha = (Get-FileHash -LiteralPath $resolvedZip -Algorithm SHA256).Hash.ToLowerInvariant()
        $relMan = ([System.IO.File]::ReadAllText((Join-Path $extractDir "release-manifest.json"), $utf8NoBom)) | ConvertFrom-Json
        $commitSha = ([string]$relMan.commitSha).Trim().ToLowerInvariant()
        Assert-SamAttScannerTimeCliIntegrity `
            -RootDir $extractDir `
            -FailureCode "SCANNER_MANIFEST_MISMATCH" `
            -ReleaseCapability "SCANNER_TIME_CAPABLE" `
            -ExpectedCommitSha $commitSha `
            -RequireAuthoritativeRole
        $privNode = Join-Path $extractDir "Runtime\Node\node.exe"
        Assert-StagingContractCondition (Test-Path -LiteralPath $privNode -PathType Leaf) "Targeted LIVE-12: Missing private Runtime\Node\node.exe in '$extractDir'"
        [void](Resolve-SamAttAuthoritativeSandboxRoot -NodeExe $privNode -RequestedTempDir $subsetRoot -RequireRequestedWithinOsTemp -FailureCode "TARGETED_LIVE12_NODE_TEMP_CONTRACT_FAILED")

        $needWinSwService = ($SubsetScope -in @("All", "ServiceIsolation", "WinSwLifecycle"))
        $needPositiveDryRun = ($SubsetScope -in @("All", "ServiceIsolation", "WinSwLifecycle"))
        $needPathBStaging = ($SubsetScope -in @("All", "PathBStaging", "ServiceIsolation"))
        $needPkgIntegrityCases = ($SubsetScope -in @("All", "PackageIntegrity"))
        $needNegAcceptanceCases = ($SubsetScope -in @("All", "NegativeAcceptance"))
        $needDryRunUnitNegCases = ($SubsetScope -in @("All", "NegativeAcceptance"))
        $needServiceIsoCases = ($SubsetScope -in @("All", "ServiceIsolation"))

        $samRoot = Join-Path $subsetRoot "Sam_Att"
        $subsetPaths = Get-SamAttUnifiedPaths -ApplicationRoot $samRoot
        if ($needWinSwService) {
            # Live Case H Precondition 1: Non-existent service MUST fail Wait-SamAttLiveServiceReady cleanly
            Invoke-StagingContractExpectFail -CaseId "LIVE-SVC-ISO-CASE-H1-MissingServicePrecondition" -ExpectedPattern "LIVE_SERVICE_PRECONDITION_FAILED" -Action {
                [void](Wait-SamAttLiveServiceReady -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -TimeoutSeconds 5 -RequirePrivateNode -RequireHttpsHealth)
            }

            # Clean up any stale subset service before fresh install
            $existingSubSvc = Get-Service -Name $subsetSvcName -ErrorAction SilentlyContinue
            if ($null -ne $existingSubSvc) {
                if ($existingSubSvc.Status -ne [System.ServiceProcess.ServiceControllerStatus]::Stopped) {
                    Stop-Service -Name $subsetSvcName -Force -ErrorAction SilentlyContinue
                    for ($swWait = 0; $swWait -lt 40; $swWait++) {
                        Start-Sleep -Milliseconds 250
                        $curSub = Get-Service -Name $subsetSvcName -ErrorAction SilentlyContinue
                        if ($null -eq $curSub -or $curSub.Status -eq [System.ServiceProcess.ServiceControllerStatus]::Stopped) { break }
                    }
                }
                & sc.exe delete $subsetSvcName 2>&1 | Out-Null
                for ($delWait = 0; $delWait -lt 20; $delWait++) {
                    Start-Sleep -Milliseconds 250
                    if ($null -eq (Get-Service -Name $subsetSvcName -ErrorAction SilentlyContinue)) { break }
                }
            }
        }

        # Install isolated WinSW service + cert + .env + start real Windows Service
        $freshRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", (Join-Path $extractDir "Install.ps1"),
            "-InstallMode", "Fresh",
            "-ApplicationRoot", $samRoot,
            "-SourcePackagePath", $resolvedZip,
            "-ServiceName", $subsetSvcName,
            "-HttpsPort", ([string]$subsetHttpsPort),
            "-DbEngine", "sqlite_sandbox",
            "-ConfirmDatabaseTarget",
            "-SkipServiceRegistration",
            "-NonInteractive", "-Json"
        ) -WorkingDirectory $extractDir -FailureCode "TARGETED_SUBSET_FRESH_INSTALL"
        Assert-StagingContractCondition ($freshRes.ExitCode -eq 0) "Targeted LIVE-12 subset Fresh install failed"

        $subsetPrivNode = Join-Path $subsetPaths.RuntimeNodeDir "node.exe"
        # Generate PS 5.1-compatible RSA PKCS#8 + X.509 v3 DNS:localhost SAN TLS fixture using verified private Node.js runtime
        $subsetTlsVerify = New-SamAttSelfSignedTlsFixtureViaNode `
            -NodeExe $subsetPrivNode `
            -CertPath $subsetPaths.TlsCertPath `
            -KeyPath $subsetPaths.TlsKeyPath `
            -TempDir $subsetRoot `
            -VerifyHttpsHandshake `
            -FailureCode "TARGETED_SUBSET_TLS_FIXTURE_FAILED"
        Write-Host ("[PASS] Targeted subset TLS fixture verified ({0})." -f $subsetTlsVerify.Summary) -ForegroundColor DarkCyan

        $sqlitePath = (Join-Path $subsetPaths.DataDir "targeted_live_subset.sqlite").Replace('\', '/')
        $subsetJwtSecret = ([Guid]::NewGuid().ToString("N") + [Guid]::NewGuid().ToString("N"))
        $subsetScannerToken = ([Guid]::NewGuid().ToString("N") + [Guid]::NewGuid().ToString("N"))
        $subsetDbPassword = ([Guid]::NewGuid().ToString("N") + "#Live12")
        $envBody = @(
            "NODE_ENV=test",
            ("PORT=" + $subsetHttpsPort),
            ("SAM_ATT_HTTPS_PORT=" + $subsetHttpsPort),
            "HOST=127.0.0.1",
            "SAM_ATT_DATA_MODE=REAL",
            "SAM_ATT_DB_ENGINE=sqlite_sandbox",
            ("SAM_ATT_SQLITE_PATH=" + $sqlitePath),
            "SAM_ATT_DB_NAME=samchuk_attendance_v2",
            ("SAM_ATT_DB_PASSWORD=" + $subsetDbPassword),
            ("JWT_SECRET=" + $subsetJwtSecret),
            ("SCANNER_INGEST_SHARED_TOKEN=" + $subsetScannerToken),
            ("TLS_CERT_PATH=" + $subsetPaths.TlsCertPath),
            ("TLS_KEY_PATH=" + $subsetPaths.TlsKeyPath),
            ("SAM_ATT_ROOT=" + $subsetPaths.ApplicationRoot),
            "SAM_ATT_UNIFIED_ROOT=true"
        ) -join "`r`n"
        [System.IO.File]::WriteAllText($subsetPaths.EnvFilePath, ($envBody + "`r`n"), $utf8NoBom)
        $subsetNodeTempDiag = Get-SamAttTempContractDiagnostics `
            -NodeExe $subsetPrivNode `
            -RequestedTempDir $RunnerTempDir `
            -SandboxRoot $subsetRoot `
            -EnvFilePath $subsetPaths.EnvFilePath `
            -SqlitePath $sqlitePath `
            -NodeEnvValue "test"
        Write-SamAttTempContractDiagnostics -Diagnostics $subsetNodeTempDiag -Context "Targeted-LIVE12-EnvContract"
        Assert-StagingContractCondition ($subsetNodeTempDiag.EnvFileWithinAuthoritativeOsTemp -and $subsetNodeTempDiag.SqliteWithinAuthoritativeOsTemp) "Targeted LIVE-12: EnvFilePath and SqlitePath must reside inside authoritative os.tmpdir() '$($subsetNodeTempDiag.AuthoritativeOsTempRoot)'"

        $expectedSubsetExe = Join-Path $subsetPaths.ServiceWinSWDir ($subsetSvcName + ".exe")
        if ($needWinSwService) {
            $repairRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", (Join-Path $extractDir "Install.ps1"),
                "-InstallMode", "Repair",
                "-ApplicationRoot", $samRoot,
                "-SourcePackageDir", $extractDir,
                "-ServiceName", $subsetSvcName,
                "-HttpsPort", ([string]$subsetHttpsPort),
                "-DbEngine", "sqlite_sandbox",
                "-ServiceAccount", "NT AUTHORITY\LocalSystem",
                "-ConfirmDatabaseTarget",
                "-NonInteractive", "-Json"
            ) -WorkingDirectory $extractDir -FailureCode "TARGETED_SUBSET_REPAIR_INSTALL"
            Assert-StagingContractCondition ($repairRes.ExitCode -eq 0) "Targeted LIVE-12 Repair Install with WinSW registration failed"

            $liveBaseSnap = Wait-SamAttLiveServiceReady `
                -ServiceName $subsetSvcName `
                -ApplicationRoot $samRoot `
                -HttpsPort $subsetHttpsPort `
                -ExpectedExecutablePath $expectedSubsetExe `
                -NodeExecutablePath $subsetPrivNode `
                -TempDir $subsetRoot `
                -TimeoutSeconds 60 `
                -RequirePrivateNode `
                -RequireHttpsHealth `
                -FailureCode "TARGETED_SUBSET_PRECONDITION_FAILED"
            Write-Host ("[TIMELINE][Subset-Baseline-Ready] {0}" -f $liveBaseSnap.FormattedSummary) -ForegroundColor DarkCyan
        }

        # Verify SQLite DB schema baseline parity (schema 008 initialized & readable read-only)
        $subsetTsxLoader = Join-Path $extractDir "node_modules\tsx\dist\loader.mjs"
        Assert-StagingContractCondition (Test-Path -LiteralPath $subsetTsxLoader -PathType Leaf) "Targeted LIVE-12: Missing tsx loader at '$subsetTsxLoader'"
        $subsetTsxUri = ConvertTo-SamAttNodeFileUri -Path $subsetTsxLoader
        $cliMigrateScript = Join-Path $extractDir "backend\src\database\cli-migrate.ts"
        $cliStageScript = Join-Path $extractDir "backend\src\modules\deployment\cli-stage.ts"

        if (-not (Test-Path -LiteralPath $sqlitePath -PathType Leaf)) {
            $initDbProc = Invoke-SamAttNativeCommand `
                -Executable $subsetPrivNode `
                -Arguments @("--import", $subsetTsxUri, $cliMigrateScript, ("--migrations-dir=" + (Join-Path $extractDir "database\migrations")), "--no-seed", "--json") `
                -WorkingDirectory $extractDir `
                -IsolateSamAttEnvironment `
                -EnvironmentOverrides @{ SAM_ATT_ENV_PATH = $subsetPaths.EnvFilePath } `
                -FailureCode "TARGETED_SUBSET_SQLITE_INIT_FAILED" `
                -AllowNonZeroExit
            Assert-StagingContractCondition ($initDbProc.ExitCode -eq 0) ("Targeted LIVE-12 baseline SQLite init failed: {0}" -f (Protect-SamAttDryRunDiagnosticText -Text $initDbProc.StdErr))
        }
        $chkBaseDbProc = Invoke-SamAttNativeCommand `
            -Executable $subsetPrivNode `
            -Arguments @("--import", $subsetTsxUri, $cliMigrateScript, "--check-only", ("--migrations-dir=" + (Join-Path $extractDir "database\migrations")), "--json") `
            -WorkingDirectory $extractDir `
            -IsolateSamAttEnvironment `
            -EnvironmentOverrides @{ SAM_ATT_ENV_PATH = $subsetPaths.EnvFilePath } `
            -FailureCode "TARGETED_SUBSET_DB_BASELINE_CHECK_FAILED" `
            -AllowNonZeroExit
        Assert-StagingContractCondition ($chkBaseDbProc.ExitCode -eq 0) ("Targeted LIVE-12 baseline schema check failed: {0}" -f (Protect-SamAttDryRunDiagnosticText -Text $chkBaseDbProc.StdErr))
        $chkBaseObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $chkBaseDbProc -RequireObject -ThrowOnNonZeroExit -Context "Targeted-LIVE12-BaselineSchemaCheck" -FailureCode "TARGETED_SUBSET_DB_BASELINE_JSON"
        Assert-StagingContractCondition ((@($chkBaseObj.appliedVersions) -contains "008") -and (@($chkBaseObj.pendingFiles).Count -eq 0)) "Targeted LIVE-12 baseline SQLite schema must be at 008 with 0 pending migrations"

        $depDir = Join-Path $subsetRoot "Deployments"
        New-Item -ItemType Directory -Path $depDir -Force | Out-Null

        # Configure deterministic forward ancestry parity for BOTH Upgrade_Production_Safe.ps1 -DryRun and Stage_Build_Sam_Att.ps1 Path B
        $subsetAncestryProofPath = ""
        $subsetBaselinePrevCommit = ""
        $gitCmd = Get-Command git -ErrorAction SilentlyContinue
        if ($null -ne $gitCmd -and (Test-Path -LiteralPath (Join-Path $resolvedWorkspace ".git"))) {
            $prevRaw = (& git -C $resolvedWorkspace rev-parse ("{0}~1" -f $commitSha) 2>$null | Out-String).Trim().ToLowerInvariant()
            if ($prevRaw -match '^[a-f0-9]{40}$' -and $prevRaw -ne $commitSha) {
                $subsetBaselinePrevCommit = $prevRaw
            }
        }
        $subsetPolicyPath = Join-Path $depDir "approved-releases.json"
        function New-SubsetFreshAncestryProof {
            param([string]$StageLabel = "Initial")
            if ([string]::IsNullOrWhiteSpace($subsetBaselinePrevCommit)) { return }
            $proofOutPath = Join-Path $depDir "targeted_live12_ancestry_proof.json"
            $proofGenArgs = @(
                "--import", $subsetTsxUri, $cliStageScript, "create-ancestry-proof",
                "--installed-commit", $subsetBaselinePrevCommit,
                "--target-commit", $commitSha,
                "--git-repo-dir", $resolvedWorkspace,
                "--env-file", $subsetPaths.EnvFilePath,
                "--out", $proofOutPath,
                "--no-github-compare"
            )
            if (Test-Path -LiteralPath $subsetPolicyPath -PathType Leaf) {
                $proofGenArgs += @("--policy", $subsetPolicyPath)
            }
            $proofGenProc = Invoke-SamAttNativeCommand `
                -Executable $subsetPrivNode `
                -Arguments $proofGenArgs `
                -WorkingDirectory $extractDir `
                -IsolateSamAttEnvironment `
                -EnvironmentOverrides @{ SAM_ATT_ENV_PATH = $subsetPaths.EnvFilePath } `
                -FailureCode "TARGETED_SUBSET_PROOF_GEN_FAILED" `
                -AllowNonZeroExit
            Assert-StagingContractCondition ($proofGenProc.ExitCode -eq 0 -and (Test-Path -LiteralPath $proofOutPath -PathType Leaf)) ("Targeted LIVE-12 BOUND_PROOF generation failed ($StageLabel): {0}" -f (Protect-SamAttDryRunDiagnosticText -Text $proofGenProc.StdErr))
            return $proofOutPath
        }

        if (-not [string]::IsNullOrWhiteSpace($subsetBaselinePrevCommit)) {
            $baseAppManObj = [ordered]@{
                serviceName    = "Sam_Att V2 Standalone"
                version        = "2.1.37"
                releaseId      = "rel-targeted-live12-baseline"
                commitSha      = $subsetBaselinePrevCommit
                buildTimestamp = (Get-Date).AddMinutes(-10).ToUniversalTime().ToString("o")
                provenance     = "ci-targeted-live12-baseline"
                autoUpdate     = $false
            }
            [System.IO.File]::WriteAllText($subsetPaths.ReleaseManifestPath, (($baseAppManObj | ConvertTo-Json -Depth 4) + "`n"), $utf8NoBom)
            $subsetAncestryProofPath = New-SubsetFreshAncestryProof -StageLabel "Baseline"
            Write-Host ("[PASS] Targeted LIVE-12 forward ancestry fixture ready (HEAD~1={0} -> HEAD={1}, BOUND_PROOF)." -f $subsetBaselinePrevCommit.Substring(0, 8), $commitSha.Substring(0, 8)) -ForegroundColor DarkCyan
        } else {
            if (Test-Path -LiteralPath $subsetPaths.ReleaseManifestPath -PathType Leaf) {
                Remove-Item -LiteralPath $subsetPaths.ReleaseManifestPath -Force
            }
            Write-Host "[INFO] Targeted LIVE-12 single-commit checkout detected; using INITIAL_INSTALL ancestry baseline." -ForegroundColor DarkCyan
        }

        $policyPath = $subsetPolicyPath
        $policyObj = [ordered]@{
            schemaVersion     = 1
            autoUpdate        = $false
            allowedRepository = "jk9krnvb6g-ai/Sam_Att-V2-Standalone"
            allowedBranch     = "main"
            updatedAt         = (Get-Date).ToUniversalTime().ToString("o")
            approvedReleases  = @(
                [ordered]@{
                    id                = "rel-targeted-live12"
                    version           = [string]$relMan.version
                    releaseTag        = ("v" + [string]$relMan.version)
                    commitSha         = $commitSha
                    artifactSha256    = $zipSha
                    minSchemaVersion  = "006"
                    publishedAt       = (Get-Date).ToUniversalTime().ToString("o")
                    provenance        = "github-actions:targeted-live12"
                    rollbackAllowed   = $true
                    releaseCapability = "SCANNER_TIME_CAPABLE"
                }
            )
        }
        [System.IO.File]::WriteAllText($policyPath, (($policyObj | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom)

        $upgSafeScript = Join-Path $extractDir "scripts\Upgrade_Production_Safe.ps1"
        $stageScript = Join-Path $extractDir "scripts\Stage_Build_Sam_Att.ps1"
        $preEnvSha = (Get-FileHash -LiteralPath $subsetPaths.EnvFilePath -Algorithm SHA256).Hash.ToLowerInvariant()

        # Case A (Running Active WinSW + Valid Release): Nx consecutive DryRun + Path B staging isolation iterations
        if ($needPositiveDryRun -or $needPathBStaging) {
            for ($liveIter = 1; $liveIter -le $Iterations; $liveIter++) {
                if (-not [string]::IsNullOrWhiteSpace($subsetBaselinePrevCommit)) {
                    $subsetAncestryProofPath = New-SubsetFreshAncestryProof -StageLabel ("DryRunPathB-Iter" + $liveIter)
                }
                $beforeDrySnap = if ($needWinSwService) { Get-SamAttLiveServiceSnapshot -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -NodeExecutablePath $subsetPrivNode -TempDir $subsetRoot -IncludeHttpsHealthProbe -IncludeScmEvents } else { $null }
                $afterDrySnap = $beforeDrySnap
                if ($needPositiveDryRun) {
                    Invoke-StagingContractCollectedStep -TestId ("LIVE-WINSW-DRYRUN-ITER" + $liveIter) -TestName ("Live WinSW DryRun 12-Check Acceptance (Iter " + $liveIter + ")") -TestGroup "winsw-lifecycle" -ExpectedResult "PASS" -CommitSha $commitSha -ArtifactSha256 $zipSha -Action {
                        $dryArgs = @(
                            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                            "-File", $upgSafeScript,
                            "-SamAttRoot", $samRoot, "-DeploymentsDir", $depDir,
                            "-SourceArchivePath", $resolvedZip, "-ApprovedReleaseId", "rel-targeted-live12",
                            "-ApprovedReleasesPath", $policyPath, "-TargetCommit", $commitSha,
                            "-ServiceName", $subsetSvcName, "-HttpsPort", ([string]$subsetHttpsPort),
                            "-DryRun", "-Json"
                        )
                        if (-not [string]::IsNullOrWhiteSpace($subsetAncestryProofPath)) {
                            $dryArgs += @("-AncestryProofPath", $subsetAncestryProofPath)
                        }
                        $drySw = [System.Diagnostics.Stopwatch]::StartNew()
                        $dryRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments $dryArgs -WorkingDirectory $extractDir -FailureCode ("TARGETED_LIVE_DRYRUN_ITER" + $liveIter) -AllowNonZeroExit
                        $drySw.Stop()
                        $dryProcObj = [PSCustomObject]@{
                            ExitCode   = $dryRes.ExitCode
                            StdOut     = $dryRes.StdOut
                            StdErr     = $dryRes.StdErr
                            DurationMs = [int]$drySw.ElapsedMilliseconds
                        }
                        $dryDiagFile = if (-not [string]::IsNullOrWhiteSpace($resolvedDiagDir)) { Join-Path $resolvedDiagDir ("targeted_live12_dryrun_iter" + $liveIter + ".json") } else { "" }
                        $dryVerified = Assert-SamAttLiveDryRunResult `
                            -ProcessResult $dryProcObj `
                            -ExpectedCommitSha $commitSha `
                            -ExpectedPackageMode "VERIFIED_SELF_CONTAINED" `
                            -RequireReadOnlyVerified `
                            -RequireAllPreconditionsVerified `
                            -DiagnosticOutputPath $dryDiagFile `
                            -Context ("Targeted-LIVE-12-DryRun-Iter" + $liveIter) `
                            -FailureCode ("TARGETED_LIVE_DRYRUN_ITER" + $liveIter)
                        Assert-StagingContractCondition ($dryVerified.CurrentSchemaVersion -eq "008" -and (@($dryVerified.PendingMigrations).Count -eq 0)) ("Targeted LIVE-12 Iter $liveIter DryRun must observe schema 008 with 0 pending migrations")

                        $afterDrySnap = Get-SamAttLiveServiceSnapshot -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -NodeExecutablePath $subsetPrivNode -TempDir $subsetRoot -IncludeHttpsHealthProbe -IncludeScmEvents
                        [void](Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $beforeDrySnap -AfterSnapshot $afterDrySnap -ExpectedStatus "Running" -CheckScmTransitions -RequireHealthyIfRunning -Context ("LIVE-SVC-ISO-DRYRUN-Iter" + $liveIter))
                        Write-Host ("[PASS] Targeted LIVE-12 DryRun Iter {0}/{1}: 12/12 checks PASS, Mode={2}, Schema={3}, DurationMs={4}" -f $liveIter, $Iterations, $dryVerified.PackageMode, $dryVerified.CurrentSchemaVersion, $dryVerified.DurationMs) -ForegroundColor Green
                    }
                }

                if ($needPathBStaging) {
                    Invoke-StagingContractCollectedStep -TestId ("LIVE-PATHB-STAGING-ITER" + $liveIter) -TestName ("Live Path B Prebuilt Staging Verification (Iter " + $liveIter + ")") -TestGroup "path-b-staging" -ExpectedResult "PASS" -CommitSha $commitSha -ArtifactSha256 $zipSha -Action {
                        $stageResPath = Join-Path $subsetRoot ("targeted_stage_result_iter" + $liveIter + ".json")
                        $stageLogPath = Join-Path $subsetRoot ("targeted_stage_iter" + $liveIter + ".log")
                        $stageArgs = @(
                            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                            "-File", $stageScript,
                            "-SamAttRoot", $samRoot, "-DeploymentsDir", $depDir,
                            "-ApprovedReleasesPath", $policyPath, "-ApprovedReleaseId", "rel-targeted-live12",
                            "-TargetCommit", $commitSha, "-SourceArchivePath", $resolvedZip,
                            "-NodeExecutablePath", $privNode,
                            "-LogFilePath", $stageLogPath, "-ResultJsonPath", $stageResPath
                        )
                        if (-not [string]::IsNullOrWhiteSpace($subsetAncestryProofPath)) {
                            $stageArgs += @("-AncestryProofPath", $subsetAncestryProofPath)
                        }
                        $stageRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments $stageArgs -WorkingDirectory $extractDir -FailureCode ("TARGETED_LIVE_STAGE_ITER" + $liveIter)
                        $stageObj = ([System.IO.File]::ReadAllText($stageResPath, $utf8NoBom)) | ConvertFrom-Json
                        [void](Assert-SamAttStagingResultContract -StageResult $stageObj -ExpectedPackageMode "VERIFIED_SELF_CONTAINED" -ExpectedCommitSha $commitSha -ExpectedArtifactSha256 $zipSha -RequireProvenanceVerified -RequireScannerManifestVerified -RequireExistingDirectories -Context ("Targeted-LIVE-12-Iter" + $liveIter) -FailureCode "TARGETED_LIVE12_CONTRACT_FAILED")
                        $logTxt = [System.IO.File]::ReadAllText($stageLogPath, $utf8NoBom)
                        Assert-StagingContractCondition ($logTxt.Contains("[Stage 3/6] Verified Prebuilt Path B")) "Targeted LIVE-12 Iter $liveIter must execute Path B"
                        Assert-StagingContractCondition (-not $logTxt.Contains("[Stage 4c/6] Running Production Vite Build")) "Targeted LIVE-12 Iter $liveIter must skip source vite build"
                        Assert-StagingContractCondition (-not $logTxt.Contains("npm ci --include=dev")) "Targeted LIVE-12 Iter $liveIter must skip npm ci"

                        if (-not [string]::IsNullOrWhiteSpace($resolvedDiagDir)) {
                            Copy-Item -LiteralPath $stageResPath -Destination (Join-Path $resolvedDiagDir ("targeted_stage_result_iter" + $liveIter + ".json")) -Force
                            [System.IO.File]::WriteAllText((Join-Path $resolvedDiagDir ("targeted_stage_iter" + $liveIter + ".log")), (Protect-SamAttDryRunDiagnosticText -Text $logTxt -MaxLength 0), $utf8NoBom)
                        }

                        if ($needWinSwService) {
                            $afterIterSnap = Get-SamAttLiveServiceSnapshot -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -NodeExecutablePath $subsetPrivNode -TempDir $subsetRoot -IncludeHttpsHealthProbe -IncludeScmEvents
                            [void](Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $afterDrySnap -AfterSnapshot $afterIterSnap -ExpectedStatus "Running" -CheckScmTransitions -RequireHealthyIfRunning -Context ("LIVE-SVC-ISO-CASE-A-Iter" + $liveIter))
                            Write-Host ("[PASS] LIVE-SVC-ISO-CASE-A Iter {0}/{1}: Active WinSW service untouched ({2})." -f $liveIter, $Iterations, $afterIterSnap.FormattedSummary) -ForegroundColor Green
                        }
                    }
                }
            }
            Assert-StagingContractCondition ((Get-FileHash -LiteralPath $subsetPaths.EnvFilePath -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preEnvSha) "Targeted LIVE-12 must leave Config\.env untouched"
        }

        # Targeted 12-Case Negative Regression Matrix (Cases A..L) leaving active Running WinSW service untouched
        if (-not [string]::IsNullOrWhiteSpace($subsetBaselinePrevCommit)) {
            $subsetAncestryProofPath = New-SubsetFreshAncestryProof -StageLabel "NegativeMatrix"
        }
        $negSubBefore = if ($needServiceIsoCases -and $needWinSwService) { Get-SamAttLiveServiceSnapshot -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -NodeExecutablePath $subsetPrivNode -TempDir $subsetRoot -IncludeHttpsHealthProbe -IncludeScmEvents } else { $null }
        $script:negACmd = $null

        # Negative Case A: Missing / invalid approved release metadata
        if ($needNegAcceptanceCases) {
        Invoke-StagingContractCollectedStep -TestId "LIVE-DRYRUN-NEG-CASE-A" -TestName "Negative Case A: Unapproved Release Metadata Fail-Closed" -TestGroup "negative-acceptance" -ExpectedResult "RELEASE_NOT_APPROVED" -CommitSha $commitSha -ArtifactSha256 $zipSha -DiagnosticLogPath $(if ($resolvedDiagDir) { Join-Path $resolvedDiagDir "neg_caseA_release.json" } else { "" }) -Action {
            $script:negACmd = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $upgSafeScript,
                "-SamAttRoot", $samRoot, "-DeploymentsDir", $depDir, "-SourceArchivePath", $resolvedZip,
                "-ApprovedReleaseId", "rel-unapproved-999", "-ApprovedReleasesPath", $policyPath,
                "-TargetCommit", $commitSha, "-DryRun", "-Json"
            ) -WorkingDirectory $extractDir -AllowNonZeroExit -FailureCode "LIVE_NEG_CASEA"
            $null = Assert-SamAttLiveDryRunResult -ProcessResult $script:negACmd -ExpectFailure -ExpectedFailurePattern "RELEASE_NOT_APPROVED|approvedReleasePolicy" -DiagnosticOutputPath $(if ($resolvedDiagDir) { Join-Path $resolvedDiagDir "neg_caseA_release.json" } else { "" }) -Context "LIVE-DRYRUN-NEG-CASE-A"
        }

        # Negative Case B: Invalid provenance sidecar
        Invoke-StagingContractCollectedStep -TestId "LIVE-DRYRUN-NEG-CASE-B" -TestName "Negative Case B: Invalid Provenance Sidecar Fail-Closed" -TestGroup "negative-acceptance" -ExpectedResult "PROVENANCE_MISMATCH" -CommitSha $commitSha -ArtifactSha256 $zipSha -DiagnosticLogPath $(if ($resolvedDiagDir) { Join-Path $resolvedDiagDir "neg_caseB_provenance.json" } else { "" }) -Action {
            $badProvSubZip = Join-Path $subsetRoot "sub_caseB_badprov.zip"
            Copy-Item -LiteralPath $resolvedZip -Destination $badProvSubZip -Force
            [System.IO.File]::WriteAllText("$badProvSubZip.provenance.json", '{"commitSha":"0000000000000000000000000000000000000000","releasePackageSha256":"0000000000000000000000000000000000000000000000000000000000000000"}', $utf8NoBom)
            $negBArgs = @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $upgSafeScript, "-SamAttRoot", $samRoot, "-DeploymentsDir", $depDir, "-SourceArchivePath", $badProvSubZip, "-ApprovedReleaseId", "rel-targeted-live12", "-ApprovedReleasesPath", $policyPath, "-TargetCommit", $commitSha, "-DryRun", "-Json")
            if (-not [string]::IsNullOrWhiteSpace($subsetAncestryProofPath)) { $negBArgs += @("-AncestryProofPath", $subsetAncestryProofPath) }
            $negBCmd = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments $negBArgs -WorkingDirectory $extractDir -AllowNonZeroExit -FailureCode "LIVE_NEG_CASEB"
            $null = Assert-SamAttLiveDryRunResult -ProcessResult $negBCmd -ExpectFailure -ExpectedFailurePattern "PROVENANCE_|buildProvenance" -DiagnosticOutputPath $(if ($resolvedDiagDir) { Join-Path $resolvedDiagDir "neg_caseB_provenance.json" } else { "" }) -Context "LIVE-DRYRUN-NEG-CASE-B"
        }

        # Negative Case C: Artifact SHA-256 mismatch (LIVE-SVC-ISO-CASE-C)
        Invoke-StagingContractCollectedStep -TestId "LIVE-DRYRUN-NEG-CASE-C" -TestName "Negative Case C: Artifact SHA-256 Mismatch Fail-Closed" -TestGroup "negative-acceptance" -ExpectedResult "ARTIFACT_SHA256_MISMATCH" -CommitSha $commitSha -ArtifactSha256 $zipSha -DiagnosticLogPath $(if ($resolvedDiagDir) { Join-Path $resolvedDiagDir "neg_caseC_sha256.json" } else { "" }) -Action {
            $badShaSubZip = Join-Path $subsetRoot "sub_caseC_badsha.zip"
            Copy-Item -LiteralPath $resolvedZip -Destination $badShaSubZip -Force
            Add-Content -LiteralPath $badShaSubZip -Value "tamper" -NoNewline
            $negCArgs = @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $upgSafeScript, "-SamAttRoot", $samRoot, "-DeploymentsDir", $depDir, "-SourceArchivePath", $badShaSubZip, "-ApprovedReleaseId", "rel-targeted-live12", "-ApprovedReleasesPath", $policyPath, "-TargetCommit", $commitSha, "-DryRun", "-Json")
            if (-not [string]::IsNullOrWhiteSpace($subsetAncestryProofPath)) { $negCArgs += @("-AncestryProofPath", $subsetAncestryProofPath) }
            $subCaseC = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments $negCArgs -WorkingDirectory $extractDir -AllowNonZeroExit -FailureCode "SUB_CASEC"
            $null = Assert-SamAttLiveDryRunResult -ProcessResult $subCaseC -ExpectFailure -ExpectedFailurePattern "ARTIFACT_SHA256_MISMATCH|artifactSha256" -DiagnosticOutputPath $(if ($resolvedDiagDir) { Join-Path $resolvedDiagDir "neg_caseC_sha256.json" } else { "" }) -Context "LIVE-SVC-ISO-CASE-C"
        }
        }

        # Negative Case D: Corrupt internal file-integrity-manifest.json (both DryRun + Stage_Build_Sam_Att fail closed; LIVE-SVC-ISO-CASE-D)
        if ($needPkgIntegrityCases) {
        Invoke-StagingContractCollectedStep -TestId "LIVE-DRYRUN-NEG-CASE-D" -TestName "Negative Case D: Corrupt File Integrity Manifest Fail-Closed" -TestGroup "package-integrity" -ExpectedResult "INVALID_INTEGRITY_MANIFEST" -CommitSha $commitSha -ArtifactSha256 $zipSha -DiagnosticLogPath $(if ($resolvedDiagDir) { Join-Path $resolvedDiagDir "neg_caseD_integrity.json" } else { "" }) -Action {
            $badIntSubZip = Join-Path $subsetRoot "sub_caseD_badmanifest.zip"
            Copy-Item -LiteralPath $resolvedZip -Destination $badIntSubZip -Force
            $zBadInt = [System.IO.Compression.ZipFile]::Open($badIntSubZip, [System.IO.Compression.ZipArchiveMode]::Update)
            try {
                $manEntry = $zBadInt.GetEntry("file-integrity-manifest.json")
                if ($null -ne $manEntry) { $manEntry.Delete() }
                $newManEntry = $zBadInt.CreateEntry("file-integrity-manifest.json")
                $swBad = New-Object System.IO.StreamWriter($newManEntry.Open(), $utf8NoBom)
                $swBad.Write('{"schemaVersion":1,"files":{"server.ts":"0000000000000000000000000000000000000000000000000000000000000000"}}')
                $swBad.Dispose()
            } finally {
                $zBadInt.Dispose()
            }
            $badIntSha = (Get-FileHash -LiteralPath $badIntSubZip -Algorithm SHA256).Hash.ToLowerInvariant()
            $badIntPolPath = Join-Path $depDir "approved-releases-caseD.json"
            $badIntPolObj = [ordered]@{
                schemaVersion     = 1
                autoUpdate        = $false
                allowedRepository = "jk9krnvb6g-ai/Sam_Att-V2-Standalone"
                allowedBranch     = "main"
                updatedAt         = (Get-Date).ToUniversalTime().ToString("o")
                approvedReleases  = @(
                    [ordered]@{
                        id                = "rel-targeted-caseD"
                        version           = [string]$relMan.version
                        releaseTag        = ("v" + [string]$relMan.version)
                        commitSha         = $commitSha
                        artifactSha256    = $badIntSha
                        minSchemaVersion  = "006"
                        publishedAt       = (Get-Date).ToUniversalTime().ToString("o")
                        provenance        = "github-actions:targeted-live12-caseD"
                        rollbackAllowed   = $true
                        releaseCapability = "SCANNER_TIME_CAPABLE"
                    }
                )
            }
            [System.IO.File]::WriteAllText($badIntPolPath, (($badIntPolObj | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom)
            $badIntProvSrc = "$resolvedZip.provenance.json"
            if (Test-Path -LiteralPath $badIntProvSrc -PathType Leaf) {
                $provObjD = ([System.IO.File]::ReadAllText($badIntProvSrc, $utf8NoBom)) | ConvertFrom-Json
                $provObjD.releasePackageSha256 = $badIntSha
                [System.IO.File]::WriteAllText("$badIntSubZip.provenance.json", (($provObjD | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom)
            }
            $negDArgs = @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $upgSafeScript, "-SamAttRoot", $samRoot, "-DeploymentsDir", $depDir, "-SourceArchivePath", $badIntSubZip, "-ApprovedReleaseId", "rel-targeted-caseD", "-ApprovedReleasesPath", $badIntPolPath, "-TargetCommit", $commitSha, "-DryRun", "-Json")
            if (-not [string]::IsNullOrWhiteSpace($subsetAncestryProofPath)) { $negDArgs += @("-AncestryProofPath", $subsetAncestryProofPath) }
            $dryCaseD = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments $negDArgs -WorkingDirectory $extractDir -AllowNonZeroExit -FailureCode "DRY_CASED"
            $null = Assert-SamAttLiveDryRunResult -ProcessResult $dryCaseD -ExpectFailure -ExpectedFailurePattern "INVALID_INTEGRITY_MANIFEST|PREBUILT_INTEGRITY_HASH_MISMATCH|fileIntegrityManifest" -DiagnosticOutputPath $(if ($resolvedDiagDir) { Join-Path $resolvedDiagDir "neg_caseD_integrity.json" } else { "" }) -Context "LIVE-DRYRUN-NEG-CASE-D"

            $subCaseDStageArgs = @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $stageScript, "-SamAttRoot", $samRoot, "-DeploymentsDir", $depDir, "-ApprovedReleasesPath", $badIntPolPath, "-ApprovedReleaseId", "rel-targeted-caseD", "-TargetCommit", $commitSha, "-SourceArchivePath", $badIntSubZip, "-NodeExecutablePath", $privNode, "-LogFilePath", (Join-Path $subsetRoot "sub_caseD.log"), "-ResultJsonPath", (Join-Path $subsetRoot "sub_caseD.json"))
            if (-not [string]::IsNullOrWhiteSpace($subsetAncestryProofPath)) { $subCaseDStageArgs += @("-AncestryProofPath", $subsetAncestryProofPath) }
            $subCaseD = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments $subCaseDStageArgs -WorkingDirectory $extractDir -AllowNonZeroExit -FailureCode "SUB_CASED"
            Assert-StagingContractCondition ($subCaseD.ExitCode -ne 0) "LIVE-SVC-ISO-CASE-D: Corrupted file-integrity-manifest.json must fail closed"
        }
        }

        # Negative Case E: Isolated SQLite DB at schema 007 without -ApproveSchemaMigration -> MIGRATION_APPROVAL_REQUIRED
        if ($needNegAcceptanceCases) {
        Invoke-StagingContractCollectedStep -TestId "LIVE-DRYRUN-NEG-CASE-E" -TestName "Negative Case E: Unapproved Pending Schema Migration Fail-Closed" -TestGroup "sqlite-migrations" -ExpectedResult "MIGRATION_APPROVAL_REQUIRED" -CommitSha $commitSha -ArtifactSha256 $zipSha -DiagnosticLogPath $(if ($resolvedDiagDir) { Join-Path $resolvedDiagDir "neg_caseE_schema007.json" } else { "" }) -Action {
            $caseERoot = Join-Path $subsetRoot "neg_caseE_root"
            $caseEDepDir = Join-Path $caseERoot "Update"
            $caseEBackDir = Join-Path $caseERoot "Backups"
            $caseEMig007Dir = Join-Path $subsetRoot "neg_caseE_mig007"
            New-Item -ItemType Directory -Path (Join-Path $caseERoot "App"), (Join-Path $caseERoot "Config"), (Join-Path $caseERoot "Certs"), (Join-Path $caseERoot "Data"), $caseEDepDir, $caseEBackDir, $caseEMig007Dir -Force | Out-Null
            Copy-Item -LiteralPath $subsetPaths.TlsCertPath -Destination (Join-Path $caseERoot "Certs\server.crt") -Force
            Copy-Item -LiteralPath $subsetPaths.TlsKeyPath -Destination (Join-Path $caseERoot "Certs\server.key") -Force
            $caseESqlite = (Join-Path $caseERoot "Data\caseE_007.sqlite").Replace('\', '/')
            $caseEEnvPath = Join-Path $caseERoot "Config\.env"
            $caseEEnvBody = @(
                "NODE_ENV=test",
                "PORT=14129",
                "SAM_ATT_HTTPS_PORT=14129",
                "HOST=127.0.0.1",
                "SAM_ATT_DATA_MODE=REAL",
                "SAM_ATT_DB_ENGINE=sqlite_sandbox",
                ("SAM_ATT_SQLITE_PATH=" + $caseESqlite),
                "SAM_ATT_DB_NAME=samchuk_attendance_v2",
                ("SAM_ATT_DB_PASSWORD=" + $subsetDbPassword),
                ("JWT_SECRET=" + $subsetJwtSecret),
                ("SCANNER_INGEST_SHARED_TOKEN=" + $subsetScannerToken),
                ("TLS_CERT_PATH=" + (Join-Path $caseERoot "Certs\server.crt")),
                ("TLS_KEY_PATH=" + (Join-Path $caseERoot "Certs\server.key")),
                ("SAM_ATT_ROOT=" + $caseERoot),
                "SAM_ATT_UNIFIED_ROOT=true"
            ) -join "`r`n"
            [System.IO.File]::WriteAllText($caseEEnvPath, ($caseEEnvBody + "`r`n"), $utf8NoBom)
            $mig007SqlFiles = @(Get-ChildItem -LiteralPath (Join-Path $extractDir "database\migrations") -File | Where-Object { $_.Extension -ieq ".sql" -and (-not $_.Name.StartsWith("008_")) } | Sort-Object Name)
            foreach ($mfE in $mig007SqlFiles) { Copy-Item -LiteralPath $mfE.FullName -Destination (Join-Path $caseEMig007Dir $mfE.Name) -Force }
            $mig007Csv = (@($mig007SqlFiles | ForEach-Object { $_.Name })) -join ","
            $seedEProc = Invoke-SamAttNativeCommand -Executable $subsetPrivNode -Arguments @("--import", $subsetTsxUri, $cliMigrateScript, ("--migrations-dir=" + $caseEMig007Dir), ("--approved-migrations=" + $mig007Csv), "--no-seed", "--json") -WorkingDirectory $extractDir -IsolateSamAttEnvironment -EnvironmentOverrides @{ SAM_ATT_ENV_PATH = $caseEEnvPath } -FailureCode "CASEE_SEED_007" -AllowNonZeroExit
            Assert-StagingContractCondition ($seedEProc.ExitCode -eq 0) "LIVE-DRYRUN-NEG-CASE-E setup: Failed to seed isolated schema 007 SQLite DB"
            $negEProc = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $upgSafeScript,
                "-SamAttRoot", $caseERoot, "-DeploymentsDir", $caseEDepDir, "-BackupRootDir", $caseEBackDir,
                "-SourceArchivePath", $resolvedZip, "-ApprovedReleaseId", "rel-targeted-live12",
                "-ApprovedReleasesPath", $policyPath, "-TargetCommit", $commitSha, "-DryRun", "-Json"
            ) -WorkingDirectory $extractDir -AllowNonZeroExit -FailureCode "LIVE_NEG_CASEE"
            $null = Assert-SamAttLiveDryRunResult -ProcessResult $negEProc -ExpectFailure -ExpectedFailurePattern "MIGRATION_APPROVAL_REQUIRED|migrationInventoryAndPreflight" -DiagnosticOutputPath $(if ($resolvedDiagDir) { Join-Path $resolvedDiagDir "neg_caseE_schema007.json" } else { "" }) -Context "LIVE-DRYRUN-NEG-CASE-E"
        }

        # Negative Case F: Invalid .env configuration (NODE_ENV=production + sqlite_sandbox forbidden fallback)
        Invoke-StagingContractCollectedStep -TestId "LIVE-DRYRUN-NEG-CASE-F" -TestName "Negative Case F: Production SQLite Fallback Forbidden Fail-Closed" -TestGroup "security-approved-release" -ExpectedResult "REAL_MODE_SQLITE_FALLBACK_FORBIDDEN" -CommitSha $commitSha -ArtifactSha256 $zipSha -DiagnosticLogPath $(if ($resolvedDiagDir) { Join-Path $resolvedDiagDir "neg_caseF_env.json" } else { "" }) -Action {
            $caseFRoot = Join-Path $subsetRoot "neg_caseF_root"
            New-Item -ItemType Directory -Path (Join-Path $caseFRoot "App"), (Join-Path $caseFRoot "Config"), (Join-Path $caseFRoot "Certs"), (Join-Path $caseFRoot "Data"), (Join-Path $caseFRoot "Update"), (Join-Path $caseFRoot "Backups") -Force | Out-Null
            Copy-Item -LiteralPath $subsetPaths.TlsCertPath -Destination (Join-Path $caseFRoot "Certs\server.crt") -Force
            Copy-Item -LiteralPath $subsetPaths.TlsKeyPath -Destination (Join-Path $caseFRoot "Certs\server.key") -Force
            $caseFSqlite = (Join-Path $caseFRoot "Data\caseF.sqlite")
            Copy-Item -LiteralPath $sqlitePath -Destination $caseFSqlite -Force
            $caseFEnvBody = @(
                "NODE_ENV=production",
                "HTTPS_PORT=14130",
                "SAM_ATT_DB_ENGINE=sqlite_sandbox",
                "SAM_ATT_DATA_MODE=DEMO",
                ("SAM_ATT_SQLITE_PATH=" + $caseFSqlite.Replace('\', '/')),
                ("SAM_ATT_DB_PASSWORD=" + $subsetDbPassword),
                ("JWT_SECRET=" + $subsetJwtSecret)
            ) -join "`r`n"
            [System.IO.File]::WriteAllText((Join-Path $caseFRoot "Config\.env"), ($caseFEnvBody + "`r`n"), $utf8NoBom)
            $negFProc = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $upgSafeScript,
                "-SamAttRoot", $caseFRoot, "-DeploymentsDir", (Join-Path $caseFRoot "Update"), "-BackupRootDir", (Join-Path $caseFRoot "Backups"),
                "-SourceArchivePath", $resolvedZip, "-ApprovedReleaseId", "rel-targeted-live12",
                "-ApprovedReleasesPath", $policyPath, "-TargetCommit", $commitSha, "-DryRun", "-Json"
            ) -WorkingDirectory $extractDir -AllowNonZeroExit -FailureCode "LIVE_NEG_CASEF"
            $null = Assert-SamAttLiveDryRunResult -ProcessResult $negFProc -ExpectFailure -ExpectedFailurePattern "REAL_MODE_SQLITE_FALLBACK_FORBIDDEN|DB_MIGRATION_INSPECTION_FAILED|migrationInventoryAndPreflight" -DiagnosticOutputPath $(if ($resolvedDiagDir) { Join-Path $resolvedDiagDir "neg_caseF_env.json" } else { "" }) -Context "LIVE-DRYRUN-NEG-CASE-F"
        }

        # Negative Case G: Invalid ancestry proof (installed manifest + tampered proof -> fail closed even if GitHub Compare online)
        Invoke-StagingContractCollectedStep -TestId "LIVE-DRYRUN-NEG-CASE-G" -TestName "Negative Case G: Tampered Explicit Ancestry Proof Fail-Closed" -TestGroup "git-ancestry-provenance" -ExpectedResult "INVALID_ANCESTRY_PROOF" -CommitSha $commitSha -ArtifactSha256 $zipSha -DiagnosticLogPath $(if ($resolvedDiagDir) { Join-Path $resolvedDiagDir "neg_caseG_ancestry.json" } else { "" }) -Action {
            $caseGRoot = Join-Path $subsetRoot "neg_caseG_root"
            New-Item -ItemType Directory -Path (Join-Path $caseGRoot "App"), (Join-Path $caseGRoot "Config"), (Join-Path $caseGRoot "Certs"), (Join-Path $caseGRoot "Data"), (Join-Path $caseGRoot "Update"), (Join-Path $caseGRoot "Backups") -Force | Out-Null
            Copy-Item -LiteralPath $subsetPaths.TlsCertPath -Destination (Join-Path $caseGRoot "Certs\server.crt") -Force
            Copy-Item -LiteralPath $subsetPaths.TlsKeyPath -Destination (Join-Path $caseGRoot "Certs\server.key") -Force
            Copy-Item -LiteralPath $sqlitePath -Destination (Join-Path $caseGRoot "Data\caseG.sqlite") -Force
            $caseGEnvBody = $envBody.Replace($sqlitePath, (Join-Path $caseGRoot "Data\caseG.sqlite").Replace('\', '/')).Replace($subsetPaths.ApplicationRoot, $caseGRoot)
            [System.IO.File]::WriteAllText((Join-Path $caseGRoot "Config\.env"), ($caseGEnvBody + "`r`n"), $utf8NoBom)
            $caseGBaseCommit = if (-not [string]::IsNullOrWhiteSpace($subsetBaselinePrevCommit)) { $subsetBaselinePrevCommit } else { ("2" * 40) }
            $caseGManObj = [ordered]@{
                serviceName = "Sam_Att V2 Standalone"; version = "2.1.37"; releaseId = "rel-caseg"; commitSha = $caseGBaseCommit; buildTimestamp = (Get-Date).ToUniversalTime().ToString("o"); provenance = "ci-caseg"; autoUpdate = $false
            }
            [System.IO.File]::WriteAllText((Join-Path $caseGRoot "App\release-manifest.json"), (($caseGManObj | ConvertTo-Json -Depth 4) + "`n"), $utf8NoBom)
            $caseGBadProof = Join-Path $subsetRoot "neg_caseG_badproof.json"
            [System.IO.File]::WriteAllText($caseGBadProof, '{"schemaVersion":1,"relation":"FORWARD_DESCENDANT","hmacSha256":"0000000000000000000000000000000000000000000000000000000000000000"}', $utf8NoBom)
            $negGProc = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $upgSafeScript,
                "-SamAttRoot", $caseGRoot, "-DeploymentsDir", (Join-Path $caseGRoot "Update"), "-BackupRootDir", (Join-Path $caseGRoot "Backups"),
                "-SourceArchivePath", $resolvedZip, "-ApprovedReleaseId", "rel-targeted-live12",
                "-ApprovedReleasesPath", $policyPath, "-TargetCommit", $commitSha,
                "-AncestryProofPath", $caseGBadProof, "-DryRun", "-Json"
            ) -WorkingDirectory $extractDir -AllowNonZeroExit -FailureCode "LIVE_NEG_CASEG"
            $null = Assert-SamAttLiveDryRunResult -ProcessResult $negGProc -ExpectFailure -ExpectedFailurePattern "INVALID_ANCESTRY_PROOF|ORDERING_UNPROVABLE|releaseIdAndCommitSha" -DiagnosticOutputPath $(if ($resolvedDiagDir) { Join-Path $resolvedDiagDir "neg_caseG_ancestry.json" } else { "" }) -Context "LIVE-DRYRUN-NEG-CASE-G"
        }
        }

        # Negative Case H: Missing private runtime inside self-contained archive (Runtime\Node\node.exe removed, integrity manifest updated so check 10 fires cleanly)
        if ($needPkgIntegrityCases) {
        Invoke-StagingContractCollectedStep -TestId "LIVE-DRYRUN-NEG-CASE-H" -TestName "Negative Case H: Missing Private Runtime Fail-Closed" -TestGroup "package-integrity" -ExpectedResult "PRIVATE_RUNTIME_MISSING" -CommitSha $commitSha -ArtifactSha256 $zipSha -DiagnosticLogPath $(if ($resolvedDiagDir) { Join-Path $resolvedDiagDir "neg_caseH_runtime.json" } else { "" }) -Action {
            $caseHExtract = Join-Path $subsetRoot "neg_caseH_pkg"
            [System.IO.Compression.ZipFile]::ExtractToDirectory($resolvedZip, $caseHExtract)
            Remove-Item -LiteralPath (Join-Path $caseHExtract "Runtime\Node\node.exe") -Force
            $caseHManPath = Join-Path $caseHExtract "file-integrity-manifest.json"
            if (Test-Path -LiteralPath $caseHManPath -PathType Leaf) {
                $manObjH = ([System.IO.File]::ReadAllText($caseHManPath, $utf8NoBom)) | ConvertFrom-Json
                $filesH = [ordered]@{}
                foreach ($propH in $manObjH.files.PSObject.Properties) {
                    if ($propH.Name -ne "Runtime/Node/node.exe") {
                        $filesH[$propH.Name] = [string]$propH.Value
                    }
                }
                $newManH = [ordered]@{
                    schemaVersion = [int]$manObjH.schemaVersion
                    algorithm     = [string]$manObjH.algorithm
                    generatedAt   = [string]$manObjH.generatedAt
                    fileCount     = $filesH.Count
                    files         = $filesH
                }
                [System.IO.File]::WriteAllText($caseHManPath, (($newManH | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom)
            }
            $caseHZip = Join-Path $subsetRoot "sub_caseH_missingruntime.zip"
            [System.IO.Compression.ZipFile]::CreateFromDirectory($caseHExtract, $caseHZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
            $caseHSha = (Get-FileHash -LiteralPath $caseHZip -Algorithm SHA256).Hash.ToLowerInvariant()
            $caseHPolPath = Join-Path $depDir "approved-releases-caseH.json"
            $caseHPolObj = [ordered]@{
                schemaVersion     = 1; autoUpdate = $false; allowedRepository = "jk9krnvb6g-ai/Sam_Att-V2-Standalone"; allowedBranch = "main"; updatedAt = (Get-Date).ToUniversalTime().ToString("o")
                approvedReleases  = @([ordered]@{ id = "rel-targeted-caseH"; version = [string]$relMan.version; releaseTag = ("v" + [string]$relMan.version); commitSha = $commitSha; artifactSha256 = $caseHSha; minSchemaVersion = "006"; publishedAt = (Get-Date).ToUniversalTime().ToString("o"); provenance = "github-actions:targeted-live12-caseH"; rollbackAllowed = $true; releaseCapability = "SCANNER_TIME_CAPABLE" })
            }
            [System.IO.File]::WriteAllText($caseHPolPath, (($caseHPolObj | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom)
            if (Test-Path -LiteralPath "$resolvedZip.provenance.json" -PathType Leaf) {
                $provObjH = ([System.IO.File]::ReadAllText("$resolvedZip.provenance.json", $utf8NoBom)) | ConvertFrom-Json
                $provObjH.releasePackageSha256 = $caseHSha
                [System.IO.File]::WriteAllText("$caseHZip.provenance.json", (($provObjH | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom)
            }
            $negHArgs = @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $upgSafeScript, "-SamAttRoot", $samRoot, "-DeploymentsDir", $depDir, "-SourceArchivePath", $caseHZip, "-ApprovedReleaseId", "rel-targeted-caseH", "-ApprovedReleasesPath", $caseHPolPath, "-TargetCommit", $commitSha, "-DryRun", "-Json")
            if (-not [string]::IsNullOrWhiteSpace($subsetAncestryProofPath)) { $negHArgs += @("-AncestryProofPath", $subsetAncestryProofPath) }
            $negHProc = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments $negHArgs -WorkingDirectory $extractDir -AllowNonZeroExit -FailureCode "LIVE_NEG_CASEH"
            $null = Assert-SamAttLiveDryRunResult -ProcessResult $negHProc -ExpectFailure -ExpectedFailurePattern "PRIVATE_RUNTIME_MISSING|privateRuntimeAndWinSW" -DiagnosticOutputPath $(if ($resolvedDiagDir) { Join-Path $resolvedDiagDir "neg_caseH_runtime.json" } else { "" }) -Context "LIVE-DRYRUN-NEG-CASE-H"
        }
        }

        # Negative Cases I, J, K, L verified against live DryRun output/helper contracts
        if ($needDryRunUnitNegCases) {
        Invoke-StagingContractCollectedStep -TestId "LIVE-DRYRUN-NEG-CASE-I" -TestName "Negative Case I: Malformed DryRun JSON Rejected" -TestGroup "dryrun-contracts" -ExpectedResult "MALFORMED_DRYRUN_JSON" -CommitSha $commitSha -ArtifactSha256 $zipSha -Action {
            Invoke-StagingContractExpectFail -CaseId "LIVE-DRYRUN-NEG-CASE-I-MalformedJson" -ExpectedPattern "MALFORMED_DRYRUN_JSON" -Action {
                Assert-SamAttLiveDryRunResult -ProcessResult ([PSCustomObject]@{ ExitCode = 1; StdOut = "{malformed"; StdErr = "err" }) -Context "LIVE-DRYRUN-NEG-CASE-I"
            }
        }
        Invoke-StagingContractCollectedStep -TestId "LIVE-DRYRUN-NEG-CASE-J" -TestName "Negative Case J: Non-Zero Exit Valid JSON Rejected" -TestGroup "dryrun-contracts" -ExpectedResult "NON_ZERO_EXIT_CODE" -DependencyIds @("LIVE-DRYRUN-NEG-CASE-A") -CommitSha $commitSha -ArtifactSha256 $zipSha -Action {
            Invoke-StagingContractExpectFail -CaseId "LIVE-DRYRUN-NEG-CASE-J-NonZeroExitValidJson" -ExpectedPattern "NON_ZERO_EXIT_CODE" -Action {
                Assert-SamAttLiveDryRunResult -ProcessResult $script:negACmd -ExpectedCommitSha $commitSha -RequireReadOnlyVerified -RequireAllPreconditionsVerified -Context "LIVE-DRYRUN-NEG-CASE-J"
            }
        }
        Invoke-StagingContractCollectedStep -TestId "LIVE-DRYRUN-NEG-CASE-K" -TestName "Negative Case K: Spoofed Zero Exit With Failed Checks Rejected" -TestGroup "dryrun-contracts" -ExpectedResult "NON_EMPTY_FAILED_CHECKS" -DependencyIds @("LIVE-DRYRUN-NEG-CASE-A") -CommitSha $commitSha -ArtifactSha256 $zipSha -Action {
            Invoke-StagingContractExpectFail -CaseId "LIVE-DRYRUN-NEG-CASE-K-ExitZeroFailedPrecondition" -ExpectedPattern "NON_EMPTY_FAILED_CHECKS|PRECONDITIONS_NOT_VERIFIED|FALSE_GREEN_OR_FAILED_OK" -Action {
                $spoofZeroExit = [PSCustomObject]@{ ExitCode = 0; StdOut = $script:negACmd.StdOut; StdErr = "" }
                Assert-SamAttLiveDryRunResult -ProcessResult $spoofZeroExit -ExpectedCommitSha $commitSha -RequireReadOnlyVerified -RequireAllPreconditionsVerified -Context "LIVE-DRYRUN-NEG-CASE-K"
            }
        }
        Invoke-StagingContractCollectedStep -TestId "LIVE-DRYRUN-NEG-CASE-L" -TestName "Negative Case L: Empty DryRun Stdout Rejected" -TestGroup "dryrun-contracts" -ExpectedResult "EMPTY_DRYRUN_STDOUT" -CommitSha $commitSha -ArtifactSha256 $zipSha -Action {
            Invoke-StagingContractExpectFail -CaseId "LIVE-DRYRUN-NEG-CASE-L-EmptyStdout" -ExpectedPattern "EMPTY_DRYRUN_STDOUT" -Action {
                Assert-SamAttLiveDryRunResult -ProcessResult ([PSCustomObject]@{ ExitCode = 0; StdOut = ""; StdErr = "" }) -Context "LIVE-DRYRUN-NEG-CASE-L"
            }
        }
        }

        if ($needServiceIsoCases) {
        Invoke-StagingContractCollectedStep -TestId "LIVE-SVC-ISO-CASES-CDEF" -TestName "Service Isolation Preserved Across Negative Cases A..L" -TestGroup "service-isolation" -ExpectedResult "Running" -CommitSha $commitSha -ArtifactSha256 $zipSha -Action {
            $negSubAfter = Get-SamAttLiveServiceSnapshot -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -NodeExecutablePath $subsetPrivNode -TempDir $subsetRoot -IncludeHttpsHealthProbe -IncludeScmEvents
            [void](Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $negSubBefore -AfterSnapshot $negSubAfter -ExpectedStatus "Running" -CheckScmTransitions -RequireHealthyIfRunning -Context "LIVE-SVC-ISO-CASES-CDEF")
        }

        # Live Case B & Case H2: Stop service -> Path B staging must leave it Stopped (no implicit start!), and Wait-SamAttLiveServiceReady rejects Stopped precondition
        Invoke-StagingContractCollectedStep -TestId "LIVE-SVC-ISO-CASE-B-H2" -TestName "Service Isolation Case B (Stopped Remains Stopped) & Case H2" -TestGroup "service-isolation" -ExpectedResult "Stopped" -CommitSha $commitSha -ArtifactSha256 $zipSha -Action {
            & (Join-Path $samRoot "Manage.ps1") -ApplicationRoot $samRoot -Action Stop -ServiceName $subsetSvcName -Json | Out-Null
            Assert-StagingContractCondition ($LASTEXITCODE -eq 0) "Targeted subset Stop failed"
            $stoppedPre = Get-SamAttLiveServiceSnapshot -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -NodeExecutablePath $subsetPrivNode -TempDir $subsetRoot -IncludeScmEvents
            Assert-StagingContractCondition ($stoppedPre.ServiceStatus -eq "Stopped" -and $stoppedPre.WinSWProcessId -eq 0) "LIVE-SVC-ISO-CASE-B: Service must be Stopped prior to staging test"

            if (-not [string]::IsNullOrWhiteSpace($subsetBaselinePrevCommit)) {
                $subsetAncestryProofPath = New-SubsetFreshAncestryProof -StageLabel "CaseBH2Stopped"
            }
            $stageStopRes = Join-Path $subsetRoot "targeted_stage_stopped.json"
            $stageStopLog = Join-Path $subsetRoot "targeted_stage_stopped.log"
            $stageStopArgs = @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", $stageScript,
                "-SamAttRoot", $samRoot, "-DeploymentsDir", $depDir,
                "-ApprovedReleasesPath", $policyPath, "-ApprovedReleaseId", "rel-targeted-live12",
                "-TargetCommit", $commitSha, "-SourceArchivePath", $resolvedZip,
                "-NodeExecutablePath", $privNode,
                "-LogFilePath", $stageStopLog, "-ResultJsonPath", $stageStopRes
            )
            if (-not [string]::IsNullOrWhiteSpace($subsetAncestryProofPath)) {
                $stageStopArgs += @("-AncestryProofPath", $subsetAncestryProofPath)
            }
            $stageStoppedProc = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments $stageStopArgs -WorkingDirectory $extractDir -FailureCode "TARGETED_LIVE_STAGE_STOPPED"
            Assert-StagingContractCondition ($stageStoppedProc.ExitCode -eq 0) "LIVE-SVC-ISO-CASE-B staging failed"
            $stoppedPost = Get-SamAttLiveServiceSnapshot -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -NodeExecutablePath $subsetPrivNode -TempDir $subsetRoot -IncludeScmEvents
            [void](Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $stoppedPre -AfterSnapshot $stoppedPost -ExpectedStatus "Stopped" -CheckScmTransitions -Context "LIVE-SVC-ISO-CASE-B-RemainStopped")
            Invoke-StagingContractExpectFail -CaseId "LIVE-SVC-ISO-CASE-H2-StoppedServicePrecondition" -ExpectedPattern "LIVE_SERVICE_PRECONDITION_FAILED" -Action {
                [void](Wait-SamAttLiveServiceReady -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -TimeoutSeconds 5 -RequirePrivateNode -RequireHttpsHealth)
            }
        }

        # Live Case G: Start cleanly, then deliberately restart service -> Assert-SamAttLiveServiceUnchanged MUST detect restart & fail closed!
        Invoke-StagingContractCollectedStep -TestId "LIVE-SVC-ISO-CASE-G" -TestName "Service Isolation Case G (Deliberate Restart Detected)" -TestGroup "service-isolation" -ExpectedResult "SERVICE_ISOLATION_VIOLATION" -CommitSha $commitSha -ArtifactSha256 $zipSha -Action {
            & (Join-Path $samRoot "Manage.ps1") -ApplicationRoot $samRoot -Action Start -ServiceName $subsetSvcName -Json | Out-Null
            Assert-StagingContractCondition ($LASTEXITCODE -eq 0) "Targeted subset Start for Case G failed"
            $beforeDeliberateRestart = Wait-SamAttLiveServiceReady -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -ExpectedExecutablePath $expectedSubsetExe -NodeExecutablePath $subsetPrivNode -TempDir $subsetRoot -TimeoutSeconds 60 -RequirePrivateNode -RequireHttpsHealth -FailureCode "TARGETED_SUBSET_CASEG_START"
            & (Join-Path $samRoot "Manage.ps1") -ApplicationRoot $samRoot -Action Restart -ServiceName $subsetSvcName -Json | Out-Null
            Assert-StagingContractCondition ($LASTEXITCODE -eq 0) "Targeted subset Restart for Case G failed"
            $afterDeliberateRestart = Wait-SamAttLiveServiceReady -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -ExpectedExecutablePath $expectedSubsetExe -NodeExecutablePath $subsetPrivNode -TempDir $subsetRoot -TimeoutSeconds 60 -RequirePrivateNode -RequireHttpsHealth -FailureCode "TARGETED_SUBSET_CASEG_RESTART"
            Invoke-StagingContractExpectFail -CaseId "LIVE-SVC-ISO-CASE-G-DeliberateRestartDetected" -ExpectedPattern "SERVICE_ISOLATION_VIOLATION" -Action {
                [void](Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $beforeDeliberateRestart -AfterSnapshot $afterDeliberateRestart -ExpectedStatus "Running" -CheckScmTransitions -RequireHealthyIfRunning -Context "LIVE-SVC-ISO-CASE-G")
            }
        }
        }

        Write-StagingCollectedResultsJson -FileName "staging-contract-live-subset.results.json"

        $failedCollected = @($script:CollectedCaseResults | Where-Object { $_.status -ne "PASS" })
        if ($failedCollected.Count -gt 0) {
            $failSummary = ($failedCollected | ForEach-Object { "{0}={1}({2})" -f $_.testId, $_.status, $_.errorCode }) -join "; "
            throw "STAGING_CONTRACT_COLLECTED_FAILURES: $($failedCollected.Count) check(s) failed/blocked in collected mode: $failSummary"
        }

        Write-Host "[PASS] Targeted LIVE-12 active WinSW service isolation suite (Cases A..L, ${Iterations}x DryRun + Path B) passed." -ForegroundColor Green
    } finally {
        try {
            $cleanSvc = Get-Service -Name $subsetSvcName -ErrorAction SilentlyContinue
            if ($null -ne $cleanSvc) {
                if ($cleanSvc.Status -ne [System.ServiceProcess.ServiceControllerStatus]::Stopped) {
                    Stop-Service -Name $subsetSvcName -Force -ErrorAction SilentlyContinue
                    for ($finWait = 0; $finWait -lt 40; $finWait++) {
                        Start-Sleep -Milliseconds 250
                        $curFin = Get-Service -Name $subsetSvcName -ErrorAction SilentlyContinue
                        if ($null -eq $curFin -or $curFin.Status -eq [System.ServiceProcess.ServiceControllerStatus]::Stopped) { break }
                    }
                }
                & sc.exe delete $subsetSvcName 2>&1 | Out-Null
                for ($finDel = 0; $finDel -lt 20; $finDel++) {
                    Start-Sleep -Milliseconds 250
                    if ($null -eq (Get-Service -Name $subsetSvcName -ErrorAction SilentlyContinue)) { break }
                }
            }
        } catch {}
        if (Test-Path -LiteralPath $subsetRoot) {
            Remove-Item -LiteralPath $subsetRoot -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

Write-Host "=== ALL STAGING RESULT JSON CONTRACT & SERVICE ISOLATION ACCEPTANCE CHECKS PASSED ===" -ForegroundColor Green
$global:LASTEXITCODE = 0
exit 0
