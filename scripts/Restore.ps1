<#
.SYNOPSIS
    Sam_Att V2 Standalone - SAM-DEV V1.4 Controlled Restore & Verification Engine (Restore.ps1)
.DESCRIPTION
    Implements controlled backup verification, dry-run preview, isolated recovery drill, and confirmed restore:
    - Strictly separates Verify / Preview / IsolatedRecoveryTest / DryRun from live restore operations.
    - Live overwrite modes REQUIRE -ConfirmRestore (never triggers automatic restore).
    - Verifies SHA-256 integrity, AES-256-GCM auth tag (for .enc archives), per-file manifest hashes,
      and full ZIP security guards (traversal, Windows reserved names, duplicate case-colliding entries, symlinks).
    - Uses streamed StandardInput file import for MariaDB/MySQL (eliminating 32 KB CLI argument limits
      and process-argument exposure) and blocks unsafe DB-switching SQL statements in isolated recovery.
    - Fails closed if requested restore artifacts are missing or if service restart fails.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [ValidateSet("Verify", "Preview", "RestoreApplication", "RestoreConfig", "RestoreDatabase", "RestoreFull", "Rollback", "IsolatedRecoveryTest")]
    [string]$Mode = "Verify",
    [Parameter(Mandatory = $true)][string]$BackupPath,
    [string]$ApplicationRoot = "",
    [string]$TargetRoot = "",
    [string]$TargetDatabase = "",
    [string]$TargetHost = "",
    [string]$TargetPort = "",
    [string]$TargetUser = "",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$EncryptionKeyPath = "",
    [switch]$ConfirmRestore,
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
$effectiveAppRoot = if (-not [string]::IsNullOrWhiteSpace($TargetRoot)) { $TargetRoot } else { $ApplicationRoot }
$paths = Get-SamAttUnifiedPaths -ApplicationRoot $effectiveAppRoot -CallerScriptRoot $scriptRoot
$isDryRun = ($DryRun -or $WhatIfPreference)
$isReadOnlyMode = ($Mode -eq "Verify" -or $Mode -eq "Preview" -or $Mode -eq "IsolatedRecoveryTest" -or $isDryRun)

$resolvedBackupPath = [System.IO.Path]::GetFullPath($BackupPath)
Assert-SamAttUnifiedNoReparsePoint -TargetPath $resolvedBackupPath -FailureCode "BACKUP_SYMLINK_FORBIDDEN"
if (-not (Test-Path -LiteralPath $resolvedBackupPath -PathType Leaf)) {
    throw "BACKUP_NOT_FOUND: Backup archive '$resolvedBackupPath' does not exist."
}

function Assert-SamAttSqlStreamSafeForIsolatedTarget {
    param([Parameter(Mandatory = $true)][string]$SqlFilePath)
    $reader = New-Object System.IO.StreamReader($SqlFilePath, [System.Text.Encoding]::UTF8)
    try {
        $lineNo = 0
        while (-not $reader.EndOfStream) {
            $lineNo++
            $line = $reader.ReadLine()
            if ([string]::IsNullOrWhiteSpace($line)) { continue }
            $trimmed = $line.TrimStart()
            if ($trimmed.StartsWith("--") -or $trimmed.StartsWith("#") -or $trimmed.StartsWith("/*")) { continue }
            if ($trimmed -match '^(?i)(USE\s+`?[A-Za-z0-9_$-]+`?\s*;|CREATE\s+DATABASE\b|DROP\s+DATABASE\b|ALTER\s+DATABASE\b)') {
                throw "UNSAFE_SQL_DATABASE_SWITCH_BLOCKED: Forbidden statement at line $lineNo in '$SqlFilePath' during isolated recovery."
            }
        }
    } finally {
        $reader.Dispose()
    }
}

