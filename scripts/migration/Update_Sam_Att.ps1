<#
.SYNOPSIS
    Sam_Att V2 Standalone - Canonical Update Entrypoint (SAM-DEV V1.3 FINAL EDITION)
.DESCRIPTION
    Canonical PowerShell entrypoint invoked by Update_Sam_Att.bat and PowerShell\Update_Sam_Att.ps1.
    Enforces SAM-DEV V1.3 Update & Rollback invariants while reusing the proven
    Update.ps1 -> Stage_Build_Sam_Att.ps1 -> Deploy_Sam_Att.ps1 deployment engine
    with zero duplicate business logic and a strict 1-to-1 parameter contract:
    1. Rejects floating branch/tag references (main, master, latest, HEAD) immediately
       with FLOATING_REF_FORBIDDEN (never auto-approves main/latest).
    2. Requires an Exact Approved 40-character Git Commit SHA (-TargetCommit) or
       Approved Release ID (-ApprovedReleaseId / -ReleaseId) listed in approved-releases.json.
    3. Displays Current Installed Commit and Target Approved Commit clearly before update.
    4. Enforces mandatory Git Working Tree cleanliness and system readiness gates before update
       (no skip flags are permitted to bypass mandatory production safety gates).
    5. Forwards only verified, supported parameters to Update.ps1 / Deploy_Sam_Att.ps1 which:
       - Acquires Shared Atomic Lifecycle Lock (D:\Deployments\Sam_Att\lifecycle.lock)
       - Backs up Application, Config, and Version via Backup_Sam_Att.ps1
       - Verifies Backup Manifest and SHA-256 Checksum
       - Executes Build, TypeScript, Lint & Isolated Test Gate in low-privilege stage
       - Stops ONLY Windows Service SamAttV2Standalone
       - Verifies Build & Runtime Import
       - Verifies HTTPS Health, Database Readiness, and Actual Commit after update
       - Automatically rolls back Application-only via Rollback_Sam_Att.ps1 on failure
       - Never modifies, migrates, or restores the MySQL Database automatically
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
    [Alias("ArtifactArchivePath")]
    [string]$SourceArchivePath = "",
    [string]$SourceDirectory = "",
    [string]$StagedReleaseDir = "",
    [string]$HostName = "10.2.0.23",
    [int]$HttpsPort = 4101,
    [string]$NodeExecutablePath = "",
    [string]$LogFilePath = "",
    [string]$AncestryProofPath = "",
    [switch]$ForceNpmInstall,
    [switch]$SkipGitPull,
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$isDryRunMode = ($DryRun -or $WhatIfPreference)
$AppDir       = Join-Path $SamAttRoot "App"

$callerLeaf = Split-Path -Leaf $PSScriptRoot
$callerParent = Split-Path -Parent $PSScriptRoot
$callerParentLeaf = if (-not [string]::IsNullOrWhiteSpace($callerParent)) { Split-Path -Leaf $callerParent } else { "" }

if ($callerLeaf -ieq "migration" -and $callerParentLeaf -ieq "scripts") {
    $scriptsDir = $callerParent
    $toolkitRoot = Split-Path -Parent $scriptsDir
    $toolkitHasScriptsDir = $true
} elseif ($callerLeaf -ieq "scripts") {
    $scriptsDir = $PSScriptRoot
    $toolkitRoot = $callerParent
    $toolkitHasScriptsDir = $true
} elseif ($callerLeaf -ieq "worker") {
    $scriptsDir = Join-Path $PSScriptRoot "scripts"
    $toolkitRoot = $callerParent
    $toolkitHasScriptsDir = Test-Path -LiteralPath $scriptsDir -PathType Container
} else {
    $toolkitRoot = $PSScriptRoot
    $scriptsDir = Join-Path $PSScriptRoot "scripts"
    $toolkitHasScriptsDir = Test-Path -LiteralPath $scriptsDir -PathType Container
}

# 1. SAM-DEV V1.3 Gate: Never auto-approve main/latest or floating refs
foreach ($candidateRef in @($TargetCommit, $ApprovedReleaseId)) {
    if (-not [string]::IsNullOrWhiteSpace($candidateRef)) {
        $trimmed = $candidateRef.Trim()
        if ($trimmed -match '^(?i)(main|master|latest|head|origin/main|origin/master|prod|production|develop|dev)$') {
            throw "FLOATING_REF_FORBIDDEN: SAM-DEV V1.3 strictly prohibits updating from floating reference '$trimmed'. Specify an exact 40-character approved Git commit SHA (-TargetCommit <40-hex>) or approved ReleaseId."
        }
    }
}

