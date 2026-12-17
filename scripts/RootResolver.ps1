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
    } elseif ($leaf -ieq "Engine" -and $parentLeaf -ieq "Update") {
        $scriptsDir = Join-Path $resolved "scripts"
        $toolkitRoot = Split-Path -Parent $parent
        $migrationDir = $resolved
        $layoutType = "UpdateEngine"
        $hasLocalScriptsDir = Test-Path -LiteralPath $scriptsDir -PathType Container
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
        } elseif ($leafName -ieq "Engine" -and $parentLeaf -ieq "Update") {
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
        UpdateWorkerScriptPath   = (Join-Path $updateDir "Engine\UpdateWorker.ps1")
        UpdateWorkerVerifierDir  = (Join-Path $updateDir "Engine\verifier")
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
        UpdateStateDir           = (Join-Path $updateDir "state")
        UpdateDeployJobsDir      = (Join-Path $updateDir "state\deploy_jobs")
        UpdateWebSubmissionsDir  = (Join-Path $updateDir "state\web_submissions")
        WorkerHeartbeatPath      = (Join-Path $stateDir "worker_heartbeat.json")
        UpdateWorkerHeartbeatPath = (Join-Path $updateDir "state\worker_heartbeat.json")
        WorkerRegistrationPath   = (Join-Path $stateDir "worker-registration.json")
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
        $Paths.UpdateStateDir,
        $Paths.UpdateDeployJobsDir,
        $Paths.UpdateWebSubmissionsDir,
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

function Resolve-SamAttAclPrincipalSid {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$AccountName,
        [string]$FailureCode = "ACL_IDENTITY_UNRESOLVED"
    )

    if ([string]::IsNullOrWhiteSpace($AccountName)) {
        throw "${FailureCode}: Windows security principal name cannot be empty."
    }

    $trimmed = $AccountName.Trim()
    $rawSidCandidate = if ($trimmed.StartsWith("*")) { $trimmed.Substring(1).Trim() } else { $trimmed }

    if ($rawSidCandidate -match '^S-1-[0-9]+(?:-[0-9]+)+$') {
        try {
            $sidObj = New-Object System.Security.Principal.SecurityIdentifier($rawSidCandidate)
        } catch {
            throw "${FailureCode}: Invalid Windows security identifier '$trimmed': $($_.Exception.Message)"
        }
        $sidVal = $sidObj.Value.ToUpperInvariant()
        $role = "CustomSid"
        $winswMode = "Account"
        $winswDomain = ""
        $winswUser = ""
        switch ($sidVal) {
            "S-1-5-18" {
                $role = "LocalSystem"
                $winswMode = "LocalSystem"
            }
            "S-1-5-19" {
                $role = "LocalService"
                $winswDomain = "NT AUTHORITY"
                $winswUser = "LocalService"
            }
            "S-1-5-20" {
                $role = "NetworkService"
                $winswDomain = "NT AUTHORITY"
                $winswUser = "NetworkService"
            }
            "S-1-5-32-544" {
                $role = "Administrators"
                $winswDomain = "BUILTIN"
                $winswUser = "Administrators"
            }
        }
        return [PSCustomObject]@{
            OriginalAccount    = $trimmed
            SidValue           = $sidVal
            IcaclsSid          = ("*" + $sidVal)
            SecurityIdentifier = $sidObj
            WellKnownRole      = $role
            WinSWMode          = $winswMode
            WinSWDomain        = $winswDomain
            WinSWUser          = $winswUser
            ResolutionSource   = "CanonicalSid"
        }
    }

    $wellKnownSpec = $null
    if ($trimmed -match '^(?i)(?:NT AUTHORITY\\)?(?:SYSTEM|LocalSystem|Local System)$') {
        $wellKnownSpec = @{
            Sid         = "S-1-5-18"
            Role        = "LocalSystem"
            WinSWMode   = "LocalSystem"
            WinSWDomain = ""
            WinSWUser   = ""
        }
    } elseif ($trimmed -match '^(?i)(?:NT AUTHORITY\\)?(?:LocalService|Local Service)$') {
        $wellKnownSpec = @{
            Sid         = "S-1-5-19"
            Role        = "LocalService"
            WinSWMode   = "Account"
            WinSWDomain = "NT AUTHORITY"
            WinSWUser   = "LocalService"
        }
    } elseif ($trimmed -match '^(?i)(?:NT AUTHORITY\\)?(?:NetworkService|Network Service)$') {
        $wellKnownSpec = @{
            Sid         = "S-1-5-20"
            Role        = "NetworkService"
            WinSWMode   = "Account"
            WinSWDomain = "NT AUTHORITY"
            WinSWUser   = "NetworkService"
        }
    } elseif ($trimmed -match '^(?i)(?:BUILTIN\\)?Administrators$') {
        $wellKnownSpec = @{
            Sid         = "S-1-5-32-544"
            Role        = "Administrators"
            WinSWMode   = "Account"
            WinSWDomain = "BUILTIN"
            WinSWUser   = "Administrators"
        }
    }

    if ($null -ne $wellKnownSpec) {
        $sidObj = New-Object System.Security.Principal.SecurityIdentifier($wellKnownSpec.Sid)
        $sidVal = $sidObj.Value.ToUpperInvariant()
        return [PSCustomObject]@{
            OriginalAccount    = $trimmed
            SidValue           = $sidVal
            IcaclsSid          = ("*" + $sidVal)
            SecurityIdentifier = $sidObj
            WellKnownRole      = $wellKnownSpec.Role
            WinSWMode          = $wellKnownSpec.WinSWMode
            WinSWDomain        = $wellKnownSpec.WinSWDomain
            WinSWUser          = $wellKnownSpec.WinSWUser
            ResolutionSource   = "WellKnownServiceIdentity"
        }
    }

    # Resolve any other supported Windows identity via Security API (fail closed if unresolved)
    $candidateNtName = $trimmed
    if ($candidateNtName -match '^\.\\(.+)$' -and -not [string]::IsNullOrWhiteSpace($env:COMPUTERNAME)) {
        $candidateNtName = "$($env:COMPUTERNAME)\$($Matches[1])"
    }

    try {
        $ntAccount = New-Object System.Security.Principal.NTAccount($candidateNtName)
        $sidObj = $ntAccount.Translate([System.Security.Principal.SecurityIdentifier])
    } catch {
        throw "${FailureCode}: Cannot resolve Windows principal '$trimmed' to a canonical SecurityIdentifier: $($_.Exception.Message)"
    }

    if ($null -eq $sidObj -or [string]::IsNullOrWhiteSpace($sidObj.Value) -or ($sidObj.Value -notmatch '^S-1-[0-9]+(?:-[0-9]+)+$')) {
        throw "${FailureCode}: Security API returned invalid SID for principal '$trimmed'."
    }

    $sidVal = $sidObj.Value.ToUpperInvariant()
    $winswDomain = ""
    $winswUser = $trimmed
    if ($trimmed -match '^([^\\]+)\\(.+)$') {
        $winswDomain = $Matches[1]
        $winswUser = $Matches[2]
    }
    $winswMode = if ($sidVal -eq "S-1-5-18") { "LocalSystem" } else { "Account" }

    return [PSCustomObject]@{
        OriginalAccount    = $trimmed
        SidValue           = $sidVal
        IcaclsSid          = ("*" + $sidVal)
        SecurityIdentifier = $sidObj
        WellKnownRole      = "CustomAccount"
        WinSWMode          = $winswMode
        WinSWDomain        = $winswDomain
        WinSWUser          = $winswUser
        ResolutionSource   = "WindowsSecurityApi"
    }
}

function Merge-SamAttAclSidGrants {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][object[]]$Grants
    )

    $rankMap = @{
        "R"    = 10
        "RX"   = 20
        "RX,W" = 25
        "M"    = 30
        "F"    = 40
    }

    $orderedSids = New-Object System.Collections.Generic.List[string]
    $bestBySid = @{}

    foreach ($grant in $Grants) {
        if ($null -eq $grant) { continue }
        $rawSid = ([string]$grant.Sid).Trim()
        if ($rawSid.StartsWith("*")) { $rawSid = $rawSid.Substring(1).Trim() }
        $sidKey = $rawSid.ToUpperInvariant()
        if ($sidKey -notmatch '^S-1-[0-9]+(?:-[0-9]+)+$') {
            throw "ACL_INVALID_SID_GRANT: Refusing to apply non-canonical SID grant '$rawSid'."
        }
        $right = ([string]$grant.Right).Trim().ToUpperInvariant()
        if (-not $rankMap.ContainsKey($right)) {
            throw "ACL_INVALID_RIGHT: Unsupported ACL permission token '$right' for SID '$sidKey'."
        }

        if (-not $bestBySid.ContainsKey($sidKey)) {
            [void]$orderedSids.Add($sidKey)
            $bestBySid[$sidKey] = $right
        } else {
            $existingRight = $bestBySid[$sidKey]
            if ($rankMap[$right] -gt $rankMap[$existingRight]) {
                $bestBySid[$sidKey] = $right
            }
        }
    }

    $result = New-Object System.Collections.Generic.List[object]
    foreach ($sidKey in $orderedSids) {
        [void]$result.Add([PSCustomObject]@{
            Sid       = $sidKey
            IcaclsSid = ("*" + $sidKey)
            Right     = $bestBySid[$sidKey]
        })
    }
    return $result.ToArray()
}

