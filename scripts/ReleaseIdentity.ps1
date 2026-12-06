<#
.SYNOPSIS
    Sam_Att V2 Standalone - Shared Release Identity, LKG Schema & Evidence Verification Helpers
.DESCRIPTION
    Pure read-only helper functions (100% 7-bit ASCII, Windows PowerShell 5.1 & Set-StrictMode -Version Latest safe):
    - Authoritative release identity resolution: release-manifest.json takes precedence over .git HEAD;
      stale .git HEAD never overrides an installed release-manifest.json; corrupt or unestablished
      production identities fail closed without silently falling back to "unknown".
    - Canonical backup & last_known_good.json metadata contract supporting commitHash-only,
      commitSha-only, and canonical (commitSha + commitHash + schemaVersion=2) formats, while
      rejecting conflicting commitHash vs commitSha values.
    - Pre-stop snapshot, embedded release-manifest.json, checksum, and approved rollback policy verification.
    - Independent deployment evidence inspection across staged-verification.json, processed requests,
      deploy_jobs, cached artifact zips, and deployment logs.
    Note: Contains ZERO mutating commands (no locks, no service control, no file deletions) so read-only
    utilities like Check_Sam_Att.ps1 can dot-source this module safely.
#>

function Test-SamAttValidCommitHex {
    param(
        [string]$Value,
        [switch]$Require40Hex
    )
    if ([string]::IsNullOrWhiteSpace($Value)) {
        return $false
    }
    $trimmed = $Value.Trim()
    if ($trimmed -ieq "unknown" -or $trimmed -ieq "null" -or $trimmed -ieq "none") {
        return $false
    }
    if ($Require40Hex) {
        return ($trimmed -match '^[0-9a-fA-F]{40}$')
    }
    return ($trimmed -match '^[0-9a-fA-F]{7,40}$')
}

function Compare-SamAttCommitSha {
    param(
        [string]$CommitA,
        [string]$CommitB
    )
    if (-not (Test-SamAttValidCommitHex -Value $CommitA) -or -not (Test-SamAttValidCommitHex -Value $CommitB)) {
        return $false
    }
    $a = $CommitA.Trim().ToLowerInvariant()
    $b = $CommitB.Trim().ToLowerInvariant()
    if ($a -eq $b) {
        return $true
    }
    if ($a.Length -eq 40 -and $b.Length -eq 40) {
        return $false
    }
    return ($a.StartsWith($b, [System.StringComparison]::OrdinalIgnoreCase) -or $b.StartsWith($a, [System.StringComparison]::OrdinalIgnoreCase))
}

function Get-SamAttObjectPropertyString {
    param(
        $Object,
        [Parameter(Mandatory = $true)][string]$PropertyName
    )
    if ($null -eq $Object) {
        return $null
    }
    $prop = $Object.PSObject.Properties[$PropertyName]
    if ($null -eq $prop -or $null -eq $prop.Value) {
        return $null
    }
    return [string]$prop.Value
}

function Invoke-SamAttGitQuerySafe {
    param(
        [Parameter(Mandatory = $true)][string]$RepoDir,
        [Parameter(Mandatory = $true)][string[]]$Arguments
    )
    if ([string]::IsNullOrWhiteSpace($RepoDir) -or -not (Test-Path -LiteralPath (Join-Path $RepoDir ".git"))) {
        return [PSCustomObject]@{
            ok       = $false
            exitCode = -1
            output   = ""
        }
    }
    $gitCmd = Get-Command git -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $gitCmd) {
        return [PSCustomObject]@{
            ok       = $false
            exitCode = -1
            output   = ""
        }
    }
    $prevPref = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $rawOut = & git -C $RepoDir @Arguments 2>&1
        $exitCode = if ($null -ne $LASTEXITCODE) { [int]$LASTEXITCODE } else { 0 }
        $lines = @()
        foreach ($item in @($rawOut)) {
            if ($item -is [System.Management.Automation.ErrorRecord]) {
                continue
            }
            $s = [string]$item
            if (-not [string]::IsNullOrWhiteSpace($s)) {
                $lines += $s
            }
        }
        return [PSCustomObject]@{
            ok       = ($exitCode -eq 0)
            exitCode = $exitCode
            output   = (($lines -join "`n").Trim())
        }
    } catch {
        return [PSCustomObject]@{
            ok       = $false
            exitCode = -1
            output   = ""
        }
    } finally {
        $ErrorActionPreference = $prevPref
    }
}

function Resolve-SamAttMetadataCommitIdentity {
    param(
        [Parameter(Mandatory = $true)]$MetadataObject,
        [string]$ContextName = "metadata"
    )
    if ($null -eq $MetadataObject) {
        return [PSCustomObject]@{
            ok             = $false
            errorCode      = "MISSING_OR_INVALID_COMMIT_METADATA"
            message        = "${ContextName}: Metadata object is null."
            commitSha      = ""
            metadataFormat = "invalid"
            releaseId      = ""
            version        = ""
            schemaVersion  = 0
        }
    }

    $rawSha  = Get-SamAttObjectPropertyString -Object $MetadataObject -PropertyName "commitSha"
    $rawHash = Get-SamAttObjectPropertyString -Object $MetadataObject -PropertyName "commitHash"
    $relId   = Get-SamAttObjectPropertyString -Object $MetadataObject -PropertyName "releaseId"
    $ver     = Get-SamAttObjectPropertyString -Object $MetadataObject -PropertyName "version"
    $svRaw   = Get-SamAttObjectPropertyString -Object $MetadataObject -PropertyName "schemaVersion"
    $schemaVer = 0
    if (-not [string]::IsNullOrWhiteSpace($svRaw)) {
        [void][int]::TryParse($svRaw, [ref]$schemaVer)
    }

    $hasShaProp  = ($null -ne $MetadataObject.PSObject.Properties["commitSha"]) -and (-not [string]::IsNullOrWhiteSpace($rawSha))
    $hasHashProp = ($null -ne $MetadataObject.PSObject.Properties["commitHash"]) -and (-not [string]::IsNullOrWhiteSpace($rawHash))

    if (-not $hasShaProp -and -not $hasHashProp) {
        return [PSCustomObject]@{
            ok             = $false
            errorCode      = "MISSING_OR_INVALID_COMMIT_METADATA"
            message        = "${ContextName}: Neither commitSha nor commitHash is present."
            commitSha      = ""
            metadataFormat = "missing"
            releaseId      = if ($null -ne $relId) { $relId.Trim() } else { "" }
            version        = if ($null -ne $ver) { $ver.Trim() } else { "" }
            schemaVersion  = $schemaVer
        }
    }

    $normSha  = if ($hasShaProp) { $rawSha.Trim().ToLowerInvariant() } else { "" }
    $normHash = if ($hasHashProp) { $rawHash.Trim().ToLowerInvariant() } else { "" }

    if ($hasShaProp -and -not (Test-SamAttValidCommitHex -Value $normSha)) {
        return [PSCustomObject]@{
            ok             = $false
            errorCode      = "MISSING_OR_INVALID_COMMIT_METADATA"
            message        = "${ContextName}: Invalid commitSha value '$rawSha'."
            commitSha      = ""
            metadataFormat = "invalid"
            releaseId      = if ($null -ne $relId) { $relId.Trim() } else { "" }
            version        = if ($null -ne $ver) { $ver.Trim() } else { "" }
            schemaVersion  = $schemaVer
        }
    }

    if ($hasHashProp -and -not (Test-SamAttValidCommitHex -Value $normHash)) {
        return [PSCustomObject]@{
            ok             = $false
            errorCode      = "MISSING_OR_INVALID_COMMIT_METADATA"
            message        = "${ContextName}: Invalid commitHash value '$rawHash'."
            commitSha      = ""
            metadataFormat = "invalid"
            releaseId      = if ($null -ne $relId) { $relId.Trim() } else { "" }
            version        = if ($null -ne $ver) { $ver.Trim() } else { "" }
            schemaVersion  = $schemaVer
        }
    }

    if ($hasShaProp -and $hasHashProp -and ($normSha -ne $normHash)) {
        return [PSCustomObject]@{
            ok             = $false
            errorCode      = "CONFLICTING_COMMIT_METADATA"
            message        = "${ContextName}: Conflicting commitSha '$normSha' and commitHash '$normHash'."
            commitSha      = ""
            metadataFormat = "conflicting"
            releaseId      = if ($null -ne $relId) { $relId.Trim() } else { "" }
            version        = if ($null -ne $ver) { $ver.Trim() } else { "" }
            schemaVersion  = $schemaVer
        }
    }

    $resolved = if ($hasShaProp) { $normSha } else { $normHash }
    $fmt = if ($hasShaProp -and $hasHashProp) {
        if ($schemaVer -ge 2) { "canonical-v2" } else { "dual-synced" }
    } elseif ($hasShaProp) {
        "commitSha-only"
    } else {
        "commitHash-only"
    }

    return [PSCustomObject]@{
        ok             = $true
        errorCode      = ""
        message        = ""
        commitSha      = $resolved
        metadataFormat = $fmt
        releaseId      = if ($null -ne $relId) { $relId.Trim() } else { "" }
        version        = if ($null -ne $ver) { $ver.Trim() } else { "" }
        schemaVersion  = $schemaVer
    }
}