if (-not [string]::IsNullOrWhiteSpace($TargetCommit)) {
    $trimmedCommit = $TargetCommit.Trim()
    if ($trimmedCommit -notmatch '^[0-9a-fA-F]{40}$') {
        throw "INVALID_TARGET_COMMIT_FORMAT: -TargetCommit '$trimmedCommit' must be an exact 40-character hexadecimal Git commit SHA."
    }
    $TargetCommit = $trimmedCommit.ToLowerInvariant()
}

$bootstrapHelper = Join-Path $scriptsDir "BootstrapRuntime.ps1"
if ((-not (Test-Path -LiteralPath $bootstrapHelper -PathType Leaf)) -and (-not $toolkitHasScriptsDir)) {
    $bootstrapHelper = Join-Path $AppDir "scripts\BootstrapRuntime.ps1"
}
if (-not (Test-Path -LiteralPath $bootstrapHelper -PathType Leaf)) {
    throw "BOOTSTRAP_HELPER_MISSING: Could not find scripts\BootstrapRuntime.ps1"
}
. $bootstrapHelper

$releaseIdentityModule = Join-Path $scriptsDir "ReleaseIdentity.ps1"
if ((-not (Test-Path -LiteralPath $releaseIdentityModule -PathType Leaf)) -and (-not $toolkitHasScriptsDir)) {
    $releaseIdentityModule = Join-Path $AppDir "scripts\ReleaseIdentity.ps1"
}
if (-not (Test-Path -LiteralPath $releaseIdentityModule -PathType Leaf)) {
    throw "RELEASE_IDENTITY_HELPER_MISSING: Could not find scripts\ReleaseIdentity.ps1"
}
. $releaseIdentityModule

if ($null -eq (Get-Command -Name "Assert-SamAttMandatoryFunctionsLoaded" -CommandType Function -ErrorAction SilentlyContinue)) {
    throw "MANDATORY_DEPENDENCY_MISSING: scripts\BootstrapRuntime.ps1 failed to define Assert-SamAttMandatoryFunctionsLoaded."
}
[void](Assert-SamAttMandatoryFunctionsLoaded -Context "Update_Sam_Att.ps1" -FunctionNames @(
    "Assert-SamAttCoHostedIsolation",
    "Assert-SamAttPathNoReparsePointHierarchy",
    "Resolve-SamAttPrincipalSecurityIdentifier",
    "Test-SamAttDirectoryAccessRulesCompliant",
    "Test-SamAttServiceIdentityLockProbe",
    "Initialize-SamAttScannerStateDirectory",
    "Assert-SamAttStateDirectoryResultContract",
    "Assert-SamAttScannerOperationsQuiescent",
    "Resolve-SamAttInstalledReleaseIdentity",
    "Invoke-SamAttGitQuerySafe"
))
[void](Assert-SamAttCoHostedIsolation -CandidatePath $SamAttRoot -ServiceName $ServiceName -HttpsPort $HttpsPort)

# 2. Resolve Current Installed Commit & Version (Authoritative release-manifest.json first)
$activeAppDir      = if (Test-Path -LiteralPath (Join-Path $AppDir "package.json")) { $AppDir } else { $toolkitRoot }
$installedIdentity = Resolve-SamAttInstalledReleaseIdentity -AppDir $activeAppDir
$currentVersion    = $installedIdentity.version
$currentCommit     = if (-not [string]::IsNullOrWhiteSpace($installedIdentity.commitSha)) { $installedIdentity.commitSha } else { "unknown" }
$currentClass      = $installedIdentity.installClassification

# 3. Resolve Target Commit from approved-releases.json to display Current vs Target Commit
$policyPath = if (-not [string]::IsNullOrWhiteSpace($ApprovedReleasesPath)) {
    $ApprovedReleasesPath
} elseif (Test-Path -LiteralPath (Join-Path $DeploymentsDir "approved-releases.json")) {
    Join-Path $DeploymentsDir "approved-releases.json"
} elseif (Test-Path -LiteralPath (Join-Path $activeAppDir "approved-releases.json")) {
    Join-Path $activeAppDir "approved-releases.json"
} else {
    Join-Path $toolkitRoot "approved-releases.json"
}

