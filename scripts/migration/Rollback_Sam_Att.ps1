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
    [string[]]$AppliedSchemaVersions = @(),
    [switch]$RequireDatabaseRuntimeVerification,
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

$callerLeaf = Split-Path -Leaf $PSScriptRoot
$callerParent = Split-Path -Parent $PSScriptRoot
$callerParentLeaf = if (-not [string]::IsNullOrWhiteSpace($callerParent)) { Split-Path -Leaf $callerParent } else { "" }

if ($callerLeaf -ieq "migration" -and $callerParentLeaf -ieq "scripts") {
    $scriptsDir = $callerParent
    $migrationDir = $PSScriptRoot
    $toolkitHasScriptsDir = $true
} elseif ($callerLeaf -ieq "scripts") {
    $scriptsDir = $PSScriptRoot
    $migrationDir = Join-Path $scriptsDir "migration"
    $toolkitHasScriptsDir = $true
} elseif ($callerLeaf -ieq "worker") {
    $scriptsDir = Join-Path $PSScriptRoot "scripts"
    $migrationDir = $PSScriptRoot
    $toolkitHasScriptsDir = Test-Path -LiteralPath $scriptsDir -PathType Container
} else {
    $scriptsDir = Join-Path $PSScriptRoot "scripts"
    $migrationDir = if (Test-Path -LiteralPath (Join-Path $scriptsDir "migration") -PathType Container) { Join-Path $scriptsDir "migration" } else { $PSScriptRoot }
    $toolkitHasScriptsDir = Test-Path -LiteralPath (Join-Path $PSScriptRoot "scripts") -PathType Container
}

$releaseIdentityModule = Join-Path $scriptsDir "ReleaseIdentity.ps1"
if ((-not (Test-Path -LiteralPath $releaseIdentityModule -PathType Leaf)) -and (-not $toolkitHasScriptsDir)) {
    $releaseIdentityModule = Join-Path $AppDir "scripts\ReleaseIdentity.ps1"
}
if (-not (Test-Path -LiteralPath $releaseIdentityModule -PathType Leaf)) {
    throw "RELEASE_IDENTITY_HELPER_MISSING: Could not find scripts\ReleaseIdentity.ps1"
}
. $releaseIdentityModule

$bootstrapHelper = Join-Path $scriptsDir "BootstrapRuntime.ps1"
if ((-not (Test-Path -LiteralPath $bootstrapHelper -PathType Leaf)) -and (-not $toolkitHasScriptsDir)) {
    $bootstrapHelper = Join-Path $AppDir "scripts\BootstrapRuntime.ps1"
}
if (-not (Test-Path -LiteralPath $bootstrapHelper -PathType Leaf)) {
    throw "BOOTSTRAP_HELPER_MISSING: Could not find scripts\BootstrapRuntime.ps1"
}
. $bootstrapHelper

if ($null -eq (Get-Command -Name "Assert-SamAttMandatoryFunctionsLoaded" -CommandType Function -ErrorAction SilentlyContinue)) {
    throw "MANDATORY_DEPENDENCY_MISSING: scripts\BootstrapRuntime.ps1 failed to define Assert-SamAttMandatoryFunctionsLoaded."
}
[void](Assert-SamAttMandatoryFunctionsLoaded -Context "Rollback_Sam_Att.ps1" -FunctionNames @(
    "Assert-SamAttCoHostedIsolation",
    "Resolve-SamAttWindowsServiceAccount",
    "Resolve-SamAttPrincipalSecurityIdentifier",
    "Test-SamAttServiceIdentityIsolation",
    "Test-SamAttDirectoryAccessRulesCompliant",
    "Test-SamAttServiceIdentityLockProbe",
    "Initialize-SamAttScannerStateDirectory",
    "Assert-SamAttStateDirectoryResultContract",
    "Assert-SamAttScannerOperationsQuiescent",
    "Assert-SamAttPathNoReparsePointHierarchy",
    "Assert-SamAttScannerTimeCliIntegrity",
    "Assert-SamAttSnapshotParity",
    "Invoke-SamAttRobocopyMirror",
    "Test-SamAttSnapshotDirectorySafety",
    "Resolve-SamAttReleaseCapabilityClassification",
    "Get-SamAttAppliedDatabaseMigrations",
    "Test-SamAttRollbackDatabaseCompatibility"
))
[void](Assert-SamAttCoHostedIsolation -CandidatePath $SamAttRoot -ServiceName $ServiceName -HttpsPort $HttpsPort)

