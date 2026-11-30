<#
.SYNOPSIS
    Sam_Att V2 Standalone - Canonical Production Safe Deployment & Activation Script (Deploy_Sam_Att.ps1)
.DESCRIPTION
    Implements SAM-DEV V1.2 P0-01, P0-02, P0-03, and P0-05:
    - Never relies on .git inside Active D:\WebApps\Sam_Att\App.
    - Separates unprivileged Staging/Build (scripts\Stage_Build_Sam_Att.ps1) from privileged Activation (-ActivateOnly).
    - Refuses running Staging/Build as NT AUTHORITY\SYSTEM (S-1-5-18).
    - During -ActivateOnly (Worker mode), NEVER runs npm or build commands.
    - Verifies staged-verification.json (.sha256) and file digests BEFORE stopping SamAttV2Standalone.
    - Creates a pre-activation SHA-256 snapshot via Backup_Sam_Att.ps1.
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
    [string]$ApprovedReleaseId = "",
    [string]$ApprovedReleasesPath = "",
    [string]$StagedReleaseDir = "",
    [string]$SourceArchivePath = "",
    [string]$RepositoryUrl = "",
    [string]$HostName = "10.2.0.23",
    [int]$HttpsPort = 4101,
    [string]$NodeExecutablePath = "",
    [string]$LockFilePath = "",
    [string]$ParentLockId = "",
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
        [Parameter(Mandatory = $true)][string]$TargetPath,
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

function Resolve-NodeExecutable {
    param([string]$ExplicitPath)
    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
        if (-not (Test-Path -LiteralPath $ExplicitPath)) {
            throw "NODE_EXECUTABLE_NOT_FOUND: -NodeExecutablePath '$ExplicitPath' does not exist."
        }
        return (Resolve-Path -LiteralPath $ExplicitPath).Path
    }
    if (-not [string]::IsNullOrWhiteSpace($env:NODE_EXECUTABLE_PATH) -and (Test-Path -LiteralPath $env:NODE_EXECUTABLE_PATH)) {
        return (Resolve-Path -LiteralPath $env:NODE_EXECUTABLE_PATH).Path
    }
    foreach ($cand in @("C:\Program Files\nodejs\node.exe", "D:\Program Files\nodejs\node.exe")) {
        if (Test-Path -LiteralPath $cand) { return $cand }
    }
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($null -ne $cmd) { return $cmd.Source }
    throw "NODE_NOT_FOUND: Node.js executable could not be located."
}

$AppDir      = Join-Path $SamAttRoot "App"
$ConfigDir   = Join-Path $SamAttRoot "Config"
$CertsDir    = Join-Path $SamAttRoot "Certs"
$LogsDir     = Join-Path $SamAttRoot "Logs"
$EnvFile     = Join-Path $ConfigDir ".env"
$CertFile    = Join-Path $CertsDir "server.crt"
$KeyFile     = Join-Path $CertsDir "server.key"
$StagingRoot = Join-Path $DeploymentsDir "staging"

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

$isDryRunMode = ($DryRun -or $WhatIfPreference)

if (-not [string]::IsNullOrWhiteSpace($TargetCommit)) {
    if ($TargetCommit.Trim() -notmatch '^[a-fA-F0-9]{40}$') {
        throw "INVALID_TARGET_COMMIT: -TargetCommit must be a 40-character hexadecimal Git SHA."
    }
    $TargetCommit = $TargetCommit.Trim().ToLowerInvariant()
}

if ($isDryRunMode) {
    Write-Host "[DRY-RUN] Would acquire shared lifecycle lock ($LockFilePath), verify isolated staging ($StagingRoot), snapshot $AppDir to $BackupRootDir, activate verified release preserving Config\.env and Certs, verify release-manifest.json commit, restart $ServiceName, and run strict HealthCheck on https://${HostName}:${HttpsPort}." -ForegroundColor Yellow
    exit 0
}

if ((Test-IsSystemIdentity) -and (-not $ActivateOnly)) {
    throw "BUILD_AS_SYSTEM_FORBIDDEN: Deploy_Sam_Att.ps1 running under NT AUTHORITY\SYSTEM must pass -ActivateOnly with a pre-staged directory."
}