$resolvedTargetCommit  = if (-not [string]::IsNullOrWhiteSpace($TargetCommit)) { $TargetCommit } else { "(pending selection)" }
$resolvedTargetRelease = if (-not [string]::IsNullOrWhiteSpace($ApprovedReleaseId)) { $ApprovedReleaseId } else { "(pending selection)" }
$resolvedTargetVersion = "unknown"

if (Test-Path -LiteralPath $policyPath) {
    try {
        $polObj = Get-Content -LiteralPath $policyPath -Raw -Encoding UTF8 | ConvertFrom-Json
    } catch {
        throw "INVALID_APPROVED_POLICY_JSON: Failed to parse approved release policy '$policyPath': $($_.Exception.Message)"
    }
    if ($null -eq $polObj -or
        $null -eq $polObj.PSObject.Properties['schemaVersion'] -or
        [int]$polObj.schemaVersion -ne 1 -or
        $null -eq $polObj.PSObject.Properties['autoUpdate'] -or
        $null -eq $polObj.PSObject.Properties['approvedReleases']) {
        throw "INVALID_POLICY_SCHEMA: Approved release policy '$policyPath' must define schemaVersion=1, autoUpdate, and approvedReleases."
    }
    if ([bool]$polObj.autoUpdate -eq $true) {
        throw "AUTO_UPDATE_POLICY_FORBIDDEN: approved-releases.json has autoUpdate=true. SAM-DEV V1.3 requires autoUpdate=false."
    }
    $relList = @($polObj.approvedReleases)
    $matchedRel = $null
    if (-not [string]::IsNullOrWhiteSpace($ApprovedReleaseId)) {
        $matchedRel = $relList | Where-Object { [string]$_.id -eq $ApprovedReleaseId -or [string]$_.releaseTag -eq $ApprovedReleaseId -or [string]$_.version -eq $ApprovedReleaseId } | Select-Object -First 1
    } elseif (-not [string]::IsNullOrWhiteSpace($TargetCommit)) {
        $matchedRel = $relList | Where-Object { ([string]$_.commitSha).ToLowerInvariant() -eq $TargetCommit.ToLowerInvariant() } | Select-Object -First 1
    }
    if ($null -ne $matchedRel) {
        if (-not [string]::IsNullOrWhiteSpace($TargetCommit) -and (([string]$matchedRel.commitSha).ToLowerInvariant() -ne $TargetCommit.ToLowerInvariant())) {
            throw "TARGET_COMMIT_RELEASE_MISMATCH: ApprovedReleaseId '$ApprovedReleaseId' has commit '$($matchedRel.commitSha)', which does not match TargetCommit '$TargetCommit'."
        }
        if ($null -ne $matchedRel.PSObject.Properties["releaseCapability"] -and [string]$matchedRel.releaseCapability -eq "LEGACY_PRE_SCANNER_TIME") {
            throw "DOWNGRADE_NOT_ALLOWED: Release '$($matchedRel.id)' is marked LEGACY_PRE_SCANNER_TIME. Forward updates refuse downgrades; use Rollback_Sam_Att.ps1 instead."
        }
        $resolvedTargetCommit  = ([string]$matchedRel.commitSha).ToLowerInvariant()
        $resolvedTargetRelease = [string]$matchedRel.id
        $resolvedTargetVersion = [string]$matchedRel.version
        if ([string]::IsNullOrWhiteSpace($ApprovedReleaseId)) {
            $ApprovedReleaseId = $resolvedTargetRelease
        }
        if ([string]::IsNullOrWhiteSpace($TargetCommit)) {
            $TargetCommit = $resolvedTargetCommit
        }
    } elseif (-not [string]::IsNullOrWhiteSpace($TargetCommit) -or -not [string]::IsNullOrWhiteSpace($ApprovedReleaseId)) {
        throw "UNAPPROVED_TARGET_COMMIT: Requested TargetCommit='$TargetCommit' / ApprovedReleaseId='$ApprovedReleaseId' is not approved in '$policyPath'."
    }
} elseif ((-not $isDryRunMode) -or (-not [string]::IsNullOrWhiteSpace($ApprovedReleasesPath)) -or (-not [string]::IsNullOrWhiteSpace($TargetCommit)) -or (-not [string]::IsNullOrWhiteSpace($ApprovedReleaseId))) {
    throw "POLICY_MISSING: Approved release policy '$policyPath' not found."
}

Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host " Sam_Att V2 Standalone - Controlled Update (SAM-DEV V1.3)" -ForegroundColor Cyan
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host " Install Class   : $currentClass (Source=$($installedIdentity.releaseIdentitySource))" -ForegroundColor Gray
Write-Host " Current Commit  : $currentCommit (Version: $currentVersion)" -ForegroundColor Yellow
if ($installedIdentity.staleGitHeadIgnored) {
    Write-Host " [WARN] Ignoring stale .git HEAD '$($installedIdentity.gitHeadCommit)' in favor of installed release-manifest.json." -ForegroundColor Yellow
}
Write-Host " Target Commit   : $resolvedTargetCommit (Release: $resolvedTargetRelease, Version: $resolvedTargetVersion)" -ForegroundColor Green
Write-Host " Approved Policy : $policyPath" -ForegroundColor Gray
Write-Host "=================================================================" -ForegroundColor Cyan

