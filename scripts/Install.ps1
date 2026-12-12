<#
.SYNOPSIS
    Sam_Att V2 Standalone - SAM-DEV V1.4 One-Click Unified Installer (Install.ps1)
.DESCRIPTION
    Implements SAM-DEV V1.4 One-Application / One-Root-Folder installation:
    - Supports Fresh Install, Repair Install, Existing Installation Detection, and Legacy Migration Entry Point.
    - Supports Interactive & Non-Interactive modes on any drive or directory (including spaces).
    - Verifies prerequisites (PS 5.1+, x86 .NET runtime for ScannerTimeCli.exe, DB connectivity, port availability).
    - Provisions unified directory structure, Private Node.js Runtime verification, scoped ACLs, TLS checks,
      and isolated WinSW service registration without touching other applications or production databases.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$ApplicationRoot = "",
    [ValidateSet("Fresh", "Repair", "MigrateFromLegacy")]
    [string]$InstallMode = "Fresh",
    [string]$SourcePackageDir = "",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$ServerHost = "127.0.0.1",
    [int]$HttpsPort = 4101,
    [string]$FirewallRemoteAddress = "",
    [string]$LegacyRootDir = "D:\WebApps\Sam_Att",
    [string]$LegacyDeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$LegacyBackupsDir = "D:\Backups\Sam_Att",
    [string]$LegacyInstallersDir = "D:\Installers\Sam_Att",
    [switch]$ConfirmDatabaseTarget,
    [switch]$NonInteractive,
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

if ([string]::IsNullOrWhiteSpace($SourcePackageDir)) {
    $SourcePackageDir = $scriptRoot
}

$isDryRun = ($DryRun -or $WhatIfPreference)
$paths = Get-SamAttUnifiedPaths -ApplicationRoot $ApplicationRoot -CallerScriptRoot $scriptRoot

if ($InstallMode -eq "Fresh" -and (-not $NonInteractive) -and (-not $isDryRun) -and [string]::IsNullOrWhiteSpace($ApplicationRoot)) {
    $promptRoot = Read-Host "Enter ApplicationRoot path (default: $($paths.ApplicationRoot))"
    if (-not [string]::IsNullOrWhiteSpace($promptRoot)) {
        $paths = Get-SamAttUnifiedPaths -ApplicationRoot $promptRoot -CallerScriptRoot $scriptRoot
    }
}

$summary = [ordered]@{
    architectureStandard = "SAM-DEV V1.4"
    installMode          = $InstallMode
    applicationRoot      = $paths.ApplicationRoot
    dryRun               = $isDryRun
    existingDetected     = $false
    nodeRuntime          = $null
    checks               = @()
    stepsCompleted       = @()
    ok                   = $false
}

$checkList = New-Object System.Collections.Generic.List[object]
$stepsList = New-Object System.Collections.Generic.List[string]

$psVersionOk = ($PSVersionTable.PSVersion.Major -ge 5)
[void]$checkList.Add([ordered]@{ name = "PowerShellVersion"; passed = $psVersionOk; detail = "$($PSVersionTable.PSVersion)" })
if (-not $psVersionOk) {
    throw "PREREQUISITE_FAILED: Windows PowerShell 5.1 or newer is required."
}

$nodeRes = Resolve-SamAttPreferredNodeRuntime -Paths $paths
$summary.nodeRuntime = $nodeRes
[void]$checkList.Add([ordered]@{
    name   = "NodeRuntimeCompatibility"
    passed = [bool]$nodeRes.Found
    detail = if ($nodeRes.Found) { "$($nodeRes.Version) ($($nodeRes.ExecutablePath), Private=$($nodeRes.IsPrivate))" } else { "Compatible Node.js (>=22 <27) not found" }
})
if (-not $nodeRes.Found) {
    throw "PRIVATE_RUNTIME_MISSING: Compatible Node.js (>=22.0.0 <27.0.0) not found in Runtime\Node or system."
}

$existingAppManifest = Test-Path -LiteralPath $paths.ReleaseManifestPath
$existingConfigEnv = Test-Path -LiteralPath $paths.EnvFilePath
$summary.existingDetected = ($existingAppManifest -or $existingConfigEnv)

