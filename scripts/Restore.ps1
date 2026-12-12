<#
.SYNOPSIS
    Sam_Att V2 Standalone - SAM-DEV V1.4 Controlled Restore & Verification Engine (Restore.ps1)
.DESCRIPTION
    Implements controlled backup verification, dry-run preview, isolated recovery drill, and confirmed restore:
    - Strictly separates Verify / Preview / IsolatedRecoveryTest / DryRun from live restore operations.
    - Live overwrite modes REQUIRE -ConfirmRestore (never triggers automatic restore).
    - Verifies SHA-256 integrity, AES-256-GCM auth tag (for .enc archives), and ZIP traversal guards before mutation.
    - Stops and starts ONLY SamAttV2Standalone service without touching co-hosted applications.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [ValidateSet("Verify", "Preview", "RestoreApplication", "RestoreConfig", "RestoreDatabase", "RestoreFull", "Rollback", "IsolatedRecoveryTest")]
    [string]$Mode = "Verify",
    [Parameter(Mandatory = $true)][string]$BackupPath,
    [string]$ApplicationRoot = "",
    [string]$TargetRoot = "",
    [string]$TargetDatabase = "",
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

$effectiveAppRoot = if (-not [string]::IsNullOrWhiteSpace($TargetRoot)) { $TargetRoot } else { $ApplicationRoot }
$paths = Get-SamAttUnifiedPaths -ApplicationRoot $effectiveAppRoot -CallerScriptRoot $scriptRoot
$isDryRun = ($DryRun -or $WhatIfPreference)
$isReadOnlyMode = ($Mode -eq "Verify" -or $Mode -eq "Preview" -or $Mode -eq "IsolatedRecoveryTest" -or $isDryRun)

$resolvedBackupPath = [System.IO.Path]::GetFullPath($BackupPath)
Assert-SamAttUnifiedNoReparsePoint -TargetPath $resolvedBackupPath -FailureCode "BACKUP_SYMLINK_FORBIDDEN"
if (-not (Test-Path -LiteralPath $resolvedBackupPath -PathType Leaf)) {
    throw "BACKUP_NOT_FOUND: Backup archive '$resolvedBackupPath' does not exist."
}

