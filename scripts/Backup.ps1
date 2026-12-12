<#
.SYNOPSIS
    Sam_Att V2 Standalone - SAM-DEV V1.4 Unified Backup Engine (Backup.ps1)
.DESCRIPTION
    Creates verified, non-recursive backups inside <ApplicationRoot>\Backups (or configured ExternalBackupDestination):
    - Supports -BackupType Application | Database | Full
    - Prevents backup-of-backup recursion by excluding Backups\, Update\Downloads\, Update\Staging\, Logs\, caches
    - Estimates source size and checks free disk space before writing
    - Passes MariaDB/MySQL credentials strictly via temporary ACL-hardened --defaults-extra-file (deleted in finally)
    - Generates per-file SHA-256 manifest + RESTORE_INSTRUCTIONS.md and supports AES-256-GCM encryption
    - Preserves protected / known-good snapshots during retention cleanup
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [ValidateSet("Application", "Database", "Full")]
    [string]$BackupType = "Full",
    [string]$ApplicationRoot = "",
    [string]$ExternalBackupDestination = "",
    [int]$RetentionCount = 10,
    [Int64]$MinimumFreeSpaceMB = 512,
    [switch]$ProtectSnapshot,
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

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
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

# Estimate required free space based on actual source footprint
$estimatedSourceBytes = [Int64]0
if ($BackupType -eq "Application" -or $BackupType -eq "Full") {
    $estimatedSourceBytes += Get-SamAttDirectorySizeBytes -DirectoryPath $paths.AppDir -ExcludeDirNames @(".git", "tests", ".cache")
    $estimatedSourceBytes += Get-SamAttDirectorySizeBytes -DirectoryPath $paths.ConfigDir
    $estimatedSourceBytes += Get-SamAttDirectorySizeBytes -DirectoryPath $paths.CertsDir
    $estimatedSourceBytes += Get-SamAttDirectorySizeBytes -DirectoryPath $paths.ServiceDir
}
$minFloorBytes = [Int64]$MinimumFreeSpaceMB * 1MB
$estimatedNeededBytes = [Int64][Math]::Ceiling([double]$estimatedSourceBytes * 1.5)
$requiredFreeBytes = [Math]::Max($minFloorBytes, $estimatedNeededBytes)

$diskCheck = $null
try {
    $diskCheck = Test-SamAttFreeDiskSpace -TargetPath $targetOutputRoot -RequiredBytes $requiredFreeBytes
} catch {
    $diskCheck = $null
}

$excludedFolders = @("Backups", "Update\Downloads", "Update\Staging", "Logs", ".git", "node_modules\.cache", ".cache")
$summary = [ordered]@{
    architectureStandard = "SAM-DEV V1.4"
    backupType           = $BackupType
    applicationRoot      = $paths.ApplicationRoot
    destinationDir       = $targetOutputRoot
    externalDestination  = $paths.ExternalBackupDestination
    retentionCount       = $RetentionCount
    protectedSnapshot    = [bool]$ProtectSnapshot
    encrypted            = [bool]$Encrypt
    dryRun               = $isDryRun
    diskFreeGb           = if ($null -ne $diskCheck) { $diskCheck.AvailableGB } else { $null }
    requiredFreeGb       = [Math]::Round($requiredFreeBytes / 1GB, 2)
    excludedFolders      = $excludedFolders
    archivePath          = $null
    sha256               = $null
    sha256FilePath       = $null
    instructionsPath     = $null
    removedOldBackups    = 0
    preservedProtected   = 0
    ok                   = $false
}

if ($isDryRun) {
    $summary.archivePath = Join-Path $targetOutputRoot ("${baseArchiveName}" + $(if ($Encrypt) { ".zip.enc" } else { ".zip" }))
    $summary.ok = $true
    if ($Json) {
        $summary | ConvertTo-Json -Depth 5
    } else {
        Write-SamAttDeployLog -Message "[DRY-RUN] Backup ($BackupType) planned -> $($summary.archivePath) (Required=$($summary.requiredFreeGb)GB)" -Level "INFO"
    }
    exit 0
}

