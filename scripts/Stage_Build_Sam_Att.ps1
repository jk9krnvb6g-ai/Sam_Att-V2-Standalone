<#
.SYNOPSIS
    Sam_Att V2 Standalone - Unprivileged Isolated Staging, Build, Test & Verification Script
.DESCRIPTION
    Implements SAM-DEV V1.2 P0-01, P0-02, P0-03, and P0-05:
    - MUST NEVER run as NT AUTHORITY\SYSTEM (S-1-5-18). Runs under unprivileged SamAttBuilder
      or non-SYSTEM interactive operator.
    - Stages approved immutable commits or verified release archives into isolated
      D:\Deployments\Sam_Att\staging\<releaseId> completely outside Active D:\WebApps\Sam_Att\App.
    - Does NOT depend on .git inside Active D:\WebApps\Sam_Att\App.
    - Runs npm ci, typecheck, lint, isolated SQLite sandbox tests, Vite build, and candidate
      read-only DB compatibility preflight (cli-preflight.ts) inside Staging ONLY.
    - Writes release-manifest.json and staged-verification.json (.sha256) strictly from verified
      source commit SHA and artifact SHA-256. Any failure leaves Active App and Service untouched.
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

function Resolve-NodeExecutableSafe {
    param([string]$ExplicitPath)
    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
        if (-not (Test-Path -LiteralPath $ExplicitPath)) {
            throw "NODE_EXECUTABLE_NOT_FOUND: -NodeExecutablePath '$ExplicitPath' does not exist."
        }
        return (Resolve-Path -LiteralPath $ExplicitPath).Path
    }
    if (-not [string]::IsNullOrWhiteSpace($env:NODE_EXECUTABLE_PATH) -and (Test-Path -LiteralPath $env:NODE_EXECUTABLE_PATH)) {
        return (Resolve-Path -LiteralPath $env:NODE_EXECUTABLE_PATH).Path
    }
    foreach ($cand in @("C:\Program Files\nodejs\node.exe", "D:\Program Files\nodejs\node.exe")) {
        if (Test-Path -LiteralPath $cand) { return $cand }
    }
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($null -ne $cmd) { return $cmd.Source }
    throw "NODE_NOT_FOUND: Node.js executable could not be located."
}

function Invoke-NativeCliSafe {
    param(
        [Parameter(Mandatory = $true)][string]$Executable,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [Parameter(Mandatory = $true)][string]$FailureCode
    )
    & $Executable @Arguments
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0) {
        throw "${FailureCode}: Command '$Executable $($Arguments -join ' ')' exited with code $exitCode."
    }
}

$AppDir       = Join-Path $SamAttRoot "App"
$ConfigDir    = Join-Path $SamAttRoot "Config"
$EnvFile      = Join-Path $ConfigDir ".env"
$StagingRoot  = Join-Path $DeploymentsDir "staging"
$isDryRunMode = ($DryRun -or $WhatIfPreference)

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
        message         = "DryRun: Would stage source outside $AppDir, verify archive/commit SHA, run npm ci/typecheck/lint/sandbox-test/build, run candidate DB preflight, and write staged-verification.json."
    }
    if ($Json) {
        Write-Output ($dryPayload | ConvertTo-Json -Depth 4)
    } else {
        Write-Host "[DRY-RUN] $($dryPayload.message)" -ForegroundColor Yellow
    }
    exit 0
}

$resolvedNodeExe = Resolve-NodeExecutableSafe -ExplicitPath $NodeExecutablePath
$resolvedNodeDir = Split-Path -Parent $resolvedNodeExe
$resolvedNpmCmd  = Join-Path $resolvedNodeDir "npm.cmd"
if (-not (Test-Path -LiteralPath $resolvedNpmCmd)) {
    $npmInPath = Get-Command npm -ErrorAction SilentlyContinue
    $resolvedNpmCmd = if ($null -ne $npmInPath) { $npmInPath.Source } else { "npm" }
}
$env:NODE_EXECUTABLE_PATH = $resolvedNodeExe
if (-not [string]::IsNullOrWhiteSpace($resolvedNodeDir) -and (Test-Path -LiteralPath $resolvedNodeDir)) {
    $env:PATH = "${resolvedNodeDir};$($env:PATH)"
}

if (-not (Test-Path -LiteralPath $ApprovedReleasesPath)) {
    throw "POLICY_MISSING: Approved release policy '$ApprovedReleasesPath' not found."
}
Assert-NoReparsePoint -TargetPath $ApprovedReleasesPath

