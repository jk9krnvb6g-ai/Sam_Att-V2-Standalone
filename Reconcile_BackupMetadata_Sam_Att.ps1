<#
.SYNOPSIS
    Sam_Att V2 Standalone - Safe Administrator-Only Backup Metadata Reconciliation Utility (SAM-DEV V1.3)
.DESCRIPTION
    DryRun by default. Reconciles stale or legacy commit metadata in backup-manifest.json
    and last_known_good.json AFTER verifying:
    1. Original backup-manifest.json.sha256 checksum
    2. Every file's SHA-256 hash, byte size, and exact file set in AppSnapshot (no unexpected files)
    3. Embedded AppSnapshot\release-manifest.json authoritative commit identity
    4. Approved release policy (approved-releases.json, schemaVersion=1, autoUpdate=false, rollbackAllowed=true)
    5. Independent deployment evidence (staged-verification.json, processed requests, deploy_jobs,
       verified artifacts, or deployment logs) with conflict detection.

    Safety guarantees:
    - DryRun by default (-Apply is required to mutate any metadata file).
    - Requires Windows OS Administrator privileges and explicit RECONCILE_BACKUP_METADATA confirmation.
    - Preserves original metadata files outside AppSnapshot before atomic replacement.
    - NEVER modifies AppSnapshot payload files, NEVER touches Config\.env or Certs,
      NEVER stops or restarts Windows Services, and NEVER modifies or restores any database.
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

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Test-SamAttFaultInjectionGate {
    param(
        [string]$RequestedPhase,
        [string]$ExpectedPhase,
        [string]$RootPath,
        [string]$BackupPath,
        [string]$DeployPath
    )
    if ([string]::IsNullOrWhiteSpace($RequestedPhase)) {
        return $false
    }
    if ($env:SAM_ATT_CI_FAULT_INJECTION -ne "1") {
        throw "FAULT_INJECTION_FORBIDDEN_IN_PRODUCTION: TestFaultInjectionPhase requires isolated test environment (SAM_ATT_CI_FAULT_INJECTION=1)."
    }
    foreach ($p in @($RootPath, $BackupPath, $DeployPath)) {
        if ([string]::IsNullOrWhiteSpace($p)) { continue }
        $norm = $p.Trim().TrimEnd('\', '/')
        if ($norm -ieq "D:\WebApps\Sam_Att" -or $norm -ieq "D:\Backups\Sam_Att" -or $norm -ieq "D:\Deployments\Sam_Att") {
            throw "FAULT_INJECTION_FORBIDDEN_IN_PRODUCTION: TestFaultInjectionPhase cannot target production path '$p'."
        }
    }
    return ($RequestedPhase -ceq $ExpectedPhase)
}

$AppDir = Join-Path $SamAttRoot "App"
if ([string]::IsNullOrWhiteSpace($LockFilePath)) {
    $LockFilePath = Join-Path $DeploymentsDir "lifecycle.lock"
}
if ([string]::IsNullOrWhiteSpace($AuditLogPath)) {
    $AuditLogPath = Join-Path $DeploymentsDir "logs\backup_reconciliation_audit.log"
}
if ([string]::IsNullOrWhiteSpace($ApprovedReleasesPath)) {
    $prodPol = Join-Path $DeploymentsDir "approved-releases.json"
    if (Test-Path -LiteralPath $prodPol -PathType Leaf) {
        $ApprovedReleasesPath = $prodPol
    } elseif (Test-Path -LiteralPath (Join-Path $AppDir "approved-releases.json") -PathType Leaf) {
        $ApprovedReleasesPath = Join-Path $AppDir "approved-releases.json"
    } else {
        $ApprovedReleasesPath = Join-Path $PSScriptRoot "approved-releases.json"
    }
}

$isDryRunMode = (-not $Apply) -or $DryRun -or $WhatIfPreference

$releaseIdentityModule = Join-Path $PSScriptRoot "scripts\ReleaseIdentity.ps1"
if (-not (Test-Path -LiteralPath $releaseIdentityModule -PathType Leaf)) {
    $releaseIdentityModule = Join-Path (Split-Path -Parent $PSScriptRoot) "scripts\ReleaseIdentity.ps1"
}
if (-not (Test-Path -LiteralPath $releaseIdentityModule -PathType Leaf)) {
    $releaseIdentityModule = Join-Path $AppDir "scripts\ReleaseIdentity.ps1"
}
if (-not (Test-Path -LiteralPath $releaseIdentityModule -PathType Leaf)) {
    throw "RELEASE_IDENTITY_HELPER_MISSING: Could not find scripts\ReleaseIdentity.ps1"
}
. $releaseIdentityModule

function Get-SamAttFileSecuritySnapshot {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Path)

    $sections = [System.Security.AccessControl.AccessControlSections]'Access, Owner, Group'
    $sec = [System.IO.File]::GetAccessControl($Path, $sections)
    if ($null -eq $sec) {
        throw "ACL_CAPTURE_FAILED: GetAccessControl returned null for '$Path'."
    }
    $ownerSidObj = $sec.GetOwner([System.Security.Principal.SecurityIdentifier])
    if ($null -eq $ownerSidObj -or [string]::IsNullOrWhiteSpace($ownerSidObj.Value)) {
        throw "ACL_CAPTURE_FAILED: Owner SID could not be resolved for '$Path'."
    }
    $groupSidObj = $sec.GetGroup([System.Security.Principal.SecurityIdentifier])
    $accessSddl = $sec.GetSecurityDescriptorSddlForm([System.Security.AccessControl.AccessControlSections]::Access)
    if ([string]::IsNullOrWhiteSpace($accessSddl) -or (-not $accessSddl.StartsWith("D:"))) {
        throw "ACL_CAPTURE_FAILED: Invalid DACL SDDL '$accessSddl' captured for '$Path'."
    }

    $explicitList = @()
    $explicitSigs = @()
    foreach ($rule in $sec.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier])) {
        $rightsInt = [int]$rule.FileSystemRights
        $inhInt = [int]$rule.InheritanceFlags
        $propInt = [int]$rule.PropagationFlags
        $typeStr = $rule.AccessControlType.ToString()
        $sidVal = $rule.IdentityReference.Value
        $explicitList += [PSCustomObject]@{
            Sid              = $sidVal
            Type             = $typeStr
            Rights           = $rightsInt
            InheritanceFlags = $inhInt
            PropagationFlags = $propInt
            IsInherited      = [bool]$rule.IsInherited
        }
        $explicitSigs += ("{0}|{1}|0x{2:X8}|{3}|{4}|{5}" -f $sidVal, $typeStr, ([uint32]$rightsInt), $inhInt, $propInt, [bool]$rule.IsInherited)
    }

    $inheritedSigs = @()
    foreach ($rule in $sec.GetAccessRules($false, $true, [System.Security.Principal.SecurityIdentifier])) {
        $inheritedSigs += ("{0}|{1}|0x{2:X8}|{3}|{4}|{5}" -f $rule.IdentityReference.Value, $rule.AccessControlType.ToString(), ([uint32]([int]$rule.FileSystemRights)), ([int]$rule.InheritanceFlags), ([int]$rule.PropagationFlags), [bool]$rule.IsInherited)
    }

    $allSigs = @()
    foreach ($rule in $sec.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
        $allSigs += ("{0}|{1}|0x{2:X8}|{3}|{4}|{5}" -f $rule.IdentityReference.Value, $rule.AccessControlType.ToString(), ([uint32]([int]$rule.FileSystemRights)), ([int]$rule.InheritanceFlags), ([int]$rule.PropagationFlags), [bool]$rule.IsInherited)
    }

    return [PSCustomObject]@{
        OwnerSid               = $ownerSidObj.Value
        GroupSid               = if ($null -ne $groupSidObj) { $groupSidObj.Value } else { "" }
        AreAccessRuleProtected = [bool]$sec.AreAccessRulesProtected
        AccessSddl             = $accessSddl
        ExplicitRules          = @($explicitList)
        ExplicitSignatures     = @($explicitSigs | Sort-Object)
        InheritedSignatures    = @($inheritedSigs | Sort-Object)
        AllSignatures          = @($allSigs | Sort-Object)
    }
}

