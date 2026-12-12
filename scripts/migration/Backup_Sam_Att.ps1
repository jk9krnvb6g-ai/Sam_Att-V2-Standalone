<#
.SYNOPSIS
    Sam_Att V2 Standalone - Application Snapshot Backup Utility (Strict SHA-256 File Manifest & Shared Lifecycle Lock)
.DESCRIPTION
    Creates a timestamped application snapshot in D:\Backups\Sam_Att\app_snapshot_<yyyyMMdd_HHmmss>:
    - Acquires Shared Lifecycle Lock (D:\Deployments\Sam_Att\lifecycle.lock) so Install, Deploy,
      Backup, and Rollback never run concurrently (supports -ParentLockId when called by Deploy_Sam_Att.ps1).
    - Snapshots App source & compiled dist/, Config/.env, and Service/SamAttV2Standalone.xml.
    - Generates a complete SHA-256 File Manifest (files array with relativePath, sizeBytes, sha256)
      covering all required application files in AppSnapshot, plus backup-manifest.json.sha256.
    - Updates D:\Backups\Sam_Att\last_known_good.json pointer when -MarkAsLastKnownGood is specified (default true).
    - NEVER runs mysqldump or modifies any database.
    - Supports -WhatIf / -DryRun with zero disk or lock modifications.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [string]$BackupRootDir = "D:\Backups\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$LockFilePath = "",
    [string]$ParentLockId = "",
    [int]$RetentionCount = 10,
    [switch]$MarkAsLastKnownGood = $true,
    [string]$ResultJsonPath = "",
    [switch]$DryRun,
    [switch]$Json
)

$ErrorActionPreference = "Stop"

$AppDir     = Join-Path $SamAttRoot "App"
$ConfigDir  = Join-Path $SamAttRoot "Config"
$ServiceDir = Join-Path $SamAttRoot "Service"
if ([string]::IsNullOrWhiteSpace($LockFilePath)) {
    $LockFilePath = Join-Path $DeploymentsDir "lifecycle.lock"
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

$timestamp = (Get-Date).ToString("yyyyMMdd_HHmmss_fff")
$shortGuid = [Guid]::NewGuid().ToString("N").Substring(0, 4)
$snapshotName = "app_snapshot_${timestamp}_${shortGuid}"
$snapshotDir = Join-Path $BackupRootDir $snapshotName

$toolkitHasScriptsDir = ((Test-Path -LiteralPath (Join-Path $PSScriptRoot "scripts") -PathType Container) -or ((Split-Path -Leaf $PSScriptRoot) -ieq "migration" -and (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $PSScriptRoot) "BootstrapRuntime.ps1") -PathType Leaf)))

$bootstrapHelper = $(if (Test-Path -LiteralPath (Join-Path $PSScriptRoot "scripts\BootstrapRuntime.ps1") -PathType Leaf) { Join-Path $PSScriptRoot "scripts\BootstrapRuntime.ps1" } elseif (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $PSScriptRoot) "BootstrapRuntime.ps1") -PathType Leaf) { Join-Path (Split-Path -Parent $PSScriptRoot) "BootstrapRuntime.ps1" } else { Join-Path $PSScriptRoot "scripts\BootstrapRuntime.ps1" })
if ((-not (Test-Path -LiteralPath $bootstrapHelper -PathType Leaf)) -and (-not $toolkitHasScriptsDir)) {
    $bootstrapHelper = Join-Path $AppDir "scripts\BootstrapRuntime.ps1"
}
if (-not (Test-Path -LiteralPath $bootstrapHelper -PathType Leaf)) {
    throw "BOOTSTRAP_HELPER_MISSING: Could not find scripts\BootstrapRuntime.ps1"
}
. $bootstrapHelper

$lifecycleLockModule = $(if (Test-Path -LiteralPath (Join-Path $PSScriptRoot "scripts\LifecycleLock.ps1") -PathType Leaf) { Join-Path $PSScriptRoot "scripts\LifecycleLock.ps1" } elseif (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $PSScriptRoot) "LifecycleLock.ps1") -PathType Leaf) { Join-Path (Split-Path -Parent $PSScriptRoot) "LifecycleLock.ps1" } else { Join-Path $PSScriptRoot "scripts\LifecycleLock.ps1" })
if ((-not (Test-Path -LiteralPath $lifecycleLockModule -PathType Leaf)) -and (-not $toolkitHasScriptsDir)) {
    $lifecycleLockModule = Join-Path $AppDir "scripts\LifecycleLock.ps1"
}
if (-not (Test-Path -LiteralPath $lifecycleLockModule -PathType Leaf)) {
    throw "LIFECYCLE_LOCK_ENGINE_MISSING: Could not find scripts\LifecycleLock.ps1"
}
. $lifecycleLockModule

