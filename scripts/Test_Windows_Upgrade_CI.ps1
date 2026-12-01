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
    $prevInitEnv = $env:SAM_ATT_ENV_PATH
    $prevInitNodeEnv = $env:NODE_ENV
    $prevInitDbEng = $env:SAM_ATT_DB_ENGINE
    $prevInitSqlite = $env:SAM_ATT_SQLITE_PATH
    $prevInitIso = $env:SAM_ATT_TEST_ISOLATION
    try {
        $env:SAM_ATT_ENV_PATH = $prodEnvFilePath
        Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue
        Remove-Item Env:SAM_ATT_DB_ENGINE -ErrorAction SilentlyContinue
        Remove-Item Env:SAM_ATT_SQLITE_PATH -ErrorAction SilentlyContinue
        Remove-Item Env:SAM_ATT_TEST_ISOLATION -ErrorAction SilentlyContinue
        [void](Invoke-SamAttNativeCommand -Executable $nodeInfo.NodeExe -Arguments @("--import", $wsTsxLoaderUri, "backend/src/database/cli-migrate.ts") -WorkingDirectory $WorkspaceRoot -FailureCode "CI_MOCK_DB_INIT_FAILED")
    } finally {
        if ($null -eq $prevInitEnv) { Remove-Item Env:SAM_ATT_ENV_PATH -ErrorAction SilentlyContinue } else { $env:SAM_ATT_ENV_PATH = $prevInitEnv }
        if ($null -eq $prevInitNodeEnv) { Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue } else { $env:NODE_ENV = $prevInitNodeEnv }
        if ($null -eq $prevInitDbEng) { Remove-Item Env:SAM_ATT_DB_ENGINE -ErrorAction SilentlyContinue } else { $env:SAM_ATT_DB_ENGINE = $prevInitDbEng }
        if ($null -eq $prevInitSqlite) { Remove-Item Env:SAM_ATT_SQLITE_PATH -ErrorAction SilentlyContinue } else { $env:SAM_ATT_SQLITE_PATH = $prevInitSqlite }
        if ($null -eq $prevInitIso) { Remove-Item Env:SAM_ATT_TEST_ISOLATION -ErrorAction SilentlyContinue } else { $env:SAM_ATT_TEST_ISOLATION = $prevInitIso }
    }

    Set-Content -Path (Join-Path $prodApp "package.json") -Value '{"name":"sam-att-v2-standalone","version":"2.0.0"}' -Encoding ASCII
    Set-Content -Path (Join-Path $prodApp "server.ts") -Value '// legacy app without cli-stage.ts' -Encoding ASCII
    Set-Content -Path (Join-Path $prodCerts "server.crt") -Value '---CERT-SENTINEL---' -Encoding ASCII
    Set-Content -Path (Join-Path $prodCerts "server.key") -Value '---KEY-SENTINEL---' -Encoding ASCII

    $preEnvHash  = (Get-FileHash -LiteralPath (Join-Path $prodCfg ".env") -Algorithm SHA256).Hash
    $preCertHash = (Get-FileHash -LiteralPath (Join-Path $prodCerts "server.crt") -Algorithm SHA256).Hash
    $preKeyHash  = (Get-FileHash -LiteralPath (Join-Path $prodCerts "server.key") -Algorithm SHA256).Hash

    Write-Host "=== [Win CI Upgrade Test 5/7] Tampered Archive & Missing Archive Fail-Closed Verification (P0-07) ===" -ForegroundColor Cyan
    $tamperedZip = Join-Path $ciTemp "tampered.zip"
    [System.IO.File]::WriteAllText($tamperedZip, "MALICIOUS_TAMPERED_BYTES", [System.Text.UTF8Encoding]::new($false))

    $stageScriptClean = Join-Path $cleanToolkitDir "scripts\Stage_Build_Sam_Att.ps1"
    $prevNodeEnv = $env:NODE_ENV
    $prevOmit    = $env:npm_config_omit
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

        Write-Host "[PASS] Test 7/7: Full Windows Upgrade Pipeline, Backup/Rollback Nested Parity & Fail-Closed Gates Verified!" -ForegroundColor Green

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
        $prevEnvNodeExe = $env:NODE_EXECUTABLE_PATH
        $prevPathEnv    = $env:PATH
        $decoyBinDir    = Join-Path $ciTemp "decoy_node_bin"
        New-Item -ItemType Directory -Path $decoyBinDir -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $decoyBinDir "node.exe") -Value "DECOY_NOT_EXECUTABLE" -Encoding ASCII
        try {
            Remove-Item Env:NODE_EXECUTABLE_PATH -ErrorAction SilentlyContinue
            $pathResolved = Resolve-SamAttNodeRuntime
            Assert-Condition ([string]::Equals($pathResolved.NodeExe, $nodeInfo.NodeExe, [System.StringComparison]::OrdinalIgnoreCase)) "Default Resolve-SamAttNodeRuntime must pick active PATH Node ($($nodeInfo.NodeExe)), not stale Program Files (picked: $($pathResolved.NodeExe))"
            if (-not [string]::IsNullOrWhiteSpace($ExpectedNodeVersion)) {
                Assert-Condition ($pathResolved.NodeVersion -eq $ExpectedNodeVersion) "Default PATH NodeVersion must equal ExpectedNodeVersion '$ExpectedNodeVersion' (got '$($pathResolved.NodeVersion)')"
            }

            # ExplicitPath must take precedence even when decoy node.exe is first in PATH
            $env:PATH = "$decoyBinDir;$prevPathEnv"
            $explicitResolved = Resolve-SamAttNodeRuntime -ExplicitPath $nodeInfo.NodeExe
            Assert-Condition ([string]::Equals($explicitResolved.NodeExe, $nodeInfo.NodeExe, [System.StringComparison]::OrdinalIgnoreCase)) "Explicit -ExplicitPath must take precedence over decoy PATH"
        } finally {
            $env:PATH = $prevPathEnv
            if ($null -eq $prevEnvNodeExe) { Remove-Item Env:NODE_EXECUTABLE_PATH -ErrorAction SilentlyContinue } else { $env:NODE_EXECUTABLE_PATH = $prevEnvNodeExe }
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
    } finally {
        Pop-Location
        if ($null -eq $prevNodeEnv) { Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue } else { $env:NODE_ENV = $prevNodeEnv }
        if ($null -eq $prevOmit) { Remove-Item Env:npm_config_omit -ErrorAction SilentlyContinue } else { $env:npm_config_omit = $prevOmit }
    }
} finally {
    Remove-Item -LiteralPath $ciTemp -Recurse -Force -ErrorAction SilentlyContinue
}
exit 0