function Invoke-SamAttIcaclsSafe {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$TargetPath,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [string]$FailureCode = "ACL_APPLY_FAILED"
    )

    $icaclsExe = ""
    if (-not [string]::IsNullOrWhiteSpace($env:SystemRoot)) {
        $sysIcacls = Join-Path $env:SystemRoot "System32\icacls.exe"
        if (Test-Path -LiteralPath $sysIcacls -PathType Leaf) {
            $icaclsExe = $sysIcacls
        }
    }
    if ([string]::IsNullOrWhiteSpace($icaclsExe)) {
        $cmdInfo = Get-Command icacls.exe -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -ne $cmdInfo -and -not [string]::IsNullOrWhiteSpace($cmdInfo.Source)) {
            $icaclsExe = $cmdInfo.Source
        } else {
            throw "${FailureCode}: icacls.exe not found on this Windows host."
        }
    }

    $workDir = if (-not [string]::IsNullOrWhiteSpace($env:SystemRoot) -and (Test-Path -LiteralPath $env:SystemRoot -PathType Container)) {
        $env:SystemRoot
    } else {
        $PWD.Path
    }

    $fullArgs = @($TargetPath) + @($Arguments)

    # Execute icacls.exe via ProcessStartInfo with async stdout/stderr/exit-code capture (no PowerShell stream merge)
    $argParts = New-Object System.Collections.Generic.List[string]
    foreach ($arg in $fullArgs) {
        $s = [string]$arg
        if ($s.Length -eq 0) {
            [void]$argParts.Add('""')
        } elseif ($s -notmatch '[\s"]') {
            [void]$argParts.Add($s)
        } else {
            $escaped = $s.Replace('"', '\"')
            if ($escaped.EndsWith('\')) { $escaped = $escaped + '\' }
            [void]$argParts.Add('"' + $escaped + '"')
        }
    }

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $icaclsExe
    $psi.Arguments = ($argParts -join ' ')
    $psi.WorkingDirectory = $workDir
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    if (-not $proc.Start()) {
        throw "${FailureCode}: Failed to start icacls.exe for '$TargetPath'."
    }
    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()
    $proc.WaitForExit()
    $stdoutText = $stdoutTask.GetAwaiter().GetResult()
    $stderrText = $stderrTask.GetAwaiter().GetResult()
    $exitCode = $proc.ExitCode
    $proc.Dispose()
    $global:LASTEXITCODE = $exitCode

    if ($exitCode -ne 0) {
        throw "${FailureCode}: icacls failed on '$TargetPath' (Exit=$exitCode) STDOUT=[$($stdoutText.Trim())] STDERR=[$($stderrText.Trim())]"
    }

    return [PSCustomObject]@{
        ExitCode = $exitCode
        StdOut   = $stdoutText
        StdErr   = $stderrText
    }
}

function Test-SamAttPathAclBySid {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$TargetPath,
        [Parameter(Mandatory = $true)][object[]]$ExpectedGrants,
        [switch]$IsDirectory,
        [string]$FailureCode = "ACL_VERIFY_FAILED"
    )

    $acl = Get-Acl -LiteralPath $TargetPath -ErrorAction Stop
    if (-not $acl.AreAccessRulesProtected) {
        throw "${FailureCode}: Access rule inheritance is still enabled on '$TargetPath'."
    }

    $rules = @($acl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]))
    $allowRightsBySid = @{}
    $inheritOkBySid = @{}
    $denySids = @{}

    foreach ($rule in $rules) {
        if ($null -eq $rule -or $null -eq $rule.IdentityReference) { continue }
        $sidVal = $rule.IdentityReference.Value.ToUpperInvariant()
        if ($rule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Deny) {
            $denySids[$sidVal] = $true
            continue
        }
        $bits = [Int64]$rule.FileSystemRights
        if (-not $allowRightsBySid.ContainsKey($sidVal)) {
            $allowRightsBySid[$sidVal] = [Int64]0
        }
        $allowRightsBySid[$sidVal] = ($allowRightsBySid[$sidVal] -bor $bits)

        if ($IsDirectory) {
            $hasCi = (($rule.InheritanceFlags -band [System.Security.AccessControl.InheritanceFlags]::ContainerInherit) -ne 0)
            $hasOi = (($rule.InheritanceFlags -band [System.Security.AccessControl.InheritanceFlags]::ObjectInherit) -ne 0)
            if ($hasCi -and $hasOi) {
                $inheritOkBySid[$sidVal] = $true
            }
        }
    }

    $expectedSidSet = @{}
    $requiredBitsMap = @{
        "F"    = [Int64][System.Security.AccessControl.FileSystemRights]::FullControl
        "M"    = [Int64][System.Security.AccessControl.FileSystemRights]::Modify
        "RX,W" = ([Int64][System.Security.AccessControl.FileSystemRights]::ReadAndExecute -bor [Int64][System.Security.AccessControl.FileSystemRights]::WriteData)
        "RX"   = [Int64][System.Security.AccessControl.FileSystemRights]::ReadAndExecute
        "R"    = [Int64][System.Security.AccessControl.FileSystemRights]::Read
    }
    $forbiddenWriteBits = (
        [Int64][System.Security.AccessControl.FileSystemRights]::WriteData -bor
        [Int64][System.Security.AccessControl.FileSystemRights]::AppendData -bor
        [Int64][System.Security.AccessControl.FileSystemRights]::WriteExtendedAttributes -bor
        [Int64][System.Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor
        [Int64][System.Security.AccessControl.FileSystemRights]::WriteAttributes -bor
        [Int64][System.Security.AccessControl.FileSystemRights]::Delete -bor
        [Int64][System.Security.AccessControl.FileSystemRights]::ChangePermissions -bor
        [Int64][System.Security.AccessControl.FileSystemRights]::TakeOwnership
    )
    $forbiddenCreateOnlyBits = (
        [Int64][System.Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor
        [Int64][System.Security.AccessControl.FileSystemRights]::Delete -bor
        [Int64][System.Security.AccessControl.FileSystemRights]::ChangePermissions -bor
        [Int64][System.Security.AccessControl.FileSystemRights]::TakeOwnership
    )

    foreach ($grant in $ExpectedGrants) {
        $sidKey = ([string]$grant.Sid).Trim().TrimStart('*').ToUpperInvariant()
        $right = ([string]$grant.Right).Trim().ToUpperInvariant()
        $expectedSidSet[$sidKey] = $true

        if ($denySids.ContainsKey($sidKey)) {
            throw "${FailureCode}: Unexpected Deny ACE found for expected SID '$sidKey' on '$TargetPath'."
        }
        if (-not $allowRightsBySid.ContainsKey($sidKey)) {
            throw "${FailureCode}: Missing required Allow ACE for SID '$sidKey' ($right) on '$TargetPath'."
        }

        $actualBits = [Int64]$allowRightsBySid[$sidKey]
        $reqBits = [Int64]$requiredBitsMap[$right]
        if (($actualBits -band $reqBits) -ne $reqBits) {
            throw "${FailureCode}: SID '$sidKey' on '$TargetPath' lacks required '$right' rights (ActualMask=$actualBits, RequiredMask=$reqBits)."
        }

        if ($IsDirectory -and (-not $inheritOkBySid.ContainsKey($sidKey))) {
            throw "${FailureCode}: SID '$sidKey' on '$TargetPath' is missing required (OI)(CI) directory inheritance flags."
        }

        if (($right -eq "R" -or $right -eq "RX") -and (($actualBits -band $forbiddenWriteBits) -ne 0)) {
            throw "${FailureCode}: Least-privilege violation on '$TargetPath': SID '$sidKey' expected '$right' but has write/delete/full rights (ActualMask=$actualBits)."
        }
        if ($right -eq "RX,W" -and (($actualBits -band $forbiddenCreateOnlyBits) -ne 0)) {
            throw "${FailureCode}: Least-privilege violation on '$TargetPath': SID '$sidKey' expected create-only 'RX,W' but has delete/ownership rights (ActualMask=$actualBits)."
        }
    }

    # Reject broad group Allow ACEs (Everyone, Authenticated Users, Builtin Users) unless explicitly granted
    foreach ($broadSid in @("S-1-1-0", "S-1-5-11", "S-1-5-32-545")) {
        if ($allowRightsBySid.ContainsKey($broadSid) -and (-not $expectedSidSet.ContainsKey($broadSid))) {
            throw "${FailureCode}: Broad security principal '$broadSid' unexpectedly has Allow access on protected path '$TargetPath'."
        }
    }

    return [PSCustomObject]@{
        Verified    = $true
        TargetPath  = $TargetPath
        VerifiedSids = @($expectedSidSet.Keys)
    }
}

function Set-SamAttRestrictedFileAclBySid {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [ValidateSet("R", "RX", "M", "F")]
        [string]$CurrentUserRight = "R",
        [switch]$IncludeCurrentUser,
        [string]$FailureCode = "FILE_ACL_APPLY_FAILED"
    )

    if (-not (Test-Path -LiteralPath $FilePath -PathType Leaf)) {
        throw "${FailureCode}: File '$FilePath' does not exist."
    }
    Assert-SamAttUnifiedNoReparsePoint -TargetPath $FilePath -FailureCode "ACL_SYMLINK_FORBIDDEN"

    $rawGrants = New-Object System.Collections.Generic.List[object]
    [void]$rawGrants.Add([PSCustomObject]@{ Sid = "S-1-5-18"; Right = "F" })
    [void]$rawGrants.Add([PSCustomObject]@{ Sid = "S-1-5-32-544"; Right = "F" })
    if ($IncludeCurrentUser) {
        $currUserSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $resolvedCurr = Resolve-SamAttAclPrincipalSid -AccountName $currUserSid -FailureCode $FailureCode
        [void]$rawGrants.Add([PSCustomObject]@{ Sid = $resolvedCurr.SidValue; Right = $CurrentUserRight })
    }

    $mergedGrants = Merge-SamAttAclSidGrants -Grants ($rawGrants.ToArray())
    $icaclsArgs = New-Object System.Collections.Generic.List[string]
    [void]$icaclsArgs.Add("/inheritance:r")
    foreach ($g in $mergedGrants) {
        [void]$icaclsArgs.Add("/grant:r")
        [void]$icaclsArgs.Add(($g.IcaclsSid + ":(" + $g.Right + ")"))
    }

    [void](Invoke-SamAttIcaclsSafe -TargetPath $FilePath -Arguments ($icaclsArgs.ToArray()) -FailureCode $FailureCode)
    [void](Test-SamAttPathAclBySid -TargetPath $FilePath -ExpectedGrants $mergedGrants -FailureCode $FailureCode)

    return [PSCustomObject]@{
        Applied       = $true
        FilePath      = $FilePath
        AppliedGrants = $mergedGrants
        VerifiedBySid = $true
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

    # Resolve & validate service identity to canonical SID BEFORE any mutation (fail closed)
    $servicePrincipal = Resolve-SamAttAclPrincipalSid -AccountName $ServiceAccount -FailureCode "ACL_IDENTITY_UNRESOLVED"

    $currentUserPrincipal = $null
    if ($IncludeCurrentUser) {
        $currUserSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $currentUserPrincipal = Resolve-SamAttAclPrincipalSid -AccountName $currUserSid -FailureCode "ACL_IDENTITY_UNRESOLVED"
    }

    $privilegedOnlyZones = @(
        $Paths.UpdateEngineDir,
        $Paths.UpdateStagingDir,
        $Paths.UpdateProcessingDir
    )
    $readOnlyZones = @(
        $Paths.AppDir,
        $Paths.RuntimeDir,
        $Paths.ServiceDir,
        $Paths.UpdateRequestsDir,
        $Paths.UpdateReleasesDir,
        $Paths.UpdateHistoryDir
    )
    $secretZones = @(
        $Paths.ConfigDir,
        $Paths.CertsDir,
        $Paths.UpdatePolicyDir,
        $Paths.UpdateProcessedDir,
        $Paths.UpdateRejectedDir,
        $Paths.UpdateLedgerDir,
        $Paths.UpdateStateDir,
        $Paths.UpdateDeployJobsDir
    )
    $createOnlyQueueZones = @(
        $Paths.UpdatePendingDir
    )
    $writableZones = @(
        $Paths.LogsDir,
        $Paths.StateDir,
        $Paths.DataDir,
        $Paths.BackupsDir,
        $Paths.UpdateDownloadsDir,
        $Paths.UpdateWebSubmissionsDir
    )

    if ($DryRun) {
        return [PSCustomObject]@{
            Applied              = $false
            DryRun               = $true
            ServiceAccount       = $ServiceAccount
            ServiceAccountSid    = $servicePrincipal.SidValue
            PrivilegedOnlyZones  = $privilegedOnlyZones
            ReadOnlyZones        = $readOnlyZones
            SecretZones          = $secretZones
            CreateOnlyQueueZones = $createOnlyQueueZones
            WritableZones        = $writableZones
        }
    }

    $zoneSpecs = @(
        [PSCustomObject]@{ Label = "PRIV";        ServiceRight = "";     Zones = $privilegedOnlyZones },
        [PSCustomObject]@{ Label = "RO";          ServiceRight = "RX";   Zones = $readOnlyZones },
        [PSCustomObject]@{ Label = "SECRET";      ServiceRight = "R";    Zones = $secretZones },
        [PSCustomObject]@{ Label = "CREATE_ONLY"; ServiceRight = "RX,W"; Zones = $createOnlyQueueZones },
        [PSCustomObject]@{ Label = "RW";          ServiceRight = "M";    Zones = $writableZones }
    )

    # Pre-check all existing target directories for reparse points BEFORE mutating any ACL
    foreach ($spec in $zoneSpecs) {
        foreach ($zone in $spec.Zones) {
            if ([string]::IsNullOrWhiteSpace($zone) -or (-not (Test-Path -LiteralPath $zone -PathType Container))) { continue }
            Assert-SamAttUnifiedNoReparsePoint -TargetPath $zone -FailureCode "ACL_SYMLINK_FORBIDDEN"
        }
    }

    $applied = New-Object System.Collections.Generic.List[string]
    foreach ($spec in $zoneSpecs) {
        $rawGrants = New-Object System.Collections.Generic.List[object]
        [void]$rawGrants.Add([PSCustomObject]@{ Sid = "S-1-5-18"; Right = "F" })
        [void]$rawGrants.Add([PSCustomObject]@{ Sid = "S-1-5-32-544"; Right = "F" })
        if (-not [string]::IsNullOrWhiteSpace($spec.ServiceRight)) {
            [void]$rawGrants.Add([PSCustomObject]@{ Sid = $servicePrincipal.SidValue; Right = $spec.ServiceRight })
        }
        if ($null -ne $currentUserPrincipal) {
            [void]$rawGrants.Add([PSCustomObject]@{ Sid = $currentUserPrincipal.SidValue; Right = "F" })
        }
        $mergedGrants = Merge-SamAttAclSidGrants -Grants ($rawGrants.ToArray())

        $icaclsArgs = New-Object System.Collections.Generic.List[string]
        [void]$icaclsArgs.Add("/inheritance:r")
        foreach ($g in $mergedGrants) {
            [void]$icaclsArgs.Add("/grant:r")
            if ($g.Right.Contains(",")) {
                [void]$icaclsArgs.Add(($g.IcaclsSid + ":(OI)(CI)(" + $g.Right + ")"))
            } else {
                [void]$icaclsArgs.Add(($g.IcaclsSid + ":(OI)(CI)" + $g.Right))
            }
        }
        $icaclsArgArray = $icaclsArgs.ToArray()

        foreach ($zone in $spec.Zones) {
            if ([string]::IsNullOrWhiteSpace($zone) -or (-not (Test-Path -LiteralPath $zone -PathType Container))) { continue }
            [void](Invoke-SamAttIcaclsSafe -TargetPath $zone -Arguments $icaclsArgArray -FailureCode "ACL_APPLY_FAILED")
            [void](Test-SamAttPathAclBySid -TargetPath $zone -ExpectedGrants $mergedGrants -IsDirectory -FailureCode "ACL_VERIFY_FAILED")
            [void]$applied.Add(($spec.Label + ":" + $zone))
        }
    }

    return [PSCustomObject]@{
        Applied           = $true
        DryRun            = $false
        ServiceAccount    = $ServiceAccount
        ServiceAccountSid = $servicePrincipal.SidValue
        AppliedZones      = $applied.ToArray()
        VerifiedBySid     = $true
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
        [string]$ServiceAccountUser = "NetworkService",
        [string]$ServiceAccount = ""
    )

    if (-not (Test-Path -LiteralPath $TemplateXmlPath -PathType Leaf)) {
        throw "WINSW_TEMPLATE_MISSING: Service XML template not found at '$TemplateXmlPath'."
    }

    $effectiveServiceAccount = if (-not [string]::IsNullOrWhiteSpace($ServiceAccount)) {
        $ServiceAccount.Trim()
    } elseif (-not [string]::IsNullOrWhiteSpace($ServiceAccountDomain) -and -not [string]::IsNullOrWhiteSpace($ServiceAccountUser)) {
        ($ServiceAccountDomain.Trim() + "\" + $ServiceAccountUser.Trim())
    } elseif (-not [string]::IsNullOrWhiteSpace($ServiceAccountUser)) {
        $ServiceAccountUser.Trim()
    } else {
        "NT AUTHORITY\NetworkService"
    }
    $resolvedServicePrincipal = Resolve-SamAttAclPrincipalSid -AccountName $effectiveServiceAccount -FailureCode "WINSW_SERVICE_ACCOUNT_INVALID"

    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $rawXml = [System.IO.File]::ReadAllText($TemplateXmlPath, $utf8NoBom)
    $renderedXml = $rawXml.Replace("{{SERVICE_ID}}", $ServiceName).Replace("{{APPLICATION_ROOT}}", $Paths.ApplicationRoot).Replace("{{NODE_EXECUTABLE}}", $NodeExecutablePath).Replace("{{HTTPS_PORT}}", [string]$HttpsPort).Replace("{{SCANNER_AUTO_SCHEDULER_ENABLED}}", $ScannerAutoSchedulerEnabled)

    $normalizedDbEngine = if (-not [string]::IsNullOrWhiteSpace($DbEngine)) { $DbEngine.Trim().ToLowerInvariant() } else { "mysql" }
    $effectiveNodeEnv = "production"
    if (-not [string]::IsNullOrWhiteSpace($DbEngine)) {
        $renderedXml = $renderedXml.Replace('<env name="SAM_ATT_DB_ENGINE" value="mysql" />', ('<env name="SAM_ATT_DB_ENGINE" value="' + $normalizedDbEngine + '" />'))
    }
    if ($normalizedDbEngine -eq "sqlite_sandbox") {
        # Isolated test/sandbox Windows Service MUST run under NODE_ENV=test with TEMP/TMP scoped to ApplicationRoot
        # so NODE_ENV=production fail-closed MySQL/secret guards remain 100% intact and LocalSystem os.tmpdir() matches ApplicationRoot.
        $effectiveNodeEnv = "test"
        $renderedXml = $renderedXml.Replace('<env name="NODE_ENV" value="production" />', '<env name="NODE_ENV" value="test" />')
        $safeAppRootXml = [System.Security.SecurityElement]::Escape($Paths.ApplicationRoot)
        $tempEnvBlock = ('<env name="SAM_ATT_DB_ENGINE" value="' + $normalizedDbEngine + '" />' + "`r`n" +
            '  <env name="TEMP" value="' + $safeAppRootXml + '" />' + "`r`n" +
            '  <env name="TMP" value="' + $safeAppRootXml + '" />')
        $renderedXml = $renderedXml.Replace(('<env name="SAM_ATT_DB_ENGINE" value="' + $normalizedDbEngine + '" />'), $tempEnvBlock)
    }

    if ($resolvedServicePrincipal.SidValue -eq "S-1-5-18") {
        # In WinSW v2, omitting <serviceaccount> registers the service under LocalSystem (S-1-5-18) cleanly without LsaAddAccountRights/CreateService failure
        $renderedXml = [System.Text.RegularExpressions.Regex]::Replace($renderedXml, '(?s)\r?\n?\s*<serviceaccount>.*?</serviceaccount>', '')
    } else {
        $targetDom = $resolvedServicePrincipal.WinSWDomain
        $targetUsr = $resolvedServicePrincipal.WinSWUser
        if (-not [string]::IsNullOrWhiteSpace($targetDom) -and -not [string]::IsNullOrWhiteSpace($targetUsr)) {
            $safeDom = [System.Security.SecurityElement]::Escape($targetDom)
            $safeUsr = [System.Security.SecurityElement]::Escape($targetUsr)
            $renderedXml = $renderedXml.Replace("<domain>NT AUTHORITY</domain>", ("<domain>" + $safeDom + "</domain>"))
            $renderedXml = $renderedXml.Replace("<user>NetworkService</user>", ("<user>" + $safeUsr + "</user>"))
        } elseif (-not [string]::IsNullOrWhiteSpace($targetUsr)) {
            $safeUsr = [System.Security.SecurityElement]::Escape($targetUsr)
            $renderedXml = [System.Text.RegularExpressions.Regex]::Replace($renderedXml, '(?s)<domain>.*?</domain>\r?\n?\s*', '')
            $renderedXml = $renderedXml.Replace("<user>NetworkService</user>", ("<user>" + $safeUsr + "</user>"))
        }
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
        ServiceName        = $ServiceName
        NodeEnv            = $effectiveNodeEnv
        DbEngine           = $normalizedDbEngine
        ServiceAccountSid  = $resolvedServicePrincipal.SidValue
        ServiceAccountMode = $resolvedServicePrincipal.WinSWMode
        CanonicalXmlPath   = $canonicalXmlPath
        WinSWXmlPath       = $winswXmlPath
        WinSWExePath       = if (Test-Path -LiteralPath $targetWinSWExe -PathType Leaf) { $targetWinSWExe } else { "" }
        WinSWExePresent    = (Test-Path -LiteralPath $targetWinSWExe -PathType Leaf)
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
        [string]$ExpectedVersion = "",
        [switch]$VerifyManifest
    )

    $privateNodeExe = Join-Path $Paths.RuntimeNodeDir "node.exe"
    $runtimeManifestPath = Join-Path $Paths.RuntimeNodeDir "runtime-manifest.json"
    $normalizedExpectedVersion = ""
    if (-not [string]::IsNullOrWhiteSpace($ExpectedVersion)) {
        $tmpExpectedVer = $ExpectedVersion.Trim()
        $normalizedExpectedVersion = if ($tmpExpectedVer.StartsWith("v", [System.StringComparison]::OrdinalIgnoreCase)) {
            "v" + $tmpExpectedVer.Substring(1)
        } else {
            "v" + $tmpExpectedVer
        }
    }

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

        # Verify runtime-manifest.json SHA-256 (and version/arch metadata when declared) for private runtime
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
                    if (-not [string]::IsNullOrWhiteSpace($normalizedExpectedVersion) -and ($null -ne $rmObj.PSObject.Properties["nodeVersion"]) -and (-not [string]::IsNullOrWhiteSpace([string]$rmObj.nodeVersion))) {
                        $manifestVer = ([string]$rmObj.nodeVersion).Trim()
                        if (-not $manifestVer.StartsWith("v", [System.StringComparison]::OrdinalIgnoreCase)) { $manifestVer = "v" + $manifestVer }
                        if ($manifestVer -ne $normalizedExpectedVersion) {
                            $lastFailureReason = "RUNTIME_MANIFEST_VERSION_MISMATCH: expected=$normalizedExpectedVersion manifest=$manifestVer"
                            continue
                        }
                    }
                    if (-not [string]::IsNullOrWhiteSpace($ExpectedArch) -and ($null -ne $rmObj.PSObject.Properties["nodeArch"]) -and (-not [string]::IsNullOrWhiteSpace([string]$rmObj.nodeArch))) {
                        $manifestArch = ([string]$rmObj.nodeArch).Trim().ToLowerInvariant()
                        if ($manifestArch -ne $ExpectedArch.ToLowerInvariant()) {
                            $lastFailureReason = "RUNTIME_MANIFEST_ARCH_MISMATCH: expected=$ExpectedArch manifest=$manifestArch"
                            continue
                        }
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
            $global:LASTEXITCODE = 0
            $probeRaw = & $fullCand -p "process.version + '|' + process.arch" 2>$null
            $probeExit = $LASTEXITCODE
            $global:LASTEXITCODE = 0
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

            $resolvedVersion = "v$verClean"
            if (-not [string]::IsNullOrWhiteSpace($normalizedExpectedVersion) -and ($resolvedVersion -ne $normalizedExpectedVersion)) {
                $lastFailureReason = "RUNTIME_VERSION_MISMATCH: expected=$normalizedExpectedVersion actual=$resolvedVersion"
                continue
            }

            $major = 0
            if ([int]::TryParse(($verClean.Split('.')[0]), [ref]$major)) {
                if ($major -ge 22 -and $major -lt 27) {
                    $complianceMode = if ($isPrivate) { "SELF_CONTAINED_PRIVATE_RUNTIME" } else { "LEGACY_SYSTEM_RUNTIME_COMPATIBILITY" }
                    return [PSCustomObject]@{
                        Found            = $true
                        ExecutablePath   = $fullCand
                        Version          = $resolvedVersion
                        Architecture     = $archClean
                        IsPrivate        = $isPrivate
                        SelfContained    = $isPrivate
                        ManifestVerified = $manifestVerified
                        ComplianceMode   = $complianceMode
                        FailureReason    = ""
                    }
                } else {
                    $lastFailureReason = "RUNTIME_VERSION_UNSUPPORTED: $resolvedVersion"
                }
            }
        } catch {
            $global:LASTEXITCODE = 0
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

function Protect-SamAttDiagnosticText {
    [CmdletBinding()]
    param(
        [AllowEmptyString()][string]$Text = ""
    )

    if ([string]::IsNullOrEmpty($Text)) {
        return ""
    }

    $sanitized = $Text
    # Redact PEM private key blocks
    $sanitized = [System.Text.RegularExpressions.Regex]::Replace(
        $sanitized,
        '-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----',
        '[REDACTED_PRIVATE_KEY]'
    )
    # Redact Authorization Bearer / Basic headers
    $sanitized = [System.Text.RegularExpressions.Regex]::Replace(
        $sanitized,
        '(?i)(Authorization\s*:\s*(?:Bearer|Basic)\s+)[^\r\n"'']+',
        '$1[REDACTED]'
    )
    # Redact XML env tags containing secret/password/token/key names
    $sanitized = [System.Text.RegularExpressions.Regex]::Replace(
        $sanitized,
        '(?i)(<env\s+name="[^"]*(?:PASSWORD|PASSWD|SECRET|TOKEN|PRIVATE_KEY|API_KEY|CERT_KEY)[^"]*"\s+value=")[^"]*(")',
        '$1[REDACTED]$2'
    )
    # Redact JSON-style secret fields
    $sanitized = [System.Text.RegularExpressions.Regex]::Replace(
        $sanitized,
        '(?i)("[^"]*(?:password|passwd|secret|token|private_?key|api_?key)[^"]*"\s*:\s*")[^"]*(")',
        '$1[REDACTED]$2'
    )
    # Redact connection string Password=... / Pwd=... segments
    $sanitized = [System.Text.RegularExpressions.Regex]::Replace(
        $sanitized,
        '(?i)((?:Password|Pwd)\s*=\s*)[^;\r\n"'']+',
        '$1[REDACTED]'
    )
    # Redact KEY=VALUE or KEY: VALUE secret lines
    $sanitized = [System.Text.RegularExpressions.Regex]::Replace(
        $sanitized,
        '(?im)^(\s*(?:export\s+)?[A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|PRIVATE_KEY|API_KEY)[A-Z0-9_]*\s*[:=]\s*).*$',
        '$1[REDACTED]'
    )
    return $sanitized
}

function Get-SamAttServiceStartupDiagnostics {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]$Paths,
        [Parameter(Mandatory = $true)][string]$ServiceName,
        [Parameter(Mandatory = $true)][int]$HttpsPort,
        [string]$NodeExecutablePath = "",
        [int]$TailLines = 80
    )

    $lines = New-Object System.Collections.Generic.List[string]
    [void]$lines.Add("========== SAM-ATT SERVICE STARTUP DIAGNOSTICS (SANITIZED) ==========")
    [void]$lines.Add(("TimestampUtc     : " + (Get-Date).ToUniversalTime().ToString("o")))
    [void]$lines.Add(("ServiceName      : " + $ServiceName))
    [void]$lines.Add(("ApplicationRoot  : " + $Paths.ApplicationRoot))
    [void]$lines.Add(("ExpectedHttpsPort: " + $HttpsPort))
    if (-not [string]::IsNullOrWhiteSpace($NodeExecutablePath)) {
        [void]$lines.Add(("ExpectedNodeExe  : " + $NodeExecutablePath + " (Exists=" + (Test-Path -LiteralPath $NodeExecutablePath -PathType Leaf) + ")"))
    }

    $svcStatus = "UNKNOWN"
    $svcPid = 0
    try {
        $svcObj = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
        if ($null -ne $svcObj) {
            $svcStatus = [string]$svcObj.Status
        } else {
            $svcStatus = "NOT_REGISTERED"
        }
    } catch {
        $svcStatus = ("QUERY_ERROR: " + $_.Exception.Message)
    }

    $wmiSvc = $null
    try {
        $escapedSvcName = $ServiceName.Replace("'", "''")
        if (Get-Command Get-CimInstance -ErrorAction SilentlyContinue) {
            $wmiSvc = Get-CimInstance -ClassName Win32_Service -Filter ("Name='" + $escapedSvcName + "'") -ErrorAction SilentlyContinue
        } elseif (Get-Command Get-WmiObject -ErrorAction SilentlyContinue) {
            $wmiSvc = Get-WmiObject -Class Win32_Service -Filter ("Name='" + $escapedSvcName + "'") -ErrorAction SilentlyContinue
        }
    } catch {
        $wmiSvc = $null
    }

    if ($null -ne $wmiSvc) {
        $svcPid = [int]$wmiSvc.ProcessId
        [void]$lines.Add(("ServiceStatus    : " + $svcStatus + " | WmiState=" + $wmiSvc.State + " | PID=" + $svcPid + " | StartMode=" + $wmiSvc.StartMode + " | StartName=" + $wmiSvc.StartName))
        [void]$lines.Add(("ServiceExitCodes : ExitCode=" + $wmiSvc.ExitCode + " | ServiceSpecificExitCode=" + $wmiSvc.ServiceSpecificExitCode))
        [void]$lines.Add(("ServicePathName  : " + (Protect-SamAttDiagnosticText -Text ([string]$wmiSvc.PathName))))
    } else {
        [void]$lines.Add(("ServiceStatus    : " + $svcStatus + " | WmiService=UNAVAILABLE"))
    }

    # Inspect child / related Node.js processes
    $childNodePids = New-Object System.Collections.Generic.List[int]
    $trackedPids = New-Object System.Collections.Generic.List[int]
    if ($svcPid -gt 0) { [void]$trackedPids.Add($svcPid) }
    try {
        $allProcs = $null
        if (Get-Command Get-CimInstance -ErrorAction SilentlyContinue) {
            $allProcs = @(Get-CimInstance -ClassName Win32_Process -ErrorAction SilentlyContinue)
        } elseif (Get-Command Get-WmiObject -ErrorAction SilentlyContinue) {
            $allProcs = @(Get-WmiObject -Class Win32_Process -ErrorAction SilentlyContinue)
        }
        if ($null -ne $allProcs) {
            $appRootLower = $Paths.ApplicationRoot.ToLowerInvariant()
            $matchedProcs = New-Object System.Collections.Generic.List[object]
            foreach ($p in $allProcs) {
                $isChild = ($svcPid -gt 0 -and ([int]$p.ParentProcessId -eq $svcPid))
                $cmdStr = [string]$p.CommandLine
                $isRelatedNode = (($p.Name -ieq "node.exe") -and (-not [string]::IsNullOrWhiteSpace($cmdStr)) -and ($cmdStr.ToLowerInvariant().Contains($appRootLower) -or $cmdStr.ToLowerInvariant().Contains("server.ts")))
                if ($isChild -or $isRelatedNode) {
                    [void]$matchedProcs.Add($p)
                    $pIdInt = [int]$p.ProcessId
                    if ($pIdInt -gt 0 -and (-not $trackedPids.Contains($pIdInt))) {
                        [void]$trackedPids.Add($pIdInt)
                    }
                    if ($p.Name -ieq "node.exe" -and $pIdInt -gt 0 -and (-not $childNodePids.Contains($pIdInt))) {
                        [void]$childNodePids.Add($pIdInt)
                    }
                }
            }
            if ($matchedProcs.Count -eq 0) {
                [void]$lines.Add("ChildNodeProcs   : NONE_RUNNING")
            } else {
                [void]$lines.Add(("ChildNodeProcs   : Count=" + $matchedProcs.Count))
                foreach ($mp in $matchedProcs) {
                    $safeCmd = Protect-SamAttDiagnosticText -Text ([string]$mp.CommandLine)
                    [void]$lines.Add(("  - PID=" + $mp.ProcessId + " PPID=" + $mp.ParentProcessId + " Name=" + $mp.Name + " Exe=" + $mp.ExecutablePath + " Cmd=" + $safeCmd))
                }
            }
        }
    } catch {
        [void]$lines.Add(("ChildNodeProcs   : QUERY_ERROR (" + $_.Exception.Message + ")"))
    }

    # Check expected vs actual TCP listening ports
    $expectedPortListening = $false
    try {
        $ipProps = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
        $activePorts = New-Object System.Collections.Generic.List[int]
        foreach ($ep in $ipProps.GetActiveTcpListeners()) {
            if ($ep.Port -eq $HttpsPort) { $expectedPortListening = $true }
            if (-not $activePorts.Contains($ep.Port)) { [void]$activePorts.Add($ep.Port) }
        }
        [void]$lines.Add(("ExpectedPortOpen : Port=" + $HttpsPort + " Listening=" + $expectedPortListening))
        if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
            $listenConns = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object {
                ($_.LocalPort -eq $HttpsPort) -or ($trackedPids.Contains([int]$_.OwningProcess))
            })
            if ($listenConns.Count -eq 0) {
                [void]$lines.Add("OwnedTcpListeners: NONE")
            } else {
                foreach ($lc in $listenConns) {
                    [void]$lines.Add(("  - Listen " + $lc.LocalAddress + ":" + $lc.LocalPort + " (OwningPID=" + $lc.OwningProcess + ")"))
                }
            }
        }
    } catch {
        [void]$lines.Add(("TcpListeners     : QUERY_ERROR (" + $_.Exception.Message + ")"))
    }

    # Sanitized WinSW XML inspection
    $xmlCandidates = @(
        (Join-Path $Paths.ServiceWinSWDir ($ServiceName + ".xml")),
        (Join-Path $Paths.ServiceConfigDir ($ServiceName + ".xml"))
    )
    $renderedXmlFound = ""
    foreach ($xc in $xmlCandidates) {
        if (Test-Path -LiteralPath $xc -PathType Leaf) {
            $renderedXmlFound = $xc
            break
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($renderedXmlFound)) {
        try {
            $rawXmlText = [System.IO.File]::ReadAllText($renderedXmlFound, [System.Text.Encoding]::UTF8)
            $safeXmlText = Protect-SamAttDiagnosticText -Text $rawXmlText
            [void]$lines.Add(("--- Rendered WinSW XML (Sanitized): " + $renderedXmlFound + " ---"))
            [void]$lines.Add($safeXmlText.Trim())
        } catch {
            [void]$lines.Add(("WinSWXmlReadError: " + $_.Exception.Message))
        }
    } else {
        [void]$lines.Add("RenderedWinSWXml : NOT_FOUND")
    }

    # Scan and tail WinSW & application log files (sanitized)
    $logFilesScanned = New-Object System.Collections.Generic.List[string]
    $logSearchDirs = New-Object System.Collections.Generic.List[string]
    if (Test-Path -LiteralPath $Paths.LogsDir -PathType Container) { [void]$logSearchDirs.Add($Paths.LogsDir) }
    if (Test-Path -LiteralPath $Paths.ServiceWinSWDir -PathType Container) { [void]$logSearchDirs.Add($Paths.ServiceWinSWDir) }

    $candidateLogFiles = New-Object System.Collections.Generic.List[System.IO.FileInfo]
    foreach ($ld in $logSearchDirs) {
        try {
            $foundFiles = @(Get-ChildItem -LiteralPath $ld -File -ErrorAction SilentlyContinue | Where-Object {
                ($_.Extension -ieq ".log") -or ($_.Extension -ieq ".jsonl") -or ($_.Name -imatch '\.(out|err|wrapper)\.log$')
            } | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 8)
            foreach ($ff in $foundFiles) {
                [void]$candidateLogFiles.Add($ff)
            }
        } catch {
            # continue best-effort
        }
    }

    if ($candidateLogFiles.Count -eq 0) {
        [void]$lines.Add("--- Log Files: NONE_FOUND ---")
    } else {
        foreach ($lf in $candidateLogFiles) {
            [void]$logFilesScanned.Add($lf.FullName)
            [void]$lines.Add(("--- Log Tail (" + $lf.Length + " bytes): " + $lf.FullName + " ---"))
            try {
                if ($lf.Length -eq 0) {
                    [void]$lines.Add("(empty)")
                } else {
                    $tailArr = @(Get-Content -LiteralPath $lf.FullName -Tail $TailLines -ErrorAction Stop)
                    $safeTail = Protect-SamAttDiagnosticText -Text ($tailArr -join "`n")
                    [void]$lines.Add($safeTail)
                }
            } catch {
                [void]$lines.Add(("(unable to read log: " + $_.Exception.Message + ")"))
            }
        }
    }

    [void]$lines.Add("=====================================================================")
    $reportText = ($lines.ToArray() -join "`n")

    return [PSCustomObject]@{
        ServiceName           = $ServiceName
        HttpsPort             = $HttpsPort
        ServiceStatus         = $svcStatus
        ServicePid            = $svcPid
        ChildNodePids         = $childNodePids.ToArray()
        ExpectedPortListening = $expectedPortListening
        LogFilesScanned       = $logFilesScanned.ToArray()
        FormattedReport       = $reportText
    }
}

function Test-SamAttHttpsHealthViaPrivateNode {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$NodeExecutablePath,
        [Parameter(Mandatory = $true)][string]$TlsCertPath,
        [Parameter(Mandatory = $true)][int]$HttpsPort,
        [string]$HealthPath = "/api/Sam_Att/health",
        [int]$TimeoutMs = 5000,
        [string]$TempDir = ""
    )

    if ([string]::IsNullOrWhiteSpace($NodeExecutablePath) -or (-not (Test-Path -LiteralPath $NodeExecutablePath -PathType Leaf))) {
        return [PSCustomObject]@{
            Ready          = $false
            StatusCode     = 0
            StatusField    = ""
            Readiness      = ""
            DatabaseEngine = ""
            Body           = ""
            Error          = ("PRIVATE_NODE_MISSING: " + $NodeExecutablePath)
        }
    }
    if ([string]::IsNullOrWhiteSpace($TlsCertPath) -or (-not (Test-Path -LiteralPath $TlsCertPath -PathType Leaf))) {
        return [PSCustomObject]@{
            Ready          = $false
            StatusCode     = 0
            StatusField    = ""
            Readiness      = ""
            DatabaseEngine = ""
            Body           = ""
            Error          = ("TLS_CERT_MISSING: " + $TlsCertPath)
        }
    }

    $workDir = if (-not [string]::IsNullOrWhiteSpace($TempDir) -and (Test-Path -LiteralPath $TempDir -PathType Container)) {
        $TempDir
    } else {
        [System.IO.Path]::GetTempPath()
    }
    $probeScriptPath = Join-Path $workDir ("sam_att_https_probe_" + [Guid]::NewGuid().ToString("N") + ".js")
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)

    $probeJs = @'