if ($null -ne $diskCheck -and (-not $diskCheck.Ok)) {
    throw "INSUFFICIENT_DISK_SPACE: Drive $($diskCheck.DriveName) has $($diskCheck.AvailableGB) GB free, required $($diskCheck.RequiredGB) GB for Backup ($BackupType)."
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
    $dbDumpSha256 = $null
    $dbDumpBytes = [Int64]0
    $dbEngine = if ($envVars.ContainsKey("SAM_ATT_DB_ENGINE")) { $envVars["SAM_ATT_DB_ENGINE"] } else { "mysql" }
    $dbVersion = "unknown"

    if ($BackupType -eq "Database" -or $BackupType -eq "Full") {
        if ($dbEngine -eq "sqlite_sandbox" -or $dbEngine -eq "sqlite") {
            $sqliteSrc = if ($envVars.ContainsKey("SAM_ATT_SQLITE_PATH")) { $envVars["SAM_ATT_SQLITE_PATH"] } else { Join-Path $paths.DataDir "sam_att.sqlite" }
            if (-not (Test-Path -LiteralPath $sqliteSrc -PathType Leaf)) {
                throw "BACKUP_DB_SOURCE_MISSING: SQLite database file not found at '$sqliteSrc'."
            }
            $dbDumpFile = Join-Path $stagingWorkDir "database_sqlite_backup.sqlite"
            Copy-Item -LiteralPath $sqliteSrc -Destination $dbDumpFile -Force
            $dbDumpBytes = [Int64](Get-Item -LiteralPath $dbDumpFile).Length
            if ($dbDumpBytes -lt 16) {
                throw "BACKUP_DB_EMPTY: SQLite backup file '$dbDumpFile' is unexpectedly small ($dbDumpBytes bytes)."
            }
            $dbDumpSha256 = (Get-FileHash -LiteralPath $dbDumpFile -Algorithm SHA256).Hash.ToLowerInvariant()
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
            [System.IO.File]::WriteAllText($defaultsExtraFile, $cnfLines + "`n", $utf8NoBom)
            if (Get-Command icacls.exe -ErrorAction SilentlyContinue) {
                $currSid = "*" + [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
                $aclOut = & icacls.exe $defaultsExtraFile /inheritance:r /grant:r "SYSTEM:(F)" /grant:r "Administrators:(F)" /grant:r "${currSid}:(R)" 2>&1
                if ($LASTEXITCODE -ne 0) {
                    throw "BACKUP_CNF_ACL_FAILED: Failed to lock down temporary defaults-extra-file (Exit=$LASTEXITCODE): $($aclOut -join ' ')"
                }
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
            $dbDumpBytes = [Int64](Get-Item -LiteralPath $dbDumpFile).Length
            if ($dbDumpBytes -lt 32) {
                throw "DB_DUMP_EMPTY: Database dump file '$dbDumpFile' is unexpectedly small ($dbDumpBytes bytes)."
            }
            $dbDumpSha256 = (Get-FileHash -LiteralPath $dbDumpFile -Algorithm SHA256).Hash.ToLowerInvariant()
        }
    }

    if ($BackupType -eq "Application" -or $BackupType -eq "Full") {
        $appStage = Join-Path $stagingWorkDir "App"
        New-Item -ItemType Directory -Path $appStage -Force | Out-Null
        if (Test-Path -LiteralPath $paths.AppDir -PathType Container) {
            Invoke-SamAttRobocopyMirror -SourceDir $paths.AppDir -DestDir $appStage -Mirror -ExtraExcludeRootDirs @(".git", "tests", ".cache", "node_modules\.cache") | Out-Null
        }
        foreach ($cfgSub in @("Config", "Certs", "Service")) {
            $srcSub = Join-Path $paths.ApplicationRoot $cfgSub
            if (Test-Path -LiteralPath $srcSub -PathType Container) {
                $dstSub = Join-Path $stagingWorkDir $cfgSub
                New-Item -ItemType Directory -Path $dstSub -Force | Out-Null
                Invoke-SamAttRobocopyMirror -SourceDir $srcSub -DestDir $dstSub -Mirror -ExtraExcludeRootDirs @("logs", ".cache") -ExcludeFilePatterns @() | Out-Null
            }
        }
    }

    # Ensure defaults-extra-file is removed BEFORE hashing or zipping stagingWorkDir
    if ($null -ne $defaultsExtraFile -and (Test-Path -LiteralPath $defaultsExtraFile)) {
        Remove-Item -LiteralPath $defaultsExtraFile -Force
        $defaultsExtraFile = $null
    }

    # Build per-file SHA-256 inventory inside backup-manifest.json
    $fileHashes = [ordered]@{}
    $stagedFiles = @(Get-ChildItem -LiteralPath $stagingWorkDir -Recurse -File | Sort-Object FullName)
    foreach ($sf in $stagedFiles) {
        if ($sf.Name -eq "backup-manifest.json" -or $sf.Name -eq "RESTORE_INSTRUCTIONS.md") { continue }
        $relPath = $sf.FullName.Substring($stagingWorkDir.Length).TrimStart('\', '/').Replace('\', '/')
        $fileHashes[$relPath] = (Get-FileHash -LiteralPath $sf.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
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
        databaseDumpBytes    = $dbDumpBytes
        databaseDumpSha256   = $dbDumpSha256
        encrypted            = [bool]$Encrypt
        protectedSnapshot    = [bool]$ProtectSnapshot
        autoRestoreEnabled   = $false
        fileCount            = $fileHashes.Count
        fileHashes           = $fileHashes
    }
    [System.IO.File]::WriteAllText((Join-Path $stagingWorkDir "backup-manifest.json"), (($manifestObj | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom)

    $restoreMd = @(
        "# Sam_Att V2 Standalone - Backup Restore Instructions (SAM-DEV V1.4)",
        "",
        "- Backup Type: $BackupType",
        "- Created At (UTC): $($manifestObj.createdAt)",
        "- Encryption: " + $(if ($Encrypt) { "AES-256-GCM (requires Certs\backup-archive.key)" } else { "Plain ZIP with SHA-256 verification" }),
        "- File Inventory Count: $($fileHashes.Count)",
        "",
        "## Verify Integrity Before Restore",
        '```powershell',
        ".\Restore.ps1 -Mode Verify -BackupPath `"<archive_path>`"",
        '```',
        "",
        "## Isolated Recovery Test (Recommended Before Production Restore)",
        '```powershell',
        ".\Restore.ps1 -Mode IsolatedRecoveryTest -BackupPath `"<archive_path>`" -TargetDatabase `"<isolated_recovery_db>`"",
        '```',
        "",
        "## Controlled Restore (Requires Explicit Confirmation)",
        '```powershell',
        ".\Restore.ps1 -Mode Restore${BackupType} -BackupPath `"<archive_path>`" -ConfirmRestore",
        '```'
    ) -join "`n"
    [System.IO.File]::WriteAllText((Join-Path $stagingWorkDir "RESTORE_INSTRUCTIONS.md"), ($restoreMd + "`n"), $utf8NoBom)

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
            [System.IO.File]::WriteAllText($resolvedKeyPath, ($keyHex + "`n"), $utf8NoBom)
            if (Get-Command icacls.exe -ErrorAction SilentlyContinue) {
                $currSid2 = "*" + [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
                $kAclOut = & icacls.exe $resolvedKeyPath /inheritance:r /grant:r "SYSTEM:(F)" /grant:r "Administrators:(F)" /grant:r "${currSid2}:(F)" 2>&1
                if ($LASTEXITCODE -ne 0) {
                    throw "BACKUP_KEY_ACL_FAILED: Failed to lock down backup encryption key (Exit=$LASTEXITCODE): $($kAclOut -join ' ')"
                }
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
    [System.IO.File]::WriteAllText($shaFilePath, ("{0}  {1}`n" -f $archiveHash, $archiveFileName), $utf8NoBom)

    if ($ProtectSnapshot) {
        [System.IO.File]::WriteAllText(("${finalArchivePath}.protected"), ("PROTECTED_KNOWN_GOOD_SNAPSHOT`nCreatedAt=" + $manifestObj.createdAt + "`nSHA256=" + $archiveHash + "`n"), $utf8NoBom)
    }

    $instructionsDest = Join-Path $targetOutputRoot ("{0}.RESTORE_INSTRUCTIONS.md" -f $baseArchiveName)
    [System.IO.File]::WriteAllText($instructionsDest, ($restoreMd + "`n"), $utf8NoBom)

    # Identify known-good protected archives before enforcing retention cleanup
    $protectedNames = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    $lkgPath = Join-Path $paths.StateDir "last_known_good.json"
    if (Test-Path -LiteralPath $lkgPath -PathType Leaf) {
        try {
            $lkgObj = [System.IO.File]::ReadAllText($lkgPath, $utf8NoBom) | ConvertFrom-Json
            if ($null -ne $lkgObj.backupArchivePath -and (-not [string]::IsNullOrWhiteSpace([string]$lkgObj.backupArchivePath))) {
                [void]$protectedNames.Add([System.IO.Path]::GetFileName([string]$lkgObj.backupArchivePath))
            }
        } catch {
            # ignore malformed state file
        }
    }

    $existingArchives = @(Get-ChildItem -LiteralPath $targetOutputRoot -File | Where-Object { $_.Name -match '^SamAtt_.*\.(zip|zip\.enc)$' } | Sort-Object LastWriteTimeUtc -Descending)
    $removedCount = 0
    $preservedProtectedCount = 0
    $nonProtectedKept = 0
    foreach ($archItem in $existingArchives) {
        $isProtected = (Test-Path -LiteralPath ($archItem.FullName + ".protected") -PathType Leaf) -or ($protectedNames.Contains($archItem.Name))
        if ($isProtected) {
            $preservedProtectedCount++
            continue
        }
        $nonProtectedKept++
        if ($nonProtectedKept -gt $RetentionCount) {
            Remove-Item -LiteralPath $archItem.FullName -Force -ErrorAction SilentlyContinue
            Remove-Item -LiteralPath ($archItem.FullName + ".sha256") -Force -ErrorAction SilentlyContinue
            $removedCount++
        }
    }

    $summary.archivePath = $finalArchivePath
    $summary.sha256 = $archiveHash
    $summary.sha256FilePath = $shaFilePath
    $summary.instructionsPath = $instructionsDest
    $summary.removedOldBackups = $removedCount
    $summary.preservedProtected = $preservedProtectedCount
    $summary.ok = $true

    if ($Json) {
        $summary | ConvertTo-Json -Depth 5
    } else {
        Write-SamAttDeployLog -Message "Backup ($BackupType) completed: $finalArchivePath [SHA256=$archiveHash, Protected=$ProtectSnapshot]" -Level "SUCCESS"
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
