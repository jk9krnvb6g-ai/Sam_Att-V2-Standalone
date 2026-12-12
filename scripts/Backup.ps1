<#
.SYNOPSIS
    Sam_Att V2 Standalone - SAM-DEV V1.4 Unified Backup Engine (Backup.ps1)
.DESCRIPTION
    Creates verified, non-recursive backups inside <ApplicationRoot>\Backups (or configured ExternalBackupDestination):
    - Supports -BackupType Application | Database | Full
    - Prevents backup-of-backup recursion by excluding Backups\, Update\Downloads\, Update\Staging\, Logs\, caches
    - Checks free disk space before writing
    - Passes MariaDB/MySQL credentials strictly via temporary --defaults-extra-file (deleted in finally, zero CLI password exposure)
    - Generates SHA-256 manifest + RESTORE_INSTRUCTIONS.md and supports AES-256-GCM encryption via Certs\backup-archive.key
    - Cleans up older backups beyond -RetentionCount safely
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [ValidateSet("Application", "Database", "Full")]
    [string]$BackupType = "Full",
    [string]$ApplicationRoot = "",
    [string]$ExternalBackupDestination = "",
    [int]$RetentionCount = 10,
    [switch]$Encrypt,
    [string]$EncryptionKeyPath = "",
    [string]$DumpExecutablePath = "",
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

if ($RetentionCount -lt 1 -or $RetentionCount -gt 365) {
    throw "INVALID_RETENTION_COUNT: RetentionCount must be between 1 and 365."
}

$isDryRun = ($DryRun -or $WhatIfPreference)
$paths = Get-SamAttUnifiedPaths -ApplicationRoot $ApplicationRoot -CallerScriptRoot $scriptRoot -ExternalBackupDestination $ExternalBackupDestination

$subDir = switch ($BackupType) {
    "Application" { $paths.BackupsApplicationDir }
    "Database"    { $paths.BackupsDatabaseDir }
    default       { $paths.BackupsFullDir }
}
$targetOutputRoot = if (-not [string]::IsNullOrWhiteSpace($paths.ExternalBackupDestination)) {
    Assert-SamAttUnifiedNoReparsePoint -TargetPath $paths.ExternalBackupDestination -FailureCode "BACKUP_EXTERNAL_SYMLINK_FORBIDDEN"
    Join-Path $paths.ExternalBackupDestination $BackupType
} else {
    $subDir
}

$timestamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd_HHmmss")
$baseArchiveName = "SamAtt_${BackupType}_${timestamp}"
$nodeRes = Resolve-SamAttPreferredNodeRuntime -Paths $paths
$envVars = ConvertFrom-SamAttDotEnvSafe -EnvFilePath $paths.EnvFilePath

$resolvedKeyPath = if (-not [string]::IsNullOrWhiteSpace($EncryptionKeyPath)) {
    [System.IO.Path]::GetFullPath($EncryptionKeyPath)
} else {
    $paths.BackupKeyPath
}
if ($Encrypt -and (-not $nodeRes.Found)) {
    throw "ENCRYPTION_RUNTIME_MISSING: AES-256-GCM encryption requires Node.js (>=22 <27) inside Runtime\Node or system."
}

$diskFreeGb = $null
try {
    $rootDrive = [System.IO.Path]::GetPathRoot($paths.ApplicationRoot)
    if (-not [string]::IsNullOrWhiteSpace($rootDrive) -and $rootDrive.Length -ge 2) {
        $driveObj = [System.IO.DriveInfo]::new($rootDrive)
        $diskFreeGb = [Math]::Round(($driveObj.AvailableFreeSpace / 1GB), 2)
    }
} catch {
    $diskFreeGb = $null
}

$excludedFolders = @("Backups", "Update\Downloads", "Update\Staging", "Logs", ".git", "node_modules\.cache", ".cache")
$summary = [ordered]@{
    architectureStandard = "SAM-DEV V1.4"
    backupType           = $BackupType
    applicationRoot      = $paths.ApplicationRoot
    destinationDir       = $targetOutputRoot
    externalDestination  = $paths.ExternalBackupDestination
    retentionCount       = $RetentionCount
    encrypted            = [bool]$Encrypt
    dryRun               = $isDryRun
    diskFreeGb           = $diskFreeGb
    excludedFolders      = $excludedFolders
    archivePath          = $null
    sha256               = $null
    sha256FilePath       = $null
    instructionsPath     = $null
    removedOldBackups    = 0
    ok                   = $false
}

if ($isDryRun) {
    $summary.archivePath = Join-Path $targetOutputRoot ("${baseArchiveName}" + $(if ($Encrypt) { ".zip.enc" } else { ".zip" }))
    $summary.ok = $true
    if ($Json) {
        $summary | ConvertTo-Json -Depth 5
    } else {
        Write-SamAttDeployLog -Message "[DRY-RUN] Backup ($BackupType) planned -> $($summary.archivePath) (excluding $($excludedFolders -join ', '))" -Level "INFO"
    }
    exit 0
}

