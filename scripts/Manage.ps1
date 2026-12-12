<#
.SYNOPSIS
    Sam_Att V2 Standalone - SAM-DEV V1.4 Unified Service & Operations Manager (Manage.ps1)
.DESCRIPTION
    Provides centralized management scoped strictly to SamAttV2Standalone under ApplicationRoot:
    - Actions: Status, Start, Stop, Restart, Logs, VerifyPolicy, QueueStatus
    - Never calls taskkill /F /IM node.exe or touches co-hosted hospital applications.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$ApplicationRoot = "",
    [ValidateSet("Status", "Start", "Stop", "Restart", "Logs", "VerifyPolicy", "QueueStatus")]
    [string]$Action = "Status",
    [string]$ServiceName = "SamAttV2Standalone",
    [int]$TailLines = 50,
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

$serviceState = "NOT_REGISTERED_OR_LINUX"
$svcObj = $null
if (Get-Command Get-Service -ErrorAction SilentlyContinue) {
    $svcObj = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($null -ne $svcObj) {
        $serviceState = [string]$svcObj.Status
    } else {
        $serviceState = "NOT_INSTALLED"
    }
}

$lockHandle = $null
try {
    if ($Action -in @("Start", "Stop", "Restart") -and (-not $isDryRun)) {
        if ($null -eq $svcObj) {
            throw "SERVICE_NOT_FOUND: Windows Service '$ServiceName' is not registered."
        }
        $lockHandle = Acquire-AtomicLifecycleLock -Path $paths.LifecycleLockPath -Operation "MANAGE_$($Action.ToUpperInvariant())"
        if ($Action -eq "Stop" -or $Action -eq "Restart") {
            Stop-Service -Name $ServiceName -Force -ErrorAction Stop
        }
        if ($Action -eq "Start" -or $Action -eq "Restart") {
            Start-Service -Name $ServiceName -ErrorAction Stop
        }
        $svcObj.Refresh()
        $serviceState = [string]$svcObj.Status
    }

    $logEntries = @()
    if ($Action -eq "Logs" -and (Test-Path -LiteralPath $paths.LogsDir)) {
        $latestLog = Get-ChildItem -LiteralPath $paths.LogsDir -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if ($null -ne $latestLog) {
            $rawLines = Get-Content -LiteralPath $latestLog.FullName -Tail $TailLines -ErrorAction SilentlyContinue
            $logEntries = $rawLines | ForEach-Object { Protect-SamAttLogText -Text $_ }
        }
    }

    $pendingCount = 0
    if (Test-Path -LiteralPath $paths.UpdatePendingDir) {
        $pendingCount = @(Get-ChildItem -LiteralPath $paths.UpdatePendingDir -Filter "*.json" -File -ErrorAction SilentlyContinue).Length
    }

    $policyValid = $false
    $autoUpdateDisabled = $false
    if (Test-Path -LiteralPath $paths.ApprovedReleasesPath -PathType Leaf) {
        try {
            $pol = [System.IO.File]::ReadAllText($paths.ApprovedReleasesPath, [System.Text.UTF8Encoding]::new($false)) | ConvertFrom-Json
            $autoUpdateDisabled = ($pol.autoUpdate -eq $false)
            $policyValid = $autoUpdateDisabled -and (-not [string]::IsNullOrWhiteSpace([string]$pol.allowedRepository))
        } catch {
            $policyValid = $false
        }
    }

    $output = [ordered]@{
        architectureStandard = "SAM-DEV V1.4"
        action               = $Action
        applicationRoot      = $paths.ApplicationRoot
        serviceName          = $ServiceName
        serviceStatus        = $serviceState
        pendingUpdateCount   = $pendingCount
        policyValid          = $policyValid
        autoUpdateDisabled   = $autoUpdateDisabled
        logTail              = $logEntries
        dryRun               = $isDryRun
    }

    if ($Json) {
        $output | ConvertTo-Json -Depth 5
    } else {
        Write-SamAttDeployLog -Message "Manage ($Action): Service=$ServiceName Status=$serviceState PendingUpdates=$pendingCount PolicyValid=$policyValid" -Level "INFO"
    }
} finally {
    if ($null -ne $lockHandle) {
        Release-AtomicLifecycleLock -Path $paths.LifecycleLockPath -LockHandle $lockHandle
    }
}
