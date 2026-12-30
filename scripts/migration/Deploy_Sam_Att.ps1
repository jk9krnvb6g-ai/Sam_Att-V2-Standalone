<#
.SYNOPSIS
    Sam_Att V2 Standalone - Canonical Production Safe Deployment & Activation Script (Deploy_Sam_Att.ps1)
.DESCRIPTION
    Implements SAM-DEV V1.2 P0-01 through P0-07:
    - Never relies on .git inside Active D:\WebApps\Sam_Att\App.
    - Separates unprivileged Staging/Build (scripts\Stage_Build_Sam_Att.ps1) from privileged Activation (-ActivateOnly).
    - Refuses running Staging/Build as NT AUTHORITY\SYSTEM (S-1-5-18).
    - During -ActivateOnly (Worker mode), NEVER runs package-manager or build commands.
    - Uses trusted verifier runtime ONLY (never unverified candidate staging code) to verify staged-verification.json.
    - Uses strictly root-scoped Robocopy exclusions so nested backend\src\config\ is always preserved.
    - Creates a pre-activation SHA-256 snapshot via Backup_Sam_Att.ps1 before stopping service.
    - Preserves and SHA-256 verifies Config\.env and Certs\server.crt / server.key.
    - Restarts ONLY SamAttV2Standalone and runs strict HealthCheck_Sam_Att.ps1 -ExpectedVersion -ExpectedCommit.
    - Automatically executes Rollback_Sam_Att.ps1 if activation or health check fails.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [string]$BackupRootDir = "D:\Backups\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$Branch = "main",
    [string]$TargetCommit = "",
    [Alias("ReleaseId")]
    [string]$ApprovedReleaseId = "",
    [string]$ApprovedReleasesPath = "",
    [string]$StagedReleaseDir = "",
    [Alias("ArtifactArchivePath")]
    [string]$SourceArchivePath = "",
    [string]$SourceDirectory = "",
    [string]$RepositoryUrl = "",
    [string]$HostName = "10.2.0.23",
    [int]$HttpsPort = 4101,
    [string]$NodeExecutablePath = "",
    [string]$LockFilePath = "",
    [string]$ParentLockId = "",
    [string]$LogFilePath = "",
    [string]$AncestryProofPath = "",
    [switch]$ActivateOnly,
    [switch]$ForceNpmInstall,
    [switch]$SkipGitPull,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

function Test-IsSystemIdentity {
    try {
        $id = [System.Security.Principal.WindowsIdentity]::GetCurrent()
        if ($null -ne $id) {
            if ($null -ne $id.User -and $id.User.Value -eq "S-1-5-18") {
                return $true
            }
            if ($id.Name -match '(?i)^NT AUTHORITY\\SYSTEM$') {
                return $true
            }
        }
    } catch {}
    if ($env:USERNAME -match '(?i)^SYSTEM$' -or $env:USER -match '(?i)^SYSTEM$') {
        return $true
    }
    return $false
}

function Assert-NoReparsePoint {
    param(
        [AllowEmptyString()][AllowNull()][string]$TargetPath = "",
        [string]$FailureCode = "SYMLINK_OR_JUNCTION_FORBIDDEN"
    )
    if ([string]::IsNullOrWhiteSpace($TargetPath)) { return }
    $current = [System.IO.Path]::GetFullPath($TargetPath)
    while (-not [string]::IsNullOrWhiteSpace($current)) {
        if (Test-Path -LiteralPath $current) {
            $item = Get-Item -LiteralPath $current -Force
            if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw "${FailureCode}: Path '$current' is a symbolic link or junction."
            }
        }
        $parent = Split-Path -Parent $current
        if ($parent -eq $current) { break }
        $current = $parent
    }
}