'use strict';
const fs = require('fs');
const https = require('https');
const crypto = require('crypto');

const [certPath, portStr, reqPath, timeoutStr] = process.argv.slice(2);
const port = Number(portStr);
const timeoutMs = Math.max(1000, Number(timeoutStr) || 5000);

let certPem;
let expectedX509;
try {
  certPem = fs.readFileSync(certPath, 'utf8');
  expectedX509 = new crypto.X509Certificate(certPem);
} catch (err) {
  console.log(JSON.stringify({ ready: false, statusCode: 0, error: 'CERT_LOAD_FAILED: ' + (err && err.message ? err.message : String(err)) }));
  process.exit(0);
}

let servername = 'localhost';
const san = String(expectedX509.subjectAltName || '');
const dnsSanMatch = san.match(/DNS:([^,\s]+)/i);
if (dnsSanMatch && dnsSanMatch[1] && !dnsSanMatch[1].includes('*')) {
  servername = dnsSanMatch[1].trim();
} else {
  const cnMatch = String(expectedX509.subject || '').match(/(?:^|[\r\n,])\s*CN\s*=\s*([^\r\n,]+)/i);
  if (cnMatch && cnMatch[1] && !cnMatch[1].includes('*')) {
    servername = cnMatch[1].trim();
  }
}

