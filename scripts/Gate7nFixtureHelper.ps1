<#
.SYNOPSIS
    Sam_Att V2 Standalone - Shared Deterministic Gate 7n Golden Package, Cloned Fault & Ancestry Fixture Helper (V1.0.9)
.DESCRIPTION
    Provides shared, deterministic, offline-safe fixture builders for BOTH
    scripts/Test_Gate7n_Targeted_CI.ps1 and scripts/Test_Windows_Upgrade_CI.ps1 so
    release provenance, approved-releases policy, archive-bound provenance sidecars,
    canonical installed release-manifest.json, real isolated Git commit ancestry graphs,
    HMAC-signed BoundForwardAncestryProof objects, immutable Golden Package creation,
    and isolated single-fault cloned negative ZIPs never drift between harnesses.
    Strict 7-bit ASCII, UTF-8 without BOM, New-Object only, Windows PowerShell 5.1 safe.
#>

if (-not (Get-Command -Name "Invoke-SamAttNativeCommand" -ErrorAction SilentlyContinue)) {
    $gate7nBootPath = Join-Path $PSScriptRoot "BootstrapRuntime.ps1"
    if (Test-Path $gate7nBootPath) {
        . $gate7nBootPath
    }
}

function New-SamAttGate7nGitHistoryFixture {
    param(
        [Parameter(Mandatory = $true)][string]$BaseDir
    )
    $gitCmd = Get-Command git -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $gitCmd) {
        throw "GATE7N_GIT_MISSING: git executable is required to construct deterministic commit ancestry fixtures."
    }
    $gitExe = $gitCmd.Source
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $repoDir = Join-Path $BaseDir "gate7n_git_history_repo"
    if (Test-Path -LiteralPath $repoDir) {
        Remove-Item -LiteralPath $repoDir -Recurse -Force
    }
    New-Item -ItemType Directory -Path $repoDir -Force | Out-Null

    function Invoke-Gate7nGit {
        param([string[]]$GitArgs, [switch]$AllowNonZero)
        $res = Invoke-SamAttNativeCommand -Executable $gitExe -Arguments $GitArgs -WorkingDirectory $repoDir -AllowNonZeroExit:$AllowNonZero -FailureCode "GATE7N_GIT_FIXTURE_FAILED"
        $global:LASTEXITCODE = 0
        return $res
    }

    [void](Invoke-Gate7nGit -GitArgs @("init"))
    [void](Invoke-Gate7nGit -GitArgs @("config", "user.email", "gate7n-ci@samatt.local"))
    [void](Invoke-Gate7nGit -GitArgs @("config", "user.name", "SamAtt Gate7n CI"))
    [void](Invoke-Gate7nGit -GitArgs @("config", "commit.gpgsign", "false"))
    [void](Invoke-Gate7nGit -GitArgs @("checkout", "-B", "main"))

    # Commit 1: CommonAncestor (also serves as OlderAncestor for genuine downgrade test)
    [System.IO.File]::WriteAllText((Join-Path $repoDir "release_track.txt"), "v2.1.17-common-ancestor`n", $utf8NoBom)
    [void](Invoke-Gate7nGit -GitArgs @("add", "."))
    [void](Invoke-Gate7nGit -GitArgs @("commit", "-m", "v2.1.17 common ancestor baseline"))
    $commonAncestor = ((Invoke-Gate7nGit -GitArgs @("rev-parse", "HEAD")).StdOut | Out-String).Trim().ToLowerInvariant()

    # Commit 2: ActiveInstalled (direct child of CommonAncestor on main)
    [System.IO.File]::WriteAllText((Join-Path $repoDir "release_track.txt"), "v2.1.18-active-installed`n", $utf8NoBom)
    [void](Invoke-Gate7nGit -GitArgs @("add", "."))
    [void](Invoke-Gate7nGit -GitArgs @("commit", "-m", "v2.1.18 active installed release"))
    $activeInstalled = ((Invoke-Gate7nGit -GitArgs @("rev-parse", "HEAD")).StdOut | Out-String).Trim().ToLowerInvariant()

    # Commit 3: ForwardDescendant (direct child of ActiveInstalled on main)
    [System.IO.File]::WriteAllText((Join-Path $repoDir "release_track.txt"), "v2.1.19-forward-descendant`n", $utf8NoBom)
    [void](Invoke-Gate7nGit -GitArgs @("add", "."))
    [void](Invoke-Gate7nGit -GitArgs @("commit", "-m", "v2.1.19 forward descendant release"))
    $forwardDescendant = ((Invoke-Gate7nGit -GitArgs @("rev-parse", "HEAD")).StdOut | Out-String).Trim().ToLowerInvariant()

    # Commit 4: DivergedCommit (branched directly off CommonAncestor, NOT ancestor/descendant of ActiveInstalled)
    [void](Invoke-Gate7nGit -GitArgs @("checkout", "-b", "diverged-side-branch", $commonAncestor))
    [System.IO.File]::WriteAllText((Join-Path $repoDir "diverged_work.txt"), "v2.1.19-diverged-history`n", $utf8NoBom)
    [void](Invoke-Gate7nGit -GitArgs @("add", "."))
    [void](Invoke-Gate7nGit -GitArgs @("commit", "-m", "v2.1.19 diverged side branch commit"))
    $divergedCommit = ((Invoke-Gate7nGit -GitArgs @("rev-parse", "HEAD")).StdOut | Out-String).Trim().ToLowerInvariant()

    # Return HEAD to main (ForwardDescendant)
    [void](Invoke-Gate7nGit -GitArgs @("checkout", "main"))

    # Verify real Git commit relationships mathematically via git merge-base
    $chkCommonToActive = Invoke-Gate7nGit -GitArgs @("merge-base", "--is-ancestor", $commonAncestor, $activeInstalled) -AllowNonZero
    $chkActiveToFwd    = Invoke-Gate7nGit -GitArgs @("merge-base", "--is-ancestor", $activeInstalled, $forwardDescendant) -AllowNonZero
    $chkFwdToActive    = Invoke-Gate7nGit -GitArgs @("merge-base", "--is-ancestor", $forwardDescendant, $activeInstalled) -AllowNonZero
    $chkActiveToDiv    = Invoke-Gate7nGit -GitArgs @("merge-base", "--is-ancestor", $activeInstalled, $divergedCommit) -AllowNonZero
    $chkDivToActive    = Invoke-Gate7nGit -GitArgs @("merge-base", "--is-ancestor", $divergedCommit, $activeInstalled) -AllowNonZero
    $mbActiveDiv       = ((Invoke-Gate7nGit -GitArgs @("merge-base", $activeInstalled, $divergedCommit)).StdOut | Out-String).Trim().ToLowerInvariant()

    if ($chkCommonToActive.ExitCode -ne 0 -or $chkActiveToFwd.ExitCode -ne 0 -or $chkFwdToActive.ExitCode -eq 0 -or $chkActiveToDiv.ExitCode -eq 0 -or $chkDivToActive.ExitCode -eq 0 -or $mbActiveDiv -ne $commonAncestor) {
        throw ("GATE7N_GIT_GRAPH_INVALID: Unexpected Git ancestry relationships (commonToActive={0}, activeToFwd={1}, fwdToActive={2}, activeToDiv={3}, divToActive={4}, mergeBase={5}, expectedBase={6})" -f $chkCommonToActive.ExitCode, $chkActiveToFwd.ExitCode, $chkFwdToActive.ExitCode, $chkActiveToDiv.ExitCode, $chkDivToActive.ExitCode, $mbActiveDiv, $commonAncestor)
    }

    $unknownCommit = "d" * 40
    if ($unknownCommit -eq $commonAncestor -or $unknownCommit -eq $activeInstalled -or $unknownCommit -eq $forwardDescendant -or $unknownCommit -eq $divergedCommit) {
        $unknownCommit = "e" * 40
    }

    return [PSCustomObject]@{
        RepoDir           = $repoDir
        CommonAncestor    = $commonAncestor
        OlderAncestor     = $commonAncestor
        ActiveInstalled   = $activeInstalled
        ForwardDescendant = $forwardDescendant
        DivergedCommit    = $divergedCommit
        SameCommit        = $activeInstalled
        UnknownCommit     = $unknownCommit
    }
}