function Invoke-SamAttStreamedSqlImport {
    param(
        [Parameter(Mandatory = $true)][string]$MysqlExePath,
        [Parameter(Mandatory = $true)][string]$DefaultsExtraFile,
        [Parameter(Mandatory = $true)][string]$DatabaseName,
        [Parameter(Mandatory = $true)][string]$SqlFilePath
    )
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $MysqlExePath
    $psi.Arguments = ('"--defaults-extra-file=' + $DefaultsExtraFile + '" --default-character-set=utf8mb4 "' + $DatabaseName + '"')
    $psi.UseShellExecute = $false
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
    try {
        $fs = [System.IO.File]::OpenRead($SqlFilePath)
        try {
            $buffer = New-Object byte[] 65536
            while ($true) {
                $readBytes = $fs.Read($buffer, 0, $buffer.Length)
                if ($readBytes -le 0) { break }
                $proc.StandardInput.BaseStream.Write($buffer, 0, $readBytes)
            }
            $proc.StandardInput.BaseStream.Flush()
        } finally {
            $fs.Dispose()
            $proc.StandardInput.Close()
        }

        $stdOut = $proc.StandardOutput.ReadToEnd()
        $stdErr = $proc.StandardError.ReadToEnd()
        $proc.WaitForExit()
        if ($proc.ExitCode -ne 0) {
            throw "DB_RESTORE_FAILED: Streamed mysql/mariadb import exited with code $($proc.ExitCode): $($stdErr.Trim())"
        }
        return [PSCustomObject]@{ ExitCode = $proc.ExitCode; StdOut = $stdOut; StdErr = $stdErr }
    } finally {
        $proc.Dispose()
    }
}

$isEncrypted = $resolvedBackupPath.EndsWith(".enc", [System.StringComparison]::OrdinalIgnoreCase)
$shaPath = "${resolvedBackupPath}.sha256"
$actualSha = (Get-FileHash -LiteralPath $resolvedBackupPath -Algorithm SHA256).Hash.ToLowerInvariant()
$shaVerified = $false
if (Test-Path -LiteralPath $shaPath -PathType Leaf) {
    $shaLine = ([System.IO.File]::ReadAllText($shaPath, $utf8NoBom)).Trim()
    if ($shaLine -match '^([a-fA-F0-9]{64})') {
        $expectedSha = $Matches[1].ToLowerInvariant()
        if ($actualSha -ne $expectedSha) {
            throw "BACKUP_CHECKSUM_MISMATCH: Expected SHA-256 '$expectedSha', got '$actualSha'."
        }
        $shaVerified = $true
    } else {
        throw "INVALID_CHECKSUM_FORMAT: Checksum file '$shaPath' has invalid SHA-256 format."
    }
}

$workTmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("sam_att_restore_{0}_{1}" -f $PID, [Guid]::NewGuid().ToString("N").Substring(0, 8))
$lockHandle = $null
$summary = [ordered]@{
    architectureStandard = "SAM-DEV V1.4"
    mode                 = $Mode
    backupPath           = $resolvedBackupPath
    targetRoot           = $paths.ApplicationRoot
    encrypted            = $isEncrypted
    sha256               = $actualSha
    sha256Verified       = $shaVerified
    dryRun               = $isDryRun
    liveSystemModified   = $false
    recoveryVerified     = $false
    isolatedDbVerified   = $false
    manifest             = $null
    entryCount           = 0
    ok                   = $false
}

