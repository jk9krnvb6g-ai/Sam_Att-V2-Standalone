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
    [string]$ApprovedReleaseId = "",
    [string]$TargetCommit = "",
    [string]$Branch = "main",
    [string]$RepositoryUrl = "",
    [string]$SourceArchivePath = "",
    [string]$SourceDirectory = "",
    [string]$NodeExecutablePath = "",
    [string]$StagedReleaseDir = "",
    [string]$LogFilePath = "",
    [string]$ResultJsonPath = "",
    [switch]$SkipTests,
    [switch]$Json,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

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

$bootstrapHelper = Join-Path $PSScriptRoot "BootstrapRuntime.ps1"
if (-not (Test-Path -LiteralPath $bootstrapHelper)) {
    throw "BOOTSTRAP_HELPER_MISSING: Could not find scripts\BootstrapRuntime.ps1"
}
. $bootstrapHelper

function Assert-NoReparsePoint {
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
    $prevNodeEnv      = $env:NODE_ENV
    $prevOmitLower    = $env:npm_config_omit
    $prevOmitUpper    = $env:NPM_CONFIG_OMIT
    $prevIncludeLower = $env:npm_config_include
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
        if ($null -eq $prevNodeEnv) { Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue } else { $env:NODE_ENV = $prevNodeEnv }
        if ($null -eq $prevOmitLower) { Remove-Item Env:npm_config_omit -ErrorAction SilentlyContinue } else { $env:npm_config_omit = $prevOmitLower }
        if ($null -eq $prevOmitUpper) { Remove-Item Env:NPM_CONFIG_OMIT -ErrorAction SilentlyContinue } else { $env:NPM_CONFIG_OMIT = $prevOmitUpper }
        if ($null -eq $prevIncludeLower) { Remove-Item Env:npm_config_include -ErrorAction SilentlyContinue } else { $env:npm_config_include = $prevIncludeLower }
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
        $canCheckModules = ($existing.RuntimeDir -ne $ToolkitRoot) -or (Test-Path -LiteralPath (Join-Path $ToolkitRoot "node_modules\tsx\dist\loader.mjs"))
        if ($canCheckModules) {
            Test-SamAttNodeModuleIsolation -NodeExe $NodeRuntime.NodeExe -ExpectedAppDir $existing.RuntimeDir -PackagesToCheck @("tsx", "dotenv") -LogFilePath $LogFilePath
            return $existing
        }
    }

    if (-not (Test-Path -LiteralPath $toolkitPkg) -or -not (Test-Path -LiteralPath $toolkitLock) -or -not (Test-Path -LiteralPath $toolkitCli)) {
        throw "BOOTSTRAP_SOURCE_MISSING: Cannot bootstrap verifier runtime because ToolkitRoot '$ToolkitRoot' is missing package.json, package-lock.json, or cli-stage.ts."
    }

    $bootstrapDir = Join-Path $DeploymentsDir "bootstrap\runtime"
    $bootstrapStamp = Join-Path $bootstrapDir ".bootstrap-stamp.json"
    $desiredLockSha = (Get-FileHash -LiteralPath $toolkitLock -Algorithm SHA256).Hash.ToLowerInvariant()
    $desiredCliSha  = (Get-FileHash -LiteralPath $toolkitCli -Algorithm SHA256).Hash.ToLowerInvariant()

    $needsBootstrapInstall = $true
    if ((Test-SamAttRuntimeComplete -CandidateDir $bootstrapDir) -and (Test-Path -LiteralPath $bootstrapStamp)) {
        try {
            $stampObj = Get-Content -LiteralPath $bootstrapStamp -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($stampObj.lockSha256 -eq $desiredLockSha -and $stampObj.cliSha256 -eq $desiredCliSha) {
                $needsBootstrapInstall = $false
            }
        } catch {}
    }

    if ($needsBootstrapInstall) {
        Write-SamAttDeployLog -Message "Bootstrapping isolated verifier runtime at $bootstrapDir (SAM-DEV V1.2 P0-02)..." -LogFilePath $LogFilePath -Level "STEP"
        Invoke-SamAttRobocopyMirror -SourceDir $ToolkitRoot -DestDir $bootstrapDir -Mirror -ExcludeNodeModules -LogFilePath $LogFilePath -FailureCode "BOOTSTRAP_MIRROR_FAILED"
        Assert-SamAttRequiredFilesComplete -RootDir $bootstrapDir -FailureCode "BOOTSTRAP_SOURCE_INCOMPLETE"
        Invoke-SamAttCleanDevInstall -NodeRuntime $NodeRuntime -TargetAppDir $bootstrapDir -LogFilePath $LogFilePath -FailureCode "BOOTSTRAP_NPM_CI_FAILED"
        Test-SamAttNodeModuleIsolation -NodeExe $NodeRuntime.NodeExe -ExpectedAppDir $bootstrapDir -PackagesToCheck @("tsx", "dotenv") -LogFilePath $LogFilePath
        $stampPayload = [ordered]@{
            createdAt  = (Get-Date).ToUniversalTime().ToString("o")
            lockSha256 = $desiredLockSha
            cliSha256  = $desiredCliSha
        }
        [System.IO.File]::WriteAllText($bootstrapStamp, (($stampPayload | ConvertTo-Json -Depth 3) + "`r`n"), [System.Text.UTF8Encoding]::new($false))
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
    } else {
        Write-Host "[DRY-RUN] $($dryPayload.message)" -ForegroundColor Yellow
    }
    exit 0
}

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