$resolvedNodeExe = Resolve-NodeExecutable -ExplicitPath $NodeExecutablePath
$resolvedNodeDir = Split-Path -Parent $resolvedNodeExe
$env:NODE_EXECUTABLE_PATH = $resolvedNodeExe
if (-not [string]::IsNullOrWhiteSpace($resolvedNodeDir) -and (Test-Path -LiteralPath $resolvedNodeDir)) {
    $env:PATH = "${resolvedNodeDir};$($env:PATH)"
}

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

# Phase A: If not -ActivateOnly and no -StagedReleaseDir supplied, delegate build/test/preflight to unprivileged Stage_Build_Sam_Att.ps1 OUTSIDE AppDir
if ([string]::IsNullOrWhiteSpace($StagedReleaseDir)) {
    if ($ActivateOnly) {
        throw "STAGED_RELEASE_DIR_REQUIRED: -ActivateOnly requires -StagedReleaseDir."
    }
    if ([string]::IsNullOrWhiteSpace($ApprovedReleaseId)) {
        if (-not [string]::IsNullOrWhiteSpace($TargetCommit)) {
            $pol = Get-Content -LiteralPath $ApprovedReleasesPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $matched = @($pol.approvedReleases) | Where-Object { ([string]$_.commitSha).Trim().ToLowerInvariant() -eq $TargetCommit } | Select-Object -First 1
            if ($null -eq $matched) {
                throw "RELEASE_NOT_APPROVED: No approved release in '$ApprovedReleasesPath' matches commit '$TargetCommit'."
            }
            $ApprovedReleaseId = [string]$matched.id
        } else {
            throw "APPROVED_RELEASE_ID_REQUIRED: Specify -ApprovedReleaseId or -TargetCommit matching an approved release in '$ApprovedReleasesPath'."
        }
    }

    $stageScript = Join-Path $PSScriptRoot "scripts\Stage_Build_Sam_Att.ps1"
    if (-not (Test-Path -LiteralPath $stageScript)) {
        $stageScript = Join-Path $AppDir "scripts\Stage_Build_Sam_Att.ps1"
    }
    if (-not (Test-Path -LiteralPath $stageScript)) {
        throw "STAGE_SCRIPT_MISSING: Could not find scripts\Stage_Build_Sam_Att.ps1"
    }

    $stageArgs = @{
        SamAttRoot           = $SamAttRoot
        DeploymentsDir       = $DeploymentsDir
        ApprovedReleasesPath = $ApprovedReleasesPath
        ApprovedReleaseId    = $ApprovedReleaseId
        Branch               = $Branch
        NodeExecutablePath   = $resolvedNodeExe
        Json                 = $true
    }
    if (-not [string]::IsNullOrWhiteSpace($TargetCommit)) { $stageArgs["TargetCommit"] = $TargetCommit }
    if (-not [string]::IsNullOrWhiteSpace($SourceArchivePath)) { $stageArgs["SourceArchivePath"] = $SourceArchivePath }
    if (-not [string]::IsNullOrWhiteSpace($RepositoryUrl)) { $stageArgs["RepositoryUrl"] = $RepositoryUrl }

    $stageRaw = & $stageScript @stageArgs
    if ($LASTEXITCODE -ne 0) {
        throw "ISOLATED_STAGING_FAILED: Staging failed before touching Active App or Service (ExitCode=$LASTEXITCODE)."
    }
    $stageMeta = ($stageRaw | Out-String) | ConvertFrom-Json
    $StagedReleaseDir = [string]$stageMeta.stagedReleaseDir
}

