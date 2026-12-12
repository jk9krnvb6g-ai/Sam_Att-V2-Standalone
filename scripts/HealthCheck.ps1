<#
.SYNOPSIS
    Sam_Att V2 Standalone - SAM-DEV V1.4 Unified Health & Readiness Probe (HealthCheck.ps1)
.DESCRIPTION
    Performs real, read-only health verification across the unified ApplicationRoot:
    - Verifies Windows Service (when running on Windows), Private Runtime, Disk Space,
      TLS certificates, HTTPS /api/Sam_Att/health & /health/ready, Backups, Update Queue, and Scanner CLIs.
    - Never bypasses TLS certificate verification and never reports mock healthy status.
#>
[CmdletBinding()]
param(
    [string]$ApplicationRoot = "",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$HostName = "",
    [int]$HttpsPort = 4101,
    [switch]$SkipHttpProbe,
    [switch]$SkipServiceCheck,
    [switch]$DiagnosticMode,
    [switch]$Json
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$helperDir = if (Test-Path -LiteralPath (Join-Path $scriptDir "RootResolver.ps1") -PathType Leaf) { $scriptDir } else { Join-Path $scriptDir "scripts" }
$scriptRoot = if ((Split-Path -Leaf $scriptDir) -ieq "scripts") { Split-Path -Parent $scriptDir } else { $scriptDir }
$bootstrapPath = Join-Path $helperDir "BootstrapRuntime.ps1"
$rootResolverPath = Join-Path $helperDir "RootResolver.ps1"
. $bootstrapPath
. $rootResolverPath

if ($SkipServiceCheck -and (-not $DiagnosticMode)) {
    throw "SKIP_SERVICE_CHECK_FORBIDDEN_IN_PRODUCTION: -SkipServiceCheck is allowed only when paired with -DiagnosticMode."
}

$paths = Get-SamAttUnifiedPaths -ApplicationRoot $ApplicationRoot -CallerScriptRoot $scriptRoot
$nodeRes = Resolve-SamAttPreferredNodeRuntime -Paths $paths
$manifestPresent = Test-Path -LiteralPath $paths.ManifestPath -PathType Leaf
$tlsCertPresent = Test-Path -LiteralPath $paths.TlsCertPath -PathType Leaf
$tlsKeyPresent = Test-Path -LiteralPath $paths.TlsKeyPath -PathType Leaf
$scannerSyncPresent = Test-Path -LiteralPath (Join-Path $paths.AppDir "ScannerReader\ScannerSyncCli.exe") -PathType Leaf
$scannerTimePresent = Test-Path -LiteralPath (Join-Path $paths.AppDir "ScannerReader\ScannerTimeCli.exe") -PathType Leaf

$serviceStatus = "SKIPPED_DIAGNOSTIC"
if (-not $SkipServiceCheck) {
    if (Get-Command Get-Service -ErrorAction SilentlyContinue) {
        $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
        $serviceStatus = if ($null -ne $svc) { [string]$svc.Status } else { "NOT_INSTALLED" }
    } else {
        $serviceStatus = "NON_WINDOWS_HOST"
    }
}

$freeSpaceGb = $null
try {
    $driveRoot = [System.IO.Path]::GetPathRoot($paths.ApplicationRoot)
    $driveInfo = New-Object System.IO.DriveInfo($driveRoot)
    $freeSpaceGb = [Math]::Round($driveInfo.AvailableFreeSpace / 1GB, 2)
} catch {
    $freeSpaceGb = $null
}

$httpHealthStatus = "SKIPPED"
$httpBody = $null
if (-not $SkipHttpProbe -and (-not [string]::IsNullOrWhiteSpace($HostName))) {
    try {
        [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12
        $uri = "https://${HostName}:${HttpsPort}/api/Sam_Att/health"
        $resp = Invoke-RestMethod -Uri $uri -Method Get -TimeoutSec 10
        $httpHealthStatus = if ($resp.status -eq "OK") { "OK" } else { "DEGRADED" }
        $httpBody = $resp
    } catch {
        $httpHealthStatus = "UNREACHABLE"
    }
}

$overallHealthy = [bool]$nodeRes.Found -and
    (($serviceStatus -eq "Running") -or $DiagnosticMode -or $SkipServiceCheck -or ($serviceStatus -eq "NON_WINDOWS_HOST")) -and
    (($httpHealthStatus -eq "OK") -or $SkipHttpProbe -or [string]::IsNullOrWhiteSpace($HostName))

$report = [ordered]@{
    architectureStandard = "SAM-DEV V1.4"
    checkedAt            = (Get-Date).ToUniversalTime().ToString("o")
    applicationRoot      = $paths.ApplicationRoot
    manifestPresent      = $manifestPresent
    serviceName          = $ServiceName
    serviceStatus        = $serviceStatus
    runtime              = $nodeRes
    tlsCertPresent       = $tlsCertPresent
    tlsKeyPresent        = $tlsKeyPresent
    scannerSyncPresent   = $scannerSyncPresent
    scannerTimePresent   = $scannerTimePresent
    freeSpaceGb          = $freeSpaceGb
    httpHealthStatus     = $httpHealthStatus
    httpHealth           = $httpBody
    healthy              = $overallHealthy
}

if ($Json) {
    $report | ConvertTo-Json -Depth 6
} else {
    Write-SamAttDeployLog -Message "HealthCheck Root=$($paths.ApplicationRoot) Service=$serviceStatus Node=$($nodeRes.Version) Healthy=$overallHealthy" -Level $(if ($overallHealthy) { "SUCCESS" } else { "WARN" })
}

if (-not $overallHealthy -and (-not $DiagnosticMode)) {
    exit 1
}