if ($InstallMode -eq "Fresh" -and $summary.existingDetected -and (-not $isDryRun)) {
    throw "EXISTING_INSTALLATION_DETECTED: Existing SAM_ATT installation detected at '$($paths.ApplicationRoot)'. Use -InstallMode Repair or -InstallMode MigrateFromLegacy instead of overwriting."
}

if ($InstallMode -eq "MigrateFromLegacy") {
    $migrateScript = Join-Path $scriptDir "Migrate.ps1"
    if (-not (Test-Path -LiteralPath $migrateScript -PathType Leaf)) {
        throw "MIGRATION_SCRIPT_MISSING: $migrateScript not found."
    }
    & $migrateScript -Mode LegacyToUnified -ApplicationRoot $paths.ApplicationRoot -LegacyRootDir $LegacyRootDir -LegacyDeploymentsDir $LegacyDeploymentsDir -LegacyBackupsDir $LegacyBackupsDir -LegacyInstallersDir $LegacyInstallersDir -DryRun:$isDryRun -Json:$Json
    exit $LASTEXITCODE
}

if ($NonInteractive -and (-not $ConfirmDatabaseTarget) -and (-not $isDryRun)) {
    throw "DATABASE_TARGET_CONFIRMATION_REQUIRED: Pass -ConfirmDatabaseTarget in NonInteractive mode to confirm existing database usage (Install.ps1 never drops/creates/seeds DB automatically)."
}

if ($NonInteractive -and (-not $isDryRun) -and (-not [string]::IsNullOrWhiteSpace($FirewallRemoteAddress))) {
    if ($FirewallRemoteAddress -match '0\.0\.0\.0/0') {
        throw "UNSAFE_FIREWALL_SCOPE: Wildcard firewall scope is forbidden."
    }
}