# 4. Mandatory Working Tree Cleanliness Gate (when staging from a Git working tree in real execution)
$workTreeToInspect = if (-not [string]::IsNullOrWhiteSpace($SourceDirectory) -and (Test-Path -LiteralPath $SourceDirectory)) {
    $SourceDirectory
} else {
    $activeAppDir
}
if ((-not $isDryRunMode) -and [string]::IsNullOrWhiteSpace($SourceArchivePath) -and [string]::IsNullOrWhiteSpace($StagedReleaseDir) -and (Test-Path -LiteralPath (Join-Path $workTreeToInspect ".git"))) {
    $statusRes = Invoke-SamAttGitQuerySafe -RepoDir $workTreeToInspect -Arguments @("status", "--porcelain")
    if ($statusRes.ok -and (-not [string]::IsNullOrWhiteSpace($statusRes.output))) {
        throw "DIRTY_WORKING_TREE_REJECTED: Working tree at '$workTreeToInspect' has uncommitted changes. Commit/clean changes or stage from a verified immutable release archive."
    }
}

# 5. Delegate to proven Update.ps1 engine with strictly supported parameter contract
$updateEngineScript = Join-Path $scriptsDir "Update.ps1"
if (-not (Test-Path -LiteralPath $updateEngineScript -PathType Leaf)) {
    $updateEngineScript = Join-Path $toolkitRoot "Update.ps1"
}
if (-not (Test-Path -LiteralPath $updateEngineScript -PathType Leaf)) {
    throw "UPDATE_ENGINE_MISSING: Canonical Update.ps1 not found at '$updateEngineScript'."
}

$forwardArgs = @{
    SamAttRoot     = $SamAttRoot
    BackupRootDir  = $BackupRootDir
    DeploymentsDir = $DeploymentsDir
    ServiceName    = $ServiceName
    Branch         = $Branch
    HostName       = $HostName
    HttpsPort      = $HttpsPort
}
if (-not [string]::IsNullOrWhiteSpace($TargetCommit))         { $forwardArgs["TargetCommit"]         = $TargetCommit }
if (-not [string]::IsNullOrWhiteSpace($ApprovedReleaseId))    { $forwardArgs["ApprovedReleaseId"]    = $ApprovedReleaseId }
if (-not [string]::IsNullOrWhiteSpace($ApprovedReleasesPath)) { $forwardArgs["ApprovedReleasesPath"] = $ApprovedReleasesPath }
if (-not [string]::IsNullOrWhiteSpace($SourceArchivePath))    { $forwardArgs["SourceArchivePath"]    = $SourceArchivePath }
if (-not [string]::IsNullOrWhiteSpace($SourceDirectory))      { $forwardArgs["SourceDirectory"]      = $SourceDirectory }
if (-not [string]::IsNullOrWhiteSpace($StagedReleaseDir))     { $forwardArgs["StagedReleaseDir"]     = $StagedReleaseDir }
if (-not [string]::IsNullOrWhiteSpace($NodeExecutablePath))   { $forwardArgs["NodeExecutablePath"]   = $NodeExecutablePath }
if (-not [string]::IsNullOrWhiteSpace($LogFilePath))          { $forwardArgs["LogFilePath"]          = $LogFilePath }
if (-not [string]::IsNullOrWhiteSpace($AncestryProofPath))    { $forwardArgs["AncestryProofPath"]    = $AncestryProofPath }
if ($ForceNpmInstall) { $forwardArgs["ForceNpmInstall"] = $true }
if ($SkipGitPull)     { $forwardArgs["SkipGitPull"]     = $true }
if ($isDryRunMode)    { $forwardArgs["DryRun"]          = $true }

& $updateEngineScript @forwardArgs
$updateExitCode = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
exit $updateExitCode
