<#
.SYNOPSIS
    Sam_Att V2 Standalone - Canonical Production Safe Deployment & Upgrade Script (Deploy_Sam_Att.ps1)
.DESCRIPTION
    Performs a safe, application-only update on Windows Server 2025:
    1. Acquires Shared Lifecycle Lock (D:\Deployments\Sam_Att\lifecycle.lock).
    2. Creates a full SHA-256 verified Application Snapshot via Backup_Sam_Att.ps1.
    3. Fetches and resets/pulls latest code from Git (or stages from source folder) without touching Config\.env or Certs.
    4. Runs npm ci ONLY when package-lock.json SHA-256 hash changed or node_modules is missing.
    5. Runs npm run typecheck and npm run build (Checking $LASTEXITCODE at every step).
    6. Runs Read-Only Database Preflight (npm run db:preflight) -- NEVER runs DDL migrations automatically.
    7. Restarts ONLY SamAttV2Standalone service (never kills global node.exe, never touches IIS).
    8. Runs strict HealthCheck_Sam_Att.ps1 (verifying TLS trust, SAN 10.2.0.23, Windows Service PID ownership,
       Database readiness, and ExpectedVersion/ExpectedCommit).
    9. Automatically triggers Rollback_Sam_Att.ps1 (with pre-stop SHA-256 manifest verification) if build,
       preflight, service restart, or health check fails.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [string]$BackupRootDir = "D:\Backups\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$Branch = "main",
    [string]$TargetCommit = "",
    [string]$HostName = "10.2.0.23",
    [int]$HttpsPort = 4101,
    [string]$NodeExecutablePath = "",
    [string]$LockFilePath = "",
    [string]$ParentLockId = "",
    [switch]$ForceNpmInstall,
    [switch]$SkipGitPull,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

$AppDir     = Join-Path $SamAttRoot "App"
$ConfigDir  = Join-Path $SamAttRoot "Config"
$LogsDir    = Join-Path $SamAttRoot "Logs"
$EnvFile    = Join-Path $ConfigDir ".env"
if ([string]::IsNullOrWhiteSpace($LockFilePath)) {
    $LockFilePath = Join-Path $DeploymentsDir "lifecycle.lock"
}
$isDryRunMode = ($DryRun -or $WhatIfPreference)

if (-not [string]::IsNullOrWhiteSpace($TargetCommit)) {
    if ($TargetCommit.Trim() -notmatch '^[a-fA-F0-9]{40}$') {
        throw "INVALID_TARGET_COMMIT: -TargetCommit must be a 40-character hexadecimal Git SHA."
    }
    $TargetCommit = $TargetCommit.Trim().ToLowerInvariant()
}

function Resolve-NodeExecutable {
    param([string]$ExplicitPath)
    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
        if (-not (Test-Path $ExplicitPath)) {
            throw "NODE_EXECUTABLE_NOT_FOUND: -NodeExecutablePath '$ExplicitPath' does not exist."
        }
        return (Resolve-Path $ExplicitPath).Path
    }
    if (-not [string]::IsNullOrWhiteSpace($env:NODE_EXECUTABLE_PATH) -and (Test-Path $env:NODE_EXECUTABLE_PATH)) {
        return (Resolve-Path $env:NODE_EXECUTABLE_PATH).Path
    }
    $candidates = @(
        "C:\Program Files\nodejs\node.exe",
        "D:\Program Files\nodejs\node.exe"
    )
    foreach ($cand in $candidates) {
        if (Test-Path $cand) { return $cand }
    }
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($null -ne $cmd) { return $cmd.Source }
    throw "NODE_NOT_FOUND: Node.js executable could not be located."
}

function Invoke-NativeCliSafe {
    param(
        [Parameter(Mandatory = $true)][string]$Executable,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [Parameter(Mandatory = $true)][string]$FailureCode
    )
    & $Executable @Arguments
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0) {
        throw "${FailureCode}: Command '$Executable $($Arguments -join ' ')' exited with code $exitCode."
    }
}

