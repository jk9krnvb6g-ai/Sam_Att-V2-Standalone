<#
.SYNOPSIS
    Sam_Att V2 Standalone - SAM-DEV V1.4 Dynamic Application Root & Private Runtime Resolver
.DESCRIPTION
    Provides centralized, drive-agnostic, space-safe path resolution for all SAM-DEV V1.4
    lifecycle scripts (Install.ps1, Configure.ps1, Manage.ps1, Backup.ps1, Restore.ps1,
    Migrate.ps1, HealthCheck.ps1, Uninstall.ps1).
    - Zero hardcoded IP addresses, credentials, or mandatory external drive letters.
    - Supports any target drive/directory including paths with spaces.
    - Enforces path traversal protection and reparse-point/junction/symlink rejection.
    - Resolves Private Node.js Runtime inside <ApplicationRoot>\Runtime\Node prior to system PATH.
    Note: Contains ZERO global PATH mutations or npm package installs.
#>
[CmdletBinding()]
param()

function Assert-SamAttUnifiedNoReparsePoint {
    [CmdletBinding()]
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

function Assert-SamAttUnifiedPathWithinRoot {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$BaseDir,
        [Parameter(Mandatory = $true)][string]$CandidatePath,
        [string]$Label = "TargetPath"
    )
    if ([string]::IsNullOrWhiteSpace($BaseDir) -or [string]::IsNullOrWhiteSpace($CandidatePath)) {
        throw "INVALID_PATH_BOUNDARY: $Label and BaseDir must not be empty."
    }
    $resolvedBase = [System.IO.Path]::GetFullPath($BaseDir).TrimEnd('\', '/')
    $combined = if ([System.IO.Path]::IsPathRooted($CandidatePath)) {
        $CandidatePath
    } else {
        Join-Path $resolvedBase $CandidatePath
    }
    $resolvedCandidate = [System.IO.Path]::GetFullPath($combined)
    if ($resolvedCandidate.Equals($resolvedBase, [System.StringComparison]::OrdinalIgnoreCase)) {
        return $resolvedCandidate
    }
    $prefix = $resolvedBase + [System.IO.Path]::DirectorySeparatorChar
    if (-not $resolvedCandidate.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "PATH_TRAVERSAL_REJECTED: $Label '$CandidatePath' escapes allowed root '$resolvedBase'."
    }
    return $resolvedCandidate
}

function Resolve-SamAttToolkitLayout {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$CallerScriptRoot
    )

    if ([string]::IsNullOrWhiteSpace($CallerScriptRoot)) {
        throw "TOOLKIT_LAYOUT_INVALID: CallerScriptRoot must not be empty."
    }

    $resolved = [System.IO.Path]::GetFullPath($CallerScriptRoot).TrimEnd('\', '/')
    $leaf = Split-Path -Leaf $resolved
    $parent = Split-Path -Parent $resolved
    $parentLeaf = if (-not [string]::IsNullOrWhiteSpace($parent)) { Split-Path -Leaf $parent } else { "" }

    if ($leaf -ieq "migration" -and $parentLeaf -ieq "scripts") {
        $scriptsDir = $parent
        $toolkitRoot = Split-Path -Parent $scriptsDir
        $migrationDir = $resolved
        $layoutType = "ScriptsMigration"
        $hasLocalScriptsDir = $true
    } elseif ($leaf -ieq "scripts") {
        $scriptsDir = $resolved
        $toolkitRoot = $parent
        $migrationDir = Join-Path $scriptsDir "migration"
        $layoutType = "Scripts"
        $hasLocalScriptsDir = $true
    } elseif ($leaf -ieq "worker") {
        $scriptsDir = Join-Path $resolved "scripts"
        $toolkitRoot = $parent
        $migrationDir = $resolved
        $layoutType = "Worker"
        $hasLocalScriptsDir = Test-Path -LiteralPath $scriptsDir -PathType Container
    } else {
        $toolkitRoot = $resolved
        $scriptsDir = Join-Path $resolved "scripts"
        $migCandidate = Join-Path $scriptsDir "migration"
        $migrationDir = if (Test-Path -LiteralPath $migCandidate -PathType Container) { $migCandidate } else { $resolved }
        $layoutType = "Root"
        $hasLocalScriptsDir = Test-Path -LiteralPath $scriptsDir -PathType Container
    }

    return [PSCustomObject]@{
        ToolkitRoot        = $toolkitRoot
        ScriptsDir         = $scriptsDir
        MigrationDir       = $migrationDir
        CallerScriptRoot   = $resolved
        LayoutType         = $layoutType
        HasLocalScriptsDir = $hasLocalScriptsDir
    }
}

function Resolve-SamAttApplicationRoot {
    [CmdletBinding()]
    param(
        [string]$ApplicationRoot = "",
        [string]$CallerScriptRoot = ""
    )

    $candidate = $ApplicationRoot
    if ([string]::IsNullOrWhiteSpace($candidate) -and (-not [string]::IsNullOrWhiteSpace($env:SAM_ATT_ROOT))) {
        $candidate = $env:SAM_ATT_ROOT
    }
    if ([string]::IsNullOrWhiteSpace($candidate) -and (-not [string]::IsNullOrWhiteSpace($CallerScriptRoot))) {
        $resolvedScriptRoot = [System.IO.Path]::GetFullPath($CallerScriptRoot).TrimEnd('\', '/')
        $leafName = Split-Path -Leaf $resolvedScriptRoot
        $parentDir = Split-Path -Parent $resolvedScriptRoot
        $parentLeaf = if (-not [string]::IsNullOrWhiteSpace($parentDir)) { Split-Path -Leaf $parentDir } else { "" }

        if ($leafName -ieq "migration" -and $parentLeaf -ieq "scripts") {
            $candidate = Split-Path -Parent $parentDir
        } elseif ($leafName -ieq "App" -or $leafName -ieq "scripts" -or $leafName -ieq "Tools") {
            if ((Test-Path -LiteralPath (Join-Path $parentDir "application-manifest.json") -PathType Leaf) -or
                (Test-Path -LiteralPath (Join-Path $parentDir "package.json") -PathType Leaf)) {
                $candidate = $parentDir
            } elseif (Test-Path -LiteralPath (Join-Path $resolvedScriptRoot "application-manifest.json") -PathType Leaf) {
                $candidate = $resolvedScriptRoot
            } else {
                $candidate = $parentDir
            }
        } else {
            $candidate = $resolvedScriptRoot
        }
    }
    if ([string]::IsNullOrWhiteSpace($candidate)) {
        throw "APPLICATION_ROOT_UNRESOLVED: Specify -ApplicationRoot, SAM_ATT_ROOT, or -CallerScriptRoot (implicit CWD fallback is forbidden)."
    }

    $fullRoot = [System.IO.Path]::GetFullPath($candidate).TrimEnd('\', '/')
    Assert-SamAttUnifiedNoReparsePoint -TargetPath $fullRoot -FailureCode "SYMLINK_OR_JUNCTION_FORBIDDEN"
    return $fullRoot
}

function Get-SamAttUnifiedPaths {
    [CmdletBinding()]
    param(
        [string]$ApplicationRoot = "",
        [string]$CallerScriptRoot = "",
        [string]$ExternalBackupDestination = ""
    )

    $root = Resolve-SamAttApplicationRoot -ApplicationRoot $ApplicationRoot -CallerScriptRoot $CallerScriptRoot

    $appDir       = Join-Path $root "App"
    $configDir    = Join-Path $root "Config"
    $runtimeDir   = Join-Path $root "Runtime"
    $serviceDir   = Join-Path $root "Service"
    $certsDir     = Join-Path $root "Certs"
    $dataDir      = Join-Path $root "Data"
    $stateDir     = Join-Path $root "State"
    $logsDir      = Join-Path $root "Logs"
    $updateDir    = Join-Path $root "Update"
    $backupsDir   = Join-Path $root "Backups"
    $toolsDir     = Join-Path $root "Tools"
    $docsDir      = Join-Path $root "Docs"

    $resolvedExternalBackup = ""
    if (-not [string]::IsNullOrWhiteSpace($ExternalBackupDestination)) {
        $resolvedExternalBackup = [System.IO.Path]::GetFullPath($ExternalBackupDestination)
        Assert-SamAttUnifiedNoReparsePoint -TargetPath $resolvedExternalBackup -FailureCode "BACKUP_EXTERNAL_SYMLINK_FORBIDDEN"
    }

    return [PSCustomObject]@{
        ArchitectureStandard     = "SAM-DEV V1.4"
        ApplicationRoot          = $root
        AppDir                   = $appDir
        AppFrontendDir           = (Join-Path $appDir "Frontend")
        AppBackendDir            = (Join-Path $appDir "Backend")
        AppDependenciesDir       = (Join-Path $appDir "ApplicationDependencies")
        ConfigDir                = $configDir
        EnvFilePath              = (Join-Path $configDir ".env")
        CentralConfigPath        = (Join-Path $configDir "application.config.json")
        RuntimeDir               = $runtimeDir
        RuntimeNodeDir           = (Join-Path $runtimeDir "Node")
        RuntimeComponentsDir     = (Join-Path $runtimeDir "RequiredRuntimeComponents")
        ServiceDir               = $serviceDir
        ServiceWinSWDir          = (Join-Path $serviceDir "WinSW")
        ServiceConfigDir         = (Join-Path $serviceDir "ServiceConfiguration")
        ServiceXmlPath           = (Join-Path $serviceDir "ServiceConfiguration\SamAttV2Standalone.xml")
        CertsDir                 = $certsDir
        TlsCertPath              = (Join-Path $certsDir "server.crt")
        TlsKeyPath               = (Join-Path $certsDir "server.key")
        BackupKeyPath            = (Join-Path $certsDir "backup-archive.key")
        DataDir                  = $dataDir
        StateDir                 = $stateDir
        AutomationStateDir       = (Join-Path $stateDir "automation")
        LogsDir                  = $logsDir
        UpdateDir                = $updateDir
        UpdateEngineDir          = (Join-Path $updateDir "Engine")
        UpdateDownloadsDir       = (Join-Path $updateDir "Downloads")
        UpdateReleasesDir        = (Join-Path $updateDir "Releases")
        UpdateStagingDir         = (Join-Path $updateDir "Staging")
        UpdateRequestsDir        = (Join-Path $updateDir "Requests")
        UpdatePendingDir         = (Join-Path $updateDir "Requests\pending")
        UpdateProcessingDir      = (Join-Path $updateDir "Requests\processing")
        UpdateProcessedDir       = (Join-Path $updateDir "Requests\processed")
        UpdateRejectedDir        = (Join-Path $updateDir "Requests\rejected")
        UpdateLedgerDir          = (Join-Path $updateDir "Requests\ledger")
        UpdatePolicyDir          = (Join-Path $updateDir "Policy")
        UpdateHistoryDir         = (Join-Path $updateDir "History")
        ApprovedReleasesPath     = (Join-Path $updateDir "Policy\approved-releases.json")
        BackupsDir               = $backupsDir
        BackupsApplicationDir    = (Join-Path $backupsDir "Application")
        BackupsDatabaseDir       = (Join-Path $backupsDir "Database")
        BackupsFullDir           = (Join-Path $backupsDir "Full")
        ExternalBackupDestination = $resolvedExternalBackup
        ToolsDir                 = $toolsDir
        DocsDir                  = $docsDir
        LifecycleLockPath        = (Join-Path $stateDir "lifecycle.lock")
        ManifestPath             = (Join-Path $root "application-manifest.json")
        ReleaseManifestPath      = (Join-Path $appDir "release-manifest.json")
    }
}

function Initialize-SamAttUnifiedDirectoryTree {
    [CmdletBinding(SupportsShouldProcess = $true)]
    param(
        [Parameter(Mandatory = $true)]$Paths,
        [switch]$DryRun
    )

    $allDirs = @(
        $Paths.ApplicationRoot,
        $Paths.AppDir,
        $Paths.AppFrontendDir,
        $Paths.AppBackendDir,
        $Paths.AppDependenciesDir,
        $Paths.ConfigDir,
        $Paths.RuntimeDir,
        $Paths.RuntimeNodeDir,
        $Paths.RuntimeComponentsDir,
        $Paths.ServiceDir,
        $Paths.ServiceWinSWDir,
        $Paths.ServiceConfigDir,
        $Paths.CertsDir,
        $Paths.DataDir,
        $Paths.StateDir,
        $Paths.AutomationStateDir,
        $Paths.LogsDir,
        $Paths.UpdateDir,
        $Paths.UpdateEngineDir,
        $Paths.UpdateDownloadsDir,
        $Paths.UpdateReleasesDir,
        $Paths.UpdateStagingDir,
        $Paths.UpdateRequestsDir,
        $Paths.UpdatePendingDir,
        $Paths.UpdateProcessingDir,
        $Paths.UpdateProcessedDir,
        $Paths.UpdateRejectedDir,
        $Paths.UpdateLedgerDir,
        $Paths.UpdatePolicyDir,
        $Paths.UpdateHistoryDir,
        $Paths.BackupsDir,
        $Paths.BackupsApplicationDir,
        $Paths.BackupsDatabaseDir,
        $Paths.BackupsFullDir,
        $Paths.ToolsDir,
        $Paths.DocsDir
    )

    $createdDirs = New-Object System.Collections.Generic.List[string]
    foreach ($dir in $allDirs) {
        Assert-SamAttUnifiedNoReparsePoint -TargetPath $dir -FailureCode "SYMLINK_OR_JUNCTION_FORBIDDEN"
        if (-not (Test-Path -LiteralPath $dir)) {
            if (-not $DryRun -and -not $WhatIfPreference) {
                New-Item -ItemType Directory -Path $dir -Force | Out-Null
            }
            [void]$createdDirs.Add($dir)
        }
    }
    return $createdDirs
}

function Get-SamAttRuntimeConstants {
    [CmdletBinding()]
    param()
    return [PSCustomObject]@{
        TargetNodeVersion      = "v26.13.1"
        TargetNodeVersionPlain = "26.13.1"
        TargetNodeArch         = "x64"
        NodeZipFileName        = "node-v26.13.1-win-x64.zip"
        NodeDownloadUrl        = "https://nodejs.org/dist/v26.13.1/node-v26.13.1-win-x64.zip"
        NodeShasumsUrl         = "https://nodejs.org/dist/v26.13.1/SHASUMS256.txt"
        WinSWVersion           = "v2.12.0"
        WinSWFileName          = "WinSW-x64.exe"
        WinSWDownloadUrl       = "https://github.com/winsw/winsw/releases/download/v2.12.0/WinSW-x64.exe"
        WinSWExpectedSha256    = "05b82d46ad331cc16bdc00de5c6332c1ef818df8ceefcd49c726553209b3a0da"
    }
}

function Test-SamAttPathOverlap {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$SourcePath,
        [Parameter(Mandatory = $true)][string]$DestinationPath
    )
    $srcFull = [System.IO.Path]::GetFullPath($SourcePath).TrimEnd('\', '/')
    $dstFull = [System.IO.Path]::GetFullPath($DestinationPath).TrimEnd('\', '/')
    $sep = [System.IO.Path]::DirectorySeparatorChar

    $relation = "Disjoint"
    $isUnsafe = $false
    if ($srcFull.Equals($dstFull, [System.StringComparison]::OrdinalIgnoreCase)) {
        $relation = "Identical"
        $isUnsafe = $true
    } elseif ($dstFull.StartsWith(($srcFull + $sep), [System.StringComparison]::OrdinalIgnoreCase)) {
        $relation = "DestInsideSource"
        $isUnsafe = $true
    } elseif ($srcFull.StartsWith(($dstFull + $sep), [System.StringComparison]::OrdinalIgnoreCase)) {
        $relation = "SourceInsideDest"
        $isUnsafe = $true
    }

    return [PSCustomObject]@{
        SourcePath      = $srcFull
        DestinationPath = $dstFull
        Relation        = $relation
        IsIdentical     = ($relation -eq "Identical")
        IsNested        = ($relation -eq "DestInsideSource" -or $relation -eq "SourceInsideDest")
        IsUnsafe        = $isUnsafe
    }
}

function Test-SamAttFreeDiskSpace {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$TargetPath,
        [Parameter(Mandatory = $true)][Int64]$RequiredBytes
    )
    $resolved = [System.IO.Path]::GetFullPath($TargetPath)
    $rootDrive = [System.IO.Path]::GetPathRoot($resolved)
    if ([string]::IsNullOrWhiteSpace($rootDrive)) {
        throw "DISK_SPACE_CHECK_FAILED: Could not determine drive root for '$TargetPath'."
    }
    $driveInfo = New-Object System.IO.DriveInfo($rootDrive)
    if (-not $driveInfo.IsReady) {
        throw "DISK_DRIVE_NOT_READY: Drive '$rootDrive' is not ready."
    }
    $avail = [Int64]$driveInfo.AvailableFreeSpace
    return [PSCustomObject]@{
        Ok             = ($avail -ge $RequiredBytes)
        DriveName      = $driveInfo.Name
        AvailableBytes = $avail
        RequiredBytes  = $RequiredBytes
        AvailableGB    = [Math]::Round($avail / 1GB, 2)
        RequiredGB     = [Math]::Round($RequiredBytes / 1GB, 2)
    }
}

function Get-SamAttDirectorySizeBytes {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$DirectoryPath,
        [string[]]$ExcludeDirNames = @()
    )
    if (-not (Test-Path -LiteralPath $DirectoryPath -PathType Container)) {
        return [Int64]0
    }
    $total = [Int64]0
    $files = Get-ChildItem -LiteralPath $DirectoryPath -Recurse -File -ErrorAction SilentlyContinue
    foreach ($f in $files) {
        $skip = $false
        foreach ($ex in $ExcludeDirNames) {
            if ($f.FullName.IndexOf(("\$ex\"), [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
                $skip = $true
                break
            }
        }
        if (-not $skip) {
            $total += [Int64]$f.Length
        }
    }
    return $total
}

function Assert-SamAttZipEntriesSafe {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$ZipPath,
        [int]$MaxEntries = 50000,
        [Int64]$MaxTotalUncompressedBytes = 1073741824,
        [string]$FailureCode = "ZIP_SECURITY_VIOLATION"
    )
    if (-not (Test-Path -LiteralPath $ZipPath -PathType Leaf)) {
        throw "${FailureCode}: ZIP archive not found at '$ZipPath'."
    }
    Assert-SamAttUnifiedNoReparsePoint -TargetPath $ZipPath -FailureCode $FailureCode
    Add-Type -AssemblyName System.IO.Compression.FileSystem

    $reservedNames = @(
        "CON", "PRN", "AUX", "NUL",
        "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
        "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"
    )

    $archive = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
    try {
        $entryCount = $archive.Entries.Count
        if ($entryCount -le 0) {
            throw "${FailureCode}: Archive '$ZipPath' contains zero entries."
        }
        if ($entryCount -gt $MaxEntries) {
            throw "${FailureCode}: Archive entry count ($entryCount) exceeds maximum allowed ($MaxEntries)."
        }

        $seenLower = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
        $totalUncompressed = [Int64]0

        foreach ($entry in $archive.Entries) {
            $rawName = [string]$entry.FullName
            if ($rawName.IndexOf([char]0) -ge 0) {
                throw "${FailureCode}: Archive entry contains NUL byte."
            }
            $norm = $rawName.Replace('\', '/')
            if ($norm.StartsWith("/") -or $norm -match '^[A-Za-z]:') {
                throw "${FailureCode}: Absolute or drive-qualified ZIP entry rejected: '$rawName'."
            }
            $trimmed = $norm.TrimEnd('/')
            if ([string]::IsNullOrWhiteSpace($trimmed)) {
                continue
            }
            $segments = $trimmed.Split('/')
            foreach ($seg in $segments) {
                if ($seg -eq ".." -or $seg -eq "." -or [string]::IsNullOrWhiteSpace($seg)) {
                    throw "${FailureCode}: Traversal or invalid segment in ZIP entry: '$rawName'."
                }
                if ($seg.EndsWith(" ") -or $seg.EndsWith(".")) {
                    throw "${FailureCode}: Trailing space or dot in ZIP entry rejected: '$rawName'."
                }
                $baseSeg = $seg.Split('.')[0].ToUpperInvariant()
                if ($reservedNames -contains $baseSeg) {
                    throw "${FailureCode}: Windows reserved device name in ZIP entry rejected: '$rawName'."
                }
            }

            $isDirEntry = $rawName.EndsWith("/") -or $rawName.EndsWith("\")
            if (-not $isDirEntry) {
                if (-not $seenLower.Add($trimmed)) {
                    throw "${FailureCode}: Duplicate or case-colliding ZIP entry rejected: '$rawName'."
                }
                $totalUncompressed += [Int64]$entry.Length
                if ($totalUncompressed -gt $MaxTotalUncompressedBytes) {
                    throw "${FailureCode}: Archive uncompressed size exceeds maximum allowed ($MaxTotalUncompressedBytes bytes)."
                }
            }

            # Reject POSIX symlink entries (S_IFLNK = 0120000 = 0xA000 in upper 16 bits of ExternalAttributes)
            $extAttrProp = $entry.PSObject.Properties["ExternalAttributes"]
            if ($null -ne $extAttrProp) {
                $extAttr = [int]$extAttrProp.Value
                $unixMode = ($extAttr -shr 16) -band 0xF000
                if ($unixMode -eq 0xA000) {
                    throw "${FailureCode}: Symlink entry inside ZIP archive rejected: '$rawName'."
                }
            }
        }

        return [PSCustomObject]@{
            Valid                   = $true
            EntryCount              = $entryCount
            FileCount               = $seenLower.Count
            TotalUncompressedBytes  = $totalUncompressed
        }
    } finally {
        $archive.Dispose()
    }
}

function Set-SamAttScopedSecurityAcls {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]$Paths,
        [string]$ServiceAccount = "NT AUTHORITY\NetworkService",
        [switch]$IncludeCurrentUser,
        [switch]$DryRun
    )

    $rootFull = [System.IO.Path]::GetFullPath($Paths.ApplicationRoot).TrimEnd('\', '/')
    $driveRoot = [System.IO.Path]::GetPathRoot($rootFull).TrimEnd('\', '/')
    if ($rootFull.Equals($driveRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "ACL_DRIVE_ROOT_FORBIDDEN: Refusing to apply ACL changes to drive root '$rootFull'."
    }

    $currentSid = ""
    if ($IncludeCurrentUser) {
        $currentSid = "*" + [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    }

    $readOnlyZones = @(
        $Paths.AppDir,
        $Paths.RuntimeDir,
        $Paths.ServiceDir,
        $Paths.UpdateEngineDir,
        $Paths.UpdatePolicyDir
    )
    $secretZones = @(
        $Paths.ConfigDir,
        $Paths.CertsDir
    )
    $writableZones = @(
        $Paths.LogsDir,
        $Paths.StateDir,
        $Paths.DataDir,
        $Paths.BackupsDir,
        $Paths.UpdateDownloadsDir,
        $Paths.UpdateReleasesDir,
        $Paths.UpdateStagingDir,
        $Paths.UpdateRequestsDir,
        $Paths.UpdateHistoryDir
    )

    $applied = New-Object System.Collections.Generic.List[string]
    if ($DryRun) {
        return [PSCustomObject]@{
            Applied        = $false
            DryRun         = $true
            ServiceAccount = $ServiceAccount
            ReadOnlyZones  = $readOnlyZones
            SecretZones    = $secretZones
            WritableZones  = $writableZones
        }
    }

    $icaclsExe = Join-Path $env:SystemRoot "System32\icacls.exe"
    if (-not (Test-Path -LiteralPath $icaclsExe -PathType Leaf)) {
        $icaclsExe = "icacls.exe"
    }

    foreach ($zone in $readOnlyZones) {
        if (-not (Test-Path -LiteralPath $zone -PathType Container)) { continue }
        Assert-SamAttUnifiedNoReparsePoint -TargetPath $zone -FailureCode "ACL_SYMLINK_FORBIDDEN"
        $argsList = @($zone, "/inheritance:r", "/grant:r", "SYSTEM:(OI)(CI)F", "/grant:r", "Administrators:(OI)(CI)F", "/grant:r", "${ServiceAccount}:(OI)(CI)RX")
        if (-not [string]::IsNullOrWhiteSpace($currentSid)) {
            $argsList += @("/grant:r", "${currentSid}:(OI)(CI)F")
        }
        $output = & $icaclsExe @argsList 2>&1
        if ($LASTEXITCODE -ne 0) {
            throw "ACL_APPLY_FAILED: icacls failed on read-only zone '$zone' (Exit=$LASTEXITCODE): $($output -join ' ')"
        }
        [void]$applied.Add("RO:$zone")
    }

    foreach ($zone in $secretZones) {
        if (-not (Test-Path -LiteralPath $zone -PathType Container)) { continue }
        Assert-SamAttUnifiedNoReparsePoint -TargetPath $zone -FailureCode "ACL_SYMLINK_FORBIDDEN"
        $argsList = @($zone, "/inheritance:r", "/grant:r", "SYSTEM:(OI)(CI)F", "/grant:r", "Administrators:(OI)(CI)F", "/grant:r", "${ServiceAccount}:(OI)(CI)R")
        if (-not [string]::IsNullOrWhiteSpace($currentSid)) {
            $argsList += @("/grant:r", "${currentSid}:(OI)(CI)F")
        }
        $output = & $icaclsExe @argsList 2>&1
        if ($LASTEXITCODE -ne 0) {
            throw "ACL_APPLY_FAILED: icacls failed on secret zone '$zone' (Exit=$LASTEXITCODE): $($output -join ' ')"
        }
        [void]$applied.Add("SECRET:$zone")
    }

    foreach ($zone in $writableZones) {
        if (-not (Test-Path -LiteralPath $zone -PathType Container)) { continue }
        Assert-SamAttUnifiedNoReparsePoint -TargetPath $zone -FailureCode "ACL_SYMLINK_FORBIDDEN"
        $argsList = @($zone, "/inheritance:r", "/grant:r", "SYSTEM:(OI)(CI)F", "/grant:r", "Administrators:(OI)(CI)F", "/grant:r", "${ServiceAccount}:(OI)(CI)M")
        if (-not [string]::IsNullOrWhiteSpace($currentSid)) {
            $argsList += @("/grant:r", "${currentSid}:(OI)(CI)F")
        }
        $output = & $icaclsExe @argsList 2>&1
        if ($LASTEXITCODE -ne 0) {
            throw "ACL_APPLY_FAILED: icacls failed on writable zone '$zone' (Exit=$LASTEXITCODE): $($output -join ' ')"
        }
        [void]$applied.Add("RW:$zone")
    }

    return [PSCustomObject]@{
        Applied        = $true
        DryRun         = $false
        ServiceAccount = $ServiceAccount
        AppliedZones   = $applied.ToArray()
    }
}

function Set-SamAttWinSWServiceFiles {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]$Paths,
        [Parameter(Mandatory = $true)][string]$TemplateXmlPath,
        [Parameter(Mandatory = $true)][string]$ServiceName,
        [Parameter(Mandatory = $true)][string]$NodeExecutablePath,
        [Parameter(Mandatory = $true)][int]$HttpsPort,
        [string]$DbEngine = "",
        [string]$ScannerAutoSchedulerEnabled = "false",
        [string]$ServiceAccountDomain = "NT AUTHORITY",
        [string]$ServiceAccountUser = "NetworkService"
    )

    if (-not (Test-Path -LiteralPath $TemplateXmlPath -PathType Leaf)) {
        throw "WINSW_TEMPLATE_MISSING: Service XML template not found at '$TemplateXmlPath'."
    }
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $rawXml = [System.IO.File]::ReadAllText($TemplateXmlPath, $utf8NoBom)
    $renderedXml = $rawXml.Replace("{{SERVICE_ID}}", $ServiceName).Replace("{{APPLICATION_ROOT}}", $Paths.ApplicationRoot).Replace("{{NODE_EXECUTABLE}}", $NodeExecutablePath).Replace("{{HTTPS_PORT}}", [string]$HttpsPort).Replace("{{SCANNER_AUTO_SCHEDULER_ENABLED}}", $ScannerAutoSchedulerEnabled)

    if (-not [string]::IsNullOrWhiteSpace($DbEngine)) {
        $renderedXml = $renderedXml.Replace('<env name="SAM_ATT_DB_ENGINE" value="mysql" />', ('<env name="SAM_ATT_DB_ENGINE" value="' + $DbEngine + '" />'))
    }
    if (-not [string]::IsNullOrWhiteSpace($ServiceAccountDomain) -and -not [string]::IsNullOrWhiteSpace($ServiceAccountUser)) {
        $renderedXml = $renderedXml.Replace("<domain>NT AUTHORITY</domain>", ("<domain>" + $ServiceAccountDomain + "</domain>"))
        $renderedXml = $renderedXml.Replace("<user>NetworkService</user>", ("<user>" + $ServiceAccountUser + "</user>"))
    }

    if (-not (Test-Path -LiteralPath $Paths.ServiceConfigDir)) {
        New-Item -ItemType Directory -Path $Paths.ServiceConfigDir -Force | Out-Null
    }
    if (-not (Test-Path -LiteralPath $Paths.ServiceWinSWDir)) {
        New-Item -ItemType Directory -Path $Paths.ServiceWinSWDir -Force | Out-Null
    }

    $canonicalXmlPath = Join-Path $Paths.ServiceConfigDir ($ServiceName + ".xml")
    $winswXmlPath = Join-Path $Paths.ServiceWinSWDir ($ServiceName + ".xml")
    [System.IO.File]::WriteAllText($canonicalXmlPath, $renderedXml, $utf8NoBom)
    if ($canonicalXmlPath -ne $Paths.ServiceXmlPath) {
        [System.IO.File]::WriteAllText($Paths.ServiceXmlPath, $renderedXml, $utf8NoBom)
    }
    [System.IO.File]::WriteAllText($winswXmlPath, $renderedXml, $utf8NoBom)

    # Locate WinSW executable inside Service\WinSW and ensure <ServiceName>.exe matches <ServiceName>.xml
    $targetWinSWExe = Join-Path $Paths.ServiceWinSWDir ($ServiceName + ".exe")
    $sourceWinSWCandidates = @(
        $targetWinSWExe,
        (Join-Path $Paths.ServiceWinSWDir "SamAttV2Standalone.exe"),
        (Join-Path $Paths.ServiceWinSWDir "WinSW.exe"),
        (Join-Path $Paths.ServiceWinSWDir "WinSW-x64.exe")
    )
    $foundWinSW = ""
    foreach ($cand in $sourceWinSWCandidates) {
        if (Test-Path -LiteralPath $cand -PathType Leaf) {
            $foundWinSW = $cand
            break
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($foundWinSW) -and (-not $foundWinSW.Equals($targetWinSWExe, [System.StringComparison]::OrdinalIgnoreCase))) {
        Copy-Item -LiteralPath $foundWinSW -Destination $targetWinSWExe -Force
    }

    return [PSCustomObject]@{
        ServiceName      = $ServiceName
        CanonicalXmlPath = $canonicalXmlPath
        WinSWXmlPath     = $winswXmlPath
        WinSWExePath     = if (Test-Path -LiteralPath $targetWinSWExe -PathType Leaf) { $targetWinSWExe } else { "" }
        WinSWExePresent  = (Test-Path -LiteralPath $targetWinSWExe -PathType Leaf)
    }
}

function Resolve-SamAttPreferredNodeRuntime {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]$Paths,
        [string]$ExplicitNodeExe = "",
        [switch]$RequirePrivateRuntime,
        [switch]$AllowLegacySystemRuntime,
        [string]$ExpectedArch = "x64",
        [switch]$VerifyManifest
    )

    $privateNodeExe = Join-Path $Paths.RuntimeNodeDir "node.exe"
    $runtimeManifestPath = Join-Path $Paths.RuntimeNodeDir "runtime-manifest.json"

    $candidates = New-Object System.Collections.Generic.List[string]
    if (-not [string]::IsNullOrWhiteSpace($ExplicitNodeExe)) {
        [void]$candidates.Add($ExplicitNodeExe)
    }
    if (-not [string]::IsNullOrWhiteSpace($env:SAM_ATT_RUNTIME_NODE_PATH)) {
        [void]$candidates.Add($env:SAM_ATT_RUNTIME_NODE_PATH)
    }
    [void]$candidates.Add($privateNodeExe)

    $allowSystemFallback = (-not $RequirePrivateRuntime) -or $AllowLegacySystemRuntime
    if ($allowSystemFallback) {
        $pathCmd = Get-Command node -ErrorAction SilentlyContinue
        if ($null -ne $pathCmd -and -not [string]::IsNullOrWhiteSpace($pathCmd.Source)) {
            [void]$candidates.Add($pathCmd.Source)
        }
        [void]$candidates.Add("C:\Program Files\nodejs\node.exe")
        [void]$candidates.Add("D:\Program Files\nodejs\node.exe")
    }

    $lastFailureReason = "RUNTIME_NOT_FOUND"
    foreach ($cand in $candidates) {
        if ([string]::IsNullOrWhiteSpace($cand) -or (-not (Test-Path -LiteralPath $cand -PathType Leaf))) {
            continue
        }
        $fullCand = [System.IO.Path]::GetFullPath($cand)
        $isPrivate = $fullCand.StartsWith(([System.IO.Path]::GetFullPath($Paths.RuntimeNodeDir).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar), [System.StringComparison]::OrdinalIgnoreCase)

        if ($RequirePrivateRuntime -and (-not $AllowLegacySystemRuntime) -and (-not $isPrivate)) {
            $lastFailureReason = "NON_PRIVATE_RUNTIME_REJECTED"
            continue
        }

        # Verify runtime-manifest.json SHA-256 for private runtime when present or strictly required
        $manifestVerified = $false
        if ($isPrivate) {
            if (Test-Path -LiteralPath $runtimeManifestPath -PathType Leaf) {
                try {
                    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
                    $rmObj = [System.IO.File]::ReadAllText($runtimeManifestPath, $utf8NoBom) | ConvertFrom-Json
                    $expectedNodeHash = [string]$rmObj.nodeExeSha256
                    if ([string]::IsNullOrWhiteSpace($expectedNodeHash)) {
                        $lastFailureReason = "RUNTIME_MANIFEST_INVALID"
                        continue
                    }
                    $actualNodeHash = (Get-FileHash -LiteralPath $fullCand -Algorithm SHA256).Hash.ToLowerInvariant()
                    if ($actualNodeHash -ne $expectedNodeHash.ToLowerInvariant()) {
                        $lastFailureReason = "PRIVATE_RUNTIME_HASH_MISMATCH"
                        continue
                    }
                    $manifestVerified = $true
                } catch {
                    $lastFailureReason = "RUNTIME_MANIFEST_PARSE_FAILED"
                    continue
                }
            } elseif ($VerifyManifest) {
                $lastFailureReason = "RUNTIME_MANIFEST_MISSING"
                continue
            }
        }

        try {
            $probeRaw = & $fullCand -p "process.version + '|' + process.arch" 2>$null
            $probeExit = $LASTEXITCODE
            if ($probeExit -ne 0) {
                $lastFailureReason = "RUNTIME_EXEC_FAILED"
                continue
            }
            $probeText = ([string]($probeRaw | Select-Object -Last 1)).Trim()
            $parts = $probeText.Split('|')
            $verClean = $parts[0].Trim().TrimStart('v', 'V')
            $archClean = if ($parts.Length -ge 2) { $parts[1].Trim().ToLowerInvariant() } else { "" }

            if (-not [string]::IsNullOrWhiteSpace($ExpectedArch) -and (-not [string]::IsNullOrWhiteSpace($archClean))) {
                if ($archClean -ne $ExpectedArch.ToLowerInvariant()) {
                    $lastFailureReason = "RUNTIME_ARCH_MISMATCH: expected=$ExpectedArch actual=$archClean"
                    continue
                }
            }

            $major = 0
            if ([int]::TryParse(($verClean.Split('.')[0]), [ref]$major)) {
                if ($major -ge 22 -and $major -lt 27) {
                    $complianceMode = if ($isPrivate) { "SELF_CONTAINED_PRIVATE_RUNTIME" } else { "LEGACY_SYSTEM_RUNTIME_COMPATIBILITY" }
                    return [PSCustomObject]@{
                        Found            = $true
                        ExecutablePath   = $fullCand
                        Version          = "v$verClean"
                        Architecture     = $archClean
                        IsPrivate        = $isPrivate
                        SelfContained    = $isPrivate
                        ManifestVerified = $manifestVerified
                        ComplianceMode   = $complianceMode
                        FailureReason    = ""
                    }
                } else {
                    $lastFailureReason = "RUNTIME_VERSION_UNSUPPORTED: v$verClean"
                }
            }
        } catch {
            $lastFailureReason = "RUNTIME_PROBE_EXCEPTION: $($_.Exception.Message)"
        }
    }

    return [PSCustomObject]@{
        Found            = $false
        ExecutablePath   = ""
        Version          = ""
        Architecture     = ""
        IsPrivate        = $false
        SelfContained    = $false
        ManifestVerified = $false
        ComplianceMode   = "UNAVAILABLE"
        FailureReason    = $lastFailureReason
    }
}

function ConvertFrom-SamAttDotEnvSafe {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$EnvFilePath)

    $map = @{}
    if (-not (Test-Path -LiteralPath $EnvFilePath -PathType Leaf)) {
        return $map
    }
    Assert-SamAttUnifiedNoReparsePoint -TargetPath $EnvFilePath -FailureCode "ENV_SYMLINK_FORBIDDEN"
    $lines = [System.IO.File]::ReadAllLines($EnvFilePath, [System.Text.Encoding]::UTF8)
    foreach ($rawLine in $lines) {
        $line = $rawLine.Trim()
        if ([string]::IsNullOrWhiteSpace($line) -or $line.StartsWith("#")) { continue }
        $idx = $line.IndexOf('=')
        if ($idx -le 0) { continue }
        $key = $line.Substring(0, $idx).Trim()
        $val = $line.Substring($idx + 1).Trim()
        if (($val.StartsWith('"') -and $val.EndsWith('"') -and $val.Length -ge 2) -or
            ($val.StartsWith("'") -and $val.EndsWith("'") -and $val.Length -ge 2)) {
            $val = $val.Substring(1, $val.Length - 2)
        }
        $map[$key] = $val
    }
    return $map
}
