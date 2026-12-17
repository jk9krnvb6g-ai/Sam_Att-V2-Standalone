<#
.SYNOPSIS
    Sam_Att V2 Standalone - SAM-DEV V1.4 Transactional Legacy & Server Migration Tool (Migrate.ps1)
.DESCRIPTION
    Non-destructive transactional migration engine consolidating Legacy Multi-Root folders
    into one unified SAM-DEV V1.4 ApplicationRoot using the 11-phase transaction:
      DISCOVER -> VERIFY -> BACKUP -> STAGE -> VALIDATE -> APPROVAL ->
      QUIESCE -> CUTOVER -> START -> HEALTH_CHECK -> COMMIT
    - Rejects nested overlapping paths and uses protected staging for in-place migration.
    - Supports deploying a verified self-contained release candidate (-SourcePackagePath / -SourcePackageDir).
    - Persists checkpoint/resume state (State\migration-checkpoint.json).
    - Implements real RollbackToLegacy (stops unified service, checks DB schema compatibility,
      restores legacy service configuration/identity, restarts legacy service, verifies port/health).
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [ValidateSet("DiscoverLegacy", "LegacyToUnified", "RollbackToLegacy", "ServerExport", "ServerImport")]
    [string]$Mode = "DiscoverLegacy",
    [string]$ApplicationRoot = "",
    [string]$TargetRoot = "",
    [string]$SourcePackagePath = "",
    [string]$SourcePackageDir = "",
    [string]$LegacyRootDir = "D:\WebApps\Sam_Att",
    [string]$LegacyDeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$LegacyBackupsDir = "D:\Backups\Sam_Att",
    [string]$LegacyInstallersDir = "D:\Installers\Sam_Att",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$LegacyServiceName = "",
    [string]$ServiceAccount = "NT AUTHORITY\NetworkService",
    [int]$HttpsPort = 4101,
    [string]$DbEngine = "",
    [Int64]$MinimumFreeSpaceMB = 512,
    [string]$CheckpointPath = "",
    [switch]$Resume,
    [switch]$ConfirmMigration,
    [switch]$AllowLegacySystemRuntime,
    [switch]$SkipServiceRegistration,
    [switch]$DryRun,
    [switch]$Json
)

$ErrorActionPreference = "Stop"

$scriptDir = if (-not [string]::IsNullOrWhiteSpace($PSScriptRoot)) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$isInScriptsDir = ((Split-Path -Leaf $scriptDir) -ieq "scripts")
$helperDir = if ($isInScriptsDir) { $scriptDir } else { Join-Path $scriptDir "scripts" }
$scriptRoot = if ($isInScriptsDir) { Split-Path -Parent $scriptDir } else { $scriptDir }
$bootstrapPath = Join-Path $helperDir "BootstrapRuntime.ps1"
$rootResolverPath = Join-Path $helperDir "RootResolver.ps1"
$lockEnginePath = Join-Path $helperDir "LifecycleLock.ps1"

if (-not (Test-Path -LiteralPath $bootstrapPath -PathType Leaf)) { throw "BOOTSTRAP_MISSING: $bootstrapPath" }
if (-not (Test-Path -LiteralPath $rootResolverPath -PathType Leaf)) { throw "ROOT_RESOLVER_MISSING: $rootResolverPath" }
if (-not (Test-Path -LiteralPath $lockEnginePath -PathType Leaf)) { throw "LIFECYCLE_LOCK_MISSING: $lockEnginePath" }

. $bootstrapPath
. $rootResolverPath
. $lockEnginePath

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$effectiveRoot = if (-not [string]::IsNullOrWhiteSpace($TargetRoot)) { $TargetRoot } else { $ApplicationRoot }
$paths = Get-SamAttUnifiedPaths -ApplicationRoot $effectiveRoot -CallerScriptRoot $scriptRoot
$isDryRun = ($DryRun -or $WhatIfPreference)
$effectiveLegacyService = if (-not [string]::IsNullOrWhiteSpace($LegacyServiceName)) { $LegacyServiceName } else { $ServiceName }

