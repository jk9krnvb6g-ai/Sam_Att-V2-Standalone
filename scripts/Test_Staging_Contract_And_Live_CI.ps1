<#
.SYNOPSIS
    Sam_Att V2 Standalone - Targeted Staging Result JSON Contract & Live Lifecycle Subset Harness (V1.0.11)
.DESCRIPTION
    Reproduces and guards the LIVE-12 Staging Result JSON contract under Windows PowerShell 5.1:
    1. Verifies 7-bit ASCII, UTF-8 without BOM, New-Object compliance, PS 5.1 AST param-block compliance,
       and zero stale '.isPrebuilt' consumption of Stage_Build_Sam_Att.ps1 ResultJsonPath across consumers.
    2. Exercises positive Staging Result JSON contracts across all three deployment modes:
       SOURCE_BUILD (false/false), VERIFIED_PREBUILT (true/false), VERIFIED_SELF_CONTAINED (true/true).
    3. Exercises all 10 negative fail-closed contract cases through real PS 5.1 ConvertTo-Json / ConvertFrom-Json:
       missing packageMode, missing prebuiltVerified, missing selfContained, null boolean fields,
       incorrect field types, contradictory classification fields, unknown packageMode, invalid integrity
       verification, invalid provenance verification, and stale/mismatched result JSON.
    4. When -RunLiveLifecycleSubset is supplied alongside -SelfContainedZipPath, runs an isolated
       LIVE-12 prebuilt DryRun (12 checks) + Stage_Build_Sam_Att.ps1 Path B staging + strict
       Assert-SamAttStagingResultContract validation against the real self-contained CI artifact.