function Test-SnapshotIntegrityBeforeStop {
    param(
        [string]$TargetSnapshotDir,
        [string]$LkgMetadataPath = ""
    )

    $appSnapDir = Join-Path $TargetSnapshotDir "AppSnapshot"
    $snapRes = Test-SamAttSnapshotDirectorySafety -SnapshotDir $TargetSnapshotDir -VerifyFileHashes
    $canonicalAppSnapDir = [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $appSnapDir -Force).FullName).TrimEnd('\', '/')
    if ($canonicalAppSnapDir -ne $snapRes.appSnapDir) {
        throw "SNAPSHOT_PATH_TRAVERSAL_REJECTED: Canonical AppSnapshot path mismatch ('$canonicalAppSnapDir' vs '$($snapRes.appSnapDir)')."
    }
    if ($snapRes.verifiedFiles -le 0) {
        throw "SNAPSHOT_FILE_HASH_MISMATCH: Snapshot verified file count was zero."
    }

    if (-not [string]::IsNullOrWhiteSpace($LkgMetadataPath) -and (Test-Path -LiteralPath $LkgMetadataPath -PathType Leaf)) {
        Test-SamAttPathNoReparsePoint -TargetPath $LkgMetadataPath
        $lkgShaFile = "$LkgMetadataPath.sha256"
        if (Test-Path -LiteralPath $lkgShaFile -PathType Leaf) {
            $expLkgSha = Read-SamAttSha256SidecarValue -SidecarPath $lkgShaFile
            $actLkgSha = (Get-FileHash -LiteralPath $LkgMetadataPath -Algorithm SHA256).Hash.ToLowerInvariant()
            if ([string]::IsNullOrWhiteSpace($expLkgSha) -or ($expLkgSha -ne $actLkgSha)) {
                throw "LKG_CHECKSUM_MISMATCH: last_known_good.json checksum mismatch (expected '$expLkgSha', got '$actLkgSha')."
            }
        }
        $lkgObj = Get-Content -LiteralPath $LkgMetadataPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $lkgCommitCheck = Resolve-SamAttMetadataCommitIdentity -MetadataObject $lkgObj -ContextName "last_known_good.json"
        if (-not $lkgCommitCheck.ok) {
            throw "$($lkgCommitCheck.errorCode): $($lkgCommitCheck.message)"
        }
        $lkgManifestSha = Get-SamAttObjectPropertyString -Object $lkgObj -PropertyName "manifestSha256"
        if (-not [string]::IsNullOrWhiteSpace($lkgManifestSha) -and (-not $lkgManifestSha.Trim().Equals($snapRes.manifestSha256, [System.StringComparison]::OrdinalIgnoreCase))) {
            throw "LKG_MANIFEST_SHA256_MISMATCH: last_known_good.json manifestSha256 '$lkgManifestSha' does not match snapshot manifest '$($snapRes.manifestSha256)'."
        }
        if (-not (Compare-SamAttCommitSha -CommitA $lkgCommitCheck.commitSha -CommitB $snapRes.commitSha)) {
            throw "LKG_SNAPSHOT_COMMIT_MISMATCH: last_known_good.json commit '$($lkgCommitCheck.commitSha)' does not match snapshot commit '$($snapRes.commitSha)'."
        }
    }

    return @{
        manifest      = $snapRes.manifest
        appSnapDir    = $snapRes.appSnapDir
        verifiedFiles = $snapRes.verifiedFiles
        commitSha     = $snapRes.commitSha
        version       = $snapRes.version
        releaseId     = $snapRes.releaseId
    }
}