# Locate cli-stage.ts from Active App or script repo root
$cliStageScript = Join-Path $AppDir "backend\src\modules\deployment\cli-stage.ts"
if (-not (Test-Path -LiteralPath $cliStageScript)) {
    $cliStageScript = Join-Path (Split-Path -Parent $PSScriptRoot) "backend\src\modules\deployment\cli-stage.ts"
}
if (-not (Test-Path -LiteralPath $cliStageScript)) {
    throw "STAGE_CLI_MISSING: Could not locate backend\src\modules\deployment\cli-stage.ts"
}

$approvedEntry = $null
if (-not [string]::IsNullOrWhiteSpace($ApprovedReleaseId)) {
    $verifyArgs = @("--import", "tsx", $cliStageScript, "verify-release", "--policy", $ApprovedReleasesPath, "--release-id", $ApprovedReleaseId)
    if (-not [string]::IsNullOrWhiteSpace($SourceArchivePath)) {
        Assert-NoReparsePoint -TargetPath $SourceArchivePath
        $verifyArgs += @("--archive", $SourceArchivePath)
    }
    $verifyJsonRaw = & $resolvedNodeExe @verifyArgs
    if ($LASTEXITCODE -ne 0) {
        throw "RELEASE_POLICY_VERIFICATION_FAILED: cli-stage verify-release rejected '$ApprovedReleaseId'."
    }
    $verifyObj = $verifyJsonRaw | ConvertFrom-Json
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
} else {
    throw "APPROVED_RELEASE_ID_REQUIRED: Stage_Build_Sam_Att.ps1 requires -ApprovedReleaseId from approved-releases.json."
}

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

$actualArchiveSha = ([string]$approvedEntry.artifactSha256).Trim().ToLowerInvariant()

Write-Host "[Stage 1/6] Staging immutable source into $stagedSrcDir (Commit=$TargetCommit)..." -ForegroundColor Cyan
if (-not [string]::IsNullOrWhiteSpace($SourceArchivePath)) {
    if (-not (Test-Path -LiteralPath $SourceArchivePath)) {
        throw "ARTIFACT_ARCHIVE_NOT_FOUND: Archive '$SourceArchivePath' not found."
    }
    $actualArchiveSha = (Get-FileHash -LiteralPath $SourceArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualArchiveSha -ne ([string]$approvedEntry.artifactSha256).Trim().ToLowerInvariant()) {
        throw "ARTIFACT_SHA256_MISMATCH: Expected archive SHA-256 '$($approvedEntry.artifactSha256)', got '$actualArchiveSha'."
    }
    if ($SourceArchivePath -match '\.zip$') {
        Expand-Archive -LiteralPath $SourceArchivePath -DestinationPath $stagedSrcDir -Force
    } else {
        Invoke-NativeCliSafe -Executable "tar" -Arguments @("-xf", $SourceArchivePath, "-C", $stagedSrcDir) -FailureCode "ARCHIVE_EXTRACT_FAILED"
    }
    # If zip extracted a single top-level wrapper folder, promote its contents cleanly
    $topEntries = @(Get-ChildItem -LiteralPath $stagedSrcDir -Force)
    if ($topEntries.Count -eq 1 -and $topEntries[0].PSIsContainer -and -not (Test-Path -LiteralPath (Join-Path $stagedSrcDir "package.json"))) {
        $innerDir = $topEntries[0].FullName
        & robocopy $innerDir $stagedSrcDir /E /MOVE /NFL /NDL /NJH /NJS /NC /NS | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "ARCHIVE_PROMOTE_FAILED: Robocopy exited with $LASTEXITCODE" }
        $global:LASTEXITCODE = 0
        Remove-Item -LiteralPath $innerDir -Recurse -Force -ErrorAction SilentlyContinue
    }
} elseif (-not [string]::IsNullOrWhiteSpace($SourceDirectory)) {
    Assert-NoReparsePoint -TargetPath $SourceDirectory
    if (-not (Test-Path -LiteralPath (Join-Path $SourceDirectory "package.json"))) {
        throw "SOURCE_DIR_INVALID: '$SourceDirectory' does not contain package.json."
    }
    & robocopy $SourceDirectory $stagedSrcDir /E /XJ /XD ".git" "node_modules" "Config" "Certs" "Logs" /NFL /NDL /NJH /NJS /NC /NS | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "SOURCE_COPY_FAILED: Robocopy exited with $LASTEXITCODE" }
    $global:LASTEXITCODE = 0
} else {
    if ([string]::IsNullOrWhiteSpace($RepositoryUrl)) {
        throw "REPOSITORY_URL_MISSING: No SourceArchivePath, SourceDirectory, or RepositoryUrl specified."
    }
    Invoke-NativeCliSafe -Executable "git" -Arguments @("clone", "--no-checkout", "--branch", $Branch, $RepositoryUrl, $stagedSrcDir) -FailureCode "GIT_CLONE_STAGING_FAILED"
    Invoke-NativeCliSafe -Executable "git" -Arguments @("-C", $stagedSrcDir, "fetch", "origin", $Branch) -FailureCode "GIT_FETCH_STAGING_FAILED"
    Invoke-NativeCliSafe -Executable "git" -Arguments @("-C", $stagedSrcDir, "checkout", "--detach", $TargetCommit) -FailureCode "GIT_CHECKOUT_STAGING_FAILED"
    $resolvedHead = (& git -C $stagedSrcDir rev-parse HEAD 2>$null | Select-Object -First 1).Trim().ToLowerInvariant()
    if ($resolvedHead -ne $TargetCommit) {
        throw "COMMIT_MISMATCH: Checked out commit '$resolvedHead' != approved target '$TargetCommit'."
    }
}

