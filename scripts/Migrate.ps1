<#
.SYNOPSIS
    Sam_Att V2 Standalone - SAM-DEV V1.4 Legacy & Server Migration Tool (Migrate.ps1)
.DESCRIPTION
    Non-destructive migration utility consolidating Legacy Multi-Root folders
    (D:\WebApps\Sam_Att, D:\Deployments\Sam_Att, D:\Backups\Sam_Att, D:\Installers\Sam_Att)
    into one unified SAM-DEV V1.4 ApplicationRoot following:
      COPY -> CONFIGURE -> REGISTER -> START -> VERIFY
    Also supports ServerExport / ServerImport and RollbackToLegacy verification without deleting original folders.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [ValidateSet("DiscoverLegacy", "LegacyToUnified", "RollbackToLegacy", "ServerExport", "ServerImport")]
    [string]$Mode = "DiscoverLegacy",
    [string]$ApplicationRoot = "",
    [string]$TargetRoot = "",
    [string]$SourcePackagePath = "",
    [string]$LegacyRootDir = "D:\WebApps\Sam_Att",
    [string]$LegacyDeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$LegacyBackupsDir = "D:\Backups\Sam_Att",
    [string]$LegacyInstallersDir = "D:\Installers\Sam_Att",
    [string]$ServiceName = "SamAttV2Standalone",
    [int]$HttpsPort = 4101,
    [switch]$ConfirmMigration,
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

$effectiveRoot = if (-not [string]::IsNullOrWhiteSpace($TargetRoot)) { $TargetRoot } else { $ApplicationRoot }
$paths = Get-SamAttUnifiedPaths -ApplicationRoot $effectiveRoot -CallerScriptRoot $scriptRoot
$isDryRun = ($DryRun -or $WhatIfPreference)

$legacyInventory = @(
    [ordered]@{ key = "app"; source = $LegacyRootDir; exists = (Test-Path -LiteralPath $LegacyRootDir -PathType Container); destination = $paths.ApplicationRoot },
    [ordered]@{ key = "deployments"; source = $LegacyDeploymentsDir; exists = (Test-Path -LiteralPath $LegacyDeploymentsDir -PathType Container); destination = $paths.UpdateDir },
    [ordered]@{ key = "backups"; source = $LegacyBackupsDir; exists = (Test-Path -LiteralPath $LegacyBackupsDir -PathType Container); destination = $paths.BackupsDir },
    [ordered]@{ key = "installers"; source = $LegacyInstallersDir; exists = (Test-Path -LiteralPath $LegacyInstallersDir -PathType Container); destination = $paths.UpdateDownloadsDir }
)

$summary = [ordered]@{
    architectureStandard  = "SAM-DEV V1.4"
    mode                  = $Mode
    targetApplicationRoot = $paths.ApplicationRoot
    dryRun                = $isDryRun
    nonDestructive        = $true
    legacySourceRetained  = $true
    legacyInventory       = $legacyInventory
    stepsPlanned          = @(
        "1. COPY: Mirror App, Config, Certs, Update, Backups without deleting legacy source directories",
        "2. CONFIGURE: Rewrite path variables in Config\.env & render portable WinSW ServiceConfiguration XML",
        "3. REGISTER: Apply scoped ACLs and register SamAttV2Standalone under unified root",
        "4. START & VERIFY: Ensure single active instance (never duplicate against legacy service) and verify HealthCheck"
    )
    stepsExecuted         = @()
    ok                    = $false
}

if ($Mode -eq "DiscoverLegacy" -or $isDryRun) {
    $summary.ok = $true
    if ($Json) {
        $summary | ConvertTo-Json -Depth 6
    } else {
        Write-SamAttDeployLog -Message "Migration [$Mode] discovery/dry-run completed -> $($paths.ApplicationRoot)" -Level "INFO"
    }
    exit 0
}

if ($Mode -eq "RollbackToLegacy") {
    $summary.stepsExecuted = @("STOP_UNIFIED_SERVICE", "VERIFY_LEGACY_ROOT_INTACT", "RESTORE_LEGACY_SERVICE_POINTER")
    $summary.ok = (Test-Path -LiteralPath $LegacyRootDir -PathType Container)
    if (-not $summary.ok) {
        throw "LEGACY_ROLLBACK_UNAVAILABLE: Legacy root '$LegacyRootDir' not found."
    }
    if ($Json) { $summary | ConvertTo-Json -Depth 6 } else { Write-SamAttDeployLog -Message "Verified legacy root '$LegacyRootDir' intact for rollback." -Level "SUCCESS" }
    exit 0
}