function Write-SamAttGate7nApprovedReleasesPolicy {
    param(
        [Parameter(Mandatory = $true)][string]$OutPolicyPath,
        [Parameter(Mandatory = $true)][string]$ReleaseId,
        [Parameter(Mandatory = $true)][string]$CommitSha,
        [Parameter(Mandatory = $true)][string]$ArtifactSha256,
        [string]$Version = "2.1.19",
        [string]$MinSchemaVersion = "006",
        [string]$AllowedRepository = "jk9krnvb6g-ai/Sam_Att-V2-Standalone",
        [string]$AllowedBranch = "main",
        [AllowEmptyString()][string]$ProvenanceOverride = "",
        [switch]$OmitProvenance,
        [switch]$UseShortInvalidProvenance
    )
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $normCommit = $CommitSha.Trim().ToLowerInvariant()
    $normSha = $ArtifactSha256.Trim().ToLowerInvariant()
    $nowIso = (Get-Date).ToUniversalTime().ToString("o")

    $entry = [ordered]@{
        id                = $ReleaseId
        version           = $Version
        releaseTag        = ("v" + $Version)
        commitSha         = $normCommit
        artifactSha256    = $normSha
        minSchemaVersion  = $MinSchemaVersion
        publishedAt       = $nowIso
        notesThai         = "Gate 7n authentic deterministic prebuilt release fixture"
        rollbackAllowed   = $true
        releaseCapability = "SCANNER_TIME_CAPABLE"
    }
    if ($UseShortInvalidProvenance) {
        $entry["provenance"] = "x"
    } elseif (-not $OmitProvenance) {
        if (-not [string]::IsNullOrWhiteSpace($ProvenanceOverride)) {
            $entry["provenance"] = $ProvenanceOverride.Trim()
        } else {
            $entry["provenance"] = ("github-actions:windows-latest:" + $normCommit)
        }
    }

    $policyObj = [ordered]@{
        schemaVersion     = 1
        autoUpdate        = $false
        allowedRepository = $AllowedRepository
        allowedBranch     = $AllowedBranch
        updatedAt         = $nowIso
        approvedReleases  = @($entry)
    }
    $parentDir = Split-Path -Parent $OutPolicyPath
    if (-not [string]::IsNullOrWhiteSpace($parentDir) -and (-not (Test-Path -LiteralPath $parentDir))) {
        New-Item -ItemType Directory -Path $parentDir -Force | Out-Null
    }
    [System.IO.File]::WriteAllText($OutPolicyPath, (($policyObj | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom)
    return $OutPolicyPath
}

function Write-SamAttGate7nInstalledReleaseManifest {
    param(
        [Parameter(Mandatory = $true)][string]$AppDir,
        [Parameter(Mandatory = $true)][string]$CommitSha,
        [string]$Version = "2.1.18",
        [string]$ReleaseId = "",
        [string]$Provenance = ""
    )
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    if (-not (Test-Path -LiteralPath $AppDir)) {
        New-Item -ItemType Directory -Path $AppDir -Force | Out-Null
    }
    $normCommit = $CommitSha.Trim().ToLowerInvariant()
    $effReleaseId = if (-not [string]::IsNullOrWhiteSpace($ReleaseId)) { $ReleaseId.Trim() } else { ("v{0}-{1}" -f $Version, $normCommit.Substring(0, 8)) }
    $effProvenance = if (-not [string]::IsNullOrWhiteSpace($Provenance)) { $Provenance.Trim() } else { ("github-actions:windows-latest:" + $normCommit) }
    $manifestObj = [ordered]@{
        serviceName    = "Sam_Att V2 Standalone"
        version        = $Version
        releaseId      = $effReleaseId
        commitSha      = $normCommit
        buildTimestamp = (Get-Date).ToUniversalTime().ToString("o")
        provenance     = $effProvenance
        autoUpdate     = $false
    }
    $manifestPath = Join-Path $AppDir "release-manifest.json"
    [System.IO.File]::WriteAllText($manifestPath, (($manifestObj | ConvertTo-Json -Depth 4) + "`n"), $utf8NoBom)
    return $manifestPath
}

function Get-SamAttGate7nBytesSha256Hex {
    param([Parameter(Mandatory = $true)][byte[]]$Bytes)
    $shaAlg = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hashBytes = $shaAlg.ComputeHash($Bytes)
        return ([System.BitConverter]::ToString($hashBytes) -replace '-', '').ToLowerInvariant()
    } finally {
        $shaAlg.Dispose()
    }
}

function New-SamAttGate7nPrebuiltZipVariant {
    param(
        [Parameter(Mandatory = $true)][string]$BaseZipPath,
        [Parameter(Mandatory = $true)]$BaseManifestMap,
        [Parameter(Mandatory = $true)][string]$OutZipPath,
        [Parameter(Mandatory = $true)][string]$OutPolicyPath,
        [Parameter(Mandatory = $true)][string]$ReleaseId,
        [Parameter(Mandatory = $true)][string]$CommitSha,
        [string]$Version = "2.1.19",
        [string]$AllowedRepository = "jk9krnvb6g-ai/Sam_Att-V2-Standalone",
        [string]$AllowedBranch = "main"
    )
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $normCommit = $CommitSha.Trim().ToLowerInvariant()
    $nowIso = (Get-Date).ToUniversalTime().ToString("o")
    $provTag = "github-actions:windows-latest:" + $normCommit

    Copy-Item -LiteralPath $BaseZipPath -Destination $OutZipPath -Force

    $relManText = (([ordered]@{
        schemaVersion  = 1
        serviceName    = "Sam_Att V2 Standalone"
        version        = $Version
        releaseId      = $ReleaseId
        commitSha      = $normCommit
        buildTimestamp = $nowIso
        provenance     = $provTag
        prebuilt       = $true
        selfContained  = $false
        autoUpdate     = $false
    } | ConvertTo-Json -Depth 4) + "`n")
    $buildProvText = (([ordered]@{
        schemaVersion   = 1
        repository      = $AllowedRepository
        branch          = $AllowedBranch
        commitSha       = $normCommit
        sourceCommitSha = $normCommit
        provenance      = $provTag
        generatedAtUtc  = $nowIso
    } | ConvertTo-Json -Depth 4) + "`n")

    $relManBytes = $utf8NoBom.GetBytes($relManText)
    $buildProvBytes = $utf8NoBom.GetBytes($buildProvText)

    $updatedMap = [ordered]@{}
    foreach ($mk in $BaseManifestMap.Keys) {
        $updatedMap[$mk] = $BaseManifestMap[$mk]
    }
    $updatedMap["release-manifest.json"] = Get-SamAttGate7nBytesSha256Hex -Bytes $relManBytes
    $updatedMap["build-provenance.json"] = Get-SamAttGate7nBytesSha256Hex -Bytes $buildProvBytes
    $intManText = (([ordered]@{
        schemaVersion = 1
        algorithm     = "SHA-256"
        fileCount     = $updatedMap.Count
        files         = $updatedMap
    } | ConvertTo-Json -Depth 4) + "`n")
    $intManBytes = $utf8NoBom.GetBytes($intManText)

    $zipStream = [System.IO.File]::Open($OutZipPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
    try {
        $arc = New-Object System.IO.Compression.ZipArchive($zipStream, [System.IO.Compression.ZipArchiveMode]::Update, $false)
        try {
            foreach ($up in @(
                @{ Name = "release-manifest.json"; Bytes = $relManBytes },
                @{ Name = "build-provenance.json"; Bytes = $buildProvBytes },
                @{ Name = "file-integrity-manifest.json"; Bytes = $intManBytes }
            )) {
                $oldEnt = $arc.GetEntry($up.Name)
                if ($null -ne $oldEnt) { $oldEnt.Delete() }
                $newEnt = $arc.CreateEntry($up.Name, [System.IO.Compression.CompressionLevel]::Optimal)
                $entStream = $newEnt.Open()
                try {
                    $entStream.Write($up.Bytes, 0, $up.Bytes.Length)
                } finally {
                    $entStream.Dispose()
                }
            }
        } finally {
            $arc.Dispose()
        }
    } finally {
        $zipStream.Dispose()
    }

    $zipSha = (Get-FileHash -LiteralPath $OutZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $sidecarObj = [ordered]@{
        schemaVersion        = 1
        repository           = $AllowedRepository
        branch               = $AllowedBranch
        commitSha            = $normCommit
        sourceCommitSha      = $normCommit
        releasePackageSha256 = $zipSha
        provenance           = $provTag
        generatedAtUtc       = $nowIso
    }
    [System.IO.File]::WriteAllText("$OutZipPath.provenance.json", (($sidecarObj | ConvertTo-Json -Depth 4) + "`n"), $utf8NoBom)
    [void](Write-SamAttGate7nApprovedReleasesPolicy -OutPolicyPath $OutPolicyPath -ReleaseId $ReleaseId -CommitSha $normCommit -ArtifactSha256 $zipSha -Version $Version -AllowedRepository $AllowedRepository -AllowedBranch $AllowedBranch)

    return [PSCustomObject]@{
        ZipPath      = $OutZipPath
        ZipSha256    = $zipSha
        SidecarPath  = "$OutZipPath.provenance.json"
        PolicyPath   = $OutPolicyPath
        ReleaseId    = $ReleaseId
        CommitSha    = $normCommit
        FileCount    = $updatedMap.Count
    }
}

function New-SamAttGate7nSignedAncestryProof {
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [Parameter(Mandatory = $true)][string]$WorkspaceRoot,
        [Parameter(Mandatory = $true)][string]$PolicyPath,
        [Parameter(Mandatory = $true)][string]$GitRepoDir,
        [Parameter(Mandatory = $true)][string]$EnvFilePath,
        [Parameter(Mandatory = $true)][string]$InstalledCommitSha,
        [Parameter(Mandatory = $true)][string]$TargetCommitSha,
        [Parameter(Mandatory = $true)][string]$OutProofPath
    )
    $tsxLoaderUri = ConvertTo-SamAttNodeFileUri -Path (Join-Path $WorkspaceRoot "node_modules\tsx\dist\loader.mjs")
    $cliStagePath = Join-Path $WorkspaceRoot "backend\src\modules\deployment\cli-stage.ts"
    $res = Invoke-SamAttNativeCommand -Executable $NodeExe -Arguments @(
        "--import", $tsxLoaderUri,
        $cliStagePath,
        "create-ancestry-proof",
        "--policy", $PolicyPath,
        "--installed-commit", $InstalledCommitSha.Trim().ToLowerInvariant(),
        "--target-commit", $TargetCommitSha.Trim().ToLowerInvariant(),
        "--git-repo-dir", $GitRepoDir,
        "--env-file", $EnvFilePath,
        "--out", $OutProofPath,
        "--no-github-compare"
    ) -WorkingDirectory $WorkspaceRoot -FailureCode "GATE7N_CREATE_ANCESTRY_PROOF_FAILED"
    $global:LASTEXITCODE = 0
    if ($res.ExitCode -ne 0 -or (-not (Test-Path -LiteralPath $OutProofPath -PathType Leaf))) {
        throw "GATE7N_CREATE_ANCESTRY_PROOF_FAILED: cli-stage.ts create-ancestry-proof failed (ExitCode=$($res.ExitCode)): $($res.StdErr)"
    }
    return $OutProofPath
}

function Get-SamAttGate7nPackageDirectorySnapshot {
    param(
        [Parameter(Mandatory = $true)][string]$DirectoryPath,
        [string]$FailureCode = "GATE7N_SNAPSHOT_ERROR"
    )
    if (-not (Test-Path -LiteralPath $DirectoryPath -PathType Container)) {
        throw "${FailureCode}: Snapshot directory '$DirectoryPath' does not exist."
    }
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $shaAlg = [System.Security.Cryptography.SHA256]::Create()
    $map = [ordered]@{}
    $lines = New-Object System.Collections.Generic.List[string]
    try {
        $files = @(Get-ChildItem -LiteralPath $DirectoryPath -Recurse -File | Sort-Object FullName)
        foreach ($f in $files) {
            $rel = Get-SamAttCanonicalRelativePath -BaseDir $DirectoryPath -FullPath $f.FullName -FailureCode $FailureCode
            $stream = [System.IO.File]::OpenRead($f.FullName)
            try {
                $hBytes = $shaAlg.ComputeHash($stream)
            } finally {
                $stream.Dispose()
            }
            $hex = ([System.BitConverter]::ToString($hBytes) -replace '-', '').ToLowerInvariant()
            $map[$rel] = $hex
            [void]$lines.Add(("{0}={1}" -f $rel, $hex))
        }
    } finally {
        $shaAlg.Dispose()
    }
    $aggText = ($lines.ToArray() -join "`n")
    $aggSha = Get-SamAttGate7nBytesSha256Hex -Bytes ($utf8NoBom.GetBytes($aggText))
    return [PSCustomObject]@{
        FileCount       = $map.Count
        AggregateSha256 = $aggSha
        Files           = $map
    }
}

function New-SamAttGate7nIntegrityManifest {
    param(
        [Parameter(Mandatory = $true)][string]$PackageDir,
        [string]$FailureCode = "GATE7N_INTEGRITY_BUILD_ERROR"
    )
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $shaAlg = [System.Security.Cryptography.SHA256]::Create()
    $map = [ordered]@{}
    try {
        $allFiles = @(Get-ChildItem -LiteralPath $PackageDir -Recurse -File | Sort-Object FullName)
        foreach ($pf in $allFiles) {
            $rel = Get-SamAttCanonicalRelativePath -BaseDir $PackageDir -FullPath $pf.FullName -FailureCode $FailureCode
            if ($rel -eq "file-integrity-manifest.json" -or $rel.StartsWith("node_modules/", [System.StringComparison]::OrdinalIgnoreCase)) {
                continue
            }
            $stream = [System.IO.File]::OpenRead($pf.FullName)
            try {
                $hBytes = $shaAlg.ComputeHash($stream)
            } finally {
                $stream.Dispose()
            }
            $map[$rel] = ([System.BitConverter]::ToString($hBytes) -replace '-', '').ToLowerInvariant()
        }
    } finally {
        $shaAlg.Dispose()
    }
    $manifestObj = [ordered]@{
        schemaVersion = 1
        algorithm     = "SHA-256"
        fileCount     = $map.Count
        files         = $map
    }
    $manifestPath = Join-Path $PackageDir "file-integrity-manifest.json"
    [System.IO.File]::WriteAllText($manifestPath, (($manifestObj | ConvertTo-Json -Depth 4) + "`n"), $utf8NoBom)
    return [PSCustomObject]@{
        ManifestPath = $manifestPath
        FileCount    = $map.Count
        FileMap      = $map
    }
}

function New-SamAttGate7nGoldenPackage {
    param(
        [Parameter(Mandatory = $true)][string]$WorkspaceRoot,
        [Parameter(Mandatory = $true)][string]$OutputDir,
        [Parameter(Mandatory = $true)][string]$CommitSha,
        [string]$ReleaseId = "rel-gate7n-prebuilt",
        [string]$Version = "2.1.19",
        [string]$AllowedRepository = "jk9krnvb6g-ai/Sam_Att-V2-Standalone",
        [string]$AllowedBranch = "main"
    )
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $normCommit = $CommitSha.Trim().ToLowerInvariant()
    $nowIso = (Get-Date).ToUniversalTime().ToString("o")
    $provTag = "github-actions:windows-latest:" + $normCommit

    $pkgDir = Join-Path $OutputDir "pkg"
    if (Test-Path -LiteralPath $pkgDir) {
        Remove-Item -LiteralPath $pkgDir -Recurse -Force
    }
    New-Item -ItemType Directory -Path (Join-Path $pkgDir "dist\assets"), (Join-Path $pkgDir "Config"), (Join-Path $pkgDir "scripts\migration") -Force | Out-Null

    Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "package.json") -Destination (Join-Path $pkgDir "package.json") -Force
    Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "server.ts") -Destination (Join-Path $pkgDir "server.ts") -Force
    Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "Config\application.config.example.json") -Destination (Join-Path $pkgDir "Config\application.config.example.json") -Force
    Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "Config\winsw-sam-att.template.xml") -Destination (Join-Path $pkgDir "Config\winsw-sam-att.template.xml") -Force
    Invoke-SamAttRobocopyMirror -SourceDir (Join-Path $WorkspaceRoot "backend\src") -DestDir (Join-Path $pkgDir "backend\src") -CopyScope SourceSubtree -Mirror -FailureCode "GATE7N_GOLDEN_COPY_BACKEND"
    Invoke-SamAttRobocopyMirror -SourceDir (Join-Path $WorkspaceRoot "database\migrations") -DestDir (Join-Path $pkgDir "database\migrations") -CopyScope SourceSubtree -Mirror -FailureCode "GATE7N_GOLDEN_COPY_MIG"
    Invoke-SamAttRobocopyMirror -SourceDir (Join-Path $WorkspaceRoot "scripts") -DestDir (Join-Path $pkgDir "scripts") -CopyScope SourceSubtree -Mirror -FailureCode "GATE7N_GOLDEN_COPY_SCRIPTS"

    [System.IO.File]::WriteAllText((Join-Path $pkgDir "dist\index.html"), '<!doctype html><html><body><script type="module" src="./assets/app.js"></script></body></html>', $utf8NoBom)
    [System.IO.File]::WriteAllText((Join-Path $pkgDir "dist\assets\app.js"), 'console.log("gate7n");', $utf8NoBom)
    [System.IO.File]::WriteAllText((Join-Path $pkgDir "approved-releases.json"), '{"autoUpdate":false,"approvedReleases":[]}', $utf8NoBom)
    $bpJson = (([ordered]@{ schemaVersion = 1; repository = $AllowedRepository; branch = $AllowedBranch; commitSha = $normCommit; sourceCommitSha = $normCommit; provenance = $provTag; generatedAtUtc = $nowIso } | ConvertTo-Json -Depth 4) + "`n")
    [System.IO.File]::WriteAllText((Join-Path $pkgDir "build-provenance.json"), $bpJson, $utf8NoBom)
    $rmJson = (([ordered]@{ schemaVersion = 1; serviceName = "Sam_Att V2 Standalone"; version = $Version; releaseId = $ReleaseId; commitSha = $normCommit; buildTimestamp = $nowIso; provenance = $provTag; prebuilt = $true; selfContained = $false; autoUpdate = $false } | ConvertTo-Json -Depth 4) + "`n")
    [System.IO.File]::WriteAllText((Join-Path $pkgDir "release-manifest.json"), $rmJson, $utf8NoBom)

    $intRes = New-SamAttGate7nIntegrityManifest -PackageDir $pkgDir -FailureCode "GATE7N_GOLDEN_RELPATH"

    $nmRoot = Join-Path $WorkspaceRoot "node_modules"
    $nmSeen = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    $nmQueue = New-Object System.Collections.Generic.Queue[string]
    foreach ($nmSeed in @("tsx", "esbuild", "@esbuild", "get-tsconfig", "resolve-pkg-maps", "dotenv", "express", "mysql2", "better-sqlite3", "bindings", "file-uri-to-path", "prebuild-install")) {
        $nmQueue.Enqueue($nmSeed)
    }
    $nmTopDirs = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    while ($nmQueue.Count -gt 0) {
        $nmPkg = $nmQueue.Dequeue()
        if (-not $nmSeen.Add($nmPkg)) { continue }
        $nmPkgPath = Join-Path $nmRoot ($nmPkg.Replace('/', '\'))
        if (-not (Test-Path -LiteralPath $nmPkgPath -PathType Container)) { continue }
        $topEntry = if ($nmPkg.StartsWith("@")) { ($nmPkg -split '/')[0] } else { $nmPkg }
        [void]$nmTopDirs.Add($topEntry)
        $nmPjPath = Join-Path $nmPkgPath "package.json"
        if (Test-Path -LiteralPath $nmPjPath -PathType Leaf) {
            try {
                $nmPjObj = ([System.IO.File]::ReadAllText($nmPjPath, [System.Text.Encoding]::UTF8)) | ConvertFrom-Json
                foreach ($depSec in @("dependencies", "optionalDependencies")) {
                    if ($null -ne $nmPjObj.PSObject.Properties[$depSec] -and $null -ne $nmPjObj.$depSec) {
                        foreach ($dp in @($nmPjObj.$depSec.PSObject.Properties)) {
                            $dpName = [string]$dp.Name
                            if (-not [string]::IsNullOrWhiteSpace($dpName) -and (-not $nmSeen.Contains($dpName))) {
                                $nmQueue.Enqueue($dpName)
                            }
                        }
                    }
                }
            } catch {}
        }
    }
    foreach ($nmCopy in @($nmTopDirs | Sort-Object)) {
        $nmSrcPath = Join-Path $nmRoot $nmCopy
        if (Test-Path -LiteralPath $nmSrcPath -PathType Container) {
            Invoke-SamAttRobocopyMirror -SourceDir $nmSrcPath -DestDir (Join-Path $pkgDir ("node_modules\" + $nmCopy)) -CopyScope SourceSubtree -Mirror -FailureCode "GATE7N_GOLDEN_COPY_NM"
        }
    }

    $preZipComplete = Assert-SamAttPrebuiltPackageComplete -PackageRoot $pkgDir -ExpectedSourceRoot $WorkspaceRoot -RequireRuntimeModules -FailureCode "GATE7N_GOLDEN_PREZIP_INCOMPLETE"
    if (-not ($preZipComplete.Ok -eq $true -and [int]$preZipComplete.VerifiedFileCount -eq [int]$intRes.FileCount -and [int]$preZipComplete.VerifiedFileCount -gt 0)) {
        throw "GATE7N_GOLDEN_PREZIP_INCOMPLETE: Pre-ZIP completeness count mismatch (verified=$($preZipComplete.VerifiedFileCount), manifest=$($intRes.FileCount))."
    }

    $zipPath = Join-Path $OutputDir "gate7n_prebuilt.zip"
    if (Test-Path -LiteralPath $zipPath) {
        Remove-Item -LiteralPath $zipPath -Force
    }
    [System.IO.Compression.ZipFile]::CreateFromDirectory($pkgDir, $zipPath)
    $zipSha = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $sidecarObj = [ordered]@{
        schemaVersion        = 1
        repository           = $AllowedRepository
        branch               = $AllowedBranch
        commitSha            = $normCommit
        sourceCommitSha      = $normCommit
        releasePackageSha256 = $zipSha
        provenance           = $provTag
        generatedAtUtc       = $nowIso
    }
    $sidecarPath = "$zipPath.provenance.json"
    [System.IO.File]::WriteAllText($sidecarPath, (($sidecarObj | ConvertTo-Json -Depth 4) + "`n"), $utf8NoBom)

    $baselineSnap = Get-SamAttGate7nPackageDirectorySnapshot -DirectoryPath $pkgDir -FailureCode "GATE7N_GOLDEN_SNAPSHOT"
    return [PSCustomObject]@{
        PackageDir        = $pkgDir
        ZipPath           = $zipPath
        ZipSha256         = $zipSha
        SidecarPath       = $sidecarPath
        FileMap           = $intRes.FileMap
        ManifestFileCount = [int]$intRes.FileCount
        BaselineSnapshot  = $baselineSnap
        CommitSha         = $normCommit
        ReleaseId         = $ReleaseId
        Version           = $Version
        AllowedRepository = $AllowedRepository
        AllowedBranch     = $AllowedBranch
    }
}

function New-SamAttGate7nClonedFaultZip {
    param(
        [Parameter(Mandatory = $true)]$GoldenPackage,
        [Parameter(Mandatory = $true)][string]$NegMatDir,
        [Parameter(Mandatory = $true)][string]$CaseName,
        [string]$ReleaseId = "rel-neg-7n",
        [scriptblock]$PreManifestMutator = $null,
        [scriptblock]$PostManifestMutator = $null,
        [switch]$RebuildIntegrityManifest
    )
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $normCommit = ([string]$GoldenPackage.CommitSha).Trim().ToLowerInvariant()
    $version = [string]$GoldenPackage.Version
    $allowedRepo = [string]$GoldenPackage.AllowedRepository
    $allowedBranch = [string]$GoldenPackage.AllowedBranch
    $nowIso = (Get-Date).ToUniversalTime().ToString("o")
    $provTag = "github-actions:windows-latest:" + $normCommit

    $cloneDir = Join-Path $NegMatDir ("clone_" + $CaseName)
    if (Test-Path -LiteralPath $cloneDir) {
        Remove-Item -LiteralPath $cloneDir -Recurse -Force
    }
    Invoke-SamAttRobocopyMirror -SourceDir $GoldenPackage.PackageDir -DestDir $cloneDir -CopyScope SourceSubtree -Mirror -FailureCode ("GATE7N_CLONE_" + $CaseName)

    $clonePreSnap = Get-SamAttGate7nPackageDirectorySnapshot -DirectoryPath $cloneDir -FailureCode ("GATE7N_CLONE_SNAP_" + $CaseName)
    if ($clonePreSnap.FileCount -ne $GoldenPackage.BaselineSnapshot.FileCount -or $clonePreSnap.AggregateSha256 -ne $GoldenPackage.BaselineSnapshot.AggregateSha256) {
        throw ("GATE7N_CLONE_PARITY_MISMATCH ({0}): Clone pre-mutation snapshot (files={1}, sha={2}) != Golden baseline (files={3}, sha={4})." -f $CaseName, $clonePreSnap.FileCount, $clonePreSnap.AggregateSha256, $GoldenPackage.BaselineSnapshot.FileCount, $GoldenPackage.BaselineSnapshot.AggregateSha256)
    }

    if ($null -ne $PreManifestMutator) {
        & $PreManifestMutator $cloneDir
    }
    if ($RebuildIntegrityManifest) {
        [void](New-SamAttGate7nIntegrityManifest -PackageDir $cloneDir -FailureCode ("GATE7N_CLONE_INT_" + $CaseName))
    }
    if ($null -ne $PostManifestMutator) {
        & $PostManifestMutator $cloneDir
    }

    $zipOut = Join-Path $NegMatDir ($CaseName + ".zip")
    if (Test-Path -LiteralPath $zipOut) {
        Remove-Item -LiteralPath $zipOut -Force
    }
    [System.IO.Compression.ZipFile]::CreateFromDirectory($cloneDir, $zipOut)
    $zipSha = (Get-FileHash -LiteralPath $zipOut -Algorithm SHA256).Hash.ToLowerInvariant()
    $sidecarObj = [ordered]@{
        schemaVersion        = 1
        repository           = $allowedRepo
        branch               = $allowedBranch
        commitSha            = $normCommit
        sourceCommitSha      = $normCommit
        releasePackageSha256 = $zipSha
        provenance           = $provTag
        generatedAtUtc       = $nowIso
    }
    [System.IO.File]::WriteAllText("$zipOut.provenance.json", (($sidecarObj | ConvertTo-Json -Depth 4) + "`n"), $utf8NoBom)

    $polOut = Join-Path $NegMatDir ($CaseName + "_policy.json")
    [void](Write-SamAttGate7nApprovedReleasesPolicy -OutPolicyPath $polOut -ReleaseId $ReleaseId -CommitSha $normCommit -ArtifactSha256 $zipSha -Version $version -AllowedRepository $allowedRepo -AllowedBranch $allowedBranch)

    return [PSCustomObject]@{
        ZipPath               = $zipOut
        ZipSha256             = $zipSha
        SidecarPath           = "$zipOut.provenance.json"
        PolicyPath            = $polOut
        CloneDir              = $cloneDir
        BaselineFileCount     = [int]$clonePreSnap.FileCount
        BaselineAggregateSha  = [string]$clonePreSnap.AggregateSha256
        ReleaseId             = $ReleaseId
        CommitSha             = $normCommit
    }
}

function Get-SamAttGate7nSanitizedEnvDiagnostics {
    param(
        [hashtable]$Overrides = $null
    )
    $nonSecretKeys = @(
        "NODE_ENV",
        "SAM_ATT_DB_ENGINE",
        "SAM_ATT_DATA_MODE",
        "SAM_ATT_TEST_ISOLATION",
        "SAM_ATT_ENV_PATH",
        "SAM_ATT_SQLITE_PATH",
        "SAM_ATT_ROOT",
        "DOTENV_CONFIG_PATH",
        "npm_config_omit",
        "NPM_CONFIG_OMIT"
    )
    $secretKeys = @(
        "JWT_SECRET",
        "SAM_ATT_DB_PASSWORD",
        "HOSOFFICE_DB_PASSWORD",
        "HOSOFFICE_PUSH_WRITE_PASSWORD",
        "SCANNER_INGEST_SHARED_TOKEN",
        "SAM_ATT_ANCESTRY_PROOF_SECRET",
        "GITHUB_TOKEN"
    )

    $effectiveMap = New-Object 'System.Collections.Generic.Dictionary[string,string]' ([System.StringComparer]::OrdinalIgnoreCase)
    $rawProc = [System.Environment]::GetEnvironmentVariables("Process")
    foreach ($pk in $rawProc.Keys) {
        $pkStr = [string]$pk
        if (-not $effectiveMap.ContainsKey($pkStr)) {
            $effectiveMap[$pkStr] = [string]$rawProc[$pk]
        }
    }
    if ($null -ne $Overrides) {
        foreach ($ok in $Overrides.Keys) {
            $okStr = ([string]$ok).Trim()
            if ([string]::IsNullOrWhiteSpace($okStr)) { continue }
            $ov = $Overrides[$ok]
            if ($null -eq $ov) {
                if ($effectiveMap.ContainsKey($okStr)) {
                    [void]$effectiveMap.Remove($okStr)
                }
            } else {
                $effectiveMap[$okStr] = [string]$ov
            }
        }
    }

    $nonSecretObj = [ordered]@{}
    foreach ($nk in $nonSecretKeys) {
        if ($effectiveMap.ContainsKey($nk) -and (-not [string]::IsNullOrWhiteSpace($effectiveMap[$nk]))) {
            $nonSecretObj[$nk] = Protect-SamAttLogText -Text $effectiveMap[$nk]
        } else {
            $nonSecretObj[$nk] = "<ABSENT>"
        }
    }

    $secretPresenceObj = [ordered]@{}
    foreach ($sk in $secretKeys) {
        if ($effectiveMap.ContainsKey($sk) -and (-not [string]::IsNullOrWhiteSpace($effectiveMap[$sk]))) {
            $secretPresenceObj[$sk] = "SET"
        } else {
            $secretPresenceObj[$sk] = "ABSENT"
        }
    }

    return [PSCustomObject]@{
        NonSecretValues = [PSCustomObject]$nonSecretObj
        SecretPresence  = [PSCustomObject]$secretPresenceObj
    }
}

function Write-SamAttGate7nEnvDiagnostics {
    param(
        [Parameter(Mandatory = $true)][string]$StageLabel,
        [hashtable]$Overrides = $null,
        [string]$Note = ""
    )
    $diag = Get-SamAttGate7nSanitizedEnvDiagnostics -Overrides $Overrides
    $parts = New-Object 'System.Collections.Generic.List[string]'
    foreach ($prop in $diag.NonSecretValues.PSObject.Properties) {
        [void]$parts.Add(("{0}={1}" -f $prop.Name, $prop.Value))
    }
    foreach ($sprop in $diag.SecretPresence.PSObject.Properties) {
        [void]$parts.Add(("{0}=[{1}]" -f $sprop.Name, $sprop.Value))
    }
    $noteSuffix = if (-not [string]::IsNullOrWhiteSpace($Note)) { " Note=" + (Protect-SamAttLogText -Text $Note) } else { "" }
    $msg = ("[GATE7N-ENV-DIAG] Stage={0} {1}{2}" -f $StageLabel, ($parts -join " "), $noteSuffix)
    Write-Host (Protect-SamAttLogText -Text $msg) -ForegroundColor DarkCyan
    return $diag
}

function Get-SamAttGate7nProcessEnvDigest {
    $monitored = Get-SamAttTestSandboxEnvVarNames
    $rawProc = [System.Environment]::GetEnvironmentVariables("Process")
    $map = New-Object 'System.Collections.Generic.Dictionary[string,string]' ([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($k in $rawProc.Keys) {
        $ks = [string]$k
        if (-not $map.ContainsKey($ks)) {
            $map[$ks] = [string]$rawProc[$k]
        }
    }
    $items = New-Object 'System.Collections.Generic.List[string]'
    foreach ($mn in ($monitored | Sort-Object)) {
        if ($map.ContainsKey($mn)) {
            $rawVal = $map[$mn]
            if ($mn -match '(?i)(SECRET|PASSWORD|TOKEN)') {
                $valSha = Get-SamAttGate7nBytesSha256Hex -Bytes ([System.Text.Encoding]::UTF8.GetBytes([string]$rawVal))
                [void]$items.Add(("{0}=SET:{1}" -f $mn, $valSha))
            } else {
                [void]$items.Add(("{0}=SET:{1}" -f $mn, $rawVal))
            }
        } else {
            [void]$items.Add(("{0}=ABSENT" -f $mn))
        }
    }
    return ($items -join "|")
}

function Initialize-SamAttGate7nIsolatedDatabase {
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [Parameter(Mandatory = $true)][string]$WorkspaceRoot,
        [Parameter(Mandatory = $true)][string]$SamAttRoot,
        [ValidateSet("007", "008")][string]$SchemaTarget = "008",
        [string]$DatabaseFileName = "",
        [string]$MigrationsDir = "",
        [switch]$SeedDefaultCatalog,
        [hashtable]$EnvironmentOverrides = $null,
        [string]$StageLabel = "Gate7n-InitDb"
    )
    if ([string]::IsNullOrWhiteSpace($NodeExe) -or (-not (Test-Path -LiteralPath $NodeExe -PathType Leaf))) {
        throw "GATE7N_FIXTURE_NODE_MISSING: NodeExe '$NodeExe' not found."
    }
    if ([string]::IsNullOrWhiteSpace($WorkspaceRoot) -or (-not (Test-Path -LiteralPath $WorkspaceRoot -PathType Container))) {
        throw "GATE7N_FIXTURE_WORKSPACE_MISSING: WorkspaceRoot '$WorkspaceRoot' not found."
    }

    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $resolvedWs = Resolve-SamAttCanonicalLongPath -Path $WorkspaceRoot
    $resolvedSamRoot = Resolve-SamAttCanonicalLongPath -Path $SamAttRoot
    $nodeTmpRoot = Resolve-SamAttCanonicalLongPath -Path (Get-SamAttNodeTempRoot -NodeExe $NodeExe)
    $tmpPrefix = $nodeTmpRoot.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    if (-not $resolvedSamRoot.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "GATE7N_FIXTURE_UNSAFE_ROOT: SamAttRoot '$resolvedSamRoot' must reside inside isolated os.tmpdir() '$nodeTmpRoot'."
    }

    $effDbFile = if (-not [string]::IsNullOrWhiteSpace($DatabaseFileName)) {
        $DatabaseFileName.Trim()
    } elseif ($SchemaTarget -eq "007") {
        "pending007.sqlite"
    } else {
        "dry7n.sqlite"
    }

    $managedVars = Get-SamAttTestSandboxEnvVarNames
    $parentSnap = Save-SamAttProcessEnvSnapshot -Names $managedVars
    $preDigest = Get-SamAttGate7nProcessEnvDigest
    $dbCreatedHere = $false

    try {
        $cfgDir = Join-Path $resolvedSamRoot "Config"
        $dataDir = Join-Path $resolvedSamRoot "Data"
        New-Item -ItemType Directory -Path $cfgDir, $dataDir -Force | Out-Null

        $sqliteWinPath = Resolve-SamAttCanonicalLongPath -Path (Join-Path $dataDir $effDbFile)
        $sqlitePosixPath = $sqliteWinPath.Replace('\', '/')
        $envFilePath = Resolve-SamAttCanonicalLongPath -Path (Join-Path $cfgDir ".env")
        $tsxLoaderPath = Resolve-SamAttCanonicalLongPath -Path (Join-Path $resolvedWs "node_modules\tsx\dist\loader.mjs")
        $tsxLoaderUri = ConvertTo-SamAttNodeFileUri -Path $tsxLoaderPath
        $repoMigDir = Resolve-SamAttCanonicalLongPath -Path (Join-Path $resolvedWs "database\migrations")

        if (Test-Path -LiteralPath $sqliteWinPath -PathType Leaf) {
            Remove-Item -LiteralPath $sqliteWinPath -Force
        }

        $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        try {
            $jwtBytes = New-Object byte[] 32
            $rng.GetBytes($jwtBytes)
            $ephemeralJwt = ([System.BitConverter]::ToString($jwtBytes)).Replace("-", "").ToLowerInvariant()
        } finally {
            $rng.Dispose()
        }

        $envBody = @(
            "NODE_ENV=development",
            "SAM_ATT_DB_ENGINE=sqlite_sandbox",
            "SAM_ATT_DATA_MODE=REAL",
            "SAM_ATT_SQLITE_PATH=$sqlitePosixPath",
            "JWT_SECRET=$ephemeralJwt"
        ) -join "`r`n"
        [System.IO.File]::WriteAllText($envFilePath, ($envBody + "`r`n"), $utf8NoBom)

        $allRepoMigFiles = @(Get-ChildItem -LiteralPath $repoMigDir -File | Where-Object { $_.Extension -ieq ".sql" } | Sort-Object Name)
        if ($allRepoMigFiles.Count -eq 0) {
            throw "GATE7N_FIXTURE_NO_MIGRATIONS: No .sql migrations found in '$repoMigDir'."
        }

        $applyMigDir = $repoMigDir
        $approvedMigList = @($allRepoMigFiles | ForEach-Object { $_.Name })
        $expectedAppliedVers = @("001", "002", "003", "004", "005", "006", "007", "008")
        $expectedPendingAgainstRepo = @()

        if ($SchemaTarget -eq "007") {
            $applyMigDir = if (-not [string]::IsNullOrWhiteSpace($MigrationsDir)) {
                Resolve-SamAttCanonicalLongPath -Path $MigrationsDir
            } else {
                Resolve-SamAttCanonicalLongPath -Path (Join-Path $resolvedSamRoot "_mig_001_007")
            }
            if (Test-Path -LiteralPath $applyMigDir) {
                Remove-Item -LiteralPath $applyMigDir -Recurse -Force
            }
            New-Item -ItemType Directory -Path $applyMigDir -Force | Out-Null
            $mig007Files = @($allRepoMigFiles | Where-Object { -not $_.Name.StartsWith("008_") } | Sort-Object Name)
            foreach ($mf07 in $mig007Files) {
                Copy-Item -LiteralPath $mf07.FullName -Destination (Join-Path $applyMigDir $mf07.Name) -Force
            }
            $approvedMigList = @($mig007Files | ForEach-Object { $_.Name })
            $expectedAppliedVers = @("001", "002", "003", "004", "005", "006", "007")
            $expectedPendingAgainstRepo = @("008_department_shift_submissions.sql")
        } elseif (-not [string]::IsNullOrWhiteSpace($MigrationsDir)) {
            $applyMigDir = Resolve-SamAttCanonicalLongPath -Path $MigrationsDir
        }

        $childEnv = @{
            NODE_ENV               = "test"
            SAM_ATT_DB_ENGINE      = "sqlite_sandbox"
            SAM_ATT_DATA_MODE      = "REAL"
            SAM_ATT_SQLITE_PATH    = $sqlitePosixPath
            SAM_ATT_ENV_PATH       = $envFilePath
            SAM_ATT_TEST_ISOLATION = "true"
            JWT_SECRET             = $ephemeralJwt
        }
        if ($null -ne $EnvironmentOverrides) {
            foreach ($ovKey in $EnvironmentOverrides.Keys) {
                $ovkStr = ([string]$ovKey).Trim()
                if ([string]::IsNullOrWhiteSpace($ovkStr)) { continue }
                $childEnv[$ovkStr] = $EnvironmentOverrides[$ovKey]
            }
        }

        [void](Write-SamAttGate7nEnvDiagnostics -StageLabel ("$StageLabel-Parent") -Note ("SchemaTarget=" + $SchemaTarget))
        [void](Write-SamAttGate7nEnvDiagnostics -StageLabel ("$StageLabel-ChildIsolated") -Overrides $childEnv -Note ("EnvPath=" + $envFilePath))

        $approvedCsv = ($approvedMigList -join ",")
        $cliMigPath = Resolve-SamAttCanonicalLongPath -Path (Join-Path $resolvedWs "backend\src\database\cli-migrate.ts")
        $cliPrePath = Resolve-SamAttCanonicalLongPath -Path (Join-Path $resolvedWs "backend\src\database\cli-preflight.ts")

        $migArgs = New-Object 'System.Collections.Generic.List[string]'
        [void]$migArgs.Add("--import")
        [void]$migArgs.Add($tsxLoaderUri)
        [void]$migArgs.Add($cliMigPath)
        [void]$migArgs.Add(("--migrations-dir=" + $applyMigDir))
        [void]$migArgs.Add(("--approved-migrations=" + $approvedCsv))
        if (-not $SeedDefaultCatalog) {
            [void]$migArgs.Add("--no-seed")
        }
        [void]$migArgs.Add("--json")

        $seedRes = Invoke-SamAttNativeCommand `
            -Executable $NodeExe `
            -Arguments ($migArgs.ToArray()) `
            -WorkingDirectory $resolvedWs `
            -IsolateSamAttEnvironment `
            -EnvironmentOverrides $childEnv `
            -FailureCode ("GATE7N_ISOLATED_SEED_" + $SchemaTarget + "_FAILED")
        $global:LASTEXITCODE = 0
        $dbCreatedHere = $true

        $seedJson = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $seedRes -RequireObject -ThrowOnNonZeroExit -Context ("Gate7nFixture-Seed-" + $StageLabel) -FailureCode "GATE7N_SEED_JSON"
        if ($null -eq $seedJson -or $seedJson.ok -ne $true) {
            throw ("GATE7N_SEED_POSTCHECK_FAILED ({0}): cli-migrate JSON did not report ok=true. StdOut={1} StdErr={2}" -f $StageLabel, $seedRes.SafeOut, $seedRes.SafeErr)
        }

        if (-not (Test-Path -LiteralPath $sqliteWinPath -PathType Leaf)) {
            throw "GATE7N_SEED_POSTCHECK_FAILED ($StageLabel): Expected SQLite database file '$sqliteWinPath' does not exist after migration."
        }

        # Post-seed verification against FULL repository migrations directory to assert exact schema target
        $verifyRes = Invoke-SamAttNativeCommand `
            -Executable $NodeExe `
            -Arguments @("--import", $tsxLoaderUri, $cliMigPath, "--check-only", ("--migrations-dir=" + $repoMigDir), "--json") `
            -WorkingDirectory $resolvedWs `
            -IsolateSamAttEnvironment `
            -EnvironmentOverrides $childEnv `
            -FailureCode ("GATE7N_POSTSEED_CHECK_" + $SchemaTarget + "_FAILED")
        $global:LASTEXITCODE = 0
        $verifyObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $verifyRes -RequireObject -ThrowOnNonZeroExit -Context ("Gate7nFixture-PostSeedCheck-" + $StageLabel) -FailureCode "GATE7N_POSTSEED_JSON"

        $effEngine = [string]$verifyObj.effectiveDatabase.engine
        $effSqlite = [string]$verifyObj.effectiveDatabase.sqlitePath
        if ($effEngine -ne "sqlite_sandbox") {
            throw "GATE7N_POSTCHECK_WRONG_ENGINE ($StageLabel): Expected effective engine 'sqlite_sandbox', got '$effEngine'."
        }
        $resolvedEffSqlite = Resolve-SamAttCanonicalLongPath -Path $effSqlite
        if (-not [string]::Equals($resolvedEffSqlite, $sqliteWinPath, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "GATE7N_POSTCHECK_PATH_MISMATCH ($StageLabel): Effective sqlitePath '$resolvedEffSqlite' != expected '$sqliteWinPath'."
        }

        $actualVers = @($verifyObj.appliedVersions | ForEach-Object { [string]$_ })
        $actualPending = @($verifyObj.pendingFiles | ForEach-Object { [string]$_ })
        $mismatchesCount = @($verifyObj.checksumMismatches).Count
        if ($mismatchesCount -ne 0) {
            throw "GATE7N_POSTCHECK_CHECKSUM ($StageLabel): Unexpected migration checksum mismatch count=$mismatchesCount."
        }
        foreach ($expV in $expectedAppliedVers) {
            if (-not ($actualVers -contains $expV)) {
                throw "GATE7N_POSTCHECK_SCHEMA ($StageLabel): Missing expected applied version '$expV' (actual=[$($actualVers -join ',')])."
            }
        }
        if ($SchemaTarget -eq "007") {
            if ($actualVers -contains "008") {
                throw "GATE7N_POSTCHECK_SCHEMA_007 ($StageLabel): Schema 007 fixture must NOT have migration 008 applied."
            }
            if (($actualPending.Count -ne 1) -or ($actualPending[0] -ne "008_department_shift_submissions.sql")) {
                throw ("GATE7N_POSTCHECK_PENDING_007 ($StageLabel): Expected pending=['008_department_shift_submissions.sql'], got [$($actualPending -join ', ')].")
            }
        } else {
            if ($actualPending.Count -ne 0) {
                throw ("GATE7N_POSTCHECK_PENDING_008 ($StageLabel): Expected 0 pending migrations for schema 008, got [$($actualPending -join ', ')].")
            }
            $preRes = Invoke-SamAttNativeCommand `
                -Executable $NodeExe `
                -Arguments @("--import", $tsxLoaderUri, $cliPrePath, "--json") `
                -WorkingDirectory $resolvedWs `
                -IsolateSamAttEnvironment `
                -EnvironmentOverrides $childEnv `
                -FailureCode "GATE7N_POSTSEED_PREFLIGHT_008_FAILED"
            $global:LASTEXITCODE = 0
            $preObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $preRes -RequireObject -ThrowOnNonZeroExit -Context ("Gate7nFixture-PostSeedPreflight-" + $StageLabel) -FailureCode "GATE7N_POSTSEED_PREFLIGHT_JSON"
            if ($null -eq $preObj -or $preObj.ok -ne $true -or @($preObj.pendingMigrations).Count -ne 0 -or [int]$preObj.existingTablesCount -lt 5) {
                throw ("GATE7N_POSTCHECK_PREFLIGHT_008 ($StageLabel): Read-only preflight failed after 008 seed: ok=$($preObj.ok), pending=$($preObj.pendingMigrations), tables=$($preObj.existingTablesCount)")
            }
        }

        return [PSCustomObject]@{
            Ok                = $true
            SamAttRoot        = $resolvedSamRoot
            EnvFilePath       = $envFilePath
            SqlitePathWin     = $sqliteWinPath
            SqlitePathPosix   = $sqlitePosixPath
            MigrationsDir     = $applyMigDir
            SchemaTarget      = $SchemaTarget
            AppliedVersions   = $actualVers
            PendingMigrations = $actualPending
            EffectiveDatabase = $verifyObj.effectiveDatabase
            EffectiveEnv      = $verifyObj.effectiveEnvironment
            SqliteSha256      = (Get-FileHash -LiteralPath $sqliteWinPath -Algorithm SHA256).Hash.ToLowerInvariant()
        }
    } catch {
        if ($dbCreatedHere -and (-not [string]::IsNullOrWhiteSpace($sqliteWinPath)) -and (Test-Path -LiteralPath $sqliteWinPath -PathType Leaf)) {
            Remove-Item -LiteralPath $sqliteWinPath -Force -ErrorAction SilentlyContinue
        }
        throw
    } finally {
        Restore-SamAttProcessEnvSnapshot -Snapshot $parentSnap
        $postDigest = Get-SamAttGate7nProcessEnvDigest
        if ($postDigest -ne $preDigest) {
            throw "GATE7N_PARENT_ENV_MUTATED ($StageLabel): Parent PowerShell process environment changed during isolated fixture execution!"
        }
    }
}

function Invoke-SamAttGate7nIsolatedNodeDbCheck {
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [Parameter(Mandatory = $true)][string]$PackageRoot,
        [Parameter(Mandatory = $true)][string]$EnvFilePath,
        [string]$ExpectedSqlitePath = "",
        [string]$StageLabel = "Gate7n-ExtractedNodeCheck"
    )
    $resolvedPkg = Resolve-SamAttCanonicalLongPath -Path $PackageRoot
    $resolvedEnv = Resolve-SamAttCanonicalLongPath -Path $EnvFilePath
    $tsxLoaderUri = ConvertTo-SamAttNodeFileUri -Path (Join-Path $resolvedPkg "node_modules\tsx\dist\loader.mjs")
    $migCliPath = Resolve-SamAttCanonicalLongPath -Path (Join-Path $resolvedPkg "backend\src\database\cli-migrate.ts")
    $preCliPath = Resolve-SamAttCanonicalLongPath -Path (Join-Path $resolvedPkg "backend\src\database\cli-preflight.ts")

    $managedVars = Get-SamAttTestSandboxEnvVarNames
    $parentSnap = Save-SamAttProcessEnvSnapshot -Names $managedVars
    $preDigest = Get-SamAttGate7nProcessEnvDigest

    $childEnv = @{
        NODE_ENV               = "test"
        SAM_ATT_ENV_PATH       = $resolvedEnv
        SAM_ATT_TEST_ISOLATION = "true"
    }
    try {
        [void](Write-SamAttGate7nEnvDiagnostics -StageLabel $StageLabel -Overrides $childEnv -Note ("PackageRoot=" + $resolvedPkg))

        $migRes = Invoke-SamAttNativeCommand `
            -Executable $NodeExe `
            -Arguments @("--import", $tsxLoaderUri, $migCliPath, "--check-only", "--json") `
            -WorkingDirectory $resolvedPkg `
            -IsolateSamAttEnvironment `
            -EnvironmentOverrides $childEnv `
            -FailureCode "GATE7N_EXTRACTED_MIG_CHECK_FAILED"
        $global:LASTEXITCODE = 0
        $migObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $migRes -RequireObject -ThrowOnNonZeroExit -Context ("Gate7nFixture-ExtractedMig-" + $StageLabel) -FailureCode "GATE7N_EXTRACTED_MIG_JSON"

        if (-not [string]::IsNullOrWhiteSpace($ExpectedSqlitePath)) {
            $expectedCan = Resolve-SamAttCanonicalLongPath -Path $ExpectedSqlitePath
            $actualCan = Resolve-SamAttCanonicalLongPath -Path ([string]$migObj.effectiveDatabase.sqlitePath)
            if (-not [string]::Equals($actualCan, $expectedCan, [System.StringComparison]::OrdinalIgnoreCase)) {
                throw "GATE7N_EXTRACTED_SQLITE_MISMATCH ($StageLabel): Expected '$expectedCan', got '$actualCan'."
            }
        }

        $preRes = Invoke-SamAttNativeCommand `
            -Executable $NodeExe `
            -Arguments @("--import", $tsxLoaderUri, $preCliPath, "--json") `
            -WorkingDirectory $resolvedPkg `
            -IsolateSamAttEnvironment `
            -EnvironmentOverrides $childEnv `
            -FailureCode "GATE7N_EXTRACTED_PREFLIGHT_FAILED"
        $global:LASTEXITCODE = 0
        $preObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $preRes -RequireObject -ThrowOnNonZeroExit -Context ("Gate7nFixture-ExtractedPreflight-" + $StageLabel) -FailureCode "GATE7N_EXTRACTED_PREFLIGHT_JSON"

        return [PSCustomObject]@{
            ExitCodeMig   = $migRes.ExitCode
            MigrateCheck  = $migObj
            ExitCodePre   = $preRes.ExitCode
            Preflight     = $preObj
        }
    } finally {
        Restore-SamAttProcessEnvSnapshot -Snapshot $parentSnap
        $postDigest = Get-SamAttGate7nProcessEnvDigest
        if ($postDigest -ne $preDigest) {
            throw "GATE7N_PARENT_ENV_MUTATED ($StageLabel): Parent PowerShell process environment mutated during extracted DB check!"
        }
    }
}