let settled = false;
function finish(payload) {
  if (settled) return;
  settled = true;
  console.log(JSON.stringify(payload));
  process.exit(0);
}

const req = https.request(
  {
    host: '127.0.0.1',
    port,
    path: reqPath || '/api/Sam_Att/health',
    method: 'GET',
    servername,
    ca: [certPem],
    rejectUnauthorized: true,
    timeout: timeoutMs,
    headers: { Accept: 'application/json' },
  },
  (res) => {
    const peerCert = res.socket && typeof res.socket.getPeerCertificate === 'function' ? res.socket.getPeerCertificate() : null;
    const peerFp = peerCert && peerCert.fingerprint256 ? String(peerCert.fingerprint256).toUpperCase() : '';
    const expectedFp = String(expectedX509.fingerprint256 || '').toUpperCase();
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if (expectedFp && peerFp && peerFp !== expectedFp) {
        finish({ ready: false, statusCode: res.statusCode || 0, body, error: 'TLS_CERT_FINGERPRINT_MISMATCH' });
        return;
      }
      let parsed = null;
      try { parsed = JSON.parse(body); } catch (_) { parsed = null; }
      const statusField = parsed && typeof parsed.status === 'string' ? parsed.status : '';
      const readiness = parsed && typeof parsed.readiness === 'string' ? parsed.readiness : '';
      const dbEngine = parsed && parsed.database && typeof parsed.database.engine === 'string' ? parsed.database.engine : '';
      const ready = (res.statusCode === 200) && (statusField === 'OK');
      finish({
        ready,
        statusCode: res.statusCode || 0,
        statusField,
        readiness,
        databaseEngine: dbEngine,
        body: body.slice(0, 1024),
        error: ready ? '' : ('UNHEALTHY_HTTP_RESPONSE: statusCode=' + (res.statusCode || 0) + ' status=' + statusField),
      });
    });
  }
);

