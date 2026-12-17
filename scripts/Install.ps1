<#
.SYNOPSIS
    Sam_Att V2 Standalone - SAM-DEV V1.4 Self-Contained Unified Installer (Install.ps1)
.DESCRIPTION
    Implements SAM-DEV V1.4 One-Application / One-Root-Folder installation:
    - Supports Fresh Install, Repair Install, Existing Installation Detection, and Legacy Migration Entry Point.
    - Supports Interactive & Non-Interactive modes on any drive or directory (including spaces).
    - Requires verified Private Node.js Runtime (Runtime\Node\node.exe) by default; system runtime fallback
      requires explicit -AllowLegacySystemRuntime opt-in and is flagged non-self-contained.
    - Copies prebuilt App files, production node_modules, Private Node.js Runtime, and WinSW binary.
    - Enforces disk space, ZIP/package integrity, HTTPS port availability, scoped least-privilege ACLs,
      real WinSW Windows Service registration, startup, listener verification, and HealthCheck.ps1.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$ApplicationRoot = "",
    [ValidateSet("Fresh", "Repair", "MigrateFromLegacy")]
    [string]$InstallMode = "Fresh",
    [string]$SourcePackageDir = "",
    [string]$SourcePackagePath = "",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$ServerHost = "127.0.0.1",
    [int]$HttpsPort = 4101,
    [string]$FirewallRemoteAddress = "",
    [string]$LegacyRootDir = "D:\WebApps\Sam_Att",
    [string]$LegacyDeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$LegacyBackupsDir = "D:\Backups\Sam_Att",
    [string]$LegacyInstallersDir = "D:\Installers\Sam_Att",
    [string]$ServiceAccount = "NT AUTHORITY\NetworkService",
    [string]$DbEngine = "",
    [Int64]$MinimumFreeSpaceMB = 512,
    [switch]$ConfirmDatabaseTarget,
    [switch]$ConfirmMigration,
    [switch]$AllowLegacySystemRuntime,
    [switch]$SkipServiceRegistration,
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

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$isDryRun = ($DryRun -or $WhatIfPreference)
$paths = Get-SamAttUnifiedPaths -ApplicationRoot $ApplicationRoot -CallerScriptRoot $scriptRoot

if ($InstallMode -eq "Fresh" -and (-not $NonInteractive) -and (-not $isDryRun) -and [string]::IsNullOrWhiteSpace($ApplicationRoot)) {
    $promptRoot = Read-Host "Enter ApplicationRoot path (default: $($paths.ApplicationRoot))"
    if (-not [string]::IsNullOrWhiteSpace($promptRoot)) {
        $paths = Get-SamAttUnifiedPaths -ApplicationRoot $promptRoot -CallerScriptRoot $scriptRoot
    }
}

