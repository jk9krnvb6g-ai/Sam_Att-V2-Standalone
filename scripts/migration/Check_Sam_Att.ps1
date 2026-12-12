<#
.SYNOPSIS
    Sam_Att V2 Standalone - Read-Only System Readiness, Commit Policy & Health Verification (SAM-DEV V1.3 FINAL EDITION)
.DESCRIPTION
    Strictly Read-Only verification tool invoked by Check_Sam_Att.bat and PowerShell\Check_Sam_Att.ps1.
    Performs zero modifications to files, lock files, Windows Services, or MySQL database.
    Checks and displays:
    1. Current Installed Release (Version, ReleaseId, Commit SHA from release-manifest.json)
    2. Approved Release Policy (approved-releases.json) and optional TargetCommit / ApprovedReleaseId verification
       (explicitly rejects floating branch/tag names like main, master, latest, HEAD)
    3. Git Working Tree cleanliness status (read-only git status --porcelain)
    4. Active Lifecycle Lock status (D:\Deployments\Sam_Att\lifecycle.lock)
    5. Latest Verified Backup Snapshot & SHA-256 Manifest status (D:\Backups\Sam_Att\last_known_good.json)
    6. Pre-Flight Readiness Verification (Preflight_Sam_Att.ps1 - Read-Only)
    7. Live Windows Service, Port 4101 Ownership, HTTPS TLS & Database Readiness (HealthCheck_Sam_Att.ps1)
