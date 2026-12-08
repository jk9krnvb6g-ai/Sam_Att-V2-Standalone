# HOTFIX #24 FINAL CONSOLIDATION REPORT
## Full System Audit, Stabilization & Production Readiness Summary

- **Project:** Sam_Att V2 Standalone (Samchuk Hospital)
- **Repository:** `jk9krnvb6g-ai/Sam_Att-V2-Standalone`
- **Standard:** `SAM-DEV V1.3 FINAL EDITION`
- **Baseline Commit:** `ab3f69437ca98b5be4bc875c5409adec00eac439` (CI #90) / `e3e35734185838830245709bc14dd9aff0270ee3` (CI #91 — CI Syntax Patch) / `3b6f654ce83d7d8cceaf83572ae02d099c8d13b2` (CI #92 — CI Syntax Patch Stabilization) / `fa7d2f435798f658f1d7d5883f6543702333a4bf` (CI #93 — Dependency Lockfile Sync) / `5fcd59f1200a3f8b698027cf0067bb163a451593` (CI #94 — Module 05 Rollback Fixture Completeness) / `968a1bdb40a5d7e37abce8aa7358077dbdda71f6` (CI #95 — Module 05 Exit Code Isolation)
- **Reference GitHub Actions CI:** Run `#90`, Run `#91`, Run `#92`, Run `#93`, Run `#94` & Run `#95`
- **Execution Workspace:** Linux Dev Container (`NO_POWERSHELL_ON_LINUX`)

---

## 1. Executive Summary

Run `#90` proved that **Early Gate HF24.3.10**, **Windows Upgrade Test 7/7**, **SID-based ACL verification**, **DryRun Contract `7i-01..7i-20`**, **Validator Matrix `7j-01..7j-20`**, **Negative Exit Isolation `7k-01..7k-12`**, **Windows ESM Test 8/8**, **Production Environment Isolation Test 9/9**, and **Case-Safe Env Restoration** all passed, before failing at the very end of `scripts/Test_Windows_Upgrade_CI.ps1` with `WIN_CI_UNEXPECTED_LASTEXITCODE`. After resolving Run `#90`, **Run `#91`** (`e3e35734185838830245709bc14dd9aff0270ee3`) confirmed PASS across **Windows PowerShell 5.1 Early Gate**, **Node.js `v26.13.1` runtime verification**, **`.NET 10 x86` runtime**, **`ScannerTimeCli` x86 build & smoke test**, **typecheck/lint/build**, **application regression tests**, **backup/rollback/lifecycle integrity**, **Windows Upgrade Harness `9/9`**, **Consolidation Gate `7l-01..7l-08`**, and **harness exit `0`**, then failed during `Package Authoritative CI Release Bundle` due to `InvalidVariableReferenceWithDrive` (`#$dryIter:` at `.github/workflows/ci.yml:1920`).

Following that syntax patch, **Run `#92`** (`3b6f654ce83d7d8cceaf83572ae02d099c8d13b2`) proved that the new **Early Workflow AST Validation Gate** parsed all CI workflow PowerShell blocks cleanly (`ST-01`..`ST-04`) and triggered `InvalidVariableReferenceWithDrive` + non-zero exit on the `malformed_ci_probe.yml` fixture, failing only inside **Self-Test 5 (`SELF_TEST_5_FAILED`)** at `scripts/Test_Workflow_PowerShell_Ast.ps1:772` because Windows PowerShell 5.1 wrapped the stderr message at console width (`Step=Step With\r\nInvalid Variable Colon`). After stabilizing `ST-05` + `ST-07`, **Run `#93`** (`fa7d2f435798f658f1d7d5883f6543702333a4bf`) passed the stabilized Early Workflow AST Validation Gate and failed at `npm ci` (`EUSAGE: Missing: yaml@2.9.1 from lock file`), which was resolved by synchronizing `package-lock.json` via `npm@11.20.0 install --package-lock-only` and `npm ci`.

Next, **Run `#94`** (`5fcd59f1200a3f8b698027cf0067bb163a451593`) passed Workflow PowerShell AST Validation, `npm ci`, `ScannerTimeCli` x86 build and smoke tests, application regression tests, Windows Upgrade Harness `9/9`, Consolidation Gate `7l`, authoritative release ZIP creation and clean extraction, Module 04 Scanner State / SID-based ACL / service identity verification, historical static checkout verification, and legacy application-only rollback, failing only in **Module 05 modern `SCANNER_TIME_CAPABLE` rollback** at `scripts/BootstrapRuntime.ps1:497` with `ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing scanner artifact 'ScannerSyncCli.dll'`. After populating the complete 20-file legacy / 25-file modern scanner runtime inventories, **Run `#95`** (`968a1bdb40a5d7e37abce8aa7358077dbdda71f6`) verified authoritative release ZIP creation and clean extraction, Module 04 SID-based ACL provisioning, all 25 scanner runtime artifacts, legacy rollback (23 verified files), modern rollback (28 verified files), fresh PowerShell 5.1 extracted bundle rollback, all Module 05 Tests 1–12, missing/tampered scanner artifact fail-closed behavior, anti-downgrade protection, and active application / protected resource preservation — failing only at the Module 04/05 completion boundary (`.github/workflows/ci.yml:2614`) with `MODULE0405_UNEXPECTED_LASTEXITCODE: Unexpected non-zero LASTEXITCODE (1) at completion boundary`.

This **Module 05 Exit Code Isolation** consolidation preserves all passing application, scanner, security, lifecycle, backup, rollback, Early AST Gate, `package-lock.json`, and Module 05 25-file fixture fixes while eliminating expected negative child exit-code leakage in Module 05:
1. Identifies the exact operation setting `$global:LASTEXITCODE = 1` in Module 05: when `$rbTestRoot\Config\.env` exists on disk (created for protected resource preservation in `Test 11`), `Rollback_Sam_Att.ps1` line `215` calls `Get-SamAttAppliedDatabaseMigrations` (`scripts/ReleaseIdentity.ps1:1429-1435`), which executes `& $nodeCmd.Source --import tsx backend\src\database\cli-preflight.ts --json 2>$null`. Because there is no live MySQL server in the offline CI sandbox, `cli-preflight.ts` exits with code `1` (`$global:LASTEXITCODE = 1`) before falling back to `OFFLINE_SANDBOX_DISK_MIGRATIONS`. In `Test 6b`, `Test 7`, `Test 8b`, and `Test 9`, `Test-SnapshotIntegrityBeforeStop` (line `203`) passes because `Update-Module05SnapshotManifestAfterTamper` resigned `backup-manifest.json`, so execution runs line `215` (setting `$global:LASTEXITCODE = 1`) and then throws `ROLLBACK_SCANNER_ARTIFACT_TAMPERED` at line `234` (`Assert-SamAttScannerTimeCliIntegrity`) before reaching `Invoke-SamAttRobocopyMirror` (line `308`). Because `Test 9` was the final negative rollback test before the completion boundary, `$global:LASTEXITCODE = 1` remained active at line `2614`.
2. Implements **`Invoke-Module05ExpectedNegativeAction`** across all 7 expected negative rollback scenarios (`IncompleteFixturePreflight`, `Test6a`, `Test6b`, `Test7`, `Test8a`, `Test8b`, `Test9`), capturing `PreLastExit`, `ChildExit`, `PostInvokeLastExit`, `ExpectedErrorCode`, `ExpectedErrorReason`, `PostAssertLastExit`, and `CleanupResult`, isolating `$global:LASTEXITCODE = 0` strictly after all 7 required conditions pass, and adds Windows PowerShell 5.1 Self-Test Matrix **`M05-ST01`..`M05-ST08`** while keeping the final `MODULE0405_UNEXPECTED_LASTEXITCODE` guard active.

---

## 2. Complete Repository Audit Matrix

| Area | Files Audited | Scope & Findings | Status |
| :--- | :--- | :--- | :---: |
| **Upgrade CI Harness** | `scripts/Test_Windows_Upgrade_CI.ps1` | Found unisolated expected negative `$global:LASTEXITCODE` at `Test 9d` (Run `#90` failure), plus masked unisolated sites (`Test 2/7`, `Test 5a`, `Test 7d`, `7g-1..7g-3`) and hidden `finally` cleanup (`-ErrorAction SilentlyContinue` on `$extRoot`, `$sentinelFile`, `$ciTemp`). | Fixed (`Invoke-WinCiExpectedNegativeAction`, `7l-01..7l-08`, visible `finally`) |
| **Update Queue Worker** | `scripts/UpdateWorker.ps1` | Found unisolated `& $NodeExe` (`process.exit(2)` on hash mismatch) in `Test-RequestHashValid` + silent temp cleanup. | Fixed (`Invoke-SamAttNativeCommand -AllowNonZeroExit` + `$global:LASTEXITCODE = 0` + `Write-Warning`) |
| **GitHub Actions CI Workflow & Module 05 Fixture / Exit Isolation** | `.github/workflows/ci.yml` | Audited Readiness checks (`hf19ReadinessTail` preserved) and all 12 PowerShell `run` blocks using real YAML parser (`yaml`). Fixed Run `#91` `InvalidVariableReferenceWithDrive` (`#$dryIter:` at line `1920`). Fixed Run `#94` incomplete Module 05 synthetic scanner fixture (`ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing scanner artifact 'ScannerSyncCli.dll'`) by populating all 20 legacy and 25 modern scanner runtime files from `$cleanExtractDir\ScannerReader`, adding `Assert-Module05ModernScannerFixturePreflight`, and adding all 12 rollback regression checks (`Test 1`..`Test 12`). Fixed Run `#95` `MODULE0405_UNEXPECTED_LASTEXITCODE` by instrumenting `New-Module05IsolatedSnapshotCopy`, wrapping all 7 expected negative scenarios in `Invoke-Module05ExpectedNegativeAction` (7-condition isolation contract), and adding `M05-ST01..M05-ST08` self-tests. | Fixed (`#${dryIter}:` + Early Workflow AST Gate + Module 05 Complete Fixture, Preflight & `Invoke-Module05ExpectedNegativeAction` + `M05-ST01..M05-ST08`) |
| **Workflow AST Gate** | `scripts/Test_Workflow_PowerShell_Ast.ps1` | Zero-dependency PowerShell 5.1 AST validator executed right after checkout: extracts PowerShell `run` blocks without execution, neutralizes `${{ ... }}`, writes isolated temp scripts, parses via `Parser::ParseInput(...)`, emits unwrapped compact JSON (`[Console]::Out.WriteLine` + `-JsonDiagnosticsPath`) & separate human-readable multi-line diagnostics (`Format-SamAttWorkflowAstHumanDiagnostic`), normalizes wrapped text via `Test-SamAttAstFailureDiagnosticContract`, and includes `ST-01..ST-07` self-tests. | Stabilized after Run `#92` (Verified in CI `#93`, `#94` & `#95`; `NOT_RUN` on Linux) |
| **Dependency Lockfile** | `package.json`, `package-lock.json` | Audited `yaml: ^2.9.1` devDependency after CI `#93` `npm ci` failure (`Missing: yaml@2.9.1 from lock file`). Synchronized `package-lock.json` via `npm@11.20.0 install --package-lock-only` and verified clean `npm ci`. | Fixed (Verified in CI `#94`, `#95` & local Linux) |
| **Shared Bootstrap & Lifecycle Scripts** | `scripts/BootstrapRuntime.ps1`, `Stage_Build_Sam_Att.ps1`, `LifecycleLock.ps1`, `Register_UpdateWorker.ps1`, `Generate_ScannerTimeCli_Manifest.ps1`, `ReleaseIdentity.ps1`, `Deploy_Sam_Att.ps1`, `Rollback_Sam_Att.ps1`, `Update*.ps1`, `Backup_Sam_Att.ps1`, `Check_Sam_Att.ps1`, `HealthCheck_Sam_Att.ps1`, `Preflight_Sam_Att.ps1`, `Restart_Sam_Att.ps1`, `Uninstall_Sam_Att.ps1`, `Install_Sam_Att.ps1`, `Reconcile_BackupMetadata_Sam_Att.ps1`, `PowerShell/*.ps1`, `deployment/Deploy_Sam_Att.ps1`, `tests/ci/Test_Reconcile_Recovery_CI.ps1`, `scripts/Test_Workflow_PowerShell_Ast.ps1` | Audited all 40 `.ps1` files: 100% 7-bit ASCII, zero UTF-8 BOM, valid `param()` placement, zero unbraced `$var:` colons, zero `[System.Text.Encoding]::new()`, plural `.AreAccessRulesProtected`, zero wildcard `-LiteralPath`, zero `exit 0` inside `finally`/`catch`. | Verified compliant |
| **BAT Launchers** | `BAT/*.bat` (6), `/*.bat` (7), `deployment/Deploy_Sam_Att.bat` (1) | Audited all 14 `.bat` files: 7-bit ASCII, proper `exit /b` forwarding, escaped CMD metacharacters on echo lines. | Verified compliant |
| **TypeScript Deployment & Scanner Modules** | `backend/src/modules/deployment/*.ts`, `deployment/deploy-runner.ts`, `backend/src/modules/scanner/*` | Audited staging exclusion boundaries, fail-closed policy/hash checks, HTTP 503 guards, scanner lock isolation, and `ScannerSyncCli.exe` immutability. | Verified compliant |

---

## 3. Confirmed Root Causes & Exact Fixes

1. **Confirmed CI #90 Failure (`scripts/Test_Windows_Upgrade_CI.ps1`, `Test 9d` -> completion gate):**
   - **Root Cause:** `Test 9d` invoked `& $stageScriptClean ... -ApprovedReleaseId "rel-ext-fail"` in-process inside `try/catch`. Inside `Stage_Build_Sam_Att.ps1`, `Invoke-SamAttPackageCommand ... -Arguments @("test")` ran `node` exiting with `1` (`INTENTIONAL_STAGE_4B_FAILURE`), setting `$global:LASTEXITCODE = 1` before throwing `STAGING_TEST_FAILED`. `Test 9d` caught the expected exception and validated all failure-log, sandbox-cleanup, env-restoration, and untouched-App assertions — leaving `$LASTEXITCODE = 1` active when control reached the end-of-harness guard `if ($LASTEXITCODE -ne 0) { throw "WIN_CI_UNEXPECTED_LASTEXITCODE..." }`.
   - **Fix:** Added shared helper `Invoke-WinCiExpectedNegativeAction` that records `PreLastExit`, executes the negative action, captures `ChildExit` and `PostInvokeLastExit`, verifies non-zero failure / thrown exception plus required error & forbidden output patterns, resets `$global:LASTEXITCODE = 0` **strictly after all assertions pass**, and emits `[INFO] HF24.FINAL Isolation (<Site>): PreLastExit=... ChildExit=... PostInvokeLastExit=... PostAssertLastExit=0`. Converted `Test 2/7`, `Test 5a`, `Test 5b`, `Test 7d`, `Test 7e`, `7g-1..7g-3`, and `Test 9d` (plus explicit `STAGING_TEST_FAILED` + `INTENTIONAL_STAGE_4B_FAILURE` + `$LASTEXITCODE -eq 0` checks).
2. **Hidden `finally` Cleanup & Env Restoration Errors (`scripts/Test_Windows_Upgrade_CI.ps1`):**
   - **Root Cause:** `Test 9` `finally` and outer `$ciTemp` `finally` used `-ErrorAction SilentlyContinue` and unguarded `Restore-SamAttProcessEnvSnapshot` / `Pop-Location`.
   - **Fix:** Track cleanup and env-restoration failures explicitly. If the primary test body passed (`$test9BodyPassed` / `$stageOuterBodyPassed` / `$upgradeSuiteAllPassed`), throw `WIN_CI_CLEANUP_FAILED` / `WIN_CI_ENV_RESTORE_FAILED`. If a primary failure already occurred, emit `Write-Warning "WIN_CI_CLEANUP_WARN ..."` so the root test failure is never masked. Never place `exit 0` inside `finally` or `catch`.
3. **Worker Hash Check Exit Leakage (`scripts/UpdateWorker.ps1`):**
   - **Root Cause:** `Test-RequestHashValid` executed `& $NodeExe -e $scriptBody $tmpReq` directly (`process.exit(2)` on hash mismatch), leaking `LASTEXITCODE = 2` and silencing temp removal errors.
   - **Fix:** Executed via `Invoke-SamAttNativeCommand ... -AllowNonZeroExit`, captured `$hashExit`, warned on unexpected exit codes (`!= 0, 2`), isolated `$global:LASTEXITCODE = 0`, returned `($hashExit -eq 0)`, and added `Write-Warning` on temp cleanup failure.
4. **CI Workflow Readiness Step Negative Isolation (`.github/workflows/ci.yml`):**
   - **Root Cause:** Negative `HealthCheck_Sam_Att.ps1`, `Check_Sam_Att.ps1`, and invalid/missing `.bat` checks in the Readiness step left non-zero `$global:LASTEXITCODE` across later steps.
   - **Fix:** Added `$global:LASTEXITCODE = 0` strictly after validating each expected failure and added a pre-tail check (`READINESS_UNEXPECTED_LASTEXITCODE`) before `hf19ReadinessTail`, leaving `hf19ReadinessTail` untouched.
5. **Confirmed CI #91 PowerShell Parser Failure (`.github/workflows/ci.yml:1920`):**
   - **Root Cause:** In `Package Authoritative CI Release Bundle`, line `1920` (generated script line `108`) contained `throw "DryRun repetition violation #$dryIter: State directory created during -DryRun"`, which Windows PowerShell 5.1 parsed as an invalid drive-scoped variable reference `$dryIter:` (`InvalidVariableReferenceWithDrive`).
   - **Fix:** Updated to braced `#${dryIter}:` (`throw "DryRun repetition violation #${dryIter}: State directory created during -DryRun at $hf20UpgradeTestRoot"`), audited all 12 workflow PowerShell blocks using a real YAML AST parser (`yaml`), and added `Early Workflow PowerShell AST Validation Gate` (`scripts/Test_Workflow_PowerShell_Ast.ps1`) right after checkout.
6. **Confirmed CI #92 Self-Test 5 Line-Wrapping Failure (`scripts/Test_Workflow_PowerShell_Ast.ps1:772`):**
   - **Root Cause:** In Run `#92`, the malformed workflow probe triggered `InvalidVariableReferenceWithDrive` and exited non-zero as intended, but Windows PowerShell 5.1's redirected stderr error formatter wrapped the diagnostic at console width (`Step=Step With\r\nInvalid Variable Colon`), failing Self-Test 5's raw substring check `-notmatch [regex]::Escape("Step With Invalid Variable Colon")`. Audit of remaining `scripts/` and `.github/workflows/ci.yml` assertions confirmed no equivalent raw multi-word stderr wrap dependency elsewhere.
   - **Fix:** Added unwrapped structured JSON diagnostic emission on stdout/file (`[Console]::Out.WriteLine` + `-IncludeJsonOutput` + `-JsonDiagnosticsPath`) while keeping human-readable diagnostics separate (`Format-SamAttWorkflowAstHumanDiagnostic`, `[Console]::Error.WriteLine`), added `Normalize-SamAttAstDiagnosticText` + `Test-SamAttAstFailureDiagnosticContract`, upgraded `ST-05` to test both `-IncludeJsonOutput` and default human-readable mode, and added `ST-07` covering single-line, CRLF/LF, multi-space/indent, 4 console widths, and 16 fail-closed negative diagnostic assertions.
7. **Confirmed CI #93 Dependency Lockfile Desynchronization (`package-lock.json`):**
   - **Root Cause:** `package.json` declared `"yaml": "^2.9.1"` in `devDependencies`, but `package-lock.json` had not been updated, causing `npm ci` in Run `#93` to fail with `EUSAGE: Missing: yaml@2.9.1 from lock file`.
   - **Fix:** Synchronized `package-lock.json` using `npm@11.20.0 install --package-lock-only` and verified clean `npm ci` (adding only `yaml@2.9.1` with official registry URL and SHA-512 integrity hash without upgrading unrelated dependencies).
8. **Confirmed CI #94 Module 05 Modern Rollback Fixture Incompleteness (`.github/workflows/ci.yml`, `scripts/BootstrapRuntime.ps1:497`):**
   - **Root Cause:** In Run `#94`, Module 05 copied only `ScannerSyncCli.exe` and `FK623Attend.dll` into the synthetic legacy fixture and then copied only the 5 `ScannerTimeCli.*` files during modern upgrade. When `Rollback_Sam_Att.ps1` validated the modern `SCANNER_TIME_CAPABLE` snapshot via `Assert-SamAttScannerTimeCliIntegrity` (`scripts/BootstrapRuntime.ps1:429-520`), `ScannerTimeCli.manifest.json` required all 11 `nativeSdkDependencies` (`ScannerSyncCli.exe`, `ScannerSyncCli.dll`, `FK623Attend.dll`, `FKAttend.dll`, `FKPwdEncDec.dll`, `FKViaDev.dll`, `LFWViaDev.dll`, `FpDataConv.dll`, `FaceDataConv.dll`, `UniversalOfflineSDK.dll`, `Interop.RealSvrOcxTcpLib.dll`), failing at line `497` with `ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing scanner artifact 'ScannerSyncCli.dll'`.
   - **Fix:** Defined explicit scanner inventory arrays in `.github/workflows/ci.yml`:
     - `$requiredScannerSyncRuntimeFiles` (7 files: `ScannerSyncCli.exe`, `ScannerSyncCli.dll`, `ScannerSyncCli.deps.json`, `ScannerSyncCli.runtimeconfig.json`, `MySqlConnector.dll`, `Microsoft.Extensions.DependencyInjection.Abstractions.dll`, `Microsoft.Extensions.Logging.Abstractions.dll`),
     - `$requiredScannerNativeSdkFiles` (13 files: `FK623Attend.dll`, `FKAttend.dll`, `FKPwdEncDec.dll`, `FKViaDev.dll`, `LFWViaDev.dll`, `FpDataConv.dll`, `FaceDataConv.dll`, `UniversalOfflineSDK.dll`, `Interop.RealSvrOcxTcpLib.dll`, `LIBCURL.DLL`, `mb.dll`, `ShockwaveFlashObjects.dll`, `stdole.dll`),
     - `$requiredScannerTimeRuntimeFiles` (5 files: `ScannerTimeCli.exe`, `ScannerTimeCli.dll`, `ScannerTimeCli.deps.json`, `ScannerTimeCli.runtimeconfig.json`, `ScannerTimeCli.manifest.json`).
     Populated all 20 legacy files and all 25 modern files from `$cleanExtractDir\ScannerReader`, added `Assert-Module05ModernScannerFixturePreflight` (which reports all missing/invalid files in one pass and is verified by a negative preflight self-test reproducing the CI #94 incomplete fixture), and implemented all 12 rollback regression checks (`Test 1`..`Test 12`).
9. **Confirmed CI #95 Module 05 Expected Negative Exit-Code Leakage (`.github/workflows/ci.yml:2614`, `Rollback_Sam_Att.ps1:215`, `scripts/ReleaseIdentity.ps1:1435`):**
   - **Root Cause:** In Run `#95`, Module 05 created `$rbEnvFile = Join-Path $rbCfg ".env"` (`$rbTestRoot\Config\.env`) to test protected resource preservation (`Test 11`). During `Rollback_Sam_Att.ps1`, line `215` invokes `Get-SamAttAppliedDatabaseMigrations -SamAttRoot $SamAttRoot -AppDir $AppDir -AllowFallbackToDiskWhenOfflineSandbox:$isOfflineSandboxMode`. When `Config\.env` exists on disk, `Get-SamAttAppliedDatabaseMigrations` (`scripts/ReleaseIdentity.ps1:1429-1435`) runs `& $nodeCmd.Source --import tsx backend\src\database\cli-preflight.ts --json 2>$null`. Because there is no live MySQL server in the offline CI sandbox, `cli-preflight.ts` exits with code `1` (`process.exit(1)`), setting `$global:LASTEXITCODE = 1` before `Get-SamAttAppliedDatabaseMigrations` falls back to `OFFLINE_SANDBOX_DISK_MIGRATIONS`. In `Test 6b`, `Test 7`, `Test 8b`, and `Test 9`, `Test-SnapshotIntegrityBeforeStop` (line `203`) passes because `Update-Module05SnapshotManifestAfterTamper` resigned `backup-manifest.json`, so execution runs line `215` (setting `$global:LASTEXITCODE = 1`) and then throws `ROLLBACK_SCANNER_ARTIFACT_TAMPERED` at line `234` (`Assert-SamAttScannerTimeCliIntegrity`) before reaching `Invoke-SamAttRobocopyMirror` (line `308`, which resets `$global:LASTEXITCODE = 0` on line `309`). While `Test 6b`, `Test 7`, and `Test 8b` were masked by subsequent `New-Module05IsolatedSnapshotCopy` calls (which invoked `Invoke-SamAttRobocopyMirror`), **`Test 9`** was the final rollback test before `Test 12` and line `2614`, leaving `$global:LASTEXITCODE = 1` at the completion boundary (`MODULE0405_UNEXPECTED_LASTEXITCODE`).
   - **Fix:** Added `Invoke-Module05ExpectedNegativeAction` and `$module05NegativeTrace` to `.github/workflows/ci.yml`, instrumenting `New-Module05IsolatedSnapshotCopy` (failing closed with `MODULE05_SNAPSHOT_COPY_DIRTY_PRE_EXIT` if `PreLastExit != 0` so snapshot copies can never mask an unisolated negative test exit code), wrapping all 7 Module 05 expected negative scenarios (`IncompleteFixturePreflight`, `Test6a_MissingScannerSyncCliDllDisk`, `Test6b_MissingScannerSyncCliDllContract`, `Test7_MissingScannerTimeCliDll`, `Test8a_TamperedScannerTimeCliExe`, `Test8b_TamperedScannerSyncCliDll`, `Test9_MissingModernManifestNoDowngrade`) with 7 mandatory post-invocation checks before resetting `$global:LASTEXITCODE = 0`, and adding Windows PowerShell 5.1 Self-Test Matrix **`M05-ST01`..`M05-ST08`**.

---

## 4. Preservation Matrix (HOTFIX #24 -> #24.3.10)

| Hotfix Baseline | Preserved Invariants | Verification |
| :--- | :--- | :--- |
| `#24` / `#24.1` / `#24.2` | Separate `ScannerTimeCli` design, untouched `ScannerSyncCli.exe` (`40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`), `Read->Compare->Set->Verify`, w32time stratum checks, `raw_scans` protection, canonical `State\scanner_locks`, HMAC single-use ticket, atomic cross-process locks | Preserved & asserted (`Group A..J`, `HF24FINAL-06`, `HF24MOD05-01`) |
| `#24.3` / `#24.3.1` / `#24.3.2` | Windows CI authoritative `.NET 10 win-x86` build, child PID ownership handshake, PS parameter contracts, byte-exact `.deps`/`.runtimeconfig`, per-process test lock dir & mock runner split, migration rollback compatibility check | Preserved & asserted (`Group K`, `Group L`, HTTP `409` fixed) |
| `#24.3.3` / `#24.3.4` | `Assert-SamAttCoHostedIsolation`, `Assert-SamAttMandatoryFunctionsLoaded`, `Register_UpdateWorker.ps1` packaging, SID-based `[SecurityIdentifier]` ACL checks (`S-1-5-18`, `S-1-5-32-544`, `S-1-5-20`, `S-1-5-19`), `7h-1..7h-10` | Preserved & asserted (`Group M`, `Group D`) |
| `#24.3.5` | HTTP 503 fail-closed JSON, Keep-Alive `65s`/`70s`/`120s`, `httpTestServer.ts`, zero ECONNRESET | Preserved (`Group G`, `HF221`) |
| `#24.3.6` / `#24.3.7` / `#24.3.8` | `param()` AST validator (`Test-SamAttScriptParamBlockAst`), single `[PSCustomObject]` DryRun pipeline (`[void]` guards), `[object[]]`/`.Length` PS 5.1 normalization (`7i-01..7i-20`, `7j-01..7j-20`) | Preserved (`Group N`, `Group O`, `Group P`) |
| `#24.3.9` / `#24.3.10` | Pre-DryRun/Pre-Stop mandatory function loading (`7i-17`/`7i-17b`), Early Gate `1..14`, Extracted Release Gate `#15`, `Invoke-SamAttNativeCommand` fail-closed contract, `7k-01..7k-12`, `WIN_CI_UNEXPECTED_LASTEXITCODE`, `MODULE0405_UNEXPECTED_LASTEXITCODE` | Preserved (`Group Q`, `Group R`, `Group U`) |

---

## 5. Modified Files & Reasons

1. `scripts/Test_Windows_Upgrade_CI.ps1` — Added `Invoke-WinCiExpectedNegativeAction`, fixed Run `#90` `Test 9d` and all unisolated negative test sites (`Test 2/7`, `5a`, `5b`, `7d`, `7e`, `7g-1..3`), hardened `Test 9` / outer `finally` cleanup & env restoration visibility, and added Consolidation Regression Gate `7l` (`7l-01..7l-08`).
2. `scripts/UpdateWorker.ps1` — Isolated native exit code in `Test-RequestHashValid` via `Invoke-SamAttNativeCommand -AllowNonZeroExit` + post-check `$global:LASTEXITCODE = 0` + visible cleanup warning.
3. `.github/workflows/ci.yml` — Isolated expected negative `LASTEXITCODE` values in Readiness step (`hf19ReadinessTail` preserved verbatim), fixed line `1920` (`#$dryIter:` -> `#${dryIter}:`), inserted `Early Workflow PowerShell AST Validation Gate (HOTFIX #24 CI Syntax Patch)` right after `actions/checkout@v4`, populated complete 20-file legacy / 25-file modern scanner runtime inventories in Module 05 with `Assert-Module05ModernScannerFixturePreflight` and all 12 rollback regression checks (`Test 1`..`Test 12`), and added `Invoke-Module05ExpectedNegativeAction` (7-condition isolation contract) + `M05-ST01..M05-ST08` self-test matrix after CI `#95`.
4. `scripts/Test_Workflow_PowerShell_Ast.ps1` — Created early Windows PowerShell 5.1 workflow AST validator and stabilized Run `#92` with unwrapped compact JSON diagnostics (`-IncludeJsonOutput` / `-JsonDiagnosticsPath`), separate structured human-readable diagnostics (`Format-SamAttWorkflowAstHumanDiagnostic`), whitespace/wrap normalization (`Normalize-SamAttAstDiagnosticText`), fail-closed validator (`Test-SamAttAstFailureDiagnosticContract`), and `ST-01..ST-07` regression self-tests.
5. `package.json` / `package-lock.json` — Added `yaml` devDependency for real YAML AST parsing in repository compliance tests and synchronized `package-lock.json` (`yaml@2.9.1`) after CI `#93`.
6. `backend/tests/scanner-time-management-hf24.test.ts` — Added `Group S (HF24FINAL-01..06)`, `Group T (HF24SYNTAX-01..05)`, and `Group U (HF24MOD05-01..06)`.
7. `tests/ci/repository-ci-compliance.test.ts` — Added `Subtest 16` (`Test 9d`/`7l`/report), `Subtest 17` (real YAML PowerShell AST audit + early gate verification), `Subtest 18` (CI #92 structured JSON & wrap-normalized diagnostic matrix), `Subtest 19` (CI #94 Module 05 rollback fixture completeness, preflight, and 12 regression checks), and `Subtest 20` (CI #95 `Invoke-Module05ExpectedNegativeAction`, 7-condition isolation contract & `M05-ST01..M05-ST08` matrix).
8. `HOTFIX_24_CONSOLIDATION_REPORT.md`, `CHANGELOG.md`, `SAM_DEV_V1_3_COMPLIANCE.md`, `Docs/SAM_DEV_V1_3_COMPLIANCE.md` — Recorded consolidation stabilization + CI #91 syntax patch + CI #92 stabilization + CI #93 lockfile sync + CI #94 Module 05 rollback fixture completeness + CI #95 Module 05 exit code isolation results.

---

## 6. Before / After Runtime Evidence

- **Before (Run `#90`, commit `ab3f6943...`):**
  `[PASS] Test 9/9` printed cleanly, `finally` completed, then `if ($LASTEXITCODE -ne 0)` failed with `WIN_CI_UNEXPECTED_LASTEXITCODE` because `Test 9d` left `$global:LASTEXITCODE = 1`.
- **CI #91 (`e3e35734...`) Confirmed Passing & Remaining Blocker:**
  - **PASS on `windows-latest` CI #91:** Early Gate, Node.js `v26.13.1`, `.NET 10 x86`, `ScannerTimeCli` build & smoke test, typecheck/lint/build, app regression tests, backup/rollback/lifecycle integrity, Windows Upgrade Harness `9/9`, Consolidation Gate `7l-01..7l-08`, and harness exit `0`.
  - **FAIL on `windows-latest` CI #91:** `Package Authoritative CI Release Bundle` step failed parsing with `InvalidVariableReferenceWithDrive` at generated script line `108` (`.github/workflows/ci.yml:1920` `#$dryIter:`).
- **CI #92 (`3b6f654c...`) Confirmed AST Gate Detection & Test Output Wrap Finding:**
  - **PASS on `windows-latest` CI #92:** Early Workflow AST Validation Gate parsed all `.github/workflows/*.yml` PowerShell blocks (`ST-01`..`ST-04`) and malformed probe triggered `InvalidVariableReferenceWithDrive` non-zero exit.
  - **FAIL on `windows-latest` CI #92:** `SELF_TEST_5_FAILED` at `scripts/Test_Workflow_PowerShell_Ast.ps1:772` because Windows PowerShell 5.1 wrapped `Step=Step With\r\nInvalid Variable Colon` in stderr.
- **CI #93 (`fa7d2f43...`) Confirmed Stabilized AST Gate & Lockfile Sync Requirement:**
  - **PASS on `windows-latest` CI #93:** Stabilized Early Workflow AST Validation Gate (`ST-01..ST-07`) and Early Gate HF24.3.8..10 passed cleanly.
  - **FAIL on `windows-latest` CI #93:** `npm ci` failed with `EUSAGE: Missing: yaml@2.9.1 from lock file`, resolved by synchronizing `package-lock.json` via `npm@11.20.0`.
- **CI #94 (`5fcd59f1...`) Confirmed Full Build/Harness/Module 04 Pass & Module 05 Fixture Finding:**
  - **PASS on `windows-latest` CI #94:** Early Workflow AST Validation Gate, Early Gate HF24.3.8..10, `npm ci`, `.NET 10 x86` `ScannerTimeCli` build & smoke tests, typecheck/lint/build, application regression tests, Windows Upgrade Harness `9/9`, Consolidation Gate `7l`, authoritative release ZIP creation & clean extraction, Module 04 Scanner State / SID-based ACL / service identity verification, historical static checkout verification, and Module 05 legacy application-only rollback all passed.
  - **FAIL on `windows-latest` CI #94:** Module 05 modern `SCANNER_TIME_CAPABLE` rollback failed at `scripts/BootstrapRuntime.ps1:497` with `ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing scanner artifact 'ScannerSyncCli.dll'` because the synthetic modern fixture did not copy `ScannerSyncCli.dll` and the remaining scanner runtime/SDK files from `$cleanExtractDir\ScannerReader`.
- **CI #95 (`968a1bdb...`) Confirmed Module 05 Tests 1–12 Pass & Exit-Code Leakage Finding:**
  - **PASS on `windows-latest` CI #95:** Authoritative release ZIP creation & clean extraction, Module 04 SID-based ACL provisioning, all 25 scanner runtime artifacts, legacy rollback (23 verified files), modern rollback (28 verified files), fresh PowerShell 5.1 extracted bundle rollback, Module 05 Tests 1–12, missing/tampered scanner artifact fail-closed behavior, anti-downgrade protection, and active application / protected resource preservation all passed.
  - **FAIL on `windows-latest` CI #95:** Module 04/05 failed at the completion boundary (`.github/workflows/ci.yml:2614`) with `MODULE0405_UNEXPECTED_LASTEXITCODE: Unexpected non-zero LASTEXITCODE (1) at completion boundary` because `Get-SamAttAppliedDatabaseMigrations` (`Rollback_Sam_Att.ps1:215`) executed `cli-preflight.ts` (exiting `1` against offline sandbox `.env`) during `Test 6b`, `Test 7`, `Test 8b`, and `Test 9` before `Assert-SamAttScannerTimeCliIntegrity` threw `ROLLBACK_SCANNER_ARTIFACT_TAMPERED`.
- **After (CI #95 Module 05 Exit Code Isolation):**
  - Every expected negative scenario in Module 05 (`IncompleteFixturePreflight`, `Test 6a`, `Test 6b`, `Test 7`, `Test 8a`, `Test 8b`, `Test 9`) runs through `Invoke-Module05ExpectedNegativeAction`, verifying `PreLastExit=0`, expected failure, exact error code & reason, active app & protected resource invariants, and cleanup before resetting `PostAssertLastExit=0`, validated by `M05-ST01..M05-ST08` (`NOT_RUN` locally on Linux; requires `windows-latest` CI).

---

## 7. PowerShell 5.1 Compatibility Audit Results

Static audit verified across all repository `.ps1` (40) and `.bat` (14) files and real `yaml` workflow AST (12 PS blocks):
- 7-bit ASCII only (no byte `> 0x7F`) — **PASS (static Node/TypeScript matrix)**
- Zero UTF-8 BOM — **PASS**
- Valid `param()` placement before executable statements — **PASS**
- Zero unbraced `$var:` drive-reference interpolation errors — **PASS (`yaml` workflow AST + `.ps1` scan)**
- Zero un-normalized multi-word stderr assertions on wrapped PS 5.1 diagnostic output — **PASS (audited across `scripts/` and `.github/workflows/ci.yml`)**
- Zero `[System.Text.Encoding]::new(...)` calls — **PASS**
- Zero singular `.AreAccessRuleProtected` references — **PASS**
- Zero wildcard characters inside `-LiteralPath` calls — **PASS**
- Zero `exit 0` inside `finally` or `catch` blocks — **PASS**

---

## 8. Automated Regression Test Results

| Check | Status (Local Linux Workspace) | Scope |
| :--- | :--- | :--- |
| Full Application Test Suite (`npm test`) | **PASS (257/257, 0 failed, 0 skipped)** (`Node.js v22.23.5`) | Unit & integration suites in Node.js sandbox |
| HOTFIX #24 Regression Suite (`scanner-time-management-hf24.test.ts`) | **PASS (22/22, Groups A..U)** (`HF24MOD05-01..06`) | Backend, lock, policy, script, Module 05 scanner inventory & exit-code isolation contract |
| Repository CI Compliance (`npm run test:ci`) | **PASS (21/21 checks: Subtests 1..20)** | Real `yaml` workflow audit, CI #92 JSON/wrap matrix, CI #94 Module 05 25-file inventory/preflight/12 rollback tests, CI #95 `Invoke-Module05ExpectedNegativeAction` & `M05-ST01..M05-ST08`, PowerShell/BAT rules, report |
| TypeScript Build & Lint (`compile_applet`, `lint_applet`) | Verified cleanly before delivery | Compilation & lint cleanliness |
| Windows PowerShell 5.1 Execution (`Early Workflow AST Validation Gate`, `ST-01..ST-07`, `Module 04`, `Module 05 Test 1..12` + `M05-ST01..M05-ST08`, `7l-01..7l-08`) | **NOT_RUN / NOT_VERIFIED** (`NO_POWERSHELL_ON_LINUX`) | Requires GitHub Actions `windows-latest` runner |
| Actual Historical Upgrade -> Rollback Runtime Test (`ActualHistoricalRollbackStatus`) | **NOT_VERIFIED** (`HISTORICAL_CHECKOUT_STATIC_VERIFICATION` only) | Explicitly reported as `NOT_VERIFIED` per Module 05 Test 12 |
| 3 Consecutive GitHub Actions Runs (3/3 PASS) | **NOT_RUN / NOT_VERIFIED** | Pending push & GitHub Actions execution |

---

## 9. CI / Build / Artifact Verification Notes

- Reference baseline CI: **Run `#90`** (`ab3f6943...`), **Run `#91`** (`e3e35734...`), **Run `#92`** (`3b6f654c...`), **Run `#93`** (`fa7d2f43...`), **Run `#94`** (`5fcd59f1...`), and **Run `#95`** (`968a1bdb...`).
- Authoritative `.NET 10 win-x86` `ScannerTimeCli` publish, `ScannerTimeCli.manifest.json`, `build-provenance.json`, and `sam-att-v2-win-x86-release-bundle` publication occur exclusively on GitHub Actions `windows-latest` (`NOT_RUN` on Linux).
- Legacy `ScannerReader/ScannerSyncCli.exe` remains binary-identical (`SHA-256: 40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`).
- Repository working tree contains zero `State/` directory (`NO_STATE_DIR`).

---

## 10. Known Limitations

- **`NO_POWERSHELL_ON_LINUX`:** The development container runs Linux without `powershell.exe`, Windows NTFS ACL APIs, WinSW service control, or `.NET 10 win-x86` SDK/Desktop/native x86 biometric DLL execution.
- All Node.js/TypeScript tests execute in isolated `sqlite_sandbox` mode in `os.tmpdir()`, never touching live production databases or production configuration paths.

---

## 11. Production Readiness & Physical Hardware Acceptance Scope

Before deploying to Production (`10.2.0.23`, `D:\WebApps\Sam_Att`, HTTPS `:4101`, WinSW `SamAttV2Standalone`):

- **VERIFIED (Local Codebase & Static Contracts):** All isolation fixes, `Test 9d`, `7l-01..7l-08` definitions, `finally` error visibility, `UpdateWorker.ps1` hash-check isolation, `ci.yml` Readiness isolation, `package-lock.json` `yaml@2.9.1` synchronization, Module 05 25-file scanner fixture completeness + `Assert-Module05ModernScannerFixturePreflight` + `Test 1..12` + `Invoke-Module05ExpectedNegativeAction` + `M05-ST01..M05-ST08` definitions, AST/ASCII/no-BOM/no-exit0-in-finally static compliance, and Node.js TypeScript suites.
- **NOT_VERIFIED (Requires GitHub Actions `windows-latest` CI):**
  1. 3/3 consecutive clean GitHub Actions CI passes on `windows-latest` (Early Workflow AST Gate, Early Gate, Readiness, Upgrade Harness `9/9` + `Test 9d` + `7l-01..7l-08`, ESM `8/8`, Isolation `9/9`, Module 04, Module 05 `Test 1..12` + `M05-ST01..M05-ST08`).
  2. `.NET 10 win-x86` `ScannerTimeCli.exe` compilation, `build-provenance.json`, and signed release ZIP `SHA-256`.
- **NOT_VERIFIED (Requires Physical Server `10.2.0.23` & Scanners `10.2.0.51`–`10.2.0.53`):**
  1. Live MySQL database `samchuk_attendance_v2` + read-only `hosoffice` at `10.1.0.201`.
  2. Real WinSW service `SamAttV2Standalone` lifecycle (`NT AUTHORITY\NetworkService` `S-1-5-20` lock/ACL probes under live service token).
  3. Physical ZKTeco biometric scanner communication, `w32time` clock sync verification, and end-to-end UAT acceptance on `10.2.0.51`–`10.2.0.53`.