function Write-SamAttReleaseManifest {
    param(
        [Parameter(Mandatory = $true)][string]$TargetAppDir,
        [string]$Provenance = "Deploy_Sam_Att.ps1",
        [string]$CommitShaOverride = ""
    )
    $pkgVersion = "2.0.0"
    $pkgPath = Join-Path $TargetAppDir "package.json"
    if (Test-Path $pkgPath) {
        try {
            $pkgObj = Get-Content -Path $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($pkgObj.version) { $pkgVersion = [string]$pkgObj.version }
        } catch {}
    }
    $commitSha = "unknown"
    if (-not [string]::IsNullOrWhiteSpace($CommitShaOverride) -and $CommitShaOverride -match '^[a-fA-F0-9]{7,40}$') {
        $commitSha = $CommitShaOverride.Trim()
    } elseif (Test-Path (Join-Path $TargetAppDir ".git")) {
        try {
            $gitOut = & git -C $TargetAppDir rev-parse HEAD 2>$null
            if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($gitOut)) {
                $commitSha = ($gitOut | Select-Object -First 1).Trim()
            }
        } catch {}
    }
    $shortSha = if ($commitSha -ne "unknown" -and $commitSha.Length -ge 8) { $commitSha.Substring(0, 8) } else { "nogit" }
    $manifestObj = [ordered]@{
        serviceName    = "Sam_Att V2 Standalone"
        version        = $pkgVersion
        releaseId      = "v$pkgVersion-$shortSha"
        commitSha      = $commitSha
        buildTimestamp = (Get-Date).ToUniversalTime().ToString("o")
        provenance     = $Provenance
    }
    $manifestPath = Join-Path $TargetAppDir "release-manifest.json"
    $manifestJson = ($manifestObj | ConvertTo-Json -Depth 4) + "`n"
    [System.IO.File]::WriteAllText($manifestPath, $manifestJson, [System.Text.UTF8Encoding]::new($false))
}

if ($isDryRunMode) {
    Write-Host "[DRY-RUN] Would acquire shared lifecycle lock ($LockFilePath), create SHA-256 snapshot in $BackupRootDir, update $AppDir (branch $Branch$(if ($TargetCommit) { ", commit $TargetCommit" })), verify TypeScript & Vite build, write release-manifest.json, run read-only DB preflight, restart $ServiceName, and run strict HTTPS HealthCheck on https://${HostName}:${HttpsPort}." -ForegroundColor Yellow
    exit 0
}

$resolvedNodeExe = Resolve-NodeExecutable -ExplicitPath $NodeExecutablePath
$resolvedNodeDir = Split-Path -Parent $resolvedNodeExe
$resolvedNpmCmd  = Join-Path $resolvedNodeDir "npm.cmd"
if (-not (Test-Path $resolvedNpmCmd)) {
    $npmInPath = Get-Command npm -ErrorAction SilentlyContinue
    $resolvedNpmCmd = if ($null -ne $npmInPath) { $npmInPath.Source } else { "npm" }
}
$env:NODE_EXECUTABLE_PATH = $resolvedNodeExe
if (-not [string]::IsNullOrWhiteSpace($resolvedNodeDir) -and (Test-Path $resolvedNodeDir)) {
    $env:PATH = "${resolvedNodeDir};$($env:PATH)"
}

$lifecycleLockModule = Join-Path $PSScriptRoot "scripts\LifecycleLock.ps1"
if (-not (Test-Path $lifecycleLockModule)) {
    $lifecycleLockModule = Join-Path $AppDir "scripts\LifecycleLock.ps1"
}
if (-not (Test-Path $lifecycleLockModule)) {
    throw "LIFECYCLE_LOCK_ENGINE_MISSING: Could not find scripts\LifecycleLock.ps1"
}
. $lifecycleLockModule

$lockHandle = Acquire-AtomicLifecycleLock -Path $LockFilePath -Operation "DEPLOY" -InheritedLockId $ParentLockId
$snapshotDir = $null
$fullSnapshotDir = $null

