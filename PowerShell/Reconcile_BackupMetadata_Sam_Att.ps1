<#
.SYNOPSIS
    Sam_Att V2 Standalone - Easy Deployment Kit PowerShell Wrapper for Reconcile_BackupMetadata_Sam_Att.ps1
.DESCRIPTION
    Delegates directly to the canonical Reconcile_BackupMetadata_Sam_Att.ps1 utility in the
    package root without duplicating business logic. Declares the exact parameter contract for
    Windows PowerShell 5.1 named parameter forwarding.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [string]$BackupRootDir = "D:\Backups\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$SnapshotDir = "",
    [string]$ApprovedReleasesPath = "",
    [string]$LockFilePath = "",
    [string]$AuditLogPath = "",
    [string]$ConfirmReconciliation = "",
    [ValidateSet("", "PreValidationRead", "OriginalPreservation", "AtomicReplaceBeforeMutation", "AfterManifestBeforeSha256", "DuringLastKnownGood", "PostWriteVerification", "UnrecoverableRecovery", "AuditLogWrite")]
    [string]$TestFaultInjectionPhase = "",
    [switch]$Apply,
    [switch]$UpdateLastKnownGood,
    [switch]$NonInteractive,
    [switch]$DryRun,
    [switch]$Json
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$canonicalScript = Join-Path $repoRoot "Reconcile_BackupMetadata_Sam_Att.ps1"
if (-not (Test-Path -LiteralPath $canonicalScript)) {
    throw "CANONICAL_SCRIPT_MISSING: Could not find $canonicalScript"
}

& $canonicalScript @PSBoundParameters
exit $LASTEXITCODE