function Assert-SamAttFileSecuritySnapshotEqual {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][psobject]$Expected,
        [Parameter(Mandatory = $true)][psobject]$Actual,
        [string]$Context = "security metadata verification"
    )

    if ($Actual.OwnerSid -ne $Expected.OwnerSid) {
        throw "ATOMIC_ACL_MISMATCH: Owner SID mismatch during $Context (expected=$($Expected.OwnerSid), actual=$($Actual.OwnerSid))."
    }
    if ((-not [string]::IsNullOrWhiteSpace($Expected.GroupSid)) -and ($Actual.GroupSid -ne $Expected.GroupSid)) {
        throw "ATOMIC_ACL_MISMATCH: Group SID mismatch during $Context (expected=$($Expected.GroupSid), actual=$($Actual.GroupSid))."
    }
    if ([bool]$Actual.AreAccessRuleProtected -ne [bool]$Expected.AreAccessRuleProtected) {
        throw "ATOMIC_ACL_MISMATCH: DACL protection flag mismatch during $Context (expected=$($Expected.AreAccessRuleProtected), actual=$($Actual.AreAccessRuleProtected))."
    }

    $expAll = @($Expected.AllSignatures) -join ';'
    $actAll = @($Actual.AllSignatures) -join ';'
    if ($actAll -ne $expAll) {
        throw "ATOMIC_ACL_MISMATCH: NTFS access rules mismatch during $Context (expected=[$expAll], actual=[$actAll])."
    }
}

function Set-SamAttFileSecuritySnapshot {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][psobject]$Snapshot
    )

    $curOwnerSec = [System.IO.File]::GetAccessControl($Path, [System.Security.AccessControl.AccessControlSections]'Owner, Group')
    $curOwnerSidObj = $curOwnerSec.GetOwner([System.Security.Principal.SecurityIdentifier])
    $curGroupSidObj = $curOwnerSec.GetGroup([System.Security.Principal.SecurityIdentifier])
    if ($null -eq $curOwnerSidObj -or $curOwnerSidObj.Value -ne $Snapshot.OwnerSid) {
        $ownerSec = [System.Security.AccessControl.FileSecurity]::new()
        $ownerSec.SetOwner([System.Security.Principal.SecurityIdentifier]::new($Snapshot.OwnerSid))
        [System.IO.File]::SetAccessControl($Path, $ownerSec)
    }
    if (-not [string]::IsNullOrWhiteSpace($Snapshot.GroupSid) -and ($null -eq $curGroupSidObj -or $curGroupSidObj.Value -ne $Snapshot.GroupSid)) {
        $groupSec = [System.Security.AccessControl.FileSecurity]::new()
        $groupSec.SetGroup([System.Security.Principal.SecurityIdentifier]::new($Snapshot.GroupSid))
        [System.IO.File]::SetAccessControl($Path, $groupSec)
    }

    $daclSec = [System.Security.AccessControl.FileSecurity]::new()
    if ($Snapshot.AreAccessRuleProtected) {
        $daclSec.SetSecurityDescriptorSddlForm($Snapshot.AccessSddl, [System.Security.AccessControl.AccessControlSections]::Access)
    } else {
        $daclSec.SetAccessRuleProtection($true, $false)
        $daclSec.SetAccessRuleProtection($false, $false)
        foreach ($r in @($Snapshot.ExplicitRules)) {
            $ruleObj = [System.Security.AccessControl.FileSystemAccessRule]::new(
                [System.Security.Principal.SecurityIdentifier]::new($r.Sid),
                [System.Security.AccessControl.FileSystemRights]$r.Rights,
                [System.Security.AccessControl.InheritanceFlags]$r.InheritanceFlags,
                [System.Security.AccessControl.PropagationFlags]$r.PropagationFlags,
                [System.Security.AccessControl.AccessControlType]$r.Type
            )
            $daclSec.AddAccessRule($ruleObj)
        }
    }
    [System.IO.File]::SetAccessControl($Path, $daclSec)
}

