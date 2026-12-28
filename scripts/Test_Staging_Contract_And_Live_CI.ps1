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
if (-not (Test-Path -LiteralPath $bootstrapPath -PathType Leaf)) {
    throw "STAGING_CONTRACT_CI_MISSING_BOOTSTRAP: scripts\BootstrapRuntime.ps1 not found under '$resolvedWorkspace'."
}
. $bootstrapPath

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
    Assert-StagingContractCondition $failed "${CaseId}: Expected contract validator to fail closed matching '$ExpectedPattern', but it succeeded."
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

Write-Host ("=== [Staging Result JSON Contract & Targeted Live Acceptance V1.0.11] Workspace={0} Iterations={1} ===" -f $resolvedWorkspace, $Iterations) -ForegroundColor Cyan

# Static AST / ASCII / Zero-stale-isPrebuilt Verification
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

$deploySrc = [System.IO.File]::ReadAllText((Join-Path $resolvedWorkspace "scripts\migration\Deploy_Sam_Att.ps1"), $utf8NoBom)
$upgSafeSrc = [System.IO.File]::ReadAllText((Join-Path $resolvedWorkspace "scripts\Upgrade_Production_Safe.ps1"), $utf8NoBom)
Assert-StagingContractCondition (-not ($deploySrc -match 'stageMeta\s*\.\s*isPrebuilt')) "Deploy_Sam_Att.ps1 must not read stageMeta.isPrebuilt"
Assert-StagingContractCondition (-not ($upgSafeSrc -match 'stageMeta\s*\.\s*isPrebuilt')) "Upgrade_Production_Safe.ps1 must not read stageMeta.isPrebuilt"
Assert-StagingContractCondition ($deploySrc.Contains("Assert-SamAttStagingResultContract") -and $upgSafeSrc.Contains("Assert-SamAttStagingResultContract")) "Deploy_Sam_Att.ps1 and Upgrade_Production_Safe.ps1 must enforce Assert-SamAttStagingResultContract"
Write-Host "[PASS] Static AST, 7-bit ASCII, UTF-8 no-BOM, and consumer parity checks succeeded." -ForegroundColor Green

$validCommit = "1111111111111111111111111111111111111111"
$validSha256 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