# Verify release-manifest.json commit inside source if present
$srcManifestPath = Join-Path $stagedSrcDir "release-manifest.json"
if (Test-Path -LiteralPath $srcManifestPath) {
    $srcManifest = Get-Content -LiteralPath $srcManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($srcManifest.commitSha -and $srcManifest.commitSha -ne "unknown" -and ([string]$srcManifest.commitSha).Trim().ToLowerInvariant() -ne $TargetCommit) {
        throw "COMMIT_MISMATCH: Source package release-manifest commitSha '$($srcManifest.commitSha)' != approved '$TargetCommit'."
    }
}

Write-Host "[Stage 2/6] Mirroring clean application source into $stagedAppDir (without .git, Config, Certs, Logs)..." -ForegroundColor Cyan
& robocopy $stagedSrcDir $stagedAppDir /MIR /XJ /XD ".git" "node_modules" "Config" "Certs" "Logs" /XF ".env" ".env.*" "*.key" "*.crt" "*.sqlite" "*.sqlite-wal" "*.sqlite-shm" /NFL /NDL /NJH /NJS /NC /NS | Out-Null
if ($LASTEXITCODE -ge 8) {
    throw "STAGE_MIRROR_FAILED: Robocopy failed with exit code $LASTEXITCODE."
}
$global:LASTEXITCODE = 0

if (Test-Path -LiteralPath (Join-Path $stagedAppDir ".git")) {
    Remove-Item -LiteralPath (Join-Path $stagedAppDir ".git") -Recurse -Force
}

$stagedVersion = [string]$approvedEntry.version
$stagedPkgPath = Join-Path $stagedAppDir "package.json"
if (Test-Path -LiteralPath $stagedPkgPath) {
    $pkgObj = Get-Content -LiteralPath $stagedPkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($pkgObj.version) { $stagedVersion = [string]$pkgObj.version }
}

