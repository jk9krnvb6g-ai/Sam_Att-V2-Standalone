<#
.SYNOPSIS
    Sam_Att V2 Standalone - Organized PowerShell Entrypoint: Uninstall_Sam_Att.ps1 (SAM-DEV V1.3 FINAL EDITION)
.DESCRIPTION
    Declares the exact parameter contract of canonical root Uninstall_Sam_Att.ps1 and forwards
    @PSBoundParameters by name so direct PowerShell 5.1 invocations bind named parameters
    and switches deterministically.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$RootDir = "D:\WebApps\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$LockFilePath = "",
    [string]$ParentLockId = "",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$FirewallRuleDisplayName = "Sam_Att V2 HTTPS 4101",
    [switch]$RemoveFirewallRule,
    [switch]$RemoveAppDirectory,
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$canonicalScript = Join-Path $repoRoot "Uninstall_Sam_Att.ps1"
if (-not (Test-Path -LiteralPath $canonicalScript)) {
    throw "CANONICAL_SCRIPT_MISSING: Could not find $canonicalScript"
}
& $canonicalScript @PSBoundParameters
exit $LASTEXITCODE
