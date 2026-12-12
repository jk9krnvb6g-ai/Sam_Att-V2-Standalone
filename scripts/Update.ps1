<#
.SYNOPSIS
    Sam_Att V2 Standalone - Operator One-Command Update & Rollback Wrapper (SAM-DEV V1.2)
.DESCRIPTION
    Provides the canonical single-command CLI entry point (Update.ps1) required by SAM-DEV V1.2:
    - Update.ps1                         -> Safe non-destructive application upgrade of latest approved release
    - Update.ps1 -TargetCommit <40-hex>  -> Deploy exact approved commit SHA
    - Update.ps1 -SourceArchivePath ...  -> Deploy offline/downloaded release archive verified by SHA-256
    - Update.ps1 -Rollback               -> Pre-stop SHA-256 verified rollback (Rollback_Sam_Att.ps1)
    - Update.ps1 -DryRun                 -> Preview planned actions without touching disk or service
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
    [Alias("ArtifactArchivePath")]
    [string]$SourceArchivePath = "",
    [string]$SourceDirectory = "",
    [string]$StagedReleaseDir = "",
    [string]$HostName = "10.2.0.23",
    [int]$HttpsPort = 4101,
    [string]$NodeExecutablePath = "",
    [string]$SnapshotDir = "",
    [string]$LogFilePath = "",
    [string]$AncestryProofPath = "",
    [switch]$Rollback,
    [switch]$UseLastKnownGood,
    [switch]$ForceNpmInstall,
    [switch]$SkipGitPull,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

foreach ($candidateRef in @($TargetCommit, $ApprovedReleaseId)) {
    if (-not [string]::IsNullOrWhiteSpace($candidateRef)) {
        $trimmedRef = $candidateRef.Trim()
        if ($trimmedRef -match '^(?i)(main|master|latest|head|origin/main|origin/master|prod|production|develop|dev)$') {
            throw "FLOATING_REF_FORBIDDEN: SAM-DEV V1.3 strictly prohibits updating from floating reference '$trimmedRef'. Specify an exact 40-character approved Git commit SHA (-TargetCommit <40-hex>) or approved ReleaseId."
        }
    }
}

$isDryRunMode = ($DryRun -or $WhatIfPreference)
$appDir       = Join-Path $SamAttRoot "App"
$logsRootDir  = Join-Path $DeploymentsDir "logs"

$toolkitHasScriptsDir = (Test-Path -LiteralPath (Join-Path $PSScriptRoot "BootstrapRuntime.ps1") -PathType Leaf) -or (Test-Path -LiteralPath (Join-Path $PSScriptRoot "scripts") -PathType Container)
$bootstrapHelper = if (Test-Path -LiteralPath (Join-Path $PSScriptRoot "BootstrapRuntime.ps1") -PathType Leaf) { Join-Path $PSScriptRoot "BootstrapRuntime.ps1" } else { Join-Path $PSScriptRoot "scripts\BootstrapRuntime.ps1" }
if ((-not (Test-Path -LiteralPath $bootstrapHelper -PathType Leaf)) -and (-not $toolkitHasScriptsDir)) {
    $bootstrapHelper = Join-Path $appDir "scripts\BootstrapRuntime.ps1"
}
if (-not (Test-Path -LiteralPath $bootstrapHelper -PathType Leaf)) {
    throw "BOOTSTRAP_HELPER_MISSING: Could not find scripts\BootstrapRuntime.ps1"
}
. $bootstrapHelper
if ($null -eq (Get-Command -Name "Assert-SamAttMandatoryFunctionsLoaded" -CommandType Function -ErrorAction SilentlyContinue)) {
    throw "MANDATORY_DEPENDENCY_MISSING: scripts\BootstrapRuntime.ps1 failed to define Assert-SamAttMandatoryFunctionsLoaded."
}
[void](Assert-SamAttMandatoryFunctionsLoaded -Context "Update.ps1" -FunctionNames @(
    "Assert-SamAttCoHostedIsolation",
    "Assert-SamAttPathNoReparsePointHierarchy",
    "Resolve-SamAttPrincipalSecurityIdentifier",
    "Test-SamAttDirectoryAccessRulesCompliant",
    "Test-SamAttServiceIdentityLockProbe",
    "Initialize-SamAttScannerStateDirectory",
    "Assert-SamAttStateDirectoryResultContract",
    "Assert-SamAttScannerOperationsQuiescent",
    "Resolve-SamAttNodeRuntime",
    "Resolve-SamAttTrustedVerifierRuntime",
    "Invoke-SamAttForwardAncestryCheck"
))
[void](Assert-SamAttCoHostedIsolation -CandidatePath $SamAttRoot -ServiceName $ServiceName -HttpsPort $HttpsPort)