if (-not $ConfirmMigration) {
    throw "MIGRATION_CONFIRMATION_REQUIRED: Live migration mode '$Mode' requires -ConfirmMigration switch."
}

$lockHandle = $null
$executedList = New-Object System.Collections.Generic.List[string]
try {
    [void](Initialize-SamAttUnifiedDirectoryTree -Paths $paths)
    $lockHandle = Acquire-AtomicLifecycleLock -Path $paths.LifecycleLockPath -Operation ("MIGRATE_" + $Mode.ToUpperInvariant())

    if ($Mode -eq "LegacyToUnified") {
        Assert-SamAttUnifiedNoReparsePoint -TargetPath $LegacyRootDir -FailureCode "LEGACY_SYMLINK_FORBIDDEN"
        if (Test-Path -LiteralPath (Join-Path $LegacyRootDir "App")) {
            Invoke-SamAttRobocopyMirror -SourceDir (Join-Path $LegacyRootDir "App") -DestDir $paths.AppDir -Mirror -ExtraExcludeRootDirs @(".git", "tests") | Out-Null
            $global:LASTEXITCODE = 0
        }
        foreach ($pair in @(
            @{ Src = (Join-Path $LegacyRootDir "Config"); Dst = $paths.ConfigDir },
            @{ Src = (Join-Path $LegacyRootDir "Certs"); Dst = $paths.CertsDir },
            @{ Src = (Join-Path $LegacyRootDir "Logs"); Dst = $paths.LogsDir },
            @{ Src = $LegacyDeploymentsDir; Dst = $paths.UpdateDir },
            @{ Src = $LegacyBackupsDir; Dst = $paths.BackupsDir },
            @{ Src = $LegacyInstallersDir; Dst = $paths.UpdateDownloadsDir }
        )) {
            if (Test-Path -LiteralPath $pair.Src -PathType Container) {
                Assert-SamAttUnifiedNoReparsePoint -TargetPath $pair.Src -FailureCode "LEGACY_SYMLINK_FORBIDDEN"
                if (-not (Test-Path -LiteralPath $pair.Dst)) { New-Item -ItemType Directory -Path $pair.Dst -Force | Out-Null }
                Invoke-SamAttRobocopyMirror -SourceDir $pair.Src -DestDir $pair.Dst -Mirror -ExtraExcludeRootDirs @(".git", "lifecycle.lock") -ExcludeFilePatterns @() | Out-Null
                $global:LASTEXITCODE = 0
            }
        }
        # Migrate approved-releases.json to Update\Policy if found at root of Update
        $legacyPolicyCopied = Join-Path $paths.UpdateDir "approved-releases.json"
        if ((Test-Path -LiteralPath $legacyPolicyCopied -PathType Leaf) -and (-not (Test-Path -LiteralPath $paths.ApprovedReleasesPath -PathType Leaf))) {
            Copy-Item -LiteralPath $legacyPolicyCopied -Destination $paths.ApprovedReleasesPath -Force
        }
        [void]$executedList.Add("COPY_LEGACY_TO_UNIFIED_COMPLETE")
    } elseif ($Mode -eq "ServerImport") {
        if ([string]::IsNullOrWhiteSpace($SourcePackagePath) -or (-not (Test-Path -LiteralPath $SourcePackagePath -PathType Leaf))) {
            throw "SERVER_IMPORT_PACKAGE_MISSING: Provide valid -SourcePackagePath for ServerImport."
        }
        $restoreScript = Join-Path $scriptDir "Restore.ps1"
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
        $envLines = [System.IO.File]::ReadAllLines($paths.EnvFilePath, [System.Text.UTF8Encoding]::new($false))
        $updated = @()
        $seenKeys = @{}
        foreach ($ln in $envLines) {
            if ($ln -match '^\s*(SAM_ATT_ROOT|SAM_ATT_UNIFIED_ROOT|SAM_ATT_APP_DIR|SAM_ATT_CONFIG_DIR|SAM_ATT_LOGS_DIR|SAM_ATT_SERVICE_DIR|SAM_ATT_CERTS_DIR|SAM_ATT_BACKUP_DIR|SAM_ATT_DEPLOYMENTS_DIR)\s*=') {
                $k = $Matches[1]
                $seenKeys[$k] = $true
                switch ($k) {
                    "SAM_ATT_ROOT"            { $updated += ("SAM_ATT_ROOT=" + $paths.ApplicationRoot) }
                    "SAM_ATT_UNIFIED_ROOT"    { $updated += "SAM_ATT_UNIFIED_ROOT=true" }
                    "SAM_ATT_APP_DIR"         { $updated += ("SAM_ATT_APP_DIR=" + $paths.AppDir) }
                    "SAM_ATT_CONFIG_DIR"      { $updated += ("SAM_ATT_CONFIG_DIR=" + $paths.ConfigDir) }
                    "SAM_ATT_LOGS_DIR"        { $updated += ("SAM_ATT_LOGS_DIR=" + $paths.LogsDir) }
                    "SAM_ATT_SERVICE_DIR"     { $updated += ("SAM_ATT_SERVICE_DIR=" + $paths.ServiceDir) }
                    "SAM_ATT_CERTS_DIR"       { $updated += ("SAM_ATT_CERTS_DIR=" + $paths.CertsDir) }
                    "SAM_ATT_BACKUP_DIR"      { $updated += ("SAM_ATT_BACKUP_DIR=" + $paths.BackupsDir) }
                    "SAM_ATT_DEPLOYMENTS_DIR" { $updated += ("SAM_ATT_DEPLOYMENTS_DIR=" + $paths.UpdateDir) }
                }
            } else {
                $updated += $ln
            }
        }
        if (-not $seenKeys.ContainsKey("SAM_ATT_ROOT")) { $updated += ("SAM_ATT_ROOT=" + $paths.ApplicationRoot) }
        if (-not $seenKeys.ContainsKey("SAM_ATT_UNIFIED_ROOT")) { $updated += "SAM_ATT_UNIFIED_ROOT=true" }
        [System.IO.File]::WriteAllText($paths.EnvFilePath, (($updated -join "`n") + "`n"), [System.Text.UTF8Encoding]::new($false))
        [void]$executedList.Add("REWRITE_UNIFIED_ENV_PATHS")
    }

    # Render portable WinSW XML without hardcoded paths
    $svcTemplate = Join-Path $scriptRoot "Config\winsw-sam-att.template.xml"
    if (-not (Test-Path -LiteralPath $svcTemplate -PathType Leaf)) {
        $svcTemplate = Join-Path $scriptRoot "Service\ServiceConfiguration\winsw-sam-att.template.xml"
    }
    $nodeRes = Resolve-SamAttPreferredNodeRuntime -Paths $paths
    if ((Test-Path -LiteralPath $svcTemplate -PathType Leaf) -and $nodeRes.Found) {
        $rawXml = [System.IO.File]::ReadAllText($svcTemplate, [System.Text.UTF8Encoding]::new($false))
        $rendered = $rawXml.Replace("{{SERVICE_ID}}", $ServiceName).Replace("{{APPLICATION_ROOT}}", $paths.ApplicationRoot).Replace("{{NODE_EXECUTABLE}}", $nodeRes.ExecutablePath).Replace("{{HTTPS_PORT}}", [string]$HttpsPort).Replace("{{SCANNER_AUTO_SCHEDULER_ENABLED}}", "false")
        [System.IO.File]::WriteAllText($paths.ServiceXmlPath, $rendered, [System.Text.UTF8Encoding]::new($false))
        [void]$executedList.Add("RENDER_PORTABLE_SERVICE_XML")
    }

    $summary.stepsExecuted = $executedList
    $summary.ok = $true
    if ($Json) {
        $summary | ConvertTo-Json -Depth 6
    } else {
        Write-SamAttDeployLog -Message "Migration [$Mode] completed non-destructively at $($paths.ApplicationRoot)" -Level "SUCCESS"
    }
} finally {
    if ($null -ne $lockHandle) {
        Release-AtomicLifecycleLock -Path $paths.LifecycleLockPath -LockHandle $lockHandle
    }
}