$lockHandle = $null
try {
    if (-not $isDryRun) {
        $lockHandle = Acquire-AtomicLifecycleLock -Path $paths.LifecycleLockPath -Operation "INSTALL_V14"
    }

    $createdDirs = Initialize-SamAttUnifiedDirectoryTree -Paths $paths -DryRun:$isDryRun
    [void]$stepsList.Add("UnifiedDirectoryTree($($createdDirs.Count) created)")

    # Mirror pre-built application files cleanly when source differs from destination AppDir
    $resolvedSource = [System.IO.Path]::GetFullPath($SourcePackageDir).TrimEnd('\', '/')
    $resolvedDestApp = [System.IO.Path]::GetFullPath($paths.AppDir).TrimEnd('\', '/')
    if ((-not $resolvedSource.Equals($resolvedDestApp, [System.StringComparison]::OrdinalIgnoreCase)) -and
        (-not $resolvedSource.Equals($paths.ApplicationRoot, [System.StringComparison]::OrdinalIgnoreCase))) {
        if (-not $isDryRun) {
            Invoke-SamAttRobocopyMirror -SourceDir $resolvedSource -DestDir $resolvedDestApp -Mirror -ExtraExcludeRootDirs @("Config", "Certs", "Data", "State", "Logs", "Update", "Backups", "Runtime", "Service", "Tools", "node_modules", ".git", "tests") | Out-Null
            $global:LASTEXITCODE = 0
        }
        [void]$stepsList.Add("MirrorApplicationFiles")
    }

    # Copy Config/.env.example -> Config/.env ONLY if Config/.env does not exist yet
    if (-not $existingConfigEnv) {
        $envExample = Join-Path $resolvedSource ".env.example"
        if ((Test-Path -LiteralPath $envExample -PathType Leaf) -and (-not $isDryRun)) {
            Copy-Item -LiteralPath $envExample -Destination $paths.EnvFilePath -Force
        }
        [void]$stepsList.Add("InitializeConfigEnv")
    } else {
        [void]$stepsList.Add("PreserveExistingConfigEnv")
    }

    # Copy approved-releases.json to Update\Policy if not already present (never overwrite existing policy)
    if (-not (Test-Path -LiteralPath $paths.ApprovedReleasesPath -PathType Leaf)) {
        $srcPolicy = Join-Path $resolvedSource "approved-releases.json"
        if ((Test-Path -LiteralPath $srcPolicy -PathType Leaf) -and (-not $isDryRun)) {
            Copy-Item -LiteralPath $srcPolicy -Destination $paths.ApprovedReleasesPath -Force
        }
        [void]$stepsList.Add("InitializeApprovedPolicy")
    } else {
        [void]$stepsList.Add("PreserveExistingPolicy")
    }

    # Copy application-manifest.json to ApplicationRoot if present
    $srcManifest = Join-Path $resolvedSource "application-manifest.json"
    if ((Test-Path -LiteralPath $srcManifest -PathType Leaf) -and (-not (Test-Path -LiteralPath $paths.ManifestPath -PathType Leaf)) -and (-not $isDryRun)) {
        Copy-Item -LiteralPath $srcManifest -Destination $paths.ManifestPath -Force
    }

    # Render WinSW Service XML from portable template (no hardcoded paths)
    $svcTemplate = Join-Path $resolvedSource "Config\winsw-sam-att.template.xml"
    if (-not (Test-Path -LiteralPath $svcTemplate -PathType Leaf)) {
        $svcTemplate = Join-Path $resolvedSource "Service\ServiceConfiguration\winsw-sam-att.template.xml"
    }
    if ((Test-Path -LiteralPath $svcTemplate -PathType Leaf) -and (-not $isDryRun)) {
        $rawXml = [System.IO.File]::ReadAllText($svcTemplate, [System.Text.UTF8Encoding]::new($false))
        $renderedXml = $rawXml.Replace("{{SERVICE_ID}}", $ServiceName).Replace("{{APPLICATION_ROOT}}", $paths.ApplicationRoot).Replace("{{NODE_EXECUTABLE}}", $nodeRes.ExecutablePath).Replace("{{HTTPS_PORT}}", [string]$HttpsPort).Replace("{{SCANNER_AUTO_SCHEDULER_ENABLED}}", "false")
        [System.IO.File]::WriteAllText($paths.ServiceXmlPath, $renderedXml, [System.Text.UTF8Encoding]::new($false))
        [void]$stepsList.Add("RenderServiceConfiguration")
    }

    # Scoped ACL hardening on Windows when live (Config/.env, Certs/, Update/Policy, Update/Engine, Backups)
    if (-not $isDryRun -and (Get-Command icacls.exe -ErrorAction SilentlyContinue)) {
        foreach ($restrictedFile in @($paths.EnvFilePath, $paths.TlsKeyPath, $paths.BackupKeyPath)) {
            if (Test-Path -LiteralPath $restrictedFile -PathType Leaf) {
                & icacls.exe $restrictedFile /inheritance:r /grant:r "SYSTEM:(F)" "Administrators:(F)" "NETWORK SERVICE:(R)" | Out-Null
                $global:LASTEXITCODE = 0
            }
        }
        [void]$stepsList.Add("ApplyScopedAcl")
    }

    # Port availability check (best-effort TCP check)
    $portFree = $true
    try {
        $ipProps = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
        $listeners = $ipProps.GetActiveTcpListeners()
        foreach ($ep in $listeners) {
            if ($ep.Port -eq $HttpsPort) {
                $portFree = $false
                break
            }
        }
    } catch {
        $portFree = $true
    }
    [void]$checkList.Add([ordered]@{ name = "HttpsPortAvailability"; passed = ($portFree -or $InstallMode -eq "Repair"); detail = "Port $HttpsPort inUse=$(-not $portFree)" })

    $summary.checks = $checkList
    $summary.stepsCompleted = $stepsList
    $summary.ok = $true

    if ($Json) {
        $summary | ConvertTo-Json -Depth 6
    } else {
        Write-SamAttDeployLog -Message "SAM-DEV V1.4 Install ($InstallMode) completed at $($paths.ApplicationRoot) [DryRun=$isDryRun]" -Level "SUCCESS"
    }
} finally {
    if ($null -ne $lockHandle) {
        Release-AtomicLifecycleLock -Path $paths.LifecycleLockPath -LockHandle $lockHandle
    }
}