if ([string]::IsNullOrWhiteSpace($LogFilePath)) {
    $opTag = if ($Rollback) { "rollback" } else { "upgrade" }
    $stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd_HHmmss")
    $LogFilePath = Join-Path $logsRootDir "${opTag}_${stamp}_$PID.log"
}

Push-Location $PSScriptRoot
try {
    $toolkitRepoRoot = if ((Split-Path -Leaf $PSScriptRoot) -ieq "scripts") { Split-Path -Parent $PSScriptRoot } else { $PSScriptRoot }
    if ($Rollback) {
        $rollbackScript = $(if (Test-Path -LiteralPath (Join-Path $PSScriptRoot "migration\Rollback_Sam_Att.ps1") -PathType Leaf) { Join-Path $PSScriptRoot "migration\Rollback_Sam_Att.ps1" } elseif (Test-Path -LiteralPath (Join-Path $PSScriptRoot "scripts\migration\Rollback_Sam_Att.ps1") -PathType Leaf) { Join-Path $PSScriptRoot "scripts\migration\Rollback_Sam_Att.ps1" } else { Join-Path $PSScriptRoot "Rollback_Sam_Att.ps1" })
        if (-not (Test-Path -LiteralPath $rollbackScript)) {
            $rollbackScript = Join-Path $appDir "scripts\migration\Rollback_Sam_Att.ps1"
        }
        if (-not (Test-Path -LiteralPath $rollbackScript)) {
            $rollbackScript = Join-Path $appDir "Rollback_Sam_Att.ps1"
        }
        if (-not (Test-Path -LiteralPath $rollbackScript)) {
            throw "ROLLBACK_SCRIPT_NOT_FOUND: Could not find Rollback_Sam_Att.ps1"
        }
        $rbArgs = @{
            SamAttRoot     = $SamAttRoot
            BackupRootDir  = $BackupRootDir
            DeploymentsDir = $DeploymentsDir
            ServiceName    = $ServiceName
            HostName       = $HostName
            HttpsPort      = $HttpsPort
        }
        if (-not [string]::IsNullOrWhiteSpace($SnapshotDir)) { $rbArgs["SnapshotDir"] = $SnapshotDir }
        if (-not [string]::IsNullOrWhiteSpace($ApprovedReleasesPath)) { $rbArgs["ApprovedReleasesPath"] = $ApprovedReleasesPath }
        if ($UseLastKnownGood) { $rbArgs["UseLastKnownGood"] = $true }
        if ($isDryRunMode) { $rbArgs["DryRun"] = $true }
        & $rollbackScript @rbArgs
        $rbExitCode = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
        exit $rbExitCode
    }

    $resolvedPolicyPath = $ApprovedReleasesPath
    if ([string]::IsNullOrWhiteSpace($resolvedPolicyPath)) {
        $prodPolicyPath = Join-Path $DeploymentsDir "approved-releases.json"
        if (Test-Path -LiteralPath $prodPolicyPath -PathType Leaf) {
            $resolvedPolicyPath = $prodPolicyPath
        } else {
            $resolvedPolicyPath = Join-Path $appDir "approved-releases.json"
        }
    }
    if ((-not $isDryRunMode) -and (Test-Path -LiteralPath $resolvedPolicyPath -PathType Leaf) -and (-not [string]::IsNullOrWhiteSpace($ApprovedReleaseId) -or -not [string]::IsNullOrWhiteSpace($TargetCommit))) {
        $polObj = Get-Content -LiteralPath $resolvedPolicyPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $matchedPol = $null
        if (-not [string]::IsNullOrWhiteSpace($ApprovedReleaseId)) {
            $matchedPol = @($polObj.approvedReleases) | Where-Object { ([string]$_.id) -eq $ApprovedReleaseId.Trim() } | Select-Object -First 1
        } elseif (-not [string]::IsNullOrWhiteSpace($TargetCommit)) {
            $tcLower = $TargetCommit.Trim().ToLowerInvariant()
            $matchedPol = @($polObj.approvedReleases) | Where-Object { ([string]$_.commitSha).Trim().ToLowerInvariant() -eq $tcLower } | Select-Object -First 1
        }
        if ($null -ne $matchedPol -and $null -ne $matchedPol.PSObject.Properties["releaseCapability"] -and [string]$matchedPol.releaseCapability -eq "LEGACY_PRE_SCANNER_TIME") {
            throw "DOWNGRADE_NOT_ALLOWED: Release '$($matchedPol.id)' is marked LEGACY_PRE_SCANNER_TIME. Forward updates refuse downgrades; use Update.ps1 -Rollback instead."
        }
        $targetShaCheck = if ($null -ne $matchedPol -and $null -ne $matchedPol.PSObject.Properties["commitSha"]) { ([string]$matchedPol.commitSha).Trim().ToLowerInvariant() } elseif (-not [string]::IsNullOrWhiteSpace($TargetCommit)) { $TargetCommit.Trim().ToLowerInvariant() } else { "" }
        $releaseIdCheck = if ($null -ne $matchedPol -and $null -ne $matchedPol.PSObject.Properties["id"]) { ([string]$matchedPol.id).Trim() } else { $ApprovedReleaseId.Trim() }
        if ($targetShaCheck -match '^[a-f0-9]{40}$') {
            $updateVerifierRuntime = Resolve-SamAttTrustedVerifierRuntime -SamAttRoot $SamAttRoot -DeploymentsDir $DeploymentsDir -ToolkitRoot $toolkitRepoRoot
            if ($null -ne $updateVerifierRuntime) {
                $updateNodeRt = Resolve-SamAttNodeRuntime -ExplicitPath $NodeExecutablePath
                $updateEnvFile = Join-Path (Join-Path $SamAttRoot "Config") ".env"
                [void](Invoke-SamAttForwardAncestryCheck `
                    -NodeExe $updateNodeRt.NodeExe `
                    -VerifierRuntime $updateVerifierRuntime `
                    -ApprovedReleasesPath $resolvedPolicyPath `
                    -AppDir $appDir `
                    -ApprovedReleaseId $releaseIdCheck `
                    -TargetCommit $targetShaCheck `
                    -EnvFilePath $updateEnvFile `
                    -ProofFilePath $AncestryProofPath `
                    -LogFilePath $LogFilePath)
            }
        }
    }

    $deployScript = $(if (Test-Path -LiteralPath (Join-Path $PSScriptRoot "migration\Deploy_Sam_Att.ps1") -PathType Leaf) { Join-Path $PSScriptRoot "migration\Deploy_Sam_Att.ps1" } elseif (Test-Path -LiteralPath (Join-Path $PSScriptRoot "scripts\migration\Deploy_Sam_Att.ps1") -PathType Leaf) { Join-Path $PSScriptRoot "scripts\migration\Deploy_Sam_Att.ps1" } else { Join-Path $PSScriptRoot "Deploy_Sam_Att.ps1" })
    if (-not (Test-Path -LiteralPath $deployScript)) {
        $deployScript = Join-Path $appDir "scripts\migration\Deploy_Sam_Att.ps1"
    }
    if (-not (Test-Path -LiteralPath $deployScript)) {
        $deployScript = Join-Path $appDir "Deploy_Sam_Att.ps1"
    }
    if (-not (Test-Path -LiteralPath $deployScript)) {
        throw "DEPLOY_SCRIPT_NOT_FOUND: Could not find Deploy_Sam_Att.ps1"
    }

    $deployArgs = @{
        SamAttRoot     = $SamAttRoot
        BackupRootDir  = $BackupRootDir
        DeploymentsDir = $DeploymentsDir
        ServiceName    = $ServiceName
        Branch         = $Branch
        HostName       = $HostName
        HttpsPort      = $HttpsPort
        LogFilePath    = $LogFilePath
    }
    if (-not [string]::IsNullOrWhiteSpace($TargetCommit)) { $deployArgs["TargetCommit"] = $TargetCommit }
    if (-not [string]::IsNullOrWhiteSpace($ApprovedReleaseId)) { $deployArgs["ApprovedReleaseId"] = $ApprovedReleaseId }
    if (-not [string]::IsNullOrWhiteSpace($ApprovedReleasesPath)) { $deployArgs["ApprovedReleasesPath"] = $ApprovedReleasesPath }
    if (-not [string]::IsNullOrWhiteSpace($SourceArchivePath)) { $deployArgs["SourceArchivePath"] = $SourceArchivePath }
    if (-not [string]::IsNullOrWhiteSpace($SourceDirectory)) { $deployArgs["SourceDirectory"] = $SourceDirectory }
    if (-not [string]::IsNullOrWhiteSpace($StagedReleaseDir)) { $deployArgs["StagedReleaseDir"] = $StagedReleaseDir }
    if (-not [string]::IsNullOrWhiteSpace($NodeExecutablePath)) { $deployArgs["NodeExecutablePath"] = $NodeExecutablePath }
    if (-not [string]::IsNullOrWhiteSpace($AncestryProofPath)) { $deployArgs["AncestryProofPath"] = $AncestryProofPath }
    if ($ForceNpmInstall) { $deployArgs["ForceNpmInstall"] = $true }
    if ($SkipGitPull) { $deployArgs["SkipGitPull"] = $true }
    if ($isDryRunMode) { $deployArgs["DryRun"] = $true }

    & $deployScript @deployArgs
    $deployExitCode = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
    exit $deployExitCode
} finally {
    Pop-Location
}