try {
    New-Item -ItemType Directory -Path $workTmpDir -Force | Out-Null
    $inspectZipPath = $resolvedBackupPath
    if ($isEncrypted) {
        $nodeRes = Resolve-SamAttPreferredNodeRuntime -Paths $paths
        if (-not $nodeRes.Found) {
            throw "DECRYPTION_RUNTIME_MISSING: Compatible Node.js runtime required to decrypt AES-256-GCM backup."
        }
        $keyPath = if (-not [string]::IsNullOrWhiteSpace($EncryptionKeyPath)) { [System.IO.Path]::GetFullPath($EncryptionKeyPath) } else { $paths.BackupKeyPath }
        if (-not (Test-Path -LiteralPath $keyPath -PathType Leaf)) {
            throw "BACKUP_KEY_MISSING: Backup encryption key file not found at '$keyPath'."
        }
        $decryptedZipPath = Join-Path $workTmpDir "decrypted_backup.zip"
        $decScript = 'const fs=require("fs"),crypto=require("crypto");const[inPath,outPath,keyPath]=process.argv.slice(1);const buf=fs.readFileSync(inPath);const hdr="SAMATT_ENC_V1\0";if(buf.subarray(0,hdr.length).toString("utf8")!==hdr)process.exit(2);const iv=buf.subarray(hdr.length,hdr.length+12);const tag=buf.subarray(hdr.length+12,hdr.length+28);const enc=buf.subarray(hdr.length+28);const key=Buffer.from(fs.readFileSync(keyPath,"utf8").trim(),"hex");const dec=crypto.createDecipheriv("aes-256-gcm",key,iv);dec.setAuthTag(tag);const out=Buffer.concat([dec.update(enc),dec.final()]);fs.writeFileSync(outPath,out);'
        $decRes = Invoke-SamAttNativeCommand -Executable $nodeRes.ExecutablePath -Arguments @("-e", $decScript, $resolvedBackupPath, $decryptedZipPath, $keyPath) -WorkingDirectory $workTmpDir -AllowNonZeroExit -FailureCode "BACKUP_DECRYPTION_FAILED"
        if ($decRes.ExitCode -ne 0) {
            throw "BACKUP_AUTH_FAILED: AES-256-GCM authentication or decryption failed (exit $($decRes.ExitCode))."
        }
        $inspectZipPath = $decryptedZipPath
    }

    # Comprehensive ZIP security guard (traversal, Windows reserved names, duplicate case-colliding entries, symlinks, zip bomb)
    $zipSecurity = Assert-SamAttZipEntriesSafe -ZipPath $inspectZipPath -FailureCode "ZIP_SLIP_REJECTED"

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [System.IO.Compression.ZipFile]::OpenRead($inspectZipPath)
    $manifestJson = $null
    $entriesCount = $zipSecurity.EntryCount
    try {
        foreach ($entry in $archive.Entries) {
            $normName = $entry.FullName.Replace('\', '/')
            if ($normName -eq "backup-manifest.json") {
                $reader = New-Object System.IO.StreamReader($entry.Open(), [System.Text.Encoding]::UTF8)
                $manifestJson = $reader.ReadToEnd() | ConvertFrom-Json
                $reader.Dispose()
                break
            }
        }
    } finally {
        $archive.Dispose()
    }

    $summary.manifest = $manifestJson
    $summary.entryCount = $entriesCount

    if ($isReadOnlyMode) {
        if ($Mode -eq "IsolatedRecoveryTest") {
            $isolatedExtract = Join-Path $workTmpDir "isolated_extract"
            [System.IO.Compression.ZipFile]::ExtractToDirectory($inspectZipPath, $isolatedExtract)
            $manifestPresent = (Test-Path -LiteralPath (Join-Path $isolatedExtract "backup-manifest.json") -PathType Leaf)
            if (-not $manifestPresent) {
                throw "ISOLATED_RECOVERY_MANIFEST_MISSING: backup-manifest.json missing in backup archive."
            }

            # Verify per-file SHA-256 inventory if present in backup-manifest.json
            if ($null -ne $manifestJson -and ($null -ne $manifestJson.PSObject.Properties["fileHashes"])) {
                foreach ($prop in $manifestJson.fileHashes.PSObject.Properties) {
                    $relF = [string]$prop.Name
                    $expH = ([string]$prop.Value).ToLowerInvariant()
                    $fullF = Join-Path $isolatedExtract ($relF.Replace('/', '\'))
                    if (-not (Test-Path -LiteralPath $fullF -PathType Leaf)) {
                        throw "ISOLATED_RECOVERY_MISSING_FILE: Manifest file '$relF' missing after extraction."
                    }
                    $actH = (Get-FileHash -LiteralPath $fullF -Algorithm SHA256).Hash.ToLowerInvariant()
                    if ($actH -ne $expH) {
                        throw "ISOLATED_RECOVERY_HASH_MISMATCH: File '$relF' hash mismatch (expected=$expH, actual=$actH)."
                    }
                }
            }

            # Verify database backup artifact against isolated target (NEVER allow production database target!)
            $envMapIso = ConvertFrom-SamAttDotEnvSafe -EnvFilePath $paths.EnvFilePath
            $prodDbName = if ($envMapIso.ContainsKey("SAM_ATT_DB_NAME")) { $envMapIso["SAM_ATT_DB_NAME"].Trim() } else { "samchuk_attendance_v2" }
            if (-not [string]::IsNullOrWhiteSpace($TargetDatabase)) {
                if ($TargetDatabase.Trim().Equals($prodDbName, [System.StringComparison]::OrdinalIgnoreCase)) {
                    throw "ISOLATED_RECOVERY_PROD_DB_FORBIDDEN: IsolatedRecoveryTest target database '$TargetDatabase' matches production database '$prodDbName'. Specify a separate isolated recovery database."
                }
                if ($TargetDatabase -notmatch '^[A-Za-z0-9_$-]{1,64}$') {
                    throw "ISOLATED_RECOVERY_INVALID_DB_NAME: TargetDatabase '$TargetDatabase' contains invalid characters."
                }
            }

            $sqliteFiles = @(Get-ChildItem -LiteralPath $isolatedExtract -Filter "*.sqlite" -File)
            $sqlFilesIso = @(Get-ChildItem -LiteralPath $isolatedExtract -Filter "*.sql" -File)

            if ($sqliteFiles.Length -gt 0) {
                $isoSqliteCopy = Join-Path $workTmpDir "isolated_recovery_test.sqlite"
                Copy-Item -LiteralPath $sqliteFiles[0].FullName -Destination $isoSqliteCopy -Force
                $hdrBytes = [System.IO.File]::ReadAllBytes($isoSqliteCopy)
                if ($hdrBytes.Length -lt 16) {
                    throw "ISOLATED_RECOVERY_SQLITE_CORRUPT: Extracted SQLite file is smaller than header size."
                }
                $hdrStr = [System.Text.Encoding]::ASCII.GetString($hdrBytes, 0, 15)
                if ($hdrStr -ne "SQLite format 3") {
                    throw "ISOLATED_RECOVERY_SQLITE_INVALID_HEADER: Extracted SQLite file lacks valid 'SQLite format 3' header."
                }
                $summary.isolatedDbVerified = $true
            } elseif ($sqlFilesIso.Length -gt 0) {
                # Always validate SQL stream does not contain unsafe DB switching statements
                Assert-SamAttSqlStreamSafeForIsolatedTarget -SqlFilePath $sqlFilesIso[0].FullName
                if (-not [string]::IsNullOrWhiteSpace($TargetDatabase)) {
                    $mysqlIso = $null
                    foreach ($cand in @("mariadb", "mysql")) {
                        $foundIso = Get-Command $cand -ErrorAction SilentlyContinue | Select-Object -First 1
                        if ($null -ne $foundIso -and -not [string]::IsNullOrWhiteSpace($foundIso.Source)) {
                            $mysqlIso = $foundIso.Source
                            break
                        }
                    }
                    if ([string]::IsNullOrWhiteSpace($mysqlIso)) {
                        throw "ISOLATED_RECOVERY_DB_CLIENT_MISSING: mariadb/mysql client required to execute isolated SQL recovery into '$TargetDatabase'."
                    }
                    $isoHost = if (-not [string]::IsNullOrWhiteSpace($TargetHost)) { $TargetHost } elseif ($envMapIso.ContainsKey("SAM_ATT_DB_HOST")) { $envMapIso["SAM_ATT_DB_HOST"] } else { "127.0.0.1" }
                    $isoPort = if (-not [string]::IsNullOrWhiteSpace($TargetPort)) { $TargetPort } elseif ($envMapIso.ContainsKey("SAM_ATT_DB_PORT")) { $envMapIso["SAM_ATT_DB_PORT"] } else { "3306" }
                    $isoUser = if (-not [string]::IsNullOrWhiteSpace($TargetUser)) { $TargetUser } elseif ($envMapIso.ContainsKey("SAM_ATT_DB_USER")) { $envMapIso["SAM_ATT_DB_USER"] } else { "sam_att_app" }
                    $isoPass = if ($envMapIso.ContainsKey("SAM_ATT_DB_PASSWORD")) { $envMapIso["SAM_ATT_DB_PASSWORD"] } else { "" }

                    $isoCnf = Join-Path $workTmpDir "iso_recovery.cnf"
                    [System.IO.File]::WriteAllText($isoCnf, ("[client]`nhost=$isoHost`nport=$isoPort`nuser=$isoUser`npassword=$isoPass`n"), $utf8NoBom)
                    if (Get-Command icacls.exe -ErrorAction SilentlyContinue) {
                        $currSidIso = "*" + [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
                        $aclIsoOut = & icacls.exe $isoCnf /inheritance:r /grant:r "SYSTEM:(F)" /grant:r "Administrators:(F)" /grant:r "${currSidIso}:(R)" 2>&1
                        if ($LASTEXITCODE -ne 0) {
                            throw "ISOLATED_RECOVERY_CNF_ACL_FAILED: Failed to lock down temp cnf (Exit=$LASTEXITCODE): $($aclIsoOut -join ' ')"
                        }
                    }
                    try {
                        [void](Invoke-SamAttStreamedSqlImport -MysqlExePath $mysqlIso -DefaultsExtraFile $isoCnf -DatabaseName $TargetDatabase -SqlFilePath $sqlFilesIso[0].FullName)
                        $verifyOut = & $mysqlIso ("--defaults-extra-file=" + $isoCnf) "-N" "-B" $TargetDatabase -e "SHOW TABLES;" 2>&1
                        if ($LASTEXITCODE -ne 0) {
                            throw "ISOLATED_RECOVERY_VERIFY_QUERY_FAILED: SHOW TABLES failed on '$TargetDatabase' (Exit=$LASTEXITCODE)."
                        }
                        $tableLines = @($verifyOut | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
                        if ($tableLines.Length -le 0) {
                            throw "ISOLATED_RECOVERY_ZERO_TABLES: Imported SQL into '$TargetDatabase' produced zero tables."
                        }
                        $summary.isolatedDbVerified = $true
                    } finally {
                        Remove-Item -LiteralPath $isoCnf -Force -ErrorAction SilentlyContinue
                    }
                } else {
                    $summary.isolatedDbVerified = $false
                }
            }
            $summary.recoveryVerified = $true
        }
        $summary.ok = $true
        if ($Json) {
            $summary | ConvertTo-Json -Depth 6
        } else {
            Write-SamAttDeployLog -Message "Restore [$Mode] verified archive ($entriesCount entries, IsolatedDbVerified=$($summary.isolatedDbVerified), LiveSystemModified=False)" -Level "SUCCESS"
        }
        exit 0
    }

    if (-not $ConfirmRestore) {
        throw "RESTORE_CONFIRMATION_REQUIRED: Live restore mode '$Mode' requires -ConfirmRestore switch."
    }

    $lockHandle = Acquire-AtomicLifecycleLock -Path $paths.LifecycleLockPath -Operation "RESTORE_V14"
    $extractDir = Join-Path $workTmpDir "extracted"
    [System.IO.Compression.ZipFile]::ExtractToDirectory($inspectZipPath, $extractDir)

    # Fail closed if requested restore artifact is missing from backup archive!
    $srcApp = Join-Path $extractDir "App"
    $srcConfig = Join-Path $extractDir "Config"
    $sqlFiles = @(Get-ChildItem -LiteralPath $extractDir -Filter "*.sql" -File)
    $sqliteBackupFiles = @(Get-ChildItem -LiteralPath $extractDir -Filter "*.sqlite" -File)

    if (($Mode -eq "RestoreApplication" -or $Mode -eq "RestoreFull" -or $Mode -eq "Rollback") -and (-not (Test-Path -LiteralPath $srcApp -PathType Container))) {
        throw "RESTORE_ARTIFACT_MISSING: Mode '$Mode' requires 'App/' directory inside backup archive."
    }
    if (($Mode -eq "RestoreConfig" -or $Mode -eq "RestoreFull") -and (-not (Test-Path -LiteralPath $srcConfig -PathType Container))) {
        throw "RESTORE_ARTIFACT_MISSING: Mode '$Mode' requires 'Config/' directory inside backup archive."
    }
    if ($Mode -eq "RestoreDatabase" -and $sqlFiles.Length -eq 0 -and $sqliteBackupFiles.Length -eq 0) {
        throw "RESTORE_ARTIFACT_MISSING: Mode 'RestoreDatabase' requires a .sql or .sqlite dump inside backup archive."
    }

    $svcStopped = $false
    if ($Mode -eq "RestoreApplication" -or $Mode -eq "RestoreFull" -or $Mode -eq "Rollback") {
        $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
        if ($null -ne $svc -and $svc.Status -eq [System.ServiceProcess.ServiceControllerStatus]::Running) {
            Stop-Service -Name $ServiceName -Force -ErrorAction Stop
            $svcStopped = $true
        }
    }

    if ($Mode -eq "RestoreApplication" -or $Mode -eq "RestoreFull" -or $Mode -eq "Rollback") {
        [void](Initialize-SamAttUnifiedDirectoryTree -Paths $paths)
        Invoke-SamAttRobocopyMirror -SourceDir $srcApp -DestDir $paths.AppDir -Mirror -ExtraExcludeRootDirs @(".git", "tests") | Out-Null
    }

    if ($Mode -eq "RestoreConfig" -or $Mode -eq "RestoreFull") {
        foreach ($cfgName in @("Config", "Certs", "Service")) {
            $srcCfg = Join-Path $extractDir $cfgName
            if (Test-Path -LiteralPath $srcCfg -PathType Container) {
                $dstCfg = Join-Path $paths.ApplicationRoot $cfgName
                New-Item -ItemType Directory -Path $dstCfg -Force | Out-Null
                Invoke-SamAttRobocopyMirror -SourceDir $srcCfg -DestDir $dstCfg -Mirror -ExtraExcludeRootDirs @(".cache") -ExcludeFilePatterns @() | Out-Null
            }
        }
    }

    if ($Mode -eq "RestoreDatabase" -or $Mode -eq "RestoreFull") {
        $envMap = ConvertFrom-SamAttDotEnvSafe -EnvFilePath $paths.EnvFilePath
        if ($sqliteBackupFiles.Length -gt 0) {
            $sqliteDst = if ($envMap.ContainsKey("SAM_ATT_SQLITE_PATH")) { $envMap["SAM_ATT_SQLITE_PATH"] } else { Join-Path $paths.DataDir "sam_att.sqlite" }
            $sqliteDstDir = Split-Path -Parent $sqliteDst
            if (-not (Test-Path -LiteralPath $sqliteDstDir)) {
                New-Item -ItemType Directory -Path $sqliteDstDir -Force | Out-Null
            }
            Copy-Item -LiteralPath $sqliteBackupFiles[0].FullName -Destination $sqliteDst -Force
        } elseif ($sqlFiles.Length -gt 0) {
            $mysqlExe = $null
            foreach ($cand in @("mariadb", "mysql")) {
                $found = Get-Command $cand -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($null -ne $found -and -not [string]::IsNullOrWhiteSpace($found.Source)) {
                    $mysqlExe = $found.Source
                    break
                }
            }
            if ([string]::IsNullOrWhiteSpace($mysqlExe)) {
                throw "DB_CLIENT_MISSING: Could not find mariadb or mysql client executable for RestoreDatabase."
            }
            $dbHost = if (-not [string]::IsNullOrWhiteSpace($TargetHost)) { $TargetHost } elseif ($envMap.ContainsKey("SAM_ATT_DB_HOST")) { $envMap["SAM_ATT_DB_HOST"] } else { "127.0.0.1" }
            $dbPort = if (-not [string]::IsNullOrWhiteSpace($TargetPort)) { $TargetPort } elseif ($envMap.ContainsKey("SAM_ATT_DB_PORT")) { $envMap["SAM_ATT_DB_PORT"] } else { "3306" }
            $dbName = if (-not [string]::IsNullOrWhiteSpace($TargetDatabase)) { $TargetDatabase } elseif ($envMap.ContainsKey("SAM_ATT_DB_NAME")) { $envMap["SAM_ATT_DB_NAME"] } else { "samchuk_attendance_v2" }
            $dbUser = if (-not [string]::IsNullOrWhiteSpace($TargetUser)) { $TargetUser } elseif ($envMap.ContainsKey("SAM_ATT_DB_USER")) { $envMap["SAM_ATT_DB_USER"] } else { "sam_att_app" }
            $dbPass = if ($envMap.ContainsKey("SAM_ATT_DB_PASSWORD")) { $envMap["SAM_ATT_DB_PASSWORD"] } else { "" }

            $cnfPath = Join-Path $workTmpDir "restore_db.cnf"
            [System.IO.File]::WriteAllText($cnfPath, ("[client]`nhost=$dbHost`nport=$dbPort`nuser=$dbUser`npassword=$dbPass`n"), $utf8NoBom)
            if (Get-Command icacls.exe -ErrorAction SilentlyContinue) {
                $currSidR = "*" + [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
                $aclROut = & icacls.exe $cnfPath /inheritance:r /grant:r "SYSTEM:(F)" /grant:r "Administrators:(F)" /grant:r "${currSidR}:(R)" 2>&1
                if ($LASTEXITCODE -ne 0) {
                    throw "RESTORE_CNF_ACL_FAILED: Failed to lock down temp cnf (Exit=$LASTEXITCODE): $($aclROut -join ' ')"
                }
            }
            try {
                [void](Invoke-SamAttStreamedSqlImport -MysqlExePath $mysqlExe -DefaultsExtraFile $cnfPath -DatabaseName $dbName -SqlFilePath $sqlFiles[0].FullName)
            } finally {
                Remove-Item -LiteralPath $cnfPath -Force -ErrorAction SilentlyContinue
            }
        }
    }

    if ($svcStopped) {
        Start-Service -Name $ServiceName -ErrorAction Stop
        $restartedOk = $false
        for ($r = 0; $r -lt 20; $r++) {
            Start-Sleep -Seconds 1
            $svcAfter = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
            if ($null -ne $svcAfter -and $svcAfter.Status -eq [System.ServiceProcess.ServiceControllerStatus]::Running) {
                $restartedOk = $true
                break
            }
        }
        if (-not $restartedOk) {
            throw "RESTORE_SERVICE_RESTART_FAILED: Windows Service '$ServiceName' failed to reach Running state after restore."
        }
    }

    $summary.liveSystemModified = $true
    $summary.recoveryVerified = $true
    $summary.ok = $true
    if ($Json) {
        $summary | ConvertTo-Json -Depth 6
    } else {
        Write-SamAttDeployLog -Message "Restore [$Mode] completed and verified at $($paths.ApplicationRoot)" -Level "SUCCESS"
    }
} finally {
    if (Test-Path -LiteralPath $workTmpDir) {
        Remove-Item -LiteralPath $workTmpDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($null -ne $lockHandle) {
        Release-AtomicLifecycleLock -Path $paths.LifecycleLockPath -LockHandle $lockHandle
    }
}