Push-Location $stagedAppDir
try {
    Write-Host "[Stage 3/6] Installing dependencies cleanly in Staging (npm ci)..." -ForegroundColor Cyan
    Invoke-NativeCliSafe -Executable $resolvedNpmCmd -Arguments @("ci", "--no-audit", "--no-fund") -FailureCode "STAGING_NPM_CI_FAILED"

    Write-Host "[Stage 4/6] Running Typecheck, Lint & Build in Staging..." -ForegroundColor Cyan
    Invoke-NativeCliSafe -Executable $resolvedNpmCmd -Arguments @("run", "typecheck") -FailureCode "STAGING_TYPECHECK_FAILED"
    Invoke-NativeCliSafe -Executable $resolvedNpmCmd -Arguments @("run", "lint") -FailureCode "STAGING_LINT_FAILED"

    if (-not $SkipTests) {
        Write-Host "[Stage 4b/6] Running Automated Tests in Isolated SQLite Sandbox (disconnnected from prod DB)..." -ForegroundColor Cyan
        $tmpSqlite = Join-Path $canonicalStagedDir "stage_test_sandbox.sqlite"
        $tmpEnv    = Join-Path $canonicalStagedDir "stage_test_sandbox.env"
        @(
            "NODE_ENV=test",
            "SAM_ATT_TEST_ISOLATION=true",
            "SAM_ATT_DB_ENGINE=sqlite_sandbox",
            "SAM_ATT_DATA_MODE=REAL",
            "SAM_ATT_DB_HOST=127.0.0.1",
            "SAM_ATT_SQLITE_PATH=$tmpSqlite"
        ) -join "`r`n" | Set-Content -LiteralPath $tmpEnv -Encoding ASCII

        $prevNodeEnv = $env:NODE_ENV
        $prevTestIso = $env:SAM_ATT_TEST_ISOLATION
        $prevDbEng   = $env:SAM_ATT_DB_ENGINE
        $prevDbHost  = $env:SAM_ATT_DB_HOST
        $prevSqlite  = $env:SAM_ATT_SQLITE_PATH
        $prevEnvPath = $env:SAM_ATT_ENV_PATH
        try {
            $env:NODE_ENV               = "test"
            $env:SAM_ATT_TEST_ISOLATION = "true"
            $env:SAM_ATT_DB_ENGINE      = "sqlite_sandbox"
            $env:SAM_ATT_DB_HOST        = "127.0.0.1"
            $env:SAM_ATT_SQLITE_PATH    = $tmpSqlite
            $env:SAM_ATT_ENV_PATH       = $tmpEnv
            Invoke-NativeCliSafe -Executable $resolvedNpmCmd -Arguments @("test") -FailureCode "STAGING_TEST_FAILED"
        } finally {
            $env:NODE_ENV               = $prevNodeEnv
            $env:SAM_ATT_TEST_ISOLATION = $prevTestIso
            $env:SAM_ATT_DB_ENGINE      = $prevDbEng
            $env:SAM_ATT_DB_HOST        = $prevDbHost
            $env:SAM_ATT_SQLITE_PATH    = $prevSqlite
            $env:SAM_ATT_ENV_PATH       = $prevEnvPath
            Remove-Item -LiteralPath $tmpSqlite, $tmpEnv -Force -ErrorAction SilentlyContinue
        }
    }

    Invoke-NativeCliSafe -Executable $resolvedNpmCmd -Arguments @("run", "build") -FailureCode "STAGING_BUILD_FAILED"

    Write-Host "[Stage 5/6] Running Candidate Read-Only DB Compatibility Preflight (no DDL)..." -ForegroundColor Cyan
    if (Test-Path -LiteralPath $EnvFile) {
        $prevEnvPath2 = $env:SAM_ATT_ENV_PATH
        try {
            $env:SAM_ATT_ENV_PATH = $EnvFile
            $preflightRaw = & $resolvedNodeExe --import tsx backend/src/database/cli-preflight.ts --json
            if ($LASTEXITCODE -ne 0) {
                throw "STAGING_DB_PREFLIGHT_FAILED: Candidate database preflight exited with code $LASTEXITCODE."
            }
            $preflightObj = $preflightRaw | ConvertFrom-Json
            if ($preflightObj.pendingMigrations -and $preflightObj.pendingMigrations.Count -gt 0) {
                throw "DB_SCHEMA_CHANGE_BLOCKED: Candidate release introduces pending migrations ($($preflightObj.pendingMigrations -join ', '))."
            }
            if (-not $preflightObj.ok) {
                throw "STAGING_DB_PREFLIGHT_FAILED: Database compatibility check returned ok=false."
            }
        } finally {
            $env:SAM_ATT_ENV_PATH = $prevEnvPath2
        }
    }

    Write-Host "[Stage 6/6] Writing Verified release-manifest.json and staged-verification.json..." -ForegroundColor Cyan
    $currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $builderName = if ($null -ne $currentUser -and $currentUser.Name) { $currentUser.Name } else { $env:USERNAME }
    $builderSid  = if ($null -ne $currentUser -and $currentUser.User) { $currentUser.User.Value } else { "" }

    $stagedCli = Join-Path $stagedAppDir "backend\src\modules\deployment\cli-stage.ts"
    $writeOut = & $resolvedNodeExe --import tsx $stagedCli write-staged --policy $ApprovedReleasesPath --staged-dir $canonicalStagedDir --release-id $ApprovedReleaseId --commit-sha $TargetCommit --artifact-sha $actualArchiveSha --version $stagedVersion --provenance "Stage_Build_Sam_Att.ps1" --active-app-dir $AppDir --builder-user $builderName --builder-sid $builderSid
    if ($LASTEXITCODE -ne 0) {
        throw "STAGED_VERIFICATION_WRITE_FAILED: cli-stage write-staged failed with exit code $LASTEXITCODE."
    }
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
}

if ($Json) {
    Write-Output ($outPayload | ConvertTo-Json -Depth 5)
} else {
    Write-Host "[PASS] Staged build & verification ready at: $canonicalStagedDir (Commit=$TargetCommit)" -ForegroundColor Green
}
exit 0