# Resolve target snapshot directory
$selectedLkgPath = ""
if ([string]::IsNullOrWhiteSpace($SnapshotDir)) {
    $lkgPath = Join-Path $BackupRootDir "last_known_good.json"
    if ($UseLastKnownGood -and (Test-Path -LiteralPath $lkgPath -PathType Leaf)) {
        $lkg = Get-Content -LiteralPath $lkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $lkgSnapDir = Get-SamAttObjectPropertyString -Object $lkg -PropertyName "snapshotDir"
        if (-not [string]::IsNullOrWhiteSpace($lkgSnapDir) -and (Test-Path -LiteralPath $lkgSnapDir -PathType Container)) {
            $SnapshotDir = $lkgSnapDir
            $selectedLkgPath = $lkgPath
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
$verifiedSnapshot = Test-SnapshotIntegrityBeforeStop -TargetSnapshotDir $SnapshotDir -LkgMetadataPath $selectedLkgPath
$manifest = $verifiedSnapshot.manifest
$appSnapDir = $verifiedSnapshot.appSnapDir
$snapCommit = [string]$verifiedSnapshot.commitSha
$snapVersion = if (-not [string]::IsNullOrWhiteSpace($verifiedSnapshot.version)) { [string]$verifiedSnapshot.version } else { Get-SamAttObjectPropertyString -Object $manifest -PropertyName "version" }

$capClass = Resolve-SamAttReleaseCapabilityClassification -SnapshotDir $SnapshotDir -AppDir $appSnapDir -ApprovedReleasesPath $ApprovedReleasesPath -SnapshotManifest $manifest
if (-not $capClass.ok -or $capClass.Classification -eq "UNKNOWN_OR_UNTRUSTED") {
    throw "ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Target snapshot '$SnapshotDir' could not be classified as a trusted release capability ($($capClass.ReasonCode): $($capClass.Message))."
}

$isOfflineSandboxMode = ($isDryRunMode -or $SkipServiceRestart.IsPresent) -and (-not $RequireDatabaseRuntimeVerification.IsPresent)
$dbMigrationState = Get-SamAttAppliedDatabaseMigrations `
    -SamAttRoot $SamAttRoot `
    -AppDir $AppDir `
    -ExplicitAppliedSchemaVersions $AppliedSchemaVersions `
    -AllowFallbackToDiskWhenOfflineSandbox:$isOfflineSandboxMode `
    -FailureCode "ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED"

$requireMariaDbRuntime = ((-not $isOfflineSandboxMode) -or $RequireDatabaseRuntimeVerification.IsPresent)
[void](Test-SamAttRollbackDatabaseCompatibility `
    -ReleaseCapability $capClass.Classification `
    -TargetSnapshotAppDir $appSnapDir `
    -ActiveAppDir $AppDir `
    -AppliedSchemaVersions $dbMigrationState.AppliedSchemaVersions `
    -TargetCommitSha $snapCommit `
    -TargetReleaseId ([string]$verifiedSnapshot.releaseId) `
    -DatabaseInspectionResult $dbMigrationState `
    -RequireAppliedSchemaVersions:(-not $isOfflineSandboxMode) `
    -RequireMariaDbRuntimeVerification:$requireMariaDbRuntime `
    -FailureCode "ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED")
Assert-SamAttScannerTimeCliIntegrity -RootDir $appSnapDir -FailureCode "ROLLBACK_SCANNER_ARTIFACT_TAMPERED" -ReleaseCapability $capClass.Classification

if ($RequireApprovedRelease) {
    if (-not (Test-Path -LiteralPath $ApprovedReleasesPath)) {
        throw "POLICY_MISSING: Approved releases policy '$ApprovedReleasesPath' not found for rollback verification."
    }
    Assert-NoReparsePoint -TargetPath $ApprovedReleasesPath
    $pol = Get-Content -LiteralPath $ApprovedReleasesPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $matchedRel = @($pol.approvedReleases) | Where-Object {
        $entrySha = Get-SamAttObjectPropertyString -Object $_ -PropertyName "commitSha"
        $rbProp   = $_.PSObject.Properties["rollbackAllowed"]
        (Compare-SamAttCommitSha -CommitA $entrySha -CommitB $snapCommit) -and ($null -ne $rbProp) -and ([bool]$rbProp.Value -eq $true)
    } | Select-Object -First 1
    if ($null -eq $matchedRel) {
        throw "ROLLBACK_NOT_APPROVED: Snapshot commit '$snapCommit' is not marked rollbackAllowed=true in '$ApprovedReleasesPath'."
    }
}

if ($isDryRunMode) {
    if (-not (Test-SamAttJsonStdoutSuppressed)) {
        Write-Host "[DRY-RUN] Verified snapshot integrity ($($verifiedSnapshot.verifiedFiles) files SHA-256 matched, Capability=$($capClass.Classification)) for $SnapshotDir (Version=$snapVersion, Commit=$snapCommit). Would restore to $AppDir without modifying Config\.env, Certs, or MySQL database." -ForegroundColor Yellow
    }
    exit 0
}

$lifecycleLockModule = Join-Path $scriptsDir "LifecycleLock.ps1"
if ((-not (Test-Path -LiteralPath $lifecycleLockModule -PathType Leaf)) -and (-not $toolkitHasScriptsDir)) {
    $lifecycleLockModule = Join-Path $AppDir "scripts\LifecycleLock.ps1"
}
if (-not (Test-Path -LiteralPath $lifecycleLockModule -PathType Leaf)) {
    throw "LIFECYCLE_LOCK_ENGINE_MISSING: Could not find scripts\LifecycleLock.ps1"
}
. $lifecycleLockModule
[void](Assert-SamAttMandatoryFunctionsLoaded -Context "Rollback_Sam_Att.ps1 (Lock)" -FunctionNames @(
    "Acquire-AtomicLifecycleLock",
    "Release-AtomicLifecycleLock"
))

$lockHandle = Acquire-AtomicLifecycleLock -Path $LockFilePath -Operation "ROLLBACK" -InheritedLockId $ParentLockId

try {
    Write-SamAttDeployLog -Message "=================================================================" -Level "INFO"
    Write-SamAttDeployLog -Message " Sam_Att V2 Standalone - Application-Only Rollback" -Level "INFO"
    Write-SamAttDeployLog -Message " Snapshot   : $SnapshotDir" -Level "INFO"
    Write-SamAttDeployLog -Message " Version    : $snapVersion (Commit: $snapCommit)" -Level "INFO"
    Write-SamAttDeployLog -Message " Capability : $($capClass.Classification)" -Level "INFO"
    Write-SamAttDeployLog -Message " Verified   : $($verifiedSnapshot.verifiedFiles) files passed SHA-256 integrity check" -Level "SUCCESS"
    Write-SamAttDeployLog -Message "=================================================================" -Level "INFO"

    Assert-SamAttScannerOperationsQuiescent -SamAttRoot $SamAttRoot -FailureCode "ROLLBACK_BLOCKED_ACTIVE_SCANNER_OPERATION"
    [void](Initialize-SamAttScannerStateDirectory -SamAttRoot $SamAttRoot -ServiceName $ServiceName)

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
            Write-SamAttDeployLog -Message "[1/4] Stopping Windows Service '$ServiceName'..." -Level "STEP"
            Stop-Service -Name $ServiceName -Force -ErrorAction Stop
            $rbStopSw = [System.Diagnostics.Stopwatch]::StartNew()
            while ($rbStopSw.Elapsed.TotalSeconds -lt 15) {
                $curRbStop = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
                if ($null -eq $curRbStop -or $curRbStop.Status -eq "Stopped") { break }
                Start-Sleep -Milliseconds 250
            }
        } else {
            Write-SamAttDeployLog -Message "[1/4] Windows Service '$ServiceName' is not running." -Level "INFO"
        }
    }

    # 2. Restore application files to AppDir using strictly root-scoped exclusions (preserve node_modules, Config\.env, and Certs)
    Write-SamAttDeployLog -Message "[2/4] Restoring verified application files to $AppDir..." -Level "STEP"
    if (-not (Test-Path $AppDir)) {
        New-Item -ItemType Directory -Path $AppDir -Force | Out-Null
    }
    Invoke-SamAttRobocopyMirror -SourceDir $appSnapDir -DestDir $AppDir -Mirror -ExcludeNodeModules -FailureCode "ROLLBACK_ROBOCOPY_FAILED"
    $global:LASTEXITCODE = 0
    Assert-SamAttSnapshotParity -SourceDir $appSnapDir -TargetDir $AppDir -FailureCode "ROLLBACK_RESTORE_PARITY_FAILED"
    Assert-SamAttScannerTimeCliIntegrity -RootDir $AppDir -FailureCode "ROLLBACK_SCANNER_ARTIFACT_TAMPERED" -ReleaseCapability $capClass.Classification
    [void](Initialize-SamAttScannerStateDirectory -SamAttRoot $SamAttRoot -ServiceName $ServiceName)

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
            Write-SamAttDeployLog -Message "[3/4] Starting Windows Service '$ServiceName'..." -Level "STEP"
            Start-Service -Name $ServiceName -ErrorAction Stop
            $rbStartSw = [System.Diagnostics.Stopwatch]::StartNew()
            while ($rbStartSw.Elapsed.TotalSeconds -lt 20) {
                $curRbStart = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
                if ($null -ne $curRbStart -and $curRbStart.Status -eq "Running") { break }
                Start-Sleep -Milliseconds 250
            }
        }
    }

    # 4. Run Strict Production HealthCheck
    $healthScript = Join-Path $migrationDir "HealthCheck_Sam_Att.ps1"
    if (-not (Test-Path -LiteralPath $healthScript -PathType Leaf)) {
        $healthScript = Join-Path $AppDir "scripts\migration\HealthCheck_Sam_Att.ps1"
    }
    if (-not (Test-Path -LiteralPath $healthScript -PathType Leaf)) {
        $healthScript = Join-Path $AppDir "HealthCheck_Sam_Att.ps1"
    }
    if ((Test-Path -LiteralPath $healthScript -PathType Leaf) -and -not $SkipServiceRestart) {
        Write-SamAttDeployLog -Message "[4/4] Verifying strict system health after rollback..." -Level "STEP"
        $hcParams = @{
            HostName    = $HostName
            Port        = $HttpsPort
            ServiceName = $ServiceName
            AppDir      = $AppDir
        }
        if (-not [string]::IsNullOrWhiteSpace($snapVersion)) { $hcParams["ExpectedVersion"] = $snapVersion }
        if (Test-SamAttValidCommitHex -Value $snapCommit) { $hcParams["ExpectedCommit"] = $snapCommit }
        if (Test-SamAttJsonStdoutSuppressed) {
            $hcParams["Json"] = $true
            $hcRbOut = (& $healthScript @hcParams) | Out-String
            $hcRbExit = $LASTEXITCODE
            $hcRbParsed = ConvertFrom-SamAttStrictJsonOutput -Text $hcRbOut -ExitCode $hcRbExit -RequireObject -Context "Rollback_Sam_Att -> HealthCheck_Sam_Att" -FailureCode "ROLLBACK_HEALTHCHECK_JSON_INVALID"
            if ($hcRbExit -ne 0 -or (-not $hcRbParsed.ok)) {
                throw "ROLLBACK_HEALTHCHECK_FAILED: Health check failed after restoring snapshot $SnapshotDir"
            }
        } else {
            & $healthScript @hcParams
            if ($LASTEXITCODE -ne 0) {
                throw "ROLLBACK_HEALTHCHECK_FAILED: Health check failed after restoring snapshot $SnapshotDir"
            }
        }
    }

    Write-SamAttDeployLog -Message "[PASS] Application rollback completed safely. Database, Config\.env, and Certs were not modified." -Level "SUCCESS"
    exit 0
} finally {
    Release-AtomicLifecycleLock -Path $LockFilePath -LockHandle $lockHandle
}
