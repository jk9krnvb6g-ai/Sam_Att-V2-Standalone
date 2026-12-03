<#
.SYNOPSIS
    Sam_Att V2 Standalone - Organized PowerShell Entrypoint: Install_Sam_Att.ps1 (SAM-DEV V1.3 FINAL EDITION)
.DESCRIPTION
    Declares the exact parameter contract of canonical root Install_Sam_Att.ps1 and forwards
    @PSBoundParameters by name so both BAT\Install_Sam_Att.bat (powershell.exe -File) and direct
    PowerShell 5.1 invocations bind named parameters and switches deterministically.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [ValidateSet("FreshInstall", "Upgrade", "Repair", "PreflightOnly")]
    [string]$Mode = "FreshInstall",
    [string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [string]$BackupDir = "D:\Backups\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$NodeExecutablePath = "",
    [int]$HttpsPort = 4101,
    [string]$ServerIpSan = "10.2.0.23",
    [string]$DbHost = "10.1.0.201",
    [int]$DbPort = 3306,
    [string]$DbName = "samchuk_attendance_v2",
    [string]$DbUser = "sam_att_app",
    [string]$DbPassword = "",
    [switch]$ConfirmDatabaseTarget,
    [string]$HosOfficeHost = "10.1.0.201",
    [int]$HosOfficePort = 3306,
    [string]$HosOfficeDbName = "hosoffice",
    [string]$HosOfficeUser = "hosoffice_readonly",
    [string]$HosOfficePassword = "",
    [string]$FirewallRemoteAddress = "",
    [string]$ServiceAccount = "NT AUTHORITY\NetworkService",
    [string]$TrustInternalCaCertPath = "",
    [switch]$GenerateSelfSignedCertIfMissing,
    [switch]$TrustGeneratedCertInLocalMachineRoot,
    [switch]$EnableScannerAutoScheduler,
    [switch]$NonInteractive,
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$canonicalScript = Join-Path $repoRoot "Install_Sam_Att.ps1"
if (-not (Test-Path -LiteralPath $canonicalScript)) {
    throw "CANONICAL_SCRIPT_MISSING: Could not find $canonicalScript"
}
& $canonicalScript @PSBoundParameters
exit $LASTEXITCODE
