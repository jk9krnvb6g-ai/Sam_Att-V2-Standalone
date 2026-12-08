<#
.SYNOPSIS
    Sam_Att V2 Standalone - Organized PowerShell Entrypoint: Rollback_Sam_Att.ps1 (SAM-DEV V1.3 FINAL EDITION)
.DESCRIPTION
    Declares the exact parameter contract of canonical root Rollback_Sam_Att.ps1 and forwards
    @PSBoundParameters by name so both BAT\Rollback_Sam_Att.bat (powershell.exe -File) and direct
    PowerShell 5.1 invocations bind named parameters and switches deterministically.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [string]$BackupRootDir = "D:\Backups\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$SnapshotDir = "",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$HostName = "10.2.0.23",
    [int]$HttpsPort = 4101,
    [string]$LockFilePath = "",
    [string]$ParentLockId = "",
    [string]$ApprovedReleasesPath = "",
    [string[]]$AppliedSchemaVersions = @(),
    [switch]$RequireDatabaseRuntimeVerification,
    [switch]$RequireApprovedRelease,
    [switch]$UseLastKnownGood,
    [switch]$DryRun,
    [switch]$SkipServiceRestart
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$canonicalScript = Join-Path $repoRoot "Rollback_Sam_Att.ps1"
if (-not (Test-Path -LiteralPath $canonicalScript)) {
    throw "CANONICAL_SCRIPT_MISSING: Could not find $canonicalScript"
}
& $canonicalScript @PSBoundParameters
exit $LASTEXITCODE
