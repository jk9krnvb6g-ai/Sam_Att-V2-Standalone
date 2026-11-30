<#
.SYNOPSIS
    Sam_Att V2 Standalone - Safe Application-Only Rollback Utility (Pre-Stop SHA-256 Integrity Verification)
.DESCRIPTION
    Restores Sam_Att V2 Standalone application files from a verified snapshot in D:\Backups\Sam_Att:
    1. Acquires Shared Lifecycle Lock (D:\Deployments\Sam_Att\lifecycle.lock).
    2. Selects requested snapshot, Last Known Good Release (last_known_good.json), or latest valid snapshot.
    3. VERIFIES snapshot completeness, backup-manifest.json.sha256, and EVERY file's SHA-256 hash
       against backup-manifest.json BEFORE stopping SamAttV2Standalone service (FIX 05).
       - If any file is missing or any SHA-256 hash mismatches, aborts immediately before stopping service.
    4. Stops ONLY SamAttV2Standalone service (never kills global node.exe, never touches IIS).
    5. Restores application files to D:\WebApps\Sam_Att\App while strictly preserving
       D:\WebApps\Sam_Att\Config\.env and D:\WebApps\Sam_Att\Certs.
    6. NEVER restores or modifies any database.
    7. Starts SamAttV2Standalone and runs strict HealthCheck_Sam_Att.ps1.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [string]$BackupRootDir = "D:\Backups\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$SnapshotDir = "",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$HostName = "10.2.0.23",
    [int]$HttpsPort = 4101,
    [string]$LockFilePath = "",
    [string]$ParentLockId = "",
    [string]$ApprovedReleasesPath = "",
    [switch]$RequireApprovedRelease,
    [switch]$UseLastKnownGood,
    [switch]$DryRun,
    [switch]$SkipServiceRestart
)

$ErrorActionPreference = "Stop"

$AppDir    = Join-Path $SamAttRoot "App"
$ConfigDir = Join-Path $SamAttRoot "Config"
$CertsDir  = Join-Path $SamAttRoot "Certs"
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