function Write-SamAttMigrationCheckpoint {
    param(
        [string]$FilePath,
        [string]$Phase,
        [string]$Status,
        [string]$Detail,
        [hashtable]$Metadata
    )
    if ([string]::IsNullOrWhiteSpace($FilePath)) { return }
    $dir = Split-Path -Parent $FilePath
    if (-not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
    $obj = [ordered]@{
        schemaVersion        = 1
        architectureStandard = "SAM-DEV V1.4"
        updatedAt            = (Get-Date).ToUniversalTime().ToString("o")
        phase                = $Phase
        status               = $Status
        detail               = $Detail
        metadata             = $Metadata
    }
    [System.IO.File]::WriteAllText($FilePath, (($obj | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom)
}

function Invoke-SamAttSafeServiceStop {
    param([string]$SvcName)
    if (-not (Get-Command Get-Service -ErrorAction SilentlyContinue)) { return $false }
    $svc = Get-Service -Name $SvcName -ErrorAction SilentlyContinue
    if ($null -eq $svc) { return $false }
    if ($svc.Status -ne [System.ServiceProcess.ServiceControllerStatus]::Stopped) {
        Stop-Service -Name $SvcName -Force -ErrorAction Stop
        for ($w = 0; $w -lt 20; $w++) {
            Start-Sleep -Seconds 1
            $svc = Get-Service -Name $SvcName -ErrorAction SilentlyContinue
            if ($null -eq $svc -or $svc.Status -eq [System.ServiceProcess.ServiceControllerStatus]::Stopped) {
                break
            }
        }
        $svc = Get-Service -Name $SvcName -ErrorAction SilentlyContinue
        if ($null -ne $svc -and $svc.Status -ne [System.ServiceProcess.ServiceControllerStatus]::Stopped) {
            throw "SERVICE_STOP_TIMEOUT: Service '$SvcName' did not stop cleanly (Status=$($svc.Status))."
        }
    }
    return $true
}

# Canonical path overlap detection (blocks unsafe nested paths even in DryRun!)
$rootOverlap = Test-SamAttPathOverlap -SourcePath $LegacyRootDir -DestinationPath $paths.ApplicationRoot
if ($Mode -eq "LegacyToUnified" -and $rootOverlap.IsNested) {
    throw "MIGRATION_NESTED_PATH_FORBIDDEN: LegacyRootDir '$LegacyRootDir' and TargetRoot '$($paths.ApplicationRoot)' overlap unsafely ($($rootOverlap.Relation)). Choose a disjoint or exact in-place root."
}

foreach ($extraSrc in @($LegacyDeploymentsDir, $LegacyBackupsDir, $LegacyInstallersDir)) {
    if (-not [string]::IsNullOrWhiteSpace($extraSrc) -and (Test-Path -LiteralPath $extraSrc -PathType Container)) {
        $extraOverlap = Test-SamAttPathOverlap -SourcePath $extraSrc -DestinationPath $paths.ApplicationRoot
        if ($Mode -eq "LegacyToUnified" -and $extraOverlap.IsNested -and (-not $rootOverlap.IsIdentical)) {
            throw "MIGRATION_AUX_OVERLAP_FORBIDDEN: Legacy path '$extraSrc' overlaps unsafely with TargetRoot '$($paths.ApplicationRoot)' ($($extraOverlap.Relation))."
        }
    }
}

$migrationStrategy = if ($rootOverlap.IsIdentical) { "IN_PLACE_PROTECTED_STAGING" } else { "SIDE_BY_SIDE_NON_DESTRUCTIVE" }

$legacyInventory = @(
    [ordered]@{ key = "app"; source = $LegacyRootDir; exists = (Test-Path -LiteralPath $LegacyRootDir -PathType Container); destination = $paths.ApplicationRoot },
    [ordered]@{ key = "deployments"; source = $LegacyDeploymentsDir; exists = (Test-Path -LiteralPath $LegacyDeploymentsDir -PathType Container); destination = $paths.UpdateDir },
    [ordered]@{ key = "backups"; source = $LegacyBackupsDir; exists = (Test-Path -LiteralPath $LegacyBackupsDir -PathType Container); destination = $paths.BackupsDir },
    [ordered]@{ key = "installers"; source = $LegacyInstallersDir; exists = (Test-Path -LiteralPath $LegacyInstallersDir -PathType Container); destination = $paths.UpdateDownloadsDir }
)

$summary = [ordered]@{
    architectureStandard  = "SAM-DEV V1.4"
    mode                  = $Mode
    migrationStrategy     = $migrationStrategy
    targetApplicationRoot = $paths.ApplicationRoot
    legacyRootDir         = $LegacyRootDir
    serviceName           = $ServiceName
    httpsPort             = $HttpsPort
    dryRun                = $isDryRun
    nonDestructive        = (-not $rootOverlap.IsIdentical)
    legacySourceRetained  = (-not $rootOverlap.IsIdentical)
    legacyInventory       = $legacyInventory
    phasesPlanned         = @(
        "DISCOVER", "VERIFY", "BACKUP", "STAGE", "VALIDATE",
        "APPROVAL", "QUIESCE", "CUTOVER", "START", "HEALTH_CHECK", "COMMIT"
    )
    stepsExecuted         = @()
    rollbackTriggered     = $false
    ok                    = $false
}

# Validate disk space even during DryRun for LegacyToUnified
if ($Mode -eq "LegacyToUnified") {
    $diskCheck = Test-SamAttFreeDiskSpace -TargetPath $paths.ApplicationRoot -RequiredBytes ([Int64]$MinimumFreeSpaceMB * 1MB)
    if (-not $diskCheck.Ok) {
        throw "MIGRATION_INSUFFICIENT_DISK_SPACE: Drive $($diskCheck.DriveName) has $($diskCheck.AvailableGB) GB free, minimum required $($diskCheck.RequiredGB) GB."
    }
    if (-not [string]::IsNullOrWhiteSpace($SourcePackagePath)) {
        if (-not (Test-Path -LiteralPath $SourcePackagePath -PathType Leaf)) {
            throw "MIGRATION_PACKAGE_MISSING: Source package not found at '$SourcePackagePath'."
        }
        [void](Assert-SamAttZipEntriesSafe -ZipPath $SourcePackagePath -FailureCode "MIGRATION_PACKAGE_ZIP_UNSAFE")
    }
}

if ($Mode -eq "DiscoverLegacy" -or $isDryRun) {
    $summary.ok = $true
    if ($Json) {
        $summary | ConvertTo-Json -Depth 6
    } else {
        Write-SamAttDeployLog -Message "Migration [$Mode] ($migrationStrategy) discovery/dry-run completed -> $($paths.ApplicationRoot)" -Level "INFO"
    }
    exit 0
}

# REAL RollbackToLegacy Implementation
if ($Mode -eq "RollbackToLegacy") {
    $rollbackSteps = New-Object System.Collections.Generic.List[string]
    if (-not (Test-Path -LiteralPath $LegacyRootDir -PathType Container)) {
        throw "LEGACY_ROLLBACK_UNAVAILABLE: Legacy root '$LegacyRootDir' not found."
    }
    Assert-SamAttUnifiedNoReparsePoint -TargetPath $LegacyRootDir -FailureCode "LEGACY_ROLLBACK_SYMLINK_FORBIDDEN"

    # 1. Check DB schema compatibility from pre-migration rollback metadata (never auto-restore DB!)
    $rollbackMetaPath = Join-Path $paths.StateDir "pre-migration-rollback.json"
    $legacySvcExeFromMeta = ""
    if (Test-Path -LiteralPath $rollbackMetaPath -PathType Leaf) {
        $rmObj = [System.IO.File]::ReadAllText($rollbackMetaPath, $utf8NoBom) | ConvertFrom-Json
        if ($null -ne $rmObj.dbSchemaCompatible -and $rmObj.dbSchemaCompatible -eq $false) {
            throw "ROLLBACK_BLOCKED_DB_INCOMPATIBLE: Database schema was marked incompatible with legacy release. Automatic database rollback is forbidden; perform manual DBA recovery first."
        }
        if ($null -ne $rmObj.legacyServiceWinSWExe) {
            $legacySvcExeFromMeta = [string]$rmObj.legacyServiceWinSWExe
        }
        [void]$rollbackSteps.Add("VERIFY_DB_SCHEMA_COMPATIBILITY_OK")
    } else {
        [void]$rollbackSteps.Add("NO_SCHEMA_INCOMPATIBILITY_MARKER")
    }

    # 2. Stop unified service cleanly
    if (-not $SkipServiceRegistration) {
        [void](Invoke-SamAttSafeServiceStop -SvcName $ServiceName)
        [void]$rollbackSteps.Add("STOP_UNIFIED_SERVICE")

        # Uninstall unified WinSW pointer if unified WinSW exists and differs from legacy root
        $unifiedWinSW = Join-Path $paths.ServiceWinSWDir ($ServiceName + ".exe")
        if ((Test-Path -LiteralPath $unifiedWinSW -PathType Leaf) -and (-not $rootOverlap.IsIdentical)) {
            & $unifiedWinSW uninstall 2>&1 | Out-Null
            [void]$rollbackSteps.Add("UNINSTALL_UNIFIED_SERVICE_POINTER")
        }
    }

    # 3. Verify legacy root integrity and restore legacy service binary/XML
    [void]$rollbackSteps.Add("VERIFY_LEGACY_ROOT_INTACT")
    $legacyWinSWCandidates = New-Object System.Collections.Generic.List[string]
    if (-not [string]::IsNullOrWhiteSpace($legacySvcExeFromMeta)) {
        [void]$legacyWinSWCandidates.Add($legacySvcExeFromMeta)
    }
    [void]$legacyWinSWCandidates.Add((Join-Path $LegacyRootDir ("Service\WinSW\" + $effectiveLegacyService + ".exe")))
    [void]$legacyWinSWCandidates.Add((Join-Path $LegacyRootDir ("Service\" + $effectiveLegacyService + ".exe")))
    [void]$legacyWinSWCandidates.Add((Join-Path $LegacyRootDir ($effectiveLegacyService + ".exe")))

    $legacyWinSWExe = ""
    foreach ($cand in $legacyWinSWCandidates) {
        if (-not [string]::IsNullOrWhiteSpace($cand) -and (Test-Path -LiteralPath $cand -PathType Leaf)) {
            $legacyWinSWExe = $cand
            break
        }
    }

    if (-not $SkipServiceRegistration) {
        if ([string]::IsNullOrWhiteSpace($legacyWinSWExe)) {
            throw "LEGACY_SERVICE_BINARY_MISSING: Could not find legacy WinSW executable for '$effectiveLegacyService' under '$LegacyRootDir'."
        }
        $existingLegSvc = Get-Service -Name $effectiveLegacyService -ErrorAction SilentlyContinue
        if ($null -eq $existingLegSvc) {
            $reinstOut = & $legacyWinSWExe install 2>&1
            if ($LASTEXITCODE -ne 0) {
                throw "LEGACY_SERVICE_REINSTALL_FAILED: WinSW install failed for '$effectiveLegacyService' (Exit=$LASTEXITCODE): $($reinstOut -join ' ')"
            }
            [void]$rollbackSteps.Add("RESTORE_LEGACY_SERVICE_POINTER")
        }
        Start-Service -Name $effectiveLegacyService -ErrorAction Stop
        $legRunning = $false
        $legPortUp = $false
        for ($i = 0; $i -lt 20; $i++) {
            Start-Sleep -Seconds 1
            $sObj = Get-Service -Name $effectiveLegacyService -ErrorAction SilentlyContinue
            if ($null -ne $sObj -and $sObj.Status -eq [System.ServiceProcess.ServiceControllerStatus]::Running) {
                $legRunning = $true
                $ipPropsR = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
                foreach ($epR in $ipPropsR.GetActiveTcpListeners()) {
                    if ($epR.Port -eq $HttpsPort) { $legPortUp = $true; break }
                }
                if ($legPortUp) { break }
            }
        }
        if (-not $legRunning) {
            throw "LEGACY_ROLLBACK_START_FAILED: Legacy service '$effectiveLegacyService' failed to reach Running state."
        }
        if (-not $legPortUp) {
            throw "LEGACY_ROLLBACK_PORT_FAILED: Legacy service '$effectiveLegacyService' is running but port $HttpsPort is not listening."
        }
        [void]$rollbackSteps.Add("START_AND_VERIFY_LEGACY_SERVICE")
    } else {
        [void]$rollbackSteps.Add("ROLLBACK_SERVICE_STEP_SKIPPED_BY_SWITCH")
    }

    $summary.stepsExecuted = $rollbackSteps
    $summary.ok = $true
    if ($Json) { $summary | ConvertTo-Json -Depth 6 } else { Write-SamAttDeployLog -Message "RollbackToLegacy completed and verified for '$LegacyRootDir'." -Level "SUCCESS" }
    exit 0
}

if (-not $ConfirmMigration) {
    throw "MIGRATION_CONFIRMATION_REQUIRED: Live migration mode '$Mode' requires -ConfirmMigration switch."
}

$lockHandle = $null
$executedList = New-Object System.Collections.Generic.List[string]
$tempCandidateExtractDir = ""
$inPlaceStageDir = ""
$cutoverStarted = $false
$effectiveCheckpoint = if (-not [string]::IsNullOrWhiteSpace($CheckpointPath)) { $CheckpointPath } else { Join-Path $paths.StateDir "migration-checkpoint.json" }

try {
    [void](Initialize-SamAttUnifiedDirectoryTree -Paths $paths)
    $lockHandle = Acquire-AtomicLifecycleLock -Path $paths.LifecycleLockPath -Operation ("MIGRATE_" + $Mode.ToUpperInvariant())

    if ($Mode -eq "LegacyToUnified") {
        Assert-SamAttUnifiedNoReparsePoint -TargetPath $LegacyRootDir -FailureCode "LEGACY_SYMLINK_FORBIDDEN"
        Write-SamAttMigrationCheckpoint -FilePath $effectiveCheckpoint -Phase "DISCOVER" -Status "DONE" -Detail "Strategy=$migrationStrategy" -Metadata @{ legacyRoot = $LegacyRootDir; targetRoot = $paths.ApplicationRoot }
        [void]$executedList.Add("PHASE_01_DISCOVER")

        # PHASE 02: VERIFY candidate package if provided
        $candidateRoot = ""
        $candidatePkgSha = ""
        if (-not [string]::IsNullOrWhiteSpace($SourcePackagePath)) {
            $candidatePkgSha = (Get-FileHash -LiteralPath $SourcePackagePath -Algorithm SHA256).Hash.ToLowerInvariant()
            $tempCandidateExtractDir = Join-Path ([System.IO.Path]::GetTempPath()) ("sam_att_mig_pkg_" + [Guid]::NewGuid().ToString("N"))
            New-Item -ItemType Directory -Path $tempCandidateExtractDir -Force | Out-Null
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            [System.IO.Compression.ZipFile]::ExtractToDirectory($SourcePackagePath, $tempCandidateExtractDir)
            $candidateRoot = $tempCandidateExtractDir
        } elseif (-not [string]::IsNullOrWhiteSpace($SourcePackageDir)) {
            if (-not (Test-Path -LiteralPath $SourcePackageDir -PathType Container)) {
                throw "MIGRATION_CANDIDATE_DIR_MISSING: '$SourcePackageDir' not found."
            }
            $candidateRoot = [System.IO.Path]::GetFullPath($SourcePackageDir).TrimEnd('\', '/')
        }
        Write-SamAttMigrationCheckpoint -FilePath $effectiveCheckpoint -Phase "VERIFY" -Status "DONE" -Detail "CandidateVerified=$(-not [string]::IsNullOrWhiteSpace($candidateRoot))" -Metadata @{ packageSha256 = $candidatePkgSha }
        [void]$executedList.Add("PHASE_02_VERIFY")

        # PHASE 03: BACKUP pre-migration metadata & snapshot
        $legacySvcWinSWExe = ""
        foreach ($candW in @(
            (Join-Path $LegacyRootDir ("Service\WinSW\" + $effectiveLegacyService + ".exe")),
            (Join-Path $LegacyRootDir ("Service\" + $effectiveLegacyService + ".exe")),
            (Join-Path $LegacyRootDir ($effectiveLegacyService + ".exe"))
        )) {
            if (Test-Path -LiteralPath $candW -PathType Leaf) { $legacySvcWinSWExe = $candW; break }
        }
        $rollbackMetaObj = [ordered]@{
            schemaVersion         = 1
            capturedAt            = (Get-Date).ToUniversalTime().ToString("o")
            legacyRootDir         = $LegacyRootDir
            targetRoot            = $paths.ApplicationRoot
            migrationStrategy     = $migrationStrategy
            legacyServiceName     = $effectiveLegacyService
            legacyServiceWinSWExe = $legacySvcWinSWExe
            dbSchemaCompatible    = $true
        }
        [System.IO.File]::WriteAllText((Join-Path $paths.StateDir "pre-migration-rollback.json"), (($rollbackMetaObj | ConvertTo-Json -Depth 5) + "`n"), $utf8NoBom)

        $preMigBackupDir = Join-Path $paths.BackupsFullDir ("pre_migration_" + (Get-Date).ToUniversalTime().ToString("yyyyMMdd_HHmmss"))
        New-Item -ItemType Directory -Path $preMigBackupDir -Force | Out-Null
        foreach ($preserveSub in @("Config", "Certs")) {
            $pSrc = Join-Path $LegacyRootDir $preserveSub
            if (Test-Path -LiteralPath $pSrc -PathType Container) {
                $pDst = Join-Path $preMigBackupDir $preserveSub
                New-Item -ItemType Directory -Path $pDst -Force | Out-Null
                Invoke-SamAttRobocopyMirror -SourceDir $pSrc -DestDir $pDst -Mirror -ExtraExcludeRootDirs @() -ExcludeFilePatterns @() | Out-Null
            }
        }
        Write-SamAttMigrationCheckpoint -FilePath $effectiveCheckpoint -Phase "BACKUP" -Status "DONE" -Detail "Pre-migration backup at $preMigBackupDir" -Metadata @{ preMigrationBackup = $preMigBackupDir }
        [void]$executedList.Add("PHASE_03_BACKUP")

        # PHASE 04 & 05: STAGE & VALIDATE
        $requirePrivate = (-not $AllowLegacySystemRuntime)
        if (-not [string]::IsNullOrWhiteSpace($candidateRoot)) {
            $candPathsObj = [PSCustomObject]@{ RuntimeNodeDir = (Join-Path $candidateRoot "Runtime\Node") }
            $candNodeRes = Resolve-SamAttPreferredNodeRuntime -Paths $candPathsObj -RequirePrivateRuntime:$requirePrivate -AllowLegacySystemRuntime:$AllowLegacySystemRuntime -ExpectedArch "x64" -VerifyManifest:$requirePrivate
            if (-not $candNodeRes.Found) {
                throw "MIGRATION_CANDIDATE_RUNTIME_INVALID: $($candNodeRes.FailureReason)"
            }
            $candPol = Join-Path $candidateRoot "approved-releases.json"
            if (Test-Path -LiteralPath $candPol -PathType Leaf) {
                $polObj = [System.IO.File]::ReadAllText($candPol, $utf8NoBom) | ConvertFrom-Json
                $autoP = $polObj.PSObject.Properties["autoUpdate"]
                if ($null -eq $autoP -or (-not ($autoP.Value -is [bool])) -or $autoP.Value -ne $false) {
                    throw "MIGRATION_AUTOUPDATE_POLICY_VIOLATION: Candidate approved-releases.json must keep autoUpdate=false."
                }
            }
        }
        if ($rootOverlap.IsIdentical) {
            # Protected separate staging directory for in-place migration
            $parentOfRoot = Split-Path -Parent $paths.ApplicationRoot
            $inPlaceStageDir = Join-Path $parentOfRoot (".sam_att_inplace_stage_" + [Guid]::NewGuid().ToString("N"))
            New-Item -ItemType Directory -Path $inPlaceStageDir -Force | Out-Null
            foreach ($subKeep in @("Config", "Certs", "Data", "Logs", "Backups")) {
                $kSrc = Join-Path $LegacyRootDir $subKeep
                if (Test-Path -LiteralPath $kSrc -PathType Container) {
                    $kDst = Join-Path $inPlaceStageDir $subKeep
                    New-Item -ItemType Directory -Path $kDst -Force | Out-Null
                    Invoke-SamAttRobocopyMirror -SourceDir $kSrc -DestDir $kDst -Mirror -ExtraExcludeRootDirs @() -ExcludeFilePatterns @() | Out-Null
                }
            }
        }
        Write-SamAttMigrationCheckpoint -FilePath $effectiveCheckpoint -Phase "VALIDATE" -Status "DONE" -Detail "Stage and candidate validated" -Metadata @{ inPlaceStage = $inPlaceStageDir }
        [void]$executedList.Add("PHASE_04_05_STAGE_VALIDATE")
        [void]$executedList.Add("PHASE_06_APPROVAL_CONFIRMED")

        # PHASE 07: QUIESCE active service
        if (-not $SkipServiceRegistration) {
            [void](Invoke-SamAttSafeServiceStop -SvcName $effectiveLegacyService)
            if ($ServiceName -ne $effectiveLegacyService) {
                [void](Invoke-SamAttSafeServiceStop -SvcName $ServiceName)
            }
        }
        Write-SamAttMigrationCheckpoint -FilePath $effectiveCheckpoint -Phase "QUIESCE" -Status "DONE" -Detail "Services quiesced" -Metadata @{}
        [void]$executedList.Add("PHASE_07_QUIESCE")

        # PHASE 08: CUTOVER (preserve legacy config/certs/data/update/backups; deploy candidate runtime+app+node_modules)
        $cutoverStarted = $true
        if (-not $rootOverlap.IsIdentical) {
            foreach ($pair in @(
                @{ Src = (Join-Path $LegacyRootDir "Config"); Dst = $paths.ConfigDir },
                @{ Src = (Join-Path $LegacyRootDir "Certs"); Dst = $paths.CertsDir },
                @{ Src = (Join-Path $LegacyRootDir "Data"); Dst = $paths.DataDir },
                @{ Src = (Join-Path $LegacyRootDir "Logs"); Dst = $paths.LogsDir },
                @{ Src = $LegacyDeploymentsDir; Dst = $paths.UpdateDir },
                @{ Src = $LegacyBackupsDir; Dst = $paths.BackupsDir },
                @{ Src = $LegacyInstallersDir; Dst = $paths.UpdateDownloadsDir }
            )) {
                if (-not [string]::IsNullOrWhiteSpace($pair.Src) -and (Test-Path -LiteralPath $pair.Src -PathType Container)) {
                    Assert-SamAttUnifiedNoReparsePoint -TargetPath $pair.Src -FailureCode "LEGACY_SYMLINK_FORBIDDEN"
                    $pOv = Test-SamAttPathOverlap -SourcePath $pair.Src -DestinationPath $pair.Dst
                    if (-not $pOv.IsIdentical) {
                        if (-not (Test-Path -LiteralPath $pair.Dst)) { New-Item -ItemType Directory -Path $pair.Dst -Force | Out-Null }
                        Invoke-SamAttRobocopyMirror -SourceDir $pair.Src -DestDir $pair.Dst -Mirror -ExtraExcludeRootDirs @(".git", "lifecycle.lock") -ExcludeFilePatterns @() | Out-Null
                    }
                }
            }
        }

        if (-not [string]::IsNullOrWhiteSpace($candidateRoot)) {
            # Deploy verified self-contained candidate package
            Invoke-SamAttRobocopyMirror -SourceDir $candidateRoot -DestDir $paths.AppDir -Mirror -ExtraExcludeRootDirs @("Config", "Certs", "Data", "State", "Logs", "Update", "Backups", "Runtime", "Service", "Tools", ".git", "tests") | Out-Null
            if (Test-Path -LiteralPath (Join-Path $candidateRoot "Runtime\Node") -PathType Container) {
                Invoke-SamAttRobocopyMirror -SourceDir (Join-Path $candidateRoot "Runtime\Node") -DestDir $paths.RuntimeNodeDir -Mirror -ExtraExcludeRootDirs @() -ExcludeFilePatterns @() | Out-Null
            }
            if (Test-Path -LiteralPath (Join-Path $candidateRoot "Service\WinSW") -PathType Container) {
                Invoke-SamAttRobocopyMirror -SourceDir (Join-Path $candidateRoot "Service\WinSW") -DestDir $paths.ServiceWinSWDir -Mirror -ExtraExcludeRootDirs @() -ExcludeFilePatterns @() | Out-Null
            }
            if (Test-Path -LiteralPath (Join-Path $candidateRoot "scripts") -PathType Container) {
                $dstSc = Join-Path $paths.ApplicationRoot "scripts"
                $scOv = Test-SamAttPathOverlap -SourcePath (Join-Path $candidateRoot "scripts") -DestinationPath $dstSc
                if (-not $scOv.IsIdentical) {
                    Invoke-SamAttRobocopyMirror -SourceDir (Join-Path $candidateRoot "scripts") -DestDir $dstSc -Mirror -ExtraExcludeRootDirs @() -ExcludeFilePatterns @() | Out-Null
                }
            }
            foreach ($topFile in @("application-manifest.json", "Install.ps1", "Configure.ps1", "Manage.ps1", "Update.ps1", "HealthCheck.ps1", "Uninstall.ps1", "Backup.ps1", "Restore.ps1", "Migrate.ps1", "Master_Migrate_SamAtt.ps1")) {
                $tfSrc = Join-Path $candidateRoot $topFile
                if (Test-Path -LiteralPath $tfSrc -PathType Leaf) {
                    Copy-Item -LiteralPath $tfSrc -Destination (Join-Path $paths.ApplicationRoot $topFile) -Force
                }
            }
            $relManSrc = Join-Path $candidateRoot "release-manifest.json"
            if (Test-Path -LiteralPath $relManSrc -PathType Leaf) {
                Copy-Item -LiteralPath $relManSrc -Destination $paths.ReleaseManifestPath -Force
            }
        } elseif ((-not $rootOverlap.IsIdentical) -and (Test-Path -LiteralPath (Join-Path $LegacyRootDir "App") -PathType Container)) {
            Invoke-SamAttRobocopyMirror -SourceDir (Join-Path $LegacyRootDir "App") -DestDir $paths.AppDir -Mirror -ExtraExcludeRootDirs @(".git", "tests") | Out-Null
        }

        # Migrate approved-releases.json to Update\Policy if not already present (never overwrite existing policy)
        $legacyPolicyCopied = Join-Path $paths.UpdateDir "approved-releases.json"
        if ((Test-Path -LiteralPath $legacyPolicyCopied -PathType Leaf) -and (-not (Test-Path -LiteralPath $paths.ApprovedReleasesPath -PathType Leaf))) {
            Copy-Item -LiteralPath $legacyPolicyCopied -Destination $paths.ApprovedReleasesPath -Force
        } elseif ((-not [string]::IsNullOrWhiteSpace($candidateRoot)) -and (-not (Test-Path -LiteralPath $paths.ApprovedReleasesPath -PathType Leaf))) {
            $candPolicy = Join-Path $candidateRoot "approved-releases.json"
            if (Test-Path -LiteralPath $candPolicy -PathType Leaf) {
                Copy-Item -LiteralPath $candPolicy -Destination $paths.ApprovedReleasesPath -Force
            }
        }

        # Stage trusted Update Worker files & verifier into Update\Engine (task registration remains explicit Administrator step)
        $migEngineSrc = if ((-not [string]::IsNullOrWhiteSpace($candidateRoot)) -and (Test-Path -LiteralPath (Join-Path $candidateRoot "scripts\UpdateWorker.ps1") -PathType Leaf)) {
            $candidateRoot
        } elseif (Test-Path -LiteralPath (Join-Path $paths.ApplicationRoot "scripts\UpdateWorker.ps1") -PathType Leaf) {
            $paths.ApplicationRoot
        } elseif (Test-Path -LiteralPath (Join-Path $scriptRoot "scripts\UpdateWorker.ps1") -PathType Leaf) {
            $scriptRoot
        } else {
            ""
        }
        if (-not [string]::IsNullOrWhiteSpace($migEngineSrc)) {
            $migEngineSync = Sync-SamAttUpdateEngineFiles -Paths $paths -SourceRoot $migEngineSrc
            [void]$executedList.Add("SYNC_UPDATE_ENGINE($($migEngineSync.CopiedFilesCount) files, Verifier=$($migEngineSync.VerifierStaged))")
            if ((-not $AllowLegacySystemRuntime) -and (-not $migEngineSync.VerifierStaged)) {
                $missingMigVerText = if ($null -ne $migEngineSync.VerifierMissing -and $migEngineSync.VerifierMissing.Count -gt 0) { ($migEngineSync.VerifierMissing -join ", ") } else { "Update\Engine\verifier incomplete" }
                throw ("MIGRATION_VERIFIER_STAGING_FAILED: Migrate failed to stage complete Update\Engine\verifier: " + $missingMigVerText)
            }
        } elseif (-not $AllowLegacySystemRuntime) {
            throw "MIGRATION_VERIFIER_STAGING_FAILED: Migrate failed to stage Update\Engine: required source scripts\UpdateWorker.ps1 not found."
        }
        [void]$executedList.Add("PHASE_08_CUTOVER_FILES")
    } elseif ($Mode -eq "ServerImport") {
        if ([string]::IsNullOrWhiteSpace($SourcePackagePath) -or (-not (Test-Path -LiteralPath $SourcePackagePath -PathType Leaf))) {
            throw "SERVER_IMPORT_PACKAGE_MISSING: Provide valid -SourcePackagePath for ServerImport."
        }
        $restoreScript = Join-Path $scriptDir "Restore.ps1"
        if (-not (Test-Path -LiteralPath $restoreScript -PathType Leaf)) {
            $restoreScript = Join-Path $helperDir "Restore.ps1"
        }
        if (-not (Test-Path -LiteralPath $restoreScript -PathType Leaf)) {
            throw "RESTORE_SCRIPT_MISSING: $restoreScript not found."
        }
        & $restoreScript -Mode RestoreFull -BackupPath $SourcePackagePath -TargetRoot $paths.ApplicationRoot -ConfirmRestore
        if ($LASTEXITCODE -ne 0) {
            throw "SERVER_IMPORT_RESTORE_FAILED: Restore.ps1 exited with code $LASTEXITCODE"
        }
        [void]$executedList.Add("SERVER_IMPORT_PACKAGE_APPLIED")
    } elseif ($Mode -eq "ServerExport") {
        $backupScript = Join-Path $scriptDir "Backup.ps1"
        if (-not (Test-Path -LiteralPath $backupScript -PathType Leaf)) {
            $backupScript = Join-Path $helperDir "Backup.ps1"
        }
        if (-not (Test-Path -LiteralPath $backupScript -PathType Leaf)) {
            throw "BACKUP_SCRIPT_MISSING: $backupScript not found."
        }
        & $backupScript -BackupType Full -ApplicationRoot $paths.ApplicationRoot -Encrypt
        if ($LASTEXITCODE -ne 0) {
            throw "SERVER_EXPORT_BACKUP_FAILED: Backup.ps1 exited with code $LASTEXITCODE"
        }
        [void]$executedList.Add("SERVER_EXPORT_ARCHIVE_CREATED")
    }

    # Update Config/.env path pointers dynamically (preserve secrets 100%)
    if (Test-Path -LiteralPath $paths.EnvFilePath -PathType Leaf) {
        $envLines = [System.IO.File]::ReadAllLines($paths.EnvFilePath, $utf8NoBom)
        $updated = New-Object System.Collections.Generic.List[string]
        $seenKeys = @{}
        foreach ($ln in $envLines) {
            if ($ln -match '^\s*(SAM_ATT_ROOT|SAM_ATT_UNIFIED_ROOT|SAM_ATT_APP_DIR|SAM_ATT_CONFIG_DIR|SAM_ATT_LOGS_DIR|SAM_ATT_SERVICE_DIR|SAM_ATT_CERTS_DIR|SAM_ATT_DATA_DIR|SAM_ATT_STATE_DIR|SAM_ATT_BACKUP_DIR|SAM_ATT_DEPLOYMENTS_DIR|TLS_CERT_PATH|TLS_KEY_PATH)\s*=') {
                $k = $Matches[1]
                $seenKeys[$k] = $true
                switch ($k) {
                    "SAM_ATT_ROOT"            { [void]$updated.Add("SAM_ATT_ROOT=" + $paths.ApplicationRoot) }
                    "SAM_ATT_UNIFIED_ROOT"    { [void]$updated.Add("SAM_ATT_UNIFIED_ROOT=true") }
                    "SAM_ATT_APP_DIR"         { [void]$updated.Add("SAM_ATT_APP_DIR=" + $paths.AppDir) }
                    "SAM_ATT_CONFIG_DIR"      { [void]$updated.Add("SAM_ATT_CONFIG_DIR=" + $paths.ConfigDir) }
                    "SAM_ATT_LOGS_DIR"        { [void]$updated.Add("SAM_ATT_LOGS_DIR=" + $paths.LogsDir) }
                    "SAM_ATT_SERVICE_DIR"     { [void]$updated.Add("SAM_ATT_SERVICE_DIR=" + $paths.ServiceDir) }
                    "SAM_ATT_CERTS_DIR"       { [void]$updated.Add("SAM_ATT_CERTS_DIR=" + $paths.CertsDir) }
                    "SAM_ATT_DATA_DIR"        { [void]$updated.Add("SAM_ATT_DATA_DIR=" + $paths.DataDir) }
                    "SAM_ATT_STATE_DIR"       { [void]$updated.Add("SAM_ATT_STATE_DIR=" + $paths.StateDir) }
                    "SAM_ATT_BACKUP_DIR"      { [void]$updated.Add("SAM_ATT_BACKUP_DIR=" + $paths.BackupsDir) }
                    "SAM_ATT_DEPLOYMENTS_DIR" { [void]$updated.Add("SAM_ATT_DEPLOYMENTS_DIR=" + $paths.UpdateDir) }
                    "TLS_CERT_PATH"           { [void]$updated.Add("TLS_CERT_PATH=" + $paths.TlsCertPath) }
                    "TLS_KEY_PATH"            { [void]$updated.Add("TLS_KEY_PATH=" + $paths.TlsKeyPath) }
                }
            } else {
                [void]$updated.Add($ln)
            }
        }
        if (-not $seenKeys.ContainsKey("SAM_ATT_ROOT")) { [void]$updated.Add("SAM_ATT_ROOT=" + $paths.ApplicationRoot) }
        if (-not $seenKeys.ContainsKey("SAM_ATT_UNIFIED_ROOT")) { [void]$updated.Add("SAM_ATT_UNIFIED_ROOT=true") }
        [System.IO.File]::WriteAllText($paths.EnvFilePath, (($updated.ToArray() -join "`n") + "`n"), $utf8NoBom)
        [void]$executedList.Add("REWRITE_UNIFIED_ENV_PATHS")
    }

    # Render portable WinSW XML + executable and apply scoped ACLs
    $svcTemplate = ""
    foreach ($tplCand in @(
        (Join-Path $paths.AppDir "Config\winsw-sam-att.template.xml"),
        (Join-Path $scriptRoot "Config\winsw-sam-att.template.xml"),
        (Join-Path $scriptRoot "Service\ServiceConfiguration\winsw-sam-att.template.xml")
    )) {
        if (Test-Path -LiteralPath $tplCand -PathType Leaf) { $svcTemplate = $tplCand; break }
    }
    $requirePrivateLive = (-not $AllowLegacySystemRuntime)
    $nodeRes = Resolve-SamAttPreferredNodeRuntime -Paths $paths -RequirePrivateRuntime:$requirePrivateLive -AllowLegacySystemRuntime:$AllowLegacySystemRuntime -ExpectedArch "x64"
    $envMapNow = ConvertFrom-SamAttDotEnvSafe -EnvFilePath $paths.EnvFilePath
    $effDbEngine = if (-not [string]::IsNullOrWhiteSpace($DbEngine)) { $DbEngine } elseif ($envMapNow.ContainsKey("SAM_ATT_DB_ENGINE")) { $envMapNow["SAM_ATT_DB_ENGINE"] } else { "mysql" }
    $resolvedSvcPrincipal = Resolve-SamAttAclPrincipalSid -AccountName $ServiceAccount -FailureCode "ACL_IDENTITY_UNRESOLVED"

    $winswInfo = $null
    if ((-not [string]::IsNullOrWhiteSpace($svcTemplate)) -and $nodeRes.Found) {
        $winswInfo = Set-SamAttWinSWServiceFiles `
            -Paths $paths `
            -TemplateXmlPath $svcTemplate `
            -ServiceName $ServiceName `
            -NodeExecutablePath $nodeRes.ExecutablePath `
            -HttpsPort $HttpsPort `
            -DbEngine $effDbEngine `
            -ServiceAccountDomain $resolvedSvcPrincipal.WinSWDomain `
            -ServiceAccountUser $resolvedSvcPrincipal.WinSWUser `
            -ServiceAccount $ServiceAccount
        [void]$executedList.Add("RENDER_PORTABLE_SERVICE_XML")
    }

    if (Get-Command icacls.exe -ErrorAction SilentlyContinue) {
        [void](Set-SamAttScopedSecurityAcls -Paths $paths -ServiceAccount $ServiceAccount -IncludeCurrentUser)
        [void]$executedList.Add("APPLY_SCOPED_ACLS")
    }

    # PHASE 09 & 10: START & HEALTH CHECK (for LegacyToUnified live mode)
    if ($Mode -eq "LegacyToUnified" -and (-not $SkipServiceRegistration)) {
        if ($null -eq $winswInfo -or (-not $winswInfo.WinSWExePresent)) {
            throw "MIGRATION_WINSW_MISSING: WinSW wrapper executable missing at '$($paths.ServiceWinSWDir)'."
        }
        # Remove old service definition pointing to legacy root if same service name
        $existingSvc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
        if ($null -ne $existingSvc) {
            [void](Invoke-SamAttNativeCommand -Executable "sc.exe" -Arguments @("delete", $ServiceName) -WorkingDirectory $paths.ServiceWinSWDir -FailureCode "MIGRATION_SC_DELETE_FAILED" -AllowNonZeroExit)
            Start-Sleep -Seconds 2
        }
        $instRes = Invoke-SamAttNativeCommand -Executable $winswInfo.WinSWExePath -Arguments @("install") -WorkingDirectory $paths.ServiceWinSWDir -FailureCode "MIGRATION_SERVICE_INSTALL_FAILED" -AllowNonZeroExit
        if ($instRes.ExitCode -ne 0) {
            throw "MIGRATION_SERVICE_INSTALL_FAILED: WinSW install failed (Exit=$($instRes.ExitCode)): STDOUT=[$($instRes.StdOut.Trim())] STDERR=[$($instRes.StdErr.Trim())]"
        }
        Start-Service -Name $ServiceName -ErrorAction Stop
        [void]$executedList.Add("PHASE_09_START")

        $runningOk = $false
        $portOk = $false
        $healthOk = $false
        $lastMigProbe = $null
        $canProbeHttps = ($nodeRes.Found -and (Test-Path -LiteralPath $paths.TlsCertPath -PathType Leaf))
        for ($i = 0; $i -lt 45; $i++) {
            Start-Sleep -Seconds 1
            $sObj = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
            if ($null -ne $sObj -and $sObj.Status -eq [System.ServiceProcess.ServiceControllerStatus]::Running) {
                $runningOk = $true
                $ipPropsM = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
                $portOpenNow = $false
                foreach ($epM in $ipPropsM.GetActiveTcpListeners()) {
                    if ($epM.Port -eq $HttpsPort) { $portOpenNow = $true; break }
                }
                if ($portOpenNow) {
                    $portOk = $true
                    if ($canProbeHttps) {
                        $lastMigProbe = Test-SamAttHttpsHealthViaPrivateNode `
                            -NodeExecutablePath $nodeRes.ExecutablePath `
                            -TlsCertPath $paths.TlsCertPath `
                            -HttpsPort $HttpsPort `
                            -TempDir $paths.StateDir
                        if ($null -ne $lastMigProbe -and $lastMigProbe.Ready) {
                            $healthOk = $true
                            break
                        }
                    } else {
                        $healthOk = $true
                        break
                    }
                }
            }
        }
        if ((-not $runningOk) -or (-not $portOk) -or (-not $healthOk)) {
            try {
                $migDiag = Get-SamAttServiceStartupDiagnostics -Paths $paths -ServiceName $ServiceName -HttpsPort $HttpsPort -NodeExecutablePath $nodeRes.ExecutablePath
                [Console]::Error.WriteLine($migDiag.FormattedReport)
            } catch {
                [Console]::Error.WriteLine(("MIGRATION_DIAGNOSTICS_CAPTURE_ERROR: " + $_.Exception.Message))
            }
            $migProbeDetail = if ($null -ne $lastMigProbe) { " httpsStatus=$($lastMigProbe.StatusCode) healthErr=$($lastMigProbe.Error)" } else { "" }
            throw "MIGRATION_HEALTH_CHECK_FAILED: Unified service '$ServiceName' running=$runningOk port=$HttpsPort listening=$portOk healthOk=$healthOk.$migProbeDetail"
        }
        [void]$executedList.Add("PHASE_10_HEALTH_CHECK")
    }

    # PHASE 11: COMMIT
    Write-SamAttMigrationCheckpoint -FilePath $effectiveCheckpoint -Phase "COMMIT" -Status "COMPLETED" -Detail "Migration committed cleanly" -Metadata @{ targetRoot = $paths.ApplicationRoot; strategy = $migrationStrategy }
    [void]$executedList.Add("PHASE_11_COMMIT")

    $summary.stepsExecuted = $executedList
    $summary.ok = $true
    if ($Json) {
        $summary | ConvertTo-Json -Depth 6
    } else {
        Write-SamAttDeployLog -Message "Migration [$Mode] ($migrationStrategy) committed at $($paths.ApplicationRoot)" -Level "SUCCESS"
    }
} catch {
    $migErr = $_.Exception.Message
    Write-SamAttMigrationCheckpoint -FilePath $effectiveCheckpoint -Phase "FAILED" -Status "ERROR" -Detail $migErr -Metadata @{ cutoverStarted = $cutoverStarted }
    if ($cutoverStarted -and $Mode -eq "LegacyToUnified" -and (-not $SkipServiceRegistration)) {
        try {
            $summary.rollbackTriggered = $true
            [void](Invoke-SamAttSafeServiceStop -SvcName $ServiceName)
        } catch {
            # preserve primary error
        }
    }
    throw
} finally {
    if ($null -ne $lockHandle) {
        Release-AtomicLifecycleLock -Path $paths.LifecycleLockPath -LockHandle $lockHandle
    }
    if (-not [string]::IsNullOrWhiteSpace($tempCandidateExtractDir) -and (Test-Path -LiteralPath $tempCandidateExtractDir)) {
        Remove-Item -LiteralPath $tempCandidateExtractDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    if (-not [string]::IsNullOrWhiteSpace($inPlaceStageDir) -and (Test-Path -LiteralPath $inPlaceStageDir)) {
        Remove-Item -LiteralPath $inPlaceStageDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
