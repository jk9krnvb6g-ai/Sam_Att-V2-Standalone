<#
.SYNOPSIS
    Sam_Att V2 Standalone - Unprivileged Isolated Staging, Build, Test & Verification Script
.DESCRIPTION
    Implements SAM-DEV V1.2 P0-01 through P0-07:
    - MUST NEVER run as NT AUTHORITY\SYSTEM (S-1-5-18). Runs under unprivileged SamAttBuilder
      or non-SYSTEM interactive operator.
    - Auto-bootstraps trusted verifier runtime in D:\Deployments\Sam_Att\bootstrap\runtime
      when clean checkouts or legacy installs lack tsx/dotenv/cli-stage.ts.
    - Enforces real SHA-256 verification on resolved release archives (-SourceArchivePath,
      cached artifacts\<id|commit>.zip, or HTTPS artifactUrl) with fail-closed rejection.
    - Copies source with strictly root-scoped Robocopy exclusions (never stripping nested
      backend\src\config\), runs npm ci --include=dev with dev env isolation, verifies module
      resolution confinement (no cross-app bleed), streams full TypeScript/lint/test/build
      diagnostics, runs candidate read-only DB preflight, and writes staged-verification.json.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$SamAttRoot = "D:\WebApps\Sam_Att",
    [string]$DeploymentsDir = "D:\Deployments\Sam_Att",
    [string]$ApprovedReleasesPath = "",
    [Alias("ReleaseId")]
    [string]$ApprovedReleaseId = "",
    [string]$TargetCommit = "",
    [string]$Branch = "main",
    [string]$RepositoryUrl = "",
    [Alias("ArtifactArchivePath")]
    [string]$SourceArchivePath = "",
    [string]$SourceDirectory = "",
    [string]$NodeExecutablePath = "",
    [string]$StagedReleaseDir = "",
    [string]$LogFilePath = "",
    [string]$ResultJsonPath = "",
    [string]$AncestryProofPath = "",
    [switch]$SkipTests,
    [switch]$Json,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$prevStageJsonStdoutSuppress = $env:SAM_ATT_JSON_STDOUT_SUPPRESS
$stageJsonStdoutActive = $false
if ($Json) {
    $env:SAM_ATT_JSON_STDOUT_SUPPRESS = "1"
    $stageJsonStdoutActive = $true
}

function Restore-SamAttStageJsonStdoutSuppress {
    if ($script:stageJsonStdoutActive) {
        if ([string]::IsNullOrEmpty($script:prevStageJsonStdoutSuppress)) {
            Remove-Item Env:SAM_ATT_JSON_STDOUT_SUPPRESS -ErrorAction SilentlyContinue
        } else {
            $env:SAM_ATT_JSON_STDOUT_SUPPRESS = $script:prevStageJsonStdoutSuppress
        }
        $script:stageJsonStdoutActive = $false
    }
}

function Test-IsSystemIdentity {
    try {
        $id = [System.Security.Principal.WindowsIdentity]::GetCurrent()
        if ($null -ne $id) {
            if ($null -ne $id.User -and $id.User.Value -eq "S-1-5-18") {
                return $true
            }
            if ($id.Name -match '(?i)^NT AUTHORITY\\SYSTEM$') {
                return $true
            }
        }
    } catch {}
    if ($env:USERNAME -match '(?i)^SYSTEM$' -or $env:USER -match '(?i)^SYSTEM$') {
        return $true
    }
    return $false
}

if (Test-IsSystemIdentity) {
    throw "BUILD_AS_SYSTEM_FORBIDDEN: Stage_Build_Sam_Att.ps1 must never run as NT AUTHORITY\SYSTEM (S-1-5-18). Use unprivileged SamAttBuilder."
}

$rootResolverHelper = Join-Path $PSScriptRoot "RootResolver.ps1"
if (Test-Path -LiteralPath $rootResolverHelper -PathType Leaf) {
    . $rootResolverHelper
}

$bootstrapHelper = Join-Path $PSScriptRoot "BootstrapRuntime.ps1"
if (-not (Test-Path -LiteralPath $bootstrapHelper)) {
    throw "BOOTSTRAP_HELPER_MISSING: Could not find scripts\BootstrapRuntime.ps1"
}
. $bootstrapHelper

if ($null -eq (Get-Command -Name "Assert-SamAttMandatoryFunctionsLoaded" -CommandType Function -ErrorAction SilentlyContinue)) {
    throw "MANDATORY_DEPENDENCY_MISSING: scripts\BootstrapRuntime.ps1 failed to define Assert-SamAttMandatoryFunctionsLoaded."
}
[void](Assert-SamAttMandatoryFunctionsLoaded -Context "Stage_Build_Sam_Att.ps1" -FunctionNames @(
    "Assert-SamAttCoHostedIsolation",
    "Assert-SamAttPathNoReparsePointHierarchy",
    "Initialize-SamAttScannerStateDirectory",
    "Assert-SamAttStateDirectoryResultContract",
    "Test-SamAttServiceIdentityLockProbe",
    "Resolve-SamAttNodeRuntime",
    "Write-SamAttNodeRuntimeSummary",
    "Resolve-SamAttTrustedVerifierRuntime",
    "Test-SamAttRuntimeComplete",
    "Invoke-SamAttRobocopyMirror",
    "Copy-SamAttApprovedConfigTemplates",
    "Assert-SamAttApprovedConfigTemplatesComplete",
    "Assert-SamAttRequiredFilesComplete",
    "Assert-SamAttNoForbiddenRepoArtifacts",
    "Assert-SamAttSnapshotParity",
    "Test-SamAttNodeModuleIsolation",
    "Save-SamAttProcessEnvSnapshot",
    "Restore-SamAttProcessEnvSnapshot",
    "ConvertTo-SamAttNodeFileUri",
    "New-SamAttIsolatedTestSandbox",
    "Close-SamAttIsolatedTestSandbox",
    "Invoke-SamAttNativeCommand",
    "Assert-SamAttScannerTimeCliIntegrity",
    "Invoke-SamAttForwardAncestryCheck"
))