req.on('timeout', () => {
  req.destroy(new Error('HTTPS_HEALTH_TIMEOUT'));
});
req.on('error', (err) => {
  finish({ ready: false, statusCode: 0, error: (err && err.code ? err.code + ': ' : '') + (err && err.message ? err.message : String(err)) });
});
req.end();
'@

    try {
        [System.IO.File]::WriteAllText($probeScriptPath, ($probeJs.Replace("`r`n", "`n") + "`n"), $utf8NoBom)

        $rawArgs = @($probeScriptPath, [System.IO.Path]::GetFullPath($TlsCertPath), [string]$HttpsPort, $HealthPath, [string]$TimeoutMs)
        $argParts = New-Object System.Collections.Generic.List[string]
        foreach ($arg in $rawArgs) {
            $s = [string]$arg
            if ($s.Length -eq 0) {
                [void]$argParts.Add('""')
            } elseif ($s -notmatch '[\s"]') {
                [void]$argParts.Add($s)
            } else {
                $escaped = $s.Replace('"', '\"')
                if ($escaped.EndsWith('\')) { $escaped = $escaped + '\' }
                [void]$argParts.Add('"' + $escaped + '"')
            }
        }

        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = [System.IO.Path]::GetFullPath($NodeExecutablePath)
        $psi.Arguments = ($argParts -join ' ')
        $psi.WorkingDirectory = $workDir
        $psi.UseShellExecute = $false
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.CreateNoWindow = $true
        $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
        $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

        $proc = New-Object System.Diagnostics.Process
        $proc.StartInfo = $psi
        if (-not $proc.Start()) {
            return [PSCustomObject]@{ Ready = $false; StatusCode = 0; StatusField = ""; Readiness = ""; DatabaseEngine = ""; Body = ""; Error = "PROBE_PROCESS_START_FAILED" }
        }
        $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
        $stderrTask = $proc.StandardError.ReadToEndAsync()
        $exited = $proc.WaitForExit($TimeoutMs + 5000)
        if (-not $exited) {
            try { $proc.Kill() } catch {}
            $proc.Dispose()
            return [PSCustomObject]@{ Ready = $false; StatusCode = 0; StatusField = ""; Readiness = ""; DatabaseEngine = ""; Body = ""; Error = "PROBE_PROCESS_TIMEOUT" }
        }
        $stdoutText = $stdoutTask.GetAwaiter().GetResult().Trim()
        $stderrText = $stderrTask.GetAwaiter().GetResult().Trim()
        $proc.Dispose()

        if ([string]::IsNullOrWhiteSpace($stdoutText)) {
            return [PSCustomObject]@{
                Ready          = $false
                StatusCode     = 0
                StatusField    = ""
                Readiness      = ""
                DatabaseEngine = ""
                Body           = ""
                Error          = ("PROBE_EMPTY_OUTPUT: " + (Protect-SamAttDiagnosticText -Text $stderrText))
            }
        }
        $parsed = $stdoutText | ConvertFrom-Json
        return [PSCustomObject]@{
            Ready          = [bool]$parsed.ready
            StatusCode     = [int]$parsed.statusCode
            StatusField    = [string]$parsed.statusField
            Readiness      = [string]$parsed.readiness
            DatabaseEngine = [string]$parsed.databaseEngine
            Body           = (Protect-SamAttDiagnosticText -Text ([string]$parsed.body))
            Error          = (Protect-SamAttDiagnosticText -Text ([string]$parsed.error))
        }
    } catch {
        return [PSCustomObject]@{
            Ready          = $false
            StatusCode     = 0
            StatusField    = ""
            Readiness      = ""
            DatabaseEngine = ""
            Body           = ""
            Error          = ("PROBE_EXCEPTION: " + (Protect-SamAttDiagnosticText -Text $_.Exception.Message))
        }
    } finally {
        if (Test-Path -LiteralPath $probeScriptPath -PathType Leaf) {
            Remove-Item -LiteralPath $probeScriptPath -Force -ErrorAction SilentlyContinue
        }
    }
}

function Resolve-SamAttDatabaseToolPath {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]$Paths,
        [ValidateSet("Dump", "Client")]
        [string]$ToolKind = "Dump",
        [string]$ExplicitPath = "",
        [hashtable]$EnvMap = $null
    )

    $envKey = if ($ToolKind -eq "Dump") { "SAM_ATT_DB_DUMP_PATH" } else { "SAM_ATT_DB_CLIENT_PATH" }
    $cfgKey = if ($ToolKind -eq "Dump") { "dumpExecutablePath" } else { "clientExecutablePath" }
    $pathCandidates = @()
    if ($ToolKind -eq "Dump") {
        $pathCandidates = @("mariadb-dump", "mysqldump")
    } else {
        $pathCandidates = @("mariadb", "mysql")
    }

    $checkedCandidates = New-Object System.Collections.Generic.List[string]
    $resolvedPath = ""
    $resolvedSource = ""

    # 1. Explicit command-line parameter (highest precedence)
    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
        $candFull = [System.IO.Path]::GetFullPath($ExplicitPath.Trim())
        [void]$checkedCandidates.Add(("Param:" + $candFull))
        Assert-SamAttUnifiedNoReparsePoint -TargetPath $candFull -FailureCode "DB_TOOL_SYMLINK_FORBIDDEN"
        if (-not (Test-Path -LiteralPath $candFull -PathType Leaf)) {
            return [PSCustomObject]@{
                Found             = $false
                ExecutablePath    = $candFull
                Source            = "ExplicitParameter"
                CheckedCandidates = $checkedCandidates.ToArray()
                ErrorCode         = "DB_TOOL_EXPLICIT_PATH_NOT_FOUND"
                ErrorMessage      = ("Explicit " + $ToolKind + " executable path not found: '" + $candFull + "'.")
            }
        }
        return [PSCustomObject]@{
            Found             = $true
            ExecutablePath    = $candFull
            Source            = "ExplicitParameter"
            CheckedCandidates = $checkedCandidates.ToArray()
            ErrorCode         = ""
            ErrorMessage      = ""
        }
    }

    # 2. Process environment or Config\.env explicit path
    $envPathVal = [System.Environment]::GetEnvironmentVariable($envKey)
    if ([string]::IsNullOrWhiteSpace($envPathVal) -and $null -ne $EnvMap -and $EnvMap.ContainsKey($envKey)) {
        $envPathVal = [string]$EnvMap[$envKey]
    }
    if ([string]::IsNullOrWhiteSpace($envPathVal) -and $null -eq $EnvMap -and (Test-Path -LiteralPath $Paths.EnvFilePath -PathType Leaf)) {
        $loadedEnv = ConvertFrom-SamAttDotEnvSafe -EnvFilePath $Paths.EnvFilePath
        if ($loadedEnv.ContainsKey($envKey)) {
            $envPathVal = [string]$loadedEnv[$envKey]
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($envPathVal)) {
        $candFull = [System.IO.Path]::GetFullPath($envPathVal.Trim())
        [void]$checkedCandidates.Add(("Env(" + $envKey + "):" + $candFull))
        Assert-SamAttUnifiedNoReparsePoint -TargetPath $candFull -FailureCode "DB_TOOL_SYMLINK_FORBIDDEN"
        if (Test-Path -LiteralPath $candFull -PathType Leaf) {
            return [PSCustomObject]@{
                Found             = $true
                ExecutablePath    = $candFull
                Source            = ("Env:" + $envKey)
                CheckedCandidates = $checkedCandidates.ToArray()
                ErrorCode         = ""
                ErrorMessage      = ""
            }
        }
        return [PSCustomObject]@{
            Found             = $false
            ExecutablePath    = $candFull
            Source            = ("Env:" + $envKey)
            CheckedCandidates = $checkedCandidates.ToArray()
            ErrorCode         = "DB_TOOL_CONFIGURED_PATH_NOT_FOUND"
            ErrorMessage      = ("Configured " + $envKey + " executable not found at '" + $candFull + "'.")
        }
    }

    # 3. Central config Config\application.config.json (database.dumpExecutablePath / clientExecutablePath)
    if (Test-Path -LiteralPath $Paths.CentralConfigPath -PathType Leaf) {
        try {
            $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
            $cfgObj = [System.IO.File]::ReadAllText($Paths.CentralConfigPath, $utf8NoBom) | ConvertFrom-Json
            if ($null -ne $cfgObj -and $null -ne $cfgObj.PSObject.Properties["database"] -and $null -ne $cfgObj.database) {
                $cfgProp = $cfgObj.database.PSObject.Properties[$cfgKey]
                if ($null -ne $cfgProp -and (-not [string]::IsNullOrWhiteSpace([string]$cfgProp.Value))) {
                    $candFull = [System.IO.Path]::GetFullPath(([string]$cfgProp.Value).Trim())
                    [void]$checkedCandidates.Add(("CentralConfig:" + $candFull))
                    Assert-SamAttUnifiedNoReparsePoint -TargetPath $candFull -FailureCode "DB_TOOL_SYMLINK_FORBIDDEN"
                    if (Test-Path -LiteralPath $candFull -PathType Leaf) {
                        return [PSCustomObject]@{
                            Found             = $true
                            ExecutablePath    = $candFull
                            Source            = ("CentralConfig:database." + $cfgKey)
                            CheckedCandidates = $checkedCandidates.ToArray()
                            ErrorCode         = ""
                            ErrorMessage      = ""
                        }
                    }
                    return [PSCustomObject]@{
                        Found             = $false
                        ExecutablePath    = $candFull
                        Source            = ("CentralConfig:database." + $cfgKey)
                        CheckedCandidates = $checkedCandidates.ToArray()
                        ErrorCode         = "DB_TOOL_CONFIGURED_PATH_NOT_FOUND"
                        ErrorMessage      = ("Configured database." + $cfgKey + " executable not found at '" + $candFull + "'.")
                    }
                }
            }
        } catch {
            # Ignore malformed central config JSON during lookup and fall through to PATH
        }
    }

    # 4. System PATH fallback (never downloads external tools)
    foreach ($cmdName in $pathCandidates) {
        [void]$checkedCandidates.Add(("PATH:" + $cmdName))
        $found = Get-Command $cmdName -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -ne $found -and (-not [string]::IsNullOrWhiteSpace($found.Source)) -and (Test-Path -LiteralPath $found.Source -PathType Leaf)) {
            $resolvedPath = [System.IO.Path]::GetFullPath($found.Source)
            $resolvedSource = ("PATH:" + $cmdName)
            break
        }
    }

    if (-not [string]::IsNullOrWhiteSpace($resolvedPath)) {
        Assert-SamAttUnifiedNoReparsePoint -TargetPath $resolvedPath -FailureCode "DB_TOOL_SYMLINK_FORBIDDEN"
        return [PSCustomObject]@{
            Found             = $true
            ExecutablePath    = $resolvedPath
            Source            = $resolvedSource
            CheckedCandidates = $checkedCandidates.ToArray()
            ErrorCode         = ""
            ErrorMessage      = ""
        }
    }

    return [PSCustomObject]@{
        Found             = $false
        ExecutablePath    = ""
        Source            = "NONE"
        CheckedCandidates = $checkedCandidates.ToArray()
        ErrorCode         = "DB_DUMP_TOOL_MISSING"
        ErrorMessage      = ("MariaDB/MySQL " + $ToolKind + " executable not found in explicit config (" + $envKey + " / database." + $cfgKey + ") or PATH. Configure " + $envKey + " in Config\.env or pass -DumpExecutablePath.")
    }
}