function Read-SamAttSha256SidecarValue {
    param([Parameter(Mandatory = $true)][string]$SidecarPath)
    if (-not (Test-Path -LiteralPath $SidecarPath -PathType Leaf)) {
        return $null
    }
    $raw = [System.IO.File]::ReadAllText($SidecarPath, [System.Text.Encoding]::UTF8).Trim()
    if ([string]::IsNullOrWhiteSpace($raw)) {
        return ""
    }
    $firstToken = ($raw -split '\s+')[0].Trim().ToLowerInvariant()
    return $firstToken
}

function Resolve-SamAttInstalledReleaseIdentity {
    param(
        [Parameter(Mandatory = $true)][string]$AppDir
    )

    $pkgVersion = "unknown"
    $pkgPath = Join-Path $AppDir "package.json"
    if (Test-Path -LiteralPath $pkgPath -PathType Leaf) {
        try {
            $pkgObj = Get-Content -LiteralPath $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $v = Get-SamAttObjectPropertyString -Object $pkgObj -PropertyName "version"
            if (-not [string]::IsNullOrWhiteSpace($v)) {
                $pkgVersion = $v.Trim()
            }
        } catch {}
    }

    $hasGitDir = Test-Path -LiteralPath (Join-Path $AppDir ".git")
    $gitHeadCommit = ""
    $workingTreeStatus = "NO_GIT_WORKTREE"
    $workingTreeClean  = $true

    if ($hasGitDir) {
        $headRes = Invoke-SamAttGitQuerySafe -RepoDir $AppDir -Arguments @("rev-parse", "HEAD")
        if ($headRes.ok -and (Test-SamAttValidCommitHex -Value $headRes.output -Require40Hex)) {
            $gitHeadCommit = $headRes.output.Trim().ToLowerInvariant()
        }
        $statusRes = Invoke-SamAttGitQuerySafe -RepoDir $AppDir -Arguments @("status", "--porcelain")
        if ($statusRes.ok) {
            if ([string]::IsNullOrWhiteSpace($statusRes.output)) {
                $workingTreeStatus = "CLEAN"
                $workingTreeClean  = $true
            } else {
                $workingTreeStatus = "DIRTY"
                $workingTreeClean  = $false
            }
        } else {
            $workingTreeStatus = "GIT_STATUS_UNAVAILABLE"
        }
    }

    $manifestPath = Join-Path $AppDir "release-manifest.json"
    if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
        try {
            $mObj = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
        } catch {
            return [PSCustomObject]@{
                ok                    = $false
                errorCode             = "INVALID_RELEASE_MANIFEST"
                errorMessage          = "INVALID_RELEASE_MANIFEST: Failed to parse '$manifestPath': $($_.Exception.Message)"
                manifestPresent       = $true
                manifestPath          = $manifestPath
                version               = $pkgVersion
                releaseId             = "unknown"
                commitSha             = ""
                releaseIdentitySource = "release-manifest"
                installClassification = "PRODUCTION_ARTIFACT_INVALID"
                hasGitWorktree        = $hasGitDir
                gitHeadCommit         = $gitHeadCommit
                staleGitHeadIgnored   = $false
                workingTreeStatus     = $workingTreeStatus
                workingTreeClean      = $workingTreeClean
            }
        }

        $commitCheck = Resolve-SamAttMetadataCommitIdentity -MetadataObject $mObj -ContextName "release-manifest.json"
        if (-not $commitCheck.ok) {
            return [PSCustomObject]@{
                ok                    = $false
                errorCode             = "INVALID_RELEASE_MANIFEST"
                errorMessage          = "INVALID_RELEASE_MANIFEST: '$manifestPath' has invalid commit identity ($($commitCheck.message))"
                manifestPresent       = $true
                manifestPath          = $manifestPath
                version               = if (-not [string]::IsNullOrWhiteSpace($commitCheck.version)) { $commitCheck.version } else { $pkgVersion }
                releaseId             = if (-not [string]::IsNullOrWhiteSpace($commitCheck.releaseId)) { $commitCheck.releaseId } else { "unknown" }
                commitSha             = ""
                releaseIdentitySource = "release-manifest"
                installClassification = "PRODUCTION_ARTIFACT_INVALID"
                hasGitWorktree        = $hasGitDir
                gitHeadCommit         = $gitHeadCommit
                staleGitHeadIgnored   = $false
                workingTreeStatus     = $workingTreeStatus
                workingTreeClean      = $workingTreeClean
            }
        }

        $resolvedVersion = if (-not [string]::IsNullOrWhiteSpace($commitCheck.version)) { $commitCheck.version } elseif ($pkgVersion -ne "unknown") { $pkgVersion } else { "2.0.0" }
        $shortSha = $commitCheck.commitSha.Substring(0, [Math]::Min(8, $commitCheck.commitSha.Length))
        $resolvedRelId = if (-not [string]::IsNullOrWhiteSpace($commitCheck.releaseId)) { $commitCheck.releaseId } else { "v$resolvedVersion-$shortSha" }
        $staleIgnored = (-not [string]::IsNullOrWhiteSpace($gitHeadCommit)) -and (-not (Compare-SamAttCommitSha -CommitA $commitCheck.commitSha -CommitB $gitHeadCommit))

        return [PSCustomObject]@{
            ok                    = $true
            errorCode             = ""
            errorMessage          = ""
            manifestPresent       = $true
            manifestPath          = $manifestPath
            version               = $resolvedVersion
            releaseId             = $resolvedRelId
            commitSha             = $commitCheck.commitSha
            releaseIdentitySource = "release-manifest"
            installClassification = "PRODUCTION_ARTIFACT"
            hasGitWorktree        = $hasGitDir
            gitHeadCommit         = $gitHeadCommit
            staleGitHeadIgnored   = $staleIgnored
            workingTreeStatus     = $workingTreeStatus
            workingTreeClean      = $workingTreeClean
        }
    }

    # No release-manifest.json: support existing Git source development workflows only when .git HEAD is valid
    if ($hasGitDir -and (Test-SamAttValidCommitHex -Value $gitHeadCommit -Require40Hex)) {
        $resolvedVersion = if ($pkgVersion -ne "unknown") { $pkgVersion } else { "2.0.0" }
        $shortSha = $gitHeadCommit.Substring(0, 8)
        $classification = if ($workingTreeStatus -eq "CLEAN") { "DEV_CLEAN_GIT_WORKTREE" } else { "DEV_DIRTY_GIT_WORKTREE" }
        return [PSCustomObject]@{
            ok                    = $true
            errorCode             = ""
            errorMessage          = ""
            manifestPresent       = $false
            manifestPath          = $manifestPath
            version               = $resolvedVersion
            releaseId             = "v$resolvedVersion-$shortSha"
            commitSha             = $gitHeadCommit
            releaseIdentitySource = "git-head"
            installClassification = $classification
            hasGitWorktree        = $true
            gitHeadCommit         = $gitHeadCommit
            staleGitHeadIgnored   = $false
            workingTreeStatus     = $workingTreeStatus
            workingTreeClean      = $workingTreeClean
        }
    }

    return [PSCustomObject]@{
        ok                    = $false
        errorCode             = "RELEASE_IDENTITY_UNESTABLISHED"
        errorMessage          = "RELEASE_IDENTITY_UNESTABLISHED: Cannot determine installed release identity for '$AppDir'. Neither a valid release-manifest.json nor a valid .git HEAD was found."
        manifestPresent       = $false
        manifestPath          = $manifestPath
        version               = $pkgVersion
        releaseId             = "unknown"
        commitSha             = ""
        releaseIdentitySource = "none"
        installClassification = "UNESTABLISHED"
        hasGitWorktree        = $hasGitDir
        gitHeadCommit         = $gitHeadCommit
        staleGitHeadIgnored   = $false
        workingTreeStatus     = $workingTreeStatus
        workingTreeClean      = $workingTreeClean
    }
}