function Assert-NoReparsePoint {
    param(
        [AllowEmptyString()][AllowNull()][string]$TargetPath = "",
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

function Invoke-SamAttPackageCommand {
    param(
        [Parameter(Mandatory = $true)]$NodeRuntime,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [Parameter(Mandatory = $true)][string]$WorkingDirectory,
        [Parameter(Mandatory = $true)][string]$FailureCode,
        [string]$LogFilePath = "",
        [switch]$StreamToConsole
    )
    if (-not [string]::IsNullOrWhiteSpace($NodeRuntime.PmCliJs)) {
        return Invoke-SamAttNativeCommand -Executable $NodeRuntime.NodeExe -Arguments (@($NodeRuntime.PmCliJs) + $Arguments) -WorkingDirectory $WorkingDirectory -LogFilePath $LogFilePath -StreamToConsole:$StreamToConsole -FailureCode $FailureCode
    }
    if (-not [string]::IsNullOrWhiteSpace($NodeRuntime.PmCmd)) {
        return Invoke-SamAttNativeCommand -Executable $NodeRuntime.PmCmd -Arguments $Arguments -WorkingDirectory $WorkingDirectory -LogFilePath $LogFilePath -StreamToConsole:$StreamToConsole -FailureCode $FailureCode
    }
    throw "NPM_NOT_FOUND: Could not locate npm-cli.js or npm.cmd alongside '$($NodeRuntime.NodeExe)'."
}

function Invoke-SamAttCleanDevInstall {
    param(
        [Parameter(Mandatory = $true)]$NodeRuntime,
        [Parameter(Mandatory = $true)][string]$TargetAppDir,
        [string]$LogFilePath = "",
        [string]$FailureCode = "STAGING_NPM_CI_FAILED"
    )
    $envSnapshot = Save-SamAttProcessEnvSnapshot -Names @("NODE_ENV", "npm_config_omit", "NPM_CONFIG_OMIT", "npm_config_include")
    Push-Location $TargetAppDir
    try {
        # Ensure Windows Server NODE_ENV=production or npm_config_omit=dev NEVER strips TypeScript/Vite devDependencies
        $env:NODE_ENV = "development"
        Remove-Item Env:npm_config_omit -ErrorAction SilentlyContinue
        Remove-Item Env:NPM_CONFIG_OMIT -ErrorAction SilentlyContinue
        $env:npm_config_include = "dev"

        Write-SamAttDeployLog -Message "Installing dependencies with devDependencies (npm ci --include=dev) in $TargetAppDir..." -LogFilePath $LogFilePath -Level "INFO"
        [void](Invoke-SamAttPackageCommand -NodeRuntime $NodeRuntime -Arguments @("ci", "--include=dev", "--no-audit", "--no-fund") -WorkingDirectory $TargetAppDir -LogFilePath $LogFilePath -StreamToConsole -FailureCode $FailureCode)
    } finally {
        Pop-Location
        Restore-SamAttProcessEnvSnapshot -Snapshot $envSnapshot
    }
}

function Assert-BuildToolchainPresent {
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [Parameter(Mandatory = $true)][string]$AppRootDir,
        [string]$LogFilePath = ""
    )
    $requiredTools = @(
        "node_modules\tsx\dist\loader.mjs",
        "node_modules\dotenv\package.json",
        "node_modules\typescript\bin\tsc",
        "node_modules\vite\bin\vite.js",
        "node_modules\esbuild\package.json"
    )
    $missing = @()
    foreach ($rel in $requiredTools) {
        $p = Join-Path $AppRootDir $rel
        if (-not (Test-Path -LiteralPath $p -PathType Leaf)) {
            $missing += $rel
        }
    }
    if ($missing.Count -gt 0) {
        throw "DEV_TOOLCHAIN_MISSING: Missing required build/runtime modules in '$AppRootDir': $($missing -join ', '). Ensure npm ci --include=dev succeeded."
    }
    Test-SamAttNodeModuleIsolation -NodeExe $NodeExe -ExpectedAppDir $AppRootDir -PackagesToCheck @("tsx", "dotenv", "typescript", "vite", "esbuild") -LogFilePath $LogFilePath
}

function Initialize-Tls12PlusClientProtocol {
    $protoType = [Net.SecurityProtocolType]
    $baseProto = [Enum]::Parse($protoType, "Tls12")
    $resolved  = $baseProto
    if ([Enum]::IsDefined($protoType, "Tls13")) {
        $t13 = [Enum]::Parse($protoType, "Tls13")
        $resolved = [Enum]::ToObject($protoType, ([int]$baseProto -bor [int]$t13))
    }
    [Net.ServicePointManager]::SecurityProtocol = $resolved
}

function Test-SamAttAllowedGitHubUrl {
    param(
        [AllowEmptyString()][AllowNull()][string]$Url = "",
        [AllowEmptyString()][AllowNull()][string]$ExpectedRepo = ""
    )
    $trimmed = ([string]$Url).Trim()
    if ([string]::IsNullOrWhiteSpace($trimmed)) {
        throw "INSECURE_ARTIFACT_URL: Artifact URL cannot be empty."
    }
    if ([string]::IsNullOrWhiteSpace($ExpectedRepo)) {
        throw "ARTIFACT_REPO_MISMATCH: Expected GitHub repository slug cannot be empty."
    }
    $uri = $null
    try {
        $uri = [System.Uri]::new($trimmed)
    } catch {
        throw "INSECURE_ARTIFACT_URL: Invalid artifact URL '$trimmed'."
    }
    if (-not $uri.IsAbsoluteUri -or -not [string]::Equals($uri.Scheme, "https", [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "INSECURE_ARTIFACT_URL: artifactUrl must start with https:// (got '$trimmed')."
    }
    if (-not [string]::IsNullOrEmpty($uri.UserInfo)) {
        throw "INSECURE_ARTIFACT_URL: Embedded credentials in artifact URL are forbidden."
    }
    $allowedHosts = @(
        "github.com",
        "objects.githubusercontent.com",
        "api.github.com",
        "codeload.github.com",
        "release-assets.githubusercontent.com"
    )
    $hostLower = $uri.Host.ToLowerInvariant()
    if ($allowedHosts -notcontains $hostLower) {
        throw "ARTIFACT_HOST_NOT_ALLOWED: Host '$($uri.Host)' is outside allowed GitHub artifact hosts."
    }
    $repoLower = $ExpectedRepo.Trim().ToLowerInvariant()
    $pathLower = $uri.AbsolutePath.ToLowerInvariant()
    if (($hostLower -eq "github.com" -or $hostLower -eq "codeload.github.com") -and (-not $pathLower.StartsWith("/$repoLower/"))) {
        throw "ARTIFACT_REPO_MISMATCH: URL path '$($uri.AbsolutePath)' does not belong to approved repository '$ExpectedRepo'."
    }
    if ($hostLower -eq "api.github.com" -and (-not $pathLower.StartsWith("/repos/$repoLower/"))) {
        throw "ARTIFACT_REPO_MISMATCH: GitHub API path '$($uri.AbsolutePath)' does not belong to approved repository '$ExpectedRepo'."
    }
    return $uri
}

function Invoke-SamAttGitHubDownload {
    param(
        [Parameter(Mandatory = $true)][string]$Url,
        [Parameter(Mandatory = $true)][string]$ExpectedRepo,
        [Parameter(Mandatory = $true)][string]$OutFile,
        [string]$AcceptHeader = "application/octet-stream",
        [int]$TimeoutSec = 180
    )
    Initialize-Tls12PlusClientProtocol
    $currentUrl = $Url
    $maxRedirects = 5
    for ($hop = 0; $hop -le $maxRedirects; $hop++) {
        $validatedUri = Test-SamAttAllowedGitHubUrl -Url $currentUrl -ExpectedRepo $ExpectedRepo
        $hostLower = $validatedUri.Host.ToLowerInvariant()
        $req = [System.Net.HttpWebRequest]::Create($validatedUri)
        $req.Method = "GET"
        $req.AllowAutoRedirect = $false
        $req.Timeout = $TimeoutSec * 1000
        $req.ReadWriteTimeout = $TimeoutSec * 1000
        $req.UserAgent = "SamAtt-Updater/2.1.38"
        if (-not [string]::IsNullOrWhiteSpace($AcceptHeader)) {
            $req.Accept = $AcceptHeader
        }
        $ghToken = [string]$env:GITHUB_TOKEN
        if (-not [string]::IsNullOrWhiteSpace($ghToken) -and ($hostLower -eq "api.github.com" -or $hostLower -eq "github.com")) {
            $req.Headers.Add("Authorization", "Bearer $ghToken")
        }
        if ($hostLower -eq "api.github.com") {
            $req.Headers.Add("X-GitHub-Api-Version", "2022-11-28")
        }

        $resp = $null
        try {
            $resp = [System.Net.HttpWebResponse]$req.GetResponse()
        } catch [System.Net.WebException] {
            if ($null -ne $_.Exception.Response) {
                $resp = [System.Net.HttpWebResponse]$_.Exception.Response
            } else {
                throw
            }
        }

        try {
            $statusCode = [int]$resp.StatusCode
            if ($statusCode -in @(301, 302, 303, 307, 308)) {
                $locHeader = [string]$resp.Headers["Location"]
                if ([string]::IsNullOrWhiteSpace($locHeader)) {
                    throw "ARTIFACT_REDIRECT_INVALID: Redirect $statusCode missing Location header from '$currentUrl'."
                }
                $nextUri = [System.Uri]::new($validatedUri, $locHeader)
                $null = Test-SamAttAllowedGitHubUrl -Url $nextUri.AbsoluteUri -ExpectedRepo $ExpectedRepo
                $currentUrl = $nextUri.AbsoluteUri
                continue
            }
            if ($statusCode -lt 200 -or $statusCode -ge 300) {
                throw "ARTIFACT_DOWNLOAD_HTTP_${statusCode}: HTTP $statusCode fetching '$currentUrl'."
            }
            $respStream = $resp.GetResponseStream()
            $fs = [System.IO.File]::Open($OutFile, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
            try {
                $respStream.CopyTo($fs)
            } finally {
                $fs.Dispose()
                if ($null -ne $respStream) { $respStream.Dispose() }
            }
            return
        } finally {
            if ($null -ne $resp) { $resp.Dispose() }
        }
    }
    throw "ARTIFACT_REDIRECT_LIMIT: Exceeded maximum redirects ($maxRedirects) downloading GitHub artifact."
}

function Invoke-SamAttGitHubApiJson {
    param(
        [Parameter(Mandatory = $true)][string]$Url,
        [Parameter(Mandatory = $true)][string]$ExpectedRepo
    )
    $tmpJson = [System.IO.Path]::GetTempFileName()
    try {
        Invoke-SamAttGitHubDownload -Url $Url -ExpectedRepo $ExpectedRepo -OutFile $tmpJson -AcceptHeader "application/vnd.github+json" -TimeoutSec 30
        $raw = [System.IO.File]::ReadAllText($tmpJson, [System.Text.Encoding]::UTF8)
        return ($raw | ConvertFrom-Json)
    } finally {
        Remove-Item -LiteralPath $tmpJson -Force -ErrorAction SilentlyContinue
    }
}

function Assert-SamAttSidecarSha256File {
    param(
        [AllowEmptyString()][AllowNull()][string]$SidecarPath = "",
        [AllowEmptyString()][AllowNull()][string]$ExpectedSha256 = "",
        [AllowEmptyString()][AllowNull()][string]$ActualSha256 = ""
    )
    if ([string]::IsNullOrWhiteSpace($SidecarPath) -or -not (Test-Path -LiteralPath $SidecarPath -PathType Leaf)) { return }
    if ([string]::IsNullOrWhiteSpace($ExpectedSha256) -or [string]::IsNullOrWhiteSpace($ActualSha256)) {
        throw "ARTIFACT_SHA256_MISMATCH: Expected and actual archive SHA-256 values are required to verify sidecar '$SidecarPath'."
    }
    Assert-NoReparsePoint -TargetPath $SidecarPath
    $rawSidecar = [System.IO.File]::ReadAllText($SidecarPath, [System.Text.Encoding]::UTF8).Trim()
    $m = [regex]::Match($rawSidecar, '(?i)^([a-f0-9]{64})(?:\s|$)')
    if (-not $m.Success) {
        throw "ARTIFACT_SHA256_MISMATCH: Sidecar checksum file '$SidecarPath' does not contain a valid SHA-256 digest."
    }
    $sidecarSha = $m.Groups[1].Value.ToLowerInvariant()
    if ($sidecarSha -ne $ExpectedSha256.Trim().ToLowerInvariant() -or $sidecarSha -ne $ActualSha256.Trim().ToLowerInvariant()) {
        throw "ARTIFACT_SHA256_MISMATCH: Sidecar checksum '$sidecarSha' in '$SidecarPath' mismatches archive SHA-256 '$ActualSha256'."
    }
}

function Resolve-SamAttLocalMetadataSidecars {
    param(
        [AllowEmptyString()][AllowNull()][string]$ArchivePath = "",
        [AllowEmptyString()][AllowNull()][string]$ApprovedReleaseId = "",
        [AllowEmptyString()][AllowNull()][string]$CurrentSidecarShaPath = "",
        [AllowEmptyString()][AllowNull()][string]$CurrentProvenancePath = "",
        [AllowEmptyString()][AllowNull()][string]$CurrentScannerManifestPath = ""
    )
    $sidecarSha = [string]$CurrentSidecarShaPath
    $provPath   = [string]$CurrentProvenancePath
    $scManPath  = [string]$CurrentScannerManifestPath

    if (-not [string]::IsNullOrWhiteSpace($ArchivePath)) {
        if ([string]::IsNullOrWhiteSpace($sidecarSha)) {
            $candSha = "$ArchivePath.sha256"
            if (Test-Path -LiteralPath $candSha -PathType Leaf) { $sidecarSha = $candSha }
        }
        $archDir = Split-Path -Parent $ArchivePath
        $baseZip = [System.IO.Path]::GetFileNameWithoutExtension($ArchivePath)
        $safeRel = if (-not [string]::IsNullOrWhiteSpace($ApprovedReleaseId)) { ($ApprovedReleaseId -replace '[^a-zA-Z0-9._-]', '_') } else { "" }

        if ([string]::IsNullOrWhiteSpace($provPath) -and -not [string]::IsNullOrWhiteSpace($archDir)) {
            $provCandidates = New-Object System.Collections.Generic.List[string]
            $provCandidates.Add("$ArchivePath.provenance.json")
            if (-not [string]::IsNullOrWhiteSpace($safeRel)) {
                $provCandidates.Add((Join-Path $archDir "${safeRel}_build-provenance.json"))
            }
            if (-not [string]::IsNullOrWhiteSpace($baseZip)) {
                $provCandidates.Add((Join-Path $archDir "${baseZip}_build-provenance.json"))
            }
            $provCandidates.Add((Join-Path $archDir "build-provenance.json"))
            foreach ($cand in $provCandidates) {
                if (Test-Path -LiteralPath $cand -PathType Leaf) {
                    $provPath = $cand
                    break
                }
            }
        }

        if ([string]::IsNullOrWhiteSpace($scManPath) -and -not [string]::IsNullOrWhiteSpace($archDir)) {
            $scCandidates = New-Object System.Collections.Generic.List[string]
            $scCandidates.Add("$ArchivePath.scanner-manifest.json")
            if (-not [string]::IsNullOrWhiteSpace($safeRel)) {
                $scCandidates.Add((Join-Path $archDir "${safeRel}_ScannerTimeCli.manifest.json"))
            }
            if (-not [string]::IsNullOrWhiteSpace($baseZip)) {
                $scCandidates.Add((Join-Path $archDir "${baseZip}_ScannerTimeCli.manifest.json"))
            }
            $scCandidates.Add((Join-Path $archDir "ScannerTimeCli.manifest.json"))
            foreach ($cand in $scCandidates) {
                if (Test-Path -LiteralPath $cand -PathType Leaf) {
                    $scManPath = $cand
                    break
                }
            }
        }
    }

    return [PSCustomObject]@{
        SidecarShaPath      = $sidecarSha
        ProvenancePath      = $provPath
        ScannerManifestPath = $scManPath
    }
}

function Assert-SamAttProvenanceAndScannerManifest {
    param(
        [AllowEmptyString()][AllowNull()][string]$ProvenancePath = "",
        [AllowEmptyString()][AllowNull()][string]$TargetCommit = "",
        [AllowEmptyString()][AllowNull()][string]$ActualArchiveSha = "",
        [AllowEmptyString()][AllowNull()][string]$ScannerManifestPath = "",
        [AllowEmptyString()][AllowNull()][string]$ExtractedRootDir = "",
        [AllowEmptyString()][AllowNull()][string]$ReleaseCapability = "",
        [AllowEmptyString()][AllowNull()][string]$ExpectedReleaseTag = "",
        [switch]$AllowLegacyWithoutExternalMetadata,
        [AllowEmptyString()][AllowNull()][string]$LogFilePath = ""
    )
    $targetLower = ([string]$TargetCommit).Trim().ToLowerInvariant()
    if ($targetLower -notmatch '^[a-f0-9]{40}$') {
        throw "INVALID_TARGET_COMMIT: Assert-SamAttProvenanceAndScannerManifest requires a valid 40-hex TargetCommit (got '$TargetCommit')."
    }
    $actualShaLower = ([string]$ActualArchiveSha).Trim().ToLowerInvariant()
    if ($actualShaLower -notmatch '^[a-f0-9]{64}$') {
        throw "INVALID_ARCHIVE_SHA256: Assert-SamAttProvenanceAndScannerManifest requires a valid 64-hex ActualArchiveSha (got '$ActualArchiveSha')."
    }

    $capUpper = ([string]$ReleaseCapability).Trim().ToUpperInvariant()
    $hasExtractedDir = (-not [string]::IsNullOrWhiteSpace($ExtractedRootDir)) -and (Test-Path -LiteralPath $ExtractedRootDir -PathType Container)
    $extractedScannerExe = if ($hasExtractedDir) { Join-Path $ExtractedRootDir "ScannerReader\ScannerTimeCli.exe" } else { "" }
    $extractedScannerMan = if ($hasExtractedDir) { Join-Path $ExtractedRootDir "ScannerReader\ScannerTimeCli.manifest.json" } else { "" }
    $hasScannerTimeCliInArchive = $hasExtractedDir -and (
        (Test-Path -LiteralPath $extractedScannerExe -PathType Leaf) -or
        (Test-Path -LiteralPath $extractedScannerMan -PathType Leaf)
    )

    $effectiveProvPath = ""
    if (-not [string]::IsNullOrWhiteSpace($ProvenancePath)) {
        if (-not (Test-Path -LiteralPath $ProvenancePath -PathType Leaf)) {
            throw "PROVENANCE_REQUIRED: Specified build-provenance.json path '$ProvenancePath' was not found."
        }
        $effectiveProvPath = $ProvenancePath
    } elseif ($hasExtractedDir) {
        $bundledProv = Join-Path $ExtractedRootDir "build-provenance.json"
        if (Test-Path -LiteralPath $bundledProv -PathType Leaf) {
            $effectiveProvPath = $bundledProv
        }
    }

    $isLegacyAuthorized = ($capUpper -eq "LEGACY_PRE_SCANNER_TIME") -and $AllowLegacyWithoutExternalMetadata.IsPresent
    if ($isLegacyAuthorized -and $hasScannerTimeCliInArchive) {
        throw "SCANNER_MANIFEST_MISMATCH: Release declared LEGACY_PRE_SCANNER_TIME contains ScannerTimeCli runtime files and cannot bypass modern metadata verification."
    }

    if ($isLegacyAuthorized -and [string]::IsNullOrWhiteSpace($effectiveProvPath) -and [string]::IsNullOrWhiteSpace($ScannerManifestPath)) {
        if ($hasExtractedDir -and (Test-Path -LiteralPath (Join-Path $ExtractedRootDir "ScannerReader") -PathType Container)) {
            [void](Assert-SamAttScannerTimeCliIntegrity -RootDir $ExtractedRootDir -FailureCode "SCANNER_MANIFEST_MISMATCH" -ReleaseCapability "LEGACY_PRE_SCANNER_TIME")
        }
        Write-SamAttDeployLog -Message "[LEGACY_COMPATIBILITY_AUTHORIZED] Verified authorized LEGACY_PRE_SCANNER_TIME release by archive SHA-256 and release identity without modern provenance sidecars." -LogFilePath $LogFilePath -Level "WARN"
        return [PSCustomObject]@{
            Mode                    = "LEGACY_COMPATIBILITY_AUTHORIZED"
            ProvenanceVerified      = $false
            ScannerManifestVerified = $false
            ProvenancePath          = ""
            ScannerManifestPath     = ""
        }
    }

    # Modern Authoritative Release path: build-provenance.json is mandatory (external sidecar or bundled in archive)
    if ([string]::IsNullOrWhiteSpace($effectiveProvPath)) {
        throw "PROVENANCE_REQUIRED: Modern authoritative release requires build-provenance.json (external sidecar or bundled inside verified archive)."
    }

    Assert-NoReparsePoint -TargetPath $effectiveProvPath
    $provIsExternal = $true
    if ($hasExtractedDir) {
        $canonExtract = [System.IO.Path]::GetFullPath($ExtractedRootDir).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
        $canonProv    = [System.IO.Path]::GetFullPath($effectiveProvPath)
        if ($canonProv.StartsWith($canonExtract, [System.StringComparison]::OrdinalIgnoreCase)) {
            $provIsExternal = $false
        }
    }

    $prov = $null
    try {
        $rawProvText = [System.IO.File]::ReadAllText($effectiveProvPath, [System.Text.Encoding]::UTF8)
        if ($rawProvText.Length -gt 0 -and $rawProvText[0] -eq [char]0xFEFF) {
            $rawProvText = $rawProvText.Substring(1)
        }
        $prov = $rawProvText | ConvertFrom-Json
    } catch {
        throw "PROVENANCE_MALFORMED: Failed to parse build-provenance.json at '$effectiveProvPath': $($_.Exception.Message)"
    }
    if ($null -eq $prov -or $prov -isnot [PSCustomObject]) {
        throw "PROVENANCE_MALFORMED: build-provenance.json at '$effectiveProvPath' must be a JSON object."
    }

    $provCommit = ""
    foreach ($propName in @("commitSha", "sourceCommitSha", "sourceCommit", "gitCommit", "commit")) {
        if ($null -ne $prov.PSObject.Properties[$propName] -and -not [string]::IsNullOrWhiteSpace([string]$prov.$propName)) {
            $provCommit = ([string]$prov.$propName).Trim().ToLowerInvariant()
            break
        }
    }
    if ($provCommit -notmatch '^[a-f0-9]{40}$' -or $provCommit -ne $targetLower) {
        throw "PROVENANCE_MISMATCH: build-provenance.json commit '$provCommit' does not match target '$targetLower'."
    }

    if (-not [string]::IsNullOrWhiteSpace($ExpectedReleaseTag)) {
        $provTag = ""
        foreach ($tagProp in @("releaseTag", "tagName")) {
            if ($null -ne $prov.PSObject.Properties[$tagProp] -and -not [string]::IsNullOrWhiteSpace([string]$prov.$tagProp)) {
                $provTag = ([string]$prov.$tagProp).Trim()
                break
            }
        }
        if (-not [string]::IsNullOrWhiteSpace($provTag) -and $provTag -ne $ExpectedReleaseTag.Trim()) {
            throw "PROVENANCE_MISMATCH: build-provenance.json releaseTag '$provTag' does not match expected '$($ExpectedReleaseTag.Trim())'."
        }
    }

    $provZipSha = ""
    foreach ($shaProp in @("releasePackageSha256", "releaseZipSha256", "archiveSha256", "artifactSha256", "zipSha256", "sha256")) {
        if ($null -ne $prov.PSObject.Properties[$shaProp] -and -not [string]::IsNullOrWhiteSpace([string]$prov.$shaProp)) {
            $provZipSha = ([string]$prov.$shaProp).Trim().ToLowerInvariant()
            break
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($provZipSha)) {
        if ($provZipSha -ne $actualShaLower) {
            throw "PROVENANCE_MISMATCH: build-provenance.json archive SHA-256 '$provZipSha' does not match archive '$actualShaLower'."
        }
    } elseif ($provIsExternal) {
        throw "PROVENANCE_MISMATCH: External build-provenance.json '$effectiveProvPath' must declare archive SHA-256 matching '$actualShaLower'."
    }

    $scannerManifestRequired = ($capUpper -eq "SCANNER_TIME_CAPABLE") -or $hasScannerTimeCliInArchive -or (-not [string]::IsNullOrWhiteSpace($ScannerManifestPath))
    $effectiveScManPath = ""
    if (-not [string]::IsNullOrWhiteSpace($ScannerManifestPath)) {
        if (-not (Test-Path -LiteralPath $ScannerManifestPath -PathType Leaf)) {
            throw "SCANNER_MANIFEST_REQUIRED: Specified ScannerTimeCli.manifest.json '$ScannerManifestPath' was not found."
        }
        $effectiveScManPath = $ScannerManifestPath
    } elseif ($hasExtractedDir -and (Test-Path -LiteralPath $extractedScannerMan -PathType Leaf)) {
        $effectiveScManPath = $extractedScannerMan
    }

    $scannerVerified = $false
    if ($scannerManifestRequired) {
        if ([string]::IsNullOrWhiteSpace($effectiveScManPath)) {
            throw "SCANNER_MANIFEST_REQUIRED: Modern release requires ScannerTimeCli.manifest.json (external sidecar or ScannerReader\ScannerTimeCli.manifest.json)."
        }
        Assert-NoReparsePoint -TargetPath $effectiveScManPath
        $scMan = $null
        try {
            $rawScText = [System.IO.File]::ReadAllText($effectiveScManPath, [System.Text.Encoding]::UTF8)
            if ($rawScText.Length -gt 0 -and $rawScText[0] -eq [char]0xFEFF) {
                $rawScText = $rawScText.Substring(1)
            }
            $scMan = $rawScText | ConvertFrom-Json
        } catch {
            throw "SCANNER_MANIFEST_MISMATCH: Failed to parse ScannerTimeCli.manifest.json at '$effectiveScManPath': $($_.Exception.Message)"
        }
        if ($null -eq $scMan -or $scMan -isnot [PSCustomObject]) {
            throw "SCANNER_MANIFEST_MISMATCH: ScannerTimeCli.manifest.json at '$effectiveScManPath' must be a JSON object."
        }

        $manCommit = ""
        foreach ($mcProp in @("commitSha", "sourceCommitSha", "sourceCommit")) {
            if ($null -ne $scMan.PSObject.Properties[$mcProp] -and -not [string]::IsNullOrWhiteSpace([string]$scMan.$mcProp)) {
                $manCommit = ([string]$scMan.$mcProp).Trim().ToLowerInvariant()
                break
            }
        }
        if ([string]::IsNullOrWhiteSpace($manCommit) -and $null -ne $scMan.PSObject.Properties["buildProvenance"] -and $scMan.buildProvenance -is [PSCustomObject]) {
            foreach ($bpProp in @("sourceCommitSha", "commitSha")) {
                if ($null -ne $scMan.buildProvenance.PSObject.Properties[$bpProp] -and -not [string]::IsNullOrWhiteSpace([string]$scMan.buildProvenance.$bpProp)) {
                    $manCommit = ([string]$scMan.buildProvenance.$bpProp).Trim().ToLowerInvariant()
                    break
                }
            }
        }
        if (-not [string]::IsNullOrWhiteSpace($manCommit) -and $manCommit -ne "unknown" -and $manCommit -ne $targetLower) {
            throw "SCANNER_MANIFEST_MISMATCH: ScannerTimeCli.manifest.json commit '$manCommit' does not match target '$targetLower'."
        }

        if ($hasExtractedDir) {
            if (Test-Path -LiteralPath $extractedScannerMan -PathType Leaf) {
                $canonAssetMan = [System.IO.Path]::GetFullPath($effectiveScManPath)
                $canonExtMan   = [System.IO.Path]::GetFullPath($extractedScannerMan)
                if (-not [string]::Equals($canonAssetMan, $canonExtMan, [System.StringComparison]::OrdinalIgnoreCase)) {
                    $assetManHash = (Get-FileHash -LiteralPath $effectiveScManPath -Algorithm SHA256).Hash.ToLowerInvariant()
                    $extManHash   = (Get-FileHash -LiteralPath $extractedScannerMan -Algorithm SHA256).Hash.ToLowerInvariant()
                    if ($assetManHash -ne $extManHash) {
                        throw "SCANNER_MANIFEST_MISMATCH: External ScannerTimeCli.manifest.json SHA-256 '$assetManHash' differs from extracted manifest '$extManHash'."
                    }
                }
            }
            [void](Assert-SamAttScannerTimeCliIntegrity -RootDir $ExtractedRootDir -FailureCode "SCANNER_MANIFEST_MISMATCH" -ReleaseCapability "SCANNER_TIME_CAPABLE")
        }
        $scannerVerified = $true
    }

    Write-SamAttDeployLog -Message "[MODERN_AUTHORITATIVE] Verified build-provenance.json ('$effectiveProvPath') and ScannerTimeCli manifest (verified=$scannerVerified)." -LogFilePath $LogFilePath -Level "INFO"
    return [PSCustomObject]@{
        Mode                    = "MODERN_AUTHORITATIVE"
        ProvenanceVerified      = $true
        ScannerManifestVerified = $scannerVerified
        ProvenancePath          = $effectiveProvPath
        ScannerManifestPath     = $effectiveScManPath
    }
}

function Ensure-SamAttBootstrapVerifierRuntime {
    param(
        [Parameter(Mandatory = $true)]$NodeRuntime,
        [Parameter(Mandatory = $true)][string]$SamAttRoot,
        [Parameter(Mandatory = $true)][string]$DeploymentsDir,
        [Parameter(Mandatory = $true)][string]$ToolkitRoot,
        [string]$LogFilePath = ""
    )
    $existing = Resolve-SamAttTrustedVerifierRuntime -SamAttRoot $SamAttRoot -DeploymentsDir $DeploymentsDir -ToolkitRoot $ToolkitRoot
    $toolkitCli   = Join-Path $ToolkitRoot "backend\src\modules\deployment\cli-stage.ts"
    $toolkitLock  = Join-Path $ToolkitRoot "package-lock.json"
    $toolkitPkg   = Join-Path $ToolkitRoot "package.json"

    if ($null -ne $existing) {
        $existingSupportsClassify = $false
        if (Test-Path -LiteralPath $existing.CliStagePath -PathType Leaf) {
            $existingSupportsClassify = [bool](Select-String -LiteralPath $existing.CliStagePath -SimpleMatch "classify-package" -Quiet)
        }
        $toolkitSupportsClassify = $false
        if (Test-Path -LiteralPath $toolkitCli -PathType Leaf) {
            $toolkitSupportsClassify = [bool](Select-String -LiteralPath $toolkitCli -SimpleMatch "classify-package" -Quiet)
        }
        $canCheckModules = ($existing.RuntimeDir -ne $ToolkitRoot) -or (Test-Path -LiteralPath (Join-Path $ToolkitRoot "node_modules\tsx\dist\loader.mjs"))
        if ($canCheckModules -and ($existingSupportsClassify -or (-not $toolkitSupportsClassify))) {
            Test-SamAttNodeModuleIsolation -NodeExe $NodeRuntime.NodeExe -ExpectedAppDir $existing.RuntimeDir -PackagesToCheck @("tsx", "dotenv") -LogFilePath $LogFilePath
            return $existing
        }
        Write-SamAttDeployLog -Message "Existing verifier runtime at '$($existing.RuntimeDir)' lacks prebuilt classify-package support; refreshing isolated bootstrap runtime from trusted toolkit '$ToolkitRoot'..." -LogFilePath $LogFilePath -Level "WARN"
    }

    $toolkitIsPrebuilt = $false
    $toolkitRelManifest = Join-Path $ToolkitRoot "release-manifest.json"
    if (Test-Path -LiteralPath $toolkitRelManifest -PathType Leaf) {
        try {
            $tkMan = (Get-Content -LiteralPath $toolkitRelManifest -Raw -Encoding UTF8) | ConvertFrom-Json
            if ($null -ne $tkMan -and $null -ne $tkMan.PSObject.Properties["prebuilt"] -and ($tkMan.prebuilt -eq $true)) {
                $toolkitIsPrebuilt = $true
            }
        } catch {}
    }

    if ((-not $toolkitIsPrebuilt) -and ((-not (Test-Path -LiteralPath $toolkitPkg)) -or (-not (Test-Path -LiteralPath $toolkitLock)) -or (-not (Test-Path -LiteralPath $toolkitCli)))) {
        throw "BOOTSTRAP_SOURCE_MISSING: Cannot bootstrap verifier runtime because ToolkitRoot '$ToolkitRoot' is missing package.json, package-lock.json, or cli-stage.ts."
    }
    if ($toolkitIsPrebuilt -and (-not (Test-Path -LiteralPath $toolkitCli))) {
        throw "BOOTSTRAP_SOURCE_MISSING: Prebuilt ToolkitRoot '$ToolkitRoot' is missing backend\src\modules\deployment\cli-stage.ts."
    }

    $bootstrapDir = Join-Path $DeploymentsDir "bootstrap\runtime"
    $bootstrapStamp = Join-Path $bootstrapDir ".bootstrap-stamp.json"
    $desiredLockSha = if (Test-Path -LiteralPath $toolkitLock -PathType Leaf) {
        (Get-FileHash -LiteralPath $toolkitLock -Algorithm SHA256).Hash.ToLowerInvariant()
    } else {
        (Get-FileHash -LiteralPath $toolkitPkg -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    $desiredCliSha  = (Get-FileHash -LiteralPath $toolkitCli -Algorithm SHA256).Hash.ToLowerInvariant()

    $needsBootstrapInstall = $true
    if ((Test-Path -LiteralPath $bootstrapStamp) -and (Test-SamAttRuntimeComplete -CandidateDir $bootstrapDir)) {
        try {
            $stampObj = Get-Content -LiteralPath $bootstrapStamp -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($stampObj.lockSha256 -eq $desiredLockSha -and $stampObj.cliSha256 -eq $desiredCliSha) {
                $needsBootstrapInstall = $false
            }
        } catch {}
    }

    if ($needsBootstrapInstall) {
        Write-SamAttDeployLog -Message "Bootstrapping isolated verifier runtime at $bootstrapDir (SAM-DEV V1.2 P0-02)..." -LogFilePath $LogFilePath -Level "STEP"
        if ($toolkitIsPrebuilt -and (Test-SamAttRuntimeComplete -CandidateDir $ToolkitRoot)) {
            Invoke-SamAttRobocopyMirror -SourceDir $ToolkitRoot -DestDir $bootstrapDir -Mirror -LogFilePath $LogFilePath -FailureCode "BOOTSTRAP_MIRROR_FAILED"
            Assert-SamAttRequiredFilesComplete -RootDir $bootstrapDir -PackageMode AUTO -FailureCode "BOOTSTRAP_SOURCE_INCOMPLETE"
        } else {
            Invoke-SamAttRobocopyMirror -SourceDir $ToolkitRoot -DestDir $bootstrapDir -Mirror -ExcludeNodeModules -LogFilePath $LogFilePath -FailureCode "BOOTSTRAP_MIRROR_FAILED"
            Assert-SamAttRequiredFilesComplete -RootDir $bootstrapDir -FailureCode "BOOTSTRAP_SOURCE_INCOMPLETE"
            Invoke-SamAttCleanDevInstall -NodeRuntime $NodeRuntime -TargetAppDir $bootstrapDir -LogFilePath $LogFilePath -FailureCode "BOOTSTRAP_NPM_CI_FAILED"
        }
        Test-SamAttNodeModuleIsolation -NodeExe $NodeRuntime.NodeExe -ExpectedAppDir $bootstrapDir -PackagesToCheck @("tsx", "dotenv") -LogFilePath $LogFilePath
        $stampPayload = [ordered]@{
            createdAt  = (Get-Date).ToUniversalTime().ToString("o")
            lockSha256 = $desiredLockSha
            cliSha256  = $desiredCliSha
        }
        [System.IO.File]::WriteAllText($bootstrapStamp, (($stampPayload | ConvertTo-Json -Depth 3) + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
    }

    $verified = Resolve-SamAttTrustedVerifierRuntime -SamAttRoot $SamAttRoot -DeploymentsDir $DeploymentsDir -ToolkitRoot $ToolkitRoot
    if ($null -eq $verified) {
        throw "TRUSTED_VERIFIER_RUNTIME_MISSING: Bootstrap runtime at '$bootstrapDir' failed completeness check."
    }
    Test-SamAttNodeModuleIsolation -NodeExe $NodeRuntime.NodeExe -ExpectedAppDir $verified.RuntimeDir -PackagesToCheck @("tsx", "dotenv") -LogFilePath $LogFilePath
    return $verified
}

$ToolkitRoot  = Split-Path -Parent $PSScriptRoot
$AppDir       = Join-Path $SamAttRoot "App"
$ConfigDir    = Join-Path $SamAttRoot "Config"
$EnvFile      = Join-Path $ConfigDir ".env"
$StagingRoot  = Join-Path $DeploymentsDir "staging"
$ArtifactsDir = Join-Path $DeploymentsDir "artifacts"
$LogsRootDir  = Join-Path $DeploymentsDir "logs"
$isDryRunMode = ($DryRun -or $WhatIfPreference)

if ([string]::IsNullOrWhiteSpace($LogFilePath)) {
    $logStamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd_HHmmss")
    $LogFilePath = Join-Path $LogsRootDir "stage_build_${logStamp}_$PID.log"
}

if ([string]::IsNullOrWhiteSpace($ApprovedReleasesPath)) {
    $prodPolicy = Join-Path $DeploymentsDir "approved-releases.json"
    if (Test-Path -LiteralPath $prodPolicy) {
        $ApprovedReleasesPath = $prodPolicy
    } else {
        $ApprovedReleasesPath = Join-Path $AppDir "approved-releases.json"
    }
}

if (-not [string]::IsNullOrWhiteSpace($TargetCommit)) {
    if ($TargetCommit.Trim() -notmatch '^[a-fA-F0-9]{40}$') {
        throw "INVALID_TARGET_COMMIT: -TargetCommit must be a 40-character hexadecimal Git SHA."
    }
    $TargetCommit = $TargetCommit.Trim().ToLowerInvariant()
}

Assert-NoReparsePoint -TargetPath $DeploymentsDir
Assert-NoReparsePoint -TargetPath $StagingRoot

if ($isDryRunMode) {
    $dryPayload = [ordered]@{
        ok              = $true
        dryRun          = $true
        stagingRoot     = $StagingRoot
        approvedPolicy  = $ApprovedReleasesPath
        approvedRelease = $ApprovedReleaseId
        targetCommit    = $TargetCommit
        logFilePath     = $LogFilePath
        message         = "DryRun: Would bootstrap trusted verifier runtime, verify real artifact SHA-256, stage source outside $AppDir, run npm ci --include=dev / typecheck / lint / sandbox-test / build, run candidate DB preflight, and write staged-verification.json."
    }
    if ($Json) {
        Write-Output ($dryPayload | ConvertTo-Json -Depth 4)
    } elseif (-not (Test-SamAttJsonStdoutSuppressed)) {
        Write-Host "[DRY-RUN] $($dryPayload.message)" -ForegroundColor Yellow
    }
    Restore-SamAttStageJsonStdoutSuppress
    exit 0
}

try {
$nodeRuntime = Resolve-SamAttNodeRuntime -ExplicitPath $NodeExecutablePath
$env:NODE_EXECUTABLE_PATH = $nodeRuntime.NodeExe
if (-not [string]::IsNullOrWhiteSpace($nodeRuntime.NodeDir) -and (Test-Path -LiteralPath $nodeRuntime.NodeDir)) {
    $env:PATH = "$($nodeRuntime.NodeDir);$($env:PATH)"
}
Write-SamAttNodeRuntimeSummary -NodeRuntime $nodeRuntime -Context "Stage_Build" -LogFilePath $LogFilePath

if (-not (Test-Path -LiteralPath $ApprovedReleasesPath)) {
    throw "POLICY_MISSING: Approved release policy '$ApprovedReleasesPath' not found."
}
Assert-NoReparsePoint -TargetPath $ApprovedReleasesPath

if ([string]::IsNullOrWhiteSpace($ApprovedReleaseId)) {
    throw "APPROVED_RELEASE_ID_REQUIRED: Stage_Build_Sam_Att.ps1 requires -ApprovedReleaseId from approved-releases.json."
}

$verifierRuntime = Ensure-SamAttBootstrapVerifierRuntime -NodeRuntime $nodeRuntime -SamAttRoot $SamAttRoot -DeploymentsDir $DeploymentsDir -ToolkitRoot $ToolkitRoot -LogFilePath $LogFilePath
Write-SamAttDeployLog -Message "Using trusted verifier runtime: $($verifierRuntime.RuntimeDir)" -LogFilePath $LogFilePath -Level "INFO"

$verifyArgs = @("verify-release", "--policy", $ApprovedReleasesPath, "--release-id", $ApprovedReleaseId)
if (-not [string]::IsNullOrWhiteSpace($SourceArchivePath)) {
    Assert-NoReparsePoint -TargetPath $SourceArchivePath
    $verifyArgs += @("--archive", $SourceArchivePath)
}
$verifyJsonRaw = Invoke-SamAttCliStage -NodeExe $nodeRuntime.NodeExe -VerifierRuntime $verifierRuntime -CliArgs $verifyArgs -LogFilePath $LogFilePath -FailureCode "RELEASE_POLICY_VERIFICATION_FAILED"
$verifyObj     = $verifyJsonRaw | ConvertFrom-Json
$approvedEntry = $verifyObj.approvedEntry

if ([string]::IsNullOrWhiteSpace($TargetCommit)) {
    $TargetCommit = ([string]$approvedEntry.commitSha).Trim().ToLowerInvariant()
} elseif ($TargetCommit -ne ([string]$approvedEntry.commitSha).Trim().ToLowerInvariant()) {
    throw "COMMIT_MISMATCH: -TargetCommit '$TargetCommit' does not match approved release '$($approvedEntry.commitSha)'."
}
if ([string]::IsNullOrWhiteSpace($RepositoryUrl)) {
    $RepositoryUrl = "https://github.com/$($verifyObj.allowedRepository).git"
}
$Branch = [string]$verifyObj.allowedBranch

$stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd_HHmmss_fff")
if ([string]::IsNullOrWhiteSpace($StagedReleaseDir)) {
    $safeRelFolder = ($ApprovedReleaseId -replace '[^a-zA-Z0-9._-]', '_')
    $StagedReleaseDir = Join-Path $StagingRoot ("{0}_{1}" -f $safeRelFolder, $stamp)
}

if (-not (Test-Path -LiteralPath $StagingRoot)) {
    New-Item -ItemType Directory -Path $StagingRoot -Force | Out-Null
}
$canonicalStagingRoot = [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $StagingRoot -Force).FullName).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
$canonicalStagedDir   = [System.IO.Path]::GetFullPath($StagedReleaseDir)
if (-not $canonicalStagedDir.StartsWith($canonicalStagingRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "PATH_TRAVERSAL_BLOCKED: StagedReleaseDir '$canonicalStagedDir' escapes StagingRoot '$canonicalStagingRoot'."
}
Assert-NoReparsePoint -TargetPath $canonicalStagedDir

$stagedSrcDir = Join-Path $canonicalStagedDir "src"
$stagedAppDir = Join-Path $canonicalStagedDir "app"
New-Item -ItemType Directory -Path $stagedSrcDir, $stagedAppDir -Force | Out-Null

# P0-03: Fail-closed forward-only ancestry verification BEFORE artifact staging/build
$stageAncestryProofPath = Join-Path $canonicalStagedDir "ancestry-proof.json"
if (-not [string]::IsNullOrWhiteSpace($AncestryProofPath)) {
    Assert-NoReparsePoint -TargetPath $AncestryProofPath
}
Write-SamAttDeployLog -Message "Verifying fail-closed forward-only commit ancestry (Release=$ApprovedReleaseId, Target=$TargetCommit)..." -LogFilePath $LogFilePath -Level "STEP"
$ancestryVerifyObj = Invoke-SamAttForwardAncestryCheck `
    -NodeExe $nodeRuntime.NodeExe `
    -VerifierRuntime $verifierRuntime `
    -ApprovedReleasesPath $ApprovedReleasesPath `
    -AppDir $AppDir `
    -ApprovedReleaseId $ApprovedReleaseId `
    -TargetCommit $TargetCommit `
    -EnvFilePath $EnvFile `
    -ProofFilePath $AncestryProofPath `
    -OutProofPath $stageAncestryProofPath `
    -LogFilePath $LogFilePath
Write-SamAttDeployLog -Message "Forward-only ancestry verified: relation=$($ancestryVerifyObj.relation) method=$($ancestryVerifyObj.method) initialInstall=$($ancestryVerifyObj.initialInstall)" -LogFilePath $LogFilePath -Level "INFO"

# P0-07: Never pre-initialize actualArchiveSha from expected policy; compute strictly from verified archive
$expectedArchiveSha = ([string]$approvedEntry.artifactSha256).Trim().ToLowerInvariant()
$actualArchiveSha   = ""
$resolvedArchivePath = $SourceArchivePath

if ([string]::IsNullOrWhiteSpace($resolvedArchivePath)) {
    foreach ($candidateName in @("${ApprovedReleaseId}.zip", "${TargetCommit}.zip")) {
        $candPath = Join-Path $ArtifactsDir $candidateName
        if (Test-Path -LiteralPath $candPath -PathType Leaf) {
            Assert-NoReparsePoint -TargetPath $candPath
            $resolvedArchivePath = $candPath
            break
        }
    }
}

$resolvedSidecarShaPath = ""
$resolvedProvenancePath = ""
$resolvedScannerManPath = ""
$expectedRepoSlug = [string]$verifyObj.allowedRepository

if (-not [string]::IsNullOrWhiteSpace($resolvedArchivePath)) {
    $localSidecars = Resolve-SamAttLocalMetadataSidecars -ArchivePath $resolvedArchivePath -ApprovedReleaseId $ApprovedReleaseId
    $resolvedSidecarShaPath = $localSidecars.SidecarShaPath
    $resolvedProvenancePath = $localSidecars.ProvenancePath
    $resolvedScannerManPath = $localSidecars.ScannerManifestPath
}

if ([string]::IsNullOrWhiteSpace($resolvedArchivePath) -and -not [string]::IsNullOrWhiteSpace([string]$approvedEntry.artifactUrl)) {
    $artifactUrl = ([string]$approvedEntry.artifactUrl).Trim()
    $null = Test-SamAttAllowedGitHubUrl -Url $artifactUrl -ExpectedRepo $expectedRepoSlug
    if (-not (Test-Path -LiteralPath $ArtifactsDir)) {
        New-Item -ItemType Directory -Path $ArtifactsDir -Force | Out-Null
    }
    Assert-NoReparsePoint -TargetPath $ArtifactsDir
    $safeRelPrefix = ($ApprovedReleaseId -replace '[^a-zA-Z0-9._-]', '_')
    $safeZipName   = ($safeRelPrefix + "_" + $TargetCommit.Substring(0, 8) + ".zip")
    $downloadedZip = Join-Path $ArtifactsDir $safeZipName
    $tempDownload  = "$downloadedZip.download_$PID"
    Write-SamAttDeployLog -Message "Downloading verified release archive from '$artifactUrl'..." -LogFilePath $LogFilePath -Level "STEP"
    try {
        Invoke-SamAttGitHubDownload -Url $artifactUrl -ExpectedRepo $expectedRepoSlug -OutFile $tempDownload -TimeoutSec 180
        if (-not (Test-Path -LiteralPath $tempDownload -PathType Leaf) -or (Get-Item -LiteralPath $tempDownload).Length -eq 0) {
            throw "ARTIFACT_DOWNLOAD_EMPTY: Downloaded archive from '$artifactUrl' is empty."
        }
        $dlHash = (Get-FileHash -LiteralPath $tempDownload -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($dlHash -ne $expectedArchiveSha) {
            Remove-Item -LiteralPath $tempDownload -Force -ErrorAction SilentlyContinue
            throw "ARTIFACT_SHA256_MISMATCH: Downloaded archive SHA-256 '$dlHash' does not match approved '$expectedArchiveSha'."
        }
        Move-Item -LiteralPath $tempDownload -Destination $downloadedZip -Force
        $resolvedArchivePath = $downloadedZip

        # Path 3 sibling metadata discovery (strictly GitHub allowlist validated)
        $localSidecars = Resolve-SamAttLocalMetadataSidecars -ArchivePath $resolvedArchivePath -ApprovedReleaseId $ApprovedReleaseId
        $resolvedSidecarShaPath = $localSidecars.SidecarShaPath
        $resolvedProvenancePath = $localSidecars.ProvenancePath
        $resolvedScannerManPath = $localSidecars.ScannerManifestPath

        $lastSlashIdx = $artifactUrl.LastIndexOf('/')
        $baseArtifactDirUrl = if ($lastSlashIdx -gt 8) { $artifactUrl.Substring(0, $lastSlashIdx) } else { "" }
        if ([string]::IsNullOrWhiteSpace($resolvedSidecarShaPath)) {
            $sibShaUrl = "$artifactUrl.sha256"
            $sibShaTmp = "$downloadedZip.sha256.dl_$PID"
            try {
                Invoke-SamAttGitHubDownload -Url $sibShaUrl -ExpectedRepo $expectedRepoSlug -OutFile $sibShaTmp -TimeoutSec 30
                if ((Test-Path -LiteralPath $sibShaTmp -PathType Leaf) -and (Get-Item -LiteralPath $sibShaTmp).Length -gt 0) {
                    Move-Item -LiteralPath $sibShaTmp -Destination "$downloadedZip.sha256" -Force
                    $resolvedSidecarShaPath = "$downloadedZip.sha256"
                }
            } catch {
                Remove-Item -LiteralPath $sibShaTmp -Force -ErrorAction SilentlyContinue
            }
        }
        if ([string]::IsNullOrWhiteSpace($resolvedProvenancePath) -and -not [string]::IsNullOrWhiteSpace($baseArtifactDirUrl)) {
            $sibProvUrl = "$baseArtifactDirUrl/build-provenance.json"
            $sibProvDst = Join-Path $ArtifactsDir "${safeRelPrefix}_build-provenance.json"
            $sibProvTmp = "$sibProvDst.dl_$PID"
            try {
                Invoke-SamAttGitHubDownload -Url $sibProvUrl -ExpectedRepo $expectedRepoSlug -OutFile $sibProvTmp -TimeoutSec 30
                if ((Test-Path -LiteralPath $sibProvTmp -PathType Leaf) -and (Get-Item -LiteralPath $sibProvTmp).Length -gt 0) {
                    Move-Item -LiteralPath $sibProvTmp -Destination $sibProvDst -Force
                    $resolvedProvenancePath = $sibProvDst
                }
            } catch {
                Remove-Item -LiteralPath $sibProvTmp -Force -ErrorAction SilentlyContinue
            }
        }
        if ([string]::IsNullOrWhiteSpace($resolvedScannerManPath) -and -not [string]::IsNullOrWhiteSpace($baseArtifactDirUrl)) {
            $sibScUrl = "$baseArtifactDirUrl/ScannerTimeCli.manifest.json"
            $sibScDst = Join-Path $ArtifactsDir "${safeRelPrefix}_ScannerTimeCli.manifest.json"
            $sibScTmp = "$sibScDst.dl_$PID"
            try {
                Invoke-SamAttGitHubDownload -Url $sibScUrl -ExpectedRepo $expectedRepoSlug -OutFile $sibScTmp -TimeoutSec 30
                if ((Test-Path -LiteralPath $sibScTmp -PathType Leaf) -and (Get-Item -LiteralPath $sibScTmp).Length -gt 0) {
                    Move-Item -LiteralPath $sibScTmp -Destination $sibScDst -Force
                    $resolvedScannerManPath = $sibScDst
                }
            } catch {
                Remove-Item -LiteralPath $sibScTmp -Force -ErrorAction SilentlyContinue
            }
        }
    } finally {
        Remove-Item -LiteralPath $tempDownload -Force -ErrorAction SilentlyContinue
    }
} elseif ([string]::IsNullOrWhiteSpace($resolvedArchivePath) -and [string]::IsNullOrWhiteSpace($SourceDirectory) -and -not [string]::IsNullOrWhiteSpace([string]$approvedEntry.releaseTag)) {
    $releaseTag = ([string]$approvedEntry.releaseTag).Trim()
    $releaseApiUrl = "https://api.github.com/repos/$expectedRepoSlug/releases/tags/$([System.Uri]::EscapeDataString($releaseTag))"
    try {
        $relObj = Invoke-SamAttGitHubApiJson -Url $releaseApiUrl -ExpectedRepo $expectedRepoSlug
        $zipAsset = $null
        if ($null -ne $relObj.assets) {
            $zipAsset = @($relObj.assets | Where-Object { $_.name -match '\.zip$' }) | Select-Object -First 1
        }
        if ($null -ne $zipAsset -and -not [string]::IsNullOrWhiteSpace([string]$zipAsset.browser_download_url)) {
            if (-not (Test-Path -LiteralPath $ArtifactsDir)) {
                New-Item -ItemType Directory -Path $ArtifactsDir -Force | Out-Null
            }
            Assert-NoReparsePoint -TargetPath $ArtifactsDir
            $safeZipName = (($ApprovedReleaseId -replace '[^a-zA-Z0-9._-]', '_') + "_" + $TargetCommit.Substring(0, 8) + ".zip")
            $downloadedZip = Join-Path $ArtifactsDir $safeZipName
            $tempDownload  = "$downloadedZip.download_$PID"
            $assetDlUrl = if (-not [string]::IsNullOrWhiteSpace([string]$env:GITHUB_TOKEN) -and -not [string]::IsNullOrWhiteSpace([string]$zipAsset.url)) { [string]$zipAsset.url } else { [string]$zipAsset.browser_download_url }
            Write-SamAttDeployLog -Message "Downloading GitHub Release '$releaseTag' archive asset '$($zipAsset.name)'..." -LogFilePath $LogFilePath -Level "STEP"
            try {
                Invoke-SamAttGitHubDownload -Url $assetDlUrl -ExpectedRepo $expectedRepoSlug -OutFile $tempDownload -TimeoutSec 180
                if (-not (Test-Path -LiteralPath $tempDownload -PathType Leaf) -or (Get-Item -LiteralPath $tempDownload).Length -eq 0) {
                    throw "ARTIFACT_DOWNLOAD_EMPTY: Downloaded GitHub Release archive asset is empty."
                }
                $dlHash = (Get-FileHash -LiteralPath $tempDownload -Algorithm SHA256).Hash.ToLowerInvariant()
                if ($dlHash -ne $expectedArchiveSha) {
                    Remove-Item -LiteralPath $tempDownload -Force -ErrorAction SilentlyContinue
                    throw "ARTIFACT_SHA256_MISMATCH: Downloaded GitHub Release archive SHA-256 '$dlHash' does not match approved '$expectedArchiveSha'."
                }
                Move-Item -LiteralPath $tempDownload -Destination $downloadedZip -Force
                $resolvedArchivePath = $downloadedZip

                $shaAsset = @($relObj.assets | Where-Object { $_.name -match '\.zip\.sha256$' -or $_.name -eq "$($zipAsset.name).sha256" }) | Select-Object -First 1
                if ($null -ne $shaAsset) {
                    $sidecarDest = "$downloadedZip.sha256"
                    $shaUrl = if (-not [string]::IsNullOrWhiteSpace([string]$env:GITHUB_TOKEN) -and -not [string]::IsNullOrWhiteSpace([string]$shaAsset.url)) { [string]$shaAsset.url } else { [string]$shaAsset.browser_download_url }
                    Invoke-SamAttGitHubDownload -Url $shaUrl -ExpectedRepo $expectedRepoSlug -OutFile $sidecarDest -TimeoutSec 30
                    $resolvedSidecarShaPath = $sidecarDest
                }
                $provAsset = @($relObj.assets | Where-Object { $_.name -eq "build-provenance.json" }) | Select-Object -First 1
                if ($null -ne $provAsset) {
                    $provDest = Join-Path $ArtifactsDir ("{0}_build-provenance.json" -f ($ApprovedReleaseId -replace '[^a-zA-Z0-9._-]', '_'))
                    $provUrl = if (-not [string]::IsNullOrWhiteSpace([string]$env:GITHUB_TOKEN) -and -not [string]::IsNullOrWhiteSpace([string]$provAsset.url)) { [string]$provAsset.url } else { [string]$provAsset.browser_download_url }
                    Invoke-SamAttGitHubDownload -Url $provUrl -ExpectedRepo $expectedRepoSlug -OutFile $provDest -TimeoutSec 30
                    $resolvedProvenancePath = $provDest
                }
                $scAsset = @($relObj.assets | Where-Object { $_.name -eq "ScannerTimeCli.manifest.json" }) | Select-Object -First 1
                if ($null -ne $scAsset) {
                    $scDest = Join-Path $ArtifactsDir ("{0}_ScannerTimeCli.manifest.json" -f ($ApprovedReleaseId -replace '[^a-zA-Z0-9._-]', '_'))
                    $scUrl = if (-not [string]::IsNullOrWhiteSpace([string]$env:GITHUB_TOKEN) -and -not [string]::IsNullOrWhiteSpace([string]$scAsset.url)) { [string]$scAsset.url } else { [string]$scAsset.browser_download_url }
                    Invoke-SamAttGitHubDownload -Url $scUrl -ExpectedRepo $expectedRepoSlug -OutFile $scDest -TimeoutSec 30
                    $resolvedScannerManPath = $scDest
                }
            } finally {
                Remove-Item -LiteralPath $tempDownload -Force -ErrorAction SilentlyContinue
            }
        }
    } catch {
        if ($_.Exception.Message -match 'ARTIFACT_SHA256_MISMATCH|ARTIFACT_HOST_NOT_ALLOWED|ARTIFACT_REPO_MISMATCH|INSECURE_ARTIFACT_URL') {
            throw
        }
        Write-SamAttDeployLog -Message "GitHub Release asset lookup for '$releaseTag' did not yield a downloadable archive: $($_.Exception.Message)" -LogFilePath $LogFilePath -Level "WARN"
    }
}

if ([string]::IsNullOrWhiteSpace($resolvedArchivePath)) {
    throw "ARTIFACT_ARCHIVE_REQUIRED: ARTIFACT_NOT_AVAILABLE - Approved release '$ApprovedReleaseId' requires a verified release archive (-SourceArchivePath, $ArtifactsDir\${ApprovedReleaseId}.zip, approvedEntry.artifactUrl, or GitHub Release tag asset)."
}
if (-not (Test-Path -LiteralPath $resolvedArchivePath -PathType Leaf)) {
    throw "ARTIFACT_ARCHIVE_NOT_FOUND: Archive '$resolvedArchivePath' not found."
}
Assert-NoReparsePoint -TargetPath $resolvedArchivePath
$actualArchiveSha = (Get-FileHash -LiteralPath $resolvedArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualArchiveSha -ne $expectedArchiveSha) {
    throw "ARTIFACT_SHA256_MISMATCH: Expected archive SHA-256 '$expectedArchiveSha', got '$actualArchiveSha'."
}
if (-not [string]::IsNullOrWhiteSpace($resolvedSidecarShaPath)) {
    Assert-SamAttSidecarSha256File -SidecarPath $resolvedSidecarShaPath -ExpectedSha256 $expectedArchiveSha -ActualSha256 $actualArchiveSha
}

Write-SamAttDeployLog -Message "[Stage 1/6] Staging verified source (ArchiveSHA=$actualArchiveSha, Commit=$TargetCommit) into $stagedSrcDir..." -LogFilePath $LogFilePath -Level "STEP"
if (-not [string]::IsNullOrWhiteSpace($SourceDirectory)) {
    Assert-NoReparsePoint -TargetPath $SourceDirectory
    if (-not (Test-Path -LiteralPath (Join-Path $SourceDirectory "package.json"))) {
        throw "SOURCE_DIR_INVALID: '$SourceDirectory' does not contain package.json."
    }
    $srcDirPrebuilt = $false
    $srcDirManifestPath = Join-Path $SourceDirectory "release-manifest.json"
    if (Test-Path -LiteralPath $srcDirManifestPath -PathType Leaf) {
        try {
            $srcDirManObj = (Get-Content -LiteralPath $srcDirManifestPath -Raw -Encoding UTF8) | ConvertFrom-Json
            if ($null -ne $srcDirManObj -and $null -ne $srcDirManObj.PSObject.Properties["prebuilt"] -and ($srcDirManObj.prebuilt -eq $true)) {
                $srcDirPrebuilt = $true
            }
        } catch {}
    }
    if ($srcDirPrebuilt) {
        Invoke-SamAttRobocopyMirror -SourceDir $SourceDirectory -DestDir $stagedSrcDir -IncludeApprovedConfigTemplates -LogFilePath $LogFilePath -FailureCode "SOURCE_COPY_FAILED"
    } else {
        Invoke-SamAttRobocopyMirror -SourceDir $SourceDirectory -DestDir $stagedSrcDir -ExcludeNodeModules -IncludeApprovedConfigTemplates -LogFilePath $LogFilePath -FailureCode "SOURCE_COPY_FAILED"
    }
} else {
    if ($resolvedArchivePath -match '\.zip$') {
        if ($null -ne (Get-Command -Name "Assert-SamAttZipEntriesSafe" -CommandType Function -ErrorAction SilentlyContinue)) {
            [void](Assert-SamAttZipEntriesSafe -ZipPath $resolvedArchivePath -FailureCode "ARCHIVE_UNSAFE_ZIP_ENTRY")
        } else {
            Add-Type -AssemblyName System.IO.Compression.FileSystem -ErrorAction SilentlyContinue
            $zipChk = [System.IO.Compression.ZipFile]::OpenRead($resolvedArchivePath)
            try {
                foreach ($zEntry in $zipChk.Entries) {
                    $zName = [string]$zEntry.FullName
                    if ($zName.Contains("..") -or $zName.StartsWith("/") -or $zName.StartsWith("\") -or $zName -match '^[a-zA-Z]:') {
                        throw "ARCHIVE_UNSAFE_ZIP_ENTRY: Unsafe ZIP path entry '$zName' in '$resolvedArchivePath'."
                    }
                }
            } finally {
                $zipChk.Dispose()
            }
        }
        $prevProg = $ProgressPreference
        try {
            $ProgressPreference = "SilentlyContinue"
            Expand-Archive -LiteralPath $resolvedArchivePath -DestinationPath $stagedSrcDir -Force
        } finally {
            $ProgressPreference = $prevProg
        }
    } else {
        [void](Invoke-SamAttNativeCommand -Executable "tar" -Arguments @("-xf", $resolvedArchivePath, "-C", $stagedSrcDir) -WorkingDirectory $stagedSrcDir -LogFilePath $LogFilePath -FailureCode "ARCHIVE_EXTRACT_FAILED")
    }
    $topEntries = @(Get-ChildItem -LiteralPath $stagedSrcDir -Force)
    if ($topEntries.Count -eq 1 -and $topEntries[0].PSIsContainer -and -not (Test-Path -LiteralPath (Join-Path $stagedSrcDir "package.json"))) {
        $innerDir = $topEntries[0].FullName
        $innerPrebuilt = $false
        $innerManPath = Join-Path $innerDir "release-manifest.json"
        if (Test-Path -LiteralPath $innerManPath -PathType Leaf) {
            try {
                $innerManObj = (Get-Content -LiteralPath $innerManPath -Raw -Encoding UTF8) | ConvertFrom-Json
                if ($null -ne $innerManObj -and $null -ne $innerManObj.PSObject.Properties["prebuilt"] -and ($innerManObj.prebuilt -eq $true)) {
                    $innerPrebuilt = $true
                }
            } catch {}
        }
        if ($innerPrebuilt) {
            Invoke-SamAttRobocopyMirror -SourceDir $innerDir -DestDir $stagedSrcDir -IncludeApprovedConfigTemplates -LogFilePath $LogFilePath -FailureCode "ARCHIVE_PROMOTE_FAILED"
        } else {
            Invoke-SamAttRobocopyMirror -SourceDir $innerDir -DestDir $stagedSrcDir -ExcludeNodeModules -IncludeApprovedConfigTemplates -LogFilePath $LogFilePath -FailureCode "ARCHIVE_PROMOTE_FAILED"
        }
        Remove-Item -LiteralPath $innerDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

# Dual-mode package classification from verified metadata and actual contents (never archive filename)
$pkgClassification = Resolve-SamAttPackageDeploymentMode -RootDir $stagedSrcDir -ExpectedCommitSha $TargetCommit -FailureCode "REQUIRED_SOURCE_FILE_MISSING"
$classifyCliRaw = Invoke-SamAttCliStage -NodeExe $nodeRuntime.NodeExe -VerifierRuntime $verifierRuntime -CliArgs @("classify-package", "--package-dir", $stagedSrcDir, "--policy", $ApprovedReleasesPath, "--release-id", $ApprovedReleaseId) -LogFilePath $LogFilePath -FailureCode "PACKAGE_CLASSIFICATION_FAILED"
$classifyCliObj = $classifyCliRaw | ConvertFrom-Json
if ([string]$classifyCliObj.mode -ne [string]$pkgClassification.Mode) {
    throw "PACKAGE_CLASSIFICATION_MISMATCH: Classifier disagreed (PS=$($pkgClassification.Mode), TS=$($classifyCliObj.mode))."
}
Assert-SamAttRequiredFilesComplete -RootDir $stagedSrcDir -PackageMode $pkgClassification.AssertMode -FailureCode "REQUIRED_SOURCE_FILE_MISSING"

$srcManifestPath = Join-Path $stagedSrcDir "release-manifest.json"
if (Test-Path -LiteralPath $srcManifestPath) {
    $srcManifest = Get-Content -LiteralPath $srcManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($srcManifest.commitSha -and $srcManifest.commitSha -ne "unknown" -and ([string]$srcManifest.commitSha).Trim().ToLowerInvariant() -ne $TargetCommit) {
        throw "COMMIT_MISMATCH: Source package release-manifest commitSha '$($srcManifest.commitSha)' != approved '$TargetCommit'."
    }
}
$approvedReleaseCapability = ""
if ($null -ne $approvedEntry.PSObject.Properties["releaseCapability"] -and -not [string]::IsNullOrWhiteSpace([string]$approvedEntry.releaseCapability)) {
    $approvedReleaseCapability = ([string]$approvedEntry.releaseCapability).Trim()
}
$approvedReleaseTag = ""
if ($null -ne $approvedEntry.PSObject.Properties["releaseTag"] -and -not [string]::IsNullOrWhiteSpace([string]$approvedEntry.releaseTag)) {
    $approvedReleaseTag = ([string]$approvedEntry.releaseTag).Trim()
}
$allowLegacyMode = ($approvedReleaseCapability.ToUpperInvariant() -eq "LEGACY_PRE_SCANNER_TIME")
$metadataVerifyResult = Assert-SamAttProvenanceAndScannerManifest `
    -ProvenancePath $resolvedProvenancePath `
    -TargetCommit $TargetCommit `
    -ActualArchiveSha $actualArchiveSha `
    -ScannerManifestPath $resolvedScannerManPath `
    -ExtractedRootDir $stagedSrcDir `
    -ReleaseCapability $approvedReleaseCapability `
    -ExpectedReleaseTag $approvedReleaseTag `
    -AllowLegacyWithoutExternalMetadata:$allowLegacyMode `
    -LogFilePath $LogFilePath

Write-SamAttDeployLog -Message "[Stage 2/6] Mirroring application artifacts into $stagedAppDir (PackageMode=$($pkgClassification.Mode))..." -LogFilePath $LogFilePath -Level "STEP"
if ($pkgClassification.IsPrebuilt) {
    Invoke-SamAttRobocopyMirror -SourceDir $stagedSrcDir -DestDir $stagedAppDir -Mirror -IncludeApprovedConfigTemplates -RequireApprovedConfigTemplates:(-not $allowLegacyMode) -LogFilePath $LogFilePath -FailureCode "STAGE_MIRROR_FAILED"
    Assert-SamAttRequiredFilesComplete -RootDir $stagedAppDir -RequireDist -PackageMode $pkgClassification.AssertMode -FailureCode "REQUIRED_SOURCE_FILE_MISSING"
    if (-not $allowLegacyMode) {
        Assert-SamAttApprovedConfigTemplatesComplete -RootDir $stagedAppDir -ForbidExtraConfigFiles -FailureCode "REQUIRED_CONFIG_TEMPLATE_MISSING"
    }
    Assert-SamAttNoForbiddenRepoArtifacts -RootDir $stagedAppDir -FailureCode "FORBIDDEN_CI_ARTIFACT_IN_STAGING"
    Assert-SamAttSnapshotParity -SourceDir $stagedSrcDir -TargetDir $stagedAppDir -IncludeApprovedConfigTemplates:(-not $allowLegacyMode) -FailureCode "STAGE_SOURCE_PARITY_FAILED"
    [void](Assert-SamAttFileIntegrityManifestValid -RootDir $stagedAppDir -RequireSelfContainedEntries:($pkgClassification.IsSelfContained) -FailureCode "INVALID_INTEGRITY_MANIFEST")
} else {
    Invoke-SamAttRobocopyMirror -SourceDir $stagedSrcDir -DestDir $stagedAppDir -Mirror -ExcludeNodeModules -IncludeApprovedConfigTemplates -RequireApprovedConfigTemplates:(-not $allowLegacyMode) -LogFilePath $LogFilePath -FailureCode "STAGE_MIRROR_FAILED"
    Assert-SamAttRequiredFilesComplete -RootDir $stagedAppDir -PackageMode SOURCE -FailureCode "REQUIRED_SOURCE_FILE_MISSING"
    if (-not $allowLegacyMode) {
        Assert-SamAttApprovedConfigTemplatesComplete -RootDir $stagedAppDir -ForbidExtraConfigFiles -FailureCode "REQUIRED_CONFIG_TEMPLATE_MISSING"
    }
    Assert-SamAttNoForbiddenRepoArtifacts -RootDir $stagedAppDir -FailureCode "FORBIDDEN_CI_ARTIFACT_IN_STAGING"
    Assert-SamAttSnapshotParity -SourceDir $stagedSrcDir -TargetDir $stagedAppDir -IncludeApprovedConfigTemplates:(-not $allowLegacyMode) -FailureCode "STAGE_SOURCE_PARITY_FAILED"
}

$stagedVersion = [string]$approvedEntry.version
$stagedPkgPath = Join-Path $stagedAppDir "package.json"
if (Test-Path -LiteralPath $stagedPkgPath) {
    $pkgObj = Get-Content -LiteralPath $stagedPkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($pkgObj.version) { $stagedVersion = [string]$pkgObj.version }
}

Push-Location $stagedAppDir
try {
    $verificationNodeExe = $nodeRuntime.NodeExe
    if ($pkgClassification.IsPrebuilt) {
        Write-SamAttDeployLog -Message "[Stage 3/6] Verified Prebuilt Path B ($($pkgClassification.Mode)): skipping dev npm ci & Vite build; validating runtime dependencies & dist assets..." -LogFilePath $LogFilePath -Level "STEP"
        [void](Assert-SamAttDistAssetsComplete -RootDir $stagedAppDir -FailureCode "PREBUILT_DIST_ASSET_MISSING")
        if ($pkgClassification.IsSelfContained) {
            [void](Assert-SamAttPrivateRuntimeManifestValid -RootDir $stagedAppDir -FailureCode "PRIVATE_RUNTIME_HASH_MISMATCH")
            $stagedPrivateNode = Join-Path $stagedAppDir "Runtime\Node\node.exe"
            if ((Test-Path -LiteralPath $stagedPrivateNode -PathType Leaf) -and ((Get-Item -LiteralPath $stagedPrivateNode -Force).Length -gt 1048576)) {
                $verificationNodeExe = $stagedPrivateNode
            }
            Test-SamAttNodeModuleIsolation -NodeExe $verificationNodeExe -ExpectedAppDir $stagedAppDir -PackagesToCheck @("dotenv", "express", "mysql2", "tsx") -LogFilePath $LogFilePath
        }
        $stagedTsxLoader    = Join-Path $stagedAppDir "node_modules\tsx\dist\loader.mjs"
        $stagedTsxLoaderUri = if (Test-Path -LiteralPath $stagedTsxLoader -PathType Leaf) {
            ConvertTo-SamAttNodeFileUri -Path $stagedTsxLoader
        } else {
            ConvertTo-SamAttNodeFileUri -Path $verifierRuntime.TsxLoaderPath
        }
        $stagedCli          = Join-Path $stagedAppDir "backend\src\modules\deployment\cli-stage.ts"

        Write-SamAttDeployLog -Message "[Stage 4/6] Running Offline Prebuilt Boot Smoke Verification in Staging..." -LogFilePath $LogFilePath -Level "STEP"
        if (Test-Path -LiteralPath $stagedTsxLoader -PathType Leaf) {
            Test-SamAttPrebuiltBootSmoke -NodeExe $verificationNodeExe -AppRootDir $stagedAppDir -LogFilePath $LogFilePath -FailureCode "PREBUILT_BOOT_SMOKE_FAILED"
        }
    } else {
        Write-SamAttDeployLog -Message "[Stage 3/6] Running npm ci --include=dev in isolated Staging..." -LogFilePath $LogFilePath -Level "STEP"
        Invoke-SamAttCleanDevInstall -NodeRuntime $nodeRuntime -TargetAppDir $stagedAppDir -LogFilePath $LogFilePath -FailureCode "STAGING_NPM_CI_FAILED"
        Assert-BuildToolchainPresent -NodeExe $nodeRuntime.NodeExe -AppRootDir $stagedAppDir -LogFilePath $LogFilePath

        $stagedTsxLoader    = Join-Path $stagedAppDir "node_modules\tsx\dist\loader.mjs"
        $stagedTsxLoaderUri = ConvertTo-SamAttNodeFileUri -Path $stagedTsxLoader
        $stagedCli          = Join-Path $stagedAppDir "backend\src\modules\deployment\cli-stage.ts"

        Write-SamAttDeployLog -Message "[Stage 4/6] Running TypeScript Typecheck & Lint in Staging..." -LogFilePath $LogFilePath -Level "STEP"
        [void](Invoke-SamAttPackageCommand -NodeRuntime $nodeRuntime -Arguments @("run", "typecheck") -WorkingDirectory $stagedAppDir -LogFilePath $LogFilePath -StreamToConsole -FailureCode "STAGING_TYPECHECK_FAILED")
        [void](Invoke-SamAttPackageCommand -NodeRuntime $nodeRuntime -Arguments @("run", "lint") -WorkingDirectory $stagedAppDir -LogFilePath $LogFilePath -StreamToConsole -FailureCode "STAGING_LINT_FAILED")

        if (-not $SkipTests) {
            $testSandbox = New-SamAttIsolatedTestSandbox -NodeExe $nodeRuntime.NodeExe -Prefix "sam_att_stage_test"
            Write-SamAttDeployLog -Message "[Stage 4b/6] Running Automated Tests in Isolated OS Temp Sandbox ($($testSandbox.SandboxDir))..." -LogFilePath $LogFilePath -Level "STEP"
            try {
                [void](Invoke-SamAttPackageCommand -NodeRuntime $nodeRuntime -Arguments @("test") -WorkingDirectory $stagedAppDir -LogFilePath $LogFilePath -StreamToConsole -FailureCode "STAGING_TEST_FAILED")
            } finally {
                Close-SamAttIsolatedTestSandbox -Sandbox $testSandbox
            }
        }

        Write-SamAttDeployLog -Message "[Stage 4c/6] Running Production Vite Build in Staging..." -LogFilePath $LogFilePath -Level "STEP"
        $buildEnvSnap = Save-SamAttProcessEnvSnapshot -Names @("NODE_ENV")
        try {
            $env:NODE_ENV = "production"
            [void](Invoke-SamAttPackageCommand -NodeRuntime $nodeRuntime -Arguments @("run", "build") -WorkingDirectory $stagedAppDir -LogFilePath $LogFilePath -StreamToConsole -FailureCode "STAGING_BUILD_FAILED")
        } finally {
            Restore-SamAttProcessEnvSnapshot -Snapshot $buildEnvSnap
        }
        if (-not (Test-Path -LiteralPath (Join-Path $stagedAppDir "dist\index.html") -PathType Leaf)) {
            throw "STAGING_BUILD_INCOMPLETE: dist\index.html was not produced by Vite build in '$stagedAppDir'."
        }
    }

    Write-SamAttDeployLog -Message "[Stage 5/6] Running Candidate Read-Only DB Compatibility Preflight (no DDL)..." -LogFilePath $LogFilePath -Level "STEP"
    if (Test-Path -LiteralPath $EnvFile) {
        $preflightEnvSnap = Save-SamAttProcessEnvSnapshot -Names @("SAM_ATT_ENV_PATH", "NODE_ENV", "SAM_ATT_DB_ENGINE", "SAM_ATT_SQLITE_PATH", "SAM_ATT_TEST_ISOLATION")
        try {
            $env:SAM_ATT_ENV_PATH = $EnvFile
            $rawEnvContent = [System.IO.File]::ReadAllText($EnvFile, [System.Text.Encoding]::UTF8)
            if ($rawEnvContent -match '(?m)^\s*NODE_ENV\s*=') {
                Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue
            } else {
                $env:NODE_ENV = "production"
            }
            Remove-Item Env:SAM_ATT_DB_ENGINE -ErrorAction SilentlyContinue
            Remove-Item Env:SAM_ATT_SQLITE_PATH -ErrorAction SilentlyContinue
            Remove-Item Env:SAM_ATT_TEST_ISOLATION -ErrorAction SilentlyContinue
            $preflightRes = Invoke-SamAttNativeCommand -Executable $verificationNodeExe -Arguments @("--import", $stagedTsxLoaderUri, "backend/src/database/cli-preflight.ts", "--json") -WorkingDirectory $stagedAppDir -LogFilePath $LogFilePath -AllowNonZeroExit -FailureCode "STAGING_DB_PREFLIGHT_FAILED"
            $preflightObj = $null
            if (-not [string]::IsNullOrWhiteSpace($preflightRes.StdOut)) {
                $preflightObj = ConvertFrom-SamAttStrictJsonOutput -ProcessResult $preflightRes -RequireObject -Context "StageBuild-DbPreflight" -FailureCode "STAGING_DB_PREFLIGHT_JSON"
            }
            $hasPendingMigrations = ($null -ne $preflightObj) -and ($null -ne $preflightObj.PSObject.Properties["pendingMigrations"]) -and ($null -ne $preflightObj.pendingMigrations) -and (@($preflightObj.pendingMigrations).Count -gt 0)
            if ($hasPendingMigrations) {
                $pendingCsv = (@($preflightObj.pendingMigrations) -join ', ')
                throw "DB_SCHEMA_CHANGE_BLOCKED: Candidate release introduces pending migrations ($pendingCsv). Stage_Build_Sam_Att.ps1 never executes DDL; run Upgrade_Production_Safe.ps1 with -ApproveSchemaMigration and -ApprovedMigrations '$pendingCsv' before staging. Log: $LogFilePath"
            }
            if ($preflightRes.ExitCode -ne 0 -or $null -eq $preflightObj -or -not $preflightObj.ok) {
                throw "STAGING_DB_PREFLIGHT_FAILED: Candidate database preflight failed (ExitCode=$($preflightRes.ExitCode)). Log: $LogFilePath"
            }
        } finally {
            Restore-SamAttProcessEnvSnapshot -Snapshot $preflightEnvSnap
        }
    }

    Assert-SamAttNoForbiddenRepoArtifacts -RootDir $stagedAppDir -FailureCode "FORBIDDEN_CI_ARTIFACT_IN_STAGING"
    if (-not $allowLegacyMode) {
        Assert-SamAttApprovedConfigTemplatesComplete -RootDir $stagedAppDir -ForbidExtraConfigFiles -FailureCode "REQUIRED_CONFIG_TEMPLATE_MISSING"
    }
    Write-SamAttDeployLog -Message "[Stage 6/6] Writing Verified release-manifest.json and staged-verification.json..." -LogFilePath $LogFilePath -Level "STEP"
    $currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $builderName = if ($null -ne $currentUser -and $currentUser.Name) { $currentUser.Name } else { $env:USERNAME }
    $builderSid  = if ($null -ne $currentUser -and $currentUser.User) { $currentUser.User.Value } else { "" }

    $writeArgs = @(
        "--import", $stagedTsxLoaderUri,
        $stagedCli,
        "write-staged",
        "--policy", $ApprovedReleasesPath,
        "--staged-dir", $canonicalStagedDir,
        "--release-id", $ApprovedReleaseId,
        "--commit-sha", $TargetCommit,
        "--artifact-sha", $actualArchiveSha,
        "--version", $stagedVersion,
        "--provenance", "Stage_Build_Sam_Att.ps1",
        "--active-app-dir", $AppDir,
        "--builder-user", $builderName,
        "--builder-sid", $builderSid,
        "--package-mode", $pkgClassification.Mode,
        "--file-integrity-verified", ($(if ($pkgClassification.IsPrebuilt) { "true" } else { "false" })),
        "--metadata-mode", $metadataVerifyResult.Mode,
        "--provenance-verified", ($(if ($metadataVerifyResult.ProvenanceVerified) { "true" } else { "false" })),
        "--scanner-manifest-verified", ($(if ($metadataVerifyResult.ScannerManifestVerified) { "true" } else { "false" }))
    )
    if (Test-Path -LiteralPath $stageAncestryProofPath -PathType Leaf) {
        $writeArgs += @("--ancestry-proof-file", $stageAncestryProofPath)
    }
    [void](Invoke-SamAttNativeCommand -Executable $verificationNodeExe -Arguments $writeArgs -WorkingDirectory $stagedAppDir -LogFilePath $LogFilePath -FailureCode "STAGED_VERIFICATION_WRITE_FAILED")
} finally {
    Pop-Location
}

$outPayload = [ordered]@{
    ok                       = $true
    stagedReleaseDir         = $canonicalStagedDir
    stagedAppDir             = $stagedAppDir
    approvedRelease          = $ApprovedReleaseId
    commitSha                = $TargetCommit
    artifactSha256           = $actualArchiveSha
    version                  = $stagedVersion
    builtAsSystem            = $false
    packageMode              = $pkgClassification.Mode
    prebuiltVerified         = [bool]$pkgClassification.IsPrebuilt
    selfContained            = [bool]$pkgClassification.IsSelfContained
    metadataVerificationMode = $metadataVerifyResult.Mode
    provenanceVerified       = [bool]$metadataVerifyResult.ProvenanceVerified
    scannerManifestVerified  = [bool]$metadataVerifyResult.ScannerManifestVerified
    logFilePath              = $LogFilePath
}
$outJsonText = $outPayload | ConvertTo-Json -Depth 5

if (-not [string]::IsNullOrWhiteSpace($ResultJsonPath)) {
    $resParent = Split-Path -Parent $ResultJsonPath
    if (-not [string]::IsNullOrWhiteSpace($resParent) -and -not (Test-Path -LiteralPath $resParent)) {
        New-Item -ItemType Directory -Path $resParent -Force | Out-Null
    }
    [System.IO.File]::WriteAllText($ResultJsonPath, ($outJsonText + "`r`n"), [System.Text.UTF8Encoding]::new($false))
}

if ($Json -and [string]::IsNullOrWhiteSpace($ResultJsonPath)) {
    Write-Output $outJsonText
} else {
    Write-SamAttDeployLog -Message "[PASS] Staged build & verification ready at: $canonicalStagedDir (Commit=$TargetCommit, Log=$LogFilePath)" -LogFilePath $LogFilePath -Level "SUCCESS"
}
} catch {
    $stageErrMsg = $_.Exception.Message
    Write-SamAttDeployLog -Message "[ERROR] Isolated staging aborted before touching Active App or Service: $stageErrMsg" -LogFilePath $LogFilePath -Level "ERROR"
    Write-SamAttDeployLog -Message "[SUMMARY] Outcome=STAGING_ABORTED | ActiveApp=UNTOUCHED | Database=UNTOUCHED | Service=UNTOUCHED | Log=$LogFilePath" -LogFilePath $LogFilePath -Level "ERROR"
    if ($Json -and [string]::IsNullOrWhiteSpace($ResultJsonPath)) {
        $safeStageErr = Protect-SamAttLogText -Text $stageErrMsg
        $stageErrCode = "STAGING_FAILED"
        if ($safeStageErr -match '^([A-Z][A-Z0-9_]+)\s*:') {
            $stageErrCode = $Matches[1]
        }
        $errPayload = [ordered]@{
            ok          = $false
            errorCode   = $stageErrCode
            error       = $safeStageErr
            logFilePath = $LogFilePath
        }
        Write-Output ($errPayload | ConvertTo-Json -Depth 5)
        Restore-SamAttStageJsonStdoutSuppress
        exit 1
    }
    throw
} finally {
    Restore-SamAttStageJsonStdoutSuppress
}
exit 0