function Get-SamAttVerifierRequiredRelativeFiles {
    return @(
        "package.json",
        "backend\src\modules\deployment\cli-stage.ts",
        "backend\src\config\release.ts",
        "backend\src\config\env.ts",
        "backend\src\config\rootResolver.ts",
        "backend\src\database\adapter.ts",
        "backend\src\database\cli-preflight.ts",
        "backend\src\modules\deployment\releasePolicy.ts",
        "backend\src\modules\deployment\isolatedStaging.ts",
        "backend\src\modules\deployment\releaseSelection.ts",
        "backend\src\modules\deployment\githubUpdateCenter.ts",
        "backend\src\modules\deployment\jobStore.ts",
        "backend\src\modules\audit\service.ts",
        "backend\src\utils\crypto.ts",
        "backend\src\utils\logger.ts",
        "node_modules\tsx\dist\loader.mjs",
        "node_modules\tsx\package.json",
        "node_modules\esbuild\package.json",
        "node_modules\dotenv\package.json",
        "node_modules\mysql2\package.json",
        "node_modules\mysql2\promise.js"
    )
}

function Invoke-SamAttSubtreeRobocopyMirror {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$SourceDir,
        [Parameter(Mandatory = $true)][string]$DestDir,
        [string[]]$ExcludeRootDirs = @(".git", "tests"),
        [string[]]$ExcludeFilePatterns = @(".env", ".env.local", ".env.production", "*.key", "*.crt", "*.sqlite", "*.sqlite-wal", "*.sqlite-shm"),
        [string]$FailureCode = "SUBTREE_ROBOCOPY_FAILED"
    )
    if (-not (Test-Path -LiteralPath $SourceDir -PathType Container)) {
        throw "${FailureCode}: Source subtree '$SourceDir' does not exist."
    }
    Assert-SamAttUnifiedNoReparsePoint -TargetPath $SourceDir -FailureCode $FailureCode
    if (-not (Test-Path -LiteralPath $DestDir -PathType Container)) {
        New-Item -ItemType Directory -Path $DestDir -Force | Out-Null
    }

    $srcCanonical = [System.IO.Path]::GetFullPath($SourceDir).TrimEnd('\', '/')
    $dstCanonical = [System.IO.Path]::GetFullPath($DestDir).TrimEnd('\', '/')

    # Only exclude caller-specified subdirectories relative to this subtree (never root Config/Logs/Certs/Tools/State)
    # so backend\src\config\ and package internal config\ folders are always preserved intact.
    $xdArgs = New-Object System.Collections.Generic.List[string]
    $seenXd = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($dirName in $ExcludeRootDirs) {
        if ([string]::IsNullOrWhiteSpace($dirName)) { continue }
        foreach ($rootBase in @($srcCanonical, $dstCanonical)) {
            $fullExcl = Join-Path $rootBase $dirName
            if ($seenXd.Add($fullExcl)) {
                [void]$xdArgs.Add($fullExcl)
            }
        }
    }

    $roboArgs = New-Object System.Collections.Generic.List[string]
    [void]$roboArgs.Add($srcCanonical)
    [void]$roboArgs.Add($dstCanonical)
    [void]$roboArgs.Add("/MIR")
    [void]$roboArgs.Add("/XJ")
    [void]$roboArgs.Add("/R:2")
    [void]$roboArgs.Add("/W:1")
    if ($xdArgs.Count -gt 0) {
        [void]$roboArgs.Add("/XD")
        foreach ($x in $xdArgs) { [void]$roboArgs.Add($x) }
    }
    if ($null -ne $ExcludeFilePatterns -and $ExcludeFilePatterns.Count -gt 0) {
        [void]$roboArgs.Add("/XF")
        foreach ($xf in $ExcludeFilePatterns) { [void]$roboArgs.Add($xf) }
    }
    [void]$roboArgs.Add("/NFL")
    [void]$roboArgs.Add("/NDL")
    [void]$roboArgs.Add("/NJH")
    [void]$roboArgs.Add("/NJS")
    [void]$roboArgs.Add("/NC")
    [void]$roboArgs.Add("/NS")

    $roboRes = Invoke-SamAttNativeCommand -Executable "robocopy.exe" -Arguments $roboArgs.ToArray() -WorkingDirectory $srcCanonical -AllowNonZeroExit -FailureCode $FailureCode
    if ($roboRes.ExitCode -ge 8) {
        throw "${FailureCode}: Subtree Robocopy failed with exit code $($roboRes.ExitCode).`n$($roboRes.SafeOut)`n$($roboRes.SafeErr)"
    }
    $global:LASTEXITCODE = 0
}

function Test-SamAttUpdateVerifierComplete {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$VerifierDir,
        [switch]$CheckNoReparsePoint
    )

    $missingItems = New-Object System.Collections.Generic.List[string]
    $reparseViolations = New-Object System.Collections.Generic.List[string]
    $secretViolations = New-Object System.Collections.Generic.List[string]
    $checkedPaths = New-Object System.Collections.Generic.List[string]
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)

    $cliPath = Join-Path $VerifierDir "backend\src\modules\deployment\cli-stage.ts"
    $tsxLoader = Join-Path $VerifierDir "node_modules\tsx\dist\loader.mjs"

    if ([string]::IsNullOrWhiteSpace($VerifierDir) -or (-not (Test-Path -LiteralPath $VerifierDir -PathType Container))) {
        [void]$missingItems.Add("Update\Engine\verifier")
        return [PSCustomObject]@{
            Complete          = $false
            VerifierDir       = $VerifierDir
            CliStagePath      = $cliPath
            TsxLoaderPath     = $tsxLoader
            MissingItems      = $missingItems.ToArray()
            ReparseViolations = $reparseViolations.ToArray()
            SecretViolations  = $secretViolations.ToArray()
            CheckedPaths      = $checkedPaths.ToArray()
            FailureCode       = "WORKER_VERIFIER_MISSING"
            FailureReason     = ("Trusted verifier directory is missing at '" + $VerifierDir + "'.")
        }
    }

    if ($CheckNoReparsePoint) {
        try {
            Assert-SamAttUnifiedNoReparsePoint -TargetPath $VerifierDir -FailureCode "WORKER_VERIFIER_SYMLINK_FORBIDDEN"
            [void]$checkedPaths.Add($VerifierDir)
        } catch {
            [void]$reparseViolations.Add($_.Exception.Message)
        }
    }

    $requiredRelFiles = @(Get-SamAttVerifierRequiredRelativeFiles)

    foreach ($relFile in $requiredRelFiles) {
        $absFile = Join-Path $VerifierDir $relFile
        if (-not (Test-Path -LiteralPath $absFile -PathType Leaf)) {
            [void]$missingItems.Add($relFile)
        } elseif ($CheckNoReparsePoint) {
            try {
                Assert-SamAttUnifiedNoReparsePoint -TargetPath $absFile -FailureCode "WORKER_VERIFIER_SYMLINK_FORBIDDEN"
                [void]$checkedPaths.Add($absFile)
            } catch {
                [void]$reparseViolations.Add($_.Exception.Message)
            }
        }
    }

    # Verify zero forbidden secret files leaked into verifier directory tree
    $backendCheckRoot = Join-Path $VerifierDir "backend"
    foreach ($secretCand in @((Join-Path $VerifierDir ".env"), (Join-Path $VerifierDir "Config\.env"))) {
        if (Test-Path -LiteralPath $secretCand) {
            [void]$secretViolations.Add($secretCand)
        }
    }
    if (Test-Path -LiteralPath $backendCheckRoot -PathType Container) {
        $leakedBackendSecrets = @(Get-ChildItem -LiteralPath $backendCheckRoot -Include @(".env", ".env.local", ".env.production", "*.key", "*.crt") -Recurse -File -Force -ErrorAction SilentlyContinue)
        foreach ($lbs in $leakedBackendSecrets) {
            [void]$secretViolations.Add($lbs.FullName)
        }
    }

    # Verify native @esbuild platform binary package and transitive runtime dependencies
    $verifierModulesDir = Join-Path $VerifierDir "node_modules"
    $esbuildScopeDir = Join-Path $verifierModulesDir "@esbuild"
    $esbuildBinCount = 0
    if (Test-Path -LiteralPath $esbuildScopeDir -PathType Container) {
        $esbuildBinCount = @(Get-ChildItem -LiteralPath $esbuildScopeDir -Filter "package.json" -Recurse -File -ErrorAction SilentlyContinue).Count
    }
    if ($esbuildBinCount -lt 1) {
        [void]$missingItems.Add("node_modules\@esbuild\*")
    }

    if (Test-Path -LiteralPath $verifierModulesDir -PathType Container) {
        $verifierNmCanonical = [System.IO.Path]::GetFullPath($verifierModulesDir).TrimEnd('\', '/')
        $depQueue = New-Object 'System.Collections.Generic.Queue[string]'
        $depSeen = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::Ordinal)
        foreach ($seedPkg in @("tsx", "esbuild", "dotenv", "mysql2")) {
            if ($depSeen.Add($seedPkg)) {
                $depQueue.Enqueue($seedPkg)
            }
        }
        while ($depQueue.Count -gt 0) {
            $curPkg = $depQueue.Dequeue()
            $curRel = ($curPkg -replace '/', '\')
            $curPkgDir = Join-Path $verifierModulesDir $curRel
            $curPkgJson = Join-Path $curPkgDir "package.json"
            if (-not (Test-Path -LiteralPath $curPkgJson -PathType Leaf)) {
                $missingTag = "node_modules\" + $curRel
                if (-not $missingItems.Contains($missingTag)) {
                    [void]$missingItems.Add($missingTag)
                }
                continue
            }
            $pkgDirsToInspect = New-Object System.Collections.Generic.List[object]
            [void]$pkgDirsToInspect.Add([PSCustomObject]@{ PkgDir = $curPkgDir; JsonPath = $curPkgJson })
            $nestedNm = Join-Path $curPkgDir "node_modules"
            if (Test-Path -LiteralPath $nestedNm -PathType Container) {
                $nestedJsonFiles = @(Get-ChildItem -LiteralPath $nestedNm -Filter "package.json" -Recurse -File -ErrorAction SilentlyContinue)
                foreach ($nj in $nestedJsonFiles) {
                    [void]$pkgDirsToInspect.Add([PSCustomObject]@{ PkgDir = $nj.DirectoryName; JsonPath = $nj.FullName })
                }
            }
            foreach ($inspectTarget in $pkgDirsToInspect) {
                try {
                    $pObj = [System.IO.File]::ReadAllText($inspectTarget.JsonPath, $utf8NoBom) | ConvertFrom-Json
                    if ($null -ne $pObj -and $null -ne $pObj.PSObject.Properties["dependencies"] -and $null -ne $pObj.dependencies) {
                        foreach ($dProp in $pObj.dependencies.PSObject.Properties) {
                            $depName = [string]$dProp.Name
                            if ([string]::IsNullOrWhiteSpace($depName)) { continue }
                            $depRel = ($depName -replace '/', '\')
                            $resolvedLocally = $false
                            $walkDir = [System.IO.Path]::GetFullPath($inspectTarget.PkgDir).TrimEnd('\', '/')
                            while (-not [string]::IsNullOrWhiteSpace($walkDir) -and $walkDir.StartsWith($verifierNmCanonical, [System.StringComparison]::OrdinalIgnoreCase)) {
                                $candNm = Join-Path $walkDir "node_modules"
                                if ($candNm.Equals($verifierNmCanonical, [System.StringComparison]::OrdinalIgnoreCase)) { break }
                                $candDepJson = Join-Path (Join-Path $candNm $depRel) "package.json"
                                if (Test-Path -LiteralPath $candDepJson -PathType Leaf) {
                                    $resolvedLocally = $true
                                    break
                                }
                                $walkDir = Split-Path -Parent $walkDir
                            }
                            if ($resolvedLocally) { continue }
                            if ($depSeen.Add($depName)) {
                                $depQueue.Enqueue($depName)
                            }
                        }
                    }
                } catch {
                    $corruptTag = "corrupt:" + $inspectTarget.JsonPath
                    if (-not $missingItems.Contains($corruptTag)) {
                        [void]$missingItems.Add($corruptTag)
                    }
                }
            }
        }
    }

    $isComplete = ($missingItems.Count -eq 0 -and $reparseViolations.Count -eq 0 -and $secretViolations.Count -eq 0)
    $failureCode = ""
    $failureReason = ""
    if (-not $isComplete) {
        if ($secretViolations.Count -gt 0) {
            $failureCode = "WORKER_VERIFIER_SECRET_FORBIDDEN"
            $failureReason = ("Forbidden secret file(s) found inside verifier '" + $VerifierDir + "': " + ($secretViolations.ToArray() -join ", "))
        } elseif ($reparseViolations.Count -gt 0 -and $missingItems.Count -eq 0) {
            $failureCode = "WORKER_VERIFIER_SYMLINK_FORBIDDEN"
            $failureReason = ($reparseViolations.ToArray() -join " | ")
        } elseif ($missingItems.Contains("backend\src\modules\deployment\cli-stage.ts")) {
            $failureCode = "WORKER_VERIFIER_MISSING"
            $failureReason = ("Trusted verifier entry point missing in '" + $VerifierDir + "': " + ($missingItems.ToArray() -join ", "))
        } else {
            $failureCode = "WORKER_VERIFIER_DEPENDENCY_MISSING"
            $failureReason = ("Trusted verifier dependencies incomplete in '" + $VerifierDir + "': " + ($missingItems.ToArray() -join ", "))
        }
    }

    return [PSCustomObject]@{
        Complete          = $isComplete
        VerifierDir       = $VerifierDir
        CliStagePath      = $cliPath
        TsxLoaderPath     = $tsxLoader
        MissingItems      = $missingItems.ToArray()
        ReparseViolations = $reparseViolations.ToArray()
        SecretViolations  = $secretViolations.ToArray()
        CheckedPaths      = $checkedPaths.ToArray()
        FailureCode       = $failureCode
        FailureReason     = $failureReason
    }
}

function Sync-SamAttUpdateEngineFiles {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]$Paths,
        [Parameter(Mandatory = $true)][string]$SourceRoot,
        [switch]$DryRun
    )

    if ([string]::IsNullOrWhiteSpace($SourceRoot) -or (-not (Test-Path -LiteralPath $SourceRoot -PathType Container))) {
        throw "UPDATE_ENGINE_SOURCE_MISSING: Source root '$SourceRoot' does not exist."
    }

    $resolvedSource = [System.IO.Path]::GetFullPath($SourceRoot).TrimEnd('\', '/')
    $engineDir = $Paths.UpdateEngineDir
    $engineScriptsDir = Join-Path $engineDir "scripts"
    $verifierDir = $Paths.UpdateWorkerVerifierDir
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)

    # Resolve candidate source folders (self-contained package root, installed ApplicationRoot, or AppDir)
    $scriptsBase = Join-Path $resolvedSource "scripts"
    if (-not (Test-Path -LiteralPath (Join-Path $scriptsBase "UpdateWorker.ps1") -PathType Leaf)) {
        $altScripts = Join-Path $Paths.ApplicationRoot "scripts"
        if (Test-Path -LiteralPath (Join-Path $altScripts "UpdateWorker.ps1") -PathType Leaf) {
            $scriptsBase = $altScripts
        } elseif (Test-Path -LiteralPath (Join-Path $Paths.AppDir "scripts\UpdateWorker.ps1") -PathType Leaf) {
            $scriptsBase = Join-Path $Paths.AppDir "scripts"
        }
    }

    $requiredScriptPairs = @(
        @{ Src = (Join-Path $scriptsBase "UpdateWorker.ps1");                  Dst = (Join-Path $engineDir "UpdateWorker.ps1");                  Required = $true },
        @{ Src = (Join-Path $scriptsBase "Register_UpdateWorker.ps1");         Dst = (Join-Path $engineDir "Register_UpdateWorker.ps1");         Required = $true },
        @{ Src = (Join-Path $scriptsBase "BootstrapRuntime.ps1");              Dst = (Join-Path $engineScriptsDir "BootstrapRuntime.ps1");       Required = $true },
        @{ Src = (Join-Path $scriptsBase "RootResolver.ps1");                  Dst = (Join-Path $engineScriptsDir "RootResolver.ps1");           Required = $true },
        @{ Src = (Join-Path $scriptsBase "LifecycleLock.ps1");                 Dst = (Join-Path $engineScriptsDir "LifecycleLock.ps1");          Required = $true },
        @{ Src = (Join-Path $scriptsBase "ReleaseIdentity.ps1");               Dst = (Join-Path $engineScriptsDir "ReleaseIdentity.ps1");        Required = $true },
        @{ Src = (Join-Path $scriptsBase "Backup.ps1");                        Dst = (Join-Path $engineDir "Backup.ps1");                        Required = $false },
        @{ Src = (Join-Path $scriptsBase "Update.ps1");                        Dst = (Join-Path $engineDir "Update.ps1");                        Required = $false },
        @{ Src = (Join-Path $scriptsBase "HealthCheck.ps1");                   Dst = (Join-Path $engineDir "HealthCheck.ps1");                   Required = $false },
        @{ Src = (Join-Path $scriptsBase "Stage_Build_Sam_Att.ps1");           Dst = (Join-Path $engineDir "Stage_Build_Sam_Att.ps1");           Required = $false },
        @{ Src = (Join-Path $scriptsBase "migration\Deploy_Sam_Att.ps1");      Dst = (Join-Path $engineDir "Deploy_Sam_Att.ps1");                Required = $false },
        @{ Src = (Join-Path $scriptsBase "migration\Rollback_Sam_Att.ps1");    Dst = (Join-Path $engineDir "Rollback_Sam_Att.ps1");              Required = $false },
        @{ Src = (Join-Path $scriptsBase "migration\Backup_Sam_Att.ps1");      Dst = (Join-Path $engineDir "Backup_Sam_Att.ps1");                Required = $false },
        @{ Src = (Join-Path $scriptsBase "migration\HealthCheck_Sam_Att.ps1"); Dst = (Join-Path $engineDir "HealthCheck_Sam_Att.ps1");           Required = $false }
    )

    $missingRequired = New-Object System.Collections.Generic.List[string]
    foreach ($item in $requiredScriptPairs) {
        if ($item.Required -and (-not (Test-Path -LiteralPath $item.Src -PathType Leaf))) {
            [void]$missingRequired.Add($item.Src)
        }
    }
    if ($missingRequired.Count -gt 0) {
        throw ("UPDATE_ENGINE_FILES_MISSING: Required worker script(s) not found: " + ($missingRequired.ToArray() -join ", "))
    }

    # Locate backend verifier source (cli-stage.ts & modules) and tsx/mysql2/dotenv node_modules
    $backendSourceRoot = ""
    foreach ($candBackendRoot in @($resolvedSource, $Paths.AppDir)) {
        if ([string]::IsNullOrWhiteSpace($candBackendRoot)) { continue }
        if (Test-Path -LiteralPath (Join-Path $candBackendRoot "backend\src\modules\deployment\cli-stage.ts") -PathType Leaf) {
            $backendSourceRoot = $candBackendRoot
            break
        }
    }

    $srcNodeModules = ""
    foreach ($nmRootCand in @($backendSourceRoot, $resolvedSource, $Paths.AppDir)) {
        if ([string]::IsNullOrWhiteSpace($nmRootCand)) { continue }
        $nmCand = Join-Path $nmRootCand "node_modules"
        if (Test-Path -LiteralPath (Join-Path $nmCand "tsx\dist\loader.mjs") -PathType Leaf) {
            $srcNodeModules = $nmCand
            break
        }
    }

    $copiedFiles = New-Object System.Collections.Generic.List[string]
    $verifierStaged = $false
    $verifierCheck = $null

    if (-not $DryRun) {
        Assert-SamAttUnifiedNoReparsePoint -TargetPath $engineDir -FailureCode "UPDATE_ENGINE_SYMLINK_FORBIDDEN"
        foreach ($d in @($engineDir, $engineScriptsDir, $verifierDir)) {
            if (-not (Test-Path -LiteralPath $d -PathType Container)) {
                New-Item -ItemType Directory -Path $d -Force | Out-Null
            }
        }
        foreach ($item in $requiredScriptPairs) {
            if (Test-Path -LiteralPath $item.Src -PathType Leaf) {
                Assert-SamAttUnifiedNoReparsePoint -TargetPath $item.Src -FailureCode "UPDATE_ENGINE_SYMLINK_FORBIDDEN"
                Copy-Item -LiteralPath $item.Src -Destination $item.Dst -Force
                [void]$copiedFiles.Add($item.Dst)
            }
        }

        if (-not [string]::IsNullOrWhiteSpace($backendSourceRoot)) {
            $verDstBackend = Join-Path $verifierDir "backend\src"
            $verDstModules = Join-Path $verifierDir "node_modules"
            New-Item -ItemType Directory -Path $verDstBackend -Force | Out-Null
            Invoke-SamAttSubtreeRobocopyMirror -SourceDir (Join-Path $backendSourceRoot "backend\src") -DestDir $verDstBackend -ExcludeRootDirs @(".git", ".github", "tests") -FailureCode "VERIFIER_BACKEND_MIRROR_FAILED"
            foreach ($metaFile in @("package.json", "tsconfig.json")) {
                $mfSrc = Join-Path $backendSourceRoot $metaFile
                if (Test-Path -LiteralPath $mfSrc -PathType Leaf) {
                    Copy-Item -LiteralPath $mfSrc -Destination (Join-Path $verifierDir $metaFile) -Force
                }
            }

            if (-not [string]::IsNullOrWhiteSpace($srcNodeModules)) {
                New-Item -ItemType Directory -Path $verDstModules -Force | Out-Null
                $pkgQueue = New-Object 'System.Collections.Generic.Queue[string]'
                $pkgVisited = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::Ordinal)
                foreach ($seedPkg in @("tsx", "esbuild", "dotenv", "mysql2", "get-tsconfig", "resolve-pkg-maps")) {
                    if ($pkgVisited.Add($seedPkg)) {
                        $pkgQueue.Enqueue($seedPkg)
                    }
                }
                while ($pkgQueue.Count -gt 0) {
                    $pkgName = $pkgQueue.Dequeue()
                    $pkgRel = ($pkgName -replace '/', '\')
                    $pSrc = Join-Path $srcNodeModules $pkgRel
                    if (-not (Test-Path -LiteralPath $pSrc -PathType Container)) { continue }
                    $pDst = Join-Path $verDstModules $pkgRel
                    $pDstParent = Split-Path -Parent $pDst
                    if (-not [string]::IsNullOrWhiteSpace($pDstParent) -and (-not (Test-Path -LiteralPath $pDstParent -PathType Container))) {
                        New-Item -ItemType Directory -Path $pDstParent -Force | Out-Null
                    }
                    Invoke-SamAttSubtreeRobocopyMirror -SourceDir $pSrc -DestDir $pDst -ExcludeRootDirs @(".cache", ".git") -FailureCode "VERIFIER_NODE_MODULE_MIRROR_FAILED"

                    $jsonFilesToWalk = New-Object System.Collections.Generic.List[string]
                    $rootPkgJson = Join-Path $pSrc "package.json"
                    if (Test-Path -LiteralPath $rootPkgJson -PathType Leaf) {
                        [void]$jsonFilesToWalk.Add($rootPkgJson)
                    }
                    $nestedModDir = Join-Path $pSrc "node_modules"
                    if (Test-Path -LiteralPath $nestedModDir -PathType Container) {
                        foreach ($nestedPkgJson in @(Get-ChildItem -LiteralPath $nestedModDir -Filter "package.json" -Recurse -File -ErrorAction SilentlyContinue)) {
                            [void]$jsonFilesToWalk.Add($nestedPkgJson.FullName)
                        }
                    }
                    foreach ($pjPath in $jsonFilesToWalk) {
                        try {
                            $pjObj = [System.IO.File]::ReadAllText($pjPath, $utf8NoBom) | ConvertFrom-Json
                            if ($null -eq $pjObj) { continue }
                            if ($null -ne $pjObj.PSObject.Properties["dependencies"] -and $null -ne $pjObj.dependencies) {
                                foreach ($depProp in $pjObj.dependencies.PSObject.Properties) {
                                    $depName = [string]$depProp.Name
                                    if ((-not [string]::IsNullOrWhiteSpace($depName)) -and $pkgVisited.Add($depName)) {
                                        $pkgQueue.Enqueue($depName)
                                    }
                                }
                            }
                            if ($null -ne $pjObj.PSObject.Properties["optionalDependencies"] -and $null -ne $pjObj.optionalDependencies) {
                                foreach ($optProp in $pjObj.optionalDependencies.PSObject.Properties) {
                                    $optName = [string]$optProp.Name
                                    if ([string]::IsNullOrWhiteSpace($optName)) { continue }
                                    $optSrc = Join-Path $srcNodeModules ($optName -replace '/', '\')
                                    if ((Test-Path -LiteralPath $optSrc -PathType Container) -and $pkgVisited.Add($optName)) {
                                        $pkgQueue.Enqueue($optName)
                                    }
                                }
                            }
                        } catch {
                            # Ignore malformed auxiliary package metadata
                        }
                    }
                }
                $esbuildScope = Join-Path $srcNodeModules "@esbuild"
                if (Test-Path -LiteralPath $esbuildScope -PathType Container) {
                    Invoke-SamAttSubtreeRobocopyMirror -SourceDir $esbuildScope -DestDir (Join-Path $verDstModules "@esbuild") -ExcludeRootDirs @(".cache", ".git") -FailureCode "VERIFIER_ESBUILD_MIRROR_FAILED"
                }
            }
        }
        $verifierCheck = Test-SamAttUpdateVerifierComplete -VerifierDir $verifierDir -CheckNoReparsePoint
        $verifierStaged = [bool]$verifierCheck.Complete
    }

    return [PSCustomObject]@{
        Synced               = (-not $DryRun)
        DryRun               = [bool]$DryRun
        UpdateEngineDir      = $engineDir
        WorkerScriptPath     = (Join-Path $engineDir "UpdateWorker.ps1")
        VerifierDir          = $verifierDir
        VerifierCliPath      = (Join-Path $verifierDir "backend\src\modules\deployment\cli-stage.ts")
        VerifierTsxPath      = (Join-Path $verifierDir "node_modules\tsx\dist\loader.mjs")
        VerifierStaged       = $verifierStaged
        VerifierMissing      = if ($null -ne $verifierCheck) { $verifierCheck.MissingItems } else { @() }
        VerifierFailureCode  = if ($null -ne $verifierCheck) { $verifierCheck.FailureCode } else { "" }
        CopiedFilesCount     = $copiedFiles.Count
        CopiedFiles          = $copiedFiles.ToArray()
    }
}

function Test-SamAttWorkerSecurityBoundary {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]$Paths,
        [string]$ServiceAccount = "NT AUTHORITY\NetworkService",
        [string]$NodeExecutablePath = "",
        [switch]$RequireVerifier,
        [switch]$RequirePrivateRuntime,
        [switch]$AllowLegacySystemRuntime,
        [string]$ExpectedNodeVersion = ""
    )

    $violations = New-Object System.Collections.Generic.List[string]
    $checkedPaths = New-Object System.Collections.Generic.List[string]
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $runtimeConsts = Get-SamAttRuntimeConstants
    $effExpectedArch = $runtimeConsts.TargetNodeArch
    $effExpectedVersion = if (-not [string]::IsNullOrWhiteSpace($ExpectedNodeVersion)) { $ExpectedNodeVersion } else { $runtimeConsts.TargetNodeVersion }

    $ps51Exe = Join-Path $PSHOME "powershell.exe"
    if (-not (Test-Path -LiteralPath $ps51Exe -PathType Leaf)) {
        [void]$violations.Add("PS51_HOST_MISSING: PowerShell host not found at '$ps51Exe'.")
    } else {
        try {
            Assert-SamAttUnifiedNoReparsePoint -TargetPath $ps51Exe -FailureCode "PS51_HOST_SYMLINK_FORBIDDEN"
            [void]$checkedPaths.Add($ps51Exe)
        } catch {
            [void]$violations.Add($_.Exception.Message)
        }
    }

    # Resolve & verify Node runtime
    $nodeRes = Resolve-SamAttPreferredNodeRuntime -Paths $Paths -ExplicitNodeExe $NodeExecutablePath -RequirePrivateRuntime:$RequirePrivateRuntime -AllowLegacySystemRuntime:$AllowLegacySystemRuntime -ExpectedArch $effExpectedArch -ExpectedVersion $effExpectedVersion -VerifyManifest:$RequirePrivateRuntime
    if (-not $nodeRes.Found) {
        [void]$violations.Add(("WORKER_NODE_RUNTIME_INVALID: " + $nodeRes.FailureReason))
    } else {
        try {
            Assert-SamAttUnifiedNoReparsePoint -TargetPath $nodeRes.ExecutablePath -FailureCode "WORKER_NODE_SYMLINK_FORBIDDEN"
            [void]$checkedPaths.Add($nodeRes.ExecutablePath)
        } catch {
            [void]$violations.Add($_.Exception.Message)
        }
    }

    # Verify Update\Engine & mandatory worker scripts exist and contain zero reparse points
    $requiredWorkerFiles = @(
        $Paths.UpdateEngineDir,
        $Paths.UpdateWorkerScriptPath,
        (Join-Path $Paths.UpdateEngineDir "scripts\BootstrapRuntime.ps1"),
        (Join-Path $Paths.UpdateEngineDir "scripts\RootResolver.ps1"),
        (Join-Path $Paths.UpdateEngineDir "scripts\LifecycleLock.ps1"),
        (Join-Path $Paths.UpdateEngineDir "scripts\ReleaseIdentity.ps1")
    )
    foreach ($wf in $requiredWorkerFiles) {
        if (-not (Test-Path -LiteralPath $wf)) {
            [void]$violations.Add(("WORKER_ENGINE_FILE_MISSING: Required trusted worker asset missing at '" + $wf + "'."))
        } else {
            try {
                Assert-SamAttUnifiedNoReparsePoint -TargetPath $wf -FailureCode "WORKER_ENGINE_SYMLINK_FORBIDDEN"
                [void]$checkedPaths.Add($wf)
            } catch {
                [void]$violations.Add($_.Exception.Message)
            }
        }
    }

    # Verifier integrity (canonical nested V1.4 layout + complete backend & node_modules closure)
    $verifierAudit = Test-SamAttUpdateVerifierComplete -VerifierDir $Paths.UpdateWorkerVerifierDir -CheckNoReparsePoint
    $verifierPresent = [bool]$verifierAudit.Complete
    foreach ($cp in $verifierAudit.CheckedPaths) {
        [void]$checkedPaths.Add($cp)
    }
    foreach ($rv in $verifierAudit.ReparseViolations) {
        [void]$violations.Add($rv)
    }
    if ($RequireVerifier -and (-not $verifierPresent)) {
        if ($verifierAudit.ReparseViolations.Count -eq 0 -or $verifierAudit.MissingItems.Count -gt 0) {
            [void]$violations.Add(($verifierAudit.FailureCode + ": " + $verifierAudit.FailureReason))
        }
    }

    # Verify Update\Policy\approved-releases.json (no reparse point, schemaVersion=1, autoUpdate=false)
    if (-not (Test-Path -LiteralPath $Paths.ApprovedReleasesPath -PathType Leaf)) {
        [void]$violations.Add(("APPROVED_POLICY_MISSING: Approved release policy missing at '" + $Paths.ApprovedReleasesPath + "'."))
    } else {
        try {
            Assert-SamAttUnifiedNoReparsePoint -TargetPath $Paths.ApprovedReleasesPath -FailureCode "POLICY_SYMLINK_FORBIDDEN"
            [void]$checkedPaths.Add($Paths.ApprovedReleasesPath)
            $polObj = [System.IO.File]::ReadAllText($Paths.ApprovedReleasesPath, $utf8NoBom) | ConvertFrom-Json
            $autoProp = $polObj.PSObject.Properties["autoUpdate"]
            if ($null -eq $autoProp -or (-not ($autoProp.Value -is [bool])) -or $autoProp.Value -ne $false) {
                [void]$violations.Add("AUTO_UPDATE_POLICY_VIOLATION: approved-releases.json must strictly keep autoUpdate=false.")
            }
            if ($null -eq $polObj.PSObject.Properties["approvedReleases"]) {
                [void]$violations.Add("APPROVED_POLICY_SCHEMA_INVALID: approved-releases.json is missing approvedReleases array.")
            }
        } catch {
            [void]$violations.Add(("APPROVED_POLICY_INVALID: " + $_.Exception.Message))
        }
    }

    # Check Config\.env for reparse points if present
    if (Test-Path -LiteralPath $Paths.EnvFilePath -PathType Leaf) {
        try {
            Assert-SamAttUnifiedNoReparsePoint -TargetPath $Paths.EnvFilePath -FailureCode "ENV_SYMLINK_FORBIDDEN"
            [void]$checkedPaths.Add($Paths.EnvFilePath)
        } catch {
            [void]$violations.Add($_.Exception.Message)
        }
    }

    # Check that unprivileged ServiceAccount (when not LocalSystem) CANNOT write to Update\Engine, Update\Policy, or Runtime\Node
    $svcPrincipal = $null
    try {
        $svcPrincipal = Resolve-SamAttAclPrincipalSid -AccountName $ServiceAccount -FailureCode "ACL_IDENTITY_UNRESOLVED"
    } catch {
        [void]$violations.Add($_.Exception.Message)
    }

    if ($null -ne $svcPrincipal -and $svcPrincipal.SidValue -ne "S-1-5-18" -and $svcPrincipal.SidValue -ne "S-1-5-32-544") {
        $writeMask = (
            [Int64][System.Security.AccessControl.FileSystemRights]::WriteData -bor
            [Int64][System.Security.AccessControl.FileSystemRights]::AppendData -bor
            [Int64][System.Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor
            [Int64][System.Security.AccessControl.FileSystemRights]::Delete -bor
            [Int64][System.Security.AccessControl.FileSystemRights]::ChangePermissions -bor
            [Int64][System.Security.AccessControl.FileSystemRights]::TakeOwnership
        )
        foreach ($protectedDir in @($Paths.UpdateEngineDir, $Paths.UpdatePolicyDir, $Paths.RuntimeNodeDir)) {
            if (-not (Test-Path -LiteralPath $protectedDir -PathType Container)) { continue }
            try {
                $acl = Get-Acl -LiteralPath $protectedDir -ErrorAction Stop
                $rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
                foreach ($r in $rules) {
                    if ($null -eq $r -or $null -eq $r.IdentityReference) { continue }
                    if ($r.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { continue }
                    $rSid = $r.IdentityReference.Value.ToUpperInvariant()
                    if ($rSid -eq $svcPrincipal.SidValue -or $rSid -eq "S-1-1-0" -or $rSid -eq "S-1-5-11" -or $rSid -eq "S-1-5-32-545") {
                        if (([Int64]$r.FileSystemRights -band $writeMask) -ne 0) {
                            [void]$violations.Add(("UNPRIVILEGED_WRITE_FORBIDDEN: Protected privileged boundary '" + $protectedDir + "' grants write/delete rights to SID '" + $rSid + "'."))
                        }
                    }
                }
            } catch {
                [void]$violations.Add(("ACL_AUDIT_FAILED: Unable to audit ACL on '" + $protectedDir + "': " + $_.Exception.Message))
            }
        }
    }

    return [PSCustomObject]@{
        Passed             = ($violations.Count -eq 0)
        PowerShellHost     = $ps51Exe
        NodeExecutable     = $nodeRes.ExecutablePath
        NodeVersion        = $nodeRes.Version
        NodeArchitecture   = $nodeRes.Architecture
        NodeIsPrivate      = $nodeRes.IsPrivate
        NodeComplianceMode = $nodeRes.ComplianceMode
        RuntimeVerified    = [bool]$nodeRes.Found
        VerifierPresent    = $verifierPresent
        ServiceSid         = if ($null -ne $svcPrincipal) { $svcPrincipal.SidValue } else { "" }
        CheckedPaths       = $checkedPaths.ToArray()
        Violations         = $violations.ToArray()
    }
}


