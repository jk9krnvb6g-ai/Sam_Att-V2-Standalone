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

function Resolve-SamAttPreferredNodeRuntime {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]$Paths,
        [string]$ExplicitNodeExe = ""
    )

    $candidates = New-Object System.Collections.Generic.List[string]
    if (-not [string]::IsNullOrWhiteSpace($ExplicitNodeExe)) {
        [void]$candidates.Add($ExplicitNodeExe)
    }
    if (-not [string]::IsNullOrWhiteSpace($env:SAM_ATT_RUNTIME_NODE_PATH)) {
        [void]$candidates.Add($env:SAM_ATT_RUNTIME_NODE_PATH)
    }
    [void]$candidates.Add((Join-Path $Paths.RuntimeNodeDir "node.exe"))

    $pathCmd = Get-Command node -ErrorAction SilentlyContinue
    if ($null -ne $pathCmd -and -not [string]::IsNullOrWhiteSpace($pathCmd.Source)) {
        [void]$candidates.Add($pathCmd.Source)
    }
    [void]$candidates.Add("C:\Program Files\nodejs\node.exe")
    [void]$candidates.Add("D:\Program Files\nodejs\node.exe")

    foreach ($cand in $candidates) {
        if ([string]::IsNullOrWhiteSpace($cand) -or (-not (Test-Path -LiteralPath $cand -PathType Leaf))) {
            continue
        }
        try {
            $verRaw = & $cand -v 2>$null
            $verClean = [string]$verRaw
            $verClean = $verClean.Trim().TrimStart('v', 'V')
            $major = 0
            if ([int]::TryParse(($verClean.Split('.')[0]), [ref]$major)) {
                if ($major -ge 22 -and $major -lt 27) {
                    $isPrivate = $cand.StartsWith($Paths.RuntimeNodeDir, [System.StringComparison]::OrdinalIgnoreCase)
                    return [PSCustomObject]@{
                        Found          = $true
                        ExecutablePath = [System.IO.Path]::GetFullPath($cand)
                        Version        = "v$verClean"
                        IsPrivate      = $isPrivate
                    }
                }
            }
        } catch {
            # continue to next candidate
        }
    }

    return [PSCustomObject]@{
        Found          = $false
        ExecutablePath = ""
        Version        = ""
        IsPrivate      = $false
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