$releaseIdentityModule = $(if (Test-Path -LiteralPath (Join-Path $PSScriptRoot "scripts\ReleaseIdentity.ps1") -PathType Leaf) { Join-Path $PSScriptRoot "scripts\ReleaseIdentity.ps1" } elseif (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $PSScriptRoot) "ReleaseIdentity.ps1") -PathType Leaf) { Join-Path (Split-Path -Parent $PSScriptRoot) "ReleaseIdentity.ps1" } else { Join-Path $PSScriptRoot "scripts\ReleaseIdentity.ps1" })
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
[void](Assert-SamAttMandatoryFunctionsLoaded -Context "Backup_Sam_Att.ps1" -FunctionNames @(
    "Assert-SamAttCoHostedIsolation",
    "Assert-SamAttPathNoReparsePointHierarchy",
    "Initialize-SamAttScannerStateDirectory",
    "Assert-SamAttStateDirectoryResultContract",
    "Test-SamAttServiceIdentityLockProbe",
    "Invoke-SamAttRobocopyMirror",
    "Assert-SamAttRequiredFilesComplete",
    "Assert-SamAttSnapshotParity",
    "Acquire-AtomicLifecycleLock",
    "Release-AtomicLifecycleLock",
    "Resolve-SamAttInstalledReleaseIdentity",
    "Test-SamAttPathNoReparsePoint"
))
[void](Assert-SamAttCoHostedIsolation -CandidatePath $SamAttRoot)

if ($isDryRunMode) {
    $dryReport = @{
        ok            = $true
        dryRun        = $true
        snapshotName  = $snapshotName
        snapshotDir   = $snapshotDir
        lockFilePath  = $LockFilePath
        message       = "DryRun/WhatIf: Would create application snapshot at $snapshotDir with full SHA-256 file manifest without touching disk or lock files."
    }
    if ($Json) {
        Write-Output ($dryReport | ConvertTo-Json -Depth 5)
    } else {
        Write-Host "[DRY-RUN] $($dryReport.message)" -ForegroundColor Yellow
    }
    exit 0
}

$lockHandle = Acquire-AtomicLifecycleLock -Path $LockFilePath -Operation "BACKUP" -InheritedLockId $ParentLockId