function Test-SamAttPathNoReparsePoint {
    param(
        [Parameter(Mandatory = $true)][string]$TargetPath,
        [string]$FailureCode = "SYMLINK_OR_JUNCTION_FORBIDDEN"
    )
    if ([string]::IsNullOrWhiteSpace($TargetPath)) { return }
    $current = [System.IO.Path]::GetFullPath($TargetPath)
    while (-not [string]::IsNullOrWhiteSpace($current)) {
        if (Test-Path -LiteralPath $current) {
            $item = Get-Item -LiteralPath $current -Force
            if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw "${FailureCode}: Path '$current' is a symbolic link or junction."
            }
        }
        $parent = Split-Path -Parent $current
        if ($parent -eq $current) { break }
        $current = $parent
    }
}

function Test-SamAttSnapshotDirectorySafety {
    param(
        [Parameter(Mandatory = $true)][string]$SnapshotDir,
        [switch]$VerifyFileHashes,
        [switch]$VerifyExactFileSet,
        [switch]$AllowMetadataCommitMismatchForReconciliation
    )
    if (-not (Test-Path -LiteralPath $SnapshotDir -PathType Container)) {
        throw "SNAPSHOT_NOT_FOUND: Snapshot directory '$SnapshotDir' does not exist."
    }
    Test-SamAttPathNoReparsePoint -TargetPath $SnapshotDir

    $appSnapDir      = Join-Path $SnapshotDir "AppSnapshot"
    $manifestPath    = Join-Path $SnapshotDir "backup-manifest.json"
    $manifestShaFile = "$manifestPath.sha256"

    if (-not (Test-Path -LiteralPath $appSnapDir -PathType Container)) {
        throw "INVALID_SNAPSHOT: Missing AppSnapshot directory in '$SnapshotDir'."
    }
    Test-SamAttPathNoReparsePoint -TargetPath $appSnapDir
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        throw "INVALID_SNAPSHOT_MANIFEST: Missing backup-manifest.json in '$SnapshotDir'."
    }
    Test-SamAttPathNoReparsePoint -TargetPath $manifestPath
    if (-not (Test-Path -LiteralPath $manifestShaFile -PathType Leaf)) {
        throw "INVALID_SNAPSHOT_CHECKSUM: Missing backup-manifest.json.sha256 in '$SnapshotDir'."
    }
    Test-SamAttPathNoReparsePoint -TargetPath $manifestShaFile

    $expectedManifestHash = Read-SamAttSha256SidecarValue -SidecarPath $manifestShaFile
    $actualManifestHash   = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ([string]::IsNullOrWhiteSpace($expectedManifestHash) -or ($expectedManifestHash -ne $actualManifestHash)) {
        throw "SNAPSHOT_MANIFEST_CHECKSUM_MISMATCH: Snapshot manifest checksum mismatch (expected '$expectedManifestHash', got '$actualManifestHash')."
    }

    try {
        $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    } catch {
        throw "INVALID_SNAPSHOT_MANIFEST_JSON: Failed to parse '$manifestPath': $($_.Exception.Message)"
    }

    $manifestCommitCheck = Resolve-SamAttMetadataCommitIdentity -MetadataObject $manifest -ContextName "backup-manifest.json"
    if (-not $manifestCommitCheck.ok -and -not $AllowMetadataCommitMismatchForReconciliation) {
        throw "$($manifestCommitCheck.errorCode): $($manifestCommitCheck.message)"
    }

    $canonicalAppSnapRoot = [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $appSnapDir -Force).FullName).TrimEnd('\', '/')
    $canonicalRootPrefix  = $canonicalAppSnapRoot + [System.IO.Path]::DirectorySeparatorChar

    $coreRequired = @("package.json", "server.ts")
    foreach ($reqRel in $coreRequired) {
        $fullReq = Join-Path $canonicalAppSnapRoot ($reqRel.Replace('/', '\'))
        if (-not (Test-Path -LiteralPath $fullReq -PathType Leaf)) {
            throw "SNAPSHOT_INCOMPLETE: Missing required core file '$reqRel' in '$canonicalAppSnapRoot'."
        }
    }

    $filesProp = $manifest.PSObject.Properties["files"]
    if ($null -eq $filesProp -or $null -eq $manifest.files -or @($manifest.files).Count -eq 0) {
        throw "SNAPSHOT_MANIFEST_FILES_EMPTY: backup-manifest.json does not contain a valid 'files' SHA-256 manifest array."
    }
    $filesArray = @($manifest.files)
    $reqCountStr = Get-SamAttObjectPropertyString -Object $manifest -PropertyName "requiredFilesCount"
    $reqCountInt = 0
    if (-not [string]::IsNullOrWhiteSpace($reqCountStr) -and [int]::TryParse($reqCountStr, [ref]$reqCountInt)) {
        if ($reqCountInt -ne $filesArray.Count) {
            throw "SNAPSHOT_FILE_COUNT_MISMATCH: Manifest declares requiredFilesCount=$reqCountInt but lists $($filesArray.Count) files."
        }
    }

    $expectedRelSet = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    $verifiedCount = 0

    foreach ($entry in $filesArray) {
        $rel = Get-SamAttObjectPropertyString -Object $entry -PropertyName "relativePath"
        $expectedSha = Get-SamAttObjectPropertyString -Object $entry -PropertyName "sha256"
        if ([string]::IsNullOrWhiteSpace($rel) -or [string]::IsNullOrWhiteSpace($expectedSha)) {
            throw "SNAPSHOT_MANIFEST_CORRUPT_ENTRY: File entry in backup-manifest.json is missing relativePath or sha256."
        }
        $normalizedRel = $rel.Replace('\', '/')
        if ([System.IO.Path]::IsPathRooted($rel) -or
            $normalizedRel.StartsWith("/") -or
            $normalizedRel.Contains(":") -or
            ($normalizedRel -split '/' | Where-Object { $_ -eq ".." -or $_ -eq "." -or $_ -eq "" })) {
            throw "SNAPSHOT_PATH_TRAVERSAL_REJECTED: Manifest entry relativePath '$rel' is invalid, rooted, or contains path traversal."
        }
        if (-not $expectedRelSet.Add($normalizedRel)) {
            throw "SNAPSHOT_MANIFEST_DUPLICATE_ENTRY: Duplicate file entry '$normalizedRel' in backup-manifest.json."
        }
        $candidatePath = [System.IO.Path]::GetFullPath((Join-Path $canonicalAppSnapRoot ($normalizedRel.Replace('/', '\'))))
        if (-not $candidatePath.StartsWith($canonicalRootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "SNAPSHOT_PATH_TRAVERSAL_REJECTED: Manifest entry '$rel' resolves outside AppSnapshot ('$candidatePath')."
        }
        if (-not (Test-Path -LiteralPath $candidatePath -PathType Leaf)) {
            throw "SNAPSHOT_FILE_MISSING: Required file '$rel' listed in manifest is missing from '$canonicalAppSnapRoot'."
        }
        $fileInfo = Get-Item -LiteralPath $candidatePath -Force
        if (($fileInfo.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "SYMLINK_OR_JUNCTION_FORBIDDEN: Snapshot file '$candidatePath' is a symbolic link or junction."
        }

        $sizeStr = Get-SamAttObjectPropertyString -Object $entry -PropertyName "sizeBytes"
        if (-not [string]::IsNullOrWhiteSpace($sizeStr)) {
            $expectedSize = [int64]0
            if ([int64]::TryParse($sizeStr, [ref]$expectedSize)) {
                if ([int64]$fileInfo.Length -ne $expectedSize) {
                    throw "SNAPSHOT_FILE_SIZE_MISMATCH: File '$rel' failed size verification (expected $expectedSize bytes, got $($fileInfo.Length) bytes)."
                }
            }
        }

        if ($VerifyFileHashes) {
            $actualSha = (Get-FileHash -LiteralPath $candidatePath -Algorithm SHA256).Hash
            if (-not $actualSha.Equals($expectedSha.Trim(), [System.StringComparison]::OrdinalIgnoreCase)) {
                throw "SNAPSHOT_FILE_HASH_MISMATCH: File '$rel' failed SHA-256 verification (expected $expectedSha, got $actualSha)."
            }
        }
        $verifiedCount++
    }

    if ($VerifyExactFileSet) {
        $actualFiles = @(Get-ChildItem -LiteralPath $canonicalAppSnapRoot -Recurse -File | Sort-Object FullName)
        foreach ($af in $actualFiles) {
            if (($af.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw "SYMLINK_OR_JUNCTION_FORBIDDEN: Snapshot file '$($af.FullName)' is a symbolic link or junction."
            }
            $afFull = [System.IO.Path]::GetFullPath($af.FullName)
            $afRel  = $afFull.Substring($canonicalRootPrefix.Length).Replace('\', '/')
            if (-not $expectedRelSet.Contains($afRel)) {
                throw "SNAPSHOT_UNEXPECTED_EXTRA_FILES: Snapshot contains unmanifested file '$afRel' not listed in backup-manifest.json."
            }
        }
        if ($actualFiles.Count -ne $filesArray.Count) {
            throw "SNAPSHOT_FILE_COUNT_MISMATCH: AppSnapshot contains $($actualFiles.Count) files but backup-manifest.json lists $($filesArray.Count)."
        }
    }

    # Check embedded AppSnapshot\release-manifest.json
    $embeddedManifestPath = Join-Path $canonicalAppSnapRoot "release-manifest.json"
    $embeddedPresent      = Test-Path -LiteralPath $embeddedManifestPath -PathType Leaf
    $embeddedIdentity     = $null
    $srcClassification    = Get-SamAttObjectPropertyString -Object $manifest -PropertyName "installClassification"
    $srcIdentityMode      = Get-SamAttObjectPropertyString -Object $manifest -PropertyName "releaseIdentitySource"

    if ($embeddedPresent) {
        try {
            $embObj = Get-Content -LiteralPath $embeddedManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
        } catch {
            throw "INVALID_EMBEDDED_RELEASE_MANIFEST: Failed to parse embedded '$embeddedManifestPath': $($_.Exception.Message)"
        }
        $embCheck = Resolve-SamAttMetadataCommitIdentity -MetadataObject $embObj -ContextName "AppSnapshot\release-manifest.json"
        if (-not $embCheck.ok) {
            throw "INVALID_EMBEDDED_RELEASE_MANIFEST: Embedded '$embeddedManifestPath' has invalid commit identity ($($embCheck.message))"
        }
        $embeddedIdentity = $embCheck
        if (-not $AllowMetadataCommitMismatchForReconciliation) {
            if (-not (Compare-SamAttCommitSha -CommitA $manifestCommitCheck.commitSha -CommitB $embCheck.commitSha)) {
                throw "SNAPSHOT_IDENTITY_MISMATCH: Snapshot manifest commit '$($manifestCommitCheck.commitSha)' does not match embedded AppSnapshot\release-manifest.json commit '$($embCheck.commitSha)'."
            }
        }
    } elseif ($AllowMetadataCommitMismatchForReconciliation) {
        throw "SNAPSHOT_EMBEDDED_MANIFEST_MISSING: Safe reconciliation requires embedded AppSnapshot\release-manifest.json in '$canonicalAppSnapRoot'."
    } elseif (($srcClassification -eq "PRODUCTION_ARTIFACT") -or ($srcIdentityMode -eq "release-manifest")) {
        throw "SNAPSHOT_EMBEDDED_MANIFEST_MISSING: Snapshot declares '$srcClassification' / '$srcIdentityMode' but AppSnapshot\release-manifest.json is missing."
    }

    return [PSCustomObject]@{
        ok                        = $true
        snapshotDir               = $SnapshotDir
        appSnapDir                = $canonicalAppSnapRoot
        manifest                  = $manifest
        manifestPath              = $manifestPath
        manifestSha256            = $actualManifestHash
        manifestCommitCheck       = $manifestCommitCheck
        commitSha                 = $manifestCommitCheck.commitSha
        metadataFormat            = $manifestCommitCheck.metadataFormat
        version                   = $manifestCommitCheck.version
        releaseId                 = $manifestCommitCheck.releaseId
        verifiedFiles             = $verifiedCount
        embeddedManifestPresent   = $embeddedPresent
        embeddedManifestPath      = $embeddedManifestPath
        embeddedIdentity          = $embeddedIdentity
    }
}

function Test-SamAttBackupAndLkgIntegrity {
    param(
        [Parameter(Mandatory = $true)][string]$BackupDir,
        [string]$LkgPath = "",
        [string]$ApprovedReleasesPath = "",
        [switch]$VerifyFileHashes
    )

    if ([string]::IsNullOrWhiteSpace($LkgPath)) {
        $LkgPath = Join-Path $BackupDir "last_known_good.json"
    }

    if (-not (Test-Path -LiteralPath $LkgPath -PathType Leaf)) {
        return [PSCustomObject]@{
            present             = $false
            ok                  = $true
            errorCode           = ""
            message             = "No last_known_good.json present."
            summaryText         = "NONE"
            lkgMetadataFormat   = "none"
            lkgCommitSha        = ""
            snapshotDir         = ""
            snapshotName        = ""
            manifestSha256      = ""
            embeddedCommitSha   = ""
            rollbackApproved    = $null
        }
    }

    try {
        Test-SamAttPathNoReparsePoint -TargetPath $LkgPath
        $lkgShaFile = "$LkgPath.sha256"
        if (Test-Path -LiteralPath $lkgShaFile -PathType Leaf) {
            $expectedLkgSha = Read-SamAttSha256SidecarValue -SidecarPath $lkgShaFile
            $actualLkgSha   = (Get-FileHash -LiteralPath $LkgPath -Algorithm SHA256).Hash.ToLowerInvariant()
            if ([string]::IsNullOrWhiteSpace($expectedLkgSha) -or ($expectedLkgSha -ne $actualLkgSha)) {
                throw "LKG_CHECKSUM_MISMATCH: last_known_good.json checksum mismatch (expected '$expectedLkgSha', got '$actualLkgSha')."
            }
        }

        $lkgObj = Get-Content -LiteralPath $LkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $lkgCommitCheck = Resolve-SamAttMetadataCommitIdentity -MetadataObject $lkgObj -ContextName "last_known_good.json"
        if (-not $lkgCommitCheck.ok) {
            throw "$($lkgCommitCheck.errorCode): $($lkgCommitCheck.message)"
        }

        $snapDir = Get-SamAttObjectPropertyString -Object $lkgObj -PropertyName "snapshotDir"
        $snapName = Get-SamAttObjectPropertyString -Object $lkgObj -PropertyName "snapshotName"
        if ([string]::IsNullOrWhiteSpace($snapDir) -and (-not [string]::IsNullOrWhiteSpace($snapName))) {
            $snapDir = Join-Path $BackupDir $snapName
        }
        if ([string]::IsNullOrWhiteSpace($snapDir)) {
            throw "LKG_SNAPSHOT_PATH_MISSING: last_known_good.json is missing snapshotDir and snapshotName."
        }
        if ([string]::IsNullOrWhiteSpace($snapName)) {
            $snapName = Split-Path -Leaf $snapDir
        }

        $snapResult = Test-SamAttSnapshotDirectorySafety -SnapshotDir $snapDir -VerifyFileHashes:$VerifyFileHashes

        $lkgManifestSha = Get-SamAttObjectPropertyString -Object $lkgObj -PropertyName "manifestSha256"
        if (-not [string]::IsNullOrWhiteSpace($lkgManifestSha)) {
            if (-not $lkgManifestSha.Trim().Equals($snapResult.manifestSha256, [System.StringComparison]::OrdinalIgnoreCase)) {
                throw "LKG_MANIFEST_SHA256_MISMATCH: last_known_good.json manifestSha256 '$lkgManifestSha' does not match snapshot manifest '$($snapResult.manifestSha256)'."
            }
        }

        if (-not (Compare-SamAttCommitSha -CommitA $lkgCommitCheck.commitSha -CommitB $snapResult.commitSha)) {
            throw "LKG_SNAPSHOT_COMMIT_MISMATCH: last_known_good.json commit '$($lkgCommitCheck.commitSha)' does not match snapshot commit '$($snapResult.commitSha)'."
        }

        $rollbackApproved = $null
        if (-not [string]::IsNullOrWhiteSpace($ApprovedReleasesPath) -and (Test-Path -LiteralPath $ApprovedReleasesPath -PathType Leaf)) {
            Test-SamAttPathNoReparsePoint -TargetPath $ApprovedReleasesPath
            $polObj = Get-Content -LiteralPath $ApprovedReleasesPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($null -eq $polObj -or
                $null -eq $polObj.PSObject.Properties["schemaVersion"] -or
                [int]$polObj.schemaVersion -ne 1 -or
                $null -eq $polObj.PSObject.Properties["autoUpdate"] -or
                [bool]$polObj.autoUpdate -eq $true -or
                $null -eq $polObj.PSObject.Properties["approvedReleases"]) {
                throw "APPROVED_POLICY_SCHEMA_INVALID: Cannot validate rollback policy because '$ApprovedReleasesPath' is invalid."
            }
            $matchedRel = @($polObj.approvedReleases) | Where-Object {
                $entrySha = Get-SamAttObjectPropertyString -Object $_ -PropertyName "commitSha"
                $rbFlag   = $_.PSObject.Properties["rollbackAllowed"]
                (Compare-SamAttCommitSha -CommitA $entrySha -CommitB $snapResult.commitSha) -and ($null -ne $rbFlag) -and ([bool]$rbFlag.Value -eq $true)
            } | Select-Object -First 1
            if ($null -eq $matchedRel) {
                $rollbackApproved = $false
                throw "ROLLBACK_NOT_APPROVED: Backup snapshot commit '$($snapResult.commitSha)' is not listed with rollbackAllowed=true in '$ApprovedReleasesPath'."
            }
            $rollbackApproved = $true
        }

        $updAt = Get-SamAttObjectPropertyString -Object $lkgObj -PropertyName "updatedAt"
        $embCommit = if ($snapResult.embeddedManifestPresent -and $null -ne $snapResult.embeddedIdentity) {
            $snapResult.embeddedIdentity.commitSha
        } else {
            ""
        }
        return [PSCustomObject]@{
            present             = $true
            ok                  = $true
            errorCode           = ""
            message             = ""
            summaryText         = "$snapName (Commit=$($snapResult.commitSha), Format=$($lkgCommitCheck.metadataFormat), Files=$($snapResult.verifiedFiles), RollbackApproved=$rollbackApproved, UpdatedAt=$updAt)"
            lkgMetadataFormat   = $lkgCommitCheck.metadataFormat
            lkgCommitSha        = $lkgCommitCheck.commitSha
            snapshotDir         = $snapDir
            snapshotName        = $snapName
            manifestSha256      = $snapResult.manifestSha256
            embeddedCommitSha   = $embCommit
            rollbackApproved    = $rollbackApproved
        }
    } catch {
        $msg = $_.Exception.Message
        $code = "BACKUP_VALIDATION_FAILED"
        if ($msg -match '^([A-Z0-9_]+):') {
            $code = $Matches[1]
        }
        return [PSCustomObject]@{
            present             = $true
            ok                  = $false
            errorCode           = $code
            message             = $msg
            summaryText         = "INVALID ($code): $msg"
            lkgMetadataFormat   = "invalid"
            lkgCommitSha        = ""
            snapshotDir         = ""
            snapshotName        = ""
            manifestSha256      = ""
            embeddedCommitSha   = ""
            rollbackApproved    = $false
        }
    }
}

function Find-SamAttIndependentDeploymentEvidence {
    param(
        [Parameter(Mandatory = $true)][string]$DeploymentsDir,
        [Parameter(Mandatory = $true)][string]$CandidateCommitSha,
        [string]$CandidateVersion = "",
        [string]$ApprovedReleasesPath = ""
    )

    $evidenceItems = New-Object System.Collections.Generic.List[string]
    $expectedArtifactSha = ""

    if (-not [string]::IsNullOrWhiteSpace($ApprovedReleasesPath) -and (Test-Path -LiteralPath $ApprovedReleasesPath -PathType Leaf)) {
        try {
            $polObj = Get-Content -LiteralPath $ApprovedReleasesPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $matched = @($polObj.approvedReleases) | Where-Object {
                $sha = Get-SamAttObjectPropertyString -Object $_ -PropertyName "commitSha"
                Compare-SamAttCommitSha -CommitA $sha -CommitB $CandidateCommitSha
            } | Select-Object -First 1
            if ($null -ne $matched) {
                $artSha = Get-SamAttObjectPropertyString -Object $matched -PropertyName "artifactSha256"
                if (-not [string]::IsNullOrWhiteSpace($artSha)) {
                    $expectedArtifactSha = $artSha.Trim().ToLowerInvariant()
                }
            }
        } catch {}
    }

    if (-not (Test-Path -LiteralPath $DeploymentsDir -PathType Container)) {
        return [PSCustomObject]@{
            corroborated  = $false
            evidenceCount = 0
            evidenceItems = @()
        }
    }

    # 1. Verified staged-verification.json files under staging\*
    $stagingDir = Join-Path $DeploymentsDir "staging"
    if (Test-Path -LiteralPath $stagingDir -PathType Container) {
        $verFiles = @(Get-ChildItem -LiteralPath $stagingDir -Filter "staged-verification.json" -Recurse -File -ErrorAction SilentlyContinue)
        foreach ($vf in $verFiles) {
            try {
                $sidecar = "$($vf.FullName).sha256"
                if (Test-Path -LiteralPath $sidecar -PathType Leaf) {
                    $expSha = Read-SamAttSha256SidecarValue -SidecarPath $sidecar
                    $actSha = (Get-FileHash -LiteralPath $vf.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
                    if ([string]::IsNullOrWhiteSpace($expSha) -or $expSha -ne $actSha) {
                        continue
                    }
                }
                $svObj = Get-Content -LiteralPath $vf.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
                $svSha = Get-SamAttObjectPropertyString -Object $svObj -PropertyName "commitSha"
                if (Compare-SamAttCommitSha -CommitA $svSha -CommitB $CandidateCommitSha) {
                    $relId = Get-SamAttObjectPropertyString -Object $svObj -PropertyName "approvedReleaseId"
                    [void]$evidenceItems.Add("staged-verification:$($vf.Directory.Name):release=$relId")
                }
            } catch {}
        }
    }

    # 2. Processed requests (requests\processed\*.json)
    $processedDir = Join-Path $DeploymentsDir "requests\processed"
    if (Test-Path -LiteralPath $processedDir -PathType Container) {
        $reqFiles = @(Get-ChildItem -LiteralPath $processedDir -Filter "*.json" -File -ErrorAction SilentlyContinue)
        foreach ($rf in $reqFiles) {
            try {
                $rqObj = Get-Content -LiteralPath $rf.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
                $rqSha = Get-SamAttObjectPropertyString -Object $rqObj -PropertyName "targetCommitSha"
                if (Compare-SamAttCommitSha -CommitA $rqSha -CommitB $CandidateCommitSha) {
                    [void]$evidenceItems.Add("processed-request:$($rf.Name)")
                }
            } catch {}
        }
    }

    # 3. Persistent deploy jobs (state\deploy_jobs\*.json)
    $jobsDir = Join-Path $DeploymentsDir "state\deploy_jobs"
    if (Test-Path -LiteralPath $jobsDir -PathType Container) {
        $jobFiles = @(Get-ChildItem -LiteralPath $jobsDir -Filter "*.json" -File -ErrorAction SilentlyContinue)
        foreach ($jf in $jobFiles) {
            try {
                $jbObj = Get-Content -LiteralPath $jf.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
                foreach ($propName in @("commitAfter", "targetCommit", "commitBefore")) {
                    $jbSha = Get-SamAttObjectPropertyString -Object $jbObj -PropertyName $propName
                    if (Compare-SamAttCommitSha -CommitA $jbSha -CommitB $CandidateCommitSha) {
                        [void]$evidenceItems.Add("deploy-job:$($jf.Name):$propName")
                        break
                    }
                }
            } catch {}
        }
    }

    # 4. Cached artifact archives in artifacts\*.zip matching approved artifactSha256
    if (-not [string]::IsNullOrWhiteSpace($expectedArtifactSha)) {
        $artifactsDir = Join-Path $DeploymentsDir "artifacts"
        if (Test-Path -LiteralPath $artifactsDir -PathType Container) {
            $zips = @(Get-ChildItem -LiteralPath $artifactsDir -Filter "*.zip" -File -ErrorAction SilentlyContinue)
            foreach ($zf in $zips) {
                try {
                    $zSha = (Get-FileHash -LiteralPath $zf.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
                    if ($zSha -eq $expectedArtifactSha) {
                        [void]$evidenceItems.Add("verified-artifact:$($zf.Name):sha256=$zSha")
                    }
                } catch {}
            }
        }
    }

    # 5. Deployment logs mentioning verified/activated commit
    $logsDir = Join-Path $DeploymentsDir "logs"
    if (Test-Path -LiteralPath $logsDir -PathType Container) {
        $shortPrefix = $CandidateCommitSha.Trim().ToLowerInvariant().Substring(0, [Math]::Min(12, $CandidateCommitSha.Trim().Length))
        $logFiles = @(Get-ChildItem -LiteralPath $logsDir -Filter "*.log" -File -ErrorAction SilentlyContinue)
        foreach ($lf in $logFiles) {
            if ($lf.Name -ieq "backup_reconciliation_audit.log") { continue }
            try {
                $content = [System.IO.File]::ReadAllText($lf.FullName, [System.Text.Encoding]::UTF8)
                if ($content -match [regex]::Escape($CandidateCommitSha.Trim()) -or $content -match ("(?i)(commit|activated|verified)[^a-f0-9]{0,20}" + [regex]::Escape($shortPrefix))) {
                    [void]$evidenceItems.Add("deploy-log:$($lf.Name)")
                }
            } catch {}
        }
    }

    return [PSCustomObject]@{
        corroborated  = ($evidenceItems.Count -gt 0)
        evidenceCount = $evidenceItems.Count
        evidenceItems = $evidenceItems.ToArray()
    }
}

function Resolve-SamAttReleaseCapabilityClassification {
    param(
        [string]$SnapshotDir = "",
        [string]$AppDir = "",
        [string]$ApprovedReleasesPath = "",
        $SnapshotManifest = $null
    )

    $targetAppDir = $AppDir
    $manifestObj = $SnapshotManifest

    if (-not [string]::IsNullOrWhiteSpace($SnapshotDir)) {
        if (-not (Test-Path -LiteralPath $SnapshotDir -PathType Container)) {
            return [PSCustomObject]@{
                ok             = $false
                Classification = "UNKNOWN_OR_UNTRUSTED"
                ReasonCode     = "SNAPSHOT_DIR_NOT_FOUND"
                CommitSha      = ""
                Version        = ""
                ReleaseId      = ""
                Message        = "Snapshot directory '$SnapshotDir' does not exist."
            }
        }
        $candAppSnap = Join-Path $SnapshotDir "AppSnapshot"
        if ([string]::IsNullOrWhiteSpace($targetAppDir) -and (Test-Path -LiteralPath $candAppSnap -PathType Container)) {
            $targetAppDir = $candAppSnap
        }
        $manifestPath = Join-Path $SnapshotDir "backup-manifest.json"
        $sidecarPath  = "$manifestPath.sha256"
        if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf) -or -not (Test-Path -LiteralPath $sidecarPath -PathType Leaf)) {
            return [PSCustomObject]@{
                ok             = $false
                Classification = "UNKNOWN_OR_UNTRUSTED"
                ReasonCode     = "BACKUP_MANIFEST_OR_CHECKSUM_MISSING"
                CommitSha      = ""
                Version        = ""
                ReleaseId      = ""
                Message        = "Snapshot '$SnapshotDir' is missing backup-manifest.json or backup-manifest.json.sha256."
            }
        }
        $expHash = Read-SamAttSha256SidecarValue -SidecarPath $sidecarPath
        $actHash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ([string]::IsNullOrWhiteSpace($expHash) -or ($expHash -ne $actHash)) {
            return [PSCustomObject]@{
                ok             = $false
                Classification = "UNKNOWN_OR_UNTRUSTED"
                ReasonCode     = "SNAPSHOT_MANIFEST_CHECKSUM_MISMATCH"
                CommitSha      = ""
                Version        = ""
                ReleaseId      = ""
                Message        = "Snapshot '$SnapshotDir' backup-manifest.json failed SHA-256 sidecar verification."
            }
        }
        if ($null -eq $manifestObj) {
            try {
                $manifestObj = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
            } catch {
                return [PSCustomObject]@{
                    ok             = $false
                    Classification = "UNKNOWN_OR_UNTRUSTED"
                    ReasonCode     = "INVALID_SNAPSHOT_MANIFEST_JSON"
                    CommitSha      = ""
                    Version        = ""
                    ReleaseId      = ""
                    Message        = "Failed to parse backup-manifest.json in '$SnapshotDir'."
                }
            }
        }
    }

    if ([string]::IsNullOrWhiteSpace($targetAppDir) -or -not (Test-Path -LiteralPath $targetAppDir -PathType Container)) {
        return [PSCustomObject]@{
            ok             = $false
            Classification = "UNKNOWN_OR_UNTRUSTED"
            ReasonCode     = "APP_DIRECTORY_MISSING"
            CommitSha      = ""
            Version        = ""
            ReleaseId      = ""
            Message        = "Target application directory '$targetAppDir' does not exist."
        }
    }

    # Resolve commitSha, version, releaseId from verified backup-manifest and/or embedded release-manifest.json
    $commitSha = ""
    $version   = ""
    $releaseId = ""

    if ($null -ne $manifestObj) {
        $mCheck = Resolve-SamAttMetadataCommitIdentity -MetadataObject $manifestObj -ContextName "backup-manifest.json"
        if (-not $mCheck.ok) {
            $rawCommitBefore = Get-SamAttObjectPropertyString -Object $manifestObj -PropertyName "commitBefore"
            if (Test-SamAttValidCommitHex -Value $rawCommitBefore) {
                $commitSha = $rawCommitBefore.Trim().ToLowerInvariant()
            } else {
                return [PSCustomObject]@{
                    ok             = $false
                    Classification = "UNKNOWN_OR_UNTRUSTED"
                    ReasonCode     = $mCheck.errorCode
                    CommitSha      = ""
                    Version        = ""
                    ReleaseId      = ""
                    Message        = $mCheck.message
                }
            }
        } else {
            $commitSha = $mCheck.commitSha
            $version   = $mCheck.version
            $releaseId = $mCheck.releaseId
        }
        if ([string]::IsNullOrWhiteSpace($version)) {
            $vBefore = Get-SamAttObjectPropertyString -Object $manifestObj -PropertyName "versionBefore"
            if (-not [string]::IsNullOrWhiteSpace($vBefore)) { $version = $vBefore.Trim() }
        }
    }

    $relManifestPath = Join-Path $targetAppDir "release-manifest.json"
    if (Test-Path -LiteralPath $relManifestPath -PathType Leaf) {
        try {
            $rmObj = Get-Content -LiteralPath $relManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $rmCheck = Resolve-SamAttMetadataCommitIdentity -MetadataObject $rmObj -ContextName "release-manifest.json"
            if ($rmCheck.ok) {
                if (-not [string]::IsNullOrWhiteSpace($commitSha) -and -not (Compare-SamAttCommitSha -CommitA $commitSha -CommitB $rmCheck.commitSha)) {
                    return [PSCustomObject]@{
                        ok             = $false
                        Classification = "UNKNOWN_OR_UNTRUSTED"
                        ReasonCode     = "SNAPSHOT_IDENTITY_MISMATCH"
                        CommitSha      = $commitSha
                        Version        = $version
                        ReleaseId      = $releaseId
                        Message        = "Snapshot manifest commit '$commitSha' conflicts with embedded release-manifest.json commit '$($rmCheck.commitSha)'."
                    }
                }
                if ([string]::IsNullOrWhiteSpace($commitSha)) { $commitSha = $rmCheck.commitSha }
                if ([string]::IsNullOrWhiteSpace($version))   { $version   = $rmCheck.version }
                if ([string]::IsNullOrWhiteSpace($releaseId)) { $releaseId = $rmCheck.releaseId }
            }
        } catch {
            return [PSCustomObject]@{
                ok             = $false
                Classification = "UNKNOWN_OR_UNTRUSTED"
                ReasonCode     = "INVALID_EMBEDDED_RELEASE_MANIFEST"
                CommitSha      = $commitSha
                Version        = $version
                ReleaseId      = $releaseId
                Message        = "Failed to parse embedded release-manifest.json."
            }
        }
    }

    if (-not (Test-SamAttValidCommitHex -Value $commitSha)) {
        return [PSCustomObject]@{
            ok             = $false
            Classification = "UNKNOWN_OR_UNTRUSTED"
            ReasonCode     = "UNVERIFIED_RELEASE_COMMIT"
            CommitSha      = ""
            Version        = $version
            ReleaseId      = $releaseId
            Message        = "Cannot classify release capability without a verified commit SHA."
        }
    }

    # Check for ANY ScannerTimeManagement indicator on disk OR in backup-manifest.json file list.
    # CRITICAL RULE (HF242-R04): Deleting ScannerTimeCli.manifest.json from a modern release MUST NOT downgrade it to LEGACY_PRE_SCANNER_TIME!
    $scannerTimeRelativeMarkers = @(
        "ScannerReader/ScannerTimeCli.manifest.json",
        "ScannerReader/ScannerTimeCli.exe",
        "ScannerReader/ScannerTimeCli.dll",
        "ScannerReader/ScannerTimeCli.deps.json",
        "ScannerReader/ScannerTimeCli.runtimeconfig.json",
        "ScannerTimeCli/Program.cs",
        "ScannerTimeCli/ScannerTimeCli.csproj",
        "backend/src/modules/scanners/timeService.ts",
        "frontend/src/components/scanners/ScannerTimeManagementPanel.tsx"
    )

    $hasScannerTimeMarkerOnDisk = $false
    foreach ($markerRel in $scannerTimeRelativeMarkers) {
        $fullMarker = Join-Path $targetAppDir ($markerRel.Replace('/', '\'))
        if (Test-Path -LiteralPath $fullMarker -PathType Leaf) {
            $hasScannerTimeMarkerOnDisk = $true
            break
        }
    }

    $hasScannerTimeMarkerInManifest = $false
    if ($null -ne $manifestObj -and $null -ne $manifestObj.PSObject.Properties["files"] -and $null -ne $manifestObj.files) {
        foreach ($fEntry in @($manifestObj.files)) {
            $relP = Get-SamAttObjectPropertyString -Object $fEntry -PropertyName "relativePath"
            if ([string]::IsNullOrWhiteSpace($relP)) { continue }
            $normP = $relP.Replace('\', '/')
            if ($normP -match '(?i)(ScannerTimeCli|scanners/timeService\.ts|ScannerTimeManagementPanel\.tsx)') {
                $hasScannerTimeMarkerInManifest = $true
                break
            }
        }
    }

    # Check approved-releases.json policy if provided
    $policyCapability = ""
    if (-not [string]::IsNullOrWhiteSpace($ApprovedReleasesPath) -and (Test-Path -LiteralPath $ApprovedReleasesPath -PathType Leaf)) {
        try {
            $polObj = Get-Content -LiteralPath $ApprovedReleasesPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $matched = @($polObj.approvedReleases) | Where-Object {
                $eSha = Get-SamAttObjectPropertyString -Object $_ -PropertyName "commitSha"
                Compare-SamAttCommitSha -CommitA $eSha -CommitB $commitSha
            } | Select-Object -First 1
            if ($null -ne $matched) {
                $capVal = Get-SamAttObjectPropertyString -Object $matched -PropertyName "releaseCapability"
                if (-not [string]::IsNullOrWhiteSpace($capVal)) {
                    $policyCapability = $capVal.Trim().ToUpperInvariant()
                }
                if ([string]::IsNullOrWhiteSpace($version)) {
                    $vPol = Get-SamAttObjectPropertyString -Object $matched -PropertyName "version"
                    if (-not [string]::IsNullOrWhiteSpace($vPol)) { $version = $vPol.Trim() }
                }
                if ([string]::IsNullOrWhiteSpace($releaseId)) {
                    $idPol = Get-SamAttObjectPropertyString -Object $matched -PropertyName "id"
                    if (-not [string]::IsNullOrWhiteSpace($idPol)) { $releaseId = $idPol.Trim() }
                }
            }
        } catch {}
    }

    # Check if version/releaseId indicates HF24+ (v2.1.16+)
    $isModernVersionOrId = $false
    if ($releaseId -match '(?i)(hf24|hotfix[-_]?24|2\.1\.(1[6-9]|[2-9]\d))') {
        $isModernVersionOrId = $true
    }
    if ($version -match '^2\.1\.(\d+)') {
        $patchNum = [int]$Matches[1]
        if ($patchNum -ge 16) {
            $isModernVersionOrId = $true
        }
    }

    if ($hasScannerTimeMarkerOnDisk -or $hasScannerTimeMarkerInManifest -or $isModernVersionOrId -or ($policyCapability -eq "SCANNER_TIME_CAPABLE")) {
        return [PSCustomObject]@{
            ok             = $true
            Classification = "SCANNER_TIME_CAPABLE"
            ReasonCode     = "SCANNER_TIME_CAPABLE_VERIFIED"
            CommitSha      = $commitSha
            Version        = $version
            ReleaseId      = $releaseId
            Message        = "Release is classified as SCANNER_TIME_CAPABLE (requires full ScannerTimeCli.manifest.json + win-x86 PE + SHA-256 verification)."
        }
    }

    # Check if verified legacy pre-scanner-time baseline (no ScannerTimeCli markers on disk or in manifest, and verified manifest/policy)
    $knownPreHf24Commits = @(
        "7297ce867133bef666ff338a50318c9b7d1efa3b",
        "47d25d09755d508c5165796bdcc4493d18414dd5"
    )
    $isKnownPreHf24Commit = $false
    foreach ($kc in $knownPreHf24Commits) {
        if (Compare-SamAttCommitSha -CommitA $commitSha -CommitB $kc) {
            $isKnownPreHf24Commit = $true
            break
        }
    }

    $hasVerifiedSnapshotManifest = ($null -ne $manifestObj) -and ($null -ne $manifestObj.PSObject.Properties["files"]) -and (@($manifestObj.files).Count -gt 0)
    $hasCoreAppFiles = (Test-Path -LiteralPath (Join-Path $targetAppDir "package.json") -PathType Leaf) -and
                       (Test-Path -LiteralPath (Join-Path $targetAppDir "server.ts") -PathType Leaf)

    if ($hasCoreAppFiles -and ($hasVerifiedSnapshotManifest -or $isKnownPreHf24Commit -or ($policyCapability -eq "LEGACY_PRE_SCANNER_TIME"))) {
        return [PSCustomObject]@{
            ok             = $true
            Classification = "LEGACY_PRE_SCANNER_TIME"
            ReasonCode     = "LEGACY_PRE_SCANNER_TIME_VERIFIED"
            CommitSha      = $commitSha
            Version        = $version
            ReleaseId      = $releaseId
            Message        = "Release is a verified pre-HF24 legacy release (LEGACY_PRE_SCANNER_TIME) with no ScannerTimeCli components."
        }
    }

    return [PSCustomObject]@{
        ok             = $false
        Classification = "UNKNOWN_OR_UNTRUSTED"
        ReasonCode     = "UNTRUSTED_OR_UNCLASSIFIED_RELEASE"
        CommitSha      = $commitSha
        Version        = $version
        ReleaseId      = $releaseId
        Message        = "Release could not be authoritatively classified as SCANNER_TIME_CAPABLE or LEGACY_PRE_SCANNER_TIME."
    }
}

function Test-SamAttRollbackDatabaseCompatibility {
    param(
        [Parameter(Mandatory = $true)][string]$ReleaseCapability,
        [string]$TargetSnapshotAppDir = "",
        [string]$ActiveAppDir = "",
        [string[]]$AppliedSchemaVersions = @(),
        [string]$TargetMinSchemaVersion = "006",
        [string]$FailureCode = "ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED"
    )

    if ($ReleaseCapability -eq "UNKNOWN_OR_UNTRUSTED") {
        throw "${FailureCode}: Cannot verify database compatibility for an UNKNOWN_OR_UNTRUSTED rollback target."
    }

    # Determine the maximum migration version known to the target snapshot and active app
    $targetKnownMaxMigration = 7 # Migration 007 (007_scanner_sync_history_and_dedup.sql) is backward-compatible with HF20..HF24.3
    if (-not [string]::IsNullOrWhiteSpace($TargetSnapshotAppDir)) {
        $snapMigDir = Join-Path $TargetSnapshotAppDir "database\migrations"
        if (Test-Path -LiteralPath $snapMigDir -PathType Container) {
            $migFiles = @(Get-ChildItem -LiteralPath $snapMigDir -Filter "*.sql" -File -ErrorAction SilentlyContinue)
            $maxFound = 0
            foreach ($mf in $migFiles) {
                if ($mf.Name -match '^(\d+)_') {
                    $num = [int]$Matches[1]
                    if ($num -gt $maxFound) { $maxFound = $num }
                }
            }
            if ($maxFound -gt 0) {
                # Migration 007 is additive and backward-compatible with pre-HF24 snapshots (HF20 uses 006/007)
                $targetKnownMaxMigration = [Math]::Max($maxFound, 7)
            }
        }
    }

    # Check if active app introduced any migration > 007
    if (-not [string]::IsNullOrWhiteSpace($ActiveAppDir)) {
        $activeMigDir = Join-Path $ActiveAppDir "database\migrations"
        if (Test-Path -LiteralPath $activeMigDir -PathType Container) {
            $activeMigFiles = @(Get-ChildItem -LiteralPath $activeMigDir -Filter "*.sql" -File -ErrorAction SilentlyContinue)
            foreach ($amf in $activeMigFiles) {
                if ($amf.Name -match '^(\d+)_') {
                    $aNum = [int]$Matches[1]
                    if ($aNum -gt $targetKnownMaxMigration) {
                        throw "${FailureCode}: Active application contains forward migration '$($amf.Name)' (version $aNum > max backward-compatible version $targetKnownMaxMigration) which is incompatible with rollback target."
                    }
                }
            }
        }
    }

    $minReqNum = 6
    if (-not [string]::IsNullOrWhiteSpace($TargetMinSchemaVersion)) {
        $digits = ($TargetMinSchemaVersion -replace '\D+', '')
        if (-not [string]::IsNullOrWhiteSpace($digits)) {
            [void][int]::TryParse($digits, [ref]$minReqNum)
        }
    }

    if ($null -ne $AppliedSchemaVersions -and @($AppliedSchemaVersions).Count -gt 0) {
        $maxApplied = 0
        foreach ($verStr in @($AppliedSchemaVersions)) {
            $vDigits = (([string]$verStr) -replace '\D+', '')
            $vNum = 0
            if (-not [string]::IsNullOrWhiteSpace($vDigits) -and [int]::TryParse($vDigits, [ref]$vNum)) {
                if ($vNum -gt $maxApplied) { $maxApplied = $vNum }
                if ($vNum -gt $targetKnownMaxMigration) {
                    throw "${FailureCode}: Database has applied schema version '$verStr' ($vNum) which exceeds backward-compatible floor ($targetKnownMaxMigration) for rollback target ($ReleaseCapability)."
                }
            } else {
                throw "${FailureCode}: Unrecognized applied database schema version '$verStr'."
            }
        }
        if ($maxApplied -lt $minReqNum) {
            throw "${FailureCode}: Database max applied schema version ($maxApplied) is below target minSchemaVersion ($TargetMinSchemaVersion)."
        }
    }

    return [PSCustomObject]@{
        ok                          = $true
        ReleaseCapability           = $ReleaseCapability
        MaxBackwardCompatibleSchema = "00$targetKnownMaxMigration"
        TargetMinSchemaVersion      = $TargetMinSchemaVersion
    }
}

