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
    [switch]$Apply,
    [switch]$UpdateLastKnownGood,
    [switch]$NonInteractive,
    [switch]$DryRun,
    [switch]$Json
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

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

function Write-SamAttAtomicUtf8File {
    param(
        [Parameter(Mandatory = $true)][string]$DestinationPath,
        [Parameter(Mandatory = $true)][string]$Content,
        [switch]$Ascii
    )
    $parentDir = Split-Path -Parent $DestinationPath
    if (-not [string]::IsNullOrWhiteSpace($parentDir) -and -not (Test-Path -LiteralPath $parentDir)) {
        New-Item -ItemType Directory -Path $parentDir -Force | Out-Null
    }
    $tmpPath = "$DestinationPath.tmp_$([Guid]::NewGuid().ToString('N').Substring(0, 8))"
    $enc = if ($Ascii) { [System.Text.Encoding]::ASCII } else { [System.Text.UTF8Encoding]::new($false) }
    [System.IO.File]::WriteAllText($tmpPath, $Content, $enc)
    if (Test-Path -LiteralPath $DestinationPath -PathType Leaf) {
        [System.IO.File]::Replace($tmpPath, $DestinationPath, $null)
    } else {
        [System.IO.File]::Move($tmpPath, $DestinationPath)
    }
}

# 1. Resolve target SnapshotDir
$lkgPath = Join-Path $BackupRootDir "last_known_good.json"
if ([string]::IsNullOrWhiteSpace($SnapshotDir)) {
    if (Test-Path -LiteralPath $lkgPath -PathType Leaf) {
        $lkgProbe = Get-Content -LiteralPath $lkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $lkgSnapDirProp = Get-SamAttObjectPropertyString -Object $lkgProbe -PropertyName "snapshotDir"
        $lkgSnapNameProp = Get-SamAttObjectPropertyString -Object $lkgProbe -PropertyName "snapshotName"
        if (-not [string]::IsNullOrWhiteSpace($lkgSnapDirProp) -and (Test-Path -LiteralPath $lkgSnapDirProp -PathType Container)) {
            $SnapshotDir = $lkgSnapDirProp
        } elseif (-not [string]::IsNullOrWhiteSpace($lkgSnapNameProp) -and (Test-Path -LiteralPath (Join-Path $BackupRootDir $lkgSnapNameProp) -PathType Container)) {
            $SnapshotDir = Join-Path $BackupRootDir $lkgSnapNameProp
        }
    }
    if ([string]::IsNullOrWhiteSpace($SnapshotDir)) {
        if (-not (Test-Path -LiteralPath $BackupRootDir -PathType Container)) {
            throw "BACKUP_ROOT_NOT_FOUND: $BackupRootDir does not exist."
        }
        $latest = Get-ChildItem -LiteralPath $BackupRootDir -Directory -Filter "app_snapshot_*" | Sort-Object CreationTime -Descending | Select-Object -First 1
        if ($null -eq $latest) {
            throw "NO_SNAPSHOTS_AVAILABLE: No application snapshots found in $BackupRootDir"
        }
        $SnapshotDir = $latest.FullName
    }
}