# Phase B: Verify Staged Release confinement & integrity BEFORE acquiring lock / stopping service
if (-not (Test-Path -LiteralPath $StagingRoot)) {
    throw "STAGING_ROOT_MISSING: '$StagingRoot' does not exist."
}
$canonicalStagingRoot = [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $StagingRoot -Force).FullName).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
$canonicalStagedDir   = [System.IO.Path]::GetFullPath($StagedReleaseDir)
if (-not $canonicalStagedDir.StartsWith($canonicalStagingRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "PATH_TRAVERSAL_BLOCKED: StagedReleaseDir '$canonicalStagedDir' is outside StagingRoot '$canonicalStagingRoot'."
}
Assert-NoReparsePoint -TargetPath $canonicalStagedDir

$cliStageScript = Join-Path $AppDir "backend\src\modules\deployment\cli-stage.ts"
if (-not (Test-Path -LiteralPath $cliStageScript)) {
    $cliStageScript = Join-Path $canonicalStagedDir "app\backend\src\modules\deployment\cli-stage.ts"
}
if (-not (Test-Path -LiteralPath $cliStageScript)) {
    throw "STAGE_CLI_MISSING: Could not find backend\src\modules\deployment\cli-stage.ts"
}

Write-Host "[1/6] Verifying staged release integrity before stopping service..." -ForegroundColor Cyan
$verifyArgs = @("--import", "tsx", $cliStageScript, "verify-staged", "--policy", $ApprovedReleasesPath, "--staged-dir", $canonicalStagedDir)
if (-not [string]::IsNullOrWhiteSpace($ApprovedReleaseId)) {
    $verifyArgs += @("--release-id", $ApprovedReleaseId)
}
$verifyRaw = & $resolvedNodeExe @verifyArgs
if ($LASTEXITCODE -ne 0) {
    throw "STAGED_VERIFICATION_FAILED: Pre-activation verification of '$canonicalStagedDir' failed (Active App and Service left untouched)."
}
$verifyMeta         = ($verifyRaw | Out-String) | ConvertFrom-Json
$verifiedAppDir     = [string]$verifyMeta.stagedAppDir
$verifiedCommit     = ([string]$verifyMeta.commitSha).Trim().ToLowerInvariant()
$verifiedVersion    = [string]$verifyMeta.version
$verifiedReleaseId  = [string]$verifyMeta.approvedReleaseId
if (-not [string]::IsNullOrWhiteSpace($TargetCommit) -and $verifiedCommit -ne $TargetCommit) {
    throw "COMMIT_MISMATCH: Verified staged commit '$verifiedCommit' != expected '$TargetCommit'."
}

$lifecycleLockModule = Join-Path $PSScriptRoot "scripts\LifecycleLock.ps1"
if (-not (Test-Path -LiteralPath $lifecycleLockModule)) {
    $lifecycleLockModule = Join-Path $AppDir "scripts\LifecycleLock.ps1"
}
if (-not (Test-Path -LiteralPath $lifecycleLockModule)) {
    throw "LIFECYCLE_LOCK_ENGINE_MISSING: Could not find scripts\LifecycleLock.ps1"
}
. $lifecycleLockModule

$lockHandle = Acquire-AtomicLifecycleLock -Path $LockFilePath -Operation "DEPLOY" -InheritedLockId $ParentLockId
$fullSnapshotDir = $null
$serviceStoppedForActivation = $false

try {
    # Capture SHA-256 fingerprints of Config\.env and Certs BEFORE activation
    $preEnvSha  = Get-FileSha256OrNull -FilePath $EnvFile
    $preCertSha = Get-FileSha256OrNull -FilePath $CertFile
    $preKeySha  = Get-FileSha256OrNull -FilePath $KeyFile

    # Step 2: Pre-Activation Application Snapshot via Backup_Sam_Att.ps1
    Write-Host "[2/6] Creating Pre-Activation Application Snapshot with SHA-256 Manifest..." -ForegroundColor Cyan
    $backupScript = Join-Path $PSScriptRoot "Backup_Sam_Att.ps1"
    if (-not (Test-Path -LiteralPath $backupScript)) {
        $backupScript = Join-Path $AppDir "Backup_Sam_Att.ps1"
    }
    $backupJson = & $backupScript -SamAttRoot $SamAttRoot -BackupRootDir $BackupRootDir -DeploymentsDir $DeploymentsDir -LockFilePath $LockFilePath -ParentLockId $lockHandle.lockId -Json
    if ($LASTEXITCODE -ne 0) {
        throw "PRE_DEPLOY_BACKUP_FAILED: Failed to create application snapshot before activation."
    }
    $backupMeta = $backupJson | ConvertFrom-Json
    $fullSnapshotDir = Join-Path $BackupRootDir ([string]$backupMeta.snapshotName)
    Write-Host "  Snapshot created: $fullSnapshotDir ($($backupMeta.requiredFilesCount) files hashed)" -ForegroundColor Green

    # Step 3: Stop ONLY SamAttV2Standalone Service
    Write-Host "[3/6] Stopping Windows Service '$ServiceName'..." -ForegroundColor Cyan
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($null -eq $svc) {
        throw "SERVICE_NOT_INSTALLED: Windows Service '$ServiceName' is not installed."
    }
    if ($svc.Status -eq "Running") {
        Stop-Service -Name $ServiceName -Force -ErrorAction Stop
        $serviceStoppedForActivation = $true
        Start-Sleep -Seconds 3
    }

    # Step 4: Mirror Verified Staged Application into Active AppDir (no .git, preserve Config\ Certs\ Logs\)
    Write-Host "[4/6] Activating verified release '$verifiedReleaseId' ($verifiedCommit) into $AppDir..." -ForegroundColor Cyan
    $roboArgs = @(
        $verifiedAppDir,
        $AppDir,
        "/MIR",
        "/XJ",
        "/XD", ".git", "Config", "Certs", "Logs",
        "/XF", ".env", ".env.*", "*.key", "*.crt",
        "/NFL", "/NDL", "/NJH", "/NJS", "/NC", "/NS"
    )
    & robocopy @roboArgs | Out-Null
    if ($LASTEXITCODE -ge 8) {
        throw "ACTIVATION_ROBOCOPY_FAILED: Robocopy exited with error code $LASTEXITCODE"
    }
    $global:LASTEXITCODE = 0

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
    Write-Host "[5/6] Starting Windows Service '$ServiceName'..." -ForegroundColor Cyan
    Start-Service -Name $ServiceName -ErrorAction Stop
    $serviceStoppedForActivation = $false
    Start-Sleep -Seconds 5

    # Step 6: Strict Post-Activation HealthCheck
    Write-Host "[6/6] Running Strict Production Health Check..." -ForegroundColor Cyan
    $healthScript = Join-Path $PSScriptRoot "HealthCheck_Sam_Att.ps1"
    if (-not (Test-Path -LiteralPath $healthScript)) {
        $healthScript = Join-Path $AppDir "HealthCheck_Sam_Att.ps1"
    }
    $hcParams = @{
        HostName        = $HostName
        Port            = $HttpsPort
        ServiceName     = $ServiceName
        AppDir          = $AppDir
        ExpectedVersion = $verifiedVersion
        ExpectedCommit  = $verifiedCommit
    }
    & $healthScript @hcParams
    if ($LASTEXITCODE -ne 0) {
        throw "POST_DEPLOY_HEALTHCHECK_FAILED: Strict HealthCheck failed after activating commit $verifiedCommit."
    }

    Write-Host "[PASS] Activated and verified release '$verifiedReleaseId' (Version=$verifiedVersion, Commit=$verifiedCommit)." -ForegroundColor Green
    exit 0
} catch {
    $errMsg = $_.Exception.Message
    Write-Host "[ERROR] Activation failed: $errMsg" -ForegroundColor Red
    if ($null -ne $fullSnapshotDir -and (Test-Path -LiteralPath $fullSnapshotDir)) {
        Write-Host "[ROLLBACK] Initiating automatic application rollback from $fullSnapshotDir..." -ForegroundColor Yellow
        $rollbackScript = Join-Path $PSScriptRoot "Rollback_Sam_Att.ps1"
        if (-not (Test-Path -LiteralPath $rollbackScript)) {
            $rollbackScript = Join-Path $AppDir "Rollback_Sam_Att.ps1"
        }
        if (Test-Path -LiteralPath $rollbackScript) {
            & $rollbackScript -SamAttRoot $SamAttRoot -BackupRootDir $BackupRootDir -DeploymentsDir $DeploymentsDir -SnapshotDir $fullSnapshotDir -ServiceName $ServiceName -HostName $HostName -HttpsPort $HttpsPort -LockFilePath $LockFilePath -ParentLockId $lockHandle.lockId
        }
    }
    exit 1
} finally {
    Release-AtomicLifecycleLock -Path $LockFilePath -LockHandle $lockHandle
}