if ([string]::IsNullOrWhiteSpace($resolvedArchivePath) -and -not [string]::IsNullOrWhiteSpace([string]$approvedEntry.artifactUrl)) {
    $artifactUrl = ([string]$approvedEntry.artifactUrl).Trim()
    if ($artifactUrl -notmatch '^https://') {
        throw "INSECURE_ARTIFACT_URL: artifactUrl must start with https:// (got '$artifactUrl')."
    }
    if (-not (Test-Path -LiteralPath $ArtifactsDir)) {
        New-Item -ItemType Directory -Path $ArtifactsDir -Force | Out-Null
    }
    Assert-NoReparsePoint -TargetPath $ArtifactsDir
    $safeZipName = (($ApprovedReleaseId -replace '[^a-zA-Z0-9._-]', '_') + "_" + $TargetCommit.Substring(0, 8) + ".zip")
    $downloadedZip = Join-Path $ArtifactsDir $safeZipName
    $tempDownload  = "$downloadedZip.download_$PID"
    Initialize-Tls12PlusClientProtocol
    Write-SamAttDeployLog -Message "Downloading verified release archive from '$artifactUrl'..." -LogFilePath $LogFilePath -Level "STEP"
    try {
        Invoke-WebRequest -Uri $artifactUrl -OutFile $tempDownload -UseBasicParsing -TimeoutSec 180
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
    } finally {
        Remove-Item -LiteralPath $tempDownload -Force -ErrorAction SilentlyContinue
    }
}

if ([string]::IsNullOrWhiteSpace($resolvedArchivePath)) {
    throw "ARTIFACT_ARCHIVE_REQUIRED: Approved release '$ApprovedReleaseId' requires a verified release archive (-SourceArchivePath, $ArtifactsDir\${ApprovedReleaseId}.zip, or approvedEntry.artifactUrl)."
}
if (-not (Test-Path -LiteralPath $resolvedArchivePath -PathType Leaf)) {
    throw "ARTIFACT_ARCHIVE_NOT_FOUND: Archive '$resolvedArchivePath' not found."
}
Assert-NoReparsePoint -TargetPath $resolvedArchivePath
$actualArchiveSha = (Get-FileHash -LiteralPath $resolvedArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualArchiveSha -ne $expectedArchiveSha) {
    throw "ARTIFACT_SHA256_MISMATCH: Expected archive SHA-256 '$expectedArchiveSha', got '$actualArchiveSha'."
}

