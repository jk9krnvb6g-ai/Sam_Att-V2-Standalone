<#
.SYNOPSIS
    Sam_Att V2 Standalone - Safe Windows Service Restart Script (SAM-DEV V1.3 FINAL EDITION)
.DESCRIPTION
    Safely restarts ONLY the SamAttV2Standalone Windows Service under the Shared Atomic
    Lifecycle Lock (D:\Deployments\Sam_Att\lifecycle.lock), preventing concurrent Restart
    during an active Update, Rollback, or Backup.
    After restarting SamAttV2Standalone, runs strict HealthCheck_Sam_Att.ps1 to verify:
    - Windows Service status is Running
    - TCP Port 4101 is bound by SamAttV2Standalone process tree
    - HTTPS /api/Sam_Att/health/live and /api/Sam_Att/health/ready return 200 OK
    - Database connectivity and actual installed Commit SHA match release-manifest.json
    Safety Invariants:
    - Never touches ProcurementStandalone, IIS, or global node.exe processes
    - Never modifies Config\.env, Certs, or MySQL database
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$HostName = "10.2.0.23",
    [int]$HttpsPort = 4101,
    [int]$TimeoutSec = 30,
    [string]$ParentLockId = "",
    [switch]$SkipHealthCheck,
    [switch]$DryRun,
    [switch]$Json
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$AppDir       = Join-Path $SamAttRoot "App"
$LogsDir      = Join-Path $SamAttRoot "Logs"
$LockFilePath = Join-Path $DeploymentsDir "lifecycle.lock"
$DeployLog    = Join-Path $LogsDir "deployment.log"
$isDryRunMode = ($DryRun -or $WhatIfPreference)

$toolkitRoot = if (Test-Path -LiteralPath (Join-Path $PSScriptRoot "scripts\LifecycleLock.ps1")) {
    $PSScriptRoot
} elseif (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $PSScriptRoot) "scripts\LifecycleLock.ps1")) {
    Split-Path -Parent $PSScriptRoot
} else {
    $AppDir
}

$bootstrapHelper = Join-Path $toolkitRoot "scripts\BootstrapRuntime.ps1"
if (Test-Path -LiteralPath $bootstrapHelper) {
    . $bootstrapHelper
}

function Write-RestartLog {
    param([string]$Message, [string]$Level = "INFO")
    if (Get-Command Write-SamAttDeployLog -ErrorAction SilentlyContinue) {
        if (-not $Json) {
            Write-SamAttDeployLog -Message $Message -LogFilePath $DeployLog -Level $Level
        }
    } elseif (-not $Json) {
        Write-Host "[$Level] $Message"
    }
}

$expectedVersion = ""
$expectedCommit  = ""
$manifestPath = if (Test-Path -LiteralPath (Join-Path $AppDir "release-manifest.json")) {
    Join-Path $AppDir "release-manifest.json"
} elseif (Test-Path -LiteralPath (Join-Path $toolkitRoot "release-manifest.json")) {
    Join-Path $toolkitRoot "release-manifest.json"
} else {
    ""
}

if (-not [string]::IsNullOrWhiteSpace($manifestPath) -and (Test-Path -LiteralPath $manifestPath)) {
    try {
        $mObj = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($mObj.version) { $expectedVersion = [string]$mObj.version }
        if ($mObj.commitSha -and [string]$mObj.commitSha -ne "unknown") { $expectedCommit = [string]$mObj.commitSha }
    } catch {}
}

if ($isDryRunMode) {
    $dryResult = [ordered]@{
        ok              = $true
        dryRun          = $true
        operation       = "RESTART"
        serviceName     = $ServiceName
        samAttRoot      = $SamAttRoot
        lockFilePath    = $LockFilePath
        httpsPort       = $HttpsPort
        hostName        = $HostName
        expectedVersion = $expectedVersion
        expectedCommit  = $expectedCommit
        databaseTouched = $false
        timestamp       = (Get-Date).ToUniversalTime().ToString("o")
    }
    if ($Json) {
        Write-Output ($dryResult | ConvertTo-Json -Depth 5)
    } else {
        Write-Host "=================================================================" -ForegroundColor Yellow
        Write-Host " [DRY-RUN / WHATIF] Sam_Att V2 Standalone - Service Restart" -ForegroundColor Yellow
        Write-Host "=================================================================" -ForegroundColor Yellow
        Write-Host " Target Service   : $ServiceName (ONLY)"
        Write-Host " Lifecycle Lock   : $LockFilePath"
        Write-Host " HealthCheck URL  : https://${HostName}:${HttpsPort}/api/Sam_Att/health/ready"
        Write-Host " Expected Version : $(if ($expectedVersion) { $expectedVersion } else { '(auto)' })"
        Write-Host " Expected Commit  : $(if ($expectedCommit) { $expectedCommit } else { '(auto)' })"
        Write-Host " Zero services or lock files were modified." -ForegroundColor Green
    }
    exit 0
}

