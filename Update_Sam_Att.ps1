<#
.SYNOPSIS
    Sam_Att V2 Standalone - Canonical Update Entrypoint (SAM-DEV V1.3 FINAL EDITION)
.DESCRIPTION
    Canonical PowerShell entrypoint invoked by Update_Sam_Att.bat.
    Enforces SAM-DEV V1.3 Update & Rollback invariants while reusing the proven
    Update.ps1 -> Stage_Build_Sam_Att.ps1 -> Deploy_Sam_Att.ps1 deployment engine
    with zero duplicate business logic:
    1. Rejects floating branch/tag references (main, master, latest, HEAD) immediately
       with FLOATING_REF_FORBIDDEN (never auto-approves main/latest).
    2. Requires an Exact Approved 40-character Git Commit SHA (-TargetCommit) or
       Approved Release ID (-ReleaseId) listed in approved-releases.json.
    3. Displays Current Installed Commit and Target Approved Commit clearly before update.
    4. Verifies Git Working Tree cleanliness and system readiness before update.
    5. Delegates to Update.ps1 / Deploy_Sam_Att.ps1 which:
       - Acquires Shared Atomic Lifecycle Lock (D:\Deployments\Sam_Att\lifecycle.lock)
       - Backs up Application, Config, and Version via Backup_Sam_Att.ps1
       - Verifies Backup Manifest and SHA-256 Checksum
       - Executes Build & Dependency Installation in isolated low-privilege stage
       - Stops ONLY Windows Service SamAttV2Standalone
       - Verifies Build & Runtime Import
       - Verifies HTTPS Health, Database Readiness, and Actual Commit after update
       - Automatically rolls back Application-only via Rollback_Sam_Att.ps1 on failure
       - Never modifies, migrates, or restores the MySQL Database automatically
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$ReleaseId = "",
    [string]$TargetCommit = "",
    [string]$SourceDirectory = "",
    [string]$ArtifactArchivePath = "",
    [string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [string]$BackupRootDir = "D:\Backups\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$ServiceName = "SamAttV2Standalone",
    [int]$HttpsPort = 4101,
    [string]$HostName = "10.2.0.23",
    [string]$NodeExecutablePath = "",
    [switch]$AllowDirtyWorkingTree,
    [switch]$SkipTests,
    [switch]$SkipServiceRestart,
    [switch]$SkipHealthCheck,
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$isDryRunMode = ($DryRun -or $WhatIfPreference)
$AppDir       = Join-Path $SamAttRoot "App"

$toolkitRoot = if (Test-Path -LiteralPath (Join-Path $PSScriptRoot "Update.ps1")) {
    $PSScriptRoot
} elseif (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $PSScriptRoot) "Update.ps1")) {
    Split-Path -Parent $PSScriptRoot
} else {
    $AppDir
}

