<#
.SYNOPSIS
    Sam_Att V2 Standalone - SAM-DEV V1.4 Scoped Uninstaller (Uninstall.ps1)
.DESCRIPTION
    Safely stops and removes ONLY the SamAttV2Standalone Windows Service and optionally
    removable App/Runtime directories inside ApplicationRoot under LifecycleLock.
    - Strictly preserves Data, Backups, Config, and Certs by default.
    - Never modifies MariaDB production database, IIS, or co-hosted hospital applications.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$ApplicationRoot = "",
    [string]$ServiceName = "SamAttV2Standalone",
    [switch]$RemoveAppAndRuntime,
    [switch]$ConfirmUninstall,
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

$isDryRun = ($DryRun -or $WhatIfPreference)
$paths = Get-SamAttUnifiedPaths -ApplicationRoot $ApplicationRoot -CallerScriptRoot $scriptRoot

if (-not $ConfirmUninstall -and (-not $isDryRun)) {
    throw "UNINSTALL_CONFIRMATION_REQUIRED: Pass -ConfirmUninstall to uninstall Windows service '$ServiceName'."
}

$lockHandle = $null
$actions = New-Object System.Collections.Generic.List[string]
try {
    if (-not $isDryRun) {
        $lockHandle = Acquire-AtomicLifecycleLock -Path $paths.LifecycleLockPath -Operation "UNINSTALL_V14"
    }

    if (Get-Command Get-Service -ErrorAction SilentlyContinue) {
        $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
        if ($null -ne $svc) {
            if (-not $isDryRun) {
                if ($svc.Status -ne "Stopped") {
                    Stop-Service -Name $ServiceName -Force -ErrorAction Stop
                }
                & sc.exe delete $ServiceName | Out-Null
                $global:LASTEXITCODE = 0
            }
            [void]$actions.Add("RemoveWindowsService:$ServiceName")
        }
    }

    if ($RemoveAppAndRuntime) {
        foreach ($dir in @($paths.AppDir, $paths.RuntimeDir)) {
            if (Test-Path -LiteralPath $dir) {
                Assert-SamAttUnifiedNoReparsePoint -TargetPath $dir -FailureCode "SYMLINK_OR_JUNCTION_FORBIDDEN"
                if (-not $isDryRun) {
                    Remove-Item -LiteralPath $dir -Recurse -Force
                }
                [void]$actions.Add("RemoveDirectory:$dir")
            }
        }
    }

    $result = [ordered]@{
        architectureStandard = "SAM-DEV V1.4"
        applicationRoot      = $paths.ApplicationRoot
        serviceName          = $ServiceName
        preservedDirectories = @($paths.ConfigDir, $paths.CertsDir, $paths.DataDir, $paths.BackupsDir)
        actions              = $actions
        dryRun               = $isDryRun
        ok                   = $true
    }
    if ($Json) {
        $result | ConvertTo-Json -Depth 5
    } else {
        Write-SamAttDeployLog -Message "Uninstall completed cleanly (Data/Backups/Config/Certs preserved) [DryRun=$isDryRun]" -Level "SUCCESS"
    }
} finally {
    if ($null -ne $lockHandle) {
        Release-AtomicLifecycleLock -Path $paths.LifecycleLockPath -LockHandle $lockHandle
    }
}