# Delegate MigrateFromLegacy immediately with full parameter forwarding
if ($InstallMode -eq "MigrateFromLegacy") {
    $migrateScript = Join-Path $scriptDir "Migrate.ps1"
    if (-not (Test-Path -LiteralPath $migrateScript -PathType Leaf)) {
        $migrateScript = Join-Path $helperDir "Migrate.ps1"
    }
    if (-not (Test-Path -LiteralPath $migrateScript -PathType Leaf)) {
        throw "MIGRATION_SCRIPT_MISSING: $migrateScript not found."
    }
    & $migrateScript `
        -Mode LegacyToUnified `
        -ApplicationRoot $paths.ApplicationRoot `
        -SourcePackagePath $SourcePackagePath `
        -SourcePackageDir $SourcePackageDir `
        -LegacyRootDir $LegacyRootDir `
        -LegacyDeploymentsDir $LegacyDeploymentsDir `
        -LegacyBackupsDir $LegacyBackupsDir `
        -LegacyInstallersDir $LegacyInstallersDir `
        -ServiceName $ServiceName `
        -ServiceAccount $ServiceAccount `
        -HttpsPort $HttpsPort `
        -DbEngine $DbEngine `
        -ConfirmMigration:$ConfirmMigration `
        -AllowLegacySystemRuntime:$AllowLegacySystemRuntime `
        -SkipServiceRegistration:$SkipServiceRegistration `
        -DryRun:$isDryRun `
        -Json:$Json
    exit $LASTEXITCODE
}

$summary = [ordered]@{
    architectureStandard = "SAM-DEV V1.4"
    installMode          = $InstallMode
    applicationRoot      = $paths.ApplicationRoot
    serviceName          = $ServiceName
    httpsPort            = $HttpsPort
    dryRun               = $isDryRun
    existingDetected     = $false
    selfContained        = $false
    nodeRuntime          = $null
    serviceRegistered    = $false
    serviceStatus         = "NOT_STARTED"
    httpsListenerActive   = $false
    httpsHealthVerified   = $false
    httpsHealthStatusCode = 0
    checks                = @()
    stepsCompleted       = @()
    ok                   = $false
}

$checkList = New-Object System.Collections.Generic.List[object]
$stepsList = New-Object System.Collections.Generic.List[string]
$tempExtractDir = ""
$lockHandle = $null

try {
    # 1. PowerShell prerequisite check
    $psVersionOk = ($PSVersionTable.PSVersion.Major -ge 5)
    [void]$checkList.Add([ordered]@{ name = "PowerShellVersion"; passed = $psVersionOk; detail = "$($PSVersionTable.PSVersion)" })
    if (-not $psVersionOk) {
        throw "PREREQUISITE_FAILED: Windows PowerShell 5.1 or newer is required."
    }

    # 2. Resolve source package (ZIP archive or directory)
    if (-not [string]::IsNullOrWhiteSpace($SourcePackagePath)) {
        if (-not (Test-Path -LiteralPath $SourcePackagePath -PathType Leaf)) {
            throw "SOURCE_PACKAGE_NOT_FOUND: Package archive not found at '$SourcePackagePath'."
        }
        $zipSafe = Assert-SamAttZipEntriesSafe -ZipPath $SourcePackagePath -FailureCode "INSTALL_PACKAGE_ZIP_UNSAFE"
        [void]$checkList.Add([ordered]@{ name = "PackageZipSecurity"; passed = $true; detail = "Files=$($zipSafe.FileCount)" })
        $tempExtractDir = Join-Path ([System.IO.Path]::GetTempPath()) ("sam_att_install_pkg_" + [Guid]::NewGuid().ToString("N"))
        New-Item -ItemType Directory -Path $tempExtractDir -Force | Out-Null
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::ExtractToDirectory($SourcePackagePath, $tempExtractDir)
        $resolvedSource = $tempExtractDir
    } else {
        if ([string]::IsNullOrWhiteSpace($SourcePackageDir)) {
            $SourcePackageDir = $scriptRoot
        }
        if (-not (Test-Path -LiteralPath $SourcePackageDir -PathType Container)) {
            throw "SOURCE_PACKAGE_DIR_MISSING: Source package directory not found at '$SourcePackageDir'."
        }
        Assert-SamAttUnifiedNoReparsePoint -TargetPath $SourcePackageDir -FailureCode "SOURCE_SYMLINK_FORBIDDEN"
        $resolvedSource = [System.IO.Path]::GetFullPath($SourcePackageDir).TrimEnd('\', '/')
    }

    # 3. Verify package integrity manifest and policy if present
    $pkgIntegrityPath = Join-Path $resolvedSource "file-integrity-manifest.json"
    if (Test-Path -LiteralPath $pkgIntegrityPath -PathType Leaf) {
        $integrityObj = [System.IO.File]::ReadAllText($pkgIntegrityPath, $utf8NoBom) | ConvertFrom-Json
        foreach ($criticalRel in @("release-manifest.json", "approved-releases.json", "Config/application.config.example.json", "Config/winsw-sam-att.template.xml")) {
            $expectedHash = [string]$integrityObj.files.$criticalRel
            $criticalFull = Join-Path $resolvedSource ($criticalRel.Replace('/', '\'))
            if (-not [string]::IsNullOrWhiteSpace($expectedHash)) {
                if (-not (Test-Path -LiteralPath $criticalFull -PathType Leaf)) {
                    throw "PACKAGE_INTEGRITY_MISSING_FILE: '$criticalRel' missing from source package."
                }
                $actualHash = (Get-FileHash -LiteralPath $criticalFull -Algorithm SHA256).Hash.ToLowerInvariant()
                if ($actualHash -ne $expectedHash.ToLowerInvariant()) {
                    throw "PACKAGE_INTEGRITY_HASH_MISMATCH: '$criticalRel' checksum mismatch (expected=$expectedHash, actual=$actualHash)."
                }
            }
        }
        [void]$checkList.Add([ordered]@{ name = "PackageIntegrityManifest"; passed = $true; detail = "Verified critical manifest hashes" })
    }

    $srcPolicyCheck = Join-Path $resolvedSource "approved-releases.json"
    if (Test-Path -LiteralPath $srcPolicyCheck -PathType Leaf) {
        $polObj = [System.IO.File]::ReadAllText($srcPolicyCheck, $utf8NoBom) | ConvertFrom-Json
        $autoProp = if ($null -ne $polObj -and $polObj -is [PSCustomObject]) { $polObj.PSObject.Properties["autoUpdate"] } else { $null }
        if ($null -eq $autoProp -or (-not ($autoProp.Value -is [bool])) -or $autoProp.Value -ne $false) {
            throw "AUTO_UPDATE_POLICY_VIOLATION: Package approved-releases.json must keep strict boolean autoUpdate=false."
        }
        [void]$checkList.Add([ordered]@{ name = "AutoUpdateDisabledPolicy"; passed = $true; detail = "autoUpdate=false" })
    }

    # 4. Validate path overlap safety between source and target
    $overlap = Test-SamAttPathOverlap -SourcePath $resolvedSource -DestinationPath $paths.AppDir
    if ($overlap.IsNested -and (-not $resolvedSource.Equals($paths.ApplicationRoot, [System.StringComparison]::OrdinalIgnoreCase))) {
        throw "INSTALL_PATH_OVERLAP_FORBIDDEN: Source '$resolvedSource' and destination '$($paths.AppDir)' have unsafe overlap ($($overlap.Relation))."
    }

    # 5. Disk space verification
    $reqBytes = [Int64]$MinimumFreeSpaceMB * 1MB
    $diskCheck = Test-SamAttFreeDiskSpace -TargetPath $paths.ApplicationRoot -RequiredBytes $reqBytes
    [void]$checkList.Add([ordered]@{ name = "DiskSpace"; passed = [bool]$diskCheck.Ok; detail = "Available=$($diskCheck.AvailableGB)GB Required=$($diskCheck.RequiredGB)GB Drive=$($diskCheck.DriveName)" })
    if (-not $diskCheck.Ok) {
        throw "INSUFFICIENT_DISK_SPACE: Drive $($diskCheck.DriveName) has $($diskCheck.AvailableGB) GB free, minimum required is $($diskCheck.RequiredGB) GB."
    }

    # 6. Private Node.js Runtime verification (fail closed unless explicit -AllowLegacySystemRuntime)
    $requirePrivate = (-not $AllowLegacySystemRuntime)
    $sourcePathsObj = [PSCustomObject]@{ RuntimeNodeDir = (Join-Path $resolvedSource "Runtime\Node") }
    $sourceNodeRes = Resolve-SamAttPreferredNodeRuntime -Paths $sourcePathsObj -RequirePrivateRuntime:$requirePrivate -AllowLegacySystemRuntime:$AllowLegacySystemRuntime -ExpectedArch "x64" -VerifyManifest:$requirePrivate
    if (-not $sourceNodeRes.Found) {
        $targetNodeRes = Resolve-SamAttPreferredNodeRuntime -Paths $paths -RequirePrivateRuntime:$requirePrivate -AllowLegacySystemRuntime:$AllowLegacySystemRuntime -ExpectedArch "x64" -VerifyManifest:$requirePrivate
        $nodeRes = $targetNodeRes
    } else {
        $nodeRes = $sourceNodeRes
    }
    $summary.nodeRuntime = $nodeRes
    $summary.selfContained = [bool]$nodeRes.IsPrivate
    [void]$checkList.Add([ordered]@{
        name   = "NodeRuntimeCompatibility"
        passed = [bool]$nodeRes.Found
        detail = if ($nodeRes.Found) { "$($nodeRes.Version) arch=$($nodeRes.Architecture) Private=$($nodeRes.IsPrivate) Mode=$($nodeRes.ComplianceMode)" } else { "Failed: $($nodeRes.FailureReason)" }
    })
    if (-not $nodeRes.Found) {
        throw "PRIVATE_RUNTIME_MISSING: $($nodeRes.FailureReason). Supply a self-contained package with Runtime\Node\node.exe (x64) and runtime-manifest.json, or pass -AllowLegacySystemRuntime for legacy non-self-contained mode."
    }

    # Verify production node_modules presence in self-contained live install
    $srcNodeModules = Join-Path $resolvedSource "node_modules"
    $dstNodeModules = Join-Path $paths.AppDir "node_modules"
    $hasNodeModules = (Test-Path -LiteralPath $srcNodeModules -PathType Container) -or (Test-Path -LiteralPath $dstNodeModules -PathType Container)
    [void]$checkList.Add([ordered]@{ name = "ProductionNodeModules"; passed = ($hasNodeModules -or $isDryRun -or $AllowLegacySystemRuntime); detail = "Present=$hasNodeModules" })
    if ((-not $isDryRun) -and (-not $AllowLegacySystemRuntime) -and (-not $hasNodeModules)) {
        throw "PRODUCTION_NODE_MODULES_MISSING: Self-contained installation requires packaged production node_modules."
    }

    # 7. Existing installation detection (Fresh must never overwrite)
    $existingAppManifest = Test-Path -LiteralPath $paths.ReleaseManifestPath
    $existingConfigEnv = Test-Path -LiteralPath $paths.EnvFilePath
    $summary.existingDetected = ($existingAppManifest -or $existingConfigEnv)
    if ($InstallMode -eq "Fresh" -and $summary.existingDetected) {
        throw "EXISTING_INSTALLATION_DETECTED: Existing SAM_ATT installation detected at '$($paths.ApplicationRoot)'. Use -InstallMode Repair or -InstallMode MigrateFromLegacy instead of overwriting."
    }

    if ($NonInteractive -and (-not $ConfirmDatabaseTarget) -and (-not $isDryRun)) {
        throw "DATABASE_TARGET_CONFIRMATION_REQUIRED: Pass -ConfirmDatabaseTarget in NonInteractive mode to confirm existing database usage (Install.ps1 never drops/creates/seeds DB automatically)."
    }

    if ($NonInteractive -and (-not $isDryRun) -and (-not [string]::IsNullOrWhiteSpace($FirewallRemoteAddress))) {
        if ($FirewallRemoteAddress -match '0\.0\.0\.0/0') {
            throw "UNSAFE_FIREWALL_SCOPE: Wildcard firewall scope is forbidden."
        }
    }

    # 8. HTTPS Port availability check BEFORE mutating target directory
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
    $portPassed = ($portFree -or $InstallMode -eq "Repair")
    [void]$checkList.Add([ordered]@{ name = "HttpsPortAvailability"; passed = $portPassed; detail = "Port $HttpsPort inUse=$(-not $portFree)" })
    if ((-not $portPassed) -and (-not $isDryRun)) {
        throw "HTTPS_PORT_IN_USE: Port $HttpsPort is already occupied by another process. Free the port or specify another -HttpsPort before Fresh install."
    }

    # If DryRun, return cleanly without touching filesystem
    if ($isDryRun) {
        $summary.checks = $checkList
        $summary.stepsCompleted = @("DRY_RUN_VALIDATION_PASSED")
        $summary.ok = $true
        if ($Json) {
            $summary | ConvertTo-Json -Depth 6
        } else {
            Write-SamAttDeployLog -Message "SAM-DEV V1.4 Install ($InstallMode) DryRun passed for $($paths.ApplicationRoot)" -Level "SUCCESS"
        }
        exit 0
    }

    # 9. Acquire atomic lifecycle lock and initialize unified directory tree
    $createdDirs = Initialize-SamAttUnifiedDirectoryTree -Paths $paths
    $lockHandle = Acquire-AtomicLifecycleLock -Path $paths.LifecycleLockPath -Operation "INSTALL_V14"
    [void]$stepsList.Add("UnifiedDirectoryTree($($createdDirs.Count) created)")

    # 10. Copy Prebuilt App files, production node_modules, Private Node Runtime, and WinSW
    $resolvedDestApp = [System.IO.Path]::GetFullPath($paths.AppDir).TrimEnd('\', '/')
    if ((-not $resolvedSource.Equals($resolvedDestApp, [System.StringComparison]::OrdinalIgnoreCase)) -and
        (-not $resolvedSource.Equals($paths.ApplicationRoot, [System.StringComparison]::OrdinalIgnoreCase))) {
        Invoke-SamAttRobocopyMirror -SourceDir $resolvedSource -DestDir $resolvedDestApp -Mirror -ExtraExcludeRootDirs @("Config", "Certs", "Data", "State", "Logs", "Update", "Backups", "Runtime", "Service", "Tools", ".git", "tests") | Out-Null
        [void]$stepsList.Add("MirrorApplicationFilesAndDependencies")
    }

    # Copy Private Node.js Runtime into <ApplicationRoot>\Runtime\Node
    $srcRuntimeNode = Join-Path $resolvedSource "Runtime\Node"
    if (Test-Path -LiteralPath $srcRuntimeNode -PathType Container) {
        $rtOverlap = Test-SamAttPathOverlap -SourcePath $srcRuntimeNode -DestinationPath $paths.RuntimeNodeDir
        if (-not $rtOverlap.IsIdentical) {
            Invoke-SamAttRobocopyMirror -SourceDir $srcRuntimeNode -DestDir $paths.RuntimeNodeDir -Mirror -ExtraExcludeRootDirs @() -ExcludeFilePatterns @() | Out-Null
        }
        [void]$stepsList.Add("InstallPrivateNodeRuntime")
    }

    # Re-verify installed Private Node.js Runtime from target Runtime\Node
    $installedNodeRes = Resolve-SamAttPreferredNodeRuntime -Paths $paths -RequirePrivateRuntime:$requirePrivate -AllowLegacySystemRuntime:$AllowLegacySystemRuntime -ExpectedArch "x64" -VerifyManifest:$requirePrivate
    if (-not $installedNodeRes.Found) {
        throw "INSTALLED_RUNTIME_VERIFICATION_FAILED: $($installedNodeRes.FailureReason)"
    }
    $summary.nodeRuntime = $installedNodeRes
    $summary.selfContained = [bool]$installedNodeRes.IsPrivate

    # Copy WinSW into <ApplicationRoot>\Service\WinSW
    $srcWinSWDir = Join-Path $resolvedSource "Service\WinSW"
    if (Test-Path -LiteralPath $srcWinSWDir -PathType Container) {
        $wsOverlap = Test-SamAttPathOverlap -SourcePath $srcWinSWDir -DestinationPath $paths.ServiceWinSWDir
        if (-not $wsOverlap.IsIdentical) {
            Invoke-SamAttRobocopyMirror -SourceDir $srcWinSWDir -DestDir $paths.ServiceWinSWDir -Mirror -ExtraExcludeRootDirs @() -ExcludeFilePatterns @() | Out-Null
        }
        [void]$stepsList.Add("InstallWinSWWrapper")
    }

    # 11. Initialize Config/.env, Update/Policy/approved-releases.json, and manifests (preserve existing!)
    if (-not $existingConfigEnv) {
        $envExample = Join-Path $resolvedSource ".env.example"
        if (Test-Path -LiteralPath $envExample -PathType Leaf) {
            Copy-Item -LiteralPath $envExample -Destination $paths.EnvFilePath -Force
        }
        [void]$stepsList.Add("InitializeConfigEnv")
    } else {
        [void]$stepsList.Add("PreserveExistingConfigEnv")
    }

    $srcConfigExample = Join-Path $resolvedSource "Config\application.config.example.json"
    if ((Test-Path -LiteralPath $srcConfigExample -PathType Leaf) -and (-not (Test-Path -LiteralPath $paths.CentralConfigPath -PathType Leaf))) {
        Copy-Item -LiteralPath $srcConfigExample -Destination $paths.CentralConfigPath -Force
        [void]$stepsList.Add("InitializeCentralConfig")
    }

    if (-not (Test-Path -LiteralPath $paths.ApprovedReleasesPath -PathType Leaf)) {
        $srcPolicy = Join-Path $resolvedSource "approved-releases.json"
        if (Test-Path -LiteralPath $srcPolicy -PathType Leaf) {
            Copy-Item -LiteralPath $srcPolicy -Destination $paths.ApprovedReleasesPath -Force
        }
        [void]$stepsList.Add("InitializeApprovedPolicy")
    } else {
        [void]$stepsList.Add("PreserveExistingPolicy")
    }

    $srcManifest = Join-Path $resolvedSource "application-manifest.json"
    if (Test-Path -LiteralPath $srcManifest -PathType Leaf) {
        Copy-Item -LiteralPath $srcManifest -Destination $paths.ManifestPath -Force
    }
    $srcRelManifest = Join-Path $resolvedSource "release-manifest.json"
    if (Test-Path -LiteralPath $srcRelManifest -PathType Leaf) {
        Copy-Item -LiteralPath $srcRelManifest -Destination $paths.ReleaseManifestPath -Force
    }

    # Copy lifecycle scripts to ApplicationRoot and ApplicationRoot\scripts
    foreach ($sName in @("Install.ps1", "Configure.ps1", "Manage.ps1", "Update.ps1", "HealthCheck.ps1", "Uninstall.ps1", "Backup.ps1", "Restore.ps1", "Migrate.ps1", "Master_Migrate_SamAtt.ps1")) {
        $sSrc = Join-Path $resolvedSource $sName
        if (-not (Test-Path -LiteralPath $sSrc -PathType Leaf)) {
            $sSrc = Join-Path $resolvedSource ("scripts\" + $sName)
        }
        if (Test-Path -LiteralPath $sSrc -PathType Leaf) {
            Copy-Item -LiteralPath $sSrc -Destination (Join-Path $paths.ApplicationRoot $sName) -Force
        }
    }
    $srcScriptsDir = Join-Path $resolvedSource "scripts"
    $dstScriptsDir = Join-Path $paths.ApplicationRoot "scripts"
    if (Test-Path -LiteralPath $srcScriptsDir -PathType Container) {
        $scOverlap = Test-SamAttPathOverlap -SourcePath $srcScriptsDir -DestinationPath $dstScriptsDir
        if (-not $scOverlap.IsIdentical) {
            Invoke-SamAttRobocopyMirror -SourceDir $srcScriptsDir -DestDir $dstScriptsDir -Mirror -ExtraExcludeRootDirs @() -ExcludeFilePatterns @() | Out-Null
        }
    }

    # 11b. Stage trusted Update Worker files & verifier into Update\Engine (does NOT register Scheduled Task or enable SAM_ATT_WEB_UPDATE_ENABLED)
    if (Test-Path -LiteralPath (Join-Path $dstScriptsDir "UpdateWorker.ps1") -PathType Leaf) {
        $engineSyncSource = if (Test-Path -LiteralPath (Join-Path $resolvedSource "scripts\UpdateWorker.ps1") -PathType Leaf) { $resolvedSource } else { $paths.ApplicationRoot }
        $engineSync = Sync-SamAttUpdateEngineFiles -Paths $paths -SourceRoot $engineSyncSource
        [void]$stepsList.Add("SyncUpdateEngine($($engineSync.CopiedFilesCount) files, Verifier=$($engineSync.VerifierStaged))")
        if ((-not $AllowLegacySystemRuntime) -and (-not $engineSync.VerifierStaged)) {
            $missingVerText = if ($null -ne $engineSync.VerifierMissing -and $engineSync.VerifierMissing.Count -gt 0) { ($engineSync.VerifierMissing -join ", ") } else { "Update\Engine\verifier incomplete" }
            throw ("UPDATE_VERIFIER_STAGING_FAILED: Install failed to stage complete Update\Engine\verifier: " + $missingVerText)
        }
    } elseif (-not $AllowLegacySystemRuntime) {
        throw "UPDATE_VERIFIER_STAGING_FAILED: Install failed to stage Update\Engine: required source scripts\UpdateWorker.ps1 not found."
    }

    # 12. Render WinSW Service XML + executable
    $svcTemplate = Join-Path $resolvedSource "Config\winsw-sam-att.template.xml"
    if (-not (Test-Path -LiteralPath $svcTemplate -PathType Leaf)) {
        $svcTemplate = Join-Path $resolvedSource "Service\ServiceConfiguration\winsw-sam-att.template.xml"
    }
    $envMap = ConvertFrom-SamAttDotEnvSafe -EnvFilePath $paths.EnvFilePath
    $effectiveDbEngine = if (-not [string]::IsNullOrWhiteSpace($DbEngine)) { $DbEngine } elseif ($envMap.ContainsKey("SAM_ATT_DB_ENGINE")) { $envMap["SAM_ATT_DB_ENGINE"] } else { "mysql" }
    $resolvedSvcPrincipal = Resolve-SamAttAclPrincipalSid -AccountName $ServiceAccount -FailureCode "ACL_IDENTITY_UNRESOLVED"
    $winswInfo = $null
    if (Test-Path -LiteralPath $svcTemplate -PathType Leaf) {
        $winswInfo = Set-SamAttWinSWServiceFiles `
            -Paths $paths `
            -TemplateXmlPath $svcTemplate `
            -ServiceName $ServiceName `
            -NodeExecutablePath $installedNodeRes.ExecutablePath `
            -HttpsPort $HttpsPort `
            -DbEngine $effectiveDbEngine `
            -ServiceAccountDomain $resolvedSvcPrincipal.WinSWDomain `
            -ServiceAccountUser $resolvedSvcPrincipal.WinSWUser `
            -ServiceAccount $ServiceAccount
        [void]$stepsList.Add("RenderServiceConfiguration")
    }

    # 13. Apply scoped least-privilege ACLs (fail closed on icacls failure)
    if (Get-Command icacls.exe -ErrorAction SilentlyContinue) {
        $aclRes = Set-SamAttScopedSecurityAcls -Paths $paths -ServiceAccount $ServiceAccount -IncludeCurrentUser
        [void]$stepsList.Add("ApplyScopedAcl($($aclRes.AppliedZones.Count) zones)")
    }

    # 14. Register & Start Windows Service via WinSW + Verify Listener & HealthCheck
    if (-not $SkipServiceRegistration) {
        if ($null -eq $winswInfo -or (-not $winswInfo.WinSWExePresent)) {
            throw "WINSW_BINARY_MISSING: WinSW wrapper executable not found in '$($paths.ServiceWinSWDir)'. Cannot register Windows Service '$ServiceName'."
        }

        # Verify Config/.env & TLS certificates exist before starting production service
        $certReady = (Test-Path -LiteralPath $paths.TlsCertPath -PathType Leaf) -and (Test-Path -LiteralPath $paths.TlsKeyPath -PathType Leaf)
        if (-not $certReady) {
            throw "TLS_CERTIFICATES_MISSING: Expected TLS cert/key at '$($paths.TlsCertPath)' and '$($paths.TlsKeyPath)' before starting service '$ServiceName'."
        }

        $existingSvc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
        if ($null -eq $existingSvc) {
            $instRes = Invoke-SamAttNativeCommand -Executable $winswInfo.WinSWExePath -Arguments @("install") -WorkingDirectory $paths.ServiceWinSWDir -FailureCode "WINSW_SERVICE_INSTALL_FAILED" -AllowNonZeroExit
            if ($instRes.ExitCode -ne 0) {
                throw "WINSW_SERVICE_INSTALL_FAILED: WinSW install failed for '$ServiceName' (Exit=$($instRes.ExitCode)): STDOUT=[$($instRes.StdOut.Trim())] STDERR=[$($instRes.StdErr.Trim())]"
            }
            [void]$stepsList.Add("RegisterWindowsService($ServiceName)")
        } else {
            [void]$stepsList.Add("ExistingWindowsServicePreserved($ServiceName)")
        }
        $summary.serviceRegistered = $true

        $svcCheck = Get-Service -Name $ServiceName -ErrorAction Stop
        if ($svcCheck.Status -ne [System.ServiceProcess.ServiceControllerStatus]::Running) {
            Start-Service -Name $ServiceName -ErrorAction Stop
        }

        # Wait up to 45 seconds for Running status, active HTTPS TCP listener, and verified HTTPS /api/Sam_Att/health HTTP 200 OK
        $started = $false
        $listenerReady = $false
        $httpsHealthReady = $false
        $lastHealthProbe = $null
        for ($i = 0; $i -lt 45; $i++) {
            Start-Sleep -Seconds 1
            $svcCheck = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
            if ($null -ne $svcCheck -and $svcCheck.Status -eq [System.ServiceProcess.ServiceControllerStatus]::Running) {
                $started = $true
                $ipProps2 = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
                $portNowOpen = $false
                foreach ($ep2 in $ipProps2.GetActiveTcpListeners()) {
                    if ($ep2.Port -eq $HttpsPort) {
                        $portNowOpen = $true
                        break
                    }
                }
                if ($portNowOpen) {
                    $listenerReady = $true
                    $lastHealthProbe = Test-SamAttHttpsHealthViaPrivateNode `
                        -NodeExecutablePath $installedNodeRes.ExecutablePath `
                        -TlsCertPath $paths.TlsCertPath `
                        -HttpsPort $HttpsPort `
                        -TempDir $paths.StateDir
                    if ($null -ne $lastHealthProbe -and $lastHealthProbe.Ready) {
                        $httpsHealthReady = $true
                        break
                    }
                }
            }
        }

        $svcCheck = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
        $summary.serviceStatus = if ($null -ne $svcCheck) { [string]$svcCheck.Status } else { "MISSING" }
        $summary.httpsListenerActive = $listenerReady
        $summary.httpsHealthVerified = $httpsHealthReady
        $summary.httpsHealthStatusCode = if ($null -ne $lastHealthProbe) { $lastHealthProbe.StatusCode } else { 0 }
        [void]$checkList.Add([ordered]@{ name = "WindowsServiceRunning"; passed = $started; detail = "Status=$($summary.serviceStatus)" })
        [void]$checkList.Add([ordered]@{ name = "HttpsPortListening"; passed = $listenerReady; detail = "Port=$HttpsPort Listening=$listenerReady" })
        [void]$checkList.Add([ordered]@{
            name   = "HttpsHealthEndpointReady"
            passed = $httpsHealthReady
            detail = if ($null -ne $lastHealthProbe) { "HTTP=$($lastHealthProbe.StatusCode) Status=$($lastHealthProbe.StatusField) Err=$($lastHealthProbe.Error)" } else { "NotProbed" }
        })

        if ((-not $started) -or (-not $listenerReady) -or (-not $httpsHealthReady)) {
            try {
                $startupDiag = Get-SamAttServiceStartupDiagnostics -Paths $paths -ServiceName $ServiceName -HttpsPort $HttpsPort -NodeExecutablePath $installedNodeRes.ExecutablePath
                [Console]::Error.WriteLine($startupDiag.FormattedReport)
            } catch {
                [Console]::Error.WriteLine(("STARTUP_DIAGNOSTICS_CAPTURE_ERROR: " + $_.Exception.Message))
            }
        }

        if (-not $started) {
            throw "SERVICE_START_FAILED: Windows Service '$ServiceName' did not reach Running state (Status=$($summary.serviceStatus))."
        }
        if (-not $listenerReady) {
            throw "SERVICE_LISTENER_FAILED: Windows Service '$ServiceName' is running but HTTPS port $HttpsPort is not listening."
        }
        if (-not $httpsHealthReady) {
            $probeErrDetail = if ($null -ne $lastHealthProbe) { "HTTP=$($lastHealthProbe.StatusCode) Status=$($lastHealthProbe.StatusField) Err=$($lastHealthProbe.Error)" } else { "NoResponse" }
            throw "SERVICE_HTTPS_HEALTH_FAILED: Windows Service '$ServiceName' is listening on HTTPS port $HttpsPort but /api/Sam_Att/health did not return HTTP 200 OK ($probeErrDetail)."
        }
        [void]$stepsList.Add("StartAndVerifyWindowsService")

        # Run HealthCheck.ps1 (offline/service/runtime verification)
        $hcScript = Join-Path $paths.ApplicationRoot "HealthCheck.ps1"
        if (Test-Path -LiteralPath $hcScript -PathType Leaf) {
            & $hcScript -ApplicationRoot $paths.ApplicationRoot -ServiceName $ServiceName -HttpsPort $HttpsPort -SkipHttpProbe -Json | Out-Null
            if ($LASTEXITCODE -ne 0) {
                throw "POST_INSTALL_HEALTHCHECK_FAILED: HealthCheck.ps1 returned exit code $LASTEXITCODE."
            }
            [void]$stepsList.Add("PostInstallHealthCheckPassed")
        }
    } else {
        $summary.serviceStatus = "SKIPPED_BY_SWITCH"
        [void]$stepsList.Add("ServiceRegistrationSkippedBySwitch")
    }

    $summary.checks = $checkList
    $summary.stepsCompleted = $stepsList
    $summary.ok = $true

    # Persist truthful install report under State\
    $reportPath = Join-Path $paths.StateDir "last-install-report.json"
    [System.IO.File]::WriteAllText($reportPath, (($summary | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom)

    if ($Json) {
        $summary | ConvertTo-Json -Depth 6
    } else {
        Write-SamAttDeployLog -Message "SAM-DEV V1.4 Install ($InstallMode) completed at $($paths.ApplicationRoot) [SelfContained=$($summary.selfContained) Service=$($summary.serviceStatus)]" -Level "SUCCESS"
    }
} finally {
    if ($null -ne $lockHandle) {
        Release-AtomicLifecycleLock -Path $paths.LifecycleLockPath -LockHandle $lockHandle
    }
    if (-not [string]::IsNullOrWhiteSpace($tempExtractDir) -and (Test-Path -LiteralPath $tempExtractDir)) {
        Remove-Item -LiteralPath $tempExtractDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