$lifecycleLockModule = Join-Path $toolkitRoot "scripts\LifecycleLock.ps1"
if (-not (Test-Path -LiteralPath $lifecycleLockModule)) {
    throw "LIFECYCLE_LOCK_ENGINE_MISSING: Could not find scripts\LifecycleLock.ps1"
}
. $lifecycleLockModule

$lockHandle = Acquire-AtomicLifecycleLock -Path $LockFilePath -Operation "RESTART" -InheritedLockId $ParentLockId

try {
    Write-RestartLog -Message "=================================================================" -Level "STEP"
    Write-RestartLog -Message " Sam_Att V2 Standalone - Safe Windows Service Restart (SAM-DEV V1.3)" -Level "STEP"
    Write-RestartLog -Message "=================================================================" -Level "STEP"

    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($null -eq $svc) {
        throw "SERVICE_NOT_REGISTERED: Windows Service '$ServiceName' is not installed on this server."
    }

    Write-RestartLog -Message "[1/3] Stopping Windows Service '$ServiceName' (Current Status: $($svc.Status))..." -Level "STEP"
    if ($svc.Status -ne "Stopped") {
        Stop-Service -Name $ServiceName -Force -ErrorAction Stop
        $stopWaitSec = 0
        while ($stopWaitSec -lt 15) {
            $checkSvc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
            if ($null -ne $checkSvc -and $checkSvc.Status -eq "Stopped") { break }
            Start-Sleep -Seconds 1
            $stopWaitSec++
        }
    }
    Write-RestartLog -Message "  Windows Service '$ServiceName' stopped cleanly." -Level "INFO"

    Write-RestartLog -Message "[2/3] Starting Windows Service '$ServiceName'..." -Level "STEP"
    Start-Service -Name $ServiceName -ErrorAction Stop
    Start-Sleep -Seconds 4
    $afterSvc = Get-Service -Name $ServiceName -ErrorAction Stop
    if ($afterSvc.Status -ne "Running") {
        throw "SERVICE_RESTART_FAILED: Windows Service '$ServiceName' status is '$($afterSvc.Status)' (expected Running)."
    }
    Write-RestartLog -Message "  Windows Service '$ServiceName' is Running." -Level "SUCCESS"

    if (-not $SkipHealthCheck) {
        Write-RestartLog -Message "[3/3] Running Strict Post-Restart Health Check (HTTPS ${HostName}:${HttpsPort})..." -Level "STEP"
        $healthScript = Join-Path $toolkitRoot "HealthCheck_Sam_Att.ps1"
        if (-not (Test-Path -LiteralPath $healthScript)) {
            $healthScript = Join-Path $AppDir "HealthCheck_Sam_Att.ps1"
        }
        if (-not (Test-Path -LiteralPath $healthScript)) {
            throw "HEALTHCHECK_SCRIPT_MISSING: HealthCheck_Sam_Att.ps1 not found."
        }
        $hcArgs = @{
            HostName        = $HostName
            Port            = $HttpsPort
            ServiceName     = $ServiceName
            AppDir          = $(if (Test-Path -LiteralPath $AppDir) { $AppDir } else { $toolkitRoot })
            ExpectedVersion = $expectedVersion
            ExpectedCommit  = $expectedCommit
            TimeoutSec      = $TimeoutSec
        }
        & $healthScript @hcArgs
        if ($LASTEXITCODE -ne 0) {
            throw "POST_RESTART_HEALTHCHECK_FAILED: Service '$ServiceName' restarted, but strict HTTPS/Database/Commit HealthCheck failed (ExitCode=$LASTEXITCODE)."
        }
        Write-RestartLog -Message "  Post-Restart Health Check PASSED." -Level "SUCCESS"
    } else {
        Write-RestartLog -Message "[3/3] Post-Restart Health Check skipped (-SkipHealthCheck)." -Level "WARN"
    }

    $resultObj = [ordered]@{
        ok              = $true
        dryRun          = $false
        operation       = "RESTART"
        serviceName     = $ServiceName
        serviceStatus   = "Running"
        httpsPort       = $HttpsPort
        hostName        = $HostName
        expectedVersion = $expectedVersion
        expectedCommit  = $expectedCommit
        databaseTouched = $false
        timestamp       = (Get-Date).ToUniversalTime().ToString("o")
    }

    if ($Json) {
        Write-Output ($resultObj | ConvertTo-Json -Depth 5)
    } else {
        Write-RestartLog -Message "=================================================================" -Level "SUCCESS"
        Write-RestartLog -Message " Sam_Att V2 Standalone Restart Completed Successfully." -Level "SUCCESS"
        Write-RestartLog -Message "=================================================================" -Level "SUCCESS"
    }
    exit 0
} catch {
    $errMsg = $_.Exception.Message
    Write-RestartLog -Message "RESTART_ERROR: $errMsg" -Level "ERROR"
    if ($Json) {
        $errObj = [ordered]@{
            ok        = $false
            operation = "RESTART"
            error     = $errMsg
            timestamp = (Get-Date).ToUniversalTime().ToString("o")
        }
        Write-Output ($errObj | ConvertTo-Json -Depth 4)
    }
    exit 1
} finally {
    Release-AtomicLifecycleLock -Path $LockFilePath -LockHandle $lockHandle
}