function Test-SnapshotIntegrityBeforeStop {
    param([string]$TargetSnapshotDir)

    if (-not (Test-Path $TargetSnapshotDir)) {
        throw "SNAPSHOT_NOT_FOUND: Snapshot directory $TargetSnapshotDir does not exist."
    }
    Assert-NoReparsePoint -TargetPath $TargetSnapshotDir
    $appSnapDir = Join-Path $TargetSnapshotDir "AppSnapshot"
    $manifestPath = Join-Path $TargetSnapshotDir "backup-manifest.json"
    $manifestShaFile = "$manifestPath.sha256"

    if (-not (Test-Path $appSnapDir)) {
        throw "INVALID_SNAPSHOT: Missing AppSnapshot directory in $TargetSnapshotDir"
    }
    Assert-NoReparsePoint -TargetPath $appSnapDir
    if (-not (Test-Path $manifestPath)) {
        throw "INVALID_SNAPSHOT_MANIFEST: Missing backup-manifest.json in $TargetSnapshotDir"
    }
    Assert-NoReparsePoint -TargetPath $manifestPath
    if (-not (Test-Path $manifestShaFile)) {
        throw "INVALID_SNAPSHOT_CHECKSUM: Missing backup-manifest.json.sha256 in $TargetSnapshotDir"
    }

    $expectedManifestHash = (Get-Content $manifestShaFile -Raw).Trim()
    $actualManifestHash = (Get-FileHash -Path $manifestPath -Algorithm SHA256).Hash
    if ($expectedManifestHash -ne $actualManifestHash) {
        throw "SNAPSHOT_MANIFEST_CHECKSUM_MISMATCH: Snapshot manifest hash mismatch (expected $expectedManifestHash, got $actualManifestHash)."
    }

    $manifest = Get-Content $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json

    $canonicalAppSnapRoot = [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $appSnapDir -Force).FullName).TrimEnd('\', '/')
    $canonicalRootPrefix  = $canonicalAppSnapRoot + [System.IO.Path]::DirectorySeparatorChar

    # Verify core required files exist in snapshot
    $coreRequired = @("package.json", "server.ts")
    foreach ($reqRel in $coreRequired) {
        $fullReq = Join-Path $canonicalAppSnapRoot ($reqRel.Replace('/', '\'))
        if (-not (Test-Path -LiteralPath $fullReq)) {
            throw "SNAPSHOT_INCOMPLETE: Missing required core file '$reqRel' in $canonicalAppSnapRoot"
        }
    }

    if ($null -eq $manifest.files -or $manifest.files.Count -eq 0) {
        throw "SNAPSHOT_MANIFEST_FILES_EMPTY: backup-manifest.json does not contain a valid 'files' SHA-256 manifest array."
    }

    if ($manifest.requiredFilesCount -and ($manifest.files.Count -ne [int]$manifest.requiredFilesCount)) {
        throw "SNAPSHOT_FILE_COUNT_MISMATCH: Manifest declares requiredFilesCount=$($manifest.requiredFilesCount) but lists $($manifest.files.Count) files."
    }

    $verifiedCount = 0
    foreach ($entry in $manifest.files) {
        $rel = [string]$entry.relativePath
        $expectedSha = [string]$entry.sha256
        if ([string]::IsNullOrWhiteSpace($rel) -or [string]::IsNullOrWhiteSpace($expectedSha)) {
            throw "SNAPSHOT_MANIFEST_CORRUPT_ENTRY: File entry in backup-manifest.json is missing relativePath or sha256."
        }
        $normalizedRel = $rel.Replace('\', '/')
        if ([System.IO.Path]::IsPathRooted($rel) -or
            $normalizedRel.StartsWith("/") -or
            $normalizedRel.Contains(":") -or
            ($normalizedRel -split '/' | Where-Object { $_ -eq ".." -or $_ -eq "." -or $_ -eq "" })) {
            throw "SNAPSHOT_PATH_TRAVERSAL_REJECTED: Manifest entry relativePath '$rel' is invalid, rooted, or contains path traversal."
        }
        $candidatePath = [System.IO.Path]::GetFullPath((Join-Path $canonicalAppSnapRoot ($normalizedRel.Replace('/', '\'))))
        if (-not $candidatePath.StartsWith($canonicalRootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "SNAPSHOT_PATH_TRAVERSAL_REJECTED: Manifest entry '$rel' resolves outside AppSnapshot ('$candidatePath')."
        }
        if (-not (Test-Path -LiteralPath $candidatePath -PathType Leaf)) {
            throw "SNAPSHOT_FILE_MISSING: Required file '$rel' listed in manifest is missing from $canonicalAppSnapRoot."
        }
        $actualSha = (Get-FileHash -LiteralPath $candidatePath -Algorithm SHA256).Hash
        if (-not $actualSha.Equals($expectedSha, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "SNAPSHOT_FILE_HASH_MISMATCH: File '$rel' failed SHA-256 verification (expected $expectedSha, got $actualSha)."
        }
        $verifiedCount++
    }

    return @{
        manifest      = $manifest
        appSnapDir    = $canonicalAppSnapRoot
        verifiedFiles = $verifiedCount
    }
}

# Resolve target snapshot directory
if ([string]::IsNullOrWhiteSpace($SnapshotDir)) {
    $lkgPath = Join-Path $BackupRootDir "last_known_good.json"
    if ($UseLastKnownGood -and (Test-Path $lkgPath)) {
        $lkg = Get-Content $lkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($lkg.snapshotDir -and (Test-Path $lkg.snapshotDir)) {
            $SnapshotDir = [string]$lkg.snapshotDir
        }
    }
    if ([string]::IsNullOrWhiteSpace($SnapshotDir)) {
        if (-not (Test-Path $BackupRootDir)) {
            throw "BACKUP_ROOT_NOT_FOUND: $BackupRootDir does not exist."
        }
        $latest = Get-ChildItem -Path $BackupRootDir -Directory -Filter "app_snapshot_*" | Sort-Object CreationTime -Descending | Select-Object -First 1
        if ($null -eq $latest) {
            throw "NO_SNAPSHOTS_AVAILABLE: No application snapshots found in $BackupRootDir"
        }
        $SnapshotDir = $latest.FullName
    }
}

# Verify snapshot integrity BEFORE acquiring lock or stopping service in DryRun, and before stopping service in real run
$verifiedSnapshot = Test-SnapshotIntegrityBeforeStop -TargetSnapshotDir $SnapshotDir
$manifest = $verifiedSnapshot.manifest
$appSnapDir = $verifiedSnapshot.appSnapDir

if ($RequireApprovedRelease) {
    if (-not (Test-Path -LiteralPath $ApprovedReleasesPath)) {
        throw "POLICY_MISSING: Approved releases policy '$ApprovedReleasesPath' not found for rollback verification."
    }
    Assert-NoReparsePoint -TargetPath $ApprovedReleasesPath
    $pol = Get-Content -LiteralPath $ApprovedReleasesPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $snapCommit = ([string]$manifest.commitHash).Trim().ToLowerInvariant()
    $matchedRel = @($pol.approvedReleases) | Where-Object { ([string]$_.commitSha).Trim().ToLowerInvariant() -eq $snapCommit -and $_.rollbackAllowed -eq $true } | Select-Object -First 1
    if ($null -eq $matchedRel) {
        throw "ROLLBACK_NOT_APPROVED: Snapshot commit '$snapCommit' is not marked rollbackAllowed=true in '$ApprovedReleasesPath'."
    }
}

if ($isDryRunMode) {
    Write-Host "[DRY-RUN] Verified snapshot integrity ($($verifiedSnapshot.verifiedFiles) files SHA-256 matched) for $SnapshotDir (Version=$($manifest.version), Commit=$($manifest.commitHash)). Would restore to $AppDir without modifying Config\.env, Certs, or MySQL database." -ForegroundColor Yellow
    exit 0
}

$bootstrapHelper = Join-Path $PSScriptRoot "scripts\BootstrapRuntime.ps1"
if (-not (Test-Path -LiteralPath $bootstrapHelper)) {
    $bootstrapHelper = Join-Path $AppDir "scripts\BootstrapRuntime.ps1"
}
if (-not (Test-Path -LiteralPath $bootstrapHelper)) {
    throw "BOOTSTRAP_HELPER_MISSING: Could not find scripts\BootstrapRuntime.ps1"
}
. $bootstrapHelper

$lifecycleLockModule = Join-Path $PSScriptRoot "scripts\LifecycleLock.ps1"
if (-not (Test-Path $lifecycleLockModule)) {
    $lifecycleLockModule = Join-Path $AppDir "scripts\LifecycleLock.ps1"
}
if (-not (Test-Path $lifecycleLockModule)) {
    throw "LIFECYCLE_LOCK_ENGINE_MISSING: Could not find scripts\LifecycleLock.ps1"
}
. $lifecycleLockModule

$lockHandle = Acquire-AtomicLifecycleLock -Path $LockFilePath -Operation "ROLLBACK" -InheritedLockId $ParentLockId

try {
    Write-Host "=================================================================" -ForegroundColor Yellow
    Write-Host " Sam_Att V2 Standalone - Application-Only Rollback" -ForegroundColor Yellow
    Write-Host " Snapshot : $SnapshotDir" -ForegroundColor Yellow
    Write-Host " Version  : $($manifest.version) (Commit: $($manifest.commitHash))" -ForegroundColor Yellow
    Write-Host " Verified : $($verifiedSnapshot.verifiedFiles) files passed SHA-256 integrity check" -ForegroundColor Green
    Write-Host "=================================================================" -ForegroundColor Yellow

    $envFilePath = Join-Path $ConfigDir ".env"
    $certFilePath = Join-Path $CertsDir "server.crt"
    $keyFilePath  = Join-Path $CertsDir "server.key"
    $envPreHash  = Get-FileSha256OrNull -FilePath $envFilePath
    $certPreHash = Get-FileSha256OrNull -FilePath $certFilePath
    $keyPreHash  = Get-FileSha256OrNull -FilePath $keyFilePath

    # 1. Stop only SamAttV2Standalone Service (ONLY AFTER 100% SHA-256 snapshot verification passed)
    if (-not $SkipServiceRestart) {
        $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
        if ($null -ne $svc -and $svc.Status -eq "Running") {
            Write-Host "[1/4] Stopping Windows Service '$ServiceName'..." -ForegroundColor Cyan
            Stop-Service -Name $ServiceName -Force -ErrorAction Stop
            Start-Sleep -Seconds 3
        } else {
            Write-Host "[1/4] Windows Service '$ServiceName' is not running." -ForegroundColor Gray
        }
    }

    # 2. Restore application files to AppDir using strictly root-scoped exclusions (preserve node_modules, Config\.env, and Certs)
    Write-Host "[2/4] Restoring verified application files to $AppDir..." -ForegroundColor Cyan
    if (-not (Test-Path $AppDir)) {
        New-Item -ItemType Directory -Path $AppDir -Force | Out-Null
    }
    Invoke-SamAttRobocopyMirror -SourceDir $appSnapDir -DestDir $AppDir -Mirror -ExcludeNodeModules -FailureCode "ROLLBACK_ROBOCOPY_FAILED"
    $global:LASTEXITCODE = 0
    Assert-SamAttSnapshotParity -SourceDir $appSnapDir -TargetDir $AppDir -FailureCode "ROLLBACK_RESTORE_PARITY_FAILED"

    foreach ($entry in $manifest.files) {
        $restoredPath = Join-Path $AppDir (([string]$entry.relativePath).Replace('/', '\'))
        if (-not (Test-Path -LiteralPath $restoredPath -PathType Leaf)) {
            throw "ROLLBACK_FILE_MISSING: Restored application is missing expected file '$($entry.relativePath)'."
        }
    }

    # Verify Config\.env & Certs were not altered during rollback
    $envPostHash  = Get-FileSha256OrNull -FilePath $envFilePath
    $certPostHash = Get-FileSha256OrNull -FilePath $certFilePath
    $keyPostHash  = Get-FileSha256OrNull -FilePath $keyFilePath
    if ($envPreHash -ne $envPostHash) {
        throw "CONFIG_ENV_MUTATION_DETECTED: Production Config\.env hash changed unexpectedly during rollback."
    }
    if ($certPreHash -ne $certPostHash -or $keyPreHash -ne $keyPostHash) {
        throw "TLS_CERT_MUTATION_DETECTED: Production Certs\server.crt or server.key hash changed unexpectedly during rollback."
    }

    # 3. Start SamAttV2Standalone Service
    if (-not $SkipServiceRestart) {
        $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
        if ($null -ne $svc) {
            Write-Host "[3/4] Starting Windows Service '$ServiceName'..." -ForegroundColor Cyan
            Start-Service -Name $ServiceName -ErrorAction Stop
            Start-Sleep -Seconds 5
        }
    }

    # 4. Run Strict Production HealthCheck
    $healthScript = Join-Path $PSScriptRoot "HealthCheck_Sam_Att.ps1"
    if (-not (Test-Path $healthScript)) {
        $healthScript = Join-Path $AppDir "HealthCheck_Sam_Att.ps1"
    }
    if ((Test-Path $healthScript) -and -not $SkipServiceRestart) {
        Write-Host "[4/4] Verifying strict system health after rollback..." -ForegroundColor Cyan
        $hcParams = @{
            HostName    = $HostName
            Port        = $HttpsPort
            ServiceName = $ServiceName
            AppDir      = $AppDir
        }
        if ($manifest.version) { $hcParams["ExpectedVersion"] = [string]$manifest.version }
        if ($manifest.commitHash -and $manifest.commitHash -ne "unknown") { $hcParams["ExpectedCommit"] = [string]$manifest.commitHash }
        & $healthScript @hcParams
        if ($LASTEXITCODE -ne 0) {
            throw "ROLLBACK_HEALTHCHECK_FAILED: Health check failed after restoring snapshot $SnapshotDir"
        }
    }

    Write-Host "[PASS] Application rollback completed safely. Database, Config\.env, and Certs were not modified." -ForegroundColor Green
    exit 0
} finally {
    Release-AtomicLifecycleLock -Path $LockFilePath -LockHandle $lockHandle
}
