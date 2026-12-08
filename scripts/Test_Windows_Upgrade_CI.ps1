<#
.SYNOPSIS
    Sam_Att V2 Standalone - Real Windows PowerShell 5.1 Upgrade Pipeline Regression Suite (SAM-DEV V1.2)
.DESCRIPTION
    Executes inside GitHub Actions (windows-latest, PowerShell 5.1, Node.js v26.13.1) using real
    robocopy.exe, real npm ci --include=dev, real cli-stage.ts, and real isolated directories to prove:
    - P0-01: Root-scoped Robocopy preserves nested backend\src\config\env.ts & release.ts in Staging, Deploy, Backup, and Rollback.
    - P0-02: Auto-bootstrap verifier runtime works on clean checkouts without node_modules and existing App without cli-stage.ts.
    - P0-03: Working directory isolation blocks decoy cross-app node_modules\tsx bleed (e.g. Procurement\App).
    - P0-04: NODE_ENV=production + npm_config_omit=dev still installs typescript/tsx/vite/esbuild cleanly.
    - P0-05/P0-06: PS 5.1 native command stderr at exit 0 never throws; non-zero surfaces TS errors and redacts secrets in logs.
    - P0-07: Tampered/missing release archive or missing backend\src\config\env.ts fails closed BEFORE touching Active App.
#>
[CmdletBinding()]
param(
    [string]$WorkspaceRoot = (Split-Path -Parent $PSScriptRoot),
    [string]$NodeExecutablePath = "",
    [string]$ExpectedNodeVersion = ""
)

$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "BootstrapRuntime.ps1")

if (-not [string]::IsNullOrWhiteSpace($ExpectedNodeVersion)) {
    $env:SAM_ATT_EXPECTED_NODE_VERSION = $ExpectedNodeVersion
}
$nodeInfo = Resolve-SamAttNodeRuntime -ExplicitPath $NodeExecutablePath -ExpectedVersion $ExpectedNodeVersion
$env:NODE_EXECUTABLE_PATH = $nodeInfo.NodeExe
if (-not [string]::IsNullOrWhiteSpace($nodeInfo.NodeDir) -and (Test-Path -LiteralPath $nodeInfo.NodeDir)) {
    $env:PATH = "$($nodeInfo.NodeDir);$($env:PATH)"
}
Write-Host "[WIN CI RUNTIME] NodeExe='$($nodeInfo.NodeExe)', NodeVersion='$($nodeInfo.NodeVersion)', npmVersion='$($nodeInfo.NpmVersion)'" -ForegroundColor Cyan