try {
    if (-not (Test-Path $AppDir)) {
        throw "APP_DIR_NOT_FOUND: $AppDir does not exist. Run Install_Sam_Att.ps1 first."
    }

    # Step 1: Create Pre-Deployment SHA-256 Verified Application Snapshot (FIX 05)
    Write-Host "[1/8] Creating Pre-Deployment Application Snapshot with SHA-256 File Manifest..." -ForegroundColor Cyan
    $backupScript = Join-Path $AppDir "Backup_Sam_Att.ps1"
    if (-not (Test-Path $backupScript)) {
        $backupScript = Join-Path $PSScriptRoot "Backup_Sam_Att.ps1"
    }
    $backupJson = & $backupScript -SamAttRoot $SamAttRoot -BackupRootDir $BackupRootDir -DeploymentsDir $DeploymentsDir -LockFilePath $LockFilePath -ParentLockId $lockHandle.lockId -Json
    if ($LASTEXITCODE -ne 0) {
        throw "PRE_DEPLOY_BACKUP_FAILED: Failed to create application snapshot before deployment."
    }
    $backupMeta = $backupJson | ConvertFrom-Json
    $snapshotDir = $backupMeta.snapshotName
    $fullSnapshotDir = Join-Path $BackupRootDir $snapshotDir
    Write-Host "  Snapshot created: $fullSnapshotDir ($($backupMeta.requiredFilesCount) files hashed)" -ForegroundColor Green

    Push-Location $AppDir
    try {
        $lockFileBefore = ""
        if (Test-Path "package-lock.json") {
            $lockFileBefore = (Get-FileHash "package-lock.json" -Algorithm SHA256).Hash
        }

        # Step 2: Pull Latest Source Code from Git (or exact TargetCommit if specified)
        if (-not $SkipGitPull -and (Test-Path ".git")) {
            Write-Host "[2/8] Fetching latest source code from Git ($Branch)..." -ForegroundColor Cyan
            Invoke-NativeCliSafe -Executable "git" -Arguments @("fetch", "origin", $Branch) -FailureCode "GIT_FETCH_FAILED"
            if (-not [string]::IsNullOrWhiteSpace($TargetCommit)) {
                Invoke-NativeCliSafe -Executable "git" -Arguments @("checkout", "--detach", $TargetCommit) -FailureCode "GIT_CHECKOUT_TARGET_FAILED"
            } else {
                Invoke-NativeCliSafe -Executable "git" -Arguments @("reset", "--hard", "origin/$Branch") -FailureCode "GIT_RESET_FAILED"
            }
        } else {
            Write-Host "[2/8] Skipping Git pull." -ForegroundColor Gray
        }

        $targetCommitResolved = ""
        if (Test-Path ".git") {
            $gitHead = & git rev-parse HEAD 2>$null
            if ($LASTEXITCODE -eq 0 -and $gitHead) {
                $targetCommitResolved = ($gitHead | Select-Object -First 1).Trim()
            }
        }
        if ([string]::IsNullOrWhiteSpace($targetCommitResolved) -and (Test-Path "release-manifest.json")) {
            try {
                $relManifest = Get-Content "release-manifest.json" -Raw -Encoding UTF8 | ConvertFrom-Json
                if ($relManifest.commitSha -and $relManifest.commitSha -ne "unknown") {
                    $targetCommitResolved = [string]$relManifest.commitSha
                }
            } catch {}
        }
        $targetVersion = ""
        if (Test-Path "package.json") {
            try {
                $pkgObj = Get-Content "package.json" -Raw -Encoding UTF8 | ConvertFrom-Json
                if ($pkgObj.version) { $targetVersion = [string]$pkgObj.version }
            } catch {}
        }

        # Step 3: Conditional npm ci
        $lockFileAfter = ""
        if (Test-Path "package-lock.json") {
            $lockFileAfter = (Get-FileHash "package-lock.json" -Algorithm SHA256).Hash
        }
        $needNpmCi = $ForceNpmInstall -or (-not (Test-Path "node_modules")) -or (-not (Test-Path "node_modules\tsx")) -or ($lockFileBefore -ne $lockFileAfter)
        if ($needNpmCi) {
            Write-Host "[3/8] Installing dependencies (npm ci via $resolvedNpmCmd)..." -ForegroundColor Cyan
            Invoke-NativeCliSafe -Executable $resolvedNpmCmd -Arguments @("ci", "--no-audit", "--no-fund") -FailureCode "NPM_CI_FAILED"
        } else {
            Write-Host "[3/8] package-lock.json unchanged; skipping npm ci." -ForegroundColor Gray
        }

        # Step 4: TypeScript Verification
        Write-Host "[4/8] Running TypeScript verification (npm run typecheck)..." -ForegroundColor Cyan
        Invoke-NativeCliSafe -Executable $resolvedNpmCmd -Arguments @("run", "typecheck") -FailureCode "TYPECHECK_FAILED"

        # Step 5: Build Production Frontend & Write Release Manifest (A7)
        Write-Host "[5/8] Building production frontend (npm run build)..." -ForegroundColor Cyan
        Invoke-NativeCliSafe -Executable $resolvedNpmCmd -Arguments @("run", "build") -FailureCode "VITE_BUILD_FAILED"
        Write-SamAttReleaseManifest -TargetAppDir $AppDir -Provenance "Deploy_Sam_Att.ps1" -CommitShaOverride $targetCommitResolved

        # Step 6: Read-Only Database Schema Preflight
        Write-Host "[6/8] Running Read-Only Database Preflight (using $resolvedNodeExe)..." -ForegroundColor Cyan
        if (Test-Path $EnvFile) {
            $env:SAM_ATT_ENV_PATH = $EnvFile
        }
        Invoke-NativeCliSafe -Executable $resolvedNodeExe -Arguments @("--import", "tsx", "backend/src/database/cli-preflight.ts") -FailureCode "DATABASE_PREFLIGHT_FAILED"
    } finally {
        Pop-Location
    }

    # Step 7: Restart Only SamAttV2Standalone Service
    Write-Host "[7/8] Restarting Windows Service '$ServiceName'..." -ForegroundColor Cyan
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($null -eq $svc) {
        throw "SERVICE_NOT_INSTALLED: Windows Service '$ServiceName' is not installed."
    }
    if ($svc.Status -eq "Running") {
        Stop-Service -Name $ServiceName -Force -ErrorAction Stop
        Start-Sleep -Seconds 3
    }
    Start-Service -Name $ServiceName -ErrorAction Stop
    Start-Sleep -Seconds 5

    # Step 8: Post-Deploy Strict HealthCheck (FIX 01 & FIX 03)
    Write-Host "[8/8] Verifying Strict Production Health Check..." -ForegroundColor Cyan
    $healthScript = Join-Path $AppDir "HealthCheck_Sam_Att.ps1"
    if (-not (Test-Path $healthScript)) {
        $healthScript = Join-Path $PSScriptRoot "HealthCheck_Sam_Att.ps1"
    }
    $hcParams = @{
        HostName    = $HostName
        Port        = $HttpsPort
        ServiceName = $ServiceName
        AppDir      = $AppDir
    }
    if (-not [string]::IsNullOrWhiteSpace($targetVersion)) { $hcParams["ExpectedVersion"] = $targetVersion }
    if (-not [string]::IsNullOrWhiteSpace($targetCommitResolved)) { $hcParams["ExpectedCommit"] = $targetCommitResolved }
    & $healthScript @hcParams
    if ($LASTEXITCODE -ne 0) {
        throw "POST_DEPLOY_HEALTHCHECK_FAILED: Strict Health check failed after service restart."
    }

    Write-Host "[PASS] Deployment completed and verified (Version=$targetVersion, Commit=$targetCommitResolved)." -ForegroundColor Green
    exit 0
} catch {
    $errMsg = $_.Exception.Message
    Write-Host "[ERROR] Deployment failed: $errMsg" -ForegroundColor Red
    if ($null -ne $fullSnapshotDir -and (Test-Path $fullSnapshotDir)) {
        Write-Host "[ROLLBACK] Initiating automatic application rollback from $fullSnapshotDir..." -ForegroundColor Yellow
        $rollbackScript = Join-Path $AppDir "Rollback_Sam_Att.ps1"
        if (-not (Test-Path $rollbackScript)) {
            $rollbackScript = Join-Path $PSScriptRoot "Rollback_Sam_Att.ps1"
        }
        if (Test-Path $rollbackScript) {
            & $rollbackScript -SamAttRoot $SamAttRoot -BackupRootDir $BackupRootDir -DeploymentsDir $DeploymentsDir -SnapshotDir $fullSnapshotDir -ServiceName $ServiceName -HostName $HostName -HttpsPort $HttpsPort -LockFilePath $LockFilePath -ParentLockId $lockHandle.lockId
        }
    }
    exit 1
} finally {
    Release-AtomicLifecycleLock -Path $LockFilePath -LockHandle $lockHandle
}