try {
    if (-not (Test-Path $AppDir)) {
        throw "APP_DIR_NOT_FOUND: Application directory $AppDir does not exist."
    }
    $requiredCorePaths = @(
        (Join-Path $AppDir "package.json"),
        (Join-Path $AppDir "server.ts")
    )
    foreach ($reqPath in $requiredCorePaths) {
        if (-not (Test-Path $reqPath)) {
            throw "MISSING_REQUIRED_APP_FILE: Required application file not found at $reqPath"
        }
    }

    Assert-NoReparsePoint -TargetPath $AppDir
    Assert-NoReparsePoint -TargetPath $BackupRootDir

    # BUG A Fix: Resolve authoritative release identity BEFORE creating snapshot.
    # release-manifest.json is authoritative; stale .git HEAD never overrides it; fail closed if unestablished.
    $installedIdentity = Resolve-SamAttInstalledReleaseIdentity -AppDir $AppDir
    if (-not $installedIdentity.ok) {
        throw "$($installedIdentity.errorCode): $($installedIdentity.errorMessage)"
    }
    if ($installedIdentity.staleGitHeadIgnored -and (-not $Json)) {
        Write-Host "[WARN] Ignoring stale .git HEAD '$($installedIdentity.gitHeadCommit)'; using authoritative release-manifest.json commit '$($installedIdentity.commitSha)'." -ForegroundColor Yellow
    }

    $commitSha  = $installedIdentity.commitSha
    $pkgVersion = $installedIdentity.version
    $releaseId  = $installedIdentity.releaseId

    if (-not (Test-Path $BackupRootDir)) {
        New-Item -ItemType Directory -Path $BackupRootDir -Force | Out-Null
    }
    New-Item -ItemType Directory -Path $snapshotDir -Force | Out-Null

    $appSnapDir     = Join-Path $snapshotDir "AppSnapshot"
    $configSnapDir  = Join-Path $snapshotDir "ConfigSnapshot"
    $serviceSnapDir = Join-Path $snapshotDir "ServiceSnapshot"

    New-Item -ItemType Directory -Path $appSnapDir -Force | Out-Null
    New-Item -ItemType Directory -Path $configSnapDir -Force | Out-Null
    New-Item -ItemType Directory -Path $serviceSnapDir -Force | Out-Null

    # Copy application code & compiled dist using strictly root-scoped exclusions (never strip nested backend/src/config/)
    Invoke-SamAttRobocopyMirror -SourceDir $AppDir -DestDir $appSnapDir -Mirror -ExcludeNodeModules -FailureCode "BACKUP_ROBOCOPY_FAILED"
    $global:LASTEXITCODE = 0
    Assert-SamAttSnapshotParity -SourceDir $AppDir -TargetDir $appSnapDir -FailureCode "BACKUP_SNAPSHOT_PARITY_FAILED"

    $envPath = Join-Path $ConfigDir ".env"
    if (Test-Path $envPath) {
        Copy-Item -Path $envPath -Destination (Join-Path $configSnapDir ".env.backup") -Force
    }

    $xmlPath = Join-Path $ServiceDir "SamAttV2Standalone.xml"
    if (Test-Path $xmlPath) {
        Copy-Item -Path $xmlPath -Destination (Join-Path $serviceSnapDir "SamAttV2Standalone.xml") -Force
    }

    # Generate full SHA-256 File Manifest for every file in AppSnapshot (FIX 05 & P0 Canonical Long-Path Resolution)
    # Important: On Windows Server / GitHub Actions runners, $env:TEMP often contains an 8.3 short path (e.g. RUNNER~1).
    # Resolve-Path preserves 8.3 short names, whereas Get-ChildItem.FullName expands to long names (e.g. runneradmin).
    # Using (Get-Item -LiteralPath $appSnapDir -Force).FullName forces Win32 FindFirstFile expansion on BOTH root and children.
    $canonicalAppSnapRoot = [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $appSnapDir -Force).FullName).TrimEnd('\', '/')
    $canonicalRootPrefix  = $canonicalAppSnapRoot + [System.IO.Path]::DirectorySeparatorChar

    $allSnapshotFiles = @(Get-ChildItem -LiteralPath $canonicalAppSnapRoot -Recurse -File | Sort-Object FullName)
    if ($allSnapshotFiles.Count -eq 0) {
        throw "EMPTY_APP_SNAPSHOT: No application files were copied to $canonicalAppSnapRoot"
    }

    $fileManifestList = @()
    foreach ($fileItem in $allSnapshotFiles) {
        $canonicalFileFull = [System.IO.Path]::GetFullPath($fileItem.FullName)
        if (-not $canonicalFileFull.StartsWith($canonicalRootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "SNAPSHOT_PATH_ESCAPE_DETECTED: File '$canonicalFileFull' is outside canonical snapshot root '$canonicalRootPrefix'."
        }
        $relPath = $canonicalFileFull.Substring($canonicalRootPrefix.Length).Replace('\', '/')
        if ([string]::IsNullOrWhiteSpace($relPath) -or
            [System.IO.Path]::IsPathRooted($relPath) -or
            $relPath.StartsWith("/") -or
            $relPath.Contains(":") -or
            ($relPath -split '/' | Where-Object { $_ -eq ".." -or $_ -eq "." -or $_ -eq "" })) {
            throw "SNAPSHOT_INVALID_RELATIVE_PATH: Generated relative path '$relPath' is invalid or unsafe."
        }
        $hashVal = (Get-FileHash -LiteralPath $canonicalFileFull -Algorithm SHA256).Hash
        $fileManifestList += [ordered]@{
            relativePath = $relPath
            sizeBytes    = [int64]$fileItem.Length
            sha256       = $hashVal
        }
    }

    $envBackupPath = Join-Path $configSnapDir ".env.backup"
    $envSha256 = if (Test-Path $envBackupPath) { (Get-FileHash -Path $envBackupPath -Algorithm SHA256).Hash } else { $null }

    $manifest = [ordered]@{
        schemaVersion         = 2
        snapshotName          = $snapshotName
        createdAt             = (Get-Date).ToString("o")
        samAttRoot            = $SamAttRoot
        appDir                = $AppDir
        version               = $pkgVersion
        releaseId             = $releaseId
        commitSha             = $commitSha
        commitHash            = $commitSha
        releaseIdentitySource = $installedIdentity.releaseIdentitySource
        installClassification = $installedIdentity.installClassification
        staleGitHeadIgnored   = [bool]$installedIdentity.staleGitHeadIgnored
        gitHeadCommit         = $installedIdentity.gitHeadCommit
        databaseTouched       = $false
        requiredFilesCount    = $fileManifestList.Count
        envBackupSha256       = $envSha256
        files                 = $fileManifestList
    }
    $manifestPath = Join-Path $snapshotDir "backup-manifest.json"
    $manifestJsonText = $manifest | ConvertTo-Json -Depth 6
    [System.IO.File]::WriteAllText($manifestPath, ($manifestJsonText + "`r`n"), [System.Text.UTF8Encoding]::new($false))

    $manifestHash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
    [System.IO.File]::WriteAllText("$manifestPath.sha256", ($manifestHash + "`r`n"), [System.Text.Encoding]::ASCII)

    # Update Last Known Good Release pointer (FIX 05 & HOTFIX #12 Canonical Schema v2)
    if ($MarkAsLastKnownGood) {
        $lkgPath = Join-Path $BackupRootDir "last_known_good.json"
        $lkgPayload = [ordered]@{
            schemaVersion         = 2
            snapshotName          = $snapshotName
            snapshotDir           = $snapshotDir
            version               = $pkgVersion
            releaseId             = $releaseId
            commitSha             = $commitSha
            commitHash            = $commitSha
            releaseIdentitySource = $installedIdentity.releaseIdentitySource
            installClassification = $installedIdentity.installClassification
            manifestSha256        = $manifestHash
            requiredFilesCount    = $fileManifestList.Count
            updatedAt             = (Get-Date).ToString("o")
        }
        $lkgJsonText = $lkgPayload | ConvertTo-Json -Depth 4
        [System.IO.File]::WriteAllText($lkgPath, ($lkgJsonText + "`r`n"), [System.Text.UTF8Encoding]::new($false))
        $lkgHash = (Get-FileHash -LiteralPath $lkgPath -Algorithm SHA256).Hash.ToLowerInvariant()
        [System.IO.File]::WriteAllText("$lkgPath.sha256", ($lkgHash + "`r`n"), [System.Text.Encoding]::ASCII)
    }

    # Prune old snapshots beyond RetentionCount (array-wrapped for StrictMode safety across 0, 1, or N snapshots)
    $allSnapshots = @(Get-ChildItem -Path $BackupRootDir -Directory -Filter "app_snapshot_*" | Sort-Object CreationTime -Descending)
    if ($allSnapshots.Count -gt $RetentionCount) {
        $toRemove = @($allSnapshots | Select-Object -Skip $RetentionCount)
        foreach ($old in $toRemove) {
            Remove-Item -Path $old.FullName -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    if (-not [string]::IsNullOrWhiteSpace($ResultJsonPath)) {
        $resDir = Split-Path -Parent $ResultJsonPath
        if (-not [string]::IsNullOrWhiteSpace($resDir) -and -not (Test-Path -LiteralPath $resDir)) {
            New-Item -ItemType Directory -Path $resDir -Force | Out-Null
        }
        [System.IO.File]::WriteAllText($ResultJsonPath, ($manifestJsonText + "`r`n"), [System.Text.UTF8Encoding]::new($false))
    }

    if ($Json -and [string]::IsNullOrWhiteSpace($ResultJsonPath)) {
        Write-Output $manifestJsonText
    } else {
        Write-Host "[OK] Created Application Snapshot: $snapshotDir (Version=$pkgVersion, ReleaseId=$releaseId, Commit=$commitSha, Source=$($installedIdentity.releaseIdentitySource), Files=$($fileManifestList.Count), ManifestSHA256=$manifestHash)" -ForegroundColor Green
    }
    exit 0
} finally {
    Release-AtomicLifecycleLock -Path $LockFilePath -LockHandle $lockHandle
}