#>
[CmdletBinding()]
param(
    [string]$WorkspaceRoot = (Split-Path -Parent $PSScriptRoot),
    [string]$SelfContainedZipPath = "",
    [string]$RunnerTempDir = $env:TEMP,
    [ValidateRange(1, 5)]
    [int]$Iterations = 1,
    [switch]$RunLiveLifecycleSubset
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
Write-Host "[PASS] Static AST, 7-bit ASCII, UTF-8 no-BOM, staging contract, & service isolation parity checks succeeded." -ForegroundColor Green

$validCommit = "1111111111111111111111111111111111111111"
$validSha256 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

for ($iter = 1; $iter -le $Iterations; $iter++) {
    Write-Host ("--- [Contract & Service Isolation Matrix Iteration {0}/{1}] ---" -f $iter, $Iterations) -ForegroundColor Cyan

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

if ($RunLiveLifecycleSubset) {
    if ([string]::IsNullOrWhiteSpace($SelfContainedZipPath)) {
        throw "TARGETED_LIVE_ZIP_REQUIRED: -SelfContainedZipPath is required when -RunLiveLifecycleSubset is specified."
    }
    $resolvedZip = [System.IO.Path]::GetFullPath($SelfContainedZipPath)
    Assert-StagingContractCondition (Test-Path -LiteralPath $resolvedZip -PathType Leaf) "Self-contained ZIP not found at '$resolvedZip'"

    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $ps51Exe = Join-Path $env:WINDIR "System32\WindowsPowerShell\v1.0\powershell.exe"
    $subsetRootRaw = Join-Path $RunnerTempDir ("sam_att_targeted_live12_" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
    New-Item -ItemType Directory -Path $subsetRootRaw -Force | Out-Null
    $subsetRoot = Resolve-SamAttCanonicalLongPath -Path $subsetRootRaw
    $subsetSvcName = "SamAttV2CiSubset"
    $subsetHttpsPort = 14125

    try {
        $extractDir = Join-Path $subsetRoot "pkg"
        [System.IO.Compression.ZipFile]::ExtractToDirectory($resolvedZip, $extractDir)
        $zipSha = (Get-FileHash -LiteralPath $resolvedZip -Algorithm SHA256).Hash.ToLowerInvariant()
        $relMan = ([System.IO.File]::ReadAllText((Join-Path $extractDir "release-manifest.json"), $utf8NoBom)) | ConvertFrom-Json
        $commitSha = ([string]$relMan.commitSha).Trim().ToLowerInvariant()
        $privNode = Join-Path $extractDir "Runtime\Node\node.exe"
        Assert-StagingContractCondition (Test-Path -LiteralPath $privNode -PathType Leaf) "Targeted LIVE-12: Missing private Runtime\Node\node.exe in '$extractDir'"

        # Live Case H Precondition 1: Non-existent service MUST fail Wait-SamAttLiveServiceReady cleanly
        $samRoot = Join-Path $subsetRoot "Sam_Att"
        $subsetPaths = Get-SamAttUnifiedPaths -ApplicationRoot $samRoot
        Invoke-StagingContractExpectFail -CaseId "LIVE-SVC-ISO-CASE-H1-MissingServicePrecondition" -ExpectedPattern "LIVE_SERVICE_PRECONDITION_FAILED" -Action {
            [void](Wait-SamAttLiveServiceReady -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -TimeoutSeconds 5 -RequirePrivateNode -RequireHttpsHealth)
        }

        # Clean up any stale subset service before fresh install
        $existingSubSvc = Get-Service -Name $subsetSvcName -ErrorAction SilentlyContinue
        if ($null -ne $existingSubSvc) {
            if ($existingSubSvc.Status -ne [System.ServiceProcess.ServiceControllerStatus]::Stopped) {
                Stop-Service -Name $subsetSvcName -Force -ErrorAction SilentlyContinue
                Start-Sleep -Seconds 2
            }
            & sc.exe delete $subsetSvcName 2>&1 | Out-Null
            Start-Sleep -Seconds 1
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
        # Use Win32 Cert creation directly via PS 5.1 exportable self-signed PFX/RSA so WinSW Node TLS matches Install.ps1
        $tmpPfx = Join-Path $subsetRoot "subset_tls.pfx"
        $tmpPfxPwd = ConvertTo-SecureString -String "SubsetTls#2026" -Force -AsPlainText
        $psCert = New-SelfSignedCertificate -DnsName "localhost" -CertStoreLocation "Cert:\CurrentUser\My" -KeyExportPolicy Exportable -NotAfter (Get-Date).AddDays(7)
        try {
            Export-PfxCertificate -Cert $psCert -FilePath $tmpPfx -Password $tmpPfxPwd | Out-Null
            $pfxStore = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($tmpPfx, "SubsetTls#2026", [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::Exportable)
            $certPemOut = "-----BEGIN CERTIFICATE-----`n" + [Convert]::ToBase64String($pfxStore.RawData, [System.Base64FormattingOptions]::InsertLineBreaks) + "`n-----END CERTIFICATE-----`n"
            [System.IO.File]::WriteAllText($subsetPaths.TlsCertPath, $certPemOut, $utf8NoBom)
            $rsaPriv = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($pfxStore)
            $pkcs8Bytes = $rsaPriv.ExportPkcs8PrivateKey()
            $keyPemOut = "-----BEGIN PRIVATE KEY-----`n" + [Convert]::ToBase64String($pkcs8Bytes, [System.Base64FormattingOptions]::InsertLineBreaks) + "`n-----END PRIVATE KEY-----`n"
            [System.IO.File]::WriteAllText($subsetPaths.TlsKeyPath, $keyPemOut, $utf8NoBom)
            $pfxStore.Dispose()
        } finally {
            Remove-Item -LiteralPath ("Cert:\CurrentUser\My\" + $psCert.Thumbprint) -Force -ErrorAction SilentlyContinue
            if (Test-Path -LiteralPath $tmpPfx -PathType Leaf) { Remove-Item -LiteralPath $tmpPfx -Force -ErrorAction SilentlyContinue }
        }

        $sqlitePath = (Join-Path $subsetPaths.DataDir "targeted_live_subset.sqlite").Replace('\', '/')
        $envBody = @(
            "NODE_ENV=production",
            "HTTPS_PORT=$subsetHttpsPort",
            "HOST=127.0.0.1",
            "SAM_ATT_DB_ENGINE=sqlite_sandbox",
            "SAM_ATT_DATA_MODE=DEMO",
            "SAM_ATT_SQLITE_PATH=$sqlitePath",
            'JWT_SECRET="targeted_live12_ephemeral_secret_32bytes_ok"',
            'SAM_ATT_DB_PASSWORD="TargetedLive12#Secret"',
            ("TLS_CERT_PATH=" + $subsetPaths.TlsCertPath),
            ("TLS_KEY_PATH=" + $subsetPaths.TlsKeyPath),
            ("SAM_ATT_ROOT=" + $subsetPaths.ApplicationRoot),
            "SAM_ATT_UNIFIED_ROOT=true"
        ) -join "`r`n"
        [System.IO.File]::WriteAllText($subsetPaths.EnvFilePath, ($envBody + "`r`n"), $utf8NoBom)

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

        $expectedSubsetExe = Join-Path $subsetPaths.ServiceWinSWDir ($subsetSvcName + ".exe")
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

        $depDir = Join-Path $subsetRoot "Deployments"
        New-Item -ItemType Directory -Path $depDir -Force | Out-Null
        $policyPath = Join-Path $depDir "approved-releases.json"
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

        # Case A (Running Active WinSW + Valid Release): 3x consecutive Path B + DryRun isolation iterations
        for ($liveIter = 1; $liveIter -le $Iterations; $liveIter++) {
            $beforeIterSnap = Get-SamAttLiveServiceSnapshot -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -NodeExecutablePath $subsetPrivNode -TempDir $subsetRoot -IncludeHttpsHealthProbe -IncludeScmEvents
            $dryRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", $upgSafeScript,
                "-SamAttRoot", $samRoot, "-DeploymentsDir", $depDir,
                "-SourceArchivePath", $resolvedZip, "-ApprovedReleaseId", "rel-targeted-live12",
                "-ApprovedReleasesPath", $policyPath, "-TargetCommit", $commitSha,
                "-ServiceName", $subsetSvcName, "-HttpsPort", ([string]$subsetHttpsPort),
                "-DryRun", "-Json"
            ) -WorkingDirectory $extractDir -FailureCode ("TARGETED_LIVE_DRYRUN_ITER" + $liveIter) -AllowNonZeroExit
            Assert-StagingContractCondition ($dryRes.ExitCode -eq 0) "Targeted LIVE-12 Iter $liveIter DryRun failed"

            $stageResPath = Join-Path $subsetRoot ("targeted_stage_result_iter" + $liveIter + ".json")
            $stageLogPath = Join-Path $subsetRoot ("targeted_stage_iter" + $liveIter + ".log")
            $stageRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", $stageScript,
                "-SamAttRoot", $samRoot, "-DeploymentsDir", $depDir,
                "-ApprovedReleasesPath", $policyPath, "-ApprovedReleaseId", "rel-targeted-live12",
                "-TargetCommit", $commitSha, "-SourceArchivePath", $resolvedZip,
                "-NodeExecutablePath", $privNode,
                "-LogFilePath", $stageLogPath, "-ResultJsonPath", $stageResPath
            ) -WorkingDirectory $extractDir -FailureCode ("TARGETED_LIVE_STAGE_ITER" + $liveIter)
            $stageObj = ([System.IO.File]::ReadAllText($stageResPath, $utf8NoBom)) | ConvertFrom-Json
            [void](Assert-SamAttStagingResultContract -StageResult $stageObj -ExpectedPackageMode "VERIFIED_SELF_CONTAINED" -ExpectedCommitSha $commitSha -ExpectedArtifactSha256 $zipSha -RequireProvenanceVerified -RequireScannerManifestVerified -RequireExistingDirectories -Context ("Targeted-LIVE-12-Iter" + $liveIter) -FailureCode "TARGETED_LIVE12_CONTRACT_FAILED")
            $logTxt = [System.IO.File]::ReadAllText($stageLogPath, $utf8NoBom)
            Assert-StagingContractCondition ($logTxt.Contains("[Stage 3/6] Verified Prebuilt Path B")) "Targeted LIVE-12 Iter $liveIter must execute Path B"
            Assert-StagingContractCondition (-not $logTxt.Contains("[Stage 4c/6] Running Production Vite Build")) "Targeted LIVE-12 Iter $liveIter must skip source vite build"
            Assert-StagingContractCondition (-not $logTxt.Contains("npm ci --include=dev")) "Targeted LIVE-12 Iter $liveIter must skip npm ci"

            $afterIterSnap = Get-SamAttLiveServiceSnapshot -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -NodeExecutablePath $subsetPrivNode -TempDir $subsetRoot -IncludeHttpsHealthProbe -IncludeScmEvents
            [void](Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $beforeIterSnap -AfterSnapshot $afterIterSnap -ExpectedStatus "Running" -CheckScmTransitions -RequireHealthyIfRunning -Context ("LIVE-SVC-ISO-CASE-A-Iter" + $liveIter))
            Write-Host ("[PASS] LIVE-SVC-ISO-CASE-A Iter {0}/{1}: Active WinSW service untouched ({2})." -f $liveIter, $Iterations, $afterIterSnap.FormattedSummary) -ForegroundColor Green
        }
        Assert-StagingContractCondition ((Get-FileHash -LiteralPath $subsetPaths.EnvFilePath -Algorithm SHA256).Hash.ToLowerInvariant() -eq $preEnvSha) "Targeted LIVE-12 must leave Config\.env untouched"

        # Live Cases C, D, E, F: Invalid artifacts/manifests/provenance/policy must fail closed and leave Running WinSW untouched
        $negSubBefore = Get-SamAttLiveServiceSnapshot -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -NodeExecutablePath $subsetPrivNode -TempDir $subsetRoot -IncludeHttpsHealthProbe -IncludeScmEvents
        $badShaSubZip = Join-Path $subsetRoot "sub_caseC_badsha.zip"
        Copy-Item -LiteralPath $resolvedZip -Destination $badShaSubZip -Force
        Add-Content -LiteralPath $badShaSubZip -Value "tamper" -NoNewline
        $subCaseC = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $upgSafeScript, "-SamAttRoot", $samRoot, "-DeploymentsDir", $depDir, "-SourceArchivePath", $badShaSubZip, "-ApprovedReleaseId", "rel-targeted-live12", "-ApprovedReleasesPath", $policyPath, "-TargetCommit", $commitSha, "-DryRun", "-Json") -WorkingDirectory $extractDir -AllowNonZeroExit -FailureCode "SUB_CASEC"
        Assert-StagingContractCondition ($subCaseC.ExitCode -eq 1) "LIVE-SVC-ISO-CASE-C: Tampered SHA-256 must fail closed"

        # Case D: Tampered internal file-integrity-manifest.json (with matching ZIP SHA & sidecar) must fail closed in Stage_Build_Sam_Att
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
        $subCaseD = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $stageScript, "-SamAttRoot", $samRoot, "-DeploymentsDir", $depDir, "-ApprovedReleasesPath", $badIntPolPath, "-ApprovedReleaseId", "rel-targeted-caseD", "-TargetCommit", $commitSha, "-SourceArchivePath", $badIntSubZip, "-NodeExecutablePath", $privNode, "-LogFilePath", (Join-Path $subsetRoot "sub_caseD.log"), "-ResultJsonPath", (Join-Path $subsetRoot "sub_caseD.json")) -WorkingDirectory $extractDir -AllowNonZeroExit -FailureCode "SUB_CASED"
        Assert-StagingContractCondition ($subCaseD.ExitCode -ne 0) "LIVE-SVC-ISO-CASE-D: Corrupted file-integrity-manifest.json must fail closed"

        $badProvSubZip = Join-Path $subsetRoot "sub_caseE_badprov.zip"
        Copy-Item -LiteralPath $resolvedZip -Destination $badProvSubZip -Force
        [System.IO.File]::WriteAllText("$badProvSubZip.provenance.json", '{"commitSha":"0000000000000000000000000000000000000000","releasePackageSha256":"0000000000000000000000000000000000000000000000000000000000000000"}', $utf8NoBom)
        $subCaseE = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $upgSafeScript, "-SamAttRoot", $samRoot, "-DeploymentsDir", $depDir, "-SourceArchivePath", $badProvSubZip, "-ApprovedReleaseId", "rel-targeted-live12", "-ApprovedReleasesPath", $policyPath, "-TargetCommit", $commitSha, "-DryRun", "-Json") -WorkingDirectory $extractDir -AllowNonZeroExit -FailureCode "SUB_CASEE"
        Assert-StagingContractCondition ($subCaseE.ExitCode -eq 1) "LIVE-SVC-ISO-CASE-E: Tampered provenance must fail closed"

        $subCaseF = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $upgSafeScript, "-SamAttRoot", $samRoot, "-DeploymentsDir", $depDir, "-SourceArchivePath", $resolvedZip, "-ApprovedReleaseId", "rel-unapproved-999", "-ApprovedReleasesPath", $policyPath, "-TargetCommit", $commitSha, "-DryRun", "-Json") -WorkingDirectory $extractDir -AllowNonZeroExit -FailureCode "SUB_CASEF"
        Assert-StagingContractCondition ($subCaseF.ExitCode -eq 1) "LIVE-SVC-ISO-CASE-F: Unapproved release must fail closed"

        $negSubAfter = Get-SamAttLiveServiceSnapshot -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -NodeExecutablePath $subsetPrivNode -TempDir $subsetRoot -IncludeHttpsHealthProbe -IncludeScmEvents
        [void](Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $negSubBefore -AfterSnapshot $negSubAfter -ExpectedStatus "Running" -CheckScmTransitions -RequireHealthyIfRunning -Context "LIVE-SVC-ISO-CASES-CDEF")

        # Live Case B & Case H2: Stop service -> Path B staging must leave it Stopped (no implicit start!), and Wait-SamAttLiveServiceReady rejects Stopped precondition
        & (Join-Path $samRoot "Manage.ps1") -ApplicationRoot $samRoot -Action Stop -ServiceName $subsetSvcName -Json | Out-Null
        Assert-StagingContractCondition ($LASTEXITCODE -eq 0) "Targeted subset Stop failed"
        $stoppedPre = Get-SamAttLiveServiceSnapshot -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -NodeExecutablePath $subsetPrivNode -TempDir $subsetRoot -IncludeScmEvents
        Assert-StagingContractCondition ($stoppedPre.ServiceStatus -eq "Stopped" -and $stoppedPre.WinSWProcessId -eq 0) "LIVE-SVC-ISO-CASE-B: Service must be Stopped prior to staging test"

        $stageStopRes = Join-Path $subsetRoot "targeted_stage_stopped.json"
        $stageStopLog = Join-Path $subsetRoot "targeted_stage_stopped.log"
        $stageStoppedProc = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", $stageScript,
            "-SamAttRoot", $samRoot, "-DeploymentsDir", $depDir,
            "-ApprovedReleasesPath", $policyPath, "-ApprovedReleaseId", "rel-targeted-live12",
            "-TargetCommit", $commitSha, "-SourceArchivePath", $resolvedZip,
            "-NodeExecutablePath", $privNode,
            "-LogFilePath", $stageStopLog, "-ResultJsonPath", $stageStopRes
        ) -WorkingDirectory $extractDir -FailureCode "TARGETED_LIVE_STAGE_STOPPED"
        Assert-StagingContractCondition ($stageStoppedProc.ExitCode -eq 0) "LIVE-SVC-ISO-CASE-B staging failed"
        $stoppedPost = Get-SamAttLiveServiceSnapshot -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -NodeExecutablePath $subsetPrivNode -TempDir $subsetRoot -IncludeScmEvents
        [void](Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $stoppedPre -AfterSnapshot $stoppedPost -ExpectedStatus "Stopped" -CheckScmTransitions -Context "LIVE-SVC-ISO-CASE-B-RemainStopped")
        Invoke-StagingContractExpectFail -CaseId "LIVE-SVC-ISO-CASE-H2-StoppedServicePrecondition" -ExpectedPattern "LIVE_SERVICE_PRECONDITION_FAILED" -Action {
            [void](Wait-SamAttLiveServiceReady -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -TimeoutSeconds 5 -RequirePrivateNode -RequireHttpsHealth)
        }

        # Live Case G: Start cleanly, then deliberately restart service -> Assert-SamAttLiveServiceUnchanged MUST detect restart & fail closed!
        & (Join-Path $samRoot "Manage.ps1") -ApplicationRoot $samRoot -Action Start -ServiceName $subsetSvcName -Json | Out-Null
        Assert-StagingContractCondition ($LASTEXITCODE -eq 0) "Targeted subset Start for Case G failed"
        $beforeDeliberateRestart = Wait-SamAttLiveServiceReady -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -ExpectedExecutablePath $expectedSubsetExe -NodeExecutablePath $subsetPrivNode -TempDir $subsetRoot -TimeoutSeconds 60 -RequirePrivateNode -RequireHttpsHealth -FailureCode "TARGETED_SUBSET_CASEG_START"
        & (Join-Path $samRoot "Manage.ps1") -ApplicationRoot $samRoot -Action Restart -ServiceName $subsetSvcName -Json | Out-Null
        Assert-StagingContractCondition ($LASTEXITCODE -eq 0) "Targeted subset Restart for Case G failed"
        $afterDeliberateRestart = Wait-SamAttLiveServiceReady -ServiceName $subsetSvcName -ApplicationRoot $samRoot -HttpsPort $subsetHttpsPort -ExpectedExecutablePath $expectedSubsetExe -NodeExecutablePath $subsetPrivNode -TempDir $subsetRoot -TimeoutSeconds 60 -RequirePrivateNode -RequireHttpsHealth -FailureCode "TARGETED_SUBSET_CASEG_RESTART"
        Invoke-StagingContractExpectFail -CaseId "LIVE-SVC-ISO-CASE-G-DeliberateRestartDetected" -ExpectedPattern "SERVICE_ISOLATION_VIOLATION" -Action {
            [void](Assert-SamAttLiveServiceUnchanged -BeforeSnapshot $beforeDeliberateRestart -AfterSnapshot $afterDeliberateRestart -ExpectedStatus "Running" -CheckScmTransitions -RequireHealthyIfRunning -Context "LIVE-SVC-ISO-CASE-G")
        }

        Write-Host "[PASS] Targeted LIVE-12 active WinSW service isolation suite (Cases A..H, ${Iterations}x Path B) passed." -ForegroundColor Green
    } finally {
        try {
            $cleanSvc = Get-Service -Name $subsetSvcName -ErrorAction SilentlyContinue
            if ($null -ne $cleanSvc) {
                if ($cleanSvc.Status -ne [System.ServiceProcess.ServiceControllerStatus]::Stopped) {
                    Stop-Service -Name $subsetSvcName -Force -ErrorAction SilentlyContinue
                    Start-Sleep -Seconds 2
                }
                & sc.exe delete $subsetSvcName 2>&1 | Out-Null
                Start-Sleep -Seconds 1
            }
        } catch {}
        if (Test-Path -LiteralPath $subsetRoot) {
            Remove-Item -LiteralPath $subsetRoot -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

Write-Host "=== ALL STAGING RESULT JSON CONTRACT & SERVICE ISOLATION ACCEPTANCE CHECKS PASSED ===" -ForegroundColor Green
exit 0
