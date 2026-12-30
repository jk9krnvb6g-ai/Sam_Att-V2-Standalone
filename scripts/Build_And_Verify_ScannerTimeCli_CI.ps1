<#
.SYNOPSIS
    Authoritative CI Build, Manifest Generation & Byte-Exact Verification Contract for ScannerTimeCli (.NET 10 win-x86).
.DESCRIPTION
    Single source of truth used by both full release CI (.github/workflows/ci.yml), parallel CI V2.0,
    and targeted acceptance (.github/workflows/targeted-live-acceptance.yml).
    Never overwrites stale provenance artificially; builds from actual .NET 10 win-x86 source or
    fails fast in -PreflightOnly mode on commit/role/hash mismatch.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$WorkspaceRoot,
    [string]$CommitSha = "",
    [ValidateSet("CI_AUTHORITATIVE_RELEASE_ARTIFACT", "DEVELOPMENT_FALLBACK_ONLY")]
    [string]$ArtifactRole = "CI_AUTHORITATIVE_RELEASE_ARTIFACT",
    [string]$AuthoritativeTempDir = "",
    [switch]$EnsureX86Runtime,
    [switch]$PreflightOnly,
    [switch]$SkipGitCleanCheck
)

$ErrorActionPreference = "Stop"

$resolvedWorkspace = [System.IO.Path]::GetFullPath($WorkspaceRoot).TrimEnd('\', '/')
if (-not (Test-Path -LiteralPath $resolvedWorkspace -PathType Container)) {
    throw "SCANNER_BUILD_WORKSPACE_MISSING: WorkspaceRoot '$resolvedWorkspace' not found."
}

$bootstrapPath = Join-Path $resolvedWorkspace "scripts\BootstrapRuntime.ps1"
if (-not (Test-Path -LiteralPath $bootstrapPath -PathType Leaf)) {
    throw "SCANNER_BUILD_BOOTSTRAP_MISSING: Missing '$bootstrapPath'."
}
. $bootstrapPath

Push-Location -LiteralPath $resolvedWorkspace
try {
    # 1. Verify preserved ScannerSyncCli.exe SHA-256 unchanged
    $expectedSyncCliHash = "40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2"
    $syncCliPath = Join-Path $resolvedWorkspace "ScannerReader\ScannerSyncCli.exe"
    if (-not (Test-Path -LiteralPath $syncCliPath -PathType Leaf)) {
        throw "SCANNER_SYNC_CLI_MISSING: $syncCliPath"
    }
    $actualSyncCliHash = (Get-FileHash -LiteralPath $syncCliPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualSyncCliHash -ne $expectedSyncCliHash) {
        throw "SCANNER_SYNC_CLI_MODIFIED: ScannerReader\ScannerSyncCli.exe SHA-256 mismatch! Expected $expectedSyncCliHash, got $actualSyncCliHash"
    }
    Write-Host "[PASS] ScannerReader\ScannerSyncCli.exe SHA-256 verified unchanged: $actualSyncCliHash" -ForegroundColor Green

    # 2. Resolve authoritative 40-hex commit SHA
    $actualCommitSha = ""
    if (-not [string]::IsNullOrWhiteSpace($CommitSha) -and $CommitSha.Trim() -match '^[0-9a-fA-F]{40}$') {
        $actualCommitSha = $CommitSha.Trim().ToLowerInvariant()
    } elseif (-not [string]::IsNullOrWhiteSpace($env:GITHUB_SHA) -and $env:GITHUB_SHA.Trim() -match '^[0-9a-fA-F]{40}$') {
        $actualCommitSha = $env:GITHUB_SHA.Trim().ToLowerInvariant()
    } else {
        $actualCommitSha = ((git rev-parse HEAD) | Out-String).Trim().ToLowerInvariant()
        if ($LASTEXITCODE -ne 0 -or $actualCommitSha -notmatch '^[0-9a-f0-9]{40}$') {
            throw "SCANNER_BUILD_COMMIT_SHA_UNRESOLVED: Unable to resolve 40-hex commit SHA."
        }
    }
    Write-Host "Authoritative CI Source Commit SHA: $actualCommitSha" -ForegroundColor Cyan

    # PreflightOnly fast-fail mode: verify committed/staged ScannerReader\ScannerTimeCli.manifest.json matches commit & hashes
    if ($PreflightOnly) {
        $requireAuth = ($ArtifactRole -eq "CI_AUTHORITATIVE_RELEASE_ARTIFACT")
        Assert-SamAttScannerTimeCliIntegrity `
            -RootDir $resolvedWorkspace `
            -FailureCode "SCANNER_MANIFEST_MISMATCH" `
            -ReleaseCapability "SCANNER_TIME_CAPABLE" `
            -ExpectedCommitSha $actualCommitSha `
            -RequireAuthoritativeRole:$requireAuth
        Write-Host "[PASS] ScannerTimeCli manifest preflight verified byte-exact for commit $actualCommitSha." -ForegroundColor Green
        return
    }

    # 3. Verify 32-bit .NET 10 x86 runtime at C:\Program Files (x86)\dotnet
    $x86DotnetDir = "C:\Program Files (x86)\dotnet"
    $x86DotnetExe = Join-Path $x86DotnetDir "dotnet.exe"
    if ($EnsureX86Runtime) {
        $hasNet10X86 = $false
        if (Test-Path -LiteralPath $x86DotnetExe -PathType Leaf) {
            $runtimesOut = (& $x86DotnetExe --list-runtimes 2>&1) | Out-String
            if ($LASTEXITCODE -eq 0 -and $runtimesOut -match 'Microsoft\.NETCore\.App\s+10\.') {
                $hasNet10X86 = $true
            }
        }
        if (-not $hasNet10X86) {
            Write-Host "Installing 32-bit .NET 10 x86 runtime into $x86DotnetDir..." -ForegroundColor Cyan
            New-Item -ItemType Directory -Path $x86DotnetDir -Force | Out-Null
            $installScript = Join-Path $env:TEMP "dotnet-install-x86.ps1"
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            Invoke-WebRequest -Uri "https://dot.net/v1/dotnet-install.ps1" -OutFile $installScript -UseBasicParsing
            & $installScript -Channel "10.0" -Runtime "dotnet" -Architecture "x86" -InstallDir $x86DotnetDir
            if ($LASTEXITCODE -ne 0) {
                throw "Failed to install 32-bit .NET 10 x86 runtime via dotnet-install.ps1 (exit $LASTEXITCODE)"
            }
        }
        if (-not (Test-Path -LiteralPath $x86DotnetExe -PathType Leaf)) {
            throw "DOTNET_X86_RUNTIME_MISSING: $x86DotnetExe not found after setup."
        }
        $x86HostBytes = [System.IO.File]::ReadAllBytes($x86DotnetExe)
        $x86PeOffset = [System.BitConverter]::ToInt32($x86HostBytes, 0x3C)
        $x86Machine = [System.BitConverter]::ToUInt16($x86HostBytes, $x86PeOffset + 4)
        if ($x86Machine -ne 0x014C) {
            throw ("DOTNET_X86_ARCH_MISMATCH: {0} must be 32-bit x86 (0x014c), got 0x{1:X4}" -f $x86DotnetExe, $x86Machine)
        }
        $finalRuntimes = (& $x86DotnetExe --list-runtimes 2>&1) | Out-String
        if ($LASTEXITCODE -ne 0) {
            throw "DOTNET_X86_LIST_RUNTIMES_FAILED: $x86DotnetExe --list-runtimes exited with code $LASTEXITCODE"
        }
        Write-Host "Verified 32-bit .NET x86 host ($x86DotnetExe, PE=0x014c) runtimes:`n$finalRuntimes" -ForegroundColor Green
        if ($finalRuntimes -notmatch 'Microsoft\.NETCore\.App\s+10\.') {
            throw "DOTNET_X86_NET10_MISSING: Microsoft.NETCore.App 10.x not listed by $x86DotnetExe"
        }
    }

    if (-not $SkipGitCleanCheck) {
        $preBuildDirtyGit = @(git status --porcelain)
        if ($LASTEXITCODE -ne 0) {
            throw "GIT_STATUS_FAILED: git status --porcelain before ScannerTimeCli build exited with code $LASTEXITCODE"
        }
        if ($preBuildDirtyGit.Count -gt 0) {
            throw "SCANNER_TIME_PRE_BUILD_DIRTY_WORKING_TREE: Git working tree was already dirty before ScannerTimeCli build: $($preBuildDirtyGit -join ', ')"
        }
        Write-Host "[PASS] Git working tree verified 100% clean immediately before ScannerTimeCli build." -ForegroundColor Green
    }

    $tempDotnetDir = if (-not [string]::IsNullOrWhiteSpace($AuthoritativeTempDir)) {
        [System.IO.Path]::GetFullPath($AuthoritativeTempDir)
    } else {
        Join-Path $env:TEMP "sam_att_scannertimecli_ci_authoritative"
    }
    if (Test-Path -LiteralPath $tempDotnetDir) {
        Remove-Item -LiteralPath $tempDotnetDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    $tempObjDir = Join-Path $tempDotnetDir "obj\"
    $tempBinDir = Join-Path $tempDotnetDir "bin\"
    $tempPubDir = Join-Path $tempDotnetDir "publish"
    $tempCanonicalDir = Join-Path $tempDotnetDir "canonical"
    $ciProvenancePath = Join-Path $tempDotnetDir "build-provenance.json"
    New-Item -ItemType Directory -Path $tempObjDir, $tempBinDir, $tempPubDir, $tempCanonicalDir -Force | Out-Null

    # 4. Authoritative CI Build of ScannerTimeCli.csproj (.NET 10 win-x86) ONCE in isolated temp workspace
    & dotnet publish (Join-Path $resolvedWorkspace "ScannerTimeCli\ScannerTimeCli.csproj") -c Release -r win-x86 --self-contained false -p:BaseIntermediateOutputPath="$tempObjDir" -p:BaseOutputPath="$tempBinDir" -o "$tempPubDir"
    if ($LASTEXITCODE -ne 0) {
        throw "dotnet publish ScannerTimeCli.csproj failed with exit code $LASTEXITCODE"
    }

    # 5. Prepare Canonical Artifacts (UTF-8 No BOM + LF for JSON, untouched PE binaries) & Generate Authoritative Manifest
    $genScriptPath = Join-Path $resolvedWorkspace "scripts\Generate_ScannerTimeCli_Manifest.ps1"
    & $genScriptPath `
        -RepoRoot $resolvedWorkspace `
        -CiBuildOutputDir $tempPubDir `
        -CanonicalArtifactDir $tempCanonicalDir `
        -BuildProvenanceOutputPath $ciProvenancePath `
        -SourceCommitSha $actualCommitSha `
        -ArtifactRole $ArtifactRole
    if ($LASTEXITCODE -ne 0) {
        throw "Generate_ScannerTimeCli_Manifest.ps1 failed with exit code $LASTEXITCODE"
    }

    # 6. Verify byte-exact manifest integrity, commit provenance, role & zero CRLF mutation on ScannerReader\ScannerTimeCli.*
    $manifestPath = Join-Path $resolvedWorkspace "ScannerReader\ScannerTimeCli.manifest.json"
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        throw "SCANNER_TIME_MANIFEST_MISSING: Missing $manifestPath"
    }
    $requireAuthRole = ($ArtifactRole -eq "CI_AUTHORITATIVE_RELEASE_ARTIFACT")
    Assert-SamAttScannerTimeCliIntegrity `
        -RootDir $resolvedWorkspace `
        -FailureCode "SCANNER_MANIFEST_MISMATCH" `
        -ReleaseCapability "SCANNER_TIME_CAPABLE" `
        -ExpectedCommitSha $actualCommitSha `
        -RequireAuthoritativeRole:$requireAuthRole

    $rawManifestBytes = [System.IO.File]::ReadAllBytes($manifestPath)
    if ($rawManifestBytes.Length -ge 3 -and $rawManifestBytes[0] -eq 0xEF -and $rawManifestBytes[1] -eq 0xBB -and $rawManifestBytes[2] -eq 0xBF) {
        throw "SCANNER_TIME_MANIFEST_BOM_DETECTED: ScannerTimeCli.manifest.json must be UTF-8 without BOM!"
    }
    if ($rawManifestBytes -contains 13) {
        throw "SCANNER_TIME_MANIFEST_CRLF_DETECTED: ScannerTimeCli.manifest.json contains CR (0x0D) bytes on Windows checkout; canonical LF required!"
    }
    Write-Host "[PASS] All ScannerReader\ScannerTimeCli.* artifacts verified byte-exact against authoritative ScannerTimeCli.manifest.json (zero CRLF mutation)." -ForegroundColor Green

    # 7. Verify 100% byte-for-byte correspondence between Canonical Artifact Directory and ScannerReader\
    foreach ($peBin in @("ScannerTimeCli.exe", "ScannerTimeCli.dll")) {
        $rawBinSha = (Get-FileHash -LiteralPath (Join-Path $tempPubDir $peBin) -Algorithm SHA256).Hash.ToLowerInvariant()
        $canBinSha = (Get-FileHash -LiteralPath (Join-Path $tempCanonicalDir $peBin) -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($rawBinSha -ne $canBinSha) {
            throw "SCANNER_TIME_BINARY_MUTATED: Canonical binary $peBin ($canBinSha) differs from raw publish binary ($rawBinSha)"
        }
    }
    foreach ($artifact in @("ScannerTimeCli.exe", "ScannerTimeCli.dll", "ScannerTimeCli.deps.json", "ScannerTimeCli.runtimeconfig.json", "ScannerTimeCli.manifest.json")) {
        $canonicalFile = Join-Path $tempCanonicalDir $artifact
        if (-not (Test-Path -LiteralPath $canonicalFile -PathType Leaf)) {
            throw "Missing canonical ScannerTimeCli artifact: $canonicalFile"
        }
        $deployedFile = Join-Path $resolvedWorkspace ("ScannerReader\" + $artifact)
        $canonicalLen = (Get-Item -LiteralPath $canonicalFile -Force).Length
        $deployedLen = (Get-Item -LiteralPath $deployedFile -Force).Length
        $canonicalSha = (Get-FileHash -LiteralPath $canonicalFile -Algorithm SHA256).Hash.ToLowerInvariant()
        $deployedSha = (Get-FileHash -LiteralPath $deployedFile -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($canonicalLen -ne $deployedLen -or $canonicalSha -ne $deployedSha) {
            throw "SCANNER_TIME_CI_BUILD_MISMATCH: Canonical CI artifact $artifact (size=$canonicalLen, sha256=$canonicalSha) does not match ScannerReader\$artifact (size=$deployedLen, sha256=$deployedSha)"
        }
    }
    Write-Host "[PASS] Canonical CI artifacts match ScannerReader\ScannerTimeCli.* 100% byte-for-byte." -ForegroundColor Green

    # 8. Verify 32-bit x86 PE header (0x014C) across all native and managed scanner binaries
    foreach ($peTarget in @(
        (Join-Path $tempPubDir "ScannerTimeCli.exe"),
        (Join-Path $tempPubDir "ScannerTimeCli.dll"),
        (Join-Path $resolvedWorkspace "ScannerReader\ScannerTimeCli.exe"),
        (Join-Path $resolvedWorkspace "ScannerReader\ScannerTimeCli.dll"),
        (Join-Path $resolvedWorkspace "ScannerReader\ScannerSyncCli.exe"),
        (Join-Path $resolvedWorkspace "ScannerReader\FK623Attend.dll")
    )) {
        $bytes = [System.IO.File]::ReadAllBytes($peTarget)
        $peOffset = [System.BitConverter]::ToInt32($bytes, 0x3C)
        $machine = [System.BitConverter]::ToUInt16($bytes, $peOffset + 4)
        if ($machine -ne 0x014C) {
            throw ("PE_ARCH_MISMATCH: {0} must be 32-bit x86 (0x014c), got 0x{1:X4}" -f $peTarget, $machine)
        }
    }

    # 9. Execute 32-bit x86 native smoke tests (--version, --help, --smoke-test)
    $env:DOTNET_ROOT_X86 = "C:\Program Files (x86)\dotnet"
    ${env:DOTNET_ROOT(x86)} = "C:\Program Files (x86)\dotnet"
    $scannerTimeExePath = Join-Path $resolvedWorkspace "ScannerReader\ScannerTimeCli.exe"
    foreach ($smokeFlag in @("--version", "--help", "--smoke-test")) {
        $smokeRes = Invoke-SamAttNativeCommand -Executable $scannerTimeExePath -Arguments @($smokeFlag) -WorkingDirectory $resolvedWorkspace -FailureCode ("SCANNER_SMOKE_" + ($smokeFlag -replace '[^A-Za-z0-9]', '').ToUpperInvariant())
        $smokeOut = [string]$smokeRes.StdOut
        $smokeObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $smokeRes -RequireObject -ThrowOnNonZeroExit -Context ("ScannerTimeCli-" + $smokeFlag) -FailureCode "SCANNER_SMOKE_JSON"
        if ($smokeObj.ok -ne $true -or $smokeObj.mode -ne "SmokeTest") {
            throw "ScannerTimeCli.exe runtime smoke test ($smokeFlag) returned unexpected JSON: $smokeOut"
        }
        if ($smokeObj.processArchitecture -ne "x86" -or [int]$smokeObj.pointerSizeBits -ne 32) {
            throw "ScannerTimeCli.exe did not execute as 32-bit x86 process (processArchitecture=$($smokeObj.processArchitecture), pointerSizeBits=$($smokeObj.pointerSizeBits)): $smokeOut"
        }
        if ($smokeObj.sdkDependenciesVerified -ne $true -or $smokeObj.nativeSdkLoadVerified -ne $true) {
            throw "ScannerTimeCli.exe failed 32-bit native SDK DLL load verification: $smokeOut"
        }
    }
    Write-Host "[PASS] ScannerTimeCli.exe executed natively on Windows 32-bit .NET 10 x86 runtime (--version, --help, --smoke-test: processArchitecture=x86, pointerSizeBits=32, nativeSdkLoadVerified=true)." -ForegroundColor Green

    if (-not $SkipGitCleanCheck) {
        $unexpectedDirtyGit = @(git status --porcelain | Where-Object { $_ -notmatch 'ScannerReader/ScannerTimeCli\.' })
        if ($LASTEXITCODE -ne 0) {
            throw "GIT_STATUS_FAILED: git status --porcelain exited with code $LASTEXITCODE"
        }
        if ($unexpectedDirtyGit.Count -gt 0) {
            throw "ScannerTimeCli CI build left unexpected dirty files in git working tree: $($unexpectedDirtyGit -join ', ')"
        }
    }
} finally {
    Pop-Location
}