$ciTemp   = Join-Path $env:TEMP ("sam_att_win_upg_ci_" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $ciTemp -Force | Out-Null

function Assert-Condition {
    param(
        [bool]$Condition,
        [string]$Message
    )
    if (-not $Condition) {
        throw "WIN_CI_ASSERTION_FAILED: $Message"
    }
}

try {
    Write-Host "=== [Win CI Upgrade Test 1/7] Root-Scoped Robocopy Parity & Backup/Rollback Nested Config Preservation ===" -ForegroundColor Cyan
    $roboSrc = Join-Path $ciTemp "robo_src"
    $roboDst = Join-Path $ciTemp "robo_dst"
    New-Item -ItemType Directory -Path `
        (Join-Path $roboSrc "backend\src\config"), `
        (Join-Path $roboSrc "backend\src\database"), `
        (Join-Path $roboSrc "backend\src\modules\deployment"), `
        (Join-Path $roboSrc "Config"), `
        (Join-Path $roboSrc "Certs"), `
        (Join-Path $roboSrc "Logs"), `
        (Join-Path $roboSrc "logs"), `
        (Join-Path $roboSrc ".git"), `
        (Join-Path $roboSrc "node_modules\fake") -Force | Out-Null

    Set-Content -Path (Join-Path $roboSrc "package.json") -Value '{"name":"test","version":"2.0.0"}' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "package-lock.json") -Value '{}' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "tsconfig.json") -Value '{}' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "vite.config.ts") -Value 'export default {};' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "index.html") -Value '<html></html>' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "server.ts") -Value 'export const ok = true;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc ".env.example") -Value 'PORT=4101' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\app.ts") -Value 'export const app = 1;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\server.ts") -Value 'export const srv = 1;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\config\env.ts") -Value 'export const envLoaded = true;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\config\release.ts") -Value 'export const relLoaded = true;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\database\adapter.ts") -Value 'export const db = 1;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\database\cli-preflight.ts") -Value 'export const pre = 1;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\modules\deployment\cli-stage.ts") -Value 'export const cli = 1;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\modules\deployment\isolatedStaging.ts") -Value 'export const iso = 1;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "backend\src\modules\deployment\releasePolicy.ts") -Value 'export const pol = 1;' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "Config\secret.txt") -Value 'DO_NOT_COPY_ROOT_CONFIG' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "Certs\server.key") -Value 'PRIVATE_KEY' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "Logs\runtime.log") -Value 'LOG_LINE' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc ".git\HEAD") -Value 'ref: refs/heads/main' -Encoding ASCII
    Set-Content -Path (Join-Path $roboSrc "node_modules\fake\x.js") -Value '1;' -Encoding ASCII

    Invoke-SamAttRobocopyMirror -SourceDir $roboSrc -DestDir $roboDst -Mirror -ExcludeNodeModules
    Assert-SamAttRequiredFilesComplete -RootDir $roboDst
    Assert-Condition (Test-Path (Join-Path $roboDst "backend\src\config\env.ts")) "backend\src\config\env.ts must survive root-scoped Robocopy"
    Assert-Condition (Test-Path (Join-Path $roboDst "backend\src\config\release.ts")) "backend\src\config\release.ts must survive root-scoped Robocopy"
    Assert-Condition (Test-Path (Join-Path $roboDst ".env.example")) ".env.example must survive Robocopy exclusion"
    Assert-Condition (-not (Test-Path (Join-Path $roboDst "Config\secret.txt"))) "Root Config dir must be excluded"
    Assert-Condition (-not (Test-Path (Join-Path $roboDst "Certs\server.key"))) "Root Certs dir must be excluded"
    Assert-Condition (-not (Test-Path (Join-Path $roboDst "Logs\runtime.log"))) "Root Logs dir must be excluded"
    Assert-Condition (-not (Test-Path (Join-Path $roboDst ".git"))) "Root .git dir must be excluded"
    Assert-Condition (-not (Test-Path (Join-Path $roboDst "node_modules"))) "Root node_modules dir must be excluded"
    Write-Host "[PASS] Test 1/7: Root-scoped Robocopy preserves nested backend\src\config\ and .env.example." -ForegroundColor Green

    Write-Host "=== [Win CI Upgrade Test 2/7] PS 5.1 Native Command Stderr-at-Exit-0 & Secret Redaction ===" -ForegroundColor Cyan
    $cmdLog = Join-Path $ciTemp "logs\native_cmd.log"
    $okRes = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("-e", "console.error('npm warn deprecated foo'); process.stdout.write('CLEAN_OK');") -WorkingDirectory $WorkspaceRoot -LogFilePath $cmdLog
    Assert-Condition ($okRes.ExitCode -eq 0 -and $okRes.StdOut -eq "CLEAN_OK") "Stderr warning at ExitCode=0 must succeed in PS 5.1"

    $errCaught = $false
    try {
        [void](Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("-e", "console.log('src/app.ts(10,5): error TS2304: Cannot find name Foo'); console.error('JWT_SECRET=MyTopSecretValue999'); process.exit(2);") -WorkingDirectory $WorkspaceRoot -LogFilePath $cmdLog -FailureCode "SIM_TS_FAIL")
    } catch {
        $errText = $_.Exception.Message
        if ($errText -match "SIM_TS_FAIL" -and $errText -match "TS2304" -and ($errText -notmatch "MyTopSecretValue999")) {
            $errCaught = $true
        }
    }
    Assert-Condition $errCaught "Non-zero native exit must expose TS error while redacting JWT_SECRET"
    $logBody = Get-Content -LiteralPath $cmdLog -Raw -Encoding UTF8
    Assert-Condition (($logBody -notmatch "MyTopSecretValue999") -and ($logBody -match "\*\*\*REDACTED\*\*\*")) "Log file must redact secrets"
    Write-Host "[PASS] Test 2/7: PS 5.1 native command handling & log secret redaction verified." -ForegroundColor Green

    Write-Host "=== [Win CI Upgrade Test 3/7] Working Directory & Node Module Resolution Isolation (Decoy Cross-App) ===" -ForegroundColor Cyan
    $decoyRoot = Join-Path $ciTemp "Procurement\App"
    $decoyTsx  = Join-Path $decoyRoot "node_modules\tsx\dist"
    New-Item -ItemType Directory -Path $decoyTsx -Force | Out-Null
    Set-Content -Path (Join-Path $decoyRoot "package.json") -Value '{"name":"decoy-procurement","version":"1.0.0"}' -Encoding ASCII
    Set-Content -Path (Join-Path $decoyRoot "node_modules\tsx\package.json") -Value '{"name":"tsx","version":"0.0.0-decoy","exports":{"./package.json":"./package.json"}}' -Encoding ASCII

    $isolatedEmptyApp = Join-Path $ciTemp "MissingModulesApp"
    New-Item -ItemType Directory -Path $isolatedEmptyApp -Force | Out-Null
    Set-Content -Path (Join-Path $isolatedEmptyApp "package.json") -Value '{"name":"missing","version":"1.0.0"}' -Encoding ASCII
    $missingBlocked = $false
    try {
        Test-SamAttNodeModuleIsolation -NodeExe $nodeInfo.NodeExe -ExpectedAppDir $isolatedEmptyApp -PackagesToCheck @("tsx")
    } catch {
        $missingBlocked = $true
    }
    Assert-Condition $missingBlocked "Test-SamAttNodeModuleIsolation must fail if package is not inside ExpectedAppDir\node_modules"
    Test-SamAttNodeModuleIsolation -NodeExe $nodeInfo.NodeExe -ExpectedAppDir $WorkspaceRoot -PackagesToCheck @("tsx", "dotenv", "typescript", "vite", "esbuild")
    Write-Host "[PASS] Test 3/7: Cross-app module resolution confinement verified." -ForegroundColor Green

    Write-Host "=== [Win CI Upgrade Test 4/7] Prepare Clean Toolkit, Existing Legacy App (No .git / No cli-stage.ts), & Signed Release Archive ===" -ForegroundColor Cyan
    $cleanToolkitDir = Join-Path $ciTemp "CleanToolkit"
    Invoke-SamAttRobocopyMirror -SourceDir $WorkspaceRoot -DestDir $cleanToolkitDir -Mirror -ExcludeNodeModules
    Assert-Condition (-not (Test-Path (Join-Path $cleanToolkitDir "node_modules"))) "Clean toolkit must start WITHOUT node_modules"
    Assert-Condition (Test-Path (Join-Path $cleanToolkitDir "backend\src\config\env.ts")) "Clean toolkit must preserve backend\src\config\env.ts"
    Assert-SamAttNoForbiddenRepoArtifacts -RootDir $cleanToolkitDir -FailureCode "FORBIDDEN_CI_ARTIFACT_IN_CLEAN_TOOLKIT"

    # Build real release archive zip from CleanToolkit
    $artifactsDir = Join-Path $ciTemp "Deployments\artifacts"
    New-Item -ItemType Directory -Path $artifactsDir -Force | Out-Null
    $releaseZip = Join-Path $artifactsDir "rel-ci-upgrade.zip"
    if (Test-Path -LiteralPath $releaseZip) {
        Remove-Item -LiteralPath $releaseZip -Force
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::CreateFromDirectory($cleanToolkitDir, $releaseZip)
    $releaseZipSha = (Get-FileHash -LiteralPath $releaseZip -Algorithm SHA256).Hash.ToLowerInvariant()
    $targetCommit  = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"

    # Create Approved Policy File
    $policyPath = Join-Path $ciTemp "Deployments\approved-releases.json"
    $policyObj = [ordered]@{
        schemaVersion     = 1
        autoUpdate        = $false
        allowedRepository = "jk9krnvb6g-ai/Sam_Att-V2-Standalone"
        allowedBranch     = "main"
        updatedAt         = "2026-11-30T00:00:00.000Z"
        approvedReleases  = @(
            [ordered]@{
                id               = "rel-ci-upgrade"
                version          = "2.0.0"
                releaseTag       = "v2.0.0-ci"
                commitSha        = $targetCommit
                artifactSha256   = $releaseZipSha
                minSchemaVersion = "006"
                publishedAt      = "2026-11-30T00:00:00.000Z"
                provenance       = "github-actions:ci-upgrade-test"
                notesThai        = "Windows CI Upgrade Regression"
                rollbackAllowed  = $true
            }
        )
    }
    [System.IO.File]::WriteAllText($policyPath, (($policyObj | ConvertTo-Json -Depth 6) + "`r`n"), [System.Text.UTF8Encoding]::new($false))

    # Mock Legacy Production Environment (NO .git, NO cli-stage.ts, NO backend/src/config, custom Config\.env & Certs)
    $prodRoot       = Join-Path $ciTemp "WebApps\Sam_Att"
    $prodApp        = Join-Path $prodRoot "App"
    $prodCfg        = Join-Path $prodRoot "Config"
    $prodCerts      = Join-Path $prodRoot "Certs"
    $prodDeploy     = Join-Path $ciTemp "Deployments"
    $prodBackup     = Join-Path $ciTemp "Backups"
    New-Item -ItemType Directory -Path $prodApp, $prodCfg, $prodCerts, $prodBackup -Force | Out-Null

    $ciPreMigratedSqlite = (Join-Path $ciTemp "prod_preflight_mock.sqlite").Replace('\', '/')
    $prodEnvFilePath = Join-Path $prodCfg ".env"
    @(
        "NODE_ENV=development",
        "SAM_ATT_DB_ENGINE=sqlite_sandbox",
        "SAM_ATT_DATA_MODE=DEMO",
        "SAM_ATT_SQLITE_PATH=$ciPreMigratedSqlite",
        'SAM_ATT_DB_PASSWORD="Keep#Protected$Password123"'
    ) -join "`r`n" | Set-Content -Path $prodEnvFilePath -Encoding ASCII

    # Pre-initialize the mock SQLite database so Stage 5/6 candidate read-only cli-preflight.ts succeeds with 0 pending migrations
    $wsTsxLoader    = Join-Path $WorkspaceRoot "node_modules\tsx\dist\loader.mjs"
    $wsTsxLoaderUri = ConvertTo-SamAttNodeFileUri -Path $wsTsxLoader
    $ciMockDbEnvSnap = Save-SamAttProcessEnvSnapshot -Names @("SAM_ATT_ENV_PATH", "NODE_ENV", "SAM_ATT_DB_ENGINE", "SAM_ATT_SQLITE_PATH", "SAM_ATT_TEST_ISOLATION")
    try {
        $env:SAM_ATT_ENV_PATH = $prodEnvFilePath
        Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue
        Remove-Item Env:SAM_ATT_DB_ENGINE -ErrorAction SilentlyContinue
        Remove-Item Env:SAM_ATT_SQLITE_PATH -ErrorAction SilentlyContinue
        Remove-Item Env:SAM_ATT_TEST_ISOLATION -ErrorAction SilentlyContinue
        [void](Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("--import", $wsTsxLoaderUri, "backend/src/database/cli-migrate.ts") -WorkingDirectory $WorkspaceRoot -FailureCode "CI_MOCK_DB_INIT_FAILED")
    } finally {
        Restore-SamAttProcessEnvSnapshot -Snapshot $ciMockDbEnvSnap
    }

    Set-Content -Path (Join-Path $prodApp "package.json") -Value '{"name":"sam-att-v2-standalone","version":"2.0.0"}' -Encoding ASCII
    Set-Content -Path (Join-Path $prodApp "server.ts") -Value '// legacy app without cli-stage.ts' -Encoding ASCII
    [System.IO.File]::WriteAllText((Join-Path $prodApp "release-manifest.json"), ('{"serviceName":"Sam_Att V2 Standalone","version":"2.0.0","releaseId":"v2.0.0-47d25d09","commitSha":"47d25d09755d508c5165796bdcc4493d18414dd5"}' + "`r`n"), [System.Text.UTF8Encoding]::new($false))
    Set-Content -Path (Join-Path $prodCerts "server.crt") -Value '---CERT-SENTINEL---' -Encoding ASCII
    Set-Content -Path (Join-Path $prodCerts "server.key") -Value '---KEY-SENTINEL---' -Encoding ASCII

    $preEnvHash  = (Get-FileHash -LiteralPath (Join-Path $prodCfg ".env") -Algorithm SHA256).Hash
    $preCertHash = (Get-FileHash -LiteralPath (Join-Path $prodCerts "server.crt") -Algorithm SHA256).Hash
    $preKeyHash  = (Get-FileHash -LiteralPath (Join-Path $prodCerts "server.key") -Algorithm SHA256).Hash

    Write-Host "=== [Win CI Upgrade Test 5/7] Tampered Archive & Missing Archive Fail-Closed Verification (P0-07) ===" -ForegroundColor Cyan
    $tamperedZip = Join-Path $ciTemp "tampered.zip"
    [System.IO.File]::WriteAllText($tamperedZip, "MALICIOUS_TAMPERED_BYTES", [System.Text.UTF8Encoding]::new($false))

    $stageScriptClean = Join-Path $cleanToolkitDir "scripts\Stage_Build_Sam_Att.ps1"
    $stageOuterEnvSnap = Save-SamAttProcessEnvSnapshot -Names @("NODE_ENV", "npm_config_omit", "NPM_CONFIG_OMIT")
    $env:NODE_ENV        = "production"
    $env:npm_config_omit = "dev"
    Push-Location $decoyRoot
    try {
        # 5a. Tampered archive must fail closed with ARTIFACT_SHA256_MISMATCH
        $tamperRejected = $false
        try {
            & $stageScriptClean -SamAttRoot $prodRoot -DeploymentsDir $prodDeploy -ApprovedReleasesPath $policyPath -ApprovedReleaseId "rel-ci-upgrade" -SourceArchivePath $tamperedZip -NodeExecutablePath $nodeInfo.NodeExe -SkipTests
        } catch {
            if ($_.Exception.Message -match "ARTIFACT_SHA256_MISMATCH|RELEASE_POLICY_VERIFICATION_FAILED") {
                $tamperRejected = $true
            }
        }
        Assert-Condition $tamperRejected "Tampered archive must be rejected fail-closed even when running from clean checkout + legacy App"

        # 5b. Missing archive (moving cached zip temporarily away) must fail closed with ARTIFACT_ARCHIVE_REQUIRED
        $renamedZip = "$releaseZip.hidden"
        Move-Item -LiteralPath $releaseZip -Destination $renamedZip -Force
        $missingZipRejected = $false
        try {
            & $stageScriptClean -SamAttRoot $prodRoot -DeploymentsDir $prodDeploy -ApprovedReleasesPath $policyPath -ApprovedReleaseId "rel-ci-upgrade" -SourceDirectory $cleanToolkitDir -NodeExecutablePath $nodeInfo.NodeExe -SkipTests
        } catch {
            if ($_.Exception.Message -match "ARTIFACT_ARCHIVE_REQUIRED") {
                $missingZipRejected = $true
            }
        } finally {
            Move-Item -LiteralPath $renamedZip -Destination $releaseZip -Force
        }
        Assert-Condition $missingZipRejected "Missing archive must fail closed with ARTIFACT_ARCHIVE_REQUIRED (never synthesize expected SHA)"

        Write-Host "=== [Win CI Upgrade Test 6/7] End-to-End Clean Bootstrap + npm ci --include=dev (under NODE_ENV=production & npm_config_omit=dev) + Typecheck/Lint/Build ===" -ForegroundColor Cyan
        $stageResPath = Join-Path $ciTemp "stage_ok_result.json"
        $stageLogPath = Join-Path $prodDeploy "logs\ci_stage_e2e.log"
        & $stageScriptClean -SamAttRoot $prodRoot -DeploymentsDir $prodDeploy -ApprovedReleasesPath $policyPath -ApprovedReleaseId "rel-ci-upgrade" -SourceArchivePath $releaseZip -NodeExecutablePath $nodeInfo.NodeExe -LogFilePath $stageLogPath -ResultJsonPath $stageResPath -SkipTests
        Assert-Condition ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $stageResPath)) "Stage_Build_Sam_Att.ps1 must succeed on clean checkout from decoy CWD under NODE_ENV=production + npm_config_omit=dev"

        $stageMeta = (Get-Content -LiteralPath $stageResPath -Raw -Encoding UTF8) | ConvertFrom-Json
        Assert-Condition ($stageMeta.commitSha -eq $targetCommit) "Staged commitSha mismatch"
        Assert-Condition ($stageMeta.artifactSha256 -eq $releaseZipSha) "Staged artifactSha256 mismatch"
        Assert-Condition (Test-Path (Join-Path $stageMeta.stagedAppDir "backend\src\config\env.ts")) "Staged app missing backend\src\config\env.ts"
        Assert-Condition (Test-Path (Join-Path $stageMeta.stagedAppDir "dist\index.html")) "Staged app missing dist\index.html"
        Assert-SamAttNoForbiddenRepoArtifacts -RootDir $stageMeta.stagedAppDir -FailureCode "FORBIDDEN_CI_ARTIFACT_IN_STAGING"
        Assert-Condition (Test-Path (Join-Path $stageMeta.stagedAppDir "node_modules\typescript\bin\tsc")) "Staged app missing devDependency typescript under NODE_ENV=production"
        Assert-Condition (Test-Path (Join-Path $prodDeploy "bootstrap\runtime\backend\src\modules\deployment\cli-stage.ts")) "Bootstrap runtime must be populated automatically"
        Write-Host "[PASS] Test 6/7: Clean bootstrap, devDependencies install, typecheck/lint/build & staged verification succeeded." -ForegroundColor Green

        Write-Host "=== [Win CI Upgrade Test 7/7] Pre-Activation Verification Gate, Missing Env.ts Rejection, & Backup/Rollback Integrity ===" -ForegroundColor Cyan
        $stagedDir = [string]$stageMeta.stagedReleaseDir
        $verifierRt = Resolve-SamAttTrustedVerifierRuntime -SamAttRoot $prodRoot -DeploymentsDir $prodDeploy -ToolkitRoot $cleanToolkitDir
        Assert-Condition ($null -ne $verifierRt -and (-not $verifierRt.RuntimeDir.StartsWith($stagedDir, [System.StringComparison]::OrdinalIgnoreCase))) "Trusted verifier runtime must NEVER execute candidate staging dir"

        # 7a. Verify staged release passes via trusted verifier runtime
        $verifyOut = Invoke-SamAttCliStage -NodeExe $nodeInfo.NodeExe -VerifierRuntime $verifierRt -CliArgs @("verify-staged", "--policy", $policyPath, "--staged-dir", $stagedDir, "--release-id", "rel-ci-upgrade")
        $verifyObj = $verifyOut | ConvertFrom-Json
        Assert-Condition ($verifyObj.ok -eq $true -and $verifyObj.commitSha -eq $targetCommit) "verify-staged must return ok=true"

        # 7b. Activate verified files into mock Prod App (mirroring Deploy_Sam_Att.ps1 Step 2 + Step 4) & backup/rollback
        $preBackupJson = Join-Path $ciTemp "pre_backup.json"
        & (Join-Path $cleanToolkitDir "Backup_Sam_Att.ps1") -SamAttRoot $prodRoot -BackupRootDir $prodBackup -DeploymentsDir $prodDeploy -ResultJsonPath $preBackupJson
        Assert-Condition ($LASTEXITCODE -eq 0) "Pre-activation Backup_Sam_Att.ps1 must succeed"

        Invoke-SamAttRobocopyMirror -SourceDir $stageMeta.stagedAppDir -DestDir $prodApp -Mirror
        Assert-SamAttRequiredFilesComplete -RootDir $prodApp -RequireDist
        Assert-SamAttNoForbiddenRepoArtifacts -RootDir $prodApp -FailureCode "FORBIDDEN_CI_ARTIFACT_IN_PRODUCTION"

        # Verify Config\.env & Certs preserved byte-for-byte + installed manifest commit matches
        Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $prodCfg ".env") -Algorithm SHA256).Hash) -eq $preEnvHash) "Config\.env SHA-256 mutated!"
        Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $prodCerts "server.crt") -Algorithm SHA256).Hash) -eq $preCertHash) "Certs\server.crt SHA-256 mutated!"
        Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $prodCerts "server.key") -Algorithm SHA256).Hash) -eq $preKeyHash) "Certs\server.key SHA-256 mutated!"

        $installedMan = (Get-Content -LiteralPath (Join-Path $prodApp "release-manifest.json") -Raw -Encoding UTF8) | ConvertFrom-Json
        Assert-Condition ($installedMan.commitSha -eq $targetCommit) "Installed release-manifest commitSha mismatch!"

        # 7c. Now take snapshot of upgraded App (containing backend\src\config\env.ts), delete App\backend\src\config\env.ts, and Rollback -> verify nested config restored!
        $upgradedSnapJson = Join-Path $ciTemp "upgraded_snap.json"
        & (Join-Path $cleanToolkitDir "Backup_Sam_Att.ps1") -SamAttRoot $prodRoot -BackupRootDir $prodBackup -DeploymentsDir $prodDeploy -ResultJsonPath $upgradedSnapJson
        Assert-Condition ($LASTEXITCODE -eq 0) "Upgraded Backup_Sam_Att.ps1 failed"
        $upgradedMeta = (Get-Content -LiteralPath $upgradedSnapJson -Raw -Encoding UTF8) | ConvertFrom-Json
        $upgradedSnapDir = Join-Path $prodBackup ([string]$upgradedMeta.snapshotName)

        Remove-Item -LiteralPath (Join-Path $prodApp "backend\src\config\env.ts") -Force
        & (Join-Path $cleanToolkitDir "Rollback_Sam_Att.ps1") -SamAttRoot $prodRoot -BackupRootDir $prodBackup -DeploymentsDir $prodDeploy -SnapshotDir $upgradedSnapDir -SkipServiceRestart
        Assert-Condition ($LASTEXITCODE -eq 0) "Rollback_Sam_Att.ps1 must restore nested backend\src\config\env.ts"
        Assert-Condition (Test-Path (Join-Path $prodApp "backend\src\config\env.ts")) "Restored App must contain backend\src\config\env.ts"

        # 7d. Verify tampering backend\src\config\env.ts in staging causes Deploy_Sam_Att.ps1 pre-stop verify-staged to fail closed WITHOUT touching Active App!
        $stagedEnvTs = Join-Path $stageMeta.stagedAppDir "backend\src\config\env.ts"
        Remove-Item -LiteralPath $stagedEnvTs -Force
        $preStopRejected = $false
        try {
            & (Join-Path $cleanToolkitDir "Deploy_Sam_Att.ps1") -ActivateOnly -StagedReleaseDir $stagedDir -ApprovedReleaseId "rel-ci-upgrade" -ApprovedReleasesPath $policyPath -SamAttRoot $prodRoot -BackupRootDir $prodBackup -DeploymentsDir $prodDeploy -NodeExecutablePath $nodeInfo.NodeExe
        } catch {
            if ($_.Exception.Message -match "REQUIRED_SOURCE_FILE_MISSING|STAGED_FILE_MISSING|STAGED_VERIFICATION_FAILED") {
                $preStopRejected = $true
            }
        }
        Assert-Condition $preStopRejected "Deploy_Sam_Att.ps1 must reject missing staged file BEFORE stopping service or modifying Active App"
        Assert-Condition (Test-Path (Join-Path $prodApp "backend\src\config\env.ts")) "Active App must remain untouched when verify-staged fails closed"

        # 7e. Verify Deploy_Sam_Att.ps1 rejects empty approved-releases.json with NO_APPROVED_RELEASES_CONFIGURED
        $emptyPolicyPath = Join-Path $ciTemp "empty_policy.json"
        Set-Content -Path $emptyPolicyPath -Value '{"schemaVersion":1,"autoUpdate":false,"allowedRepository":"jk9krnvb6g-ai/Sam_Att-V2-Standalone","allowedBranch":"main","approvedReleases":[]}' -Encoding ASCII
        $emptyPolRejected = $false
        try {
            & (Join-Path $cleanToolkitDir "Deploy_Sam_Att.ps1") -SamAttRoot $prodRoot -DeploymentsDir $prodDeploy -ApprovedReleasesPath $emptyPolicyPath -NodeExecutablePath $nodeInfo.NodeExe
        } catch {
            if ($_.Exception.Message -match "NO_APPROVED_RELEASES_CONFIGURED") {
                $emptyPolRejected = $true
            }
        }
        Assert-Condition $emptyPolRejected "Zero-arg Update/Deploy must fail closed when approvedReleases is empty"

        # 7f. Fresh PowerShell 5.1 process CleanToolkit Rollback & standalone Assert-SamAttCoHostedIsolation verification (HOTFIX #24.3.3 FINAL)
        $ps51Exe = Join-Path $env:WINDIR "System32\WindowsPowerShell\v1.0\powershell.exe"
        if (-not (Test-Path -LiteralPath $ps51Exe -PathType Leaf)) {
            $ps51Exe = "powershell.exe"
        }
        $cleanRbPs1 = Join-Path $cleanToolkitDir "Rollback_Sam_Att.ps1"
        $prodEnvTs = Join-Path $prodApp "backend\src\config\env.ts"
        Remove-Item -LiteralPath $prodEnvTs -Force
        $freshRbRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", $cleanRbPs1,
            "-SamAttRoot", $prodRoot,
            "-BackupRootDir", $prodBackup,
            "-DeploymentsDir", $prodDeploy,
            "-SnapshotDir", $upgradedSnapDir,
            "-SkipServiceRestart"
        ) -WorkingDirectory $ciTemp -FailureCode "FRESH_PS51_CLEAN_TOOLKIT_ROLLBACK_FAILED"
        Assert-Condition ($freshRbRes.ExitCode -eq 0) "Fresh PowerShell 5.1 process CleanToolkit Rollback_Sam_Att.ps1 must exit 0"
        Assert-Condition (Test-Path -LiteralPath $prodEnvTs -PathType Leaf) "Fresh PS 5.1 CleanToolkit Rollback must restore nested backend\src\config\env.ts"
        Assert-Condition (Test-Path -LiteralPath (Join-Path $prodRoot "State\scanner_locks") -PathType Container) "Fresh PS 5.1 CleanToolkit Rollback must initialize State\scanner_locks"

        $cleanBootstrapPs1 = Join-Path $cleanToolkitDir "scripts\BootstrapRuntime.ps1"
        $probeScriptPath = Join-Path $ciTemp "probe_hf2433_isolation.ps1"
        $probeScriptBody = @(
            'param([string]$BootstrapPath, [string]$AllowedRoot, [string]$ForbiddenRoot)'
            '$ErrorActionPreference = "Stop"'
            '. $BootstrapPath'
            '$okInit = Initialize-SamAttScannerStateDirectory -SamAttRoot $AllowedRoot -ServiceName "SamAttV2Standalone"'
            'if (-not $okInit.Ok) { throw "EXPECTED_INIT_OK" }'
            '$cases = @('
            '  { Assert-SamAttCoHostedIsolation -CandidatePath $ForbiddenRoot },'
            '  { Assert-SamAttCoHostedIsolation -ServiceName "ProcurementStandalone" },'
            '  { Assert-SamAttCoHostedIsolation -HttpsPort 4102 },'
            '  { Assert-SamAttCoHostedIsolation },'
            '  { Initialize-SamAttScannerStateDirectory -SamAttRoot $ForbiddenRoot -ServiceName "SamAttV2Standalone" }'
            ')'
            '$idx = 0'
            'foreach ($c in $cases) {'
            '  $idx++'
            '  $threw = $false'
            '  try { & $c } catch {'
            '    if ($_.Exception.Message -match "CO_HOSTED_ISOLATION_VIOLATION") { $threw = $true }'
            '  }'
            '  if (-not $threw) { throw "ISOLATION_CASE_FAILED_$idx" }'
            '}'
            'Write-Output "FRESH_PS51_ISOLATION_OK"'
        ) -join "`r`n"
        [System.IO.File]::WriteAllText($probeScriptPath, ($probeScriptBody + "`r`n"), [System.Text.UTF8Encoding]::new($false))

        # HOTFIX #24.3.6: Validate generated probe script via System.Management.Automation.Language.Parser
        # (verify BOTH zero parser errors AND valid script-level ParamBlock with expected parameters)
        $probeAstCheck = Test-SamAttScriptParamBlockAst -ScriptPath $probeScriptPath -ExpectedParameters @("BootstrapPath", "AllowedRoot", "ForbiddenRoot") -RequireParamBlock -RequireAscii -FailureCode "GENERATED_PROBE_AST_INVALID"
        Assert-Condition ($probeAstCheck.Ok -and $probeAstCheck.HasParamBlock -and $probeAstCheck.ParseErrorCount -eq 0) "Generated probe script must have valid script-level ParamBlock with zero parse errors"
        $probeRawBytes = [System.IO.File]::ReadAllBytes($probeScriptPath)
        $probeRawText = [System.Text.Encoding]::UTF8.GetString($probeRawBytes)
        Assert-Condition ($probeRawText.Contains("`r`n") -and ($probeRawText.IndexOf("param(") -lt $probeRawText.IndexOf('$ErrorActionPreference'))) "Generated probe script must use CRLF and place param() before executable statements"

        # Negative AST self-check: parser errors alone fail to catch misplaced param() after an executable statement; Test-SamAttScriptParamBlockAst MUST reject it
        $badOrderProbeText = @(
            '$ErrorActionPreference = "Stop"'
            'param([string]$BootstrapPath, [string]$AllowedRoot, [string]$ForbiddenRoot)'
            '. $BootstrapPath'
        ) -join "`r`n"
        $badTokens = $null
        $badParseErrors = $null
        $badAst = [System.Management.Automation.Language.Parser]::ParseInput($badOrderProbeText, [ref]$badTokens, [ref]$badParseErrors)
        Assert-Condition ($badParseErrors.Count -eq 0 -and $null -eq $badAst.ParamBlock) "Misplaced param() parses with 0 syntax errors but has null script-level ParamBlock"
        $badOrderRejected = $false
        try {
            [void](Test-SamAttScriptParamBlockAst -ScriptText $badOrderProbeText -ExpectedParameters @("BootstrapPath", "AllowedRoot", "ForbiddenRoot") -RequireParamBlock -FailureCode "GENERATED_PROBE_AST_INVALID")
        } catch {
            if ($_.Exception.Message -match "GENERATED_PROBE_AST_INVALID") {
                $badOrderRejected = $true
            }
        }
        Assert-Condition $badOrderRejected "AST validator must fail closed when script-level param() is misplaced after an executable statement"

        $isoProbeRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", $probeScriptPath,
            "-BootstrapPath", $cleanBootstrapPs1,
            "-AllowedRoot", $prodRoot,
            "-ForbiddenRoot", (Join-Path $ciTemp "Procurement\App")
        ) -WorkingDirectory $ciTemp -FailureCode "FRESH_PS51_ISOLATION_PROBE_FAILED"
        Assert-Condition ($isoProbeRes.ExitCode -eq 0 -and ($isoProbeRes.StdOut -match "FRESH_PS51_ISOLATION_OK")) "Fresh PS 5.1 standalone BootstrapRuntime probe must enforce Assert-SamAttCoHostedIsolation policy"

        # 7g. Missing Dependency Fail-Closed Tests before service stop or Active App mutation
        $activePkgPreHash = (Get-FileHash -LiteralPath (Join-Path $prodApp "package.json") -Algorithm SHA256).Hash
        $activeSrvPreHash = (Get-FileHash -LiteralPath (Join-Path $prodApp "server.ts") -Algorithm SHA256).Hash

        # 7g-1: Missing scripts\BootstrapRuntime.ps1 -> BOOTSTRAP_HELPER_MISSING
        $tkMissingBoot = Join-Path $ciTemp "CleanToolkit_MissingBootstrap"
        Invoke-SamAttRobocopyMirror -SourceDir $cleanToolkitDir -DestDir $tkMissingBoot -Mirror
        Remove-Item -LiteralPath (Join-Path $tkMissingBoot "scripts\BootstrapRuntime.ps1") -Force
        $resMissingBoot = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", (Join-Path $tkMissingBoot "Rollback_Sam_Att.ps1"),
            "-SamAttRoot", $prodRoot, "-BackupRootDir", $prodBackup, "-DeploymentsDir", $prodDeploy, "-SnapshotDir", $upgradedSnapDir, "-SkipServiceRestart"
        ) -WorkingDirectory $ciTemp -AllowNonZeroExit -FailureCode "MISSING_BOOTSTRAP_EXEC_ERROR"
        Assert-Condition ($resMissingBoot.ExitCode -ne 0 -and (($resMissingBoot.StdOut + "`n" + $resMissingBoot.StdErr) -match "BOOTSTRAP_HELPER_MISSING")) "CleanToolkit missing BootstrapRuntime.ps1 must fail closed with BOOTSTRAP_HELPER_MISSING"

        # 7g-2: Stripped Assert-SamAttCoHostedIsolation -> MANDATORY_DEPENDENCY_MISSING
        $tkStrippedFn = Join-Path $ciTemp "CleanToolkit_StrippedFn"
        Invoke-SamAttRobocopyMirror -SourceDir $cleanToolkitDir -DestDir $tkStrippedFn -Mirror
        $strippedBootPath = Join-Path $tkStrippedFn "scripts\BootstrapRuntime.ps1"
        $strippedBootSrc = [System.IO.File]::ReadAllText($strippedBootPath, [System.Text.UTF8Encoding]::new($false))
        $strippedBootSrc = $strippedBootSrc -replace '(?m)^function\s+Assert-SamAttCoHostedIsolation\b', 'function Removed_SamAtt_CoHostedIsolation_ForTest'
        [System.IO.File]::WriteAllText($strippedBootPath, $strippedBootSrc, [System.Text.UTF8Encoding]::new($false))
        $resStrippedFn = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", (Join-Path $tkStrippedFn "Rollback_Sam_Att.ps1"),
            "-SamAttRoot", $prodRoot, "-BackupRootDir", $prodBackup, "-DeploymentsDir", $prodDeploy, "-SnapshotDir", $upgradedSnapDir, "-SkipServiceRestart"
        ) -WorkingDirectory $ciTemp -AllowNonZeroExit -FailureCode "STRIPPED_GUARD_EXEC_ERROR"
        $strippedCombined = $resStrippedFn.StdOut + "`n" + $resStrippedFn.StdErr
        Assert-Condition ($resStrippedFn.ExitCode -ne 0 -and ($strippedCombined -match "MANDATORY_DEPENDENCY_MISSING") -and ($strippedCombined -match "Assert-SamAttCoHostedIsolation")) "CleanToolkit stripped Assert-SamAttCoHostedIsolation must fail closed with MANDATORY_DEPENDENCY_MISSING"

        # 7g-3: Missing scripts\LifecycleLock.ps1 -> LIFECYCLE_LOCK_ENGINE_MISSING
        $tkMissingLock = Join-Path $ciTemp "CleanToolkit_MissingLock"
        Invoke-SamAttRobocopyMirror -SourceDir $cleanToolkitDir -DestDir $tkMissingLock -Mirror
        Remove-Item -LiteralPath (Join-Path $tkMissingLock "scripts\LifecycleLock.ps1") -Force
        $resMissingLock = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
            "-File", (Join-Path $tkMissingLock "Rollback_Sam_Att.ps1"),
            "-SamAttRoot", $prodRoot, "-BackupRootDir", $prodBackup, "-DeploymentsDir", $prodDeploy, "-SnapshotDir", $upgradedSnapDir, "-SkipServiceRestart"
        ) -WorkingDirectory $ciTemp -AllowNonZeroExit -FailureCode "MISSING_LOCK_EXEC_ERROR"
        Assert-Condition ($resMissingLock.ExitCode -ne 0 -and (($resMissingLock.StdOut + "`n" + $resMissingLock.StdErr) -match "LIFECYCLE_LOCK_ENGINE_MISSING")) "CleanToolkit missing LifecycleLock.ps1 must fail closed with LIFECYCLE_LOCK_ENGINE_MISSING"

        Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $prodApp "package.json") -Algorithm SHA256).Hash) -eq $activePkgPreHash) "Active App package.json must remain untouched across missing dependency fail-closed tests"
        Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $prodApp "server.ts") -Algorithm SHA256).Hash) -eq $activeSrvPreHash) "Active App server.ts must remain untouched across missing dependency fail-closed tests"

        # 7h. HOTFIX #24.3.4 FINAL: Scanner Lock SID-Based ACL & Rollback Compatibility (10/10 Regression Suite)
        $aclRoot1 = Join-Path $ciTemp "Hf2434_AclRoot1"
        $aclState1 = Join-Path $aclRoot1 "State"
        $aclLock1 = Join-Path $aclState1 "scanner_locks"
        New-Item -ItemType Directory -Path $aclLock1 -Force | Out-Null

        # 7h-1: Missing NetworkService ACE detected & repaired
        $inheritBoth = [System.Security.AccessControl.InheritanceFlags]([System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit)
        $propNone = [System.Security.AccessControl.PropagationFlags]::None
        $allowCtrl = [System.Security.AccessControl.AccessControlType]::Allow
        $denyCtrl = [System.Security.AccessControl.AccessControlType]::Deny
        $sidSys = New-Object System.Security.Principal.SecurityIdentifier("S-1-5-18")
        $sidAdm = New-Object System.Security.Principal.SecurityIdentifier("S-1-5-32-544")
        $sidNetSvc = New-Object System.Security.Principal.SecurityIdentifier("S-1-5-20")
        $sidLocSvc = New-Object System.Security.Principal.SecurityIdentifier("S-1-5-19")
        $sidEveryone = New-Object System.Security.Principal.SecurityIdentifier("S-1-1-0")

        $incompleteSec = [System.IO.Directory]::GetAccessControl($aclLock1, [System.Security.AccessControl.AccessControlSections]::Access)
        $incompleteSec.SetAccessRuleProtection($true, $false)
        $incompleteSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidSys, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        $incompleteSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidAdm, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        [System.IO.Directory]::SetAccessControl($aclLock1, $incompleteSec)

        $missingNetSvcRejected = $false
        try {
            [void](Test-SamAttDirectoryAccessRulesCompliant -DirectoryPath $aclLock1 -ServiceSid "S-1-5-20" -RequiredServiceAccess "Modify")
        } catch {
            if ($_.Exception.Message -match "STATE_DIR_ACL_VERIFICATION_FAILED" -and $_.Exception.Message -match "Service=False") {
                $missingNetSvcRejected = $true
            }
        }
        Assert-Condition $missingNetSvcRejected "7h-1: Missing NetworkService ACE must fail with STATE_DIR_ACL_VERIFICATION_FAILED (Service=False)"

        $repairedInit = Initialize-SamAttScannerStateDirectory -SamAttRoot $aclRoot1 -ServiceName "SamAttV2Standalone"
        Assert-Condition ($repairedInit.Ok -and $repairedInit.AclVerified -and $repairedInit.ServiceSid -eq "S-1-5-20") "7h-1: Initialize-SamAttScannerStateDirectory must repair missing S-1-5-20 ACE"

        # 7h-2: SID-based resolution (including space/no-space NetworkService & well-known SIDs)
        Assert-Condition ((Resolve-SamAttPrincipalSecurityIdentifier -AccountName "NT AUTHORITY\NetworkService").SidValue -eq "S-1-5-20") "7h-2: NetworkService must resolve to S-1-5-20"
        Assert-Condition ((Resolve-SamAttPrincipalSecurityIdentifier -AccountName "NT AUTHORITY\NETWORK SERVICE").SidValue -eq "S-1-5-20") "7h-2: NETWORK SERVICE (with space) must resolve to S-1-5-20"
        Assert-Condition ((Resolve-SamAttPrincipalSecurityIdentifier -AccountName "LocalSystem").SidValue -eq "S-1-5-18") "7h-2: LocalSystem must resolve to S-1-5-18"
        Assert-Condition ((Resolve-SamAttPrincipalSecurityIdentifier -AccountName "BUILTIN\Administrators").SidValue -eq "S-1-5-32-544") "7h-2: Administrators must resolve to S-1-5-32-544"
        Assert-Condition ((Resolve-SamAttPrincipalSecurityIdentifier -AccountName "NT AUTHORITY\LocalService").SidValue -eq "S-1-5-19") "7h-2: LocalService must resolve to S-1-5-19"
        Assert-Condition (Test-SamAttDirectoryAccessRulesCompliant -DirectoryPath $aclLock1 -ServiceSid "NT AUTHORITY\NetworkService" -RequiredServiceAccess "Modify").Ok "7h-2: Direct SID verification must succeed on State\scanner_locks"

        # 7h-3: Localized account name resolution & SID matching
        $locCustomMap = @{
            "AUTORITE NT\SYSTEME"          = "S-1-5-18"
            "VORDEFINIERT\Administratoren" = "S-1-5-32-544"
            "AUTORITE NT\SERVICE RESEAU"   = "S-1-5-20"
        }
        $locCompliance = Test-SamAttDirectoryAccessRulesCompliant -DirectoryPath $aclLock1 -ServiceSid "AUTORITE NT\SERVICE RESEAU" -RequiredServiceAccess "Modify" -CustomSidMap $locCustomMap
        Assert-Condition ($locCompliance.Ok -and $locCompliance.ServiceSid -eq "S-1-5-20") "7h-3: Localized account name must map to S-1-5-20 and verify cleanly"

        # 7h-4 & 7h-5: Existing authorized ACL entry preserved + Idempotent repeated execution
        $extraAuthSec = [System.IO.Directory]::GetAccessControl($aclLock1, [System.Security.AccessControl.AccessControlSections]::Access)
        $extraAuthSec.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidLocSvc, [System.Security.AccessControl.FileSystemRights]::ReadAndExecute, $inheritBoth, $propNone, $allowCtrl)))
        [System.IO.Directory]::SetAccessControl($aclLock1, $extraAuthSec)
        $preRepeatRulesCount = @(([System.IO.Directory]::GetAccessControl($aclLock1, [System.Security.AccessControl.AccessControlSections]::Access)).GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier])).Count
        $r1 = Initialize-SamAttScannerStateDirectory -SamAttRoot $aclRoot1 -ServiceName "SamAttV2Standalone"
        $r2 = Initialize-SamAttScannerStateDirectory -SamAttRoot $aclRoot1 -ServiceName "SamAttV2Standalone"
        $postRepeatRules = @(([System.IO.Directory]::GetAccessControl($aclLock1, [System.Security.AccessControl.AccessControlSections]::Access)).GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]))
        $preservedLocSvc = @($postRepeatRules | Where-Object { $_.IdentityReference.Value -eq "S-1-5-19" -and $_.AccessControlType -eq $allowCtrl }).Count -gt 0
        Assert-Condition ($r1.DirectoryStatus -eq "ALREADY_EXISTS" -and $r2.AclVerified -and $preservedLocSvc -and ($postRepeatRules.Count -eq $preRepeatRulesCount)) "7h-4/5: Repeated ACL initialization must be idempotent and preserve existing authorized ACL entries"

        # 7h-6: Custom service account resolution (WinSW XML + non-NetworkService principal + synthetic custom SID)
        $aclRootCustom = Join-Path $ciTemp "Hf2434_CustomSvcRoot"
        New-Item -ItemType Directory -Path (Join-Path $aclRootCustom "Service") -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $aclRootCustom "Service\SamAttCustomSvc.xml"), "<service><id>SamAttCustomSvc</id><serviceaccount><domain>NT AUTHORITY</domain><user>LocalService</user></serviceaccount></service>`r`n", [System.Text.UTF8Encoding]::new($false))
        $resolvedFromWinsw = Resolve-SamAttWindowsServiceAccount -ServiceName "SamAttCustomSvc" -SamAttRoot $aclRootCustom
        Assert-Condition ($resolvedFromWinsw -eq "NT AUTHORITY\LocalService") "7h-6: Resolve-SamAttWindowsServiceAccount must dynamically read WinSW XML serviceaccount ($resolvedFromWinsw)"
        $customInit = Initialize-SamAttScannerStateDirectory -SamAttRoot $aclRootCustom -ServiceName "SamAttCustomSvc"
        Assert-Condition ($customInit.AclVerified -and $customInit.ServiceSid -eq "S-1-5-19") "7h-6: Custom service account must grant ACL to S-1-5-19 dynamically"

        $customSidStr = "S-1-5-21-314159265-271828182-1001"
        $customSidObj = New-Object System.Security.Principal.SecurityIdentifier($customSidStr)
        $customDirSec = New-Object System.Security.AccessControl.DirectorySecurity
        $customDirSec.SetAccessRuleProtection($true, $false)
        $customDirSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidSys, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        $customDirSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidAdm, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        $customDirSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($customSidObj, [System.Security.AccessControl.FileSystemRights]::Modify, $inheritBoth, $propNone, $allowCtrl)))
        $customSidMap = @{ "CORP\SvcSamAttCustom" = $customSidStr }
        Assert-Condition (Test-SamAttDirectoryAccessRulesCompliant -DirectorySecurity $customDirSec -ServiceSid "CORP\SvcSamAttCustom" -RequiredServiceAccess "Modify" -CustomSidMap $customSidMap).Ok "7h-6: Custom S-1-5-21 SID account must verify cleanly"

        # 7h-7: Inherited permissions, broad Everyone rejection & conflicting Deny rule rejection
        $inhParent = Join-Path $ciTemp "Hf2434_InhParent"
        $inhChild = Join-Path $inhParent "Child"
        New-Item -ItemType Directory -Path $inhChild -Force | Out-Null
        $inhParentSec = [System.IO.Directory]::GetAccessControl($inhParent, [System.Security.AccessControl.AccessControlSections]::Access)
        $inhParentSec.SetAccessRuleProtection($true, $false)
        $inhParentSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidSys, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        $inhParentSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidAdm, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        $inhParentSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidNetSvc, [System.Security.AccessControl.FileSystemRights]::Modify, $inheritBoth, $propNone, $allowCtrl)))
        [System.IO.Directory]::SetAccessControl($inhParent, $inhParentSec)
        Assert-Condition (Test-SamAttDirectoryAccessRulesCompliant -DirectoryPath $inhChild -ServiceSid "S-1-5-20" -RequiredServiceAccess "Modify").Ok "7h-7: Inherited Allow ACLs from parent must verify on child directory"

        $inhParentSec.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidNetSvc, [System.Security.AccessControl.FileSystemRights]::WriteData, $inheritBoth, $propNone, $denyCtrl)))
        [System.IO.Directory]::SetAccessControl($inhParent, $inhParentSec)
        $inheritedDenyCaught = $false
        try {
            [void](Test-SamAttDirectoryAccessRulesCompliant -DirectoryPath $inhChild -ServiceSid "S-1-5-20" -RequiredServiceAccess "Modify")
        } catch {
            if ($_.Exception.Message -match "STATE_DIR_ACL_VERIFICATION_FAILED" -and $_.Exception.Message -match "Conflicting Deny") {
                $inheritedDenyCaught = $true
            }
        }
        Assert-Condition $inheritedDenyCaught "7h-7: Conflicting inherited Deny rule must fail verification with STATE_DIR_ACL_VERIFICATION_FAILED"

        $broadDirSec = New-Object System.Security.AccessControl.DirectorySecurity
        $broadDirSec.SetAccessRuleProtection($true, $false)
        $broadDirSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidSys, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        $broadDirSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidAdm, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        $broadDirSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidNetSvc, [System.Security.AccessControl.FileSystemRights]::Modify, $inheritBoth, $propNone, $allowCtrl)))
        $broadDirSec.SetAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidEveryone, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritBoth, $propNone, $allowCtrl)))
        $everyoneCaught = $false
        try {
            [void](Test-SamAttDirectoryAccessRulesCompliant -DirectorySecurity $broadDirSec -ServiceSid "S-1-5-20" -RequiredServiceAccess "Modify")
        } catch {
            if ($_.Exception.Message -match "STATE_DIR_ACL_VERIFICATION_FAILED" -and $_.Exception.Message -match "S-1-1-0") {
                $everyoneCaught = $true
            }
        }
        Assert-Condition $everyoneCaught "7h-7: Everyone FullControl must be rejected fail-closed"

        # 7h-8: Application-only rollback preserves persistent State, scanner_locks sentinel, authorized ACE, Config\.env & Certs
        $prodLockDir = Join-Path $prodRoot "State\scanner_locks"
        $persistMarker = Join-Path $prodLockDir "persistent-state-marker.txt"
        [System.IO.File]::WriteAllText($persistMarker, "KEEP_STATE_ACROSS_ROLLBACK`r`n", [System.Text.UTF8Encoding]::new($false))
        $prodLockSecPersist = [System.IO.Directory]::GetAccessControl($prodLockDir, [System.Security.AccessControl.AccessControlSections]::Access)
        $prodLockSecPersist.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sidLocSvc, [System.Security.AccessControl.FileSystemRights]::ReadAndExecute, $inheritBoth, $propNone, $allowCtrl)))
        [System.IO.Directory]::SetAccessControl($prodLockDir, $prodLockSecPersist)

        & $cleanRbPs1 -SamAttRoot $prodRoot -BackupRootDir $prodBackup -DeploymentsDir $prodDeploy -SnapshotDir $upgradedSnapDir -SkipServiceRestart
        Assert-Condition ($LASTEXITCODE -eq 0) "7h-8: Rollback with pre-existing State & authorized ACE must succeed"
        Assert-Condition ((Test-Path -LiteralPath $persistMarker -PathType Leaf) -and (Get-Content -LiteralPath $persistMarker -Raw).Trim() -eq "KEEP_STATE_ACROSS_ROLLBACK") "7h-8: Persistent State marker must survive Rollback"
        Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $prodCfg ".env") -Algorithm SHA256).Hash) -eq $preEnvHash) "7h-8: Config\.env must survive Rollback"
        Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $prodCerts "server.crt") -Algorithm SHA256).Hash) -eq $preCertHash) "7h-8: Certs\server.crt must survive Rollback"

        # 7h-9: Fail-closed Rollback when ACL provisioning/verification fails BEFORE modifying Active App
        $preDenyPkgHash = (Get-FileHash -LiteralPath (Join-Path $prodApp "package.json") -Algorithm SHA256).Hash
        Remove-Item -LiteralPath $prodEnvTs -Force
        $denySecProd = [System.IO.Directory]::GetAccessControl($prodLockDir, [System.Security.AccessControl.AccessControlSections]::Access)
        $denyRuleProd = New-Object System.Security.AccessControl.FileSystemAccessRule($sidNetSvc, [System.Security.AccessControl.FileSystemRights]::WriteData, $inheritBoth, $propNone, $denyCtrl)
        $denySecProd.AddAccessRule($denyRuleProd)
        [System.IO.Directory]::SetAccessControl($prodLockDir, $denySecProd)
        try {
            $failAclRbRes = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", $cleanRbPs1,
                "-SamAttRoot", $prodRoot, "-BackupRootDir", $prodBackup, "-DeploymentsDir", $prodDeploy, "-SnapshotDir", $upgradedSnapDir, "-SkipServiceRestart"
            ) -WorkingDirectory $ciTemp -AllowNonZeroExit -FailureCode "HF2434_ACL_FAIL_EXEC"
            $failAclCombined = $failAclRbRes.StdOut + "`n" + $failAclRbRes.StdErr
            Assert-Condition ($failAclRbRes.ExitCode -ne 0 -and ($failAclCombined -match "STATE_DIR_ACL_VERIFICATION_FAILED")) "7h-9: Rollback must fail closed with STATE_DIR_ACL_VERIFICATION_FAILED when conflicting Deny rule exists"
            Assert-Condition (-not (Test-Path -LiteralPath $prodEnvTs)) "7h-9: Active App must NOT be modified when State ACL verification fails pre-stop"
            Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $prodApp "package.json") -Algorithm SHA256).Hash) -eq $preDenyPkgHash) "7h-9: Active App package.json must remain untouched when ACL check fails"
        } finally {
            $cleanDenySec = [System.IO.Directory]::GetAccessControl($prodLockDir, [System.Security.AccessControl.AccessControlSections]::Access)
            [void]$cleanDenySec.RemoveAccessRule($denyRuleProd)
            [System.IO.Directory]::SetAccessControl($prodLockDir, $cleanDenySec)
        }
        & $cleanRbPs1 -SamAttRoot $prodRoot -BackupRootDir $prodBackup -DeploymentsDir $prodDeploy -SnapshotDir $upgradedSnapDir -SkipServiceRestart
        Assert-Condition ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $prodEnvTs -PathType Leaf)) "7h-9: Rollback recovery after removing Deny rule must succeed"

        # 7h-10: Preservation of active scanner lock behavior & quiescence gate
        $liveLockPath = Join-Path $prodLockDir "scanner-device-991.lock"
        [System.IO.File]::WriteAllText($liveLockPath, (@{ machineNo = 991; operation = "TIME_SYNC"; pid = $PID } | ConvertTo-Json -Compress) + "`r`n", [System.Text.UTF8Encoding]::new($false))
        try {
            $liveLockBlocked = Invoke-SamAttNativeCommand -Executable $ps51Exe -Arguments @(
                "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", $cleanRbPs1,
                "-SamAttRoot", $prodRoot, "-BackupRootDir", $prodBackup, "-DeploymentsDir", $prodDeploy, "-SnapshotDir", $upgradedSnapDir, "-SkipServiceRestart"
            ) -WorkingDirectory $ciTemp -AllowNonZeroExit -FailureCode "HF2434_LIVE_LOCK_EXEC"
            Assert-Condition ($liveLockBlocked.ExitCode -ne 0 -and (($liveLockBlocked.StdOut + "`n" + $liveLockBlocked.StdErr) -match "ROLLBACK_BLOCKED_ACTIVE_SCANNER_OPERATION")) "7h-10: Rollback must fail closed when live scanner lock is active"
            Assert-Condition (Test-Path -LiteralPath $liveLockPath -PathType Leaf) "7h-10: Active scanner lock file must NOT be removed indiscriminately"
        } finally {
            Remove-Item -LiteralPath $liveLockPath -Force -ErrorAction SilentlyContinue
        }

        Write-Host "[PASS] Test 7/7: Full Windows Upgrade Pipeline, Backup/Rollback Nested Parity, Fresh PS 5.1 CleanToolkit, Missing Dependency Fail-Closed & HOTFIX #24.3.4 SID ACL Gates Verified!" -ForegroundColor Green

        Write-Host "=== [Win CI Upgrade Test 8/8] Windows ESM file:/// URI Conversion (Spaces, Unicode, #, %) & Node Runtime Consistency (P0-08/P0-09) ===" -ForegroundColor Cyan
        # 8a. Drive-letter tsx loader URI format & real Node --import execution
        $wsUriCheck = ConvertTo-SamAttNodeFileUri -Path $wsTsxLoader
        Assert-Condition ($wsUriCheck.StartsWith("file:///")) "Drive-letter loader path must convert to file:/// URI (got: $wsUriCheck)"

        # 8b. Special-character path (spaces, Unicode Thai, #, %) real Node.js --import execution
        $thaiLabel = ([string][char]0x0E17) + ([string][char]0x0E14) + ([string][char]0x0E2A) + ([string][char]0x0E2D) + ([string][char]0x0E1A)
        $specialDir = Join-Path $ciTemp "esm uri space\$thaiLabel\hash#dir\pct%20dir"
        New-Item -ItemType Directory -Path $specialDir -Force | Out-Null
        $specialLoader = Join-Path $specialDir "preload#100%.mjs"
        Set-Content -LiteralPath $specialLoader -Value "globalThis.__samAttEsmPreloadOk = 'OK_SPECIAL_URI';" -Encoding ASCII
        $specialUri = ConvertTo-SamAttNodeFileUri -Path $specialLoader
        Assert-Condition ($specialUri.StartsWith("file:///")) "Special path URI must start with file:///"
        Assert-Condition ($specialUri.Contains("%23") -and $specialUri.Contains("%2520")) "Special path URI must percent-encode # and %"
        $esmExecRes = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("--import", $specialUri, "-e", "process.stdout.write(String(globalThis.__samAttEsmPreloadOk || 'MISSING'));") -WorkingDirectory $WorkspaceRoot -FailureCode "WIN_ESM_SPECIAL_URI_EXEC_FAILED"
        Assert-Condition ($esmExecRes.StdOut -eq "OK_SPECIAL_URI") "Node.js --import must load module across space, Unicode, #, and % path segments"

        # 8c. Missing module file must fail closed
        $missingUriRejected = $false
        try {
            [void](ConvertTo-SamAttNodeFileUri -Path (Join-Path $ciTemp "missing_loader_dir\loader.mjs"))
        } catch {
            if ($_.Exception.Message -match "NODE_IMPORT_FILE_NOT_FOUND") {
                $missingUriRejected = $true
            }
        }
        Assert-Condition $missingUriRejected "ConvertTo-SamAttNodeFileUri must fail closed when target loader file is missing"

        # 8d. Node.js runtime precedence: PATH (actions/setup-node) over C:\Program Files\nodejs\node.exe, plus explicit override & fail-closed checks
        $nodePathEnvSnap = Save-SamAttProcessEnvSnapshot -Names @("NODE_EXECUTABLE_PATH", "PATH")
        $decoyBinDir     = Join-Path $ciTemp "decoy_node_bin"
        New-Item -ItemType Directory -Path $decoyBinDir -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $decoyBinDir "node.exe") -Value "DECOY_NOT_EXECUTABLE" -Encoding ASCII
        try {
            $origPathVal = [System.Environment]::GetEnvironmentVariable("PATH", "Process")
            Remove-Item Env:NODE_EXECUTABLE_PATH -ErrorAction SilentlyContinue
            $pathResolved = Resolve-SamAttNodeRuntime
            Assert-Condition ([string]::Equals($pathResolved.NodeExe, $nodeInfo.NodeExe, [System.StringComparison]::OrdinalIgnoreCase)) "Default Resolve-SamAttNodeRuntime must pick active PATH Node ($($nodeInfo.NodeExe)), not stale Program Files (picked: $($pathResolved.NodeExe))"
            if (-not [string]::IsNullOrWhiteSpace($ExpectedNodeVersion)) {
                Assert-Condition ($pathResolved.NodeVersion -eq $ExpectedNodeVersion) "Default PATH NodeVersion must equal ExpectedNodeVersion '$ExpectedNodeVersion' (got '$($pathResolved.NodeVersion)')"
            }

            # ExplicitPath must take precedence even when decoy node.exe is first in PATH
            $env:PATH = "$decoyBinDir;$origPathVal"
            $explicitResolved = Resolve-SamAttNodeRuntime -ExplicitPath $nodeInfo.NodeExe
            Assert-Condition ([string]::Equals($explicitResolved.NodeExe, $nodeInfo.NodeExe, [System.StringComparison]::OrdinalIgnoreCase)) "Explicit -ExplicitPath must take precedence over decoy PATH"
        } finally {
            Restore-SamAttProcessEnvSnapshot -Snapshot $nodePathEnvSnap
        }

        $missingNodeRejected = $false
        try {
            [void](Resolve-SamAttNodeRuntime -ExplicitPath (Join-Path $ciTemp "nonexistent\node.exe"))
        } catch {
            if ($_.Exception.Message -match "NODE_EXECUTABLE_NOT_FOUND") {
                $missingNodeRejected = $true
            }
        }
        Assert-Condition $missingNodeRejected "Resolve-SamAttNodeRuntime must fail closed when -ExplicitPath does not exist"

        $mismatchVersionRejected = $false
        try {
            [void](Resolve-SamAttNodeRuntime -ExplicitPath $nodeInfo.NodeExe -ExpectedVersion "v99.0.0")
        } catch {
            if ($_.Exception.Message -match "NODE_VERSION_MISMATCH") {
                $mismatchVersionRejected = $true
            }
        }
        Assert-Condition $mismatchVersionRejected "Resolve-SamAttNodeRuntime must fail closed when NodeVersion mismatches ExpectedVersion"

        Write-Host "[PASS] Test 8/8: Windows ESM file:/// URI Conversion & Node Runtime Consistency Verified!" -ForegroundColor Green

        Write-Host "=== [Win CI Upgrade Test 9/9] Production Test Environment Isolation Outside os.tmpdir() Under Polluted Production Shell (P0-01 to P0-04) ===" -ForegroundColor Cyan
        $nodeTmpRoot = Get-SamAttNodeTempRoot -NodeExe $nodeInfo.NodeExe
        $tmpPrefix   = $nodeTmpRoot.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar

        $extBaseCandidates = @(
            (Split-Path -Parent $WorkspaceRoot),
            ([System.IO.Path]::GetPathRoot($WorkspaceRoot))
        )
        $extParentDir = ""
        foreach ($candBase in $extBaseCandidates) {
            if ([string]::IsNullOrWhiteSpace($candBase) -or -not (Test-Path -LiteralPath $candBase -PathType Container)) { continue }
            $fullCand = [System.IO.Path]::GetFullPath($candBase).TrimEnd('\', '/')
            if (-not $fullCand.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase) -and -not [string]::Equals($fullCand, $nodeTmpRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
                $extParentDir = $fullCand
                break
            }
        }
        Assert-Condition (-not [string]::IsNullOrWhiteSpace($extParentDir)) "Failed to resolve external test directory outside os.tmpdir() '$nodeTmpRoot'"

        $extRoot        = [System.IO.Path]::GetFullPath((Join-Path $extParentDir ("sam_att_ext_isolation_" + [Guid]::NewGuid().ToString("N").Substring(0, 8))))
        Assert-Condition (-not $extRoot.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase)) "External root '$extRoot' must reside strictly outside os.tmpdir() '$nodeTmpRoot'"

        $sentinelFile   = Join-Path $nodeTmpRoot ("sam_att_unrelated_sentinel_" + [Guid]::NewGuid().ToString("N").Substring(0, 8) + ".txt")
        $envNamesToTrack = Resolve-SamAttDistinctEnvVarNames -Names @(
            "NODE_ENV", "SAM_ATT_TEST_ISOLATION", "SAM_ATT_DB_ENGINE", "SAM_ATT_DATA_MODE",
            "SAM_ATT_DB_HOST", "SAM_ATT_DB_PORT", "SAM_ATT_DB_NAME", "SAM_ATT_DB_USER", "SAM_ATT_DB_PASSWORD",
            "SAM_ATT_ENV_PATH", "SAM_ATT_SQLITE_PATH", "HOSOFFICE_DB_HOST", "HOSOFFICE_DB_PASSWORD",
            "SAM_ATT_ROOT", "GITHUB_TOKEN", "SAM_ATT_APPROVED_RELEASES_FILE",
            "SAM_ATT_UNRELATED_CI_MARKER", "SAM_ATT_ABSENT_CI_VAR", "Sam_Att_Case_Test", "SAM_ATT_CASE_TEST",
            "npm_config_omit", "NPM_CONFIG_OMIT"
        )
        $origRunnerEnvSnap = Save-SamAttProcessEnvSnapshot -Names $envNamesToTrack

        try {
            [System.IO.File]::WriteAllText($sentinelFile, "DO_NOT_DELETE_UNRELATED_TMP_FILE`r`n", [System.Text.UTF8Encoding]::new($false))

            $extProdRoot    = Join-Path $extRoot "WebApps\Sam_Att"
            $extProdApp     = Join-Path $extProdRoot "App"
            $extProdCfg     = Join-Path $extProdRoot "Config"
            $extProdCerts   = Join-Path $extProdRoot "Certs"
            $extDeploy      = Join-Path $extRoot "Deployments"
            $extArtifacts   = Join-Path $extDeploy "artifacts"
            $extCfgEnv      = Join-Path $extProdCfg ".env"
            $extPreSqlite   = (Join-Path $extRoot "ext_prod_preflight.sqlite").Replace('\', '/')
            New-Item -ItemType Directory -Path $extProdApp, $extProdCfg, $extProdCerts, $extArtifacts -Force | Out-Null

            # Copy clean release zip + failing Stage 4b test zip into external artifacts outside os.tmpdir()
            $extOkZip = Join-Path $extArtifacts "rel-ext-ok.zip"
            Copy-Item -LiteralPath $releaseZip -Destination $extOkZip -Force
            $extOkZipSha = (Get-FileHash -LiteralPath $extOkZip -Algorithm SHA256).Hash.ToLowerInvariant()

            $failToolkitDir = Join-Path $extRoot "FailStageToolkit"
            Invoke-SamAttRobocopyMirror -SourceDir $cleanToolkitDir -DestDir $failToolkitDir -Mirror -ExcludeNodeModules
            $failPkgObj = (Get-Content -LiteralPath (Join-Path $failToolkitDir "package.json") -Raw -Encoding UTF8) | ConvertFrom-Json
            $failPkgObj.scripts.test = "node -e `"console.error('INTENTIONAL_STAGE_4B_FAILURE'); process.exit(1);`""
            [System.IO.File]::WriteAllText((Join-Path $failToolkitDir "package.json"), (($failPkgObj | ConvertTo-Json -Depth 10) + "`r`n"), [System.Text.UTF8Encoding]::new($false))
            $extFailZip = Join-Path $extArtifacts "rel-ext-fail.zip"
            [System.IO.Compression.ZipFile]::CreateFromDirectory($failToolkitDir, $extFailZip)
            $extFailZipSha = (Get-FileHash -LiteralPath $extFailZip -Algorithm SHA256).Hash.ToLowerInvariant()

            $extPolicyPath = Join-Path $extDeploy "approved-releases.json"
            $extPolicyObj = [ordered]@{
                schemaVersion     = 1
                autoUpdate        = $false
                allowedRepository = "jk9krnvb6g-ai/Sam_Att-V2-Standalone"
                allowedBranch     = "main"
                updatedAt         = "2026-11-30T00:00:00.000Z"
                approvedReleases  = @(
                    [ordered]@{
                        id               = "rel-ext-ok"
                        version          = "2.0.0"
                        releaseTag       = "v2.0.0-ext"
                        commitSha        = $targetCommit
                        artifactSha256   = $extOkZipSha
                        minSchemaVersion = "006"
                        publishedAt      = "2026-11-30T00:00:00.000Z"
                        provenance       = "github-actions:ci-ext-isolation"
                        notesThai        = "External Non-Temp Isolation Test"
                        rollbackAllowed  = $true
                    },
                    [ordered]@{
                        id               = "rel-ext-fail"
                        version          = "2.0.0"
                        releaseTag       = "v2.0.0-ext-fail"
                        commitSha        = $targetCommit
                        artifactSha256   = $extFailZipSha
                        minSchemaVersion = "006"
                        publishedAt      = "2026-11-30T00:00:00.000Z"
                        provenance       = "github-actions:ci-ext-fail-test"
                        notesThai        = "Simulated Stage 4b Failure Test"
                        rollbackAllowed  = $true
                    }
                )
            }
            [System.IO.File]::WriteAllText($extPolicyPath, (($extPolicyObj | ConvertTo-Json -Depth 6) + "`r`n"), [System.Text.UTF8Encoding]::new($false))

            # Pre-seed external production Config\.env & SQLite DB outside os.tmpdir()
            @(
                "NODE_ENV=development",
                "SAM_ATT_DB_ENGINE=sqlite_sandbox",
                "SAM_ATT_DATA_MODE=DEMO",
                "SAM_ATT_SQLITE_PATH=$extPreSqlite",
                'SAM_ATT_DB_PASSWORD="Ext#Protected$Password2026"'
            ) -join "`r`n" | Set-Content -Path $extCfgEnv -Encoding ASCII

            $extDbInitSnap = Save-SamAttProcessEnvSnapshot -Names @("SAM_ATT_ENV_PATH", "NODE_ENV", "SAM_ATT_DB_ENGINE", "SAM_ATT_SQLITE_PATH", "SAM_ATT_TEST_ISOLATION")
            try {
                $env:SAM_ATT_ENV_PATH = $extCfgEnv
                Remove-Item Env:NODE_ENV, Env:SAM_ATT_DB_ENGINE, Env:SAM_ATT_SQLITE_PATH, Env:SAM_ATT_TEST_ISOLATION -ErrorAction SilentlyContinue
                [void](Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("--import", $wsTsxLoaderUri, "backend/src/database/cli-migrate.ts") -WorkingDirectory $WorkspaceRoot -FailureCode "CI_EXT_DB_INIT_FAILED")
            } finally {
                Restore-SamAttProcessEnvSnapshot -Snapshot $extDbInitSnap
            }

            Set-Content -Path (Join-Path $extProdApp "package.json") -Value '{"name":"sam-att-v2-standalone","version":"1.9.9"}' -Encoding ASCII
            Set-Content -Path (Join-Path $extProdApp "server.ts") -Value '// active app baseline' -Encoding ASCII
            [System.IO.File]::WriteAllText((Join-Path $extProdApp "release-manifest.json"), ('{"commitSha":"' + $targetCommit + '","version":"1.9.9"}' + "`r`n"), [System.Text.UTF8Encoding]::new($false))

            $extEnvPreHash     = (Get-FileHash -LiteralPath $extCfgEnv -Algorithm SHA256).Hash
            $extAppPkgPreHash  = (Get-FileHash -LiteralPath (Join-Path $extProdApp "package.json") -Algorithm SHA256).Hash
            $extAppSrvPreHash  = (Get-FileHash -LiteralPath (Join-Path $extProdApp "server.ts") -Algorithm SHA256).Hash
            $extAppManPreHash  = (Get-FileHash -LiteralPath (Join-Path $extProdApp "release-manifest.json") -Algorithm SHA256).Hash

            # Clear potentially pre-existing absent markers & verify Resolve-SamAttDistinctEnvVarNames / Save-SamAttProcessEnvSnapshot deduplication (FIX #9 scenario 3 & 4)
            [System.Environment]::SetEnvironmentVariable("GITHUB_TOKEN", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_APPROVED_RELEASES_FILE", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_ABSENT_CI_VAR", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_CASE_TEST", $null, "Process")
            $caseTestVal = '  MixedCase#Special$Val & Tabs' + "`t" + 'End  '
            [System.Environment]::SetEnvironmentVariable("Sam_Att_Case_Test", $caseTestVal, "Process")

            $dedupedNames = Resolve-SamAttDistinctEnvVarNames -Names @("npm_config_omit", "NPM_CONFIG_OMIT", "Sam_Att_Case_Test", "SAM_ATT_CASE_TEST")
            Assert-Condition ($dedupedNames.Count -eq 2) "Resolve-SamAttDistinctEnvVarNames must deduplicate case-variant env names on Windows (got $($dedupedNames.Count))"

            $caseDupSnap = Save-SamAttProcessEnvSnapshot -Names @("Sam_Att_Case_Test", "SAM_ATT_CASE_TEST", "SAM_ATT_ABSENT_CI_VAR")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_CASE_TEST", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_ABSENT_CI_VAR", "MUTATED_TEMP", "Process")
            Restore-SamAttProcessEnvSnapshot -Snapshot $caseDupSnap
            Assert-Condition (([System.Environment]::GetEnvironmentVariable("Sam_Att_Case_Test", "Process")) -ceq $caseTestVal) "Case-insensitive snapshot restore must preserve whitespace/special-char values byte-for-byte"
            Assert-Condition ($null -eq [System.Environment]::GetEnvironmentVariable("SAM_ATT_ABSENT_CI_VAR", "Process")) "Originally absent variable must remain absent after restore"
            # Verify repeated restore is strictly idempotent even if caller subsequently mutates env
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_CASE_TEST", "CALLER_POST_RESTORE_VAL", "Process")
            Restore-SamAttProcessEnvSnapshot -Snapshot $caseDupSnap
            Assert-Condition (([System.Environment]::GetEnvironmentVariable("SAM_ATT_CASE_TEST", "Process")) -ceq "CALLER_POST_RESTORE_VAL") "Restore-SamAttProcessEnvSnapshot must be strictly idempotent"
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_CASE_TEST", $null, "Process")

            # Unrelated caller env var (FIX #9 scenario 9)
            $unrelatedMarkerVal = '  Keep Unrelated #1 $Value & Quotes"Ok"\End  '
            [System.Environment]::SetEnvironmentVariable("SAM_ATT_UNRELATED_CI_MARKER", $unrelatedMarkerVal, "Process")

            # Pollute parent PowerShell session to simulate real Windows Server 2025 Production Shell (FIX #9 scenarios 1 & 5)
            [System.Environment]::SetEnvironmentVariable("npm_config_omit", $null, "Process")
            $pollutedEnv = [ordered]@{
                NODE_ENV               = "production"
                SAM_ATT_DB_ENGINE      = "mysql"
                SAM_ATT_DATA_MODE      = "REAL"
                SAM_ATT_DB_HOST        = "10.1.0.201"
                SAM_ATT_DB_PORT        = "3306"
                SAM_ATT_DB_NAME        = "samchuk_attendance_v2"
                SAM_ATT_DB_USER        = "  prod_user_ws  "
                SAM_ATT_DB_PASSWORD    = '  Prod#Secret$2026 & Spaces!  '
                SAM_ATT_ENV_PATH       = $extCfgEnv
                SAM_ATT_SQLITE_PATH    = (Join-Path $extRoot "forbidden_prod_sqlite.sqlite")
                HOSOFFICE_DB_HOST      = "10.1.0.201"
                HOSOFFICE_DB_PASSWORD  = '  Hos#Quote"Inside\Slash  '
                SAM_ATT_ROOT           = $extProdRoot
                npm_config_omit        = "dev"
            }
            foreach ($pk in $pollutedEnv.Keys) {
                [System.Environment]::SetEnvironmentVariable($pk, [string]$pollutedEnv[$pk], "Process")
            }

            # 9a-1. Helper-level sandbox test (Success + Idempotent Double-Close + lowercase npm_config_omit=dev + whitespace/special chars + absent + unrelated vars)
            $unitSandbox = New-SamAttIsolatedTestSandbox -NodeExe $nodeInfo.NodeExe -Prefix "sam_att_ci_unit_sb"
            try {
                Assert-Condition ($unitSandbox.SandboxDir.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase)) "SandboxDir must reside inside os.tmpdir()"
                Assert-Condition ($env:SAM_ATT_ENV_PATH -eq $unitSandbox.SandboxEnv -and $env:SAM_ATT_ENV_PATH.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase)) "SAM_ATT_ENV_PATH inside sandbox must point into os.tmpdir()"
                Assert-Condition ($env:SAM_ATT_SQLITE_PATH -eq $unitSandbox.SandboxSqlite -and $env:SAM_ATT_SQLITE_PATH.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase)) "SAM_ATT_SQLITE_PATH inside sandbox must point into os.tmpdir()"
                Assert-Condition ($env:NODE_ENV -eq "test" -and $env:SAM_ATT_DB_ENGINE -eq "sqlite_sandbox" -and $env:SAM_ATT_DB_HOST -eq "127.0.0.1") "Sandbox must force NODE_ENV=test, sqlite_sandbox, 127.0.0.1"
                Assert-Condition ($null -eq $env:SAM_ATT_DB_NAME -and $null -eq $env:SAM_ATT_DB_USER -and $null -eq $env:SAM_ATT_DB_PASSWORD -and $null -eq $env:HOSOFFICE_DB_HOST -and $null -eq $env:SAM_ATT_ROOT -and $null -eq $env:npm_config_omit -and $null -eq $env:NPM_CONFIG_OMIT) "Sandbox must scrub inherited production MySQL/HOSOffice/Root/omit env vars"
                Assert-Condition (([System.Environment]::GetEnvironmentVariable("SAM_ATT_UNRELATED_CI_MARKER", "Process")) -ceq $unrelatedMarkerVal) "Unrelated caller env var must remain untouched inside sandbox"
                # Mutate absent var inside sandbox to ensure cleanup restores it as absent
                [System.Environment]::SetEnvironmentVariable("GITHUB_TOKEN", "TEMP_MUTATED_TOKEN", "Process")
            } finally {
                Close-SamAttIsolatedTestSandbox -Sandbox $unitSandbox
                Close-SamAttIsolatedTestSandbox -Sandbox $unitSandbox
            }
            Assert-Condition (-not (Test-Path -LiteralPath $unitSandbox.SandboxDir)) "Close-SamAttIsolatedTestSandbox must delete the sandbox directory"
            Assert-Condition (Test-Path -LiteralPath $sentinelFile -PathType Leaf) "Close-SamAttIsolatedTestSandbox must NEVER delete unrelated files in os.tmpdir()"
            Assert-Condition ($null -eq [System.Environment]::GetEnvironmentVariable("GITHUB_TOKEN", "Process")) "Originally absent GITHUB_TOKEN must remain absent after sandbox close"
            Assert-Condition ($null -eq [System.Environment]::GetEnvironmentVariable("SAM_ATT_APPROVED_RELEASES_FILE", "Process")) "Originally absent SAM_ATT_APPROVED_RELEASES_FILE must remain absent after sandbox close"
            Assert-Condition (([System.Environment]::GetEnvironmentVariable("SAM_ATT_UNRELATED_CI_MARKER", "Process")) -ceq $unrelatedMarkerVal) "Unrelated caller env var must remain preserved after sandbox close"
            foreach ($pk in $pollutedEnv.Keys) {
                Assert-Condition (([System.Environment]::GetEnvironmentVariable($pk, "Process")) -ceq $pollutedEnv[$pk]) "Helper cleanup must restore caller env '$pk' byte-for-byte"
            }

            # 9a-2. Uppercase NPM_CONFIG_OMIT=dev + failed sandbox execution path (FIX #9 scenario 2 & 7)
            [System.Environment]::SetEnvironmentVariable("npm_config_omit", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("NPM_CONFIG_OMIT", "dev", "Process")
            $failedUnitSandbox = $null
            $simFailCaught = $false
            try {
                $failedUnitSandbox = New-SamAttIsolatedTestSandbox -NodeExe $nodeInfo.NodeExe -Prefix "sam_att_ci_fail_sb"
                try {
                    Assert-Condition ($null -eq [System.Environment]::GetEnvironmentVariable("NPM_CONFIG_OMIT", "Process")) "Sandbox must scrub uppercase NPM_CONFIG_OMIT"
                    throw "SIMULATED_SANDBOX_EXEC_FAILURE"
                } finally {
                    Close-SamAttIsolatedTestSandbox -Sandbox $failedUnitSandbox
                }
            } catch {
                if ($_.Exception.Message -match "SIMULATED_SANDBOX_EXEC_FAILURE") { $simFailCaught = $true }
            }
            Assert-Condition $simFailCaught "Simulated failed sandbox execution should surface test error"
            Assert-Condition (-not (Test-Path -LiteralPath $failedUnitSandbox.SandboxDir)) "Failed sandbox execution cleanup must remove sandbox directory"
            Assert-Condition (Test-Path -LiteralPath $sentinelFile -PathType Leaf) "Failed sandbox cleanup must preserve unrelated files in os.tmpdir()"
            Assert-Condition (([System.Environment]::GetEnvironmentVariable("NPM_CONFIG_OMIT", "Process")) -ceq "dev") "Failed sandbox cleanup must restore uppercase NPM_CONFIG_OMIT=dev byte-for-byte"
            $procEnvKeysAfterUpper = @(([System.Environment]::GetEnvironmentVariables("Process")).Keys | ForEach-Object { [string]$_ })
            Assert-Condition (($procEnvKeysAfterUpper -ccontains "NPM_CONFIG_OMIT")) "Failed sandbox cleanup must preserve exact original NPM_CONFIG_OMIT casing"

            # 9a-3. Partial initialization failure rollback test (FIX #9 scenario 8)
            $partialHookHit = $false
            $prePartialCount = @(Get-ChildItem -LiteralPath $nodeTmpRoot -Filter "sam_att_partial_init_*" -Directory -ErrorAction SilentlyContinue).Count
            try {
                [void](New-SamAttIsolatedTestSandbox -NodeExe $nodeInfo.NodeExe -Prefix "sam_att_partial_init" -PreReturnValidationHook {
                    throw "SIMULATED_PARTIAL_INIT_FAILURE"
                })
            } catch {
                if ($_.Exception.Message -match "SIMULATED_PARTIAL_INIT_FAILURE") { $partialHookHit = $true }
            }
            Assert-Condition $partialHookHit "Partial initialization failure hook should trigger rollback error"
            $postPartialCount = @(Get-ChildItem -LiteralPath $nodeTmpRoot -Filter "sam_att_partial_init_*" -Directory -ErrorAction SilentlyContinue).Count
            Assert-Condition ($postPartialCount -eq $prePartialCount) "Partial initialization failure must remove newly created sandbox directory"
            Assert-Condition (Test-Path -LiteralPath $sentinelFile -PathType Leaf) "Partial init failure cleanup must preserve unrelated files in os.tmpdir()"
            Assert-Condition (([System.Environment]::GetEnvironmentVariable("NPM_CONFIG_OMIT", "Process")) -ceq "dev") "Partial init failure must restore uppercase NPM_CONFIG_OMIT=dev byte-for-byte"
            Assert-Condition (([System.Environment]::GetEnvironmentVariable("SAM_ATT_UNRELATED_CI_MARKER", "Process")) -ceq $unrelatedMarkerVal) "Partial init failure must preserve unrelated env vars"
            Assert-Condition ($null -eq [System.Environment]::GetEnvironmentVariable("GITHUB_TOKEN", "Process")) "Partial init failure must restore absent env vars as absent"

            # Reset lowercase npm_config_omit="dev" for full Stage_Build_Sam_Att.ps1 tests below
            [System.Environment]::SetEnvironmentVariable("NPM_CONFIG_OMIT", $null, "Process")
            [System.Environment]::SetEnvironmentVariable("npm_config_omit", "dev", "Process")

            # 9b. Verify UNSAFE_TEST_ENV_PATH still rejects SAM_ATT_ENV_PATH outside os.tmpdir() in test runtime (no guard bypass)
            $envTsUri = ConvertTo-SamAttNodeFileUri -Path (Join-Path $WorkspaceRoot "backend\src\config\env.ts")
            $unsafeProbeSnap = Save-SamAttProcessEnvSnapshot -Names @("SAM_ATT_ENV_PATH", "NODE_ENV")
            try {
                $env:NODE_ENV = "test"
                $env:SAM_ATT_ENV_PATH = $extCfgEnv
                $unsafeProbe = Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @(
                    "--import", $wsTsxLoaderUri,
                    "--input-type=module",
                    "-e", "import('$envTsUri').then((m) => { try { m.resolveDotEnvFilePath(); process.exit(2); } catch (e) { if (String(e.message).includes('UNSAFE_TEST_ENV_PATH')) { process.stdout.write('GUARD_OK'); process.exit(0); } console.error(e); process.exit(3); } });"
                ) -WorkingDirectory $WorkspaceRoot -AllowNonZeroExit -FailureCode "UNSAFE_GUARD_PROBE_FAILED"
                Assert-Condition ($unsafeProbe.ExitCode -eq 0 -and ($unsafeProbe.StdOut -match "GUARD_OK")) "UNSAFE_TEST_ENV_PATH security guard must remain strictly enforced"
            } finally {
                Restore-SamAttProcessEnvSnapshot -Snapshot $unsafeProbeSnap
            }

            # 9c. Execute REAL Stage_Build_Sam_Att.ps1 WITHOUT -SkipTests against non-temp external directories & polluted production shell
            $extStageLog = Join-Path $extDeploy "logs\ci_ext_stage_full_tests.log"
            $extStageRes = Join-Path $extRoot "ext_stage_res.json"
            & $stageScriptClean -SamAttRoot $extProdRoot -DeploymentsDir $extDeploy -ApprovedReleasesPath $extPolicyPath -ApprovedReleaseId "rel-ext-ok" -SourceArchivePath $extOkZip -NodeExecutablePath $nodeInfo.NodeExe -LogFilePath $extStageLog -ResultJsonPath $extStageRes
            Assert-Condition ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $extStageRes)) "Stage_Build_Sam_Att.ps1 WITHOUT -SkipTests must PASS when DeploymentsDir & parent SAM_ATT_ENV_PATH are outside os.tmpdir()"
            $extStageMeta = (Get-Content -LiteralPath $extStageRes -Raw -Encoding UTF8) | ConvertFrom-Json
            Assert-SamAttNoForbiddenRepoArtifacts -RootDir ([string]$extStageMeta.stagedAppDir) -FailureCode "FORBIDDEN_CI_ARTIFACT_IN_STAGING"

            $extLogText = Get-Content -LiteralPath $extStageLog -Raw -Encoding UTF8
            $idx4b = $extLogText.IndexOf("[Stage 4b/6]")
            $idx4c = $extLogText.IndexOf("[Stage 4c/6]")
            $idx5  = $extLogText.IndexOf("[Stage 5/6]")
            $idx6  = $extLogText.IndexOf("[Stage 6/6]")
            Assert-Condition ($idx4b -ge 0 -and $idx4c -gt $idx4b -and $idx5 -gt $idx4c -and $idx6 -gt $idx5) "Stage order must execute strictly [Stage 4b/6] -> [Stage 4c/6] -> [Stage 5/6] -> [Stage 6/6]"
            if ($extLogText -match '\[Stage 4b/6\][^\r\n]*\(([^)]+)\)') {
                $loggedSandboxPath = [System.IO.Path]::GetFullPath($Matches[1])
                Assert-Condition ($loggedSandboxPath.StartsWith($tmpPrefix, [System.StringComparison]::OrdinalIgnoreCase)) "Logged Stage 4b sandbox '$loggedSandboxPath' must reside inside os.tmpdir() '$nodeTmpRoot'"
                Assert-Condition (-not (Test-Path -LiteralPath $loggedSandboxPath)) "Stage 4b sandbox '$loggedSandboxPath' must be removed after tests pass"
            } else {
                Assert-Condition $false "Expected Stage 4b log line to report os.tmpdir() sandbox path"
            }
            Assert-Condition (Test-Path -LiteralPath $sentinelFile -PathType Leaf) "Stage 4b cleanup must NOT remove unrelated sentinel file in os.tmpdir()"
            Assert-Condition (((Get-FileHash -LiteralPath $extCfgEnv -Algorithm SHA256).Hash) -eq $extEnvPreHash) "External production Config\.env SHA-256 must remain unchanged after Stage 4b + Stage 5"
            Assert-Condition (([System.Environment]::GetEnvironmentVariable("SAM_ATT_UNRELATED_CI_MARKER", "Process")) -ceq $unrelatedMarkerVal) "Stage_Build_Sam_Att.ps1 must preserve unrelated caller env vars"
            Assert-Condition ($null -eq [System.Environment]::GetEnvironmentVariable("GITHUB_TOKEN", "Process")) "Stage_Build_Sam_Att.ps1 must leave originally absent env vars absent"
            foreach ($pk in $pollutedEnv.Keys) {
                Assert-Condition (([System.Environment]::GetEnvironmentVariable($pk, "Process")) -ceq $pollutedEnv[$pk]) "Stage_Build_Sam_Att.ps1 must restore caller env '$pk' byte-for-byte on success"
            }

            # 9d. Simulated Failing Stage 4b Test: fail closed BEFORE Stage 4c/5/6, clean temp sandbox, restore caller env, leave Active App untouched
            $extFailLog = Join-Path $extDeploy "logs\ci_ext_stage_fail_test.log"
            $stage4bFailedProperly = $false
            try {
                & $stageScriptClean -SamAttRoot $extProdRoot -DeploymentsDir $extDeploy -ApprovedReleasesPath $extPolicyPath -ApprovedReleaseId "rel-ext-fail" -SourceArchivePath $extFailZip -NodeExecutablePath $nodeInfo.NodeExe -LogFilePath $extFailLog
            } catch {
                if ($_.Exception.Message -match "STAGING_TEST_FAILED") {
                    $stage4bFailedProperly = $true
                }
            }
            Assert-Condition $stage4bFailedProperly "Simulated Stage 4b test failure must fail closed with STAGING_TEST_FAILED"
            $failLogText = Get-Content -LiteralPath $extFailLog -Raw -Encoding UTF8
            Assert-Condition ($failLogText.IndexOf("[Stage 4b/6]") -ge 0) "Failure log must record [Stage 4b/6] execution"
            Assert-Condition ($failLogText.IndexOf("[Stage 4c/6]") -lt 0 -and $failLogText.IndexOf("[Stage 5/6]") -lt 0 -and $failLogText.IndexOf("[Stage 6/6]") -lt 0) "Read-Only DB preflight [Stage 5/6] and Build/Manifest MUST NOT run when Stage 4b tests fail"
            if ($failLogText -match '\[Stage 4b/6\][^\r\n]*\(([^)]+)\)') {
                $failedSandboxPath = [System.IO.Path]::GetFullPath($Matches[1])
                Assert-Condition (-not (Test-Path -LiteralPath $failedSandboxPath)) "Failed Stage 4b sandbox '$failedSandboxPath' must still be cleaned up in finally block"
            }
            Assert-Condition (Test-Path -LiteralPath $sentinelFile -PathType Leaf) "Failure cleanup must NOT remove unrelated sentinel file in os.tmpdir()"
            Assert-Condition (([System.Environment]::GetEnvironmentVariable("SAM_ATT_UNRELATED_CI_MARKER", "Process")) -ceq $unrelatedMarkerVal) "Stage_Build_Sam_Att.ps1 failure must preserve unrelated caller env vars"
            foreach ($pk in $pollutedEnv.Keys) {
                Assert-Condition (([System.Environment]::GetEnvironmentVariable($pk, "Process")) -ceq $pollutedEnv[$pk]) "Stage_Build_Sam_Att.ps1 must restore caller env '$pk' byte-for-byte even when Stage 4b fails"
            }
            Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $extProdApp "package.json") -Algorithm SHA256).Hash) -eq $extAppPkgPreHash) "Active App package.json must remain untouched on Stage 4b failure"
            Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $extProdApp "server.ts") -Algorithm SHA256).Hash) -eq $extAppSrvPreHash) "Active App server.ts must remain untouched on Stage 4b failure"
            Assert-Condition (((Get-FileHash -LiteralPath (Join-Path $extProdApp "release-manifest.json") -Algorithm SHA256).Hash) -eq $extAppManPreHash) "Active App release-manifest.json must remain untouched on Stage 4b failure"

            Write-Host "[PASS] Test 9/9: Production Test Environment Isolation, Case-Safe Env Restoration (10/10 FIX #9 Cases) & Selective Cleanup Verified!" -ForegroundColor Green
        } finally {
            Restore-SamAttProcessEnvSnapshot -Snapshot $origRunnerEnvSnap
            Remove-Item -LiteralPath $sentinelFile -Force -ErrorAction SilentlyContinue
            Remove-Item -LiteralPath $extRoot -Recurse -Force -ErrorAction SilentlyContinue
        }
    } finally {
        Pop-Location
        Restore-SamAttProcessEnvSnapshot -Snapshot $stageOuterEnvSnap
    }
} finally {
    Remove-Item -LiteralPath $ciTemp -Recurse -Force -ErrorAction SilentlyContinue
}
exit 0