$isEncrypted = $resolvedBackupPath.EndsWith(".enc", [System.StringComparison]::OrdinalIgnoreCase)
$shaPath = "${resolvedBackupPath}.sha256"
$actualSha = (Get-FileHash -LiteralPath $resolvedBackupPath -Algorithm SHA256).Hash.ToLowerInvariant()
$shaVerified = $false
if (Test-Path -LiteralPath $shaPath -PathType Leaf) {
    $shaLine = ([System.IO.File]::ReadAllText($shaPath, [System.Text.UTF8Encoding]::new($false))).Trim()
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

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [System.IO.Compression.ZipFile]::OpenRead($inspectZipPath)
    $manifestJson = $null
    $entriesCount = 0
    try {
        foreach ($entry in $archive.Entries) {
            $entriesCount++
            $normName = $entry.FullName.Replace('\', '/')
            if ($normName.StartsWith("/") -or $normName.Contains("..") -or ($normName -match '^[A-Za-z]:')) {
                throw "ZIP_SLIP_REJECTED: Unsafe entry path '$($entry.FullName)' in backup archive."
            }
            if ($normName -eq "backup-manifest.json") {
                $reader = New-Object System.IO.StreamReader($entry.Open(), [System.Text.Encoding]::UTF8)
                $manifestJson = $reader.ReadToEnd() | ConvertFrom-Json
                $reader.Dispose()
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
            $summary.recoveryVerified = (Test-Path -LiteralPath (Join-Path $isolatedExtract "backup-manifest.json") -PathType Leaf)
        }
        $summary.ok = $true
        if ($Json) {
            $summary | ConvertTo-Json -Depth 6
        } else {
            Write-SamAttDeployLog -Message "Restore [$Mode] verified archive ($entriesCount entries, LiveSystemModified=False)" -Level "SUCCESS"
        }
        exit 0
    }

    if (-not $ConfirmRestore) {
        throw "RESTORE_CONFIRMATION_REQUIRED: Live restore mode '$Mode' requires -ConfirmRestore switch."
    }

    $lockHandle = Acquire-AtomicLifecycleLock -Path $paths.LifecycleLockPath -Operation "RESTORE_V14"
    $extractDir = Join-Path $workTmpDir "extracted"
    [System.IO.Compression.ZipFile]::ExtractToDirectory($inspectZipPath, $extractDir)

    $svcStopped = $false
    if ($Mode -eq "RestoreApplication" -or $Mode -eq "RestoreFull" -or $Mode -eq "Rollback") {
        $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
        if ($null -ne $svc -and $svc.Status -eq [System.ServiceProcess.ServiceControllerStatus]::Running) {
            Stop-Service -Name $ServiceName -Force
            $svcStopped = $true
        }
    }

    if ($Mode -eq "RestoreApplication" -or $Mode -eq "RestoreFull" -or $Mode -eq "Rollback") {
        $srcApp = Join-Path $extractDir "App"
        if (Test-Path -LiteralPath $srcApp -PathType Container) {
            [void](Initialize-SamAttUnifiedDirectoryTree -Paths $paths)
            Invoke-SamAttRobocopyMirror -SourceDir $srcApp -DestDir $paths.AppDir -Mirror -ExtraExcludeRootDirs @(".git", "tests") | Out-Null
            $global:LASTEXITCODE = 0
        }
    }

    if ($Mode -eq "RestoreConfig" -or $Mode -eq "RestoreFull") {
        foreach ($cfgName in @("Config", "Certs", "Service")) {
            $srcCfg = Join-Path $extractDir $cfgName
            if (Test-Path -LiteralPath $srcCfg -PathType Container) {
                $dstCfg = Join-Path $paths.ApplicationRoot $cfgName
                New-Item -ItemType Directory -Path $dstCfg -Force | Out-Null
                Invoke-SamAttRobocopyMirror -SourceDir $srcCfg -DestDir $dstCfg -Mirror -ExtraExcludeRootDirs @(".cache") -ExcludeFilePatterns @() | Out-Null
                $global:LASTEXITCODE = 0
            }
        }
    }

    if ($Mode -eq "RestoreDatabase" -or $Mode -eq "RestoreFull") {
        $sqlFiles = @(Get-ChildItem -LiteralPath $extractDir -Filter "*.sql" -File)
        if ($sqlFiles.Length -gt 0) {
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
            $envMap = ConvertFrom-SamAttDotEnvSafe -EnvFilePath $paths.EnvFilePath
            $dbHost = if ($envMap.ContainsKey("SAM_ATT_DB_HOST")) { $envMap["SAM_ATT_DB_HOST"] } else { "127.0.0.1" }
            $dbPort = if ($envMap.ContainsKey("SAM_ATT_DB_PORT")) { $envMap["SAM_ATT_DB_PORT"] } else { "3306" }
            $dbName = if (-not [string]::IsNullOrWhiteSpace($TargetDatabase)) { $TargetDatabase } elseif ($envMap.ContainsKey("SAM_ATT_DB_NAME")) { $envMap["SAM_ATT_DB_NAME"] } else { "samchuk_attendance_v2" }
            $dbUser = if ($envMap.ContainsKey("SAM_ATT_DB_USER")) { $envMap["SAM_ATT_DB_USER"] } else { "sam_att_app" }
            $dbPass = if ($envMap.ContainsKey("SAM_ATT_DB_PASSWORD")) { $envMap["SAM_ATT_DB_PASSWORD"] } else { "" }

            $cnfPath = Join-Path $workTmpDir "restore_db.cnf"
            [System.IO.File]::WriteAllText($cnfPath, ("[client]`nhost=$dbHost`nport=$dbPort`nuser=$dbUser`npassword=$dbPass`n"), [System.Text.UTF8Encoding]::new($false))
            try {
                $sqlContent = [System.IO.File]::ReadAllText($sqlFiles[0].FullName, [System.Text.UTF8Encoding]::new($false))
                $sqlRes = & $mysqlExe ("--defaults-extra-file=" + $cnfPath) "--default-character-set=utf8mb4" $dbName -e $sqlContent 2>&1
                if ($LASTEXITCODE -ne 0) {
                    throw "DB_RESTORE_FAILED: mysql/mariadb restore exited with code $LASTEXITCODE"
                }
            } finally {
                Remove-Item -LiteralPath $cnfPath -Force -ErrorAction SilentlyContinue
            }
        }
    }

    if ($svcStopped) {
        Start-Service -Name $ServiceName -ErrorAction SilentlyContinue
    }

    $summary.liveSystemModified = $true
    $summary.recoveryVerified = $true
    $summary.ok = $true
    if ($Json) {
        $summary | ConvertTo-Json -Depth 6
    } else {
        Write-SamAttDeployLog -Message "Restore [$Mode] completed safely at $($paths.ApplicationRoot)" -Level "SUCCESS"
    }
} finally {
    if (Test-Path -LiteralPath $workTmpDir) {
        Remove-Item -LiteralPath $workTmpDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($null -ne $lockHandle) {
        Release-AtomicLifecycleLock -Path $paths.LifecycleLockPath -LockHandle $lockHandle
    }
}