function Write-SamAttAtomicUtf8File {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$DestinationPath,
        [Parameter(Mandatory = $true)][string]$Content,
        [switch]$Ascii,
        [switch]$SimulateFailureAfterBackup,
        [switch]$SimulateAclRestorationFailure,
        [switch]$SimulateRecoveryFailure,
        [switch]$SimulatePreReplaceFailure
    )
    $parentDir = Split-Path -Parent $DestinationPath
    if (-not [string]::IsNullOrWhiteSpace($parentDir) -and -not (Test-Path -LiteralPath $parentDir)) {
        New-Item -ItemType Directory -Path $parentDir -Force | Out-Null
    }
    $uniqueSuffix = [Guid]::NewGuid().ToString("N").Substring(0, 8)
    $tmpPath = "$DestinationPath.tmp_$uniqueSuffix"
    $atomicBackupPath = "$DestinationPath.atomicbak_$uniqueSuffix"
    $enc = if ($Ascii) { [System.Text.Encoding]::ASCII } else { [System.Text.UTF8Encoding]::new($false) }

    $destExists = Test-Path -LiteralPath $DestinationPath -PathType Leaf
    $origSecurity = $null
    $origCreationUtc = $null
    $origContentSha256 = $null
    if ($destExists) {
        $origItem = Get-Item -LiteralPath $DestinationPath -Force -ErrorAction Stop
        $origCreationUtc = $origItem.CreationTimeUtc
        $origSecurity = Get-SamAttFileSecuritySnapshot -Path $DestinationPath
        $origContentSha256 = (Get-FileHash -LiteralPath $DestinationPath -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
        if ([string]::IsNullOrWhiteSpace($origContentSha256)) {
            throw "PRE_REPLACE_HASH_FAILED: Could not capture SHA-256 of '$DestinationPath'."
        }
    }

    $succeeded = $false
    $postVerified = $false
    $recoveryVerified = $false

    try {
        $initStream = [System.IO.FileStream]::new($tmpPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
        $initStream.Dispose()

        if ($destExists) {
            Set-SamAttFileSecuritySnapshot -Path $tmpPath -Snapshot $origSecurity
            $tmpAppliedSec = Get-SamAttFileSecuritySnapshot -Path $tmpPath
            Assert-SamAttFileSecuritySnapshotEqual -Expected $origSecurity -Actual $tmpAppliedSec -Context "pre-write temp ACL hardening '$tmpPath'"
        }

        $contentBytes = $enc.GetBytes($Content)
        $writeStream = [System.IO.FileStream]::new($tmpPath, [System.IO.FileMode]::Truncate, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
        try {
            $writeStream.Write($contentBytes, 0, $contentBytes.Length)
            $writeStream.Flush($true)
        } finally {
            $writeStream.Dispose()
        }

        if ($SimulatePreReplaceFailure) {
            throw "ATOMIC_REPLACE_PRE_MUTATION_FAULT: Fault injected before replacing '$DestinationPath'."
        }

        if ($destExists) {
            [System.IO.File]::Replace($tmpPath, $DestinationPath, $atomicBackupPath, $false)
            if ($SimulateFailureAfterBackup) {
                throw "SIMULATED_ATOMIC_REPLACE_FAILURE: Post-replace verification fault injected."
            }

            (Get-Item -LiteralPath $DestinationPath -Force -ErrorAction Stop).CreationTimeUtc = $origCreationUtc

            if ($SimulateAclRestorationFailure) {
                throw "ATOMIC_ACL_RESTORATION_FAILED: Simulated ACL restoration failure injected."
            }
            Set-SamAttFileSecuritySnapshot -Path $DestinationPath -Snapshot $origSecurity

            $postReadText = [System.IO.File]::ReadAllText($DestinationPath, $enc)
            if ($postReadText -cne $Content) {
                throw "ATOMIC_CONTENT_VERIFICATION_FAILED: Replaced file content mismatch at '$DestinationPath'."
            }
            $postCtUtc = (Get-Item -LiteralPath $DestinationPath -Force -ErrorAction Stop).CreationTimeUtc
            if ([Math]::Abs(($postCtUtc - $origCreationUtc).TotalSeconds) -gt 2.0) {
                throw "ATOMIC_TIMESTAMP_VERIFICATION_FAILED: CreationTimeUtc mismatch at '$DestinationPath' (expected=$origCreationUtc, actual=$postCtUtc)."
            }
            $postSecurity = Get-SamAttFileSecuritySnapshot -Path $DestinationPath
            Assert-SamAttFileSecuritySnapshotEqual -Expected $origSecurity -Actual $postSecurity -Context "post-replace verification of '$DestinationPath'"

            $postVerified = $true
            $succeeded = $true
        } else {
            if ($SimulateFailureAfterBackup) {
                throw "SIMULATED_ATOMIC_REPLACE_FAILURE: New-file write fault injected."
            }
            [System.IO.File]::Move($tmpPath, $DestinationPath)
            $postReadText = [System.IO.File]::ReadAllText($DestinationPath, $enc)
            if ($postReadText -cne $Content) {
                throw "ATOMIC_CONTENT_VERIFICATION_FAILED: New file content mismatch at '$DestinationPath'."
            }
            $postVerified = $true
            $succeeded = $true
        }
    } catch {
        $primaryError = $_
        if ($destExists -and (Test-Path -LiteralPath $atomicBackupPath -PathType Leaf)) {
            try {
                if ($SimulateRecoveryFailure) {
                    throw "SIMULATED_RECOVERY_FAILURE: Injected unrecoverable failure during backup restoration."
                }
                [System.IO.File]::Copy($atomicBackupPath, $DestinationPath, $true)
                (Get-Item -LiteralPath $DestinationPath -Force -ErrorAction Stop).CreationTimeUtc = $origCreationUtc
                Set-SamAttFileSecuritySnapshot -Path $DestinationPath -Snapshot $origSecurity

                $recSha = (Get-FileHash -LiteralPath $DestinationPath -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
                if ($recSha -ne $origContentSha256) {
                    throw "RECOVERY_CONTENT_MISMATCH: Expected sha256 '$origContentSha256', got '$recSha'."
                }
                $recCtUtc = (Get-Item -LiteralPath $DestinationPath -Force -ErrorAction Stop).CreationTimeUtc
                if ([Math]::Abs(($recCtUtc - $origCreationUtc).TotalSeconds) -gt 2.0) {
                    throw "RECOVERY_TIMESTAMP_MISMATCH: Expected CreationTimeUtc '$origCreationUtc', got '$recCtUtc'."
                }
                $recSecurity = Get-SamAttFileSecuritySnapshot -Path $DestinationPath
                Assert-SamAttFileSecuritySnapshotEqual -Expected $origSecurity -Actual $recSecurity -Context "recovery verification of '$DestinationPath'"
                $recoveryVerified = $true
            } catch {
                $recoveryVerified = $false
                throw "ATOMIC_RECOVERY_FAILED: Primary='$($primaryError.Exception.Message)'; Recovery='$($_.Exception.Message)'; Recovery artifact retained at '$atomicBackupPath'."
            }
        }
        throw
    } finally {
        $backupExistsAfter = Test-Path -LiteralPath $atomicBackupPath -PathType Leaf
        $retainRecoveryArtifacts = $destExists -and $backupExistsAfter -and (-not ($succeeded -and $postVerified)) -and (-not $recoveryVerified)
        if (-not $retainRecoveryArtifacts) {
            if (Test-Path -LiteralPath $tmpPath -PathType Leaf) {
                [System.IO.File]::Delete($tmpPath)
            }
            if ($backupExistsAfter -and (($succeeded -and $postVerified) -or $recoveryVerified -or (-not $destExists))) {
                [System.IO.File]::Delete($atomicBackupPath)
            }
        }
    }
}

function Invoke-SamAttReconciliationVerification {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$BackupRootDir,
        [Parameter(Mandatory = $true)][string]$DeploymentsDir,
        [Parameter(Mandatory = $true)][string]$ApprovedReleasesPath,
        [string]$RequestedSnapshotDir = "",
        [switch]$UpdateLastKnownGood
    )

    $lkgPath = Join-Path $BackupRootDir "last_known_good.json"
    $resolvedSnapDir = $RequestedSnapshotDir
    if ([string]::IsNullOrWhiteSpace($resolvedSnapDir)) {
        if (Test-Path -LiteralPath $lkgPath -PathType Leaf) {
            $lkgProbe = Get-Content -LiteralPath $lkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $lkgSnapDirProp = Get-SamAttObjectPropertyString -Object $lkgProbe -PropertyName "snapshotDir"
            $lkgSnapNameProp = Get-SamAttObjectPropertyString -Object $lkgProbe -PropertyName "snapshotName"
            if (-not [string]::IsNullOrWhiteSpace($lkgSnapDirProp) -and (Test-Path -LiteralPath $lkgSnapDirProp -PathType Container)) {
                $resolvedSnapDir = $lkgSnapDirProp
            } elseif (-not [string]::IsNullOrWhiteSpace($lkgSnapNameProp) -and (Test-Path -LiteralPath (Join-Path $BackupRootDir $lkgSnapNameProp) -PathType Container)) {
                $resolvedSnapDir = Join-Path $BackupRootDir $lkgSnapNameProp
            }
        }
        if ([string]::IsNullOrWhiteSpace($resolvedSnapDir)) {
            if (-not (Test-Path -LiteralPath $BackupRootDir -PathType Container)) {
                throw "BACKUP_ROOT_NOT_FOUND: $BackupRootDir does not exist."
            }
            $latest = Get-ChildItem -LiteralPath $BackupRootDir -Directory -Filter "app_snapshot_*" | Sort-Object CreationTime -Descending | Select-Object -First 1
            if ($null -eq $latest) {
                throw "NO_SNAPSHOTS_AVAILABLE: No application snapshots found in $BackupRootDir"
            }
            $resolvedSnapDir = $latest.FullName
        }
    }

    if (-not (Test-Path -LiteralPath $resolvedSnapDir -PathType Container)) {
        throw "SNAPSHOT_NOT_FOUND: Snapshot directory '$resolvedSnapDir' does not exist."
    }
    $canonicalSnapshotDir = [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $resolvedSnapDir -Force).FullName).TrimEnd('\', '/')
    $snapshotLeafName = Split-Path -Leaf $canonicalSnapshotDir

    # Mandatory Read-Only Integrity Verification (Checksum + All Files SHA-256 & Size + Exact File Set + Embedded Manifest)
    $snapCheck = Test-SamAttSnapshotDirectorySafety `
        -SnapshotDir $canonicalSnapshotDir `
        -VerifyFileHashes `
        -VerifyExactFileSet `
        -AllowMetadataCommitMismatchForReconciliation

    $origManifest = $snapCheck.manifest
    $embIdentity  = $snapCheck.embeddedIdentity
    if ($null -eq $embIdentity -or (-not $embIdentity.ok)) {
        throw "SNAPSHOT_EMBEDDED_MANIFEST_INVALID: Embedded AppSnapshot\release-manifest.json commit identity could not be verified."
    }
    $correctedCommit = $embIdentity.commitSha

    # Validate Approved Release Policy & Rollback Approval for Embedded Release
    if (-not (Test-Path -LiteralPath $ApprovedReleasesPath -PathType Leaf)) {
        throw "POLICY_MISSING: Approved release policy '$ApprovedReleasesPath' not found."
    }
    Test-SamAttPathNoReparsePoint -TargetPath $ApprovedReleasesPath
    $polObj = Get-Content -LiteralPath $ApprovedReleasesPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($null -eq $polObj -or
        $null -eq $polObj.PSObject.Properties["schemaVersion"] -or
        [int]$polObj.schemaVersion -ne 1 -or
        $null -eq $polObj.PSObject.Properties["autoUpdate"] -or
        [bool]$polObj.autoUpdate -eq $true -or
        $null -eq $polObj.PSObject.Properties["approvedReleases"]) {
        throw "APPROVED_POLICY_SCHEMA_INVALID: '$ApprovedReleasesPath' is invalid or has autoUpdate=true."
    }

    $matchedRelease = @($polObj.approvedReleases) | Where-Object {
        $sha = Get-SamAttObjectPropertyString -Object $_ -PropertyName "commitSha"
        $rb  = $_.PSObject.Properties["rollbackAllowed"]
        (Compare-SamAttCommitSha -CommitA $sha -CommitB $correctedCommit) -and ($null -ne $rb) -and ([bool]$rb.Value -eq $true)
    } | Select-Object -First 1

    if ($null -eq $matchedRelease) {
        throw "ROLLBACK_NOT_APPROVED: Embedded release commit '$correctedCommit' is not listed with rollbackAllowed=true in '$ApprovedReleasesPath'."
    }

    $resolvedReleaseId = if (-not [string]::IsNullOrWhiteSpace($embIdentity.releaseId)) {
        $embIdentity.releaseId
    } else {
        Get-SamAttObjectPropertyString -Object $matchedRelease -PropertyName "id"
    }
    if ([string]::IsNullOrWhiteSpace($resolvedReleaseId)) {
        $resolvedReleaseId = Get-SamAttObjectPropertyString -Object $matchedRelease -PropertyName "id"
    }
    $resolvedVersion = if (-not [string]::IsNullOrWhiteSpace($embIdentity.version)) {
        $embIdentity.version
    } else {
        Get-SamAttObjectPropertyString -Object $matchedRelease -PropertyName "version"
    }

    # Verify Independent Deployment Evidence & Check for Conflicting Staged Verification
    $stagingRootDir = Join-Path $DeploymentsDir "staging"
    if (Test-Path -LiteralPath $stagingRootDir -PathType Container) {
        $svFiles = @(Get-ChildItem -LiteralPath $stagingRootDir -Filter "staged-verification.json" -Recurse -File -ErrorAction SilentlyContinue)
        foreach ($svf in $svFiles) {
            try {
                $sidecar = "$($svf.FullName).sha256"
                if (Test-Path -LiteralPath $sidecar -PathType Leaf) {
                    $expSha = Read-SamAttSha256SidecarValue -SidecarPath $sidecar
                    $actSha = (Get-FileHash -LiteralPath $svf.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
                    if ([string]::IsNullOrWhiteSpace($expSha) -or ($expSha -ne $actSha)) { continue }
                }
                $svObj = Get-Content -LiteralPath $svf.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
                $svRelId = Get-SamAttObjectPropertyString -Object $svObj -PropertyName "approvedReleaseId"
                $svSha   = Get-SamAttObjectPropertyString -Object $svObj -PropertyName "commitSha"
                $polRelId = Get-SamAttObjectPropertyString -Object $matchedRelease -PropertyName "id"
                if ((-not [string]::IsNullOrWhiteSpace($svRelId)) -and
                    ((-not [string]::IsNullOrWhiteSpace($polRelId) -and $svRelId -eq $polRelId) -or ($svRelId -eq $resolvedReleaseId)) -and
                    (-not [string]::IsNullOrWhiteSpace($svSha)) -and
                    (-not (Compare-SamAttCommitSha -CommitA $svSha -CommitB $correctedCommit))) {
                    throw "INDEPENDENT_EVIDENCE_CONFLICT: Verified staged-verification '$($svf.FullName)' for release '$svRelId' specifies commit '$svSha', conflicting with embedded commit '$correctedCommit'."
                }
            } catch {
                if ($_.Exception.Message -match '^INDEPENDENT_EVIDENCE_CONFLICT:') { throw }
            }
        }
    }

    $evidence = Find-SamAttIndependentDeploymentEvidence `
        -DeploymentsDir $DeploymentsDir `
        -CandidateCommitSha $correctedCommit `
        -CandidateVersion $resolvedVersion `
        -ApprovedReleasesPath $ApprovedReleasesPath

    if (-not $evidence.corroborated) {
        throw "INDEPENDENT_EVIDENCE_REQUIRED: Cannot reconcile commit '$correctedCommit' without independent deployment evidence (staged-verification.json, processed request, deploy job, verified artifact, or deploy log) in '$DeploymentsDir'."
    }

    # Inspect Old Metadata & LKG Target State
    $oldCommitShaProp  = Get-SamAttObjectPropertyString -Object $origManifest -PropertyName "commitSha"
    $oldCommitHashProp = Get-SamAttObjectPropertyString -Object $origManifest -PropertyName "commitHash"
    $oldVersionProp    = Get-SamAttObjectPropertyString -Object $origManifest -PropertyName "version"
    $oldReleaseIdProp  = Get-SamAttObjectPropertyString -Object $origManifest -PropertyName "releaseId"
    $oldManifestCommit = if (-not [string]::IsNullOrWhiteSpace($oldCommitShaProp)) { $oldCommitShaProp.Trim() } elseif (-not [string]::IsNullOrWhiteSpace($oldCommitHashProp)) { $oldCommitHashProp.Trim() } else { "" }

    $lkgExists           = Test-Path -LiteralPath $lkgPath -PathType Leaf
    $lkgPointsToSnapshot = $false
    $lkgOldObj           = $null
    $lkgOldCommit        = ""
    if ($lkgExists) {
        Test-SamAttPathNoReparsePoint -TargetPath $lkgPath
        $lkgShaFile = "$lkgPath.sha256"
        if (Test-Path -LiteralPath $lkgShaFile -PathType Leaf) {
            $expLkgSha = Read-SamAttSha256SidecarValue -SidecarPath $lkgShaFile
            $actLkgSha = (Get-FileHash -LiteralPath $lkgPath -Algorithm SHA256).Hash.ToLowerInvariant()
            if ([string]::IsNullOrWhiteSpace($expLkgSha) -or ($expLkgSha -ne $actLkgSha)) {
                throw "LKG_CHECKSUM_MISMATCH: Original last_known_good.json failed SHA-256 verification before reconciliation."
            }
        }
        $lkgOldObj = Get-Content -LiteralPath $lkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $lkgSnapDirVal  = Get-SamAttObjectPropertyString -Object $lkgOldObj -PropertyName "snapshotDir"
        $lkgSnapNameVal = Get-SamAttObjectPropertyString -Object $lkgOldObj -PropertyName "snapshotName"
        if (-not [string]::IsNullOrWhiteSpace($lkgSnapDirVal) -and (Test-Path -LiteralPath $lkgSnapDirVal -PathType Container)) {
            $lkgCandFull = [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $lkgSnapDirVal -Force).FullName).TrimEnd('\', '/')
            if ($lkgCandFull.Equals($canonicalSnapshotDir, [System.StringComparison]::OrdinalIgnoreCase)) {
                $lkgPointsToSnapshot = $true
            }
        } elseif (-not [string]::IsNullOrWhiteSpace($lkgSnapNameVal) -and $lkgSnapNameVal.Equals($snapshotLeafName, [System.StringComparison]::OrdinalIgnoreCase)) {
            $lkgPointsToSnapshot = $true
        }
        $lkgOldSha  = Get-SamAttObjectPropertyString -Object $lkgOldObj -PropertyName "commitSha"
        $lkgOldHash = Get-SamAttObjectPropertyString -Object $lkgOldObj -PropertyName "commitHash"
        $lkgOldCommit = if (-not [string]::IsNullOrWhiteSpace($lkgOldSha)) { $lkgOldSha.Trim() } elseif (-not [string]::IsNullOrWhiteSpace($lkgOldHash)) { $lkgOldHash.Trim() } else { "" }
    }
    $lkgWillUpdate = $lkgPointsToSnapshot -or ([bool]$UpdateLastKnownGood)

    return [PSCustomObject]@{
        canonicalSnapshotDir = $canonicalSnapshotDir
        snapshotLeafName     = $snapshotLeafName
        snapCheck            = $snapCheck
        origManifest         = $origManifest
        correctedCommit      = $correctedCommit
        resolvedReleaseId    = $resolvedReleaseId
        resolvedVersion      = $resolvedVersion
        evidence             = $evidence
        oldCommitShaProp     = $oldCommitShaProp
        oldCommitHashProp    = $oldCommitHashProp
        oldVersionProp       = $oldVersionProp
        oldReleaseIdProp     = $oldReleaseIdProp
        oldManifestCommit    = $oldManifestCommit
        lkgPath              = $lkgPath
        lkgExists            = $lkgExists
        lkgPointsToSnapshot  = $lkgPointsToSnapshot
        lkgOldCommit         = $lkgOldCommit
        lkgWillUpdate        = $lkgWillUpdate
    }
}

if (Test-SamAttFaultInjectionGate -RequestedPhase $TestFaultInjectionPhase -ExpectedPhase "PreValidationRead" -RootPath $SamAttRoot -BackupPath $BackupRootDir -DeployPath $DeploymentsDir) {
    throw "PRE_VALIDATION_READ_FAILED: Injected pre-validation read fault before snapshot verification."
}

# 1-5. Pre-Lock Read-Only Integrity, Policy, Evidence & LKG Verification
$preState = Invoke-SamAttReconciliationVerification `
    -BackupRootDir $BackupRootDir `
    -DeploymentsDir $DeploymentsDir `
    -ApprovedReleasesPath $ApprovedReleasesPath `
    -RequestedSnapshotDir $SnapshotDir `
    -UpdateLastKnownGood:$UpdateLastKnownGood

$canonicalSnapshotDir = $preState.canonicalSnapshotDir
$snapshotLeafName     = $preState.snapshotLeafName
$snapCheck            = $preState.snapCheck
$origManifest         = $preState.origManifest
$correctedCommit      = $preState.correctedCommit
$resolvedReleaseId    = $preState.resolvedReleaseId
$resolvedVersion      = $preState.resolvedVersion
$evidence             = $preState.evidence
$oldCommitShaProp     = $preState.oldCommitShaProp
$oldCommitHashProp    = $preState.oldCommitHashProp
$oldVersionProp       = $preState.oldVersionProp
$oldReleaseIdProp     = $preState.oldReleaseIdProp
$oldManifestCommit    = $preState.oldManifestCommit
$lkgPath              = $preState.lkgPath
$lkgExists            = $preState.lkgExists
$lkgPointsToSnapshot  = $preState.lkgPointsToSnapshot
$lkgOldCommit         = $preState.lkgOldCommit
$lkgWillUpdate        = $preState.lkgWillUpdate

if ($isDryRunMode) {
    $dryResult = [ordered]@{
        ok                  = $true
        mode                = "DryRun"
        applied             = $false
        snapshotDir         = $canonicalSnapshotDir
        snapshotName        = $snapshotLeafName
        verifiedFiles       = $snapCheck.verifiedFiles
        oldMetadataFormat   = $snapCheck.metadataFormat
        oldCommitSha        = $oldCommitShaProp
        oldCommitHash       = $oldCommitHashProp
        oldVersion          = $oldVersionProp
        oldReleaseId        = $oldReleaseIdProp
        correctedCommitSha  = $correctedCommit
        correctedVersion    = $resolvedVersion
        correctedReleaseId  = $resolvedReleaseId
        lkgExists           = $lkgExists
        lkgPointsToSnapshot = $lkgPointsToSnapshot
        lkgOldCommit        = $lkgOldCommit
        lkgWillUpdate       = $lkgWillUpdate
        evidenceCount       = $evidence.evidenceCount
        evidenceItems       = $evidence.evidenceItems
        auditLogPath        = $AuditLogPath
        databaseTouched     = $false
        serviceStopped      = $false
    }
    if ($Json) {
        Write-Output ($dryResult | ConvertTo-Json -Depth 6)
    } else {
        Write-Host "=================================================================" -ForegroundColor Yellow
        Write-Host " [DRY-RUN] Backup Metadata Reconciliation Preview" -ForegroundColor Yellow
        Write-Host "=================================================================" -ForegroundColor Yellow
        Write-Host " Snapshot Dir       : $canonicalSnapshotDir"
        Write-Host " Verified Files     : $($snapCheck.verifiedFiles) (SHA-256 + byte size + exact file set OK)" -ForegroundColor Green
        Write-Host " Old Manifest Commit: $oldManifestCommit (Version=$oldVersionProp, Format=$($snapCheck.metadataFormat))" -ForegroundColor Yellow
        Write-Host " Corrected Commit   : $correctedCommit (Version=$resolvedVersion, ReleaseId=$resolvedReleaseId)" -ForegroundColor Green
        Write-Host " LKG Will Update    : $lkgWillUpdate (PointsToSnapshot=$lkgPointsToSnapshot, OldLkgCommit=$lkgOldCommit)"
        Write-Host " Evidence Sources   : $($evidence.evidenceItems -join '; ')" -ForegroundColor Cyan
        Write-Host " Database / Service : databaseTouched=False, serviceStopped=False"
        Write-Host " Zero files modified. Re-run as Administrator with -Apply -ConfirmReconciliation `"RECONCILE_BACKUP_METADATA`" to apply." -ForegroundColor Yellow
        Write-Host "=================================================================" -ForegroundColor Yellow
    }
    exit 0
}

# 6. Apply Mode Security Gates (OS Administrator + Explicit Confirmation)
$winId = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$winPrincipal = New-Object System.Security.Principal.WindowsPrincipal($winId)
if (-not $winPrincipal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "ADMINISTRATOR_REQUIRED: Applying backup metadata reconciliation requires Windows OS Administrator privileges."
}

if ($ConfirmReconciliation -cne "RECONCILE_BACKUP_METADATA") {
    if ($NonInteractive -or [Console]::IsInputRedirected) {
        throw "CONFIRMATION_REQUIRED: Pass -ConfirmReconciliation 'RECONCILE_BACKUP_METADATA' when executing -Apply non-interactively."
    }
    Write-Host ""
    Write-Host "CRITICAL RECONCILIATION CONFIRMATION (Metadata-Only)" -ForegroundColor Yellow
    Write-Host "  Snapshot       : $canonicalSnapshotDir"
    Write-Host "  Old Commit     : $oldManifestCommit"
    Write-Host "  Corrected      : $correctedCommit ($resolvedReleaseId)"
    Write-Host "  Update LKG     : $lkgWillUpdate"
    $typed = Read-Host "Type RECONCILE_BACKUP_METADATA to proceed"
    if ($typed -cne "RECONCILE_BACKUP_METADATA") {
        throw "CONFIRMATION_REQUIRED: Interactive confirmation did not match 'RECONCILE_BACKUP_METADATA'."
    }
}

$lifecycleLockModule = Join-Path $PSScriptRoot "scripts\LifecycleLock.ps1"
if (-not (Test-Path -LiteralPath $lifecycleLockModule -PathType Leaf)) {
    $lifecycleLockModule = Join-Path $AppDir "scripts\LifecycleLock.ps1"
}
if (-not (Test-Path -LiteralPath $lifecycleLockModule -PathType Leaf)) {
    throw "LIFECYCLE_LOCK_ENGINE_MISSING: Could not find scripts\LifecycleLock.ps1"
}
. $lifecycleLockModule

$lockHandle = Acquire-AtomicLifecycleLock -Path $LockFilePath -Operation "RECONCILE_BACKUP_METADATA"

try {
    # 7. Mandatory Post-Lock Revalidation BEFORE creating originals backup or modifying any metadata
    $lockedState = Invoke-SamAttReconciliationVerification `
        -BackupRootDir $BackupRootDir `
        -DeploymentsDir $DeploymentsDir `
        -ApprovedReleasesPath $ApprovedReleasesPath `
        -RequestedSnapshotDir $canonicalSnapshotDir `
        -UpdateLastKnownGood:$UpdateLastKnownGood

    $canonicalSnapshotDir = $lockedState.canonicalSnapshotDir
    $snapshotLeafName     = $lockedState.snapshotLeafName
    $snapCheck            = $lockedState.snapCheck
    $origManifest         = $lockedState.origManifest
    $correctedCommit      = $lockedState.correctedCommit
    $resolvedReleaseId    = $lockedState.resolvedReleaseId
    $resolvedVersion      = $lockedState.resolvedVersion
    $evidence             = $lockedState.evidence
    $oldCommitShaProp     = $lockedState.oldCommitShaProp
    $oldCommitHashProp    = $lockedState.oldCommitHashProp
    $oldVersionProp       = $lockedState.oldVersionProp
    $oldReleaseIdProp     = $lockedState.oldReleaseIdProp
    $oldManifestCommit    = $lockedState.oldManifestCommit
    $lkgPath              = $lockedState.lkgPath
    $lkgExists            = $lockedState.lkgExists
    $lkgPointsToSnapshot  = $lockedState.lkgPointsToSnapshot
    $lkgOldCommit         = $lockedState.lkgOldCommit
    $lkgWillUpdate        = $lockedState.lkgWillUpdate

    $manifestPath    = $snapCheck.manifestPath
    $manifestShaPath = "$manifestPath.sha256"
    $lkgShaPath      = "$lkgPath.sha256"

    $stamp = (Get-Date).ToString("yyyyMMdd_HHmmss_fff")
    $originalsDir = Join-Path $canonicalSnapshotDir "reconciliation_originals_$stamp"
    New-Item -ItemType Directory -Path $originalsDir -Force | Out-Null

    $transactionEntries = New-Object System.Collections.Generic.List[object]
    $registerTransactionTarget = {
        param(
            [string]$Role,
            [string]$TargetFile,
            [string]$BackupFileName,
            [switch]$InjectPreservationFailure
        )
        if ($InjectPreservationFailure) {
            throw "ORIGINALS_PRESERVATION_FAILED: Injected failure while capturing original metadata for '$TargetFile'."
        }
        $exists = Test-Path -LiteralPath $TargetFile -PathType Leaf
        if (-not $exists) {
            $entry = [ordered]@{
                Role              = $Role
                Target            = $TargetFile
                Orig              = $null
                ExistedOriginally = $false
                Security          = $null
                CreationTimeUtc   = $null
                Sha256            = ""
                Attempted         = $false
            }
            [void]$transactionEntries.Add($entry)
            return $entry
        }

        $destBak = Join-Path $originalsDir $BackupFileName
        try {
            $origSha = (Get-FileHash -LiteralPath $TargetFile -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
            $secSnap = Get-SamAttFileSecuritySnapshot -Path $TargetFile
            $ctUtc = (Get-Item -LiteralPath $TargetFile -Force -ErrorAction Stop).CreationTimeUtc
            [System.IO.File]::Copy($TargetFile, $destBak, $true)
            $bakSha = (Get-FileHash -LiteralPath $destBak -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
            if ($bakSha -ne $origSha) {
                throw "HASH_MISMATCH: Preserved copy '$destBak' hash '$bakSha' differs from '$origSha'."
            }
            Set-SamAttFileSecuritySnapshot -Path $destBak -Snapshot $secSnap
            $bakSec = Get-SamAttFileSecuritySnapshot -Path $destBak
            Assert-SamAttFileSecuritySnapshotEqual -Expected $secSnap -Actual $bakSec -Context "originals backup security verification of '$destBak'"
        } catch {
            throw "ORIGINALS_PRESERVATION_FAILED: Failed to preserve original '$TargetFile' to '$destBak': $($_.Exception.Message)"
        }

        $entry = [ordered]@{
            Role              = $Role
            Target            = $TargetFile
            Orig              = $destBak
            ExistedOriginally = $true
            Security          = $secSnap
            CreationTimeUtc   = $ctUtc
            Sha256            = $origSha
            Attempted         = $false
        }
        [void]$transactionEntries.Add($entry)
        return $entry
    }

    $restoreTransactionEntries = {
        param([switch]$ForceRecoveryFailure)
        $restoreErrors = @()
        $restoredRoles = @()
        $removedRoles  = @()
        $skippedRoles  = @()
        $untouchedRoles = @()

        if ($ForceRecoveryFailure) {
            throw "RECONCILIATION_ROLLBACK_FAILED: RecoveryStatus=RECOVERY_FAILED_ARTIFACTS_RETAINED; OriginalsDir='$originalsDir'; Detail=Injected unrecoverable transaction recovery failure."
        }

        $entryList = @($transactionEntries.ToArray())
        for ($idx = $entryList.Count - 1; $idx -ge 0; $idx--) {
            $entry = $entryList[$idx]
            if (-not [bool]$entry.Attempted) {
                $skippedRoles += $entry.Role
                continue
            }

            try {
                if (-not [bool]$entry.ExistedOriginally) {
                    if (Test-Path -LiteralPath $entry.Target -PathType Leaf) {
                        [System.IO.File]::Delete($entry.Target)
                        if (Test-Path -LiteralPath $entry.Target -PathType Leaf) {
                            throw "Failed to delete originally-absent file '$($entry.Target)' during rollback."
                        }
                        $removedRoles += $entry.Role
                    } else {
                        $untouchedRoles += $entry.Role
                    }
                    continue
                }

                if (-not (Test-Path -LiteralPath $entry.Orig -PathType Leaf)) {
                    throw "Missing preserved original '$($entry.Orig)' for '$($entry.Target)'."
                }

                $alreadyMatches = $false
                if (Test-Path -LiteralPath $entry.Target -PathType Leaf) {
                    $curSha = (Get-FileHash -LiteralPath $entry.Target -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
                    $curCt  = (Get-Item -LiteralPath $entry.Target -Force -ErrorAction Stop).CreationTimeUtc
                    $curSec = Get-SamAttFileSecuritySnapshot -Path $entry.Target
                    $secMatch = $true
                    try {
                        Assert-SamAttFileSecuritySnapshotEqual -Expected $entry.Security -Actual $curSec -Context "pre-restore delta check"
                    } catch {
                        $secMatch = $false
                    }
                    if (($curSha -eq $entry.Sha256) -and ([Math]::Abs(($curCt - $entry.CreationTimeUtc).TotalSeconds) -le 2.0) -and $secMatch) {
                        $alreadyMatches = $true
                    }
                }

                if ($alreadyMatches) {
                    $untouchedRoles += $entry.Role
                    continue
                }

                [System.IO.File]::Copy($entry.Orig, $entry.Target, $true)
                (Get-Item -LiteralPath $entry.Target -Force -ErrorAction Stop).CreationTimeUtc = $entry.CreationTimeUtc
                Set-SamAttFileSecuritySnapshot -Path $entry.Target -Snapshot $entry.Security

                $restoredSha = (Get-FileHash -LiteralPath $entry.Target -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
                if ($restoredSha -ne $entry.Sha256) {
                    throw "SHA-256 mismatch after restore (expected=$($entry.Sha256), actual=$restoredSha)."
                }
                $restoredCt = (Get-Item -LiteralPath $entry.Target -Force -ErrorAction Stop).CreationTimeUtc
                if ([Math]::Abs(($restoredCt - $entry.CreationTimeUtc).TotalSeconds) -gt 2.0) {
                    throw "CreationTimeUtc mismatch after restore (expected=$($entry.CreationTimeUtc), actual=$restoredCt)."
                }
                $restoredSec = Get-SamAttFileSecuritySnapshot -Path $entry.Target
                Assert-SamAttFileSecuritySnapshotEqual -Expected $entry.Security -Actual $restoredSec -Context "reconciliation rollback verification of '$($entry.Target)'"
                $restoredRoles += $entry.Role
            } catch {
                $restoreErrors += "$($entry.Role)($($entry.Target)): $($_.Exception.Message)"
            }
        }

        if ($restoreErrors.Count -eq 0) {
            try {
                $recSnap = Test-SamAttSnapshotDirectorySafety -SnapshotDir $canonicalSnapshotDir -VerifyFileHashes -VerifyExactFileSet -AllowMetadataCommitMismatchForReconciliation
                if ($recSnap.manifestSha256 -ne $manifestEntry.Sha256) {
                    throw "Recovered manifest SHA-256 '$($recSnap.manifestSha256)' does not match original '$($manifestEntry.Sha256)'."
                }
                if ($lkgWillUpdate) {
                    if (-not [bool]$lkgEntry.ExistedOriginally) {
                        if ((Test-Path -LiteralPath $lkgPath -PathType Leaf) -or (Test-Path -LiteralPath $lkgShaPath -PathType Leaf)) {
                            throw "Originally absent last_known_good files remained on disk after rollback."
                        }
                    } else {
                        $recLkgSha = (Get-FileHash -LiteralPath $lkgPath -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
                        if ($recLkgSha -ne $lkgEntry.Sha256) {
                            throw "Recovered last_known_good.json SHA-256 '$recLkgSha' does not match original '$($lkgEntry.Sha256)'."
                        }
                        if (-not [bool]$lkgShaEntry.ExistedOriginally) {
                            if (Test-Path -LiteralPath $lkgShaPath -PathType Leaf) {
                                throw "Originally absent last_known_good.json.sha256 remained on disk after rollback."
                            }
                        } else {
                            $recLkgSidecarVal = Read-SamAttSha256SidecarValue -SidecarPath $lkgShaPath
                            if ($recLkgSidecarVal -ne $recLkgSha) {
                                throw "Recovered last_known_good.json.sha256 '$recLkgSidecarVal' does not match recovered last_known_good.json '$recLkgSha'."
                            }
                        }
                    }
                }
            } catch {
                $restoreErrors += "ConsistencyCheck: $($_.Exception.Message)"
            }
        }

        if ($restoreErrors.Count -gt 0) {
            throw "RECONCILIATION_ROLLBACK_FAILED: RecoveryStatus=RECOVERY_FAILED_ARTIFACTS_RETAINED; OriginalsDir='$originalsDir'; Errors=[$($restoreErrors -join '; ')]"
        }

        return [PSCustomObject]@{
            Status    = "VERIFIED_ROLLBACK"
            Restored  = @($restoredRoles)
            Removed   = @($removedRoles)
            Untouched = @($untouchedRoles)
            Skipped   = @($skippedRoles)
        }
    }

    $injectOrigFail = Test-SamAttFaultInjectionGate -RequestedPhase $TestFaultInjectionPhase -ExpectedPhase "OriginalPreservation" -RootPath $SamAttRoot -BackupPath $BackupRootDir -DeployPath $DeploymentsDir
    $manifestEntry    = & $registerTransactionTarget "manifest" $manifestPath "backup-manifest.json"
    $manifestShaEntry = & $registerTransactionTarget "manifestSha" $manifestShaPath "backup-manifest.json.sha256" -InjectPreservationFailure:$injectOrigFail

    $lkgEntry    = $null
    $lkgShaEntry = $null
    if ($lkgWillUpdate) {
        $lkgEntry    = & $registerTransactionTarget "lkg" $lkgPath "last_known_good.json"
        $lkgShaEntry = & $registerTransactionTarget "lkgSha" $lkgShaPath "last_known_good.json.sha256"
    }

    $actorName = "$($env:USERDOMAIN)\$($env:USERNAME)".Trim('\')
    $nowUtc    = (Get-Date).ToUniversalTime().ToString("o")

    $reconciledNote = [ordered]@{
        reconciledAt        = $nowUtc
        actor               = $actorName
        previousCommitSha   = $oldCommitShaProp
        previousCommitHash  = $oldCommitHashProp
        correctedCommitSha  = $correctedCommit
        correctedReleaseId  = $resolvedReleaseId
        originalsBackupDir  = $originalsDir
        evidenceItems       = $evidence.evidenceItems
    }

    $staleIgnored = (-not [string]::IsNullOrWhiteSpace($oldManifestCommit)) -and (-not (Compare-SamAttCommitSha -CommitA $oldManifestCommit -CommitB $correctedCommit))
    $gitHeadRecorded = if ($staleIgnored -and (Test-SamAttValidCommitHex -Value $oldManifestCommit -Require40Hex)) {
        $oldManifestCommit.ToLowerInvariant()
    } else {
        Get-SamAttObjectPropertyString -Object $origManifest -PropertyName "gitHeadCommit"
    }

    $newManifestObj = [ordered]@{
        schemaVersion         = 2
        snapshotName          = $origManifest.snapshotName
        createdAt             = $origManifest.createdAt
        samAttRoot            = $origManifest.samAttRoot
        appDir                = $origManifest.appDir
        version               = $resolvedVersion
        releaseId             = $resolvedReleaseId
        commitSha             = $correctedCommit
        commitHash            = $correctedCommit
        releaseIdentitySource = "release-manifest"
        installClassification = "PRODUCTION_ARTIFACT"
        staleGitHeadIgnored   = [bool]$staleIgnored
        gitHeadCommit         = $gitHeadRecorded
        databaseTouched       = $false
        requiredFilesCount    = $origManifest.requiredFilesCount
        envBackupSha256       = $origManifest.envBackupSha256
        reconciledMetadata    = $reconciledNote
        files                 = $origManifest.files
    }

    $newManifestJson = ($newManifestObj | ConvertTo-Json -Depth 8) + "`r`n"
    $newManifestHash = ""
    $forceRecFail = Test-SamAttFaultInjectionGate -RequestedPhase $TestFaultInjectionPhase -ExpectedPhase "UnrecoverableRecovery" -RootPath $SamAttRoot -BackupPath $BackupRootDir -DeployPath $DeploymentsDir
    $preMutFail   = Test-SamAttFaultInjectionGate -RequestedPhase $TestFaultInjectionPhase -ExpectedPhase "AtomicReplaceBeforeMutation" -RootPath $SamAttRoot -BackupPath $BackupRootDir -DeployPath $DeploymentsDir

    try {
        $manifestEntry.Attempted = $true
        Write-SamAttAtomicUtf8File -DestinationPath $manifestPath -Content $newManifestJson -SimulatePreReplaceFailure:$preMutFail
        $newManifestHash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()

        if ((Test-SamAttFaultInjectionGate -RequestedPhase $TestFaultInjectionPhase -ExpectedPhase "AfterManifestBeforeSha256" -RootPath $SamAttRoot -BackupPath $BackupRootDir -DeployPath $DeploymentsDir) -or $forceRecFail) {
            throw "SIMULATED_SHA256_REPLACE_FAILURE: Injected fault after manifest replacement but before SHA-256 replacement."
        }

        $manifestShaEntry.Attempted = $true
        Write-SamAttAtomicUtf8File -DestinationPath $manifestShaPath -Content ($newManifestHash + "`r`n") -Ascii

        if ($lkgWillUpdate) {
            $newLkgObj = [ordered]@{
                schemaVersion         = 2
                snapshotName          = $snapshotLeafName
                snapshotDir           = $canonicalSnapshotDir
                version               = $resolvedVersion
                releaseId             = $resolvedReleaseId
                commitSha             = $correctedCommit
                commitHash            = $correctedCommit
                releaseIdentitySource = "release-manifest"
                installClassification = "PRODUCTION_ARTIFACT"
                manifestSha256        = $newManifestHash
                requiredFilesCount    = $snapCheck.verifiedFiles
                updatedAt             = $nowUtc
                reconciledAt          = $nowUtc
            }
            $newLkgJson = ($newLkgObj | ConvertTo-Json -Depth 4) + "`r`n"
            $lkgEntry.Attempted = $true
            Write-SamAttAtomicUtf8File -DestinationPath $lkgPath -Content $newLkgJson
            if (Test-SamAttFaultInjectionGate -RequestedPhase $TestFaultInjectionPhase -ExpectedPhase "DuringLastKnownGood" -RootPath $SamAttRoot -BackupPath $BackupRootDir -DeployPath $DeploymentsDir) {
                throw "SIMULATED_LKG_REPLACE_FAILURE: Injected fault after last_known_good.json replacement before LKG SHA-256 update."
            }
            $newLkgHash = (Get-FileHash -LiteralPath $lkgPath -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
            $lkgShaEntry.Attempted = $true
            Write-SamAttAtomicUtf8File -DestinationPath $lkgShaPath -Content ($newLkgHash + "`r`n") -Ascii
        }
    } catch {
        $primaryWriteErr = $_
        $rbRes = & $restoreTransactionEntries -ForceRecoveryFailure:$forceRecFail
        throw "RECONCILIATION_WRITE_FAILED: RecoveryStatus=$($rbRes.Status); Restored=[$($rbRes.Restored -join ',')]; Removed=[$($rbRes.Removed -join ',')]; Untouched=[$($rbRes.Untouched -join ',')]; Skipped=[$($rbRes.Skipped -join ',')]; OriginalsDir='$originalsDir'; Primary=$($primaryWriteErr.Exception.Message)"
    }

    # Verify reconciled snapshot and LKG pass strict rollback safety checks
    try {
        if (Test-SamAttFaultInjectionGate -RequestedPhase $TestFaultInjectionPhase -ExpectedPhase "PostWriteVerification" -RootPath $SamAttRoot -BackupPath $BackupRootDir -DeployPath $DeploymentsDir) {
            throw "Post-write strict verification fault injected."
        }
        $postVerify = Test-SamAttSnapshotDirectorySafety -SnapshotDir $canonicalSnapshotDir -VerifyFileHashes -VerifyExactFileSet
        if (-not $postVerify.ok -or -not (Compare-SamAttCommitSha -CommitA $postVerify.commitSha -CommitB $correctedCommit)) {
            throw "Reconciled snapshot metadata failed strict commit identity verification."
        }
        if ($lkgWillUpdate -or (Test-Path -LiteralPath $lkgPath -PathType Leaf)) {
            $postLkg = Test-SamAttBackupAndLkgIntegrity -BackupDir $BackupRootDir -LkgPath $lkgPath -ApprovedReleasesPath $ApprovedReleasesPath -VerifyFileHashes
            if (-not $postLkg.ok) {
                throw "Reconciled LKG failed strict integrity verification ($($postLkg.errorCode): $($postLkg.message))."
            }
        }
    } catch {
        $postVerifyErr = $_
        $rbRes = & $restoreTransactionEntries -ForceRecoveryFailure:$forceRecFail
        throw "RECONCILIATION_POST_VERIFY_FAILED: RecoveryStatus=$($rbRes.Status); Restored=[$($rbRes.Restored -join ',')]; Removed=[$($rbRes.Removed -join ',')]; Skipped=[$($rbRes.Skipped -join ',')]; OriginalsDir='$originalsDir'; Detail=$($postVerifyErr.Exception.Message)"
    }

    $auditEntry = [ordered]@{
        timestamp           = $nowUtc
        operation           = "RECONCILE_BACKUP_METADATA"
        actor               = $actorName
        snapshotDir         = $canonicalSnapshotDir
        snapshotName        = $snapshotLeafName
        oldCommitSha        = $oldCommitShaProp
        oldCommitHash       = $oldCommitHashProp
        correctedCommitSha  = $correctedCommit
        correctedReleaseId  = $resolvedReleaseId
        newManifestSha256   = $newManifestHash
        lkgUpdated          = $lkgWillUpdate
        lkgOldCommit        = $lkgOldCommit
        originalsBackupDir  = $originalsDir
        verifiedFiles       = $snapCheck.verifiedFiles
        evidenceItems       = $evidence.evidenceItems
        databaseTouched     = $false
        serviceStopped      = $false
    }
    try {
        if (Test-SamAttFaultInjectionGate -RequestedPhase $TestFaultInjectionPhase -ExpectedPhase "AuditLogWrite" -RootPath $SamAttRoot -BackupPath $BackupRootDir -DeployPath $DeploymentsDir) {
            throw "Injected failure writing backup_reconciliation_audit.log."
        }
        $auditParent = Split-Path -Parent $AuditLogPath
        if (-not [string]::IsNullOrWhiteSpace($auditParent) -and -not (Test-Path -LiteralPath $auditParent)) {
            New-Item -ItemType Directory -Path $auditParent -Force | Out-Null
        }
        [System.IO.File]::AppendAllText($AuditLogPath, (($auditEntry | ConvertTo-Json -Compress -Depth 6) + "`r`n"), [System.Text.UTF8Encoding]::new($false))
    } catch {
        $auditErr = $_
        $rbRes = & $restoreTransactionEntries -ForceRecoveryFailure:$forceRecFail
        throw "RECONCILIATION_AUDIT_LOG_FAILED: Rolled back metadata edits safely (RecoveryStatus=$($rbRes.Status), Restored=[$($rbRes.Restored -join ',')], Removed=[$($rbRes.Removed -join ',')], OriginalsDir='$originalsDir'): $($auditErr.Exception.Message)"
    }

    if ($Json) {
        Write-Output ($auditEntry | ConvertTo-Json -Depth 6)
    } else {
        Write-Host "[PASS] Backup metadata reconciled safely (Old='$oldManifestCommit' -> Corrected='$correctedCommit', ReleaseId='$resolvedReleaseId', LKGUpdated=$lkgWillUpdate, OriginalsPreserved='$originalsDir', AuditLog='$AuditLogPath')." -ForegroundColor Green
    }
    exit 0
} finally {
    Release-AtomicLifecycleLock -Path $LockFilePath -LockHandle $lockHandle
}