Write-SamAttDeployLog -Message "[Stage 1/6] Staging verified source (ArchiveSHA=$actualArchiveSha, Commit=$TargetCommit) into $stagedSrcDir..." -LogFilePath $LogFilePath -Level "STEP"
if (-not [string]::IsNullOrWhiteSpace($SourceDirectory)) {
    Assert-NoReparsePoint -TargetPath $SourceDirectory
    if (-not (Test-Path -LiteralPath (Join-Path $SourceDirectory "package.json"))) {
        throw "SOURCE_DIR_INVALID: '$SourceDirectory' does not contain package.json."
    }
    Invoke-SamAttRobocopyMirror -SourceDir $SourceDirectory -DestDir $stagedSrcDir -ExcludeNodeModules -LogFilePath $LogFilePath -FailureCode "SOURCE_COPY_FAILED"
} else {
    if ($resolvedArchivePath -match '\.zip$') {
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
        Invoke-SamAttRobocopyMirror -SourceDir $innerDir -DestDir $stagedSrcDir -ExcludeNodeModules -LogFilePath $LogFilePath -FailureCode "ARCHIVE_PROMOTE_FAILED"
        Remove-Item -LiteralPath $innerDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

Assert-SamAttRequiredFilesComplete -RootDir $stagedSrcDir -FailureCode "REQUIRED_SOURCE_FILE_MISSING"

$srcManifestPath = Join-Path $stagedSrcDir "release-manifest.json"
if (Test-Path -LiteralPath $srcManifestPath) {
    $srcManifest = Get-Content -LiteralPath $srcManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($srcManifest.commitSha -and $srcManifest.commitSha -ne "unknown" -and ([string]$srcManifest.commitSha).Trim().ToLowerInvariant() -ne $TargetCommit) {
        throw "COMMIT_MISMATCH: Source package release-manifest commitSha '$($srcManifest.commitSha)' != approved '$TargetCommit'."
    }
}

Write-SamAttDeployLog -Message "[Stage 2/6] Mirroring clean application source into $stagedAppDir (root-scoped exclusions)..." -LogFilePath $LogFilePath -Level "STEP"
Invoke-SamAttRobocopyMirror -SourceDir $stagedSrcDir -DestDir $stagedAppDir -Mirror -ExcludeNodeModules -LogFilePath $LogFilePath -FailureCode "STAGE_MIRROR_FAILED"
Assert-SamAttRequiredFilesComplete -RootDir $stagedAppDir -FailureCode "REQUIRED_SOURCE_FILE_MISSING"
Assert-SamAttSnapshotParity -SourceDir $stagedSrcDir -TargetDir $stagedAppDir -FailureCode "STAGE_SOURCE_PARITY_FAILED"

$stagedVersion = [string]$approvedEntry.version
$stagedPkgPath = Join-Path $stagedAppDir "package.json"
if (Test-Path -LiteralPath $stagedPkgPath) {
    $pkgObj = Get-Content -LiteralPath $stagedPkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($pkgObj.version) { $stagedVersion = [string]$pkgObj.version }
}

Push-Location $stagedAppDir
try {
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
        Write-SamAttDeployLog -Message "[Stage 4b/6] Running Automated Tests in Isolated SQLite Sandbox..." -LogFilePath $LogFilePath -Level "STEP"
        $tmpSqlite = Join-Path $canonicalStagedDir "stage_test_sandbox.sqlite"
        $tmpEnv    = Join-Path $canonicalStagedDir "stage_test_sandbox.env"
        $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        $secretBytes = New-Object byte[] 32
        $rng.GetBytes($secretBytes)
        $ephemeralJwt = ([System.BitConverter]::ToString($secretBytes)).Replace("-", "").ToLowerInvariant()
        $rng.GetBytes($secretBytes)
        $ephemeralScanner = ([System.BitConverter]::ToString($secretBytes)).Replace("-", "").ToLowerInvariant()
        $rng.Dispose()
        @(
            "NODE_ENV=test",
            "SAM_ATT_TEST_ISOLATION=true",
            "SAM_ATT_DB_ENGINE=sqlite_sandbox",
            "SAM_ATT_DATA_MODE=REAL",
            "SAM_ATT_DB_HOST=127.0.0.1",
            "SAM_ATT_SQLITE_PATH=$tmpSqlite",
            "JWT_SECRET=$ephemeralJwt",
            "SCANNER_INGEST_SHARED_TOKEN=$ephemeralScanner"
        ) -join "`r`n" | Set-Content -LiteralPath $tmpEnv -Encoding ASCII

        $prevNodeEnv = $env:NODE_ENV
        $prevTestIso = $env:SAM_ATT_TEST_ISOLATION
        $prevDbEng   = $env:SAM_ATT_DB_ENGINE
        $prevDbHost  = $env:SAM_ATT_DB_HOST
        $prevSqlite  = $env:SAM_ATT_SQLITE_PATH
        $prevEnvPath = $env:SAM_ATT_ENV_PATH
        $prevJwt     = $env:JWT_SECRET
        $prevScanner = $env:SCANNER_INGEST_SHARED_TOKEN
        try {
            $env:NODE_ENV                    = "test"
            $env:SAM_ATT_TEST_ISOLATION      = "true"
            $env:SAM_ATT_DB_ENGINE           = "sqlite_sandbox"
            $env:SAM_ATT_DB_HOST             = "127.0.0.1"
            $env:SAM_ATT_SQLITE_PATH         = $tmpSqlite
            $env:SAM_ATT_ENV_PATH            = $tmpEnv
            $env:JWT_SECRET                  = $ephemeralJwt
            $env:SCANNER_INGEST_SHARED_TOKEN = $ephemeralScanner
            [void](Invoke-SamAttPackageCommand -NodeRuntime $nodeRuntime -Arguments @("test") -WorkingDirectory $stagedAppDir -LogFilePath $LogFilePath -StreamToConsole -FailureCode "STAGING_TEST_FAILED")
        } finally {
            $env:NODE_ENV                    = $prevNodeEnv
            $env:SAM_ATT_TEST_ISOLATION      = $prevTestIso
            $env:SAM_ATT_DB_ENGINE           = $prevDbEng
            $env:SAM_ATT_DB_HOST             = $prevDbHost
            $env:SAM_ATT_SQLITE_PATH         = $prevSqlite
            $env:SAM_ATT_ENV_PATH            = $prevEnvPath
            $env:JWT_SECRET                  = $prevJwt
            $env:SCANNER_INGEST_SHARED_TOKEN = $prevScanner
            Remove-Item -LiteralPath $tmpSqlite, $tmpEnv -Force -ErrorAction SilentlyContinue
        }
    }

    Write-SamAttDeployLog -Message "[Stage 4c/6] Running Production Vite Build in Staging..." -LogFilePath $LogFilePath -Level "STEP"
    $prevBuildEnv = $env:NODE_ENV
    try {
        $env:NODE_ENV = "production"
        [void](Invoke-SamAttPackageCommand -NodeRuntime $nodeRuntime -Arguments @("run", "build") -WorkingDirectory $stagedAppDir -LogFilePath $LogFilePath -StreamToConsole -FailureCode "STAGING_BUILD_FAILED")
    } finally {
        if ($null -eq $prevBuildEnv) { Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue } else { $env:NODE_ENV = $prevBuildEnv }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $stagedAppDir "dist\index.html") -PathType Leaf)) {
        throw "STAGING_BUILD_INCOMPLETE: dist\index.html was not produced by Vite build in '$stagedAppDir'."
    }

    Write-SamAttDeployLog -Message "[Stage 5/6] Running Candidate Read-Only DB Compatibility Preflight (no DDL)..." -LogFilePath $LogFilePath -Level "STEP"
    if (Test-Path -LiteralPath $EnvFile) {
        $prevEnvPath2 = $env:SAM_ATT_ENV_PATH
        $prevNodeEnv2 = $env:NODE_ENV
        $prevDbEng2   = $env:SAM_ATT_DB_ENGINE
        $prevSqlite2  = $env:SAM_ATT_SQLITE_PATH
        $prevTestIso2 = $env:SAM_ATT_TEST_ISOLATION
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
            $preflightRes = Invoke-SamAttNativeCommand -Executable $nodeRuntime.NodeExe -Arguments @("--import", $stagedTsxLoaderUri, "backend/src/database/cli-preflight.ts", "--json") -WorkingDirectory $stagedAppDir -LogFilePath $LogFilePath -AllowNonZeroExit -FailureCode "STAGING_DB_PREFLIGHT_FAILED"
            $preflightObj = $null
            if (-not [string]::IsNullOrWhiteSpace($preflightRes.StdOut)) {
                try { $preflightObj = ($preflightRes.StdOut | Out-String) | ConvertFrom-Json } catch {}
            }
            if ($null -ne $preflightObj -and $preflightObj.pendingMigrations -and $preflightObj.pendingMigrations.Count -gt 0) {
                throw "DB_SCHEMA_CHANGE_BLOCKED: Candidate release introduces pending migrations ($($preflightObj.pendingMigrations -join ', ')). Log: $LogFilePath"
            }
            if ($preflightRes.ExitCode -ne 0 -or $null -eq $preflightObj -or -not $preflightObj.ok) {
                throw "STAGING_DB_PREFLIGHT_FAILED: Candidate database preflight failed (ExitCode=$($preflightRes.ExitCode)). Log: $LogFilePath"
            }
        } finally {
            if ($null -eq $prevEnvPath2) { Remove-Item Env:SAM_ATT_ENV_PATH -ErrorAction SilentlyContinue } else { $env:SAM_ATT_ENV_PATH = $prevEnvPath2 }
            if ($null -eq $prevNodeEnv2) { Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue } else { $env:NODE_ENV = $prevNodeEnv2 }
            if ($null -eq $prevDbEng2) { Remove-Item Env:SAM_ATT_DB_ENGINE -ErrorAction SilentlyContinue } else { $env:SAM_ATT_DB_ENGINE = $prevDbEng2 }
            if ($null -eq $prevSqlite2) { Remove-Item Env:SAM_ATT_SQLITE_PATH -ErrorAction SilentlyContinue } else { $env:SAM_ATT_SQLITE_PATH = $prevSqlite2 }
            if ($null -eq $prevTestIso2) { Remove-Item Env:SAM_ATT_TEST_ISOLATION -ErrorAction SilentlyContinue } else { $env:SAM_ATT_TEST_ISOLATION = $prevTestIso2 }
        }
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
        "--builder-sid", $builderSid
    )
    [void](Invoke-SamAttNativeCommand -Executable $nodeRuntime.NodeExe -Arguments $writeArgs -WorkingDirectory $stagedAppDir -LogFilePath $LogFilePath -FailureCode "STAGED_VERIFICATION_WRITE_FAILED")
} finally {
    Pop-Location
}

$outPayload = [ordered]@{
    ok               = $true
    stagedReleaseDir = $canonicalStagedDir
    stagedAppDir     = $stagedAppDir
    approvedRelease  = $ApprovedReleaseId
    commitSha        = $TargetCommit
    artifactSha256   = $actualArchiveSha
    version          = $stagedVersion
    builtAsSystem    = $false
    logFilePath      = $LogFilePath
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
exit 0
