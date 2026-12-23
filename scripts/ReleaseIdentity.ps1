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
        $exitCode = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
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
        $global:LASTEXITCODE = 0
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
    # CRITICAL RULE (HF242-R04 & HF243-R05):
    # 1. Deleting ScannerTimeCli.* from a modern release MUST NOT downgrade it to LEGACY_PRE_SCANNER_TIME.
    # 2. Stamping a legacy commit SHA (e.g., 7297ce86... or 8b7eebea...) onto a modern tree containing HF24+ markers
    #    MUST fail closed as CONFLICTING_CAPABILITY_EVIDENCE (UNKNOWN_OR_UNTRUSTED).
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

    # Check source code files on disk for HF24+ markers even if ScannerTimeCli.* files were deleted
    if (-not $hasScannerTimeMarkerOnDisk) {
        $envTsPath = Join-Path $targetAppDir "backend\src\config\env.ts"
        if (Test-Path -LiteralPath $envTsPath -PathType Leaf) {
            try {
                $envText = [System.IO.File]::ReadAllText($envTsPath, [System.Text.Encoding]::UTF8)
                if ($envText -match 'SCANNER_TIME_CLI_EXE_PATH|timeCliExePath') {
                    $hasScannerTimeMarkerOnDisk = $true
                }
            } catch {}
        }
    }
    if (-not $hasScannerTimeMarkerOnDisk) {
        $routesTsPath = Join-Path $targetAppDir "backend\src\modules\scanners\routes.ts"
        if (Test-Path -LiteralPath $routesTsPath -PathType Leaf) {
            try {
                $routesText = [System.IO.File]::ReadAllText($routesTsPath, [System.Text.Encoding]::UTF8)
                if ($routesText -match 'timeService|/time/overview') {
                    $hasScannerTimeMarkerOnDisk = $true
                }
            } catch {}
        }
    }
    if (-not $hasScannerTimeMarkerOnDisk) {
        $pkgJsonPath = Join-Path $targetAppDir "package.json"
        if (Test-Path -LiteralPath $pkgJsonPath -PathType Leaf) {
            try {
                $pkgObj = Get-Content -LiteralPath $pkgJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
                $pkgVer = Get-SamAttObjectPropertyString -Object $pkgObj -PropertyName "version"
                if ($pkgVer -match '^2\.1\.(\d+)') {
                    if ([int]$Matches[1] -ge 16) {
                        $hasScannerTimeMarkerOnDisk = $true
                    }
                }
            } catch {}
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

    $knownPreHf24Commits = @(
        "7297ce867133bef666ff338a50318c9b7d1efa3b",
        "8b7eebea6017c72a85c2b6d4c9a9d8e20159502d",
        "47d25d09755d508c5165796bdcc4493d18414dd5"
    )
    $isKnownPreHf24Commit = $false
    foreach ($kc in $knownPreHf24Commits) {
        if (Compare-SamAttCommitSha -CommitA $commitSha -CommitB $kc) {
            $isKnownPreHf24Commit = $true
            break
        }
    }

    $knownModernHf24Commits = @(
        "21eefb38195e17f88b965cf9c18de22151b5cdd9",
        "aa301b784bf400768d84089b57c841699a5e614a",
        "bc229631826f8e86afdfe1be06f834f367b8c95a",
        "41d339787d45329d0a8c9b0e1f8a7fa0f3960a49"
    )
    $isKnownModernHf24Commit = $false
    foreach ($mc in $knownModernHf24Commits) {
        if (Compare-SamAttCommitSha -CommitA $commitSha -CommitB $mc) {
            $isKnownModernHf24Commit = $true
            break
        }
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

    # Module 05 (HF243-R05): Reject forged snapshots that claim an authentic pre-HF24 legacy commit SHA
    # while containing modern HF24+ files, source markers, or modern version metadata.
    if (($isKnownPreHf24Commit -or ($policyCapability -eq "LEGACY_PRE_SCANNER_TIME")) -and
        ($hasScannerTimeMarkerOnDisk -or $hasScannerTimeMarkerInManifest -or $isModernVersionOrId)) {
        return [PSCustomObject]@{
            ok             = $false
            Classification = "UNKNOWN_OR_UNTRUSTED"
            ReasonCode     = "CONFLICTING_CAPABILITY_EVIDENCE"
            CommitSha      = $commitSha
            Version        = $version
            ReleaseId      = $releaseId
            Message        = "Snapshot claims pre-HF24 legacy commit '$commitSha' but contains modern HF24+ ScannerTimeManagement markers (forged or contaminated legacy snapshot)."
        }
    }

    if ($hasScannerTimeMarkerOnDisk -or $hasScannerTimeMarkerInManifest -or $isModernVersionOrId -or $isKnownModernHf24Commit -or ($policyCapability -eq "SCANNER_TIME_CAPABLE")) {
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

function Inspect-SamAttMigration007BackwardCompatibility {
    param(
        [Parameter(Mandatory = $true)][string]$Migration007Path
    )
    if (-not (Test-Path -LiteralPath $Migration007Path -PathType Leaf)) {
        return [PSCustomObject]@{
            ok                      = $false
            ReasonCode              = "MIGRATION_007_FILE_MISSING"
            Message                 = "Migration 007 file not found at '$Migration007Path'."
            NormalizedSha256        = ""
            AdditiveTables          = @()
            AlteredColumns          = @()
            AllAlteredColumnsSafe   = $false
            ZeroDestructiveDdl      = $false
        }
    }

    $rawSql = [System.IO.File]::ReadAllText($Migration007Path, [System.Text.Encoding]::UTF8)
    if ($rawSql.Length -gt 0 -and [int][char]$rawSql[0] -eq 0xFEFF) {
        $rawSql = $rawSql.Substring(1)
    }
    $normSql = $rawSql.Replace("`r`n", "`n").Replace("`r", "`n")
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hashBytes = $sha.ComputeHash($utf8NoBom.GetBytes($normSql))
        $normSha = ([System.BitConverter]::ToString($hashBytes)).Replace("-", "").ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }

    # Strip SQL line comments before scanning for destructive DDL
    $uncommentedLines = @($normSql -split "`n" | Where-Object { $_ -notmatch '^\s*--' })
    $sqlBody = ($uncommentedLines -join "`n")

    if ($sqlBody -match '(?i)\b(DROP\s+TABLE|DROP\s+COLUMN|RENAME\s+COLUMN|TRUNCATE\s+TABLE|ALTER\s+COLUMN)\b') {
        return [PSCustomObject]@{
            ok                      = $false
            ReasonCode              = "MIGRATION_007_DESTRUCTIVE_DDL_DETECTED"
            Message                 = "Migration 007 contains destructive DDL (DROP/RENAME/TRUNCATE)."
            NormalizedSha256        = $normSha
            AdditiveTables          = @()
            AlteredColumns          = @()
            AllAlteredColumnsSafe   = $false
            ZeroDestructiveDdl      = $false
        }
    }

    if ($normSha -ne "9fce37034f56e92ee739d8e71f06f230cf5f12366a6384cb936516f3d51652ac") {
        return [PSCustomObject]@{
            ok                      = $false
            ReasonCode              = "MIGRATION_007_HASH_MISMATCH"
            Message                 = "Migration 007 normalized SHA-256 '$normSha' does not match verified baseline '9fce37034f56e92ee739d8e71f06f230cf5f12366a6384cb936516f3d51652ac'."
            NormalizedSha256        = $normSha
            AdditiveTables          = @()
            AlteredColumns          = @()
            AllAlteredColumnsSafe   = $false
            ZeroDestructiveDdl      = $true
        }
    }

    $expectedTables = @(
        "work_schedule_policies",
        "work_schedule_policy_history",
        "holiday_import_batches",
        "holiday_import_items",
        "holiday_sync_settings",
        "holiday_sync_runs"
    )
    $foundTables = New-Object System.Collections.Generic.List[string]
    $tableMatches = [regex]::Matches($sqlBody, '(?i)CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-zA-Z0-9_]+)')
    foreach ($tm in $tableMatches) {
        [void]$foundTables.Add($tm.Groups[1].Value.ToLowerInvariant())
    }
    foreach ($reqTable in $expectedTables) {
        if (-not $foundTables.Contains($reqTable)) {
            return [PSCustomObject]@{
                ok                      = $false
                ReasonCode              = "MIGRATION_007_EXPECTED_TABLE_MISSING"
                Message                 = "Migration 007 is missing expected additive table '$reqTable'."
                NormalizedSha256        = $normSha
                AdditiveTables          = $foundTables.ToArray()
                AlteredColumns          = @()
                AllAlteredColumnsSafe   = $false
                ZeroDestructiveDdl      = $true
            }
        }
    }

    # Inspect every ADD COLUMN clause in ALTER TABLE hospital_holidays
    $addColMatches = [regex]::Matches($sqlBody, '(?i)ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+([a-zA-Z0-9_]+)\s+([^\r\n,;]+)')
    if ($addColMatches.Count -eq 0) {
        return [PSCustomObject]@{
            ok                      = $false
            ReasonCode              = "MIGRATION_007_ALTER_COLUMNS_UNVERIFIED"
            Message                 = "Could not verify ADD COLUMN clauses in Migration 007."
            NormalizedSha256        = $normSha
            AdditiveTables          = $foundTables.ToArray()
            AlteredColumns          = @()
            AllAlteredColumnsSafe   = $false
            ZeroDestructiveDdl      = $true
        }
    }

    $alteredCols = New-Object System.Collections.Generic.List[string]
    foreach ($cm in $addColMatches) {
        $colName = $cm.Groups[1].Value
        $colDef  = $cm.Groups[2].Value.Trim()
        $hasNotNull = $colDef -match '(?i)\bNOT\s+NULL\b'
        $hasDefault = $colDef -match '(?i)\bDEFAULT\b'
        if ($hasNotNull -and (-not $hasDefault)) {
            return [PSCustomObject]@{
                ok                      = $false
                ReasonCode              = "MIGRATION_007_UNSAFE_NOT_NULL_COLUMN"
                Message                 = "Column '$colName' in Migration 007 specifies NOT NULL without a DEFAULT value, breaking backward inserts from older releases."
                NormalizedSha256        = $normSha
                AdditiveTables          = $foundTables.ToArray()
                AlteredColumns          = $alteredCols.ToArray()
                AllAlteredColumnsSafe   = $false
                ZeroDestructiveDdl      = $true
            }
        }
        [void]$alteredCols.Add($colName)
    }

    return [PSCustomObject]@{
        ok                      = $true
        ReasonCode              = "MIGRATION_007_ADDITIVE_BACKWARD_COMPATIBLE"
        Message                 = "Migration 007 verified as strictly additive (6 new tables, $($alteredCols.Count) nullable/defaulted columns on hospital_holidays)."
        NormalizedSha256        = $normSha
        AdditiveTables          = $foundTables.ToArray()
        AlteredColumns          = $alteredCols.ToArray()
        AllAlteredColumnsSafe   = $true
        ZeroDestructiveDdl      = $true
    }
}

function Inspect-SamAttMigration008BackwardCompatibility {
    param(
        [Parameter(Mandatory = $true)][string]$Migration008Path
    )
    if (-not (Test-Path -LiteralPath $Migration008Path -PathType Leaf)) {
        return [PSCustomObject]@{
            ok                      = $false
            ReasonCode              = "MIGRATION_008_FILE_MISSING"
            Message                 = "Migration 008 file not found at '$Migration008Path'."
            NormalizedSha256        = ""
            AdditiveTables          = @()
            AlteredColumns          = @()
            AllAlteredColumnsSafe   = $false
            ZeroDestructiveDdl      = $false
        }
    }

    $rawSql = [System.IO.File]::ReadAllText($Migration008Path, [System.Text.Encoding]::UTF8)
    if ($rawSql.Length -gt 0 -and [int][char]$rawSql[0] -eq 0xFEFF) {
        $rawSql = $rawSql.Substring(1)
    }
    $normSql = $rawSql.Replace("`r`n", "`n").Replace("`r", "`n")
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hashBytes = $sha.ComputeHash($utf8NoBom.GetBytes($normSql))
        $normSha = ([System.BitConverter]::ToString($hashBytes)).Replace("-", "").ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }

    # Strip SQL line comments before scanning for destructive DDL
    $uncommentedLines = @($normSql -split "`n" | Where-Object { $_ -notmatch '^\s*--' })
    $sqlBody = ($uncommentedLines -join "`n")

    if ($sqlBody -match '(?i)\b(DROP\s+TABLE|DROP\s+COLUMN|RENAME\s+COLUMN|TRUNCATE\s+TABLE|ALTER\s+COLUMN)\b') {
        return [PSCustomObject]@{
            ok                      = $false
            ReasonCode              = "MIGRATION_008_DESTRUCTIVE_DDL_DETECTED"
            Message                 = "Migration 008 contains destructive DDL (DROP/RENAME/TRUNCATE)."
            NormalizedSha256        = $normSha
            AdditiveTables          = @()
            AlteredColumns          = @()
            AllAlteredColumnsSafe   = $false
            ZeroDestructiveDdl      = $false
        }
    }

    $expectedSha = "b66ac74ee11d46351cdcc4105092ca55554a25476c9a36cd3251cee6fabdfc5a"
    if ($normSha -ne $expectedSha) {
        return [PSCustomObject]@{
            ok                      = $false
            ReasonCode              = "MIGRATION_008_HASH_MISMATCH"
            Message                 = "Migration 008 normalized SHA-256 '$normSha' does not match verified baseline '$expectedSha'."
            NormalizedSha256        = $normSha
            AdditiveTables          = @()
            AlteredColumns          = @()
            AllAlteredColumnsSafe   = $false
            ZeroDestructiveDdl      = $true
        }
    }

    $expectedTables = @(
        "departments",
        "shift_submission_batches",
        "shift_submission_items",
        "hr_shift_batch_runs"
    )
    $foundTables = New-Object System.Collections.Generic.List[string]
    $tableMatches = [regex]::Matches($sqlBody, '(?i)CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-zA-Z0-9_]+)')
    foreach ($tm in $tableMatches) {
        [void]$foundTables.Add($tm.Groups[1].Value.ToLowerInvariant())
    }
    foreach ($reqTable in $expectedTables) {
        if (-not $foundTables.Contains($reqTable)) {
            return [PSCustomObject]@{
                ok                      = $false
                ReasonCode              = "MIGRATION_008_EXPECTED_TABLE_MISSING"
                Message                 = "Migration 008 is missing expected additive table '$reqTable'."
                NormalizedSha256        = $normSha
                AdditiveTables          = $foundTables.ToArray()
                AlteredColumns          = @()
                AllAlteredColumnsSafe   = $false
                ZeroDestructiveDdl      = $true
            }
        }
    }

    # Inspect every ADD COLUMN clause (with or without IF NOT EXISTS)
    $addColMatches = [regex]::Matches($sqlBody, '(?i)ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)\s+([^\r\n,;]+)')
    if ($addColMatches.Count -eq 0) {
        return [PSCustomObject]@{
            ok                      = $false
            ReasonCode              = "MIGRATION_008_ALTER_COLUMNS_UNVERIFIED"
            Message                 = "Could not verify ADD COLUMN clauses in Migration 008."
            NormalizedSha256        = $normSha
            AdditiveTables          = $foundTables.ToArray()
            AlteredColumns          = @()
            AllAlteredColumnsSafe   = $false
            ZeroDestructiveDdl      = $true
        }
    }

    $alteredCols = New-Object System.Collections.Generic.List[string]
    foreach ($cm in $addColMatches) {
        $colName = $cm.Groups[1].Value
        $colDef  = $cm.Groups[2].Value.Trim()
        $hasNotNull = $colDef -match '(?i)\bNOT\s+NULL\b'
        $hasDefault = $colDef -match '(?i)\bDEFAULT\b'
        if ($hasNotNull -and (-not $hasDefault)) {
            return [PSCustomObject]@{
                ok                      = $false
                ReasonCode              = "MIGRATION_008_UNSAFE_NOT_NULL_COLUMN"
                Message                 = "Column '$colName' in Migration 008 specifies NOT NULL without a DEFAULT value, breaking backward inserts from older releases."
                NormalizedSha256        = $normSha
                AdditiveTables          = $foundTables.ToArray()
                AlteredColumns          = $alteredCols.ToArray()
                AllAlteredColumnsSafe   = $false
                ZeroDestructiveDdl      = $true
            }
        }
        [void]$alteredCols.Add($colName.ToLowerInvariant())
    }

    if (-not $alteredCols.Contains("can_submit_department_shift")) {
        return [PSCustomObject]@{
            ok                      = $false
            ReasonCode              = "MIGRATION_008_EXPECTED_COLUMN_MISSING"
            Message                 = "Migration 008 is missing expected defaulted column 'can_submit_department_shift'."
            NormalizedSha256        = $normSha
            AdditiveTables          = $foundTables.ToArray()
            AlteredColumns          = $alteredCols.ToArray()
            AllAlteredColumnsSafe   = $false
            ZeroDestructiveDdl      = $true
        }
    }

    return [PSCustomObject]@{
        ok                      = $true
        ReasonCode              = "MIGRATION_008_ADDITIVE_BACKWARD_COMPATIBLE"
        Message                 = "Migration 008 verified as strictly additive (4 new tables, $($alteredCols.Count) defaulted column(s) on users)."
        NormalizedSha256        = $normSha
        AdditiveTables          = $foundTables.ToArray()
        AlteredColumns          = $alteredCols.ToArray()
        AllAlteredColumnsSafe   = $true
        ZeroDestructiveDdl      = $true
    }
}

function Get-SamAttAppliedDatabaseMigrations {
    param(
        [string]$SamAttRoot = "D:\WebApps\Sam_Att",
        [string]$AppDir = "",
        [string]$ConfigEnvPath = "",
        [string[]]$ExplicitAppliedSchemaVersions = @(),
        [switch]$AllowFallbackToDiskWhenOfflineSandbox,
        [string]$FailureCode = "ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED"
    )

    if ([string]::IsNullOrWhiteSpace($AppDir)) {
        $AppDir = Join-Path $SamAttRoot "App"
    }
    if ([string]::IsNullOrWhiteSpace($ConfigEnvPath)) {
        $candEnv = Join-Path (Join-Path $SamAttRoot "Config") ".env"
        if (Test-Path -LiteralPath $candEnv -PathType Leaf) {
            $ConfigEnvPath = $candEnv
        } else {
            $candAppEnv = Join-Path $AppDir ".env"
            if (Test-Path -LiteralPath $candAppEnv -PathType Leaf) {
                $ConfigEnvPath = $candAppEnv
            }
        }
    }

    if ($null -ne $ExplicitAppliedSchemaVersions -and @($ExplicitAppliedSchemaVersions).Count -gt 0) {
        $cleaned = New-Object System.Collections.Generic.List[string]
        foreach ($v in @($ExplicitAppliedSchemaVersions)) {
            $trimV = ([string]$v).Trim()
            if (-not [string]::IsNullOrWhiteSpace($trimV)) {
                [void]$cleaned.Add($trimV)
            }
        }
        if ($cleaned.Count -gt 0) {
            return [PSCustomObject]@{
                ok                      = $true
                Source                  = "EXPLICIT_PARAMETER"
                LiveDatabaseVerified    = $false
                DatabaseEngine          = "unknown"
                MariaDbRuntimeVerified  = $false
                SqliteSandboxVerified   = $false
                ChecksumMismatchesCount = 0
                PreflightProbeExecuted  = $false
                PreflightProbeExitCode  = $null
                AppliedMigrations       = $cleaned.ToArray()
                AppliedSchemaVersions   = $cleaned.ToArray()
            }
        }
    }

    $preflightEntry = ""
    $preflightArgs = @()
    $distPreflight = Join-Path $AppDir "dist\backend\src\database\cli-preflight.js"
    $srcPreflight = Join-Path $AppDir "backend\src\database\cli-preflight.ts"
    $repoSrcPreflight = Join-Path (Split-Path -Parent $PSScriptRoot) "backend\src\database\cli-preflight.ts"

    if (Test-Path -LiteralPath $distPreflight -PathType Leaf) {
        $preflightEntry = $distPreflight
        $preflightArgs = @($distPreflight, "--json")
    } elseif (Test-Path -LiteralPath $srcPreflight -PathType Leaf) {
        $preflightEntry = $srcPreflight
        $preflightArgs = @("--import", "tsx", $srcPreflight, "--json")
    } elseif (Test-Path -LiteralPath $repoSrcPreflight -PathType Leaf) {
        $preflightEntry = $repoSrcPreflight
        $preflightArgs = @("--import", "tsx", $repoSrcPreflight, "--json")
    }

    $liveErrorDetail = ""
    $preflightProbeExecuted = $false
    $preflightProbeExitCode = $null
    if (-not [string]::IsNullOrWhiteSpace($preflightEntry) -and (-not [string]::IsNullOrWhiteSpace($ConfigEnvPath)) -and (Test-Path -LiteralPath $ConfigEnvPath -PathType Leaf)) {
        $nodeCmd = Get-Command "node" -ErrorAction SilentlyContinue
        if ($null -ne $nodeCmd) {
            $prevDotenv = $env:DOTENV_CONFIG_PATH
            try {
                $env:DOTENV_CONFIG_PATH = $ConfigEnvPath
                $rawJsonLines = @(& $nodeCmd.Source @preflightArgs 2>$null)
                $preflightProbeExecuted = $true
                $preflightProbeExitCode = if (Test-Path -LiteralPath variable:\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }
                $rawJsonText = ($rawJsonLines -join "`n").Trim()
                if (-not [string]::IsNullOrWhiteSpace($rawJsonText)) {
                    $reportObj = $rawJsonText | ConvertFrom-Json
                    $connStatus = ""
                    if ($null -ne $reportObj.categories -and $null -ne $reportObj.categories.databaseConnection) {
                        $connStatus = [string]$reportObj.categories.databaseConnection.status
                    }
                    $checksumMismatches = 0
                    if ($null -ne $reportObj.categories -and $null -ne $reportObj.categories.schemaReadiness) {
                        $checksumMismatches = [int]$reportObj.categories.schemaReadiness.checksumMismatchesCount
                    }
                    $dbEngine = ([string]$reportObj.engine).Trim().ToLowerInvariant()
                    $versionsList = New-Object System.Collections.Generic.List[string]
                    $filesList = New-Object System.Collections.Generic.List[string]

                    if ($null -ne $reportObj.appliedSchemaVersions) {
                        foreach ($sv in @($reportObj.appliedSchemaVersions)) {
                            if (-not [string]::IsNullOrWhiteSpace([string]$sv)) {
                                [void]$versionsList.Add(([string]$sv).Trim())
                            }
                        }
                    }
                    if ($null -ne $reportObj.appliedMigrations) {
                        foreach ($mf in @($reportObj.appliedMigrations)) {
                            $mfStr = ([string]$mf).Trim()
                            if (-not [string]::IsNullOrWhiteSpace($mfStr)) {
                                [void]$filesList.Add($mfStr)
                                if ($versionsList.Count -eq 0 -and ($mfStr -match '^(\d+)_')) {
                                    [void]$versionsList.Add(("{0:D3}" -f [int]$Matches[1]))
                                }
                            }
                        }
                    }

                    if ($connStatus -eq "PASS" -and $checksumMismatches -eq 0 -and $versionsList.Count -gt 0) {
                        return [PSCustomObject]@{
                            ok                      = $true
                            Source                  = "LIVE_DATABASE_PREFLIGHT"
                            LiveDatabaseVerified    = $true
                            DatabaseEngine          = $dbEngine
                            MariaDbRuntimeVerified  = ($dbEngine -eq "mysql")
                            SqliteSandboxVerified   = ($dbEngine -eq "sqlite")
                            ChecksumMismatchesCount = $checksumMismatches
                            PreflightProbeExecuted  = $preflightProbeExecuted
                            PreflightProbeExitCode  = $preflightProbeExitCode
                            AppliedMigrations       = $filesList.ToArray()
                            AppliedSchemaVersions   = $versionsList.ToArray()
                        }
                    } else {
                        $errJoined = if ($null -ne $reportObj.errors) { (@($reportObj.errors) -join "; ") } else { "connection=$connStatus, checksumMismatches=$checksumMismatches, appliedCount=$($versionsList.Count)" }
                        $liveErrorDetail = "Live database preflight did not pass ($errJoined, PreflightProbeExitCode=$preflightProbeExitCode)"
                    }
                } else {
                    $liveErrorDetail = "cli-preflight returned empty output (PreflightProbeExitCode=$preflightProbeExitCode)"
                }
            } catch {
                $liveErrorDetail = $_.Exception.Message
            } finally {
                $env:DOTENV_CONFIG_PATH = $prevDotenv
                $global:LASTEXITCODE = 0
            }
        } else {
            $liveErrorDetail = "node executable not found in PATH"
        }
    } else {
        $liveErrorDetail = "Database preflight script or Config\.env not present at '$SamAttRoot'"
    }

    if (-not $AllowFallbackToDiskWhenOfflineSandbox.IsPresent) {
        throw "${FailureCode}: Failed to query applied schema_migrations from live database prior to rollback ($liveErrorDetail, PreflightProbeExecuted=$preflightProbeExecuted, PreflightProbeExitCode=$preflightProbeExitCode)."
    }

    $diskVersions = New-Object System.Collections.Generic.List[string]
    $diskFiles = New-Object System.Collections.Generic.List[string]
    $migDirsToCheck = @()
    if (-not [string]::IsNullOrWhiteSpace($AppDir)) {
        $migDirsToCheck += (Join-Path $AppDir "database\migrations")
    }
    $migDirsToCheck += (Join-Path (Split-Path -Parent $PSScriptRoot) "database\migrations")

    foreach ($mDir in $migDirsToCheck) {
        if (Test-Path -LiteralPath $mDir -PathType Container) {
            $sqlFiles = @(Get-ChildItem -LiteralPath $mDir -Filter "*.sql" -File -ErrorAction SilentlyContinue | Sort-Object Name)
            foreach ($sf in $sqlFiles) {
                if ($sf.Name -match '^(\d+)_') {
                    [void]$diskFiles.Add($sf.Name)
                    [void]$diskVersions.Add(("{0:D3}" -f [int]$Matches[1]))
                }
            }
            if ($diskVersions.Count -gt 0) { break }
        }
    }

    return [PSCustomObject]@{
        ok                      = ($diskVersions.Count -gt 0)
        Source                  = "OFFLINE_SANDBOX_DISK_MIGRATIONS"
        LiveDatabaseVerified    = $false
        DatabaseEngine          = "offline_sandbox"
        MariaDbRuntimeVerified  = $false
        SqliteSandboxVerified   = $false
        ChecksumMismatchesCount = 0
        PreflightProbeExecuted  = $preflightProbeExecuted
        PreflightProbeExitCode  = $preflightProbeExitCode
        AppliedMigrations       = $diskFiles.ToArray()
        AppliedSchemaVersions   = $diskVersions.ToArray()
    }
}

function Test-SamAttRollbackDatabaseCompatibility {
    param(
        [Parameter(Mandatory = $true)][string]$ReleaseCapability,
        [string]$TargetSnapshotAppDir = "",
        [string]$ActiveAppDir = "",
        [string[]]$AppliedSchemaVersions = @(),
        [string]$TargetMinSchemaVersion = "",
        [string]$TargetCommitSha = "",
        [string]$TargetReleaseId = "",
        [PSObject]$DatabaseInspectionResult = $null,
        [PSObject]$MariaDbRuntimeProbeEvidence = $null,
        [PSObject]$SqliteSandboxProbeEvidence = $null,
        [switch]$MariaDbCompatibilityVerified,
        [switch]$SqliteSandboxCompatibilityVerified,
        [switch]$RequireAppliedSchemaVersions,
        [switch]$RequireMariaDbRuntimeVerification,
        [string]$FailureCode = "ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED"
    )

    if ($ReleaseCapability -eq "UNKNOWN_OR_UNTRUSTED") {
        throw "${FailureCode}: Cannot verify database compatibility for an UNKNOWN_OR_UNTRUSTED rollback target."
    }

    if ((($null -eq $AppliedSchemaVersions) -or (@($AppliedSchemaVersions).Count -eq 0)) -and
        ($null -ne $DatabaseInspectionResult) -and
        ($null -ne $DatabaseInspectionResult.AppliedSchemaVersions)) {
        $AppliedSchemaVersions = @($DatabaseInspectionResult.AppliedSchemaVersions)
    }

    if ($RequireAppliedSchemaVersions.IsPresent -and (($null -eq $AppliedSchemaVersions) -or (@($AppliedSchemaVersions).Count -eq 0))) {
        throw "${FailureCode}: Applied database schema versions are required before rollback and could not be verified (fail-closed)."
    }

    # Module 03 (HF243-R03): Inspect actual SQL migration files on disk instead of hardcoding $targetKnownMaxMigration = 7
    $targetMaxMigrationOnDisk = 0
    $targetMigrationsFound = @()
    if (-not [string]::IsNullOrWhiteSpace($TargetSnapshotAppDir)) {
        $snapMigDir = Join-Path $TargetSnapshotAppDir "database\migrations"
        if (Test-Path -LiteralPath $snapMigDir -PathType Container) {
            $migFiles = @(Get-ChildItem -LiteralPath $snapMigDir -Filter "*.sql" -File -ErrorAction SilentlyContinue | Sort-Object Name)
            foreach ($mf in $migFiles) {
                $targetMigrationsFound += $mf.Name
                if ($mf.Name -match '^(\d+)_') {
                    $num = [int]$Matches[1]
                    if ($num -gt $targetMaxMigrationOnDisk) { $targetMaxMigrationOnDisk = $num }
                }
            }
        }
    }

    # Resolve target release commit/id from embedded release-manifest.json if not explicitly supplied
    if (([string]::IsNullOrWhiteSpace($TargetCommitSha) -or [string]::IsNullOrWhiteSpace($TargetReleaseId)) -and
        (-not [string]::IsNullOrWhiteSpace($TargetSnapshotAppDir))) {
        $embPath = Join-Path $TargetSnapshotAppDir "release-manifest.json"
        if (Test-Path -LiteralPath $embPath -PathType Leaf) {
            try {
                $embObj = Get-Content -LiteralPath $embPath -Raw -Encoding UTF8 | ConvertFrom-Json
                if ([string]::IsNullOrWhiteSpace($TargetCommitSha)) {
                    $TargetCommitSha = Get-SamAttObjectPropertyString -Object $embObj -PropertyName "commitSha"
                }
                if ([string]::IsNullOrWhiteSpace($TargetReleaseId)) {
                    $TargetReleaseId = Get-SamAttObjectPropertyString -Object $embObj -PropertyName "releaseId"
                }
            } catch {}
        }
    }

    # Determine target release's required schema floor
    # - HOTFIX #20 (7297ce867133bef666ff338a50318c9b7d1efa3b) only had migrations 001..006 -> required schema floor = 6
    # - HOTFIX #23 (8b7eebea6017c72a85c2b6d4c9a9d8e20159502d), HOTFIX #24.3, HOTFIX #24.3.1, HOTFIX #24.3.2 include 007 -> required schema floor = 7
    $requiredSchemaFloorNum = 0
    if ($targetMaxMigrationOnDisk -gt 0) {
        $requiredSchemaFloorNum = $targetMaxMigrationOnDisk
    }
    if (-not [string]::IsNullOrWhiteSpace($TargetMinSchemaVersion)) {
        $digits = ($TargetMinSchemaVersion -replace '\D+', '')
        $parsedMin = 0
        if (-not [string]::IsNullOrWhiteSpace($digits) -and [int]::TryParse($digits, [ref]$parsedMin)) {
            if ($parsedMin -gt $requiredSchemaFloorNum) {
                $requiredSchemaFloorNum = $parsedMin
            }
        }
    }
    if (Compare-SamAttCommitSha -CommitA $TargetCommitSha -CommitB "7297ce867133bef666ff338a50318c9b7d1efa3b") {
        if ($targetMaxMigrationOnDisk -eq 0) { $targetMaxMigrationOnDisk = 6 }
        if ($requiredSchemaFloorNum -eq 0) { $requiredSchemaFloorNum = 6 }
    } elseif ((Compare-SamAttCommitSha -CommitA $TargetCommitSha -CommitB "8b7eebea6017c72a85c2b6d4c9a9d8e20159502d") -or
              (Compare-SamAttCommitSha -CommitA $TargetCommitSha -CommitB "bc229631826f8e86afdfe1be06f834f367b8c95a") -or
              (Compare-SamAttCommitSha -CommitA $TargetCommitSha -CommitB "41d339787d45329d0a8c9b0e1f8a7fa0f3960a49") -or
              (Compare-SamAttCommitSha -CommitA $TargetCommitSha -CommitB "d2dbb7805c52e2a672c339f7a5c6a28a4098b5ce") -or
              ($TargetReleaseId -match '(?i)(hf23|hf24|2\.1\.(1[5-9]|[2-9]\d))') -or
              ($ReleaseCapability -eq "SCANNER_TIME_CAPABLE")) {
        if ($targetMaxMigrationOnDisk -lt 7) { $targetMaxMigrationOnDisk = 7 }
        if ($requiredSchemaFloorNum -lt 7) { $requiredSchemaFloorNum = 7 }
    }
    if ($requiredSchemaFloorNum -eq 0) {
        $requiredSchemaFloorNum = 6
    }
    if ($targetMaxMigrationOnDisk -eq 0) {
        $targetMaxMigrationOnDisk = $requiredSchemaFloorNum
    }

    # Locate Migration 007 and 008 SQL files from ActiveAppDir, TargetSnapshotAppDir, or repository root for actual SQL inspection
    $repoRootCandidate = Split-Path -Parent $PSScriptRoot
    $mig007Candidates = @()
    if (-not [string]::IsNullOrWhiteSpace($ActiveAppDir)) {
        $mig007Candidates += (Join-Path $ActiveAppDir "database\migrations\007_smart_shift_and_holiday_management.sql")
    }
    if (-not [string]::IsNullOrWhiteSpace($TargetSnapshotAppDir)) {
        $mig007Candidates += (Join-Path $TargetSnapshotAppDir "database\migrations\007_smart_shift_and_holiday_management.sql")
    }
    $mig007Candidates += (Join-Path $repoRootCandidate "database\migrations\007_smart_shift_and_holiday_management.sql")

    $resolvedMig007Path = ""
    foreach ($candPath in $mig007Candidates) {
        if (Test-Path -LiteralPath $candPath -PathType Leaf) {
            $resolvedMig007Path = $candPath
            break
        }
    }

    $mig007Analysis = $null
    if (-not [string]::IsNullOrWhiteSpace($resolvedMig007Path)) {
        $mig007Analysis = Inspect-SamAttMigration007BackwardCompatibility -Migration007Path $resolvedMig007Path
    }

    # Inspect any >= 008 migration files in ActiveAppDir fail-closed before evaluating bridges
    if (-not [string]::IsNullOrWhiteSpace($ActiveAppDir)) {
        $activeMigDir = Join-Path $ActiveAppDir "database\migrations"
        if (Test-Path -LiteralPath $activeMigDir -PathType Container) {
            $activeSqlFiles = @(Get-ChildItem -LiteralPath $activeMigDir -Filter "*.sql" -File -ErrorAction SilentlyContinue | Sort-Object Name)
            $active008Files = @($activeSqlFiles | Where-Object { $_.Name -match '^0*8_' })
            if ($active008Files.Count -gt 1) {
                $joined008 = ($active008Files | ForEach-Object { $_.Name }) -join ", "
                throw "${FailureCode}: Multiple 008_* migration files detected ($joined008) in '$activeMigDir'; cannot verify rollback compatibility."
            }
            foreach ($amf in $activeSqlFiles) {
                if ($amf.Name -match '^(\d+)_') {
                    $aNum = [int]$Matches[1]
                    if ($aNum -ge 9) {
                        throw "${FailureCode}: Active application contains unverified forward migration '$($amf.Name)' (version $aNum); rollback blocked fail-closed."
                    }
                    if ($aNum -eq 8) {
                        if ($amf.Name -ne "008_department_shift_submissions.sql") {
                            throw "${FailureCode}: Unverified migration 008 file '$($amf.Name)' detected in '$activeMigDir'; rollback blocked fail-closed."
                        }
                        $active008Check = Inspect-SamAttMigration008BackwardCompatibility -Migration008Path $amf.FullName
                        if (-not $active008Check.ok) {
                            throw "${FailureCode}: Migration 008 backward-compatibility verification failed ($($active008Check.Message))."
                        }
                    }
                }
            }
        }
    }

    $mig008Candidates = @()
    if (-not [string]::IsNullOrWhiteSpace($ActiveAppDir)) {
        $mig008Candidates += (Join-Path $ActiveAppDir "database\migrations\008_department_shift_submissions.sql")
    }
    if (-not [string]::IsNullOrWhiteSpace($TargetSnapshotAppDir)) {
        $mig008Candidates += (Join-Path $TargetSnapshotAppDir "database\migrations\008_department_shift_submissions.sql")
    }
    $mig008Candidates += (Join-Path $repoRootCandidate "database\migrations\008_department_shift_submissions.sql")

    $resolvedMig008Path = ""
    foreach ($candPath008 in $mig008Candidates) {
        if (Test-Path -LiteralPath $candPath008 -PathType Leaf) {
            $resolvedMig008Path = $candPath008
            break
        }
    }

    $mig008Analysis = $null
    if (-not [string]::IsNullOrWhiteSpace($resolvedMig008Path)) {
        $mig008Analysis = Inspect-SamAttMigration008BackwardCompatibility -Migration008Path $resolvedMig008Path
    }

    $maxBackwardCompatibleMigration = $targetMaxMigrationOnDisk
    if ($targetMaxMigrationOnDisk -le 6 -and $null -ne $mig007Analysis -and $mig007Analysis.ok) {
        $maxBackwardCompatibleMigration = 7
    }
    if ($maxBackwardCompatibleMigration -ge 7 -and $null -ne $mig008Analysis -and $mig008Analysis.ok) {
        $maxBackwardCompatibleMigration = 8
    }

    # Check if active app introduced any migration > maxBackwardCompatibleMigration
    if (-not [string]::IsNullOrWhiteSpace($ActiveAppDir)) {
        $activeMigDir = Join-Path $ActiveAppDir "database\migrations"
        if (Test-Path -LiteralPath $activeMigDir -PathType Container) {
            $activeMigFiles = @(Get-ChildItem -LiteralPath $activeMigDir -Filter "*.sql" -File -ErrorAction SilentlyContinue)
            foreach ($amf in $activeMigFiles) {
                if ($amf.Name -match '^(\d+)_') {
                    $aNum = [int]$Matches[1]
                    if ($aNum -gt $maxBackwardCompatibleMigration) {
                        throw "${FailureCode}: Active application contains forward migration '$($amf.Name)' (version $aNum > max verified backward-compatible version $maxBackwardCompatibleMigration) which is incompatible with rollback target."
                    }
                }
            }
        }
    }

    # Evaluate authentic MariaDB and SQLite verification evidence (NEVER trust a bare boolean flag without applied versions + runtime inspection evidence)
    $hasAppliedVersions = ($null -ne $AppliedSchemaVersions -and @($AppliedSchemaVersions).Count -gt 0)
    $mariaDbEvidenceVerified = $hasAppliedVersions -and (
        ($null -ne $DatabaseInspectionResult -and [bool]$DatabaseInspectionResult.LiveDatabaseVerified -and ([string]$DatabaseInspectionResult.DatabaseEngine -eq "mysql") -and ([int]$DatabaseInspectionResult.ChecksumMismatchesCount -eq 0)) -or
        ($null -ne $MariaDbRuntimeProbeEvidence -and [bool]$MariaDbRuntimeProbeEvidence.ConnectionVerified -and ([string]$MariaDbRuntimeProbeEvidence.Engine -eq "mysql") -and ([int]$MariaDbRuntimeProbeEvidence.ChecksumMismatchesCount -eq 0) -and [bool]$MariaDbRuntimeProbeEvidence.LegacyQueriesVerified)
    )
    $sqliteEvidenceVerified = $hasAppliedVersions -and (
        ($null -ne $DatabaseInspectionResult -and [bool]$DatabaseInspectionResult.LiveDatabaseVerified -and ([string]$DatabaseInspectionResult.DatabaseEngine -eq "sqlite") -and ([int]$DatabaseInspectionResult.ChecksumMismatchesCount -eq 0)) -or
        ($null -ne $SqliteSandboxProbeEvidence -and [bool]$SqliteSandboxProbeEvidence.LegacyInsertVerified -and [bool]$SqliteSandboxProbeEvidence.CoreTablesQueryable)
    )

    $forwardMigration007BridgeUsed = $false
    $forwardMigration008BridgeUsed = $false
    if ($hasAppliedVersions) {
        $maxApplied = 0
        foreach ($verStr in @($AppliedSchemaVersions)) {
            $vDigits = (([string]$verStr) -replace '\D+', '')
            $vNum = 0
            if (-not [string]::IsNullOrWhiteSpace($vDigits) -and [int]::TryParse($vDigits, [ref]$vNum)) {
                if ($vNum -gt $maxApplied) { $maxApplied = $vNum }
                if ($vNum -gt $maxBackwardCompatibleMigration) {
                    throw "${FailureCode}: Database has applied schema version '$verStr' ($vNum) which exceeds verified backward-compatible schema ($maxBackwardCompatibleMigration) for rollback target ($ReleaseCapability)."
                }
            } else {
                throw "${FailureCode}: Unrecognized applied database schema version '$verStr'."
            }
        }

        if ($maxApplied -lt $requiredSchemaFloorNum) {
            throw "${FailureCode}: Database max applied schema version (00$maxApplied) is below required schema floor (00$requiredSchemaFloorNum) for target release."
        }

        if (($maxApplied -eq 7 -or $maxApplied -eq 8) -and $targetMaxMigrationOnDisk -le 6) {
            $forwardMigration007BridgeUsed = $true
            if ($null -eq $mig007Analysis -or (-not $mig007Analysis.ok)) {
                $reason = if ($null -ne $mig007Analysis) { $mig007Analysis.Message } else { "007_smart_shift_and_holiday_management.sql not found for backward compatibility inspection." }
                throw "${FailureCode}: Cannot roll back from Schema 00$maxApplied to Schema 006 target because Migration 007 backward-compatibility analysis failed ($reason)."
            }
            if ($RequireMariaDbRuntimeVerification -and (-not $mariaDbEvidenceVerified)) {
                throw "${FailureCode}: Rollback from Schema 00$maxApplied to Schema 006 target (HOTFIX #20) requires verified MariaDB runtime compatibility evidence (caller-supplied boolean flags alone are not accepted), which is currently NOT_VERIFIED."
            }
        }

        if ($maxApplied -eq 8 -and $targetMaxMigrationOnDisk -le 7) {
            $forwardMigration008BridgeUsed = $true
            if ($null -eq $mig008Analysis -or (-not $mig008Analysis.ok)) {
                $reason008 = if ($null -ne $mig008Analysis) { $mig008Analysis.Message } else { "008_department_shift_submissions.sql not found for backward compatibility inspection." }
                throw "${FailureCode}: Cannot roll back from Schema 008 to Schema 00$targetMaxMigrationOnDisk target because Migration 008 backward-compatibility analysis failed ($reason008)."
            }
            if ($RequireMariaDbRuntimeVerification -and (-not $mariaDbEvidenceVerified)) {
                throw "${FailureCode}: Rollback from Schema 008 to Schema 00$targetMaxMigrationOnDisk target requires verified MariaDB runtime compatibility evidence (caller-supplied boolean flags alone are not accepted), which is currently NOT_VERIFIED."
            }
        }
    } elseif ($RequireMariaDbRuntimeVerification.IsPresent) {
        throw "${FailureCode}: MariaDB runtime compatibility verification requires actual applied schema versions from the database (fail-closed)."
    }

    if ($RequireMariaDbRuntimeVerification.IsPresent -and (-not $mariaDbEvidenceVerified)) {
        throw "${FailureCode}: MariaDB runtime database verification was required before rollback but live MariaDB inspection evidence is NOT_VERIFIED."
    }

    $staticDdlVerified = ($null -ne $mig007Analysis -and $mig007Analysis.ok) -and (
        ((-not $forwardMigration008BridgeUsed) -and ($null -eq $mig008Analysis)) -or
        ($null -ne $mig008Analysis -and $mig008Analysis.ok)
    )

    return [PSCustomObject]@{
        ok                              = $true
        ReleaseCapability               = $ReleaseCapability
        RequiredSchemaFloor             = ("{0:D3}" -f $requiredSchemaFloorNum)
        TargetMaxMigrationOnDisk        = ("{0:D3}" -f $targetMaxMigrationOnDisk)
        MaxBackwardCompatibleSchema     = ("{0:D3}" -f $maxBackwardCompatibleMigration)
        TargetMinSchemaVersion          = ("{0:D3}" -f $requiredSchemaFloorNum)
        AppliedSchemaVersions           = @($AppliedSchemaVersions)
        ForwardMigration007BridgeUsed   = $forwardMigration007BridgeUsed
        ForwardMigration008BridgeUsed   = $forwardMigration008BridgeUsed
        Migration007Analysis            = $mig007Analysis
        Migration008Analysis            = $mig008Analysis
        StaticDdlAnalysisStatus         = if ($staticDdlVerified) { "VERIFIED" } else { "NOT_VERIFIED" }
        SqliteSandboxVerificationStatus = if ($sqliteEvidenceVerified) { "VERIFIED" } else { "NOT_VERIFIED" }
        MariaDbVerificationStatus       = if ($mariaDbEvidenceVerified) { "VERIFIED" } else { "NOT_VERIFIED" }
    }
}

function Get-SamAttLegacyRollbackVerificationEvidence {
    param(
        [switch]$SyntheticFixtureRollbackVerified,
        [switch]$HistoricalCheckoutStaticVerified,
        [string[]]$VerifiedHistoricalCommits = @(),
        [switch]$HistoricalReleaseBuiltFromCheckout,
        [switch]$HistoricalServiceActivated,
        [switch]$HistoricalHealthCheckPassed,
        [switch]$HistoricalLiveRollbackExecuted
    )

    $actualFullCycleVerified = (
        $HistoricalReleaseBuiltFromCheckout.IsPresent -and
        $HistoricalServiceActivated.IsPresent -and
        $HistoricalHealthCheckPassed.IsPresent -and
        $HistoricalLiveRollbackExecuted.IsPresent -and
        (@($VerifiedHistoricalCommits).Count -gt 0)
    )

    $highestVerifiedEvidenceType = "NONE"
    if ($actualFullCycleVerified) {
        $highestVerifiedEvidenceType = "ACTUAL_HISTORICAL_UPGRADE_ROLLBACK_TEST"
    } elseif ($HistoricalCheckoutStaticVerified.IsPresent -and (@($VerifiedHistoricalCommits).Count -gt 0)) {
        $highestVerifiedEvidenceType = "HISTORICAL_CHECKOUT_STATIC_VERIFICATION"
    } elseif ($SyntheticFixtureRollbackVerified.IsPresent) {
        $highestVerifiedEvidenceType = "SYNTHETIC_FIXTURE"
    }

    return [PSCustomObject]@{
        EvidenceCategories                         = @(
            "SYNTHETIC_FIXTURE",
            "HISTORICAL_CHECKOUT_STATIC_VERIFICATION",
            "ACTUAL_HISTORICAL_UPGRADE_ROLLBACK_TEST"
        )
        HighestVerifiedEvidenceType                = $highestVerifiedEvidenceType
        SyntheticFixtureStatus                     = if ($SyntheticFixtureRollbackVerified.IsPresent) { "VERIFIED" } else { "NOT_VERIFIED" }
        HistoricalCheckoutStaticVerificationStatus = if ($HistoricalCheckoutStaticVerified.IsPresent -and (@($VerifiedHistoricalCommits).Count -gt 0)) { "VERIFIED" } else { "NOT_VERIFIED" }
        ActualHistoricalRollbackStatus             = if ($actualFullCycleVerified) { "VERIFIED" } else { "NOT_VERIFIED" }
        VerifiedHistoricalCommits                  = @($VerifiedHistoricalCommits)
        FullLifecycleSteps                         = [PSCustomObject]@{
            HistoricalReleaseBuiltFromCheckout = [bool]$HistoricalReleaseBuiltFromCheckout.IsPresent
            HistoricalServiceActivated         = [bool]$HistoricalServiceActivated.IsPresent
            HistoricalHealthCheckPassed        = [bool]$HistoricalHealthCheckPassed.IsPresent
            HistoricalLiveRollbackExecuted     = [bool]$HistoricalLiveRollbackExecuted.IsPresent
        }
    }
}


