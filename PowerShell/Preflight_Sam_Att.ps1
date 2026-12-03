<#
.SYNOPSIS
    Sam_Att V2 Standalone - Organized PowerShell Entrypoint: Preflight_Sam_Att.ps1 (SAM-DEV V1.3 FINAL EDITION)
.DESCRIPTION
    Declares the exact parameter contract of canonical root Preflight_Sam_Att.ps1 and forwards
    @PSBoundParameters by name so direct PowerShell 5.1 invocations bind named parameters
    and switches deterministically.
#>
[CmdletBinding()]
param(
    [string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [string]$BackupDir = "D:\Backups\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$NodeExecutablePath = "",
    [int]$HttpsPort = 4101,
    [string]$MysqlHost = "10.1.0.201",
    [int]$MysqlPort = 3306,
    [int]$MinFreeSpaceGB = 5,
    [string[]]$ScannerIps = @("10.2.0.51", "10.2.0.52", "10.2.0.53"),
    [switch]$AllowPortOccupiedBySamAtt,
    [switch]$SkipDatabaseSchemaCheck,
    [switch]$SkipScannerPing,
    [switch]$Json
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$canonicalScript = Join-Path $repoRoot "Preflight_Sam_Att.ps1"
if (-not (Test-Path -LiteralPath $canonicalScript)) {
    throw "CANONICAL_SCRIPT_MISSING: Could not find $canonicalScript"
}
& $canonicalScript @PSBoundParameters
exit $LASTEXITCODE
