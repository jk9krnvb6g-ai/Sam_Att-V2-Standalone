<#
.SYNOPSIS
    Sam_Att V2 Standalone - Shared Deterministic Gate 7n Authentic Provenance & Git Ancestry Fixture Helper (V1.0.8)
.DESCRIPTION
    Provides shared, deterministic, offline-safe fixture builders for BOTH
    scripts/Test_Gate7n_Targeted_CI.ps1 and scripts/Test_Windows_Upgrade_CI.ps1 so
    release provenance, approved-releases policy, archive-bound provenance sidecars,
    canonical installed release-manifest.json, real isolated Git commit ancestry graphs,
    and authentic HMAC-signed BoundForwardAncestryProof objects never drift between harnesses.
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

function New-SamAttGate7nLightNegZipFixture {
    param(
        [Parameter(Mandatory = $true)][string]$NegMatDir,
        [Parameter(Mandatory = $true)][string]$WorkspaceRoot,
        [Parameter(Mandatory = $true)][string]$CaseName,
        [Parameter(Mandatory = $true)][string]$CommitSha,
        [scriptblock]$PreManifestMutator = $null,
        [scriptblock]$PostManifestMutator = $null,
        [string]$ReleaseId = "rel-neg-7n",
        [string]$Version = "2.1.19"
    )
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $normCommit = $CommitSha.Trim().ToLowerInvariant()
    $nowIso = (Get-Date).ToUniversalTime().ToString("o")
    $provTag = "github-actions:windows-latest:" + $normCommit

    $dirN = Join-Path $NegMatDir ("pkg_" + $CaseName)
    if (Test-Path -LiteralPath $dirN) {
        Remove-Item -LiteralPath $dirN -Recurse -Force
    }
    New-Item -ItemType Directory -Path (Join-Path $dirN "dist\assets"), (Join-Path $dirN "database\migrations"), (Join-Path $dirN "Config") -Force | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $dirN "package.json"), ('{"name":"sam-att-v2-standalone","version":"' + $Version + '"}'), $utf8NoBom)
    [System.IO.File]::WriteAllText((Join-Path $dirN "server.ts"), 'export const ok = true;', $utf8NoBom)
    $bpJson = (([ordered]@{
        schemaVersion   = 1
        repository      = "jk9krnvb6g-ai/Sam_Att-V2-Standalone"
        branch          = "main"
        commitSha       = $normCommit
        sourceCommitSha = $normCommit
        provenance      = $provTag
        generatedAtUtc  = $nowIso
    } | ConvertTo-Json -Depth 4) + "`n")
    [System.IO.File]::WriteAllText((Join-Path $dirN "build-provenance.json"), $bpJson, $utf8NoBom)
    $rmJson = (([ordered]@{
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
    [System.IO.File]::WriteAllText((Join-Path $dirN "release-manifest.json"), $rmJson, $utf8NoBom)
    [System.IO.File]::WriteAllText((Join-Path $dirN "dist\index.html"), '<!doctype html><html><body><script type="module" src="./assets/app.js"></script></body></html>', $utf8NoBom)
    [System.IO.File]::WriteAllText((Join-Path $dirN "dist\assets\app.js"), 'console.log("ok");', $utf8NoBom)
    Copy-Item -LiteralPath (Join-Path $WorkspaceRoot "database\migrations\008_department_shift_submissions.sql") -Destination (Join-Path $dirN "database\migrations\008_department_shift_submissions.sql") -Force

    if ($null -ne $PreManifestMutator) {
        & $PreManifestMutator $dirN
    }

    $mN = [ordered]@{}
    foreach ($fN in @(Get-ChildItem -LiteralPath $dirN -Recurse -File | Sort-Object FullName)) {
        $rN = Get-SamAttCanonicalRelativePath -BaseDir $dirN -FullPath $fN.FullName -FailureCode "GATE7N_NEG_REL"
        $mN[$rN] = (Get-FileHash -LiteralPath $fN.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    [System.IO.File]::WriteAllText((Join-Path $dirN "file-integrity-manifest.json"), (([ordered]@{ schemaVersion = 1; algorithm = "SHA-256"; fileCount = $mN.Count; files = $mN } | ConvertTo-Json -Depth 4) + "`n"), $utf8NoBom)

    if ($null -ne $PostManifestMutator) {
        & $PostManifestMutator $dirN
    }

    $zipN = Join-Path $NegMatDir ($CaseName + ".zip")
    if (Test-Path -LiteralPath $zipN) {
        Remove-Item -LiteralPath $zipN -Force
    }
    [System.IO.Compression.ZipFile]::CreateFromDirectory($dirN, $zipN)
    $zipSha = (Get-FileHash -LiteralPath $zipN -Algorithm SHA256).Hash.ToLowerInvariant()
    $polN = Join-Path $NegMatDir ($CaseName + "_policy.json")
    [void](Write-SamAttGate7nApprovedReleasesPolicy -OutPolicyPath $polN -ReleaseId $ReleaseId -CommitSha $normCommit -ArtifactSha256 $zipSha -Version $Version)
    return [PSCustomObject]@{ ZipPath = $zipN; ZipSha256 = $zipSha; PolicyPath = $polN }
}