function Get-FileSha256OrNull {
    param([string]$FilePath)
    if (-not [string]::IsNullOrWhiteSpace($FilePath) -and (Test-Path -LiteralPath $FilePath -PathType Leaf)) {
        Assert-NoReparsePoint -TargetPath $FilePath
        return (Get-FileHash -LiteralPath $FilePath -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    return $null
}

$callerLeaf = Split-Path -Leaf $PSScriptRoot
$callerParent = Split-Path -Parent $PSScriptRoot
$callerParentLeaf = if (-not [string]::IsNullOrWhiteSpace($callerParent)) { Split-Path -Leaf $callerParent } else { "" }

if ($callerLeaf -ieq "migration" -and $callerParentLeaf -ieq "scripts") {
    $scriptsDir = $callerParent
    $toolkitRoot = Split-Path -Parent $scriptsDir
    $migrationDir = $PSScriptRoot
    $toolkitHasScriptsDir = $true
} elseif ($callerLeaf -ieq "scripts") {
    $scriptsDir = $PSScriptRoot
    $toolkitRoot = $callerParent
    $migrationDir = Join-Path $scriptsDir "migration"
    $toolkitHasScriptsDir = $true
} elseif ($callerLeaf -ieq "worker") {
    $scriptsDir = Join-Path $PSScriptRoot "scripts"
    $toolkitRoot = $callerParent
    $migrationDir = $PSScriptRoot
    $toolkitHasScriptsDir = Test-Path -LiteralPath $scriptsDir -PathType Container
} else {
    $toolkitRoot = $PSScriptRoot
    $scriptsDir = Join-Path $PSScriptRoot "scripts"
    $migrationDir = if (Test-Path -LiteralPath (Join-Path $scriptsDir "migration") -PathType Container) { Join-Path $scriptsDir "migration" } else { $PSScriptRoot }
    $toolkitHasScriptsDir = Test-Path -LiteralPath (Join-Path $PSScriptRoot "scripts") -PathType Container
}

$bootstrapHelper = Join-Path $scriptsDir "BootstrapRuntime.ps1"
if ((-not (Test-Path -LiteralPath $bootstrapHelper -PathType Leaf)) -and (-not $toolkitHasScriptsDir)) {
    $bootstrapHelper = Join-Path $PSScriptRoot "BootstrapRuntime.ps1"
    if (-not (Test-Path -LiteralPath $bootstrapHelper -PathType Leaf)) {
        $bootstrapHelper = Join-Path (Join-Path $SamAttRoot "App") "scripts\BootstrapRuntime.ps1"
    }
}
if (-not (Test-Path -LiteralPath $bootstrapHelper -PathType Leaf)) {
    throw "BOOTSTRAP_HELPER_MISSING: Could not find scripts\BootstrapRuntime.ps1"
}
. $bootstrapHelper

if ($null -eq (Get-Command -Name "Assert-SamAttMandatoryFunctionsLoaded" -CommandType Function -ErrorAction SilentlyContinue)) {
    throw "MANDATORY_DEPENDENCY_MISSING: scripts\BootstrapRuntime.ps1 failed to define Assert-SamAttMandatoryFunctionsLoaded."
}
[void](Assert-SamAttMandatoryFunctionsLoaded -Context "Deploy_Sam_Att.ps1" -FunctionNames @(
    "Assert-SamAttCoHostedIsolation",
    "Assert-SamAttPathNoReparsePointHierarchy",
    "Resolve-SamAttWindowsServiceAccount",
    "Resolve-SamAttPrincipalSecurityIdentifier",
    "Test-SamAttServiceIdentityIsolation",
    "Test-SamAttDirectoryAccessRulesCompliant",
    "Test-SamAttServiceIdentityLockProbe",
    "Initialize-SamAttScannerStateDirectory",
    "Assert-SamAttStateDirectoryResultContract",
    "Assert-SamAttScannerOperationsQuiescent",
    "Assert-SamAttScannerTimeCliIntegrity",
    "Assert-SamAttSnapshotParity",
    "Resolve-SamAttNodeRuntime",
    "Write-SamAttNodeRuntimeSummary",
    "Resolve-SamAttTrustedVerifierRuntime",
    "Invoke-SamAttCliStage",
    "Invoke-SamAttForwardAncestryCheck",
    "Assert-SamAttRequiredFilesComplete",
    "Assert-SamAttNoForbiddenRepoArtifacts",
    "Get-SamAttStagingResultDiagnostics",
    "Assert-SamAttStagingResultContract",
    "Get-SamAttLiveServiceSnapshot",
    "Assert-SamAttLiveServiceUnchanged",
    "Invoke-SamAttRobocopyMirror",
    "Invoke-SamAttNativeCommand"
))
[void](Assert-SamAttCoHostedIsolation -CandidatePath $SamAttRoot -ServiceName $ServiceName -HttpsPort $HttpsPort)

$AppDir      = Join-Path $SamAttRoot "App"
$ConfigDir   = Join-Path $SamAttRoot "Config"
$CertsDir    = Join-Path $SamAttRoot "Certs"
$LogsDir     = Join-Path $SamAttRoot "Logs"
$EnvFile     = Join-Path $ConfigDir ".env"
$CertFile    = Join-Path $CertsDir "server.crt"
$KeyFile     = Join-Path $CertsDir "server.key"
$StagingRoot = Join-Path $DeploymentsDir "staging"
$LogsRootDir = Join-Path $DeploymentsDir "logs"

if ([string]::IsNullOrWhiteSpace($LockFilePath)) {
    $LockFilePath = Join-Path $DeploymentsDir "lifecycle.lock"
}
if ([string]::IsNullOrWhiteSpace($ApprovedReleasesPath)) {
    $prodPolicy = Join-Path $DeploymentsDir "approved-releases.json"
    if (Test-Path -LiteralPath $prodPolicy) {
        $ApprovedReleasesPath = $prodPolicy
    } else {
        $ApprovedReleasesPath = Join-Path $AppDir "approved-releases.json"
    }
}
if ([string]::IsNullOrWhiteSpace($LogFilePath)) {
    $logStamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd_HHmmss")
    $LogFilePath = Join-Path $LogsRootDir "deploy_${logStamp}_$PID.log"
}

$isDryRunMode = ($DryRun -or $WhatIfPreference)

foreach ($candidateRef in @($TargetCommit, $ApprovedReleaseId)) {
    if (-not [string]::IsNullOrWhiteSpace($candidateRef)) {
        $trimmedRef = $candidateRef.Trim()
        if ($trimmedRef -match '^(?i)(main|master|latest|head|origin/main|origin/master|prod|production|develop|dev)$') {
            throw "FLOATING_REF_FORBIDDEN: SAM-DEV V1.3 strictly prohibits deploying from floating reference '$trimmedRef'. Specify an exact 40-character approved Git commit SHA."
        }
    }
}

if (-not [string]::IsNullOrWhiteSpace($TargetCommit)) {
    if ($TargetCommit.Trim() -notmatch '^[a-fA-F0-9]{40}$') {
        throw "INVALID_TARGET_COMMIT: -TargetCommit must be a 40-character hexadecimal Git SHA."
    }
    $TargetCommit = $TargetCommit.Trim().ToLowerInvariant()
}

if ($isDryRunMode) {
    if (-not (Test-SamAttJsonStdoutSuppressed)) {
        Write-Host "[DRY-RUN] Would acquire shared lifecycle lock ($LockFilePath), verify isolated staging ($StagingRoot), snapshot $AppDir to $BackupRootDir, activate verified release preserving Config\.env and Certs, verify release-manifest.json commit, restart $ServiceName, and run strict HealthCheck on https://${HostName}:${HttpsPort}." -ForegroundColor Yellow
    }
    exit 0
}

if ((Test-IsSystemIdentity) -and (-not $ActivateOnly)) {
    throw "BUILD_AS_SYSTEM_FORBIDDEN: Deploy_Sam_Att.ps1 running under NT AUTHORITY\SYSTEM must pass -ActivateOnly with a pre-staged directory."
}

$nodeRuntime     = Resolve-SamAttNodeRuntime -ExplicitPath $NodeExecutablePath
$resolvedNodeExe = $nodeRuntime.NodeExe
$resolvedNodeDir = $nodeRuntime.NodeDir
$env:NODE_EXECUTABLE_PATH = $resolvedNodeExe
if (-not [string]::IsNullOrWhiteSpace($resolvedNodeDir) -and (Test-Path -LiteralPath $resolvedNodeDir)) {
    $env:PATH = "${resolvedNodeDir};$($env:PATH)"
}
Write-SamAttNodeRuntimeSummary -NodeRuntime $nodeRuntime -Context "Deploy" -LogFilePath $LogFilePath

Assert-NoReparsePoint -TargetPath $DeploymentsDir
Assert-NoReparsePoint -TargetPath $AppDir
Assert-NoReparsePoint -TargetPath $ConfigDir
Assert-NoReparsePoint -TargetPath $CertsDir
Assert-NoReparsePoint -TargetPath $ApprovedReleasesPath

if (-not (Test-Path -LiteralPath $AppDir)) {
    throw "APP_DIR_NOT_FOUND: $AppDir does not exist. Run Install_Sam_Att.ps1 first."
}
if (-not (Test-Path -LiteralPath $ApprovedReleasesPath)) {
    throw "POLICY_MISSING: Approved release policy '$ApprovedReleasesPath' not found."
}

# $toolkitRoot, $scriptsDir, and $migrationDir are already resolved by layout above.

$tempResultFiles = New-Object System.Collections.Generic.List[string]

try {
    # Phase A: If not -ActivateOnly and no -StagedReleaseDir supplied, delegate build/test/preflight to unprivileged Stage_Build_Sam_Att.ps1 OUTSIDE AppDir
    if ([string]::IsNullOrWhiteSpace($StagedReleaseDir)) {
        if ($ActivateOnly) {
            throw "STAGED_RELEASE_DIR_REQUIRED: -ActivateOnly requires -StagedReleaseDir."
        }
        if ([string]::IsNullOrWhiteSpace($ApprovedReleaseId)) {
            $pol = Get-Content -LiteralPath $ApprovedReleasesPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($pol.autoUpdate -eq $true) {
                throw "POLICY_AUTO_UPDATE_FORBIDDEN: approved-releases.json must keep autoUpdate=false."
            }
            $approvedEntries = @($pol.approvedReleases)
            if ($approvedEntries.Count -eq 0) {
                throw "NO_APPROVED_RELEASES_CONFIGURED: '$ApprovedReleasesPath' contains no approved releases. Register an approved immutable release before running Update.ps1."
            }

            if (-not [string]::IsNullOrWhiteSpace($TargetCommit)) {
                $matched = $approvedEntries | Where-Object { ([string]$_.commitSha).Trim().ToLowerInvariant() -eq $TargetCommit } | Select-Object -First 1
                if ($null -eq $matched) {
                    throw "RELEASE_NOT_APPROVED: No approved release in '$ApprovedReleasesPath' matches commit '$TargetCommit'."
                }
                $ApprovedReleaseId = [string]$matched.id
            } else {
                # One-command Update.ps1 default: prefer release matching toolkit manifest/HEAD if approved; otherwise select latest approved immutable entry by publishedAt
                $selectedEntry = $null
                $toolkitManifestPath = Join-Path $toolkitRoot "release-manifest.json"
                if (Test-Path -LiteralPath $toolkitManifestPath -PathType Leaf) {
                    try {
                        $tkManifest = Get-Content -LiteralPath $toolkitManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
                        if ($tkManifest.commitSha -and $tkManifest.commitSha -match '^[a-fA-F0-9]{40}$') {
                            $tkCommit = ([string]$tkManifest.commitSha).Trim().ToLowerInvariant()
                            $selectedEntry = $approvedEntries | Where-Object { ([string]$_.commitSha).Trim().ToLowerInvariant() -eq $tkCommit } | Select-Object -First 1
                        }
                    } catch {}
                }
                if ($null -eq $selectedEntry) {
                    $selectedEntry = $approvedEntries | Sort-Object {
                        $dt = [DateTimeOffset]::MinValue
                        if ([DateTimeOffset]::TryParse([string]$_.publishedAt, [ref]$dt)) { $dt } else { [DateTimeOffset]::MinValue }
                    } -Descending | Select-Object -First 1
                }
                if ($null -eq $selectedEntry) {
                    throw "NO_APPROVED_RELEASES_CONFIGURED: Could not select an approved release from '$ApprovedReleasesPath'."
                }
                $ApprovedReleaseId = [string]$selectedEntry.id
                Write-SamAttDeployLog -Message "Auto-selected latest approved immutable release '$ApprovedReleaseId' (Commit=$($selectedEntry.commitSha)) from '$ApprovedReleasesPath'." -LogFilePath $LogFilePath -Level "INFO"
            }
        }

        if (-not [string]::IsNullOrWhiteSpace($ApprovedReleaseId) -and (Test-Path -LiteralPath $ApprovedReleasesPath -PathType Leaf)) {
            $polCheck = Get-Content -LiteralPath $ApprovedReleasesPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $matchedPol = @($polCheck.approvedReleases) | Where-Object { ([string]$_.id) -eq $ApprovedReleaseId } | Select-Object -First 1
            if ($null -ne $matchedPol) {
                if ($null -ne $matchedPol.PSObject.Properties["releaseCapability"] -and [string]$matchedPol.releaseCapability -eq "LEGACY_PRE_SCANNER_TIME") {
                    throw "DOWNGRADE_NOT_ALLOWED: Approved release '$ApprovedReleaseId' is marked LEGACY_PRE_SCANNER_TIME. Forward deployment refuses downgrades; use Rollback_Sam_Att.ps1 instead."
                }
                $polCommit = if ($null -ne $matchedPol.PSObject.Properties["commitSha"]) { ([string]$matchedPol.commitSha).Trim().ToLowerInvariant() } else { "" }
                $earlyVerifier = Resolve-SamAttTrustedVerifierRuntime -SamAttRoot $SamAttRoot -DeploymentsDir $DeploymentsDir -ToolkitRoot $toolkitRoot
                if ($null -ne $earlyVerifier -and $polCommit -match '^[a-f0-9]{40}$') {
                    [void](Invoke-SamAttForwardAncestryCheck `
                        -NodeExe $resolvedNodeExe `
                        -VerifierRuntime $earlyVerifier `
                        -ApprovedReleasesPath $ApprovedReleasesPath `
                        -AppDir $AppDir `
                        -ApprovedReleaseId $ApprovedReleaseId `
                        -TargetCommit $polCommit `
                        -EnvFilePath $EnvFile `
                        -ProofFilePath $AncestryProofPath `
                        -LogFilePath $LogFilePath)
                }
            }
        }

        $stageScript = Join-Path $scriptsDir "Stage_Build_Sam_Att.ps1"
        if (-not (Test-Path -LiteralPath $stageScript -PathType Leaf)) {
            $stageScript = Join-Path $AppDir "scripts\Stage_Build_Sam_Att.ps1"
        }
        if (-not (Test-Path -LiteralPath $stageScript -PathType Leaf)) {
            throw "STAGE_SCRIPT_MISSING: Could not find scripts\Stage_Build_Sam_Att.ps1"
        }

        $stageResultJson = Join-Path $LogsRootDir ("stage_result_{0}_{1}.json" -f (Get-Date).ToUniversalTime().ToString("yyyyMMddHHmmssfff"), $PID)
        [void]$tempResultFiles.Add($stageResultJson)

        $stageArgs = @{
            SamAttRoot           = $SamAttRoot
            DeploymentsDir       = $DeploymentsDir
            ApprovedReleasesPath = $ApprovedReleasesPath
            ApprovedReleaseId    = $ApprovedReleaseId
            Branch               = $Branch
            NodeExecutablePath   = $resolvedNodeExe
            LogFilePath          = $LogFilePath
            ResultJsonPath       = $stageResultJson
        }
        if (-not [string]::IsNullOrWhiteSpace($TargetCommit)) { $stageArgs["TargetCommit"] = $TargetCommit }
        if (-not [string]::IsNullOrWhiteSpace($SourceArchivePath)) { $stageArgs["SourceArchivePath"] = $SourceArchivePath }
        if (-not [string]::IsNullOrWhiteSpace($SourceDirectory)) { $stageArgs["SourceDirectory"] = $SourceDirectory }
        if (-not [string]::IsNullOrWhiteSpace($RepositoryUrl)) { $stageArgs["RepositoryUrl"] = $RepositoryUrl }
        if (-not [string]::IsNullOrWhiteSpace($AncestryProofPath)) { $stageArgs["AncestryProofPath"] = $AncestryProofPath }

        & $stageScript @stageArgs
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $stageResultJson -PathType Leaf)) {
            throw "ISOLATED_STAGING_FAILED: Staging failed before touching Active App or Service (ExitCode=$LASTEXITCODE). See log: $LogFilePath"
        }
        $stageMeta = (Get-Content -LiteralPath $stageResultJson -Raw -Encoding UTF8) | ConvertFrom-Json
        if ($null -ne (Get-Command -Name "Assert-SamAttStagingResultContract" -CommandType Function -ErrorAction SilentlyContinue)) {
            [void](Assert-SamAttStagingResultContract `
                -StageResult $stageMeta `
                -ExpectedCommitSha $TargetCommit `
                -RequireExistingDirectories `
                -Context "Deploy_Sam_Att" `
                -FailureCode "STAGING_RESULT_CONTRACT_INVALID")
        } else {
            throw "UNSUPPORTED_BOOTSTRAP_RUNTIME: Loaded BootstrapRuntime.ps1 lacks mandatory Assert-SamAttStagingResultContract (zero-downgrade policy)."
        }
        $StagedReleaseDir = [string]$stageMeta.stagedReleaseDir
    }

    # Phase B: Verify Staged Release confinement & integrity via TRUSTED verifier runtime BEFORE acquiring lock / stopping service
    if (-not (Test-Path -LiteralPath $StagingRoot)) {
        throw "STAGING_ROOT_MISSING: '$StagingRoot' does not exist."
    }
    $canonicalStagingRoot = [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $StagingRoot -Force).FullName).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    $canonicalStagedDir   = [System.IO.Path]::GetFullPath($StagedReleaseDir)
    if (-not $canonicalStagedDir.StartsWith($canonicalStagingRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "PATH_TRAVERSAL_BLOCKED: StagedReleaseDir '$canonicalStagedDir' is outside StagingRoot '$canonicalStagingRoot'."
    }
    Assert-NoReparsePoint -TargetPath $canonicalStagedDir

    $verifierRuntime = Resolve-SamAttTrustedVerifierRuntime -SamAttRoot $SamAttRoot -DeploymentsDir $DeploymentsDir -ToolkitRoot $toolkitRoot -PreferWorkerFirst:$ActivateOnly
    if ($null -eq $verifierRuntime) {
        throw "TRUSTED_VERIFIER_RUNTIME_MISSING: Could not locate a complete trusted verifier runtime (worker\verifier, bootstrap\runtime, toolkit, or AppDir). Candidate staging code is never executed as verifier."
    }

    Write-SamAttDeployLog -Message "[1/6] Verifying staged release integrity before stopping service (Verifier=$($verifierRuntime.RuntimeDir))..." -LogFilePath $LogFilePath -Level "STEP"
    $verifyArgs = @("verify-staged", "--policy", $ApprovedReleasesPath, "--staged-dir", $canonicalStagedDir)
    if (-not [string]::IsNullOrWhiteSpace($ApprovedReleaseId)) {
        $verifyArgs += @("--release-id", $ApprovedReleaseId)
    }
    $verifyRaw = Invoke-SamAttCliStage -NodeExe $resolvedNodeExe -VerifierRuntime $verifierRuntime -CliArgs $verifyArgs -LogFilePath $LogFilePath -FailureCode "STAGED_VERIFICATION_FAILED"
    $verifyMeta        = $verifyRaw | ConvertFrom-Json
    $verifiedAppDir    = [string]$verifyMeta.stagedAppDir
    $verifiedCommit    = ([string]$verifyMeta.commitSha).Trim().ToLowerInvariant()
    $verifiedVersion   = [string]$verifyMeta.version
    $verifiedReleaseId = [string]$verifyMeta.approvedReleaseId
    if (-not [string]::IsNullOrWhiteSpace($TargetCommit) -and $verifiedCommit -ne $TargetCommit) {
        throw "COMMIT_MISMATCH: Verified staged commit '$verifiedCommit' != expected '$TargetCommit'."
    }
    if ((Test-Path -LiteralPath $ApprovedReleasesPath -PathType Leaf) -and -not [string]::IsNullOrWhiteSpace($verifiedReleaseId)) {
        $polObjB = Get-Content -LiteralPath $ApprovedReleasesPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $polEntryB = @($polObjB.approvedReleases) | Where-Object { ([string]$_.id) -eq $verifiedReleaseId } | Select-Object -First 1
        if ($null -ne $polEntryB -and $null -ne $polEntryB.PSObject.Properties["releaseCapability"] -and [string]$polEntryB.releaseCapability -eq "LEGACY_PRE_SCANNER_TIME") {
            throw "DOWNGRADE_NOT_ALLOWED: Verified release '$verifiedReleaseId' is LEGACY_PRE_SCANNER_TIME. Forward deployment refuses downgrades; use Rollback_Sam_Att.ps1 instead."
        }
    }
    # P0-03 Final Activation Boundary: Re-verify fail-closed forward-only commit ancestry BEFORE stopping service or touching Active App
    Write-SamAttDeployLog -Message "[1b/6] Verifying fail-closed forward-only commit ancestry at Final Activation boundary..." -LogFilePath $LogFilePath -Level "STEP"
    $activationAncestryObj = Invoke-SamAttForwardAncestryCheck `
        -NodeExe $resolvedNodeExe `
        -VerifierRuntime $verifierRuntime `
        -ApprovedReleasesPath $ApprovedReleasesPath `
        -AppDir $AppDir `
        -ApprovedReleaseId $verifiedReleaseId `
        -TargetCommit $verifiedCommit `
        -EnvFilePath $EnvFile `
        -ProofFilePath $AncestryProofPath `
        -StagedDirPath $canonicalStagedDir `
        -LogFilePath $LogFilePath
    Write-SamAttDeployLog -Message "Final Activation ancestry verified: relation=$($activationAncestryObj.relation) method=$($activationAncestryObj.method) initialInstall=$($activationAncestryObj.initialInstall)" -LogFilePath $LogFilePath -Level "INFO"
    Assert-SamAttRequiredFilesComplete -RootDir $verifiedAppDir -RequireDist -PackageMode AUTO -FailureCode "REQUIRED_SOURCE_FILE_MISSING"
    Assert-SamAttNoForbiddenRepoArtifacts -RootDir $verifiedAppDir -FailureCode "FORBIDDEN_CI_ARTIFACT_IN_STAGING"
    $verifiedRelManPath = Join-Path $verifiedAppDir "release-manifest.json"
    if (Test-Path -LiteralPath $verifiedRelManPath -PathType Leaf) {
        $verifiedRelMan = (Get-Content -LiteralPath $verifiedRelManPath -Raw -Encoding UTF8) | ConvertFrom-Json
        if ($null -ne $verifiedRelMan -and $null -ne $verifiedRelMan.PSObject.Properties["prebuilt"] -and ($verifiedRelMan.prebuilt -eq $true)) {
            $isScRel = ($null -ne $verifiedRelMan.PSObject.Properties["selfContained"] -and ($verifiedRelMan.selfContained -eq $true))
            [void](Assert-SamAttFileIntegrityManifestValid -RootDir $verifiedAppDir -RequireSelfContainedEntries:$isScRel -FailureCode "INVALID_INTEGRITY_MANIFEST")
        }
    }

    $lifecycleLockModule = Join-Path $scriptsDir "LifecycleLock.ps1"
    if ((-not (Test-Path -LiteralPath $lifecycleLockModule -PathType Leaf)) -and (-not $toolkitHasScriptsDir)) {
        $lifecycleLockModule = Join-Path $AppDir "scripts\LifecycleLock.ps1"
    }
    if (-not (Test-Path -LiteralPath $lifecycleLockModule -PathType Leaf)) {
        throw "LIFECYCLE_LOCK_ENGINE_MISSING: Could not find scripts\LifecycleLock.ps1"
    }
    . $lifecycleLockModule
    [void](Assert-SamAttMandatoryFunctionsLoaded -Context "Deploy_Sam_Att.ps1 (Lock)" -FunctionNames @(
        "Acquire-AtomicLifecycleLock",
        "Release-AtomicLifecycleLock"
    ))

    $lockHandle = Acquire-AtomicLifecycleLock -Path $LockFilePath -Operation "DEPLOY" -InheritedLockId $ParentLockId
    $fullSnapshotDir = $null
    $serviceStoppedForActivation = $false

    try {
        # Capture SHA-256 fingerprints of Config\.env and Certs BEFORE activation
        $preEnvSha  = Get-FileSha256OrNull -FilePath $EnvFile
        $preCertSha = Get-FileSha256OrNull -FilePath $CertFile
        $preKeySha  = Get-FileSha256OrNull -FilePath $KeyFile

        # Step 2: Pre-Activation Application Snapshot via Backup_Sam_Att.ps1
        Write-SamAttDeployLog -Message "[2/6] Creating Pre-Activation Application Snapshot with SHA-256 Manifest..." -LogFilePath $LogFilePath -Level "STEP"
        $backupScript = Join-Path $migrationDir "Backup_Sam_Att.ps1"
        if (-not (Test-Path -LiteralPath $backupScript -PathType Leaf)) {
            $backupScript = Join-Path $AppDir "scripts\migration\Backup_Sam_Att.ps1"
        }
        if (-not (Test-Path -LiteralPath $backupScript -PathType Leaf)) {
            $backupScript = Join-Path $AppDir "Backup_Sam_Att.ps1"
        }
        if (-not (Test-Path -LiteralPath $backupScript -PathType Leaf)) {
            throw "BACKUP_SCRIPT_MISSING: Could not find Backup_Sam_Att.ps1"
        }
        $backupResultJson = Join-Path $LogsRootDir ("backup_result_{0}_{1}.json" -f (Get-Date).ToUniversalTime().ToString("yyyyMMddHHmmssfff"), $PID)
        [void]$tempResultFiles.Add($backupResultJson)
        & $backupScript -SamAttRoot $SamAttRoot -BackupRootDir $BackupRootDir -DeploymentsDir $DeploymentsDir -LockFilePath $LockFilePath -ParentLockId $lockHandle.lockId -ResultJsonPath $backupResultJson
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $backupResultJson -PathType Leaf)) {
            throw "PRE_DEPLOY_BACKUP_FAILED: Failed to create application snapshot before activation."
        }
        $backupMeta = (Get-Content -LiteralPath $backupResultJson -Raw -Encoding UTF8) | ConvertFrom-Json
        $fullSnapshotDir = Join-Path $BackupRootDir ([string]$backupMeta.snapshotName)
        Write-SamAttDeployLog -Message "  Snapshot created: $fullSnapshotDir ($($backupMeta.requiredFilesCount) files hashed)" -LogFilePath $LogFilePath -Level "SUCCESS"

        # Step 3: Verify Scanner Quiescence, Provision State\scanner_locks ACLs, and Stop ONLY SamAttV2Standalone Service
        Assert-SamAttScannerOperationsQuiescent -SamAttRoot $SamAttRoot -LogFilePath $LogFilePath -FailureCode "DEPLOY_BLOCKED_ACTIVE_SCANNER_OPERATION"
        [void](Initialize-SamAttScannerStateDirectory -SamAttRoot $SamAttRoot -ServiceName $ServiceName -LogFilePath $LogFilePath)
        Write-SamAttDeployLog -Message "[3/6] Stopping Windows Service '$ServiceName'..." -LogFilePath $LogFilePath -Level "STEP"
        $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
        if ($null -eq $svc) {
            throw "SERVICE_NOT_INSTALLED: Windows Service '$ServiceName' is not installed."
        }
        if ($svc.Status -eq "Running") {
            Stop-Service -Name $ServiceName -Force -ErrorAction Stop
            $serviceStoppedForActivation = $true
            $stopSw = [System.Diagnostics.Stopwatch]::StartNew()
            while ($stopSw.Elapsed.TotalSeconds -lt 15) {
                $curSvcStop = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
                if ($null -eq $curSvcStop -or $curSvcStop.Status -eq "Stopped") { break }
                Start-Sleep -Milliseconds 250
            }
        }

        # Step 4: Mirror Verified Staged Application into Active AppDir using root-scoped exclusions ONLY
        Write-SamAttDeployLog -Message "[4/6] Activating verified release '$verifiedReleaseId' ($verifiedCommit) into $AppDir..." -LogFilePath $LogFilePath -Level "STEP"
        Invoke-SamAttRobocopyMirror -SourceDir $verifiedAppDir -DestDir $AppDir -Mirror -LogFilePath $LogFilePath -FailureCode "ACTIVATION_ROBOCOPY_FAILED"
        Assert-SamAttRequiredFilesComplete -RootDir $AppDir -RequireDist -PackageMode AUTO -FailureCode "ACTIVATION_SOURCE_INCOMPLETE"
        Assert-SamAttNoForbiddenRepoArtifacts -RootDir $AppDir -FailureCode "FORBIDDEN_CI_ARTIFACT_IN_PRODUCTION"
        $stagedPrivateNodeDir = Join-Path $verifiedAppDir "Runtime\Node"
        $rootPrivateNodeDir   = Join-Path $SamAttRoot "Runtime\Node"
        if ((Test-Path -LiteralPath $stagedPrivateNodeDir -PathType Container) -and (Test-Path -LiteralPath $rootPrivateNodeDir -PathType Container)) {
            Invoke-SamAttRobocopyMirror -SourceDir $stagedPrivateNodeDir -DestDir $rootPrivateNodeDir -Mirror -LogFilePath $LogFilePath -FailureCode "ACTIVATION_RUNTIME_SYNC_FAILED"
        }
        [void](Initialize-SamAttScannerStateDirectory -SamAttRoot $SamAttRoot -ServiceName $ServiceName -LogFilePath $LogFilePath)

        # Verify Config\.env & Certs preserved byte-for-byte
        $postEnvSha  = Get-FileSha256OrNull -FilePath $EnvFile
        $postCertSha = Get-FileSha256OrNull -FilePath $CertFile
        $postKeySha  = Get-FileSha256OrNull -FilePath $KeyFile
        if ($preEnvSha -ne $postEnvSha) {
            throw "CONFIG_ENV_MUTATION_DETECTED: Config\.env SHA-256 changed during activation."
        }
        if ($preCertSha -ne $postCertSha -or $preKeySha -ne $postKeySha) {
            throw "TLS_CERT_MUTATION_DETECTED: Certs\server.crt or server.key SHA-256 changed during activation."
        }

        # Verify installed release-manifest.json commit strictly matches approved target commit (P0-01)
        $installedManifestPath = Join-Path $AppDir "release-manifest.json"
        if (-not (Test-Path -LiteralPath $installedManifestPath)) {
            throw "INSTALLED_MANIFEST_MISSING: release-manifest.json is missing from $AppDir after activation."
        }
        $installedManifest = Get-Content -LiteralPath $installedManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $installedCommit = ([string]$installedManifest.commitSha).Trim().ToLowerInvariant()
        if ($installedCommit -ne $verifiedCommit) {
            throw "INSTALLED_COMMIT_MISMATCH: Installed commit '$installedCommit' does not match target commit '$verifiedCommit'."
        }

        # Step 5: Start ONLY SamAttV2Standalone Service
        Write-SamAttDeployLog -Message "[5/6] Starting Windows Service '$ServiceName'..." -LogFilePath $LogFilePath -Level "STEP"
        Start-Service -Name $ServiceName -ErrorAction Stop
        $serviceStoppedForActivation = $false
        $startSw = [System.Diagnostics.Stopwatch]::StartNew()
        while ($startSw.Elapsed.TotalSeconds -lt 20) {
            $curSvcStart = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
            if ($null -ne $curSvcStart -and $curSvcStart.Status -eq "Running") { break }
            Start-Sleep -Milliseconds 250
        }

        # Step 6: Strict Post-Activation HealthCheck
        Write-SamAttDeployLog -Message "[6/6] Running Strict Production Health Check..." -LogFilePath $LogFilePath -Level "STEP"
        $healthScript = Join-Path $migrationDir "HealthCheck_Sam_Att.ps1"
        if (-not (Test-Path -LiteralPath $healthScript -PathType Leaf)) {
            $healthScript = Join-Path $AppDir "scripts\migration\HealthCheck_Sam_Att.ps1"
        }
        if (-not (Test-Path -LiteralPath $healthScript -PathType Leaf)) {
            $healthScript = Join-Path $AppDir "HealthCheck_Sam_Att.ps1"
        }
        if (-not (Test-Path -LiteralPath $healthScript -PathType Leaf)) {
            throw "HEALTHCHECK_SCRIPT_MISSING: Could not find HealthCheck_Sam_Att.ps1"
        }
        $hcParams = @{
            HostName        = $HostName
            Port            = $HttpsPort
            ServiceName     = $ServiceName
            AppDir          = $AppDir
            ExpectedVersion = $verifiedVersion
            ExpectedCommit  = $verifiedCommit
        }
        if (Test-SamAttJsonStdoutSuppressed) {
            $hcParams["Json"] = $true
            $hcRawOut = (& $healthScript @hcParams) | Out-String
            $hcExitCode = $LASTEXITCODE
            $hcParsed = ConvertFrom-SamAttStrictJsonOutput -Text $hcRawOut -ExitCode $hcExitCode -RequireObject -Context "Deploy_Sam_Att -> HealthCheck_Sam_Att" -FailureCode "POST_DEPLOY_HEALTHCHECK_JSON_INVALID"
            if ($hcExitCode -ne 0 -or (-not $hcParsed.ok)) {
                throw "POST_DEPLOY_HEALTHCHECK_FAILED: Strict HealthCheck failed after activating commit $verifiedCommit (ExitCode=$hcExitCode)."
            }
        } else {
            & $healthScript @hcParams
            if ($LASTEXITCODE -ne 0) {
                throw "POST_DEPLOY_HEALTHCHECK_FAILED: Strict HealthCheck failed after activating commit $verifiedCommit."
            }
        }

        Write-SamAttDeployLog -Message "[PASS] Activated and verified release '$verifiedReleaseId' (Version=$verifiedVersion, Commit=$verifiedCommit)." -LogFilePath $LogFilePath -Level "SUCCESS"
        exit 0
    } catch {
        $errMsg = $_.Exception.Message
        Write-SamAttDeployLog -Message "[ERROR] Activation failed: $errMsg" -LogFilePath $LogFilePath -Level "ERROR"
        if ($null -ne $fullSnapshotDir -and (Test-Path -LiteralPath $fullSnapshotDir)) {
            Write-SamAttDeployLog -Message "[ROLLBACK] Initiating automatic application rollback from $fullSnapshotDir..." -LogFilePath $LogFilePath -Level "WARN"
            $rollbackScript = Join-Path $migrationDir "Rollback_Sam_Att.ps1"
            if (-not (Test-Path -LiteralPath $rollbackScript -PathType Leaf)) {
                $rollbackScript = Join-Path $AppDir "scripts\migration\Rollback_Sam_Att.ps1"
            }
            if (-not (Test-Path -LiteralPath $rollbackScript -PathType Leaf)) {
                $rollbackScript = Join-Path $AppDir "Rollback_Sam_Att.ps1"
            }
            if (Test-Path -LiteralPath $rollbackScript -PathType Leaf) {
                & $rollbackScript -SamAttRoot $SamAttRoot -BackupRootDir $BackupRootDir -DeploymentsDir $DeploymentsDir -SnapshotDir $fullSnapshotDir -ServiceName $ServiceName -HostName $HostName -HttpsPort $HttpsPort -LockFilePath $LockFilePath -ParentLockId $lockHandle.lockId
            }
        }
        Write-SamAttDeployLog -Message "[SUMMARY] Outcome=ACTIVATION_FAILED_ROLLED_BACK | Database=UNTOUCHED | LifecycleLock=RELEASING_IN_FINALLY | Log=$LogFilePath" -LogFilePath $LogFilePath -Level "ERROR"
        exit 1
    } finally {
        Release-AtomicLifecycleLock -Path $LockFilePath -LockHandle $lockHandle
    }
} catch {
    $preActivationErr = $_.Exception.Message
    Write-SamAttDeployLog -Message "[ERROR] Deployment aborted pre-activation: $preActivationErr" -LogFilePath $LogFilePath -Level "ERROR"
    Write-SamAttDeployLog -Message "[SUMMARY] Outcome=PRE_ACTIVATION_ABORTED | ActiveApp=UNTOUCHED | Service=UNTOUCHED | Database=UNTOUCHED | LifecycleLock=NOT_ACQUIRED | Log=$LogFilePath" -LogFilePath $LogFilePath -Level "ERROR"
    throw
} finally {
    foreach ($tmpFile in $tempResultFiles) {
        Remove-Item -LiteralPath $tmpFile -Force -ErrorAction SilentlyContinue
    }
}
