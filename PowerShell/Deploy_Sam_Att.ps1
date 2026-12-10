<#
.SYNOPSIS
    Sam_Att V2 Standalone - Organized PowerShell Entrypoint: Deploy_Sam_Att.ps1 (SAM-DEV V1.3 FINAL EDITION)
.DESCRIPTION
    Declares the exact parameter contract of canonical root Deploy_Sam_Att.ps1 and forwards
    @PSBoundParameters by name so direct PowerShell 5.1 invocations bind named parameters
    and switches deterministically.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [string]$BackupRootDir = "D:\Backups\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$ServiceName = "SamAttV2Standalone",
    [string]$Branch = "main",
    [string]$TargetCommit = "",
    [Alias("ReleaseId")]
    [string]$ApprovedReleaseId = "",
    [string]$ApprovedReleasesPath = "",
    [string]$StagedReleaseDir = "",
    [Alias("ArtifactArchivePath")]
    [string]$SourceArchivePath = "",
    [string]$SourceDirectory = "",
    [string]$RepositoryUrl = "",
    [string]$HostName = "10.2.0.23",
    [int]$HttpsPort = 4101,
    [string]$NodeExecutablePath = "",
    [string]$LockFilePath = "",
    [string]$ParentLockId = "",
    [string]$LogFilePath = "",
    [string]$AncestryProofPath = "",
    [switch]$ActivateOnly,
    [switch]$ForceNpmInstall,
    [switch]$SkipGitPull,
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$canonicalScript = Join-Path $repoRoot "Deploy_Sam_Att.ps1"
if (-not (Test-Path -LiteralPath $canonicalScript)) {
    throw "CANONICAL_SCRIPT_MISSING: Could not find $canonicalScript"
}
& $canonicalScript @PSBoundParameters
exit $LASTEXITCODE