if (-not (Test-Path -LiteralPath $SnapshotDir -PathType Container)) {
    throw "SNAPSHOT_NOT_FOUND: Snapshot directory '$SnapshotDir' does not exist."
}
$canonicalSnapshotDir = [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $SnapshotDir -Force).FullName).TrimEnd('\', '/')
$snapshotLeafName = Split-Path -Leaf $canonicalSnapshotDir

# 2. Mandatory Read-Only Integrity Verification (Checksum + All Files SHA-256 & Size + Exact File Set + Embedded Manifest)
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

# 3. Validate Approved Release Policy & Rollback Approval for Embedded Release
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

# 4. Verify Independent Deployment Evidence & Check for Conflicting Staged Verification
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

# 5. Inspect Old Metadata & LKG Target State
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
    $manifestPath    = $snapCheck.manifestPath
    $manifestShaPath = "$manifestPath.sha256"
    $lkgShaPath      = "$lkgPath.sha256"

    $stamp = (Get-Date).ToString("yyyyMMdd_HHmmss_fff")
    $originalsDir = Join-Path $canonicalSnapshotDir "reconciliation_originals_$stamp"
    New-Item -ItemType Directory -Path $originalsDir -Force | Out-Null

    $preservedPairs = @()
    Copy-Item -LiteralPath $manifestPath -Destination (Join-Path $originalsDir "backup-manifest.json") -Force
    $preservedPairs += @{ Orig = (Join-Path $originalsDir "backup-manifest.json"); Target = $manifestPath }
    Copy-Item -LiteralPath $manifestShaPath -Destination (Join-Path $originalsDir "backup-manifest.json.sha256") -Force
    $preservedPairs += @{ Orig = (Join-Path $originalsDir "backup-manifest.json.sha256"); Target = $manifestShaPath }

    if ($lkgWillUpdate -and $lkgExists) {
        Copy-Item -LiteralPath $lkgPath -Destination (Join-Path $originalsDir "last_known_good.json") -Force
        $preservedPairs += @{ Orig = (Join-Path $originalsDir "last_known_good.json"); Target = $lkgPath }
        if (Test-Path -LiteralPath $lkgShaPath -PathType Leaf) {
            Copy-Item -LiteralPath $lkgShaPath -Destination (Join-Path $originalsDir "last_known_good.json.sha256") -Force
            $preservedPairs += @{ Orig = (Join-Path $originalsDir "last_known_good.json.sha256"); Target = $lkgShaPath }
        }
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
    try {
        Write-SamAttAtomicUtf8File -DestinationPath $manifestPath -Content $newManifestJson
        $newManifestHash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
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
            Write-SamAttAtomicUtf8File -DestinationPath $lkgPath -Content $newLkgJson
            $newLkgHash = (Get-FileHash -LiteralPath $lkgPath -Algorithm SHA256).Hash.ToLowerInvariant()
            Write-SamAttAtomicUtf8File -DestinationPath $lkgShaPath -Content ($newLkgHash + "`r`n") -Ascii
        }
    } catch {
        foreach ($pair in $preservedPairs) {
            if (Test-Path -LiteralPath $pair.Orig -PathType Leaf) {
                Copy-Item -LiteralPath $pair.Orig -Destination $pair.Target -Force -ErrorAction SilentlyContinue
            }
        }
        throw "RECONCILIATION_WRITE_FAILED: Rolled back metadata edits from '$originalsDir': $($_.Exception.Message)"
    }

    # Verify reconciled snapshot passes standard strict rollback safety check
    $postVerify = Test-SamAttSnapshotDirectorySafety -SnapshotDir $canonicalSnapshotDir -VerifyFileHashes
    if (-not $postVerify.ok -or -not (Compare-SamAttCommitSha -CommitA $postVerify.commitSha -CommitB $correctedCommit)) {
        foreach ($pair in $preservedPairs) {
            if (Test-Path -LiteralPath $pair.Orig -PathType Leaf) {
                Copy-Item -LiteralPath $pair.Orig -Destination $pair.Target -Force -ErrorAction SilentlyContinue
            }
        }
        throw "RECONCILIATION_POST_VERIFY_FAILED: Reconciled metadata failed strict post-verification; restored originals."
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
    $auditParent = Split-Path -Parent $AuditLogPath
    if (-not [string]::IsNullOrWhiteSpace($auditParent) -and -not (Test-Path -LiteralPath $auditParent)) {
        New-Item -ItemType Directory -Path $auditParent -Force | Out-Null
    }
    [System.IO.File]::AppendAllText($AuditLogPath, (($auditEntry | ConvertTo-Json -Compress -Depth 6) + "`r`n"), [System.Text.UTF8Encoding]::new($false))

    if ($Json) {
        Write-Output ($auditEntry | ConvertTo-Json -Depth 6)
    } else {
        Write-Host "[PASS] Backup metadata reconciled safely (Old='$oldManifestCommit' -> Corrected='$correctedCommit', ReleaseId='$resolvedReleaseId', LKGUpdated=$lkgWillUpdate, OriginalsPreserved='$originalsDir', AuditLog='$AuditLogPath')." -ForegroundColor Green
    }
    exit 0
} finally {
    Release-AtomicLifecycleLock -Path $LockFilePath -LockHandle $lockHandle
}
