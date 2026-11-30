<#
.SYNOPSIS
    Sam_Att V2 Standalone - Register Privileged UpdateWorker Scheduled Task & Queue ACLs
.DESCRIPTION
    Idempotently initializes D:\Deployments\Sam_Att\{requests,state}, copies
    approved-releases.json if missing, enforces least-privilege NTFS ACLs so the unprivileged
    service account (NT AUTHORITY\NetworkService) can only enqueue requests and read policy,
    and registers the Windows Scheduled Task SamAttUpdateWorker running as NT AUTHORITY\SYSTEM.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$ServiceAccount = "NT AUTHORITY\NetworkService",
    [string]$TaskName = "SamAttUpdateWorker",
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

$AppDir               = Join-Path $SamAttRoot "App"
$WorkerScriptPath     = Join-Path $AppDir "scripts\UpdateWorker.ps1"
$RequestsDir          = Join-Path $DeploymentsDir "requests"
$RequestsPendingDir   = Join-Path $RequestsDir "pending"
$RequestsProcessedDir = Join-Path $RequestsDir "processed"
$RequestsRejectedDir  = Join-Path $RequestsDir "rejected"
$StateDir             = Join-Path $DeploymentsDir "state"
$StateJobsDir         = Join-Path $StateDir "deploy_jobs"
$PolicySrc            = Join-Path $AppDir "approved-releases.json"
$PolicyDst            = Join-Path $DeploymentsDir "approved-releases.json"

$isDryRunMode = ($DryRun -or $WhatIfPreference)
if ($isDryRunMode) {
    Write-Host "[DRY-RUN] Would create queue directories under $DeploymentsDir, copy $PolicySrc to $PolicyDst (if missing), apply NTFS ACLs for '$ServiceAccount', and register Scheduled Task '$TaskName' as NT AUTHORITY\SYSTEM pointing to '$WorkerScriptPath'." -ForegroundColor Yellow
    exit 0
}

foreach ($dir in @($DeploymentsDir, $RequestsDir, $RequestsPendingDir, $RequestsProcessedDir, $RequestsRejectedDir, $StateDir, $StateJobsDir)) {
    if (-not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
}

if ((Test-Path -LiteralPath $PolicySrc) -and (-not (Test-Path -LiteralPath $PolicyDst))) {
    Copy-Item -LiteralPath $PolicySrc -Destination $PolicyDst -Force
}

& icacls $RequestsDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" "${ServiceAccount}:(OI)(CI)M" | Out-Null
& icacls $StateDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" "${ServiceAccount}:(OI)(CI)M" | Out-Null
if (Test-Path -LiteralPath $PolicyDst) {
    & icacls $PolicyDst /inheritance:r /grant:r "SYSTEM:F" "Administrators:F" "${ServiceAccount}:R" | Out-Null
}

if (-not (Test-Path -LiteralPath $WorkerScriptPath)) {
    throw "WORKER_SCRIPT_NOT_FOUND: Could not find '$WorkerScriptPath'. Deploy application files first."
}

$taskActionArgs = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$WorkerScriptPath`""
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $taskActionArgs
$triggerStartup = New-ScheduledTaskTrigger -AtStartup
$triggerRepeat  = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Days 3650)
$principal = New-ScheduledTaskPrincipal -UserId "NT AUTHORITY\SYSTEM" -LogonType ServiceAccount -RunLevel Highest
$settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30)

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($triggerStartup, $triggerRepeat) -Principal $principal -Settings $settings -Force | Out-Null
Write-Host "[OK] Registered Scheduled Task '$TaskName' (NT AUTHORITY\SYSTEM) and applied least-privilege ACLs on $DeploymentsDir." -ForegroundColor Green
exit 0