for ($iter = 1; $iter -le $Iterations; $iter++) {
    Write-Host ("--- [Contract Matrix Iteration {0}/{1}] ---" -f $iter, $Iterations) -ForegroundColor Cyan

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
    # 1. Missing packageMode
    $m1 = New-ValidStagingResultMap
    $m1.Remove("packageMode")
    $n1 = ConvertThrough-Ps51Json -PayloadObject $m1
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-01-MissingPackageMode" -ExpectedPattern "STAGING_CONTRACT_MISSING_FIELD" -Action {
        Assert-SamAttStagingResultContract -StageResult $n1 -Context "SC-NEG-01"
    }

    # 2. Missing prebuiltVerified
    $m2 = New-ValidStagingResultMap
    $m2.Remove("prebuiltVerified")
    $n2 = ConvertThrough-Ps51Json -PayloadObject $m2
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-02-MissingPrebuiltVerified" -ExpectedPattern "STAGING_CONTRACT_MISSING_FIELD" -Action {
        Assert-SamAttStagingResultContract -StageResult $n2 -Context "SC-NEG-02"
    }

    # 3. Missing selfContained
    $m3 = New-ValidStagingResultMap
    $m3.Remove("selfContained")
    $n3 = ConvertThrough-Ps51Json -PayloadObject $m3
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-03-MissingSelfContained" -ExpectedPattern "STAGING_CONTRACT_MISSING_FIELD" -Action {
        Assert-SamAttStagingResultContract -StageResult $n3 -Context "SC-NEG-03"
    }

    # 4. Null boolean fields
    $m4 = New-ValidStagingResultMap
    $m4["prebuiltVerified"] = $null
    $n4 = ConvertThrough-Ps51Json -PayloadObject $m4
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-04-NullBooleanField" -ExpectedPattern "STAGING_CONTRACT_INVALID_BOOL_TYPE" -Action {
        Assert-SamAttStagingResultContract -StageResult $n4 -Context "SC-NEG-04"
    }

    # 5. Incorrect field types (string "true" and integer 1 instead of JSON boolean)
    $m5a = New-ValidStagingResultMap
    $m5a["prebuiltVerified"] = "true"
    $n5a = ConvertThrough-Ps51Json -PayloadObject $m5a
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-05a-StringBooleanType" -ExpectedPattern "STAGING_CONTRACT_INVALID_BOOL_TYPE" -Action {
        Assert-SamAttStagingResultContract -StageResult $n5a -Context "SC-NEG-05a"
    }
    $m5b = New-ValidStagingResultMap
    $m5b["selfContained"] = 1
    $n5b = ConvertThrough-Ps51Json -PayloadObject $m5b
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-05b-IntBooleanType" -ExpectedPattern "STAGING_CONTRACT_INVALID_BOOL_TYPE" -Action {
        Assert-SamAttStagingResultContract -StageResult $n5b -Context "SC-NEG-05b"
    }

    # 6. Contradictory classification fields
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

    # 7. Unknown packageMode
    $n7 = ConvertThrough-Ps51Json -PayloadObject (New-ValidStagingResultMap -PackageMode "UNTRUSTED_CUSTOM_BUNDLE" -PrebuiltVerified $true -SelfContained $true)
    Invoke-StagingContractExpectFail -CaseId "SC-NEG-07-UnknownPackageMode" -ExpectedPattern "STAGING_CONTRACT_UNKNOWN_PACKAGE_MODE" -Action {
        Assert-SamAttStagingResultContract -StageResult $n7 -Context "SC-NEG-07"
    }

    # 8. Invalid integrity verification (ok=false, builtAsSystem=true, bad sha256)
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

    # 9. Invalid provenance / scanner / metadataVerificationMode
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

    # 10. Stale / mismatched result JSON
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

    try {
        $extractDir = Join-Path $subsetRoot "pkg"
        [System.IO.Compression.ZipFile]::ExtractToDirectory($resolvedZip, $extractDir)
        $zipSha = (Get-FileHash -LiteralPath $resolvedZip -Algorithm SHA256).Hash.ToLowerInvariant()
        $relMan = ([System.IO.File]::ReadAllText((Join-Path $extractDir "release-manifest.json"), $utf8NoBom)) | ConvertFrom-Json
        $commitSha = ([string]$relMan.commitSha).Trim().ToLowerInvariant()
        $privNode = Join-Path $extractDir "Runtime\Node\node.exe"
        Assert-StagingContractCondition (Test-Path -LiteralPath $privNode -PathType Leaf) "Targeted LIVE-12: Missing private Runtime\Node\node.exe in '$extractDir'"

        $samRoot = Join-Path $subsetRoot "Sam_Att"
        $depDir  = Join-Path $subsetRoot "Deployments"
        $cfgDir  = Join-Path $samRoot "Config"
        $dataDir = Join-Path $samRoot "Data"
        New-Item -ItemType Directory -Path $samRoot, $depDir, $cfgDir, $dataDir, (Join-Path $samRoot "Certs"), (Join-Path $samRoot "App") -Force | Out-Null

        $sqlitePath = (Join-Path $dataDir "targeted_live12.sqlite").Replace('\', '/')
        $envFile = Join-Path $cfgDir ".env"
        $envBody = @(
            "NODE_ENV=development",
            "SAM_ATT_DB_ENGINE=sqlite_sandbox",
            "SAM_ATT_DATA_MODE=DEMO",
            "SAM_ATT_SQLITE_PATH=$sqlitePath",
            'JWT_SECRET="targeted_live12_ephemeral_secret_32bytes_ok"',
            'SAM_ATT_DB_PASSWORD="TargetedLive12#Secret"'
        ) -join "`r`n"
        [System.IO.File]::WriteAllText($envFile, ($envBody + "`r`n"), $utf8NoBom)
        $preEnvSha = (Get-FileHash -LiteralPath $envFile -Algorithm SHA256).Hash.ToLowerInvariant()

        $tsxUri = ConvertTo-SamAttNodeFileUri -Path (Join-Path $extractDir "node_modules\tsx\dist\loader.mjs")
        $migRes = Invoke-SamAttNativeCommand -Executable $privNode -Arguments @("--import", $tsxUri, (Join-Path $extractDir "backend\src\database\cli-migrate.ts")) -WorkingDirectory $extractDir -IsolateSamAttEnvironment -EnvironmentOverrides @{ SAM_ATT_ENV_PATH = $envFile } -FailureCode "TARGETED_LIVE12_MIGRATE_INIT"
        Assert-StagingContractCondition ($migRes.ExitCode -eq 0) "Targeted LIVE-12 DB init failed"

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

        $stageResPath = Join-Path $subsetRoot "targeted_stage_result.json"
        $stageLogPath = Join-Path $subsetRoot "targeted_stage.log"
        $stageRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", (Join-Path $extractDir "scripts\Stage_Build_Sam_Att.ps1"),
            "-SamAttRoot", $samRoot,
            "-DeploymentsDir", $depDir,
            "-ApprovedReleasesPath", $policyPath,
            "-ApprovedReleaseId", "rel-targeted-live12",
            "-TargetCommit", $commitSha,
            "-SourceArchivePath", $resolvedZip,
            "-NodeExecutablePath", $privNode,
            "-LogFilePath", $stageLogPath,
            "-ResultJsonPath", $stageResPath
        ) -WorkingDirectory $extractDir -FailureCode "TARGETED_LIVE12_STAGE"

        $stageObj = ([System.IO.File]::ReadAllText($stageResPath, $utf8NoBom)) | ConvertFrom-Json
        $diagObj = Get-SamAttStagingResultDiagnostics -StageResult $stageObj -ExitCode $stageRes.ExitCode -ResultJsonPath $stageResPath
        Write-Host ("[DIAG] Targeted LIVE-12: {0}" -f $diagObj.FormattedSummary) -ForegroundColor DarkCyan
        [void](Assert-SamAttStagingResultContract -StageResult $stageObj -ExpectedPackageMode "VERIFIED_SELF_CONTAINED" -ExpectedCommitSha $commitSha -ExpectedArtifactSha256 $zipSha -RequireProvenanceVerified -RequireScannerManifestVerified -RequireExistingDirectories -Context "Targeted-LIVE-12" -FailureCode "TARGETED_LIVE12_CONTRACT_FAILED")

        $logTxt = [System.IO.File]::ReadAllText($stageLogPath, $utf8NoBom)
        Assert-StagingContractCondition ($logTxt.Contains("[Stage 3/6] Verified Prebuilt Path B")) "Targeted LIVE-12 must run Verified Prebuilt Path B"
        Assert-StagingContractCondition (-not $logTxt.Contains("[Stage 4c/6] Running Production Vite Build")) "Targeted LIVE-12 must NOT run source vite build"
        $postEnvSha = (Get-FileHash -LiteralPath $envFile -Algorithm SHA256).Hash.ToLowerInvariant()
        Assert-StagingContractCondition ($postEnvSha -eq $preEnvSha) "Targeted LIVE-12 must leave Config\.env untouched"
        Write-Host "[PASS] Targeted LIVE-12 prebuilt staging subset passed." -ForegroundColor Green
    } finally {
        if (Test-Path -LiteralPath $subsetRoot) {
            Remove-Item -LiteralPath $subsetRoot -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

Write-Host "=== ALL STAGING RESULT JSON CONTRACT & TARGETED ACCEPTANCE CHECKS PASSED ===" -ForegroundColor Green
exit 0