if ($null -ne $diskFreeGb -and $diskFreeGb -lt 0.5) {
    throw "INSUFFICIENT_DISK_SPACE: Available free disk space ($diskFreeGb GB) is below minimum 0.5 GB threshold."
}

$lockHandle = $null
$stagingWorkDir = Join-Path ([System.IO.Path]::GetTempPath()) ("sam_att_bk_{0}_{1}" -f $PID, [Guid]::NewGuid().ToString("N").Substring(0, 8))
$defaultsExtraFile = $null
try {
    [void](Initialize-SamAttUnifiedDirectoryTree -Paths $paths)
    if (-not (Test-Path -LiteralPath $targetOutputRoot)) {
        New-Item -ItemType Directory -Path $targetOutputRoot -Force | Out-Null
    }
    Assert-SamAttUnifiedNoReparsePoint -TargetPath $targetOutputRoot -FailureCode "BACKUP_TARGET_SYMLINK_FORBIDDEN"

    $lockHandle = Acquire-AtomicLifecycleLock -Path $paths.LifecycleLockPath -Operation "BACKUP_V14"
    New-Item -ItemType Directory -Path $stagingWorkDir -Force | Out-Null

    $dbDumpFile = $null
    $dbEngine = if ($envVars.ContainsKey("SAM_ATT_DB_ENGINE")) { $envVars["SAM_ATT_DB_ENGINE"] } else { "mysql" }
    $dbVersion = "unknown"

    if ($BackupType -eq "Database" -or $BackupType -eq "Full") {
        if ($dbEngine -eq "sqlite_sandbox") {
            $sqliteSrc = if ($envVars.ContainsKey("SAM_ATT_SQLITE_PATH")) { $envVars["SAM_ATT_SQLITE_PATH"] } else { Join-Path $paths.DataDir "sam_att.sqlite" }
            if (-not (Test-Path -LiteralPath $sqliteSrc -PathType Leaf)) {
                throw "BACKUP_DB_SOURCE_MISSING: SQLite database file not found at '$sqliteSrc'."
            }
            $dbDumpFile = Join-Path $stagingWorkDir "database_sqlite_backup.sqlite"
            Copy-Item -LiteralPath $sqliteSrc -Destination $dbDumpFile -Force
        } else {
            $dumpExe = $DumpExecutablePath
            if ([string]::IsNullOrWhiteSpace($dumpExe)) {
                foreach ($cand in @("mariadb-dump", "mysqldump")) {
                    $found = Get-Command $cand -ErrorAction SilentlyContinue | Select-Object -First 1
                    if ($null -ne $found -and -not [string]::IsNullOrWhiteSpace($found.Source)) {
                        $dumpExe = $found.Source
                        break
                    }
                }
            }
            if ([string]::IsNullOrWhiteSpace($dumpExe) -or (-not (Test-Path -LiteralPath $dumpExe -PathType Leaf))) {
                throw "DB_DUMP_TOOL_MISSING: Could not find mariadb-dump or mysqldump executable."
            }

            $dbHost = if ($envVars.ContainsKey("SAM_ATT_DB_HOST")) { $envVars["SAM_ATT_DB_HOST"] } else { "127.0.0.1" }
            $dbPort = if ($envVars.ContainsKey("SAM_ATT_DB_PORT")) { $envVars["SAM_ATT_DB_PORT"] } else { "3306" }
            $dbName = if ($envVars.ContainsKey("SAM_ATT_DB_NAME")) { $envVars["SAM_ATT_DB_NAME"] } else { "samchuk_attendance_v2" }
            $dbUser = if ($envVars.ContainsKey("SAM_ATT_DB_USER")) { $envVars["SAM_ATT_DB_USER"] } else { "sam_att_app" }
            $dbPass = if ($envVars.ContainsKey("SAM_ATT_DB_PASSWORD")) { $envVars["SAM_ATT_DB_PASSWORD"] } else { "" }

            $defaultsExtraFile = Join-Path $stagingWorkDir "my_backup_defaults.cnf"
            $cnfLines = @(
                "[client]",
                ("host=" + $dbHost),
                ("port=" + $dbPort),
                ("user=" + $dbUser),
                ("password=" + $dbPass)
            ) -join "`n"
            [System.IO.File]::WriteAllText($defaultsExtraFile, $cnfLines + "`n", [System.Text.UTF8Encoding]::new($false))
            if (Get-Command icacls.exe -ErrorAction SilentlyContinue) {
                & icacls.exe $defaultsExtraFile /inheritance:r /grant:r "SYSTEM:(R)" "Administrators:(R)" | Out-Null
                $global:LASTEXITCODE = 0
            }

            $dbDumpFile = Join-Path $stagingWorkDir ("{0}.sql" -f $dbName)
            $dumpArgs = @(
                ("--defaults-extra-file=" + $defaultsExtraFile),
                "--single-transaction",
                "--routines",
                "--triggers",
                "--default-character-set=utf8mb4",
                "--result-file=$dbDumpFile",
                $dbName
            )
            $dumpRes = Invoke-SamAttNativeCommand -Executable $dumpExe -Arguments $dumpArgs -WorkingDirectory $stagingWorkDir -FailureCode "DB_DUMP_FAILED"
            if ($dumpRes.ExitCode -ne 0 -or (-not (Test-Path -LiteralPath $dbDumpFile -PathType Leaf))) {
                throw "DB_DUMP_FAILED: Database dump did not produce output file."
            }
            if ((Get-Item -LiteralPath $dbDumpFile).Length -lt 32) {
                throw "DB_DUMP_EMPTY: Database dump file '$dbDumpFile' is unexpectedly small."
            }
        }
    }

    if ($BackupType -eq "Application" -or $BackupType -eq "Full") {
        $appStage = Join-Path $stagingWorkDir "App"
        New-Item -ItemType Directory -Path $appStage -Force | Out-Null
        if (Test-Path -LiteralPath $paths.AppDir -PathType Container) {
            Invoke-SamAttRobocopyMirror -SourceDir $paths.AppDir -DestDir $appStage -Mirror -ExtraExcludeRootDirs @(".git", "tests", ".cache", "node_modules\.cache") | Out-Null
            $global:LASTEXITCODE = 0
        }
        foreach ($cfgSub in @("Config", "Certs", "Service")) {
            $srcSub = Join-Path $paths.ApplicationRoot $cfgSub
            if (Test-Path -LiteralPath $srcSub -PathType Container) {
                $dstSub = Join-Path $stagingWorkDir $cfgSub
                New-Item -ItemType Directory -Path $dstSub -Force | Out-Null
                Invoke-SamAttRobocopyMirror -SourceDir $srcSub -DestDir $dstSub -Mirror -ExtraExcludeRootDirs @("logs", ".cache") -ExcludeFilePatterns @() | Out-Null
                $global:LASTEXITCODE = 0
            }
        }
    }

    $manifestObj = [ordered]@{
        schemaVersion        = 1
        architectureStandard = "SAM-DEV V1.4"
        backupType           = $BackupType
        createdAt            = (Get-Date).ToUniversalTime().ToString("o")
        applicationRoot      = $paths.ApplicationRoot
        databaseEngine       = $dbEngine
        databaseVersion      = $dbVersion
        excludedPaths        = $excludedFolders
        hasDatabaseDump      = ($null -ne $dbDumpFile)
        encrypted            = [bool]$Encrypt
        autoRestoreEnabled   = $false
    }
    [System.IO.File]::WriteAllText((Join-Path $stagingWorkDir "backup-manifest.json"), (($manifestObj | ConvertTo-Json -Depth 5) + "`n"), [System.Text.UTF8Encoding]::new($false))

    $restoreMd = @(
        "# Sam_Att V2 Standalone - Backup Restore Instructions (SAM-DEV V1.4)",
        "",
        "- Backup Type: $BackupType",
        "- Created At (UTC): $($manifestObj.createdAt)",
        "- Encryption: " + $(if ($Encrypt) { "AES-256-GCM (requires Certs\backup-archive.key)" } else { "Plain ZIP with SHA-256 verification" }),
        "",
        "## Verify Integrity Before Restore",
        '```powershell',
        ".\Restore.ps1 -Mode Verify -BackupPath `"<archive_path>`"",
        '```',
        "",
        "## Controlled Restore (Requires Explicit Confirmation)",
        '```powershell',
        ".\Restore.ps1 -Mode Restore${BackupType} -BackupPath `"<archive_path>`" -ConfirmRestore",
        '```'
    ) -join "`n"
    [System.IO.File]::WriteAllText((Join-Path $stagingWorkDir "RESTORE_INSTRUCTIONS.md"), ($restoreMd + "`n"), [System.Text.UTF8Encoding]::new($false))

    # Ensure defaults-extra-file is removed BEFORE zipping stagingWorkDir
    if ($null -ne $defaultsExtraFile -and (Test-Path -LiteralPath $defaultsExtraFile)) {
        Remove-Item -LiteralPath $defaultsExtraFile -Force
        $defaultsExtraFile = $null
    }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $plainZipPath = Join-Path $targetOutputRoot ("{0}.zip" -f $baseArchiveName)
    [System.IO.Compression.ZipFile]::CreateFromDirectory($stagingWorkDir, $plainZipPath, [System.IO.Compression.CompressionLevel]::Optimal, $false)

    $finalArchivePath = $plainZipPath
    if ($Encrypt) {
        if (-not (Test-Path -LiteralPath $resolvedKeyPath -PathType Leaf)) {
            $keyBytes = New-Object byte[] 32
            $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
            $rng.GetBytes($keyBytes)
            $keyHex = ([System.BitConverter]::ToString($keyBytes)).Replace("-", "").ToLowerInvariant()
            [System.IO.File]::WriteAllText($resolvedKeyPath, ($keyHex + "`n"), [System.Text.UTF8Encoding]::new($false))
            if (Get-Command icacls.exe -ErrorAction SilentlyContinue) {
                & icacls.exe $resolvedKeyPath /inheritance:r /grant:r "SYSTEM:(F)" "Administrators:(F)" | Out-Null
                $global:LASTEXITCODE = 0
            }
        }
        $encArchivePath = "${plainZipPath}.enc"
        $encScript = 'const fs=require("fs"),crypto=require("crypto");const[inPath,outPath,keyPath]=process.argv.slice(1);const rawKey=fs.readFileSync(keyPath,"utf8").trim();const key=Buffer.from(rawKey,"hex");const iv=crypto.randomBytes(12);const cipher=crypto.createCipheriv("aes-256-gcm",key,iv);const plain=fs.readFileSync(inPath);const enc=Buffer.concat([cipher.update(plain),cipher.final()]);const tag=cipher.getAuthTag();fs.writeFileSync(outPath,Buffer.concat([Buffer.from("SAMATT_ENC_V1\0"),iv,tag,enc]));'
        $encRes = Invoke-SamAttNativeCommand -Executable $nodeRes.ExecutablePath -Arguments @("-e", $encScript, $plainZipPath, $encArchivePath, $resolvedKeyPath) -WorkingDirectory $targetOutputRoot -FailureCode "BACKUP_ENCRYPTION_FAILED"
        if ($encRes.ExitCode -ne 0) {
            throw "BACKUP_ENCRYPTION_FAILED: Encryption helper exited with code $($encRes.ExitCode)."
        }
        Remove-Item -LiteralPath $plainZipPath -Force
        $finalArchivePath = $encArchivePath
    }

    $archiveHash = (Get-FileHash -LiteralPath $finalArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    $shaFilePath = "${finalArchivePath}.sha256"
    $archiveFileName = [System.IO.Path]::GetFileName($finalArchivePath)
    [System.IO.File]::WriteAllText($shaFilePath, ("{0}  {1}`n" -f $archiveHash, $archiveFileName), [System.Text.UTF8Encoding]::new($false))

    $instructionsDest = Join-Path $targetOutputRoot ("{0}.RESTORE_INSTRUCTIONS.md" -f $baseArchiveName)
    [System.IO.File]::WriteAllText($instructionsDest, ($restoreMd + "`n"), [System.Text.UTF8Encoding]::new($false))

    # Enforce retention count safely within $targetOutputRoot
    $existingArchives = @(Get-ChildItem -LiteralPath $targetOutputRoot -File | Where-Object { $_.Name -match '^SamAtt_.*\.(zip|zip\.enc)$' } | Sort-Object LastWriteTimeUtc -Descending)
    $removedCount = 0
    if ($existingArchives.Length -gt $RetentionCount) {
        for ($i = $RetentionCount; $i -lt $existingArchives.Length; $i++) {
            $oldItem = $existingArchives[$i]
            Remove-Item -LiteralPath $oldItem.FullName -Force -ErrorAction SilentlyContinue
            Remove-Item -LiteralPath ($oldItem.FullName + ".sha256") -Force -ErrorAction SilentlyContinue
            $removedCount++
        }
    }

    $summary.archivePath = $finalArchivePath
    $summary.sha256 = $archiveHash
    $summary.sha256FilePath = $shaFilePath
    $summary.instructionsPath = $instructionsDest
    $summary.removedOldBackups = $removedCount
    $summary.ok = $true

    if ($Json) {
        $summary | ConvertTo-Json -Depth 5
    } else {
        Write-SamAttDeployLog -Message "Backup ($BackupType) completed: $finalArchivePath [SHA256=$archiveHash]" -Level "SUCCESS"
    }
} finally {
    if ($null -ne $defaultsExtraFile -and (Test-Path -LiteralPath $defaultsExtraFile)) {
        Remove-Item -LiteralPath $defaultsExtraFile -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $stagingWorkDir) {
        Remove-Item -LiteralPath $stagingWorkDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($null -ne $lockHandle) {
        Release-AtomicLifecycleLock -Path $paths.LifecycleLockPath -LockHandle $lockHandle
    }
}