#>
[CmdletBinding()]
param(
    [string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [string]$BackupDir = "D:\Backups\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$HostName = "10.2.0.23",
    [int]$HttpsPort = 4101,
    [string]$MysqlHost = "10.1.0.201",
    [int]$MysqlPort = 3306,
    [string]$NodeExecutablePath = "",
    [string]$TargetCommit = "",
    [Alias("ReleaseId")]
    [string]$ApprovedReleaseId = "",
    [string]$ApprovedReleasesPath = "",
    [switch]$SkipScannerPing,
    [switch]$DiagnosticMode,
    [switch]$DryRun,
    [switch]$Json
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$AppDir       = Join-Path $SamAttRoot "App"
$ConfigDir    = Join-Path $SamAttRoot "Config"
$LockFilePath = Join-Path $DeploymentsDir "lifecycle.lock"
$LkgPath      = Join-Path $BackupDir "last_known_good.json"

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
    $toolkitHasScriptsDir = Test-Path -LiteralPath $scriptsDir -PathType Container
}

$releaseIdentityModule = Join-Path $scriptsDir "ReleaseIdentity.ps1"
if ((-not (Test-Path -LiteralPath $releaseIdentityModule -PathType Leaf)) -and (-not $toolkitHasScriptsDir)) {
    $releaseIdentityModule = Join-Path $AppDir "scripts\ReleaseIdentity.ps1"
}
if (-not (Test-Path -LiteralPath $releaseIdentityModule -PathType Leaf)) {
    throw "RELEASE_IDENTITY_HELPER_MISSING: Could not find scripts\ReleaseIdentity.ps1"
}
. $releaseIdentityModule

$activeAppDir = if (Test-Path -LiteralPath (Join-Path $AppDir "package.json")) { $AppDir } else { $toolkitRoot }

# 1 & 2. Inspect Current Installed Release & Git Working Tree Cleanliness (Authoritative manifest-first, Read-Only)
$installedIdentity     = Resolve-SamAttInstalledReleaseIdentity -AppDir $activeAppDir
$currentVersion        = $installedIdentity.version
$currentReleaseId      = $installedIdentity.releaseId
$currentCommit         = if (-not [string]::IsNullOrWhiteSpace($installedIdentity.commitSha)) { $installedIdentity.commitSha } else { "unknown" }
$installClassification = $installedIdentity.installClassification
$releaseIdentitySource = $installedIdentity.releaseIdentitySource
$staleGitHeadIgnored   = [bool]$installedIdentity.staleGitHeadIgnored
$gitHeadCommit         = $installedIdentity.gitHeadCommit
$workingTreeStatus     = $installedIdentity.workingTreeStatus
$workingTreeClean      = [bool]$installedIdentity.workingTreeClean
$identityValid         = [bool]$installedIdentity.ok
$identityError         = $installedIdentity.errorMessage

# 3. Inspect Approved Release Policy & TargetCommit / ApprovedReleaseId (SAM-DEV V1.3 Exact Commit Rule)
$policyPath = if (-not [string]::IsNullOrWhiteSpace($ApprovedReleasesPath)) {
    $ApprovedReleasesPath
} elseif (Test-Path -LiteralPath (Join-Path $DeploymentsDir "approved-releases.json")) {
    Join-Path $DeploymentsDir "approved-releases.json"
} elseif (Test-Path -LiteralPath (Join-Path $activeAppDir "approved-releases.json")) {
    Join-Path $activeAppDir "approved-releases.json"
} else {
    Join-Path $toolkitRoot "approved-releases.json"
}

$approvedCount        = 0
$autoUpdateEnabled    = $false
$targetCommitApproved = $null
$targetReleaseId      = ""
$policyError          = ""

foreach ($candidateRef in @($TargetCommit, $ApprovedReleaseId)) {
    if (-not [string]::IsNullOrWhiteSpace($candidateRef)) {
        $trimmed = $candidateRef.Trim()
        if ($trimmed -match '^(?i)(main|master|latest|head|origin/main|origin/master|prod|production|develop|dev)$') {
            $targetCommitApproved = $false
            $policyError = "FLOATING_REF_FORBIDDEN: '$trimmed' is a floating branch/tag reference. SAM-DEV V1.3 requires an exact 40-character approved Git commit SHA."
        }
    }
}

if ([string]::IsNullOrWhiteSpace($policyError) -and (-not [string]::IsNullOrWhiteSpace($TargetCommit))) {
    $trimmedTarget = $TargetCommit.Trim()
    if ($trimmedTarget -notmatch '^[0-9a-fA-F]{40}$') {
        $targetCommitApproved = $false
        $policyError = "INVALID_TARGET_COMMIT_FORMAT: '$trimmedTarget' is not a 40-character hexadecimal Git commit SHA."
    }
}

if (Test-Path -LiteralPath $policyPath) {
    try {
        $polObj = Get-Content -LiteralPath $policyPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($null -eq $polObj -or
            $null -eq $polObj.PSObject.Properties['schemaVersion'] -or
            [int]$polObj.schemaVersion -ne 1 -or
            $null -eq $polObj.PSObject.Properties['autoUpdate'] -or
            $null -eq $polObj.PSObject.Properties['approvedReleases']) {
            $policyError = "APPROVED_POLICY_SCHEMA_INVALID: '$policyPath' must define schemaVersion=1, autoUpdate, and approvedReleases."
        } else {
            $autoUpdateEnabled = [bool]$polObj.autoUpdate
            if ($autoUpdateEnabled) {
                $policyError = "AUTO_UPDATE_POLICY_FORBIDDEN: approved-releases.json has autoUpdate=true."
            }
            $relArray = @($polObj.approvedReleases)
            $approvedCount = $relArray.Count
            if ([string]::IsNullOrWhiteSpace($policyError)) {
                if (-not [string]::IsNullOrWhiteSpace($ApprovedReleaseId)) {
                    $matched = $relArray | Where-Object { [string]$_.id -eq $ApprovedReleaseId.Trim() -or [string]$_.releaseTag -eq $ApprovedReleaseId.Trim() -or [string]$_.version -eq $ApprovedReleaseId.Trim() } | Select-Object -First 1
                    if ($null -ne $matched) {
                        if (-not [string]::IsNullOrWhiteSpace($TargetCommit) -and (([string]$matched.commitSha).ToLowerInvariant() -ne $TargetCommit.Trim().ToLowerInvariant())) {
                            $targetCommitApproved = $false
                            $policyError = "TARGET_COMMIT_RELEASE_MISMATCH: ApprovedReleaseId '$ApprovedReleaseId' has commit '$($matched.commitSha)', which does not match TargetCommit '$TargetCommit'."
                        } else {
                            $targetCommitApproved = $true
                            $targetReleaseId = [string]$matched.id
                            if ([string]::IsNullOrWhiteSpace($TargetCommit)) {
                                $TargetCommit = ([string]$matched.commitSha).ToLowerInvariant()
                            }
                        }
                    } else {
                        $targetCommitApproved = $false
                        $policyError = "TARGET_RELEASE_NOT_APPROVED: Release '$ApprovedReleaseId' is not listed in approved-releases.json."
                    }
                } elseif (-not [string]::IsNullOrWhiteSpace($TargetCommit)) {
                    $trimmedTarget = $TargetCommit.Trim()
                    $matched = $relArray | Where-Object { ([string]$_.commitSha).ToLowerInvariant() -eq $trimmedTarget.ToLowerInvariant() } | Select-Object -First 1
                    if ($null -ne $matched) {
                        $targetCommitApproved = $true
                        $targetReleaseId = [string]$matched.id
                    } else {
                        $targetCommitApproved = $false
                        $policyError = "TARGET_COMMIT_NOT_APPROVED: Commit '$trimmedTarget' is not listed in approved-releases.json."
                    }
                }
            }
        }
    } catch {
        $policyError = "APPROVED_POLICY_PARSE_ERROR: $($_.Exception.Message)"
    }
} elseif ([string]::IsNullOrWhiteSpace($policyError)) {
    $policyError = "APPROVED_POLICY_FILE_MISSING: $policyPath not found."
}

# 4. Inspect Active Lifecycle Lock (Read-Only)
$lockActive = $false
$lockDetail = "UNLOCKED"
if (Test-Path -LiteralPath $LockFilePath) {
    $lockActive = $true
    try {
        $lockObj = Get-Content -LiteralPath $LockFilePath -Raw -Encoding UTF8 | ConvertFrom-Json
        $lockDetail = "LOCKED (Operation=$($lockObj.operation), LockId=$($lockObj.lockId), PID=$($lockObj.pid), StartedAt=$($lockObj.startedAt))"
    } catch {
        $lockDetail = "LOCKED_OR_CORRUPT ($LockFilePath exists)"
    }
}

# 5. Inspect Latest Backup Snapshot & LKG Compatibility (Read-Only, Canonical + Legacy Schema Safe)
$lkgPolicyToCheck = if ([string]::IsNullOrWhiteSpace($policyError) -and (Test-Path -LiteralPath $policyPath -PathType Leaf)) {
    $policyPath
} else {
    ""
}
$lkgCheck = Test-SamAttBackupAndLkgIntegrity -BackupDir $BackupDir -LkgPath $LkgPath -ApprovedReleasesPath $lkgPolicyToCheck -VerifyFileHashes
$latestBackupSnapshot  = $lkgCheck.summaryText
$backupIdentityValid   = [bool]$lkgCheck.ok
$backupValidationError = if ($backupIdentityValid) { "" } else { $lkgCheck.message }
$lkgMetadataFormat     = $lkgCheck.lkgMetadataFormat

$preflightPassed = $true
$healthPassed    = $true

if (-not $Json) {
    Write-Host "=================================================================" -ForegroundColor Cyan
    Write-Host " Sam_Att V2 Standalone - System Check & Readiness (SAM-DEV V1.3)" -ForegroundColor Cyan
    Write-Host " Mode: 100% Read-Only Verification" -ForegroundColor Cyan
    Write-Host "=================================================================" -ForegroundColor Cyan
    Write-Host " Install Class         : $installClassification (Source=$releaseIdentitySource)"
    Write-Host " Current Version       : $currentVersion"
    Write-Host " Current Release ID    : $currentReleaseId"
    Write-Host " Current Commit SHA    : $currentCommit"
    if ($staleGitHeadIgnored) {
        Write-Host " Stale Git HEAD Ignored: $gitHeadCommit (authoritative manifest commit preserved)" -ForegroundColor Yellow
    }
    if (-not $identityValid) {
        Write-Host " [FAIL] Release Identity: $identityError" -ForegroundColor Red
    }
    if ($installClassification -eq "DEV_DIRTY_GIT_WORKTREE") {
        Write-Host " [WARN] Git Working Tree is DIRTY ($workingTreeStatus)" -ForegroundColor Yellow
    } else {
        Write-Host " Git Working Tree      : $workingTreeStatus"
    }
    Write-Host " Approved Policy File  : $policyPath ($approvedCount approved release(s), autoUpdate=$autoUpdateEnabled)"
    if (-not [string]::IsNullOrWhiteSpace($TargetCommit) -or -not [string]::IsNullOrWhiteSpace($ApprovedReleaseId)) {
        $tcColor = if ($targetCommitApproved -eq $true) { "Green" } else { "Red" }
        Write-Host " Target Commit Check   : $TargetCommit -> Approved=$targetCommitApproved $(if ($targetReleaseId) { "($targetReleaseId)" } else { $policyError })" -ForegroundColor $tcColor
    }
    Write-Host " Lifecycle Lock Status : $lockDetail"
    $lkgColor = if ($backupIdentityValid) { "Gray" } else { "Red" }
    Write-Host " Last Known Good Backup: $latestBackupSnapshot" -ForegroundColor $lkgColor
    Write-Host "-----------------------------------------------------------------" -ForegroundColor Cyan
}

if (-not $DryRun) {
    $preflightScript = Join-Path $migrationDir "Preflight_Sam_Att.ps1"
    if (-not (Test-Path -LiteralPath $preflightScript -PathType Leaf)) {
        $preflightScript = Join-Path $AppDir "scripts\migration\Preflight_Sam_Att.ps1"
    }
    if (-not (Test-Path -LiteralPath $preflightScript -PathType Leaf)) {
        $preflightScript = Join-Path $AppDir "Preflight_Sam_Att.ps1"
    }
    if (Test-Path -LiteralPath $preflightScript -PathType Leaf) {
        if ($Json) {
            $pfOut = (& $preflightScript -SamAttRoot $SamAttRoot -BackupDir $BackupDir -DeploymentsDir $DeploymentsDir -NodeExecutablePath $NodeExecutablePath -HttpsPort $HttpsPort -MysqlHost $MysqlHost -MysqlPort $MysqlPort -AllowPortOccupiedBySamAtt -SkipScannerPing:$SkipScannerPing -Json) | Out-String
            $pfExit = $LASTEXITCODE
        } else {
            & $preflightScript -SamAttRoot $SamAttRoot -BackupDir $BackupDir -DeploymentsDir $DeploymentsDir -NodeExecutablePath $NodeExecutablePath -HttpsPort $HttpsPort -MysqlHost $MysqlHost -MysqlPort $MysqlPort -AllowPortOccupiedBySamAtt -SkipScannerPing:$SkipScannerPing
            $pfExit = $LASTEXITCODE
        }
        if ($pfExit -ne 0) { $preflightPassed = $false }
    }

    $healthScript = Join-Path $migrationDir "HealthCheck_Sam_Att.ps1"
    if (-not (Test-Path -LiteralPath $healthScript -PathType Leaf)) {
        $healthScript = Join-Path $AppDir "scripts\migration\HealthCheck_Sam_Att.ps1"
    }
    if (-not (Test-Path -LiteralPath $healthScript -PathType Leaf)) {
        $healthScript = Join-Path $AppDir "HealthCheck_Sam_Att.ps1"
    }
    if (Test-Path -LiteralPath $healthScript -PathType Leaf) {
        $hcArgs = @{
            HostName    = $HostName
            Port        = $HttpsPort
            ServiceName = $ServiceName
            AppDir      = $activeAppDir
        }
        if ($DiagnosticMode) {
            $hcArgs["DiagnosticMode"]   = $true
            $hcArgs["SkipServiceCheck"] = $true
        }
        if ($Json) {
            $hcArgs["Json"] = $true
            $hcOut = (& $healthScript @hcArgs) | Out-String
            $hcExit = $LASTEXITCODE
        } else {
            & $healthScript @hcArgs
            $hcExit = $LASTEXITCODE
        }
        if ($hcExit -ne 0) { $healthPassed = $false }
    }
}

$overallOk = $preflightPassed -and $healthPassed -and $identityValid -and $backupIdentityValid -and (-not $autoUpdateEnabled) -and ([string]::IsNullOrWhiteSpace($policyError))
if ((-not [string]::IsNullOrWhiteSpace($TargetCommit) -or -not [string]::IsNullOrWhiteSpace($ApprovedReleaseId)) -and ($targetCommitApproved -ne $true)) {
    $overallOk = $false
}

$summaryObj = [ordered]@{
    ok                    = $overallOk
    readOnlyMode         = $true
    dryRun                = [bool]$DryRun
    installClassification = $installClassification
    releaseIdentitySource = $releaseIdentitySource
    staleGitHeadIgnored   = $staleGitHeadIgnored
    gitHeadCommit         = $gitHeadCommit
    identityValid         = $identityValid
    identityError         = $identityError
    currentVersion        = $currentVersion
    currentReleaseId      = $currentReleaseId
    currentCommit         = $currentCommit
    workingTreeStatus     = $workingTreeStatus
    workingTreeClean      = $workingTreeClean
    approvedPolicyPath    = $policyPath
    approvedReleaseCount  = $approvedCount
    autoUpdateEnabled     = $autoUpdateEnabled
    targetCommit          = $TargetCommit
    approvedReleaseId     = $ApprovedReleaseId
    targetCommitApproved  = $targetCommitApproved
    targetReleaseId       = $targetReleaseId
    policyError           = $policyError
    lifecycleLockActive   = $lockActive
    lifecycleLockDetail   = $lockDetail
    lastKnownGoodBackup   = $latestBackupSnapshot
    backupIdentityValid   = $backupIdentityValid
    backupValidationError = $backupValidationError
    lkgMetadataFormat     = $lkgMetadataFormat
    preflightPassed       = $preflightPassed
    healthCheckPassed     = $healthPassed
    databaseTouched      = $false
    timestamp             = (Get-Date).ToUniversalTime().ToString("o")
}

if ($Json) {
    Write-Output ($summaryObj | ConvertTo-Json -Depth 6)
} else {
    if (-not $identityValid) {
        Write-Host " [FAIL] Release Identity Check: $identityError" -ForegroundColor Red
    }
    if (-not $backupIdentityValid) {
        Write-Host " [FAIL] Backup / LKG Validation: $backupValidationError" -ForegroundColor Red
    }
    if (-not [string]::IsNullOrWhiteSpace($policyError)) {
        Write-Host " [FAIL] Policy/Commit Check: $policyError" -ForegroundColor Red
    }
    if ($overallOk) {
        Write-Host " [PASS] Check_Sam_Att completed (Read-Only). System is ready." -ForegroundColor Green
    } else {
        Write-Host " [FAIL] Check_Sam_Att reported one or more readiness/health blockers." -ForegroundColor Red
    }
}

if (-not $overallOk) {
    exit 1
}
exit 0