# 1. SAM-DEV V1.3 Gate: Never auto-approve main/latest or floating refs
foreach ($candidateRef in @($TargetCommit, $ReleaseId)) {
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

# 2. Resolve Current Installed Commit & Version
$currentVersion = "unknown"
$currentCommit  = "unknown"
$activeAppDir   = if (Test-Path -LiteralPath (Join-Path $AppDir "package.json")) { $AppDir } else { $toolkitRoot }
$manifestPath   = Join-Path $activeAppDir "release-manifest.json"
if (Test-Path -LiteralPath $manifestPath) {
    try {
        $mObj = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($mObj.version)   { $currentVersion = [string]$mObj.version }
        if ($mObj.commitSha) { $currentCommit  = [string]$mObj.commitSha }
    } catch {}
}
if ($currentCommit -eq "unknown" -and (Test-Path -LiteralPath (Join-Path $activeAppDir ".git"))) {
    try {
        $gitSha = (& git -C $activeAppDir rev-parse HEAD 2>$null | Out-String).Trim()
        if ($LASTEXITCODE -eq 0 -and $gitSha -match '^[0-9a-fA-F]{40}$') {
            $currentCommit = $gitSha.ToLowerInvariant()
        }
    } catch {}
}

# 3. Resolve Target Commit from approved-releases.json to display Current vs Target Commit
$policyPath = if (Test-Path -LiteralPath (Join-Path $DeploymentsDir "approved-releases.json")) {
    Join-Path $DeploymentsDir "approved-releases.json"
} elseif (Test-Path -LiteralPath (Join-Path $activeAppDir "approved-releases.json")) {
    Join-Path $activeAppDir "approved-releases.json"
} else {
    Join-Path $toolkitRoot "approved-releases.json"
}

$resolvedTargetCommit  = if (-not [string]::IsNullOrWhiteSpace($TargetCommit)) { $TargetCommit } else { "(pending selection)" }
$resolvedTargetRelease = if (-not [string]::IsNullOrWhiteSpace($ReleaseId)) { $ReleaseId } else { "(pending selection)" }
$resolvedTargetVersion = "unknown"

if (Test-Path -LiteralPath $policyPath) {
    try {
        $polObj = Get-Content -LiteralPath $policyPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ([bool]$polObj.autoUpdate -eq $true) {
            throw "AUTO_UPDATE_POLICY_FORBIDDEN: approved-releases.json has autoUpdate=true. SAM-DEV V1.3 requires autoUpdate=false."
        }
        $relList = @($polObj.approvedReleases)
        $matchedRel = $null
        if (-not [string]::IsNullOrWhiteSpace($ReleaseId)) {
            $matchedRel = $relList | Where-Object { [string]$_.id -eq $ReleaseId -or [string]$_.releaseTag -eq $ReleaseId -or [string]$_.version -eq $ReleaseId } | Select-Object -First 1
        } elseif (-not [string]::IsNullOrWhiteSpace($TargetCommit)) {
            $matchedRel = $relList | Where-Object { ([string]$_.commitSha).ToLowerInvariant() -eq $TargetCommit.ToLowerInvariant() } | Select-Object -First 1
        }
        if ($null -ne $matchedRel) {
            $resolvedTargetCommit  = ([string]$matchedRel.commitSha).ToLowerInvariant()
            $resolvedTargetRelease = [string]$matchedRel.id
            $resolvedTargetVersion = [string]$matchedRel.version
        } elseif ((-not $isDryRunMode) -and (-not [string]::IsNullOrWhiteSpace($TargetCommit) -or -not [string]::IsNullOrWhiteSpace($ReleaseId))) {
            throw "UNAPPROVED_TARGET_COMMIT: Requested TargetCommit='$TargetCommit' / ReleaseId='$ReleaseId' is not approved in '$policyPath'."
        }
    } catch {
        if ($_.Exception.Message -match 'AUTO_UPDATE_POLICY_FORBIDDEN|UNAPPROVED_TARGET_COMMIT') {
            throw
        }
    }
}

Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host " Sam_Att V2 Standalone - Controlled Update (SAM-DEV V1.3)" -ForegroundColor Cyan
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host " Current Commit  : $currentCommit (Version: $currentVersion)" -ForegroundColor Yellow
Write-Host " Target Commit   : $resolvedTargetCommit (Release: $resolvedTargetRelease, Version: $resolvedTargetVersion)" -ForegroundColor Green
Write-Host " Approved Policy : $policyPath" -ForegroundColor Gray
Write-Host "=================================================================" -ForegroundColor Cyan

# 4. Working Tree Cleanliness Gate (before invoking staging/deployment)
$workTreeToInspect = if (-not [string]::IsNullOrWhiteSpace($SourceDirectory) -and (Test-Path -LiteralPath $SourceDirectory)) {
    $SourceDirectory
} else {
    $activeAppDir
}
if ((-not $isDryRunMode) -and (-not $AllowDirtyWorkingTree) -and (Test-Path -LiteralPath (Join-Path $workTreeToInspect ".git"))) {
    $dirtyOut = (& git -C $workTreeToInspect status --porcelain 2>$null | Out-String).Trim()
    if ($LASTEXITCODE -eq 0 -and (-not [string]::IsNullOrWhiteSpace($dirtyOut))) {
        throw "DIRTY_WORKING_TREE_REJECTED: Working tree at '$workTreeToInspect' has uncommitted changes. Commit/clean changes or stage from a verified immutable release archive."
    }
}

# 5. Delegate to proven Update.ps1 engine (Stage_Build_Sam_Att.ps1 + Deploy_Sam_Att.ps1)
$updateEngineScript = Join-Path $toolkitRoot "Update.ps1"
if (-not (Test-Path -LiteralPath $updateEngineScript)) {
    throw "UPDATE_ENGINE_MISSING: Canonical Update.ps1 not found at '$updateEngineScript'."
}

$forwardArgs = @{
    ReleaseId           = $ReleaseId
    TargetCommit        = $TargetCommit
    SourceDirectory     = $SourceDirectory
    ArtifactArchivePath = $ArtifactArchivePath
    SamAttRoot          = $SamAttRoot
    BackupRootDir       = $BackupRootDir
    DeploymentsDir      = $DeploymentsDir
    ServiceName         = $ServiceName
    HttpsPort           = $HttpsPort
    HostName            = $HostName
    NodeExecutablePath  = $NodeExecutablePath
    SkipTests           = $SkipTests
    SkipServiceRestart  = $SkipServiceRestart
    SkipHealthCheck     = $SkipHealthCheck
    DryRun              = $isDryRunMode
}

& $updateEngineScript @forwardArgs
exit $LASTEXITCODE
