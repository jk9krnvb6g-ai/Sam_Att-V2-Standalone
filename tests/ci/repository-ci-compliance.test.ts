/**
 * ============================================================================
 * Repository-Level CI Compliance & HOTFIX #12-#20 Test Suite
 * ไฟล์: tests/ci/repository-ci-compliance.test.ts
 * ============================================================================
 * Executed explicitly via `npm run test:ci` in full repository checkouts and
 * GitHub Actions CI. Excluded cleanly from staged/production app directories
 * (`tests/` root exclusion in Invoke-SamAttRobocopyMirror & isolatedStaging.ts).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'fs';
import os from 'node:os';
import path from 'path';
import test from 'node:test';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';
import YAML from 'yaml';

test('Repository CI Compliance Suite (Workflow, CI-Only Recovery Harness & HOTFIX #12-#20)', async (t) => {
  const repoRoot = process.cwd();
  const ciYamlPath = path.resolve(repoRoot, '.github', 'workflows', 'ci.yml');
  const ciHarnessPath = path.resolve(repoRoot, 'tests', 'ci', 'Test_Reconcile_Recovery_CI.ps1');
  const pkgPath = path.resolve(repoRoot, 'package.json');

  assert.equal(fs.existsSync(ciYamlPath), true, 'Missing repository workflow .github/workflows/ci.yml');
  assert.equal(fs.existsSync(ciHarnessPath), true, 'Missing CI-only harness tests/ci/Test_Reconcile_Recovery_CI.ps1');

  const ciYaml = fs.readFileSync(ciYamlPath, 'utf8');
  const ciYamlLf = ciYaml.replace(/\r\n/g, '\n');
  const releaseCiPath = path.resolve(repoRoot, 'scripts', 'Build_Verify_Release_CI.ps1');
  assert.equal(fs.existsSync(releaseCiPath), true, 'Missing extracted CI release & Module 04/05 script scripts/Build_Verify_Release_CI.ps1');
  const scannerCiPath = path.resolve(repoRoot, 'scripts', 'Build_And_Verify_ScannerTimeCli_CI.ps1');
  assert.equal(fs.existsSync(scannerCiPath), true, 'Missing shared ScannerTimeCli CI contract scripts/Build_And_Verify_ScannerTimeCli_CI.ps1');
  const releaseCiSrc = fs.readFileSync(releaseCiPath, 'utf8');
  const scannerCiSrc = fs.readFileSync(scannerCiPath, 'utf8');
  const ciAndReleaseSrc = `${ciYaml}\n${releaseCiSrc}\n${scannerCiSrc}`;
  const ciAndScannerBuildSrc = `${ciYaml}\n${scannerCiSrc}`;
  const ciHarnessSrc = fs.readFileSync(ciHarnessPath, 'utf8');
  const pkgJson = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

  await t.test('1. CI-Only Reconcile & Transaction Recovery Harness Integrity (HOTFIX #15-#18)', () => {
    assert.equal(/[^\x00-\x7F]/.test(ciHarnessSrc), false, 'tests/ci/Test_Reconcile_Recovery_CI.ps1 must be 100% 7-bit ASCII');
    assert.ok(
      ciHarnessSrc.includes('Set-StrictMode -Version Latest') &&
        ciHarnessSrc.includes('[DateTime]::new(2025, 3, 15, 8, 30, 0, [DateTimeKind]::Utc)') &&
        ciHarnessSrc.includes('Write-SamAttAtomicUtf8File') &&
        ciHarnessSrc.includes('Get-SamAttFileSecuritySnapshot') &&
        ciHarnessSrc.includes('Assert-SamAttFileSecuritySnapshotEqual') &&
        ciHarnessSrc.includes('S-1-5-11') &&
        ciHarnessSrc.includes('S-1-5-32-546') &&
        ciHarnessSrc.includes('SIMULATED_ATOMIC_REPLACE_FAILURE') &&
        ciHarnessSrc.includes('ATOMIC_ACL_RESTORATION_FAILED') &&
        ciHarnessSrc.includes('ATOMIC_RECOVERY_FAILED'),
      'tests/ci/Test_Reconcile_Recovery_CI.ps1 must retain SID-based ACL 5a-5e, StrictMode, and PS 5.1 .NET compatibility coverage'
    );

    assert.ok(
      ciHarnessSrc.includes('Scenario A') &&
        ciHarnessSrc.includes('FullyQualifiedErrorId') &&
        ciHarnessSrc.includes('ScriptStackTrace') &&
        ciHarnessSrc.includes('FAULT_INJECTION_FORBIDDEN_IN_PRODUCTION') &&
        ciHarnessSrc.includes('ATOMIC_REPLACE_PRE_MUTATION_FAULT') &&
        ciHarnessSrc.includes('AfterManifestBeforeSha256') &&
        ciHarnessSrc.includes('DuringLastKnownGood') &&
        ciHarnessSrc.includes('PostWriteVerification') &&
        ciHarnessSrc.includes('AuditLogWrite') &&
        ciHarnessSrc.includes('RecoveryRestoration') &&
        ciHarnessSrc.includes('RetentionCount 2') &&
        ciHarnessSrc.includes('mklink /J') &&
        ciHarnessSrc.includes('C:\\WebApps\\Sam_Att') &&
        ciHarnessSrc.includes('exit 0'),
      'tests/ci/Test_Reconcile_Recovery_CI.ps1 must cover collection safety (0/1/N/retention), drive-agnostic & junction isolation negative gates, Scenarios A-H, and exit 0'
    );
  });

  await t.test('2. GitHub Actions Workflow Enforces Windows-Only Runner, Node v26.13.1, Separated Test Suites & Zero Bypass Guards', () => {
    assert.ok(
      ciYaml.includes('runs-on: windows-latest') &&
        !ciYaml.includes('ubuntu-latest') &&
        ciYaml.includes("node-version: '26.13.1'") &&
        ciYaml.includes('System.Management.Automation.Language.Parser'),
      '.github/workflows/ci.yml must run exclusively on windows-latest with Node.js v26.13.1 and PowerShell AST parser'
    );

    assert.ok(
      ciYaml.includes('npm test') &&
        ciYaml.includes('npm run test:ci') &&
        pkgJson.scripts?.test &&
        pkgJson.scripts?.['test:ci'] &&
        String(pkgJson.scripts['test:ci']).includes('tests/ci/repository-ci-compliance.test.ts'),
      '.github/workflows/ci.yml and package.json must explicitly execute both staged application tests (npm test) and repository CI tests (npm run test:ci)'
    );

    // P0 HealthCheck CI #51 Workflow Checks
    assert.ok(
      ciYaml.includes('SKIP_SERVICE_CHECK_FORBIDDEN_IN_PRODUCTION') &&
        ciYaml.includes('-SkipServiceCheck -DiagnosticMode -Json') &&
        ciYaml.includes('LegacySslProtocolsOnly'),
      '.github/workflows/ci.yml must verify HealthCheck_Sam_Att.ps1 strict service check, diagnostic JSON, and TLS contracts'
    );

    // Approved Release Test Fixture Isolation & Negative Guard Cases
    assert.ok(
      ciYaml.includes('CiApprovedPolicyFixture') &&
        ciYaml.includes('$testPolicyPath') &&
        ciYaml.includes('-ApprovedReleasesPath $testPolicyPath') &&
        ciYaml.includes('$preProdPolicyHash') &&
        ciYaml.includes('$postProdPolicyHash') &&
        ciYaml.includes('$preFixturePolicyHash') &&
        ciYaml.includes('$postFixturePolicyHash') &&
        ciYaml.includes('UNAPPROVED_TARGET_COMMIT') &&
        ciYaml.includes('TARGET_COMMIT_RELEASE_MISMATCH') &&
        ciYaml.includes('FLOATING_REF_FORBIDDEN') &&
        ciYaml.includes('INVALID_POLICY_SCHEMA') &&
        ciYaml.includes('AUTO_UPDATE_POLICY_FORBIDDEN') &&
        ciYaml.includes('POLICY_MISSING') &&
        ciYaml.includes('Remove-Item -LiteralPath $testFixtureDir -Recurse -Force'),
      '.github/workflows/ci.yml must isolate temporary Approved Release fixtures, verify SHA-256 baselines, test all negative security cases, and clean up'
    );

    // HOTFIX #12-#18 & SAM-DEV V1.4 Runtime Checks in CI
    assert.ok(
      ciYaml.includes('"scripts\\migration\\Reconcile_BackupMetadata_Sam_Att.ps1"') &&
        ciYaml.includes('"scripts\\Install.ps1"') &&
        ciYaml.includes('"scripts\\Update.ps1"') &&
        ciYaml.includes('"scripts\\ReleaseIdentity.ps1"') &&
        ciYaml.includes('"scripts\\Build_Verify_Release_CI.ps1"') &&
        ciYaml.includes('"tests\\ci\\Test_Reconcile_Recovery_CI.ps1"') &&
        ciYaml.includes('CONFLICTING_COMMIT_METADATA') &&
        ciYaml.includes('SNAPSHOT_IDENTITY_MISMATCH') &&
        ciYaml.includes('INDEPENDENT_EVIDENCE_REQUIRED') &&
        ciYaml.includes('RECONCILE_BACKUP_METADATA') &&
        ciYaml.includes('LEGACY_DUPLICATE_DIR_REMAINS') &&
        ciYaml.includes('SNAPSHOT_FILE_SIZE_MISMATCH') &&
        ciYaml.includes('SNAPSHOT_FILE_HASH_MISMATCH') &&
        ciYaml.includes('[System.IO.File]::ReadAllBytes') &&
        ciYaml.includes('[System.IO.File]::WriteAllBytes') &&
        ciYaml.includes('pre_stop_canary.txt'),
      '.github/workflows/ci.yml must parse all scripts and execute full HOTFIX #12-#18 & SAM-DEV V1.4 Windows regression checks'
    );

    // HOTFIX #19: Strict Exit Code Propagation & Zero continue-on-error
    assert.equal(
      /^\s*continue-on-error\s*:/m.test(ciYaml),
      false,
      '.github/workflows/ci.yml must NEVER use continue-on-error to mask failing steps'
    );
    const hf19ReadinessTail =
      '          Remove-Item -Path $testRoot -Recurse -Force -ErrorAction SilentlyContinue\n' +
      '          Write-Host "[PASS] All Windows Server PowerShell 5.1 Readiness & SAM-DEV V1.4 Checks Succeeded." -ForegroundColor Green\n' +
      '          exit 0\n\n' +
      '      - name: Run Real Windows Production Upgrade Pipeline Regression Harness';
    assert.ok(
      ciYamlLf.includes('scripts\\HealthCheck.ps1 -Offline on non-existent root must fail closed with non-zero exit code.') &&
        ciYamlLf.includes(hf19ReadinessTail),
      'HOTFIX #19: Windows PowerShell 5.1 readiness step must assert fail-closed non-zero exit code and execute explicit exit 0 strictly after final cleanup and PASS log'
    );
  });

  await t.test('3. Windows PowerShell 5.1 Encoding & .NET API Compatibility Across All Repo PS1 Files and Workflow', () => {
    const ps1AndWorkflowFiles: string[] = [ciYamlPath];
    for (const dirPath of [
      repoRoot,
      path.join(repoRoot, 'scripts'),
      path.join(repoRoot, 'scripts', 'migration'),
      path.join(repoRoot, 'deployment'),
      path.join(repoRoot, 'tests', 'ci'),
    ]) {
      assert.equal(fs.existsSync(dirPath), true, `Expected directory missing in repo: ${dirPath}`);
      for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.toLowerCase().endsWith('.ps1')) {
          ps1AndWorkflowFiles.push(path.join(dirPath, entry.name));
        }
      }
    }

    for (const targetFile of ps1AndWorkflowFiles) {
      const content = fs.readFileSync(targetFile, 'utf8');
      assert.equal(
        /\[System\.Text\.Encoding\]::new\s*\(/i.test(content),
        false,
        `${path.relative(repoRoot, targetFile)} must never invoke abstract [System.Text.Encoding]::new(...) in Windows PowerShell 5.1`
      );
      assert.equal(
        /\$(?:sec|acl|dacl|curOwnerSec|ownerSec|groupSec|aclInit|afterSuccessAcl|afterRecoverAcl|inhExpAcl|unrecAcl|manSecAcl)\.AreAccessRuleProtected\b/.test(content),
        false,
        `${path.relative(repoRoot, targetFile)} must never access singular .AreAccessRuleProtected on native .NET ObjectSecurity/FileSecurity`
      );
      if (!targetFile.endsWith('.yml')) {
        assert.equal(
          /[^\x00-\x7F]/.test(content),
          false,
          `${path.relative(repoRoot, targetFile)} must remain 100% 7-bit ASCII`
        );
      }
    }

    assert.ok(
      ciAndReleaseSrc.includes('[System.IO.File]::WriteAllText($extraFile, "extra", [System.Text.UTF8Encoding]::new($false))'),
      'Release CI verification must use concrete [System.Text.UTF8Encoding]::new($false)'
    );
  });

  await t.test('4. Repository-Only Tests Are Confined Under tests/ci/ and Excluded From Production Staging', () => {
    const bootstrapSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');
    const stageSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'Stage_Build_Sam_Att.ps1'), 'utf8');
    const upgradeCiSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1'), 'utf8');

    assert.ok(
      bootstrapSrc.includes('"tests"') &&
        bootstrapSrc.includes('".github"') &&
        bootstrapSrc.includes('function Assert-SamAttNoForbiddenRepoArtifacts') &&
        stageSrc.includes('Assert-SamAttNoForbiddenRepoArtifacts') &&
        upgradeCiSrc.includes('Assert-SamAttNoForbiddenRepoArtifacts'),
      'BootstrapRuntime.ps1, Stage_Build_Sam_Att.ps1, and Test_Windows_Upgrade_CI.ps1 must enforce exclusion and absence checks for tests/ and .github/'
    );
  });

  await t.test('5. HOTFIX #24, #24.1, #24.2 & #24.3: Authoritative CI Build Model for ScannerTimeCli (.NET 10 win-x86), Provenance Manifest Generation, Release Bundle Upload, State Dir Provisioning, Backward-Compatible Rollback & ScannerSyncCli.exe SHA-256 Preservation Guard', () => {
    assert.ok(
      ciYaml.includes('actions/setup-dotnet@v4') &&
        ciYaml.includes("dotnet-version: '10.0.404'") &&
        ciYaml.includes('Build_And_Verify_ScannerTimeCli_CI.ps1') &&
        ciAndScannerBuildSrc.includes('C:\\Program Files (x86)\\dotnet') &&
        ciAndScannerBuildSrc.includes('ScannerTimeCli\\ScannerTimeCli.csproj') &&
        ciAndScannerBuildSrc.includes('scripts\\Generate_ScannerTimeCli_Manifest.ps1') &&
        ciAndScannerBuildSrc.includes('CI_AUTHORITATIVE_RELEASE_ARTIFACT') &&
        ciAndScannerBuildSrc.includes('build-provenance.json') &&
        ciAndScannerBuildSrc.includes('ScannerReader\\ScannerTimeCli.manifest.json') &&
        ciAndScannerBuildSrc.includes('ScannerReader\\ScannerTimeCli.exe') &&
        ciAndScannerBuildSrc.includes('SCANNER_TIME_CI_BUILD_MISMATCH') &&
        ciAndScannerBuildSrc.includes('processArchitecture') &&
        ciAndScannerBuildSrc.includes('pointerSizeBits') &&
        ciAndScannerBuildSrc.includes('nativeSdkLoadVerified') &&
        ciAndScannerBuildSrc.includes('SmokeTest') &&
        ciAndScannerBuildSrc.includes('40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2') &&
        ciAndScannerBuildSrc.includes('0x014C') &&
        ciAndReleaseSrc.includes('Initialize-SamAttScannerStateDirectory') &&
        ciAndReleaseSrc.includes('Resolve-SamAttReleaseCapabilityClassification') &&
        ciAndReleaseSrc.includes('LEGACY_PRE_SCANNER_TIME') &&
        ciAndReleaseSrc.includes('ROLLBACK_SCANNER_ARTIFACT_TAMPERED') &&
        ciYaml.includes('actions/upload-artifact@v4') &&
        ciYaml.includes('sam-att-v2-win-x86-release-bundle'),
      '.github/workflows/ci.yml, scripts/Build_And_Verify_ScannerTimeCli_CI.ps1 and scripts/Build_Verify_Release_CI.ps1 must implement HOTFIX #24.3 Authoritative CI Build Model, Generate_ScannerTimeCli_Manifest.ps1, 32-bit x86 runtime smoke tests, pre-HF24 State directory upgrade test, backward-compatible rollback tests, and actions/upload-artifact@v4 release bundle upload'
    );
  });

  await t.test('6. HOTFIX #24.3.1 FINAL: PowerShell Parameter Contracts, Canonical Artifact Dir, DryRun ACL Contract & Authentic Historical Release Rollback Verification in CI', () => {
    assert.ok(
      ciYaml.includes('fetch-depth: 0') &&
        ciYaml.includes('Test-SamAttPowerShellParameterContracts') &&
        ciAndScannerBuildSrc.includes('-CanonicalArtifactDir $tempCanonicalDir') &&
        !ciYaml.includes('-BaseCommitSha "bc229631826f8e86afdfe1be06f834f367b8c95a"') &&
        ciAndReleaseSrc.includes('$dryStateRes.AclVerified') &&
        ciAndReleaseSrc.includes('$dryStateRes.WriteVerified') &&
        ciAndReleaseSrc.includes('$dryStateRes.Status -ne "PLANNED"') &&
        ciAndReleaseSrc.includes('7297ce867133bef666ff338a50318c9b7d1efa3b') &&
        ciAndReleaseSrc.includes('8b7eebea6017c72a85c2b6d4c9a9d8e20159502d') &&
        ciAndReleaseSrc.includes('git worktree add --detach') &&
        ciAndReleaseSrc.includes('Test-SamAttRollbackDatabaseCompatibility'),
      '.github/workflows/ci.yml, scripts/Build_And_Verify_ScannerTimeCli_CI.ps1 and scripts/Build_Verify_Release_CI.ps1 must enforce HOTFIX #24.3.1 full git history fetch-depth: 0, PowerShell parameter contract AST validation, -CanonicalArtifactDir byte correspondence, DryRun ACL contract checks, and authentic historical git worktree rollback checks'
    );

    assert.equal(
      /-LiteralPath\s+(?:"[^"\r\n]*\*[^"\r\n]*"|'[^'\r\n]*\*[^'\r\n]*'|[^\s"'\r\n]*\*[^\s"'\r\n]*)/.test(ciAndReleaseSrc),
      false,
      '.github/workflows/ci.yml, scripts/Build_And_Verify_ScannerTimeCli_CI.ps1 and scripts/Build_Verify_Release_CI.ps1 must never pass wildcard * to -LiteralPath'
    );
  });

  await t.test('7. HOTFIX #24.3.2 FINAL: P0-02 Database Rollback Guard, P1-03 Windows Token SID Probe & P1-04 Legacy Rollback Evidence Classification in CI', () => {
    assert.ok(
      ciAndReleaseSrc.includes('AdminProbeStatus -ne "VERIFIED"') &&
        ciAndReleaseSrc.includes('ServiceIdentityWriteVerified -ne $false') &&
        ciAndReleaseSrc.includes('ServiceWriteProbeStatus -ne "NOT_VERIFIED"') &&
        ciAndReleaseSrc.includes('CrossAppIsolationStatus -ne "NOT_VERIFIED"') &&
        ciAndReleaseSrc.includes('SqliteSandboxVerificationStatus -ne "NOT_VERIFIED"') &&
        ciAndReleaseSrc.includes('MariaDbVerificationStatus -ne "NOT_VERIFIED"') &&
        ciAndReleaseSrc.includes('Get-SamAttLegacyRollbackVerificationEvidence') &&
        ciAndReleaseSrc.includes('ActualHistoricalRollbackStatus -ne "NOT_VERIFIED"') &&
        ciAndReleaseSrc.includes('HISTORICAL_CHECKOUT_STATIC_VERIFICATION') &&
        ciAndReleaseSrc.includes('SYNTHETIC_FIXTURE'),
      '.github/workflows/ci.yml and scripts/Build_Verify_Release_CI.ps1 must verify HOTFIX #24.3.2 P0-02, P1-03, and P1-04 acceptance gates'
    );
  });

  await t.test('8. HOTFIX #24.3.3 FINAL: PowerShell Dependency Resolution, Fresh PS 5.1 CleanToolkit Rollback & Missing Dependency Fail-Closed CI Gates', () => {
    const upgradeCiSrc = fs.readFileSync(
      path.resolve(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1'),
      'utf8'
    );
    assert.ok(
      upgradeCiSrc.includes('FRESH_PS51_CLEAN_TOOLKIT_ROLLBACK_FAILED') &&
        upgradeCiSrc.includes('FRESH_PS51_ISOLATION_OK') &&
        upgradeCiSrc.includes('Assert-SamAttCoHostedIsolation') &&
        upgradeCiSrc.includes('MANDATORY_DEPENDENCY_MISSING') &&
        upgradeCiSrc.includes('BOOTSTRAP_HELPER_MISSING') &&
        upgradeCiSrc.includes('LIFECYCLE_LOCK_ENGINE_MISSING'),
      'scripts/Test_Windows_Upgrade_CI.ps1 must enforce Fresh PS 5.1 CleanToolkit Rollback, Co-Hosted Isolation negative tests, and Missing Dependency Fail-Closed tests'
    );

    assert.ok(
      releaseCiSrc.includes('EXTRACTED_BUNDLE_FRESH_PS51_ROLLBACK_FAILED') &&
        releaseCiSrc.includes('scripts\\Register_UpdateWorker.ps1') &&
        releaseCiSrc.includes('scripts\\ReleaseIdentity.ps1'),
      'scripts/Build_Verify_Release_CI.ps1 must run Rollback_Sam_Att.ps1 from $cleanExtractDir inside a fresh PowerShell 5.1 process and verify Register_UpdateWorker.ps1 packages ReleaseIdentity.ps1'
    );
  });

  await t.test('9. HOTFIX #24.3.4 FINAL: SID-Based Scanner Lock ACL Verification, Localized/Custom Account Mapping & Application-Only Rollback State Preservation', () => {
    const upgradeCiSrc = fs.readFileSync(
      path.resolve(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1'),
      'utf8'
    );
    const bootstrapSrc = fs.readFileSync(
      path.resolve(repoRoot, 'scripts', 'BootstrapRuntime.ps1'),
      'utf8'
    );

    assert.ok(
      upgradeCiSrc.includes('7h-1:') &&
        upgradeCiSrc.includes('7h-2:') &&
        upgradeCiSrc.includes('7h-3:') &&
        upgradeCiSrc.includes('7h-4/5:') &&
        upgradeCiSrc.includes('7h-6:') &&
        upgradeCiSrc.includes('7h-7:') &&
        upgradeCiSrc.includes('7h-8:') &&
        upgradeCiSrc.includes('7h-9:') &&
        upgradeCiSrc.includes('7h-10:') &&
        upgradeCiSrc.includes('STATE_DIR_ACL_VERIFICATION_FAILED') &&
        upgradeCiSrc.includes('NT AUTHORITY\\NETWORK SERVICE') &&
        upgradeCiSrc.includes('AUTORITE NT\\SERVICE RESEAU') &&
        upgradeCiSrc.includes('S-1-5-19') &&
        upgradeCiSrc.includes('S-1-5-20') &&
        upgradeCiSrc.includes('persistent-state-marker.txt') &&
        upgradeCiSrc.includes('ROLLBACK_BLOCKED_ACTIVE_SCANNER_OPERATION'),
      'scripts/Test_Windows_Upgrade_CI.ps1 must enforce all 10 HOTFIX #24.3.4 SID ACL & rollback compatibility regression scenarios (7h-1..7h-10)'
    );

    assert.ok(
      bootstrapSrc.includes('Resolve-SamAttPrincipalSecurityIdentifier') &&
        bootstrapSrc.includes('Test-SamAttDirectoryAccessRulesCompliant') &&
        releaseCiSrc.includes('$stateInitRes.ServiceSid -ne "S-1-5-20"') &&
        releaseCiSrc.includes('Test-SamAttDirectoryAccessRulesCompliant'),
      'BootstrapRuntime.ps1 and scripts/Build_Verify_Release_CI.ps1 must enforce SID-based ACL provisioning and verification (S-1-5-20)'
    );
  });

  await t.test('10. HOTFIX #24.3.5 FINAL: HTTP 503 Fail-Closed Guards, Production Keep-Alive Timeouts, Graceful Shutdown & CI Stability Gate', () => {
    const appSrc = fs.readFileSync(path.resolve(repoRoot, 'backend', 'src', 'app.ts'), 'utf8');
    const serverSrc = fs.readFileSync(path.resolve(repoRoot, 'backend', 'src', 'server.ts'), 'utf8');
    const secTestSrc = fs.readFileSync(
      path.resolve(repoRoot, 'backend', 'tests', 'security-integrity-hf221.test.ts'),
      'utf8'
    );

    assert.ok(
      appSrc.includes('if (res.headersSent)') &&
        serverSrc.includes('configureHttpServerTimeouts') &&
        serverSrc.includes('DEFAULT_HTTP_KEEP_ALIVE_TIMEOUT_MS = 65_000') &&
        serverSrc.includes('closeIdleConnections') &&
        secTestSrc.includes('HF2435-01:') &&
        secTestSrc.includes('HF2435-02:') &&
        secTestSrc.includes('HF2435-03:') &&
        secTestSrc.includes('HF2435-04:') &&
        ciYaml.includes('node --import tsx --test backend/tests/security-integrity-hf221.test.ts'),
      'HOTFIX #24.3.5 FINAL must enforce res.headersSent guards, production Keep-Alive timeout alignment, graceful draining, HF2435 tests, and Windows CI stability check'
    );
  });

  await t.test('11. HOTFIX #24.3.6 FINAL: PowerShell 5.1 Generated Probe Parameter Block Ordering & AST ParamBlock Validation', () => {
    const upgradeCiSrc = fs.readFileSync(
      path.resolve(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1'),
      'utf8'
    );
    const bootstrapSrc = fs.readFileSync(
      path.resolve(repoRoot, 'scripts', 'BootstrapRuntime.ps1'),
      'utf8'
    );

    const probeBodyMatch = upgradeCiSrc.match(/\$probeScriptBody\s*=\s*@\(([\s\S]*?)\)\s*-join\s*"`r`n"/);
    assert.ok(probeBodyMatch, 'Test_Windows_Upgrade_CI.ps1 must define $probeScriptBody');
    const probeParamIdx = probeBodyMatch[1].indexOf("'param([string]$BootstrapPath, [string]$AllowedRoot, [string]$ForbiddenRoot)'");
    const probePrefIdx = probeBodyMatch[1].indexOf("'$ErrorActionPreference = \"Stop\"'");
    assert.ok(
      probeParamIdx >= 0 && probePrefIdx > probeParamIdx,
      'probe_hf2433_isolation.ps1 must place script-level param(...) strictly BEFORE $ErrorActionPreference = "Stop"'
    );

    assert.ok(
      upgradeCiSrc.includes('GENERATED_PROBE_AST_INVALID') &&
        upgradeCiSrc.includes('Test-SamAttScriptParamBlockAst -ScriptPath $probeScriptPath') &&
        bootstrapSrc.includes('function Test-SamAttScriptParamBlockAst') &&
        ciYaml.includes('POWERSHELL_PARAM_BLOCK_MISSING') &&
        ciYaml.includes('$null -eq $parsedAst.ParamBlock'),
      'HOTFIX #24.3.6 FINAL must enforce System.Management.Automation.Language.Parser ParamBlock validation on both generated probes and repository scripts'
    );

    const ciHarnessStripped = ciHarnessSrc
      .replace(/\r\n/g, '\n')
      .replace(/<#[\s\S]*?#>/g, '')
      .replace(/^\s*#.*$/gm, '')
      .trimStart();
    const beforeCiHarnessParam = (ciHarnessStripped.split(/^\s*param\s*\(/m)[0] || '')
      .replace(/\[CmdletBinding\([^)]*\)\]/gi, '')
      .trim();
    assert.equal(
      beforeCiHarnessParam,
      '',
      'tests/ci/Test_Reconcile_Recovery_CI.ps1 must place script-level param(...) before executable statements'
    );
  });

  await t.test('12. HOTFIX #24.3.7 FINAL: Single-Object DryRun Return Contract, Diagnostics, 10x Loop & Extracted Toolkit Check in CI', () => {
    const bootstrapSrc = fs.readFileSync(
      path.resolve(repoRoot, 'scripts', 'BootstrapRuntime.ps1'),
      'utf8'
    );
    const upgradeCiSrc = fs.readFileSync(
      path.resolve(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1'),
      'utf8'
    );

    assert.ok(
      bootstrapSrc.includes('[void](Assert-SamAttCoHostedIsolation -CandidatePath $canonicalRoot)') &&
        bootstrapSrc.includes('[void](Assert-SamAttCoHostedIsolation -CandidatePath $stateDir)') &&
        bootstrapSrc.includes('[void](Assert-SamAttCoHostedIsolation -ServiceName $ServiceName)') &&
        bootstrapSrc.includes('function Assert-SamAttStateDirectoryResultContract') &&
        releaseCiSrc.includes('Assert-SamAttStateDirectoryResultContract') &&
        releaseCiSrc.includes('DRYRUN_PIPELINE_CONTAMINATION') &&
        releaseCiSrc.includes('DRYRUN_CONTRACT_VIOLATION') &&
        releaseCiSrc.includes('DRYRUN_REPETITION_VIOLATION') &&
        releaseCiSrc.includes('$dryIter = 1; $dryIter -le 10; $dryIter++') &&
        releaseCiSrc.includes('EXTRACTED_DRYRUN_OK_COUNT=1') &&
        releaseCiSrc.includes('probe_hf2437_ci_mod04_dryrun_') &&
        upgradeCiSrc.includes('HF2437_FRESH_PS51_OK_COUNT=1'),
      'HOTFIX #24.3.7 FINAL must enforce single-object DryRun contract validation, diagnostics, 10x PS 5.1 loop, and extracted toolkit probe in CI'
    );

    assert.equal(
      /\$dryStateRes(?:\[\s*-1\s*\]|\s*\|\s*Select-Object\s+-Last\s+1)/.test(ciAndReleaseSrc) ||
        /\$stateInitRes(?:\[\s*-1\s*\]|\s*\|\s*Select-Object\s+-Last\s+1)/.test(ciAndReleaseSrc),
      false,
      'Module 04 must never mask multi-object pipeline contamination using [-1] or Select-Object -Last 1'
    );
  });

  await t.test('13. HOTFIX #24.3.8 FINAL: Early PS 5.1 Validator Gate Placement, Explicit [object[]] Normalization & Validator Matrix Coverage', () => {
    const bootstrapSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');
    const upgradeCiSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1'), 'utf8');

    const earlyGateName = 'Early Gate — Windows PowerShell 5.1 Normalization, DryRun Contract, Dependency Fail-Closed & Negative Exit Isolation (HF24.3.10)';
    const earlyGateIdx = ciYaml.indexOf(earlyGateName);
    const harnessIdx = ciYaml.indexOf('Run Real Windows Production Upgrade Pipeline Regression Harness');
    const bundleIdx = ciYaml.indexOf('Package Authoritative CI Release Bundle');
    assert.ok(
      earlyGateIdx > 0 && earlyGateIdx < harnessIdx && earlyGateIdx < bundleIdx,
      'ci.yml must run Early Gate HF24.3.8/HF24.3.9 BEFORE Windows Upgrade Harness and Release Bundle packaging'
    );

    assert.ok(
      ciAndReleaseSrc.includes('[object[]]$dryItems = @()') &&
        ciAndReleaseSrc.includes('[int]$dryObjectCount = $dryItems.Length') &&
        releaseCiSrc.includes('[object[]]$resItems = @()') &&
        releaseCiSrc.includes('$resItems.Length') &&
        ciYaml.includes('EARLY_HF2438_PS51_OK_COUNT=1') &&
        ciYaml.includes('EarlyGate-FreshPS51'),
      'ci.yml and scripts/Build_Verify_Release_CI.ps1 must normalize Module 04 and Early Gate collections with [object[]] and .Length'
    );

    assert.equal(
      ciAndReleaseSrc.includes('$dryItems = if ($null -eq $dryStateRes)'),
      false,
      'ci.yml and scripts/Build_Verify_Release_CI.ps1 must never use unsafe inline if-assignment @($dryStateRes) array unrolling'
    );

    assert.ok(
      bootstrapSrc.includes('[object[]]$items = @()') &&
        bootstrapSrc.includes('[int]$objectCount = $items.Length') &&
        upgradeCiSrc.includes('7j-01') &&
        upgradeCiSrc.includes('7j-20'),
      'BootstrapRuntime.ps1 and Test_Windows_Upgrade_CI.ps1 must enforce [object[]]/.Length normalization and 20-item validator matrix (7j-01..7j-20)'
    );
  });

  await t.test('14. HOTFIX #24.3.9 FINAL: Mandatory Dependency Fail-Closed Early/Extracted Gates & 7i-17 AST/SHA Verification', () => {
    const upgradeCiSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1'), 'utf8');

    const earlyIdx = ciYaml.indexOf('Early Gate — Windows PowerShell 5.1');
    const npmCiIdx = ciYaml.indexOf('run: npm ci');
    assert.ok(earlyIdx > 0 && earlyIdx < npmCiIdx, 'Early Gate must execute right after Checkout BEFORE npm ci');

    const earlySection = ciYaml.slice(earlyIdx, npmCiIdx);
    for (const reqEarly of [
      'EARLY_HF2438_PS51_OK_COUNT=1',
      'EARLY_HF2439_EXISTING_OK=1',
      'SimulatedCleanToolkit',
      'Invoke-SamAttNativeCommand',
      'Assert-SamAttMandatoryFunctionsLoaded',
      'Initialize-SamAttScannerStateDirectory',
      'Assert-SamAttStateDirectoryResultContract',
      'Test-SamAttServiceIdentityLockProbe',
      'Assert-SamAttCoHostedIsolation',
      'Resolve-SamAttPrincipalSecurityIdentifier',
      'Test-SamAttDirectoryAccessRulesCompliant',
      'MANDATORY_DEPENDENCY_MISSING',
      '[System.Management.Automation.Language.Parser]::ParseFile',
      'FunctionDefinitionAst',
      'EARLY_HF2439_DIRECT_NEG_FAILED',
    ]) {
      assert.equal(
        earlySection.includes(reqEarly),
        true,
        `Early Gate in ci.yml must include ${reqEarly}`
      );
    }

    const extractIdx = releaseCiSrc.indexOf('[System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $cleanExtractDir)');
    assert.ok(extractIdx > 0, 'scripts/Build_Verify_Release_CI.ps1 must extract release archive before extracted dependency check');
    const postExtractSection = releaseCiSrc.slice(extractIdx);
    assert.ok(
      postExtractSection.includes('Assert-SamAttMandatoryFunctionsLoaded -Context "Module 04 Extracted DryRun"') &&
        postExtractSection.includes('EXTRACTED_NEG_PROBE_EXEC') &&
        postExtractSection.includes('Removed_Extracted_Probe_ForTest') &&
        postExtractSection.includes('MANDATORY_DEPENDENCY_MISSING') &&
        postExtractSection.includes('EXTRACTED_DRYRUN_OK_COUNT'),
      'scripts/Build_Verify_Release_CI.ps1 must verify extracted authoritative toolkit dependency integrity (positive + negative) AFTER packaging'
    );

    assert.ok(
      upgradeCiSrc.includes('7i-17:') &&
        upgradeCiSrc.includes('7i-17b:') &&
        upgradeCiSrc.includes('FunctionDefinitionAst') &&
        upgradeCiSrc.includes('MANDATORY_DEPENDENCY_MISSING') &&
        upgradeCiSrc.includes('Test-SamAttServiceIdentityLockProbe'),
      'Test_Windows_Upgrade_CI.ps1 must enforce strengthened 7i-17 and 7i-17b verification'
    );
  });

  await t.test('15. HOTFIX #24.3.10 FINAL: Expected Negative Test Exit Code Isolation, Explicit Completion Boundaries & P0-05/P0-06 CI Audit', () => {
    const upgradeCiSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1'), 'utf8');
    const bootstrapSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');

    const earlyIdx = ciYaml.indexOf('Early Gate — Windows PowerShell 5.1');
    const npmCiIdx = ciYaml.indexOf('run: npm ci');
    assert.ok(earlyIdx > 0 && npmCiIdx > earlyIdx, 'Must locate Early Gate section before npm ci');
    const earlySection = ciYaml.slice(earlyIdx, npmCiIdx);

    for (const marker of [
      'function Invoke-EarlyGateExpectedNegative',
      '$earlyGateAllPassed = $false',
      '$earlyGateAllPassed = $true',
      'EARLY_GATE_CLEANUP_FAILED',
      'EARLY_GATE_INCOMPLETE',
      'EARLY_GATE_UNEXPECTED_LASTEXITCODE',
      'PreLastExit=',
      'ChildExit=',
      'PostInvokeLastExit=',
      'PostAssertLastExit=',
      'UnisolatedNegativeGhaBug',
      'IsolatedNegativeGhaOk',
      'WrongErrorCode',
      'MissingMessage',
      'UnexpectedSuccess',
      'FailedPositiveAssertion',
      'CleanupFailAfterPass',
      'CleanupFailAfterTestFail',
      'ISO_METRICS=0:3:3:0',
      'variable:\\LASTEXITCODE',
      'exit 0',
    ]) {
      assert.equal(
        earlySection.includes(marker),
        true,
        `Early Gate in ci.yml must include HOTFIX #24.3.10 requirement ${marker}`
      );
    }

    // Explicit exit 0 in Early Gate must appear ONLY after finally cleanup, PASS log, and LASTEXITCODE check (never in finally/catch)
    const earlyFinallyIdx = earlySection.lastIndexOf('finally {');
    const earlyPassIdx = earlySection.lastIndexOf('Write-Host "[PASS] Early Gate');
    const earlyExitZeroIdx = earlySection.lastIndexOf('          exit 0');
    assert.ok(
      earlyFinallyIdx > 0 &&
        earlyPassIdx > earlyFinallyIdx &&
        earlyExitZeroIdx > earlyPassIdx &&
        !/finally\s*\{[\s\S]*\bexit\s+0\b/.test(earlySection.slice(earlyFinallyIdx, earlyPassIdx)),
      'Early Gate must execute exit 0 strictly after finally cleanup, completion checks, and PASS log'
    );

    // P0-06 Audit across remaining CI steps
    assert.ok(
      releaseCiSrc.includes('EXTRACTED_NEG_CLEANUP_FAILED') &&
        releaseCiSrc.includes('Module04:ExtractedNegProbe') &&
        releaseCiSrc.includes('MODULE0405_UNEXPECTED_LASTEXITCODE') &&
        ciAndScannerBuildSrc.includes('DOTNET_X86_LIST_RUNTIMES_FAILED') &&
        ciYaml.includes('GIT_STATUS_FAILED'),
      'ci.yml, scripts/Build_And_Verify_ScannerTimeCli_CI.ps1, and scripts/Build_Verify_Release_CI.ps1 must isolate Module 04 extracted negative probe, check native tool exit codes, and guard Module 04/05 completion boundary'
    );

    // Shared production helper Invoke-SamAttNativeCommand remains unweakened
    assert.equal(
      bootstrapSrc.includes('if ($exitCode -ne 0 -and -not $AllowNonZeroExit)'),
      true,
      'BootstrapRuntime.ps1 Invoke-SamAttNativeCommand must continue throwing on unexpected non-zero exit codes'
    );

    // Test_Windows_Upgrade_CI.ps1 P0-05 matrix (7k-01..7k-12)
    assert.ok(
      upgradeCiSrc.includes('7k-01-Positive') &&
        upgradeCiSrc.includes('7k-04-12-IsolatedGhaOk') &&
        upgradeCiSrc.includes('7k-10:') &&
        upgradeCiSrc.includes('7k-11:') &&
        upgradeCiSrc.includes('WIN_CI_UNEXPECTED_LASTEXITCODE'),
      'Test_Windows_Upgrade_CI.ps1 must enforce 7k-01..7k-12 negative exit isolation matrix and completion guard'
    );
  });

  await t.test('16. HOTFIX #24 FINAL CONSOLIDATION: CI Workflow Isolation, Harness Test 9d/7l & Consolidation Report', () => {
    const ciYaml = fs.readFileSync(ciYamlPath, 'utf8');
    const ciYamlLf = ciYaml.replace(/\r\n/g, '\n');
    const upgradeCiSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1'), 'utf8');
    const reportPath = path.resolve(repoRoot, 'docs', 'SECURITY.md');

    // Readiness step isolates negative invocations and checks LASTEXITCODE strictly before preserved hf19ReadinessTail
    const readinessStart = ciYamlLf.indexOf('Diagnostic HealthCheck must report Tls12 initialized');
    const readinessTail =
      '          Remove-Item -Path $testRoot -Recurse -Force -ErrorAction SilentlyContinue\n' +
      '          Write-Host "[PASS] All Windows Server PowerShell 5.1 Readiness & SAM-DEV V1.4 Checks Succeeded." -ForegroundColor Green\n' +
      '          exit 0\n\n' +
      '      - name: Run Real Windows Production Upgrade Pipeline Regression Harness';
    const tailIdx = ciYamlLf.indexOf(readinessTail, readinessStart);
    assert.ok(
      readinessStart > 0 && tailIdx > readinessStart,
      'Readiness step and hf19ReadinessTail must remain intact in .github/workflows/ci.yml'
    );
    const readinessTailRegion = ciYamlLf.slice(readinessStart, tailIdx);
    assert.ok(
      readinessTailRegion.includes('$global:LASTEXITCODE = 0') &&
        readinessTailRegion.includes('READINESS_UNEXPECTED_LASTEXITCODE'),
      'Readiness step must isolate expected negative exit codes and guard $LASTEXITCODE before hf19ReadinessTail'
    );

    // Upgrade harness Test 9d + Section 7l (7l-01..7l-08) + visible finally cleanup guards
    for (const marker of [
      'Invoke-WinCiExpectedNegativeAction',
      'Test9d:Stage4bExpectedFail',
      '7l-01-IsolatedStage4bOk',
      '7l-02-UnisolatedStage4bBug',
      '7l-07-SequentialIsolation',
      '7l-08:',
      'WIN_CI_CLEANUP_FAILED',
      'WIN_CI_ENV_RESTORE_FAILED',
      'WIN_CI_CLEANUP_WARN',
    ]) {
      assert.equal(
        upgradeCiSrc.includes(marker),
        true,
        `scripts/Test_Windows_Upgrade_CI.ps1 must enforce ${marker}`
      );
    }

    // Consolidated Security & Compliance Evidence exists and documents honest VERIFIED / NOT_VERIFIED boundaries
    assert.equal(
      fs.existsSync(reportPath),
      true,
      'docs/SECURITY.md must exist with consolidated HOTFIX #24 compliance evidence'
    );
    const reportSrc = fs.readFileSync(reportPath, 'utf8');
    for (const requiredText of [
      'HOTFIX #24 FINAL CONSOLIDATION',
      'WIN_CI_UNEXPECTED_LASTEXITCODE',
      'Test 9d',
      '7l-01',
      'NOT_RUN',
      'NOT_VERIFIED',
      'NO_POWERSHELL_ON_LINUX',
      '40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2',
    ]) {
      assert.equal(
        reportSrc.includes(requiredText),
        true,
        `docs/SECURITY.md must include '${requiredText}'`
      );
    }
  });

  await t.test('17. HOTFIX #24 FINAL CONSOLIDATION CI SYNTAX PATCH: Real YAML PowerShell Syntax Audit & Early Workflow AST Validation Gate', () => {
    const workflowsDir = path.resolve(repoRoot, '.github', 'workflows');
    const astGatePath = path.resolve(repoRoot, 'scripts', 'Test_Workflow_PowerShell_Ast.ps1');
    assert.equal(fs.existsSync(astGatePath), true, 'Missing scripts/Test_Workflow_PowerShell_Ast.ps1');

    const astGateBuf = fs.readFileSync(astGatePath);
    assert.equal(
      astGateBuf.length >= 3 && astGateBuf[0] === 0xef && astGateBuf[1] === 0xbb && astGateBuf[2] === 0xbf,
      false,
      'scripts/Test_Workflow_PowerShell_Ast.ps1 must not contain a UTF-8 BOM'
    );
    const astGateSrc = astGateBuf.toString('utf8');
    assert.equal(/[^\x00-\x7F]/.test(astGateSrc), false, 'scripts/Test_Workflow_PowerShell_Ast.ps1 must be 100% 7-bit ASCII');

    // Enforce script-level param(...) before executable statements on Test_Workflow_PowerShell_Ast.ps1
    const gateStripped = astGateSrc
      .replace(/\r\n/g, '\n')
      .replace(/<#[\s\S]*?#>/g, '')
      .replace(/^\s*#.*$/gm, '')
      .trimStart();
    const beforeGateParam = (gateStripped.split(/^\s*param\s*\(/m)[0] || '')
      .replace(/\[CmdletBinding\([^)]*\)\]/gi, '')
      .trim();
    assert.equal(
      beforeGateParam,
      '',
      'scripts/Test_Workflow_PowerShell_Ast.ps1 must declare script-level param(...) strictly before executable statements'
    );

    // Check required gate implementation markers & all 6 AST self-tests
    for (const marker of [
      '[System.Management.Automation.Language.Parser]::ParseInput',
      'Convert-SamAttGitHubActionsExpressionsForAst',
      'Get-SamAttWorkflowPowerShellRunBlocks',
      'Invoke-SamAttWorkflowPowerShellAstValidation',
      'Invoke-SamAttWorkflowAstSelfTests',
      'WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED',
      'InvalidVariableReferenceWithDrive',
      'ExceededMaxExpressionLength21000',
      'System.Diagnostics.ProcessStartInfo',
      'ST-01:',
      'ST-02:',
      'ST-03:',
      'ST-04:',
      'ST-05:',
      'ST-06:',
    ]) {
      assert.equal(
        astGateSrc.includes(marker),
        true,
        `scripts/Test_Workflow_PowerShell_Ast.ps1 must include ${marker}`
      );
    }

    // Verify Early Workflow AST Gate executes strictly AFTER Checkout repository and BEFORE Early Gate, Node setup, npm ci & builds
    const checkoutIdx = ciYaml.indexOf('uses: actions/checkout@v4');
    const astGateStepIdx = ciYaml.indexOf('Early Workflow PowerShell AST Validation Gate (HOTFIX #24 CI Syntax Patch)');
    const earlyGateIdx = ciYaml.indexOf('Early Gate — Windows PowerShell 5.1');
    const setupNodeIdx = ciYaml.indexOf('Set up Production Node.js');
    const npmCiIdx = ciYaml.indexOf('run: npm ci');
    assert.ok(
      checkoutIdx > 0 &&
        astGateStepIdx > checkoutIdx &&
        earlyGateIdx > astGateStepIdx &&
        setupNodeIdx > earlyGateIdx &&
        npmCiIdx > setupNodeIdx,
      'ci.yml must run Early Workflow PowerShell AST Validation Gate immediately after Checkout and strictly BEFORE Early Gate, Node setup, and npm ci'
    );
    assert.ok(
      ciYaml.includes('scripts\\Test_Workflow_PowerShell_Ast.ps1') &&
        ciYaml.includes('-RunSelfTests') &&
        ciYaml.includes('WORKFLOW_POWERSHELL_AST_GATE_FAILED'),
      'ci.yml Early Workflow AST step must invoke scripts\\Test_Workflow_PowerShell_Ast.ps1 -RunSelfTests and fail closed on non-zero exit'
    );

    // Confirmed CI #91 blocker fixed & valid scoped references preserved across workflow + extracted script
    assert.equal(
      ciAndReleaseSrc.includes('#$dryIter:'),
      false,
      '.github/workflows/ci.yml and scripts/Build_Verify_Release_CI.ps1 must not contain invalid unbraced #$dryIter: interpolation'
    );
    assert.ok(
      releaseCiSrc.includes('throw "DryRun repetition violation #${dryIter}: State directory created during -DryRun at $hf20UpgradeTestRoot"') &&
        ciAndReleaseSrc.includes('$env:TEMP') &&
        ciAndReleaseSrc.includes('$env:GITHUB_SHA') &&
        ciAndReleaseSrc.includes('$global:LASTEXITCODE = 0') &&
        ciAndScannerBuildSrc.includes('${env:DOTNET_ROOT(x86)}'),
      'scripts/Build_Verify_Release_CI.ps1, scripts/Build_And_Verify_ScannerTimeCli_CI.ps1, and .github/workflows/ci.yml must use braced #${dryIter}: while preserving valid scoped references'
    );

    // Real YAML AST parser audit across ALL .github/workflows/*.yml and *.yaml files
    const validPsScopes = new Set([
      'env',
      'global',
      'script',
      'local',
      'private',
      'using',
      'variable',
      'function',
      'alias',
      'filesystem',
      'registry',
      'cert',
      'wsman',
      'error',
      'this',
    ]);

    function stripSingleQuotedSegments(line: string): string {
      let out = '';
      let inSingle = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === "'") {
          if (inSingle && line[i + 1] === "'") {
            i++;
            continue;
          }
          inSingle = !inSingle;
          continue;
        }
        if (!inSingle) out += ch;
      }
      return out;
    }

    function auditWorkflowYamlPowerShellSyntax(yamlContent: string, fileName: string) {
      const doc = YAML.parseDocument(yamlContent);
      assert.equal(
        doc.errors.length,
        0,
        `${fileName} must parse cleanly as YAML (errors: ${doc.errors.map((e) => e.message).join('; ')})`
      );
      const parsed = doc.toJS() as {
        defaults?: { run?: { shell?: string } };
        jobs?: Record<
          string,
          {
            name?: string;
            'runs-on'?: string;
            defaults?: { run?: { shell?: string } };
            steps?: Array<{ name?: string; shell?: string; run?: unknown }>;
          }
        >;
      };
      const wfDefaultShell = parsed?.defaults?.run?.shell || '';
      const extractedBlocks: Array<{ jobId: string; stepName: string; shell: string; script: string }> = [];
      const violations: string[] = [];

      for (const [jobId, job] of Object.entries(parsed?.jobs || {})) {
        const jobDefShell = job?.defaults?.run?.shell || wfDefaultShell;
        const runsOn = String(job?.['runs-on'] || '');
        for (const [idx, step] of (job?.steps || []).entries()) {
          if (typeof step?.run !== 'string') continue;
          const effShell = String(step.shell || jobDefShell || '').trim().toLowerCase();
          const isPs =
            effShell === 'powershell' ||
            effShell === 'pwsh' ||
            (!effShell && runsOn.toLowerCase().includes('windows'));
          if (!isPs) continue;
          const stepName = step.name || `Step #${idx + 1}`;
          extractedBlocks.push({ jobId, stepName, shell: effShell || '(windows-default)', script: step.run });
          const sanitized = step.run.replace(/\$\{\{[\s\S]*?\}\}/g, "'gh_expr_stub'");
          const runLines = sanitized.split(/\r?\n/);
          runLines.forEach((ln, li) => {
            const trimmed = ln.trim();
            if (trimmed.startsWith('#')) return;
            const unquotedOrDouble = stripSingleQuotedSegments(ln);
            const matches = unquotedOrDouble.match(/\$[A-Za-z_][A-Za-z0-9_]*:/g) || [];
            for (const m of matches) {
              const scopeName = m.slice(1, -1).toLowerCase();
              if (!validPsScopes.has(scopeName)) {
                violations.push(`${fileName} [${jobId} / ${stepName}] runLine=${li + 1}: invalid '${m}' in "${trimmed}"`);
              }
            }
          });
        }
      }
      return { extractedBlocks, violations };
    }

    const wfEntries = fs
      .readdirSync(workflowsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.(yml|yaml)$/i.test(e.name));
    assert.ok(wfEntries.length >= 1, 'At least one workflow YAML file must exist under .github/workflows');

    let totalExtractedBlocks = 0;
    for (const wfEntry of wfEntries) {
      const wfText = fs.readFileSync(path.join(workflowsDir, wfEntry.name), 'utf8');
      const auditRes = auditWorkflowYamlPowerShellSyntax(wfText, wfEntry.name);
      totalExtractedBlocks += auditRes.extractedBlocks.length;
      assert.deepEqual(
        auditRes.violations,
        [],
        `Real YAML PowerShell syntax audit found invalid variable-colon references in ${wfEntry.name}: ${auditRes.violations.join('; ')}`
      );
    }
    assert.ok(totalExtractedBlocks >= 12, `Expected >= 12 PowerShell run blocks across workflows, got ${totalExtractedBlocks}`);

    // Also audit extracted scripts/Build_Verify_Release_CI.ps1 for any invalid $var: references
    const releaseCiViolations: string[] = [];
    releaseCiSrc.split(/\r?\n/).forEach((ln, li) => {
      const trimmed = ln.trim();
      if (trimmed.startsWith('#')) return;
      const unquotedOrDouble = stripSingleQuotedSegments(ln);
      const matches = unquotedOrDouble.match(/\$[A-Za-z_][A-Za-z0-9_]*:/g) || [];
      for (const m of matches) {
        const scopeName = m.slice(1, -1).toLowerCase();
        if (!validPsScopes.has(scopeName)) {
          releaseCiViolations.push(`scripts/Build_Verify_Release_CI.ps1 line=${li + 1}: invalid '${m}' in "${trimmed}"`);
        }
      }
    });
    assert.deepEqual(
      releaseCiViolations,
      [],
      `scripts/Build_Verify_Release_CI.ps1 must not contain invalid variable-colon references: ${releaseCiViolations.join('; ')}`
    );

    // Negative & Positive YAML Audit Harness Checks
    const badYaml = `
name: Malformed Test
on: [push]
jobs:
  test-job:
    runs-on: windows-latest
    steps:
      - name: Bad Interpolation
        shell: powershell
        run: |
          throw "DryRun repetition violation #$dryIter: State directory created"
`;
    const badAudit = auditWorkflowYamlPowerShellSyntax(badYaml, 'bad.yml');
    assert.equal(badAudit.violations.length, 1, 'Invalid unbraced $dryIter: in workflow YAML must be flagged');
    assert.ok(badAudit.violations[0].includes('$dryIter:'));

    const goodYaml = `
name: Multiline GH Expression Test
on: [push]
jobs:
  ok-job:
    runs-on: windows-latest
    defaults:
      run:
        shell: powershell
    steps:
      - name: Valid Interpolations And GH Expressions
        run: |-
          $sha = '\${{ github.sha }}'
          $tmp = "\${{ runner.temp }}\\dir"
          if (\${{ inputs.flag }}) {
            Write-Host "Iter #\${dryIter}: Env=$env:TEMP Global=$global:LASTEXITCODE Script=$script:ok"
          }
`;
    const goodAudit = auditWorkflowYamlPowerShellSyntax(goodYaml, 'good.yaml');
    assert.equal(goodAudit.extractedBlocks.length, 1);
    assert.deepEqual(goodAudit.violations, [], 'Valid ${dryIter}:, $env:, $global:, $script:, and ${{ ... }} must pass YAML audit');
  });

  await t.test('18. HOTFIX #24 CI SYNTAX PATCH STABILIZATION (CI #92): Structured JSON Diagnostics, Wrap Normalization & Fail-Closed Diagnostic Matrix', () => {
    const astGatePath = path.resolve(repoRoot, 'scripts', 'Test_Workflow_PowerShell_Ast.ps1');
    const astGateSrc = fs.readFileSync(astGatePath, 'utf8');

    // Verify PS 5.1 AST gate script enforces structured JSON output, unwrapped Console::Out, separate human stderr, and ST-01..ST-07
    for (const marker of [
      'Normalize-SamAttAstDiagnosticText',
      'Format-SamAttWorkflowAstHumanDiagnostic',
      'Test-SamAttAstFailureDiagnosticContract',
      'Invoke-SamAttWorkflowAstChildProcess',
      '[string]$JsonDiagnosticsPath = ""',
      '[Console]::Out.WriteLine(',
      '[Console]::Error.WriteLine(',
      'DIAGNOSTIC_CONTRACT_FAILED',
      'ST-07:',
      'ZeroExitCode',
      'WrongErrorId',
      'WrongWorkflow',
      'WrongJob',
      'WrongStep',
      'FalseSuccessMarker',
      'JsonOkTrue',
      'JsonMissingField',
      'JsonWrongErrorId',
      'JsonWrongColumn',
    ]) {
      assert.equal(
        astGateSrc.includes(marker),
        true,
        `scripts/Test_Workflow_PowerShell_Ast.ps1 must include CI #92 stabilization requirement: ${marker}`
      );
    }

    // Audit: Self-Test 5 must no longer perform un-normalized multi-word regex match directly on raw $badOutText
    assert.equal(
      astGateSrc.includes('if ($badOutText -notmatch [regex]::Escape($diagMarker))'),
      false,
      'scripts/Test_Workflow_PowerShell_Ast.ps1 Self-Test 5 must not compare raw un-normalized console text without Test-SamAttAstFailureDiagnosticContract'
    );

    // Node equivalent verification of all diagnostic formatting & fail-closed requirements (matching PS Test-SamAttAstFailureDiagnosticContract)
    function normalizeDiagnosticText(text: string): string {
      return text.replace(/\r\n|\r|\n/g, ' ').replace(/\s+/g, ' ').trim();
    }

    function escapeRegex(s: string): string {
      return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    interface DiagCheckInput {
      exitCode: number;
      jsonText?: string;
      humanText?: string;
      expectedWorkflowFile: string;
      expectedJobId: string;
      expectedJobName: string;
      expectedStepName: string;
      expectedErrorId: string;
      expectedLine: number;
      expectedColumn: number;
    }

    function validateFailureDiagnostic(input: DiagCheckInput): void {
      if (input.exitCode === 0) {
        throw new Error('DIAGNOSTIC_CONTRACT_FAILED: Zero exit code');
      }
      const hasJson = Boolean(input.jsonText && input.jsonText.trim().length > 0);
      const hasText = Boolean(input.humanText && input.humanText.trim().length > 0);
      if (!hasJson && !hasText) {
        throw new Error('DIAGNOSTIC_CONTRACT_FAILED: Empty diagnostics');
      }
      if (hasJson) {
        const payload = JSON.parse(input.jsonText!);
        if (payload.Ok !== false || payload.FailureCode !== 'WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED') {
          throw new Error('DIAGNOSTIC_CONTRACT_FAILED: Invalid Ok or FailureCode in JSON');
        }
        if (!Array.isArray(payload.Failures) || payload.Failures.length === 0) {
          throw new Error('DIAGNOSTIC_CONTRACT_FAILED: Empty JSON Failures');
        }
        const matched = payload.Failures.some(
          (f: any) =>
            typeof f.WorkflowFile === 'string' &&
            f.WorkflowFile.endsWith(input.expectedWorkflowFile) &&
            f.JobId === input.expectedJobId &&
            typeof f.JobName === 'string' &&
            f.JobName.includes(input.expectedJobName) &&
            f.StepName === input.expectedStepName &&
            f.ErrorId === input.expectedErrorId &&
            f.Line === input.expectedLine &&
            f.Column === input.expectedColumn &&
            typeof f.Message === 'string' &&
            f.Message.trim().length > 0
        );
        if (!matched) {
          throw new Error('DIAGNOSTIC_CONTRACT_FAILED: JSON record mismatch');
        }
      }
      if (hasText) {
        const norm = normalizeDiagnosticText(input.humanText!);
        for (const forbid of ['[PASS] Workflow PowerShell', 'SelfTestsPassed=True', '"Ok":true']) {
          if (norm.includes(forbid)) {
            throw new Error(`DIAGNOSTIC_CONTRACT_FAILED: Forbidden marker ${forbid}`);
          }
        }
        if (
          !norm.includes('WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED') ||
          !new RegExp(`Workflow=[^\\s]*${escapeRegex(input.expectedWorkflowFile)}`).test(norm) ||
          !new RegExp(`Job=${escapeRegex(input.expectedJobId)}\\b`).test(norm) ||
          !norm.includes(input.expectedJobName) ||
          !norm.includes(`Step=${input.expectedStepName}`) ||
          !new RegExp(`ErrorId=${escapeRegex(input.expectedErrorId)}\\b`).test(norm) ||
          !new RegExp(`Line=${input.expectedLine}\\b`).test(norm) ||
          !new RegExp(`Column=${input.expectedColumn}\\b`).test(norm) ||
          !/Message=\S+/.test(norm)
        ) {
          throw new Error(`DIAGNOSTIC_CONTRACT_FAILED: Text diagnostic mismatch -> ${norm}`);
        }
      }
    }

    const baseJson = JSON.stringify({
      Ok: false,
      FailureCode: 'WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED',
      ParseErrorCount: 1,
      Failures: [
        {
          WorkflowFile: '.github/workflows/malformed_ci_probe.yml',
          JobId: 'broken-job',
          JobName: 'broken-job (Broken PowerShell Syntax Job)',
          StepName: 'Step With Invalid Variable Colon',
          ErrorId: 'InvalidVariableReferenceWithDrive',
          Line: 2,
          Column: 40,
          Message: 'Variable reference is not valid.',
        },
      ],
    });
    const baseSingleLine =
      'WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED: Workflow=.github/workflows/malformed_ci_probe.yml | Job=broken-job (Broken PowerShell Syntax Job) | Step=Step With Invalid Variable Colon | ErrorId=InvalidVariableReferenceWithDrive | Line=2, Column=40 | Message=Variable reference is not valid.';
    const crlfWrapped =
      'WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED:\r\n  Workflow=.github/workflows/malformed_ci_probe.yml\r\n  Job=broken-job (Broken\r\nPowerShell Syntax Job)\r\n  Step=Step With\r\nInvalid Variable Colon\r\n  ErrorId=InvalidVariableReferenceWithDrive\r\n  Line=2, Column=40\r\n  Message=Variable reference is not valid.';
    const lfWrapped = crlfWrapped.replace(/\r\n/g, '\n');
    const multiSpaceWrapped =
      'WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED:\r\n    Workflow=.github/workflows/malformed_ci_probe.yml\r\n      Job=broken-job (Broken   PowerShell\r\n    Syntax Job)\r\n      Step=Step   With\r\n        Invalid    Variable   Colon\r\n      ErrorId=InvalidVariableReferenceWithDrive\r\n      Line=2,   Column=40\r\n      Message=Variable   reference is not valid.';

    function wrapAtWidth(s: string, width: number): string {
      const words = s.split(' ');
      const lines: string[] = [];
      let cur = '';
      for (const w of words) {
        if (!cur) cur = w;
        else if (cur.length + 1 + w.length <= width) cur += ' ' + w;
        else {
          lines.push(cur);
          cur = w;
        }
      }
      if (cur) lines.push(cur);
      return lines.join('\r\n');
    }

    const baseExpected = {
      expectedWorkflowFile: '.github/workflows/malformed_ci_probe.yml',
      expectedJobId: 'broken-job',
      expectedJobName: 'Broken PowerShell Syntax Job',
      expectedStepName: 'Step With Invalid Variable Colon',
      expectedErrorId: 'InvalidVariableReferenceWithDrive',
      expectedLine: 2,
      expectedColumn: 40,
    };

    for (const posText of [
      baseSingleLine,
      crlfWrapped,
      lfWrapped,
      multiSpaceWrapped,
      wrapAtWidth(baseSingleLine, 40),
      wrapAtWidth(baseSingleLine, 60),
      wrapAtWidth(baseSingleLine, 80),
      wrapAtWidth(baseSingleLine, 120),
    ]) {
      validateFailureDiagnostic({
        exitCode: 1,
        jsonText: baseJson,
        humanText: posText,
        ...baseExpected,
      });
    }

    // Fail-closed negative assertions
    const negInputs: Array<{ label: string; input: DiagCheckInput }> = [
      { label: 'ZeroExitCode', input: { exitCode: 0, jsonText: baseJson, humanText: baseSingleLine, ...baseExpected } },
      { label: 'MissingWorkflow', input: { exitCode: 1, humanText: baseSingleLine.replace('Workflow=.github/workflows/malformed_ci_probe.yml', ''), ...baseExpected } },
      { label: 'MissingJob', input: { exitCode: 1, humanText: baseSingleLine.replace('Job=broken-job (Broken PowerShell Syntax Job)', ''), ...baseExpected } },
      { label: 'MissingStep', input: { exitCode: 1, humanText: baseSingleLine.replace('Step=Step With Invalid Variable Colon', ''), ...baseExpected } },
      { label: 'WrongErrorId', input: { exitCode: 1, humanText: baseSingleLine.replace('InvalidVariableReferenceWithDrive', 'UnexpectedToken'), ...baseExpected } },
      { label: 'WrongWorkflow', input: { exitCode: 1, humanText: baseSingleLine.replace('malformed_ci_probe.yml', 'other.yml'), ...baseExpected } },
      { label: 'WrongJob', input: { exitCode: 1, humanText: baseSingleLine.replace('broken-job (Broken PowerShell Syntax Job)', 'other-job (Other Job)'), ...baseExpected } },
      { label: 'WrongStep', input: { exitCode: 1, humanText: baseSingleLine.replace('Step With Invalid Variable Colon', 'Wrong Step'), ...baseExpected } },
      { label: 'FalseSuccessMarker', input: { exitCode: 1, humanText: `${baseSingleLine} [PASS] Workflow PowerShell`, ...baseExpected } },
      { label: 'JsonOkTrue', input: { exitCode: 1, jsonText: '{"Ok":true,"FailureCode":"","Failures":[]}', ...baseExpected } },
      { label: 'JsonWrongErrorId', input: { exitCode: 1, jsonText: baseJson.replace('InvalidVariableReferenceWithDrive', 'UnexpectedToken'), ...baseExpected } },
      { label: 'JsonMissingMessage', input: { exitCode: 1, jsonText: baseJson.replace('Variable reference is not valid.', ''), ...baseExpected } },
    ];
    for (const neg of negInputs) {
      assert.throws(
        () => validateFailureDiagnostic(neg.input),
        /DIAGNOSTIC_CONTRACT_FAILED/,
        `Negative diagnostic test '${neg.label}' must fail closed`
      );
    }
  });

  await t.test('19. HOTFIX #24 MODULE 05 ROLLBACK FIXTURE COMPLETENESS (CI #94): Complete Scanner Artifact Inventory, Mandatory Fixture Preflight & 12 Rollback Regression Checks', () => {
    const scannerReaderDir = path.resolve(repoRoot, 'ScannerReader');
    const manifestPath = path.join(scannerReaderDir, 'ScannerTimeCli.manifest.json');
    const syncDepsPath = path.join(scannerReaderDir, 'ScannerSyncCli.deps.json');
    assert.equal(fs.existsSync(manifestPath), true, 'ScannerReader/ScannerTimeCli.manifest.json must exist');
    assert.equal(fs.existsSync(syncDepsPath), true, 'ScannerReader/ScannerSyncCli.deps.json must exist');

    const manifestObj = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const syncDepsObj = JSON.parse(fs.readFileSync(syncDepsPath, 'utf8'));

    const requiredScannerSyncRuntimeFiles = [
      'ScannerSyncCli.exe',
      'ScannerSyncCli.dll',
      'ScannerSyncCli.deps.json',
      'ScannerSyncCli.runtimeconfig.json',
      'MySqlConnector.dll',
      'Microsoft.Extensions.DependencyInjection.Abstractions.dll',
      'Microsoft.Extensions.Logging.Abstractions.dll',
    ];
    const requiredScannerNativeSdkFiles = [
      'FK623Attend.dll',
      'FKAttend.dll',
      'FKPwdEncDec.dll',
      'FKViaDev.dll',
      'LFWViaDev.dll',
      'FpDataConv.dll',
      'FaceDataConv.dll',
      'UniversalOfflineSDK.dll',
      'Interop.RealSvrOcxTcpLib.dll',
      'LIBCURL.DLL',
      'mb.dll',
      'ShockwaveFlashObjects.dll',
      'stdole.dll',
    ];
    const requiredScannerTimeRuntimeFiles = [
      'ScannerTimeCli.exe',
      'ScannerTimeCli.dll',
      'ScannerTimeCli.deps.json',
      'ScannerTimeCli.runtimeconfig.json',
      'ScannerTimeCli.manifest.json',
    ];
    const completeModernInventory = [
      ...requiredScannerSyncRuntimeFiles,
      ...requiredScannerNativeSdkFiles,
      ...requiredScannerTimeRuntimeFiles,
    ];

    // 1. Verify all 25 required scanner artifacts exist in ScannerReader/ and match manifest/deps contracts
    const authoritativeHashes = new Map<string, { sizeBytes: number; sha256: string }>();
    for (const fileName of completeModernInventory) {
      const fullPath = path.join(scannerReaderDir, fileName);
      assert.equal(fs.existsSync(fullPath), true, `Required scanner artifact must exist in ScannerReader/: ${fileName}`);
      const buf = fs.readFileSync(fullPath);
      assert.ok(buf.length > 0, `Scanner artifact must not be empty: ${fileName}`);
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
      authoritativeHashes.set(fileName, { sizeBytes: buf.length, sha256 });

      // Ensure every file is explicitly listed in scripts/Build_Verify_Release_CI.ps1 Module 05 inventory
      assert.equal(
        releaseCiSrc.includes(`"${fileName}"`),
        true,
        `scripts/Build_Verify_Release_CI.ps1 Module 05 inventory must explicitly list "${fileName}"`
      );
    }

    // Verify ScannerTimeCli.manifest.json runtimeArtifacts & nativeSdkDependencies correspondence
    for (const [fName, meta] of [
      ...Object.entries<any>(manifestObj.runtimeArtifacts || {}),
      ...Object.entries<any>(manifestObj.nativeSdkDependencies || {}),
    ]) {
      const diskInfo = authoritativeHashes.get(fName);
      assert.ok(diskInfo, `Manifest entry ${fName} must be included in completeModernInventory`);
      assert.equal(diskInfo!.sizeBytes, Number(meta.sizeBytes), `Manifest sizeBytes mismatch for ${fName}`);
      assert.equal(diskInfo!.sha256, String(meta.sha256).toLowerCase(), `Manifest sha256 mismatch for ${fName}`);
    }

    // Verify ScannerSyncCli.deps.json runtime targets exist in requiredScannerSyncRuntimeFiles
    const winX86Targets = syncDepsObj?.targets?.['.NETCoreApp,Version=v10.0/win-x86'] || {};
    for (const libObj of Object.values<any>(winX86Targets)) {
      for (const rtRel of Object.keys(libObj?.runtime || {})) {
        const baseName = path.posix.basename(rtRel);
        assert.equal(
          requiredScannerSyncRuntimeFiles.includes(baseName),
          true,
          `ScannerSyncCli.deps.json runtime assembly '${baseName}' must be in requiredScannerSyncRuntimeFiles`
        );
      }
    }

    // 2. Verify scripts/Build_Verify_Release_CI.ps1 Module 05 fixture completeness, preflight, and 12 regression checks
    for (const ciMarker of [
      '$authScannerReaderDir = Join-Path $cleanExtractDir "ScannerReader"',
      '$requiredScannerSyncRuntimeFiles',
      '$requiredScannerNativeSdkFiles',
      '$requiredScannerTimeRuntimeFiles',
      '$legacyScannerArtifactInventory',
      '$modernScannerArtifactInventory',
      'function Assert-Module05ModernScannerFixturePreflight',
      'function Assert-Module05ProtectedResourcesUnchanged',
      'function Assert-Module05ActiveAppUnchanged',
      'function New-Module05IsolatedSnapshotCopy',
      'function Update-Module05SnapshotManifestAfterTamper',
      'MODERN_FIXTURE_PREFLIGHT_FAILED',
      'Test1_LegacySnapshotRollback',
      'Test2_3_4_ModernSnapshotRollback',
      'Test5_FreshPs51ExtractedBundleRollback',
      'Test6a_MissingScannerSyncCliDllDisk',
      'Test6b_MissingScannerSyncCliDllContract',
      'Test7_MissingScannerTimeCliDll',
      'Test8a_TamperedScannerTimeCliExe',
      'Test8b_TamperedScannerSyncCliDll',
      'Test9_MissingModernManifestNoDowngrade',
      'MODULE05_ACTIVE_APP_MUTATED',
      'MODULE05_PROTECTED_ENV_MUTATED',
      'MODULE05_PROTECTED_CERT_MUTATED',
      'MODULE05_PROTECTED_DB_MUTATED',
      'MODULE05_PROTECTED_STATE_MUTATED',
      'MODULE05_PROTECTED_STATE_ACL_MUTATED',
    ]) {
      assert.equal(
        releaseCiSrc.includes(ciMarker),
        true,
        `scripts/Build_Verify_Release_CI.ps1 Module 05 must include CI #94 stabilization marker: ${ciMarker}`
      );
    }

    // 3. Node-side preflight contract verification (positive complete inventory vs CI #94 incomplete fixture & tampered binaries)
    function runPreflightModel(candidateFiles: Map<string, { sizeBytes: number; sha256: string }>): void {
      const issues: string[] = [];
      for (const reqFile of completeModernInventory) {
        const auth = authoritativeHashes.get(reqFile)!;
        const cand = candidateFiles.get(reqFile);
        if (!cand) {
          issues.push(`Candidate fixture missing required scanner artifact '${reqFile}'`);
          continue;
        }
        if (cand.sizeBytes !== auth.sizeBytes) {
          issues.push(`Size mismatch for '${reqFile}'`);
        }
        if (cand.sha256 !== auth.sha256) {
          issues.push(`SHA-256 mismatch against authoritative bundle for '${reqFile}'`);
        }
      }
      if (issues.length > 0) {
        throw new Error(`MODERN_FIXTURE_PREFLIGHT_FAILED: ${issues.join('; ')}`);
      }
    }

    // Positive complete modern fixture passes
    runPreflightModel(new Map(authoritativeHashes));

    // Negative: CI #94 incomplete fixture (only ScannerSyncCli.exe, FK623Attend.dll, and 5 ScannerTimeCli.* files) fails with complete list of all 18 missing files
    const ci94IncompleteMap = new Map<string, { sizeBytes: number; sha256: string }>();
    for (const f of ['ScannerSyncCli.exe', 'FK623Attend.dll', ...requiredScannerTimeRuntimeFiles]) {
      ci94IncompleteMap.set(f, authoritativeHashes.get(f)!);
    }
    assert.throws(
      () => runPreflightModel(ci94IncompleteMap),
      (err: any) =>
        err instanceof Error &&
        err.message.includes('MODERN_FIXTURE_PREFLIGHT_FAILED') &&
        err.message.includes("missing required scanner artifact 'ScannerSyncCli.dll'") &&
        err.message.includes("missing required scanner artifact 'MySqlConnector.dll'") &&
        err.message.includes("missing required scanner artifact 'FKAttend.dll'"),
      'Incomplete CI #94 fixture must fail preflight with complete list of missing ScannerSyncCli & SDK artifacts'
    );

    // Negative: Missing ScannerSyncCli.dll alone fails closed
    const missingSyncDllMap = new Map(authoritativeHashes);
    missingSyncDllMap.delete('ScannerSyncCli.dll');
    assert.throws(
      () => runPreflightModel(missingSyncDllMap),
      /MODERN_FIXTURE_PREFLIGHT_FAILED.*ScannerSyncCli\.dll/
    );

    // Negative: Missing ScannerTimeCli.dll alone fails closed
    const missingTimeDllMap = new Map(authoritativeHashes);
    missingTimeDllMap.delete('ScannerTimeCli.dll');
    assert.throws(
      () => runPreflightModel(missingTimeDllMap),
      /MODERN_FIXTURE_PREFLIGHT_FAILED.*ScannerTimeCli\.dll/
    );

    // Negative: Tampered binary SHA-256 fails closed
    const tamperedSyncDllMap = new Map(authoritativeHashes);
    tamperedSyncDllMap.set('ScannerSyncCli.dll', {
      sizeBytes: authoritativeHashes.get('ScannerSyncCli.dll')!.sizeBytes,
      sha256: '0'.repeat(64),
    });
    assert.throws(
      () => runPreflightModel(tamperedSyncDllMap),
      /MODERN_FIXTURE_PREFLIGHT_FAILED.*SHA-256 mismatch.*ScannerSyncCli\.dll/
    );
  });

  await t.test('20. HOTFIX #24 MODULE 05 EXIT CODE ISOLATION, ARTIFACT PATH ALIGNMENT & WORKFLOW SIZE LIMIT FIX (CI #95-#98)', async () => {
    const ciYaml = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8');
    const releaseIdentityPs1 = fs.readFileSync(path.join(repoRoot, 'scripts', 'ReleaseIdentity.ps1'), 'utf8');
    const rollbackPs1 = fs.readFileSync(path.join(repoRoot, 'scripts', 'migration', 'Rollback_Sam_Att.ps1'), 'utf8');

    // 1. Confirm root-cause chain documented & guarded: Rollback_Sam_Att.ps1 calls Get-SamAttAppliedDatabaseMigrations (which runs cli-preflight.ts when Config/.env exists) BEFORE Assert-SamAttScannerTimeCliIntegrity
    assert.equal(
      releaseIdentityPs1.includes('cli-preflight.ts') &&
        releaseIdentityPs1.includes('& $nodeCmd.Source @preflightArgs') &&
        releaseIdentityPs1.includes('OFFLINE_SANDBOX_DISK_MIGRATIONS'),
      true,
      'ReleaseIdentity.ps1 Get-SamAttAppliedDatabaseMigrations must invoke cli-preflight.ts when Config/.env exists before falling back to OFFLINE_SANDBOX_DISK_MIGRATIONS'
    );
    const snapIntegrityIdx = rollbackPs1.indexOf('$verifiedSnapshot = Test-SnapshotIntegrityBeforeStop');
    const dbMigIdx = rollbackPs1.indexOf('$dbMigrationState = Get-SamAttAppliedDatabaseMigrations');
    const scannerIntegrityIdx = rollbackPs1.indexOf('Assert-SamAttScannerTimeCliIntegrity -RootDir $appSnapDir -FailureCode "ROLLBACK_SCANNER_ARTIFACT_TAMPERED"');
    assert.ok(
      snapIntegrityIdx > 0 && dbMigIdx > snapIntegrityIdx && scannerIntegrityIdx > dbMigIdx,
      'Rollback_Sam_Att.ps1 must invoke Get-SamAttAppliedDatabaseMigrations between Test-SnapshotIntegrityBeforeStop and Assert-SamAttScannerTimeCliIntegrity'
    );

    const bootstrapPs1 = fs.readFileSync(path.join(repoRoot, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');

    // 2. Confirm Invoke-Module05ExpectedNegativeAction, all 7 expected negative scenarios, exact aligned error reasons (CI #96), and M05-ST01..M05-ST10 exist in scripts/Build_Verify_Release_CI.ps1
    for (const marker of [
      'function Invoke-Module05ExpectedNegativeAction',
      'MODULE05_NEG_DIRTY_PRE_LASTEXITCODE',
      'MODULE05_NEG_UNEXPECTED_SUCCESS',
      'MODULE05_NEG_MISSING_EXCEPTION',
      'MODULE05_NEG_WRONG_ERROR_CODE',
      'MODULE05_NEG_WRONG_ERROR_REASON',
      'MODULE05_NEG_MISSING_DETAIL',
      'MODULE05_NEG_CLEANUP_FAILED',
      'MODULE05_NEG_UNEXPECTED_POST_INVOKE_EXIT',
      'MODULE05_SNAPSHOT_COPY_DIRTY_PRE_EXIT',
      '-ScenarioId "IncompleteFixturePreflight"',
      '-ExpectedErrorReason "Candidate fixture missing required scanner artifact \'ScannerSyncCli\\.dll\'"',
      '-ScenarioId "Test6a_MissingScannerSyncCliDllDisk"',
      '-ExpectedErrorReason "Required file \'ScannerReader/ScannerSyncCli\\.dll\' listed in manifest is missing"',
      '-ScenarioId "Test6b_MissingScannerSyncCliDllContract"',
      '-ExpectedErrorReason "Missing scanner artifact \'ScannerSyncCli\\.dll\' at \'"',
      '-ScenarioId "Test7_MissingScannerTimeCliDll"',
      '-ExpectedErrorReason "Missing scanner artifact \'ScannerTimeCli\\.dll\' at \'"',
      '-ScenarioId "Test8a_TamperedScannerTimeCliExe"',
      '-ExpectedErrorReason "File \'ScannerReader/ScannerTimeCli\\.exe\' failed SHA-256 verification"',
      '-ScenarioId "Test8b_TamperedScannerSyncCliDll"',
      '-ExpectedErrorReason "SHA-256 mismatch for \'ScannerSyncCli\\.dll\' in \'"',
      '-ScenarioId "Test9_MissingModernManifestNoDowngrade"',
      '-ExpectedErrorReason "Missing ScannerTimeCli\\.manifest\\.json in \'"',
      'M05_ST01_UnexpectedSuccess',
      'M05_ST02_WrongErrorCode',
      'M05_ST03_WrongErrorReason',
      'M05_ST04a_NativeNonZeroWithoutThrow',
      'M05_ST04b_DirtyPreLastExit',
      'M05_ST05_ProtectedResourceMutated',
      'M05_ST06_CleanupFailure',
      'M05-ST07 FAILED',
      'M05-ST08 FAILED',
      'M05_ST09_UnexpectedPostInvokeExitLeak',
      'M05-ST10 FAILED',
      'MODULE0405_UNEXPECTED_LASTEXITCODE: Unexpected non-zero LASTEXITCODE ($LASTEXITCODE) at completion boundary.',
    ]) {
      assert.equal(
        releaseCiSrc.includes(marker),
        true,
        `scripts/Build_Verify_Release_CI.ps1 must contain CI #95/#96/#100 Module 05 exit-code & error-reason marker: ${marker}`
      );
    }

    // Ensure outdated CI #96 mismatched reason for Test 9 is absent
    assert.equal(
      ciAndReleaseSrc.includes('Missing scanner artifact \'ScannerTimeCli\\.manifest\\.json\''),
      false,
      'Test 9 must not expect "Missing scanner artifact \'ScannerTimeCli.manifest.json\'" (actual production contract in BootstrapRuntime.ps1:421 is "Missing ScannerTimeCli.manifest.json in \'...\'")'
    );

    // Cross-verify every Module 05 expected error reason regex against actual production throw templates in BootstrapRuntime.ps1 and ReleaseIdentity.ps1
    assert.equal(
      bootstrapPs1.includes('throw "${FailureCode}: Missing ScannerTimeCli.manifest.json in \'$scannerReaderDir\'."'),
      true,
      'BootstrapRuntime.ps1:421 must throw "${FailureCode}: Missing ScannerTimeCli.manifest.json in \'$scannerReaderDir\'."'
    );
    assert.equal(
      bootstrapPs1.includes('throw "${FailureCode}: Missing scanner artifact \'$fileName\' at \'$artifactPath\'."'),
      true,
      'BootstrapRuntime.ps1:497 must throw "${FailureCode}: Missing scanner artifact \'$fileName\' at \'$artifactPath\'."'
    );
    assert.equal(
      bootstrapPs1.includes('throw "${FailureCode}: SHA-256 mismatch for \'$fileName\' in \'$scannerReaderDir\' (expected $expectedHash, got $actualHash)."'),
      true,
      'BootstrapRuntime.ps1:509 must throw "${FailureCode}: SHA-256 mismatch for \'$fileName\' in \'$scannerReaderDir\'..."'
    );
    assert.equal(
      releaseIdentityPs1.includes('throw "SNAPSHOT_FILE_MISSING: Required file \'$rel\' listed in manifest is missing from \'$canonicalAppSnapRoot\'."'),
      true,
      'ReleaseIdentity.ps1:509 must throw "SNAPSHOT_FILE_MISSING: Required file \'$rel\' listed in manifest is missing..."'
    );
    assert.equal(
      releaseIdentityPs1.includes('throw "SNAPSHOT_FILE_HASH_MISMATCH: File \'$rel\' failed SHA-256 verification (expected $expectedSha, got $actualSha)."'),
      true,
      'ReleaseIdentity.ps1:529 must throw "SNAPSHOT_FILE_HASH_MISMATCH: File \'$rel\' failed SHA-256 verification..."'
    );

    const contractMatrix: Array<{
      scenario: string;
      actualThrownMessage: string;
      expectedCode: string;
      expectedReasonRegex: RegExp;
    }> = [
      {
        scenario: 'IncompleteFixturePreflight',
        actualThrownMessage:
          "MODERN_FIXTURE_PREFLIGHT_FAILED: Modern scanner fixture preflight failed with 23 issue(s): Candidate fixture missing required scanner artifact 'ScannerSyncCli.dll'; Candidate fixture missing required scanner artifact 'FKAttend.dll'",
        expectedCode: 'MODERN_FIXTURE_PREFLIGHT_FAILED',
        expectedReasonRegex: /Candidate fixture missing required scanner artifact 'ScannerSyncCli\.dll'/,
      },
      {
        scenario: 'Test6a_MissingScannerSyncCliDllDisk',
        actualThrownMessage:
          "SNAPSHOT_FILE_MISSING: Required file 'ScannerReader/ScannerSyncCli.dll' listed in manifest is missing from 'C:\\Temp\\AppSnapshot'.",
        expectedCode: 'SNAPSHOT_FILE_MISSING',
        expectedReasonRegex: /Required file 'ScannerReader\/ScannerSyncCli\.dll' listed in manifest is missing/,
      },
      {
        scenario: 'Test6b_MissingScannerSyncCliDllContract',
        actualThrownMessage:
          "ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing scanner artifact 'ScannerSyncCli.dll' at 'C:\\Temp\\AppSnapshot\\ScannerReader\\ScannerSyncCli.dll'.",
        expectedCode: 'ROLLBACK_SCANNER_ARTIFACT_TAMPERED',
        expectedReasonRegex: /Missing scanner artifact 'ScannerSyncCli\.dll' at '/,
      },
      {
        scenario: 'Test7_MissingScannerTimeCliDll',
        actualThrownMessage:
          "ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing scanner artifact 'ScannerTimeCli.dll' at 'C:\\Temp\\AppSnapshot\\ScannerReader\\ScannerTimeCli.dll'.",
        expectedCode: 'ROLLBACK_SCANNER_ARTIFACT_TAMPERED',
        expectedReasonRegex: /Missing scanner artifact 'ScannerTimeCli\.dll' at '/,
      },
      {
        scenario: 'Test8a_TamperedScannerTimeCliExe',
        actualThrownMessage:
          "SNAPSHOT_FILE_HASH_MISMATCH: File 'ScannerReader/ScannerTimeCli.exe' failed SHA-256 verification (expected aaa, got bbb).",
        expectedCode: 'SNAPSHOT_FILE_HASH_MISMATCH',
        expectedReasonRegex: /File 'ScannerReader\/ScannerTimeCli\.exe' failed SHA-256 verification/,
      },
      {
        scenario: 'Test8b_TamperedScannerSyncCliDll',
        actualThrownMessage:
          "ROLLBACK_SCANNER_ARTIFACT_TAMPERED: SHA-256 mismatch for 'ScannerSyncCli.dll' in 'C:\\Temp\\AppSnapshot\\ScannerReader' (expected aaa, got bbb).",
        expectedCode: 'ROLLBACK_SCANNER_ARTIFACT_TAMPERED',
        expectedReasonRegex: /SHA-256 mismatch for 'ScannerSyncCli\.dll' in '/,
      },
      {
        scenario: 'Test9_MissingModernManifestNoDowngrade',
        actualThrownMessage:
          "ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing ScannerTimeCli.manifest.json in 'C:\\Temp\\AppSnapshot\\ScannerReader'.",
        expectedCode: 'ROLLBACK_SCANNER_ARTIFACT_TAMPERED',
        expectedReasonRegex: /Missing ScannerTimeCli\.manifest\.json in '/,
      },
    ];

    // 3. Deterministic Node-side model of Invoke-Module05ExpectedNegativeAction verifying all 7 negative rollback contracts + self-test cases (M05-ST01..M05-ST10)
    interface SimState {
      lastExitCode: number;
      preflightProbeExitCode: number | null;
      activeAppMutated: boolean;
      protectedResourcesMutated: boolean;
      cleanupFailed: boolean;
    }

    function simulateModule05NegativeIsolation(
      state: SimState,
      action: () => void,
      expectedErrorCode: string,
      expectedErrorReasonRegex: RegExp,
      allowedPostInvokeExitCodes: number[] = [0]
    ) {
      const preLastExit = state.lastExitCode;
      if (preLastExit !== 0) {
        throw new Error(`MODULE05_NEG_DIRTY_PRE_LASTEXITCODE: PreLastExit=${preLastExit}`);
      }
      let threw = false;
      let errMsg = '';
      try {
        action();
      } catch (err: any) {
        threw = true;
        errMsg = String(err?.message || err);
      }
      const childExit = state.lastExitCode;
      const postInvokeLastExit = childExit;

      if (!threw && childExit === 0) {
        throw new Error('MODULE05_NEG_UNEXPECTED_SUCCESS');
      }
      if (!threw) {
        throw new Error(`MODULE05_NEG_MISSING_EXCEPTION (ChildExit=${childExit})`);
      }
      if (!errMsg.includes(expectedErrorCode)) {
        throw new Error(`MODULE05_NEG_WRONG_ERROR_CODE: ${errMsg}`);
      }
      if (!expectedErrorReasonRegex.test(errMsg)) {
        throw new Error(`MODULE05_NEG_WRONG_ERROR_REASON: ${errMsg}`);
      }
      if (state.activeAppMutated) {
        throw new Error('MODULE05_ACTIVE_APP_MUTATED');
      }
      if (state.protectedResourcesMutated) {
        throw new Error('MODULE05_PROTECTED_ENV_MUTATED');
      }
      if (state.cleanupFailed) {
        throw new Error('MODULE05_NEG_CLEANUP_FAILED');
      }
      if (!allowedPostInvokeExitCodes.includes(postInvokeLastExit)) {
        throw new Error(`MODULE05_NEG_UNEXPECTED_POST_INVOKE_EXIT: got=${postInvokeLastExit}`);
      }
      state.lastExitCode = 0;
      return {
        threwException: threw,
        preLastExit,
        childExit,
        postInvokeLastExit,
        preflightProbeExitCode: state.preflightProbeExitCode,
        postAssertLastExit: state.lastExitCode,
      };
    }

    // Optional probe runs internally (PreflightProbeExitCode=1) and normalizes caller lastExitCode=0 in finally BEFORE terminating throw (Model A)
    for (const c of contractMatrix) {
      const usesOfflineProbe = ['Test6b_MissingScannerSyncCliDllContract', 'Test7_MissingScannerTimeCliDll', 'Test8b_TamperedScannerSyncCliDll', 'Test9_MissingModernManifestNoDowngrade'].includes(c.scenario);
      const s: SimState = { lastExitCode: 0, preflightProbeExitCode: null, activeAppMutated: false, protectedResourcesMutated: false, cleanupFailed: false };
      const tr = simulateModule05NegativeIsolation(
        s,
        () => {
          if (usesOfflineProbe) {
            try {
              s.lastExitCode = 1; // cli-preflight.ts native exit
              s.preflightProbeExitCode = 1;
            } finally {
              s.lastExitCode = 0; // Get-SamAttAppliedDatabaseMigrations finally normalization
            }
          }
          throw new Error(c.actualThrownMessage);
        },
        c.expectedCode,
        c.expectedReasonRegex
      );
      assert.equal(tr.threwException, true, `${c.scenario} must throw terminating exception`);
      assert.equal(tr.preLastExit, 0, `${c.scenario} preLastExit must be 0`);
      assert.equal(tr.postInvokeLastExit, 0, `${c.scenario} normalized caller postInvokeLastExit must be 0`);
      assert.equal(tr.preflightProbeExitCode, usesOfflineProbe ? 1 : null, `${c.scenario} internal preflightProbeExitCode must match execution path`);
      assert.equal(tr.postAssertLastExit, 0, `${c.scenario} postAssertLastExit must isolate to 0`);
    }

    // M05-ST01: Unexpected success rejected
    assert.throws(
      () =>
        simulateModule05NegativeIsolation(
          { lastExitCode: 0, preflightProbeExitCode: null, activeAppMutated: false, protectedResourcesMutated: false, cleanupFailed: false },
          () => {},
          'ROLLBACK_SCANNER_ARTIFACT_TAMPERED',
          /ScannerSyncCli\.dll/
        ),
      /MODULE05_NEG_UNEXPECTED_SUCCESS/
    );

    // M05-ST02: Wrong error code fails and preserves lastExitCode=1
    const s02: SimState = { lastExitCode: 0, preflightProbeExitCode: null, activeAppMutated: false, protectedResourcesMutated: false, cleanupFailed: false };
    assert.throws(
      () =>
        simulateModule05NegativeIsolation(
          s02,
          () => {
            s02.lastExitCode = 1;
            throw new Error("WRONG_CODE: Missing scanner artifact 'ScannerSyncCli.dll'");
          },
          'ROLLBACK_SCANNER_ARTIFACT_TAMPERED',
          /ScannerSyncCli\.dll/
        ),
      /MODULE05_NEG_WRONG_ERROR_CODE/
    );
    assert.equal(s02.lastExitCode, 1);

    // M05-ST03: Wrong error reason fails and preserves lastExitCode=1
    const s03: SimState = { lastExitCode: 0, preflightProbeExitCode: null, activeAppMutated: false, protectedResourcesMutated: false, cleanupFailed: false };
    assert.throws(
      () =>
        simulateModule05NegativeIsolation(
          s03,
          () => {
            s03.lastExitCode = 1;
            throw new Error("ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing scanner artifact 'Other.dll'");
          },
          'ROLLBACK_SCANNER_ARTIFACT_TAMPERED',
          /ScannerSyncCli\.dll/
        ),
      /MODULE05_NEG_WRONG_ERROR_REASON/
    );
    assert.equal(s03.lastExitCode, 1);

    // M05-ST04: Native command failure without expected exception fails closed
    const s04: SimState = { lastExitCode: 0, preflightProbeExitCode: null, activeAppMutated: false, protectedResourcesMutated: false, cleanupFailed: false };
    assert.throws(
      () =>
        simulateModule05NegativeIsolation(
          s04,
          () => {
            s04.lastExitCode = 1;
          },
          'ROLLBACK_SCANNER_ARTIFACT_TAMPERED',
          /ScannerSyncCli\.dll/
        ),
      /MODULE05_NEG_MISSING_EXCEPTION/
    );
    assert.equal(s04.lastExitCode, 1);

    // M05-ST05: Protected resource mutation fails closed and preserves lastExitCode=1
    const s05: SimState = { lastExitCode: 0, preflightProbeExitCode: null, activeAppMutated: false, protectedResourcesMutated: true, cleanupFailed: false };
    assert.throws(
      () =>
        simulateModule05NegativeIsolation(
          s05,
          () => {
            s05.lastExitCode = 1;
            throw new Error("ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing scanner artifact 'ScannerSyncCli.dll'");
          },
          'ROLLBACK_SCANNER_ARTIFACT_TAMPERED',
          /ScannerSyncCli\.dll/
        ),
      /MODULE05_PROTECTED_ENV_MUTATED/
    );
    assert.equal(s05.lastExitCode, 1);

    // M05-ST06: Cleanup failure fails closed and preserves lastExitCode=1
    const s06: SimState = { lastExitCode: 0, preflightProbeExitCode: null, activeAppMutated: false, protectedResourcesMutated: false, cleanupFailed: true };
    assert.throws(
      () =>
        simulateModule05NegativeIsolation(
          s06,
          () => {
            s06.lastExitCode = 1;
            throw new Error("ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing scanner artifact 'ScannerSyncCli.dll'");
          },
          'ROLLBACK_SCANNER_ARTIFACT_TAMPERED',
          /ScannerSyncCli\.dll/
        ),
      /MODULE05_NEG_CLEANUP_FAILED/
    );
    assert.equal(s06.lastExitCode, 1);

    // M05-ST09: Leaked PostInvokeLastExit=1 under @(0) contract fails closed and preserves lastExitCode=1
    const s09: SimState = { lastExitCode: 0, preflightProbeExitCode: null, activeAppMutated: false, protectedResourcesMutated: false, cleanupFailed: false };
    assert.throws(
      () =>
        simulateModule05NegativeIsolation(
          s09,
          () => {
            s09.lastExitCode = 1;
            throw new Error("ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing scanner artifact 'ScannerSyncCli.dll'");
          },
          'ROLLBACK_SCANNER_ARTIFACT_TAMPERED',
          /ScannerSyncCli\.dll/,
          [0]
        ),
      /MODULE05_NEG_UNEXPECTED_POST_INVOKE_EXIT/
    );
    assert.equal(s09.lastExitCode, 1);

    // 4. CI #97/#98 Artifact Path Alignment ($env:RUNNER_TEMP <-> ${{ runner.temp }}), Workflow Size Limit Fix & Actual JSON Schema Validation
    assert.equal(
      ciAndReleaseSrc.includes('$bundleRoot = Join-Path $env:TEMP "sam_att_ci_release_bundle"'),
      false,
      'Neither .github/workflows/ci.yml nor scripts/Build_Verify_Release_CI.ps1 may write release bundle to $env:TEMP (CI #97: $env:TEMP differs from ${{ runner.temp }} on GitHub Actions windows-latest)'
    );
    for (const bundleMarker of [
      '$bundleRoot = Join-Path $env:RUNNER_TEMP "sam_att_ci_release_bundle"',
      'RELEASE_BUNDLE_RUNNER_TEMP_MISSING',
      'RELEASE_BUNDLE_RUNNER_TEMP_MISMATCH',
      'RELEASE_BUNDLE_DIR_MISSING_AFTER_CLEANUP',
      'RELEASE_BUNDLE_UPLOAD_PATH_MISMATCH',
      'RELEASE_BUNDLE_ARTIFACT_MISSING',
      'RELEASE_BUNDLE_ARTIFACT_EMPTY',
      'RELEASE_BUNDLE_ZIP_SHA256_DRIFT',
      'RELEASE_BUNDLE_CHECKSUM_FILE_MISMATCH',
      'RELEASE_BUNDLE_PROVENANCE_MISMATCH',
      'RELEASE_BUNDLE_MANIFEST_INVALID',
    ]) {
      assert.equal(
        releaseCiSrc.includes(bundleMarker),
        true,
        `scripts/Build_Verify_Release_CI.ps1 must include CI #97/#98 release bundle artifact alignment & post-cleanup verification marker: ${bundleMarker}`
      );
    }

    // Verify .github/workflows/ci.yml invokes external scripts/Build_Verify_Release_CI.ps1 and passes GitHub context via env:
    for (const wfMarker of [
      'SAM_ATT_GHA_RUNNER_TEMP: ${{ runner.temp }}',
      'SAM_ATT_GHA_COMMIT_SHA: ${{ github.sha }}',
      '& .\\scripts\\Build_Verify_Release_CI.ps1 -WorkspaceRoot $PWD.Path -RunnerTempDir $env:SAM_ATT_GHA_RUNNER_TEMP -CommitSha $env:SAM_ATT_GHA_COMMIT_SHA',
      'path: ${{ runner.temp }}\\sam_att_ci_release_bundle\\*',
      'if-no-files-found: error',
      'retention-days: 30',
    ]) {
      assert.equal(
        ciYaml.includes(wfMarker),
        true,
        `.github/workflows/ci.yml must include CI #98 external script invocation & upload-artifact contract: ${wfMarker}`
      );
    }

    // Verify scripts/Build_Verify_Release_CI.ps1 has zero UTF-8 BOM, 100% 7-bit ASCII, top-level param(...) before executable statements, and zero unresolved ${{ ... }} syntax
    const releaseCiBuf = fs.readFileSync(releaseCiPath);
    assert.equal(
      releaseCiBuf.length >= 3 && releaseCiBuf[0] === 0xef && releaseCiBuf[1] === 0xbb && releaseCiBuf[2] === 0xbf,
      false,
      'scripts/Build_Verify_Release_CI.ps1 must not contain a UTF-8 BOM'
    );
    assert.equal(
      /[^\x00-\x7F]/.test(releaseCiSrc),
      false,
      'scripts/Build_Verify_Release_CI.ps1 must be 100% 7-bit ASCII'
    );
    assert.equal(
      releaseCiSrc.includes('${{'),
      false,
      'scripts/Build_Verify_Release_CI.ps1 must not contain unresolved GitHub Actions ${{ ... }} expression syntax'
    );
    const releaseCiStripped = releaseCiSrc
      .replace(/\r\n/g, '\n')
      .replace(/<#[\s\S]*?#>/g, '')
      .replace(/^\s*#.*$/gm, '')
      .trimStart();
    const beforeReleaseCiParam = (releaseCiStripped.split(/^\s*param\s*\(/m)[0] || '')
      .replace(/\[CmdletBinding\([^)]*\)\]/gi, '')
      .trim();
    assert.equal(
      beforeReleaseCiParam,
      '',
      'scripts/Build_Verify_Release_CI.ps1 must declare script-level param(...) strictly before executable statements'
    );

    // Verify post-cleanup JSON schema checks in scripts/Build_Verify_Release_CI.ps1 match actual generated schemas (no invented $finalManObj.files field)
    assert.equal(
      releaseCiSrc.includes('$finalManObj.files'),
      false,
      'scripts/Build_Verify_Release_CI.ps1 must NOT check non-existent $finalManObj.files on ScannerTimeCli.manifest.json'
    );
    assert.ok(
      releaseCiSrc.includes('$finalManObj.runtimeArtifacts') &&
        releaseCiSrc.includes('$finalManObj.nativeSdkDependencies') &&
        releaseCiSrc.includes('$finalManObj.buildProvenance.sourceCommitSha') &&
        releaseCiSrc.includes('$finalProvObj.releasePackageFileName') &&
        releaseCiSrc.includes('$finalProvObj.releasePackageSha256') &&
        releaseCiSrc.includes('$finalProvObj.sourceCommitSha') &&
        releaseCiSrc.includes('$finalProvObj.artifactFiles') &&
        releaseCiSrc.includes('$finalProvObj.nativeSdkFiles'),
      'scripts/Build_Verify_Release_CI.ps1 must validate ScannerTimeCli.manifest.json and build-provenance.json against their actual generated JSON schemas'
    );

    // 5. GitHub Actions-Aware Workflow Expression Length Validator (CI #98: max expression length 21,000 characters)
    function validateGitHubActionsWorkflowExpressionLimits(yamlText: string, wfName: string): {
      maxExpressionScalarLength: number;
      expressionScalars: Array<{ length: number; preview: string }>;
      violations: string[];
    } {
      const doc = YAML.parseDocument(yamlText);
      assert.equal(doc.errors.length, 0, `${wfName} must parse cleanly as YAML`);
      const expressionScalars: Array<{ length: number; preview: string }> = [];
      const violations: string[] = [];
      let maxExpressionScalarLength = 0;

      YAML.visit(doc, {
        Scalar(_key, node) {
          if (typeof node.value !== 'string') return;
          const strVal = node.value;
          if (!strVal.includes('${{')) return;
          const len = strVal.length;
          if (len > maxExpressionScalarLength) {
            maxExpressionScalarLength = len;
          }
          expressionScalars.push({
            length: len,
            preview: strVal.slice(0, 80).replace(/\r?\n/g, ' '),
          });
          if (len >= 21000) {
            violations.push(
              `${wfName}: YAML scalar containing '\${{ ... }}' has length ${len} >= GitHub Actions 21000 limit (preview: "${strVal.slice(0, 60).replace(/\r?\n/g, ' ')}...")`
            );
          }
        },
      });
      return { maxExpressionScalarLength, expressionScalars, violations };
    }

    const wfExprAudit = validateGitHubActionsWorkflowExpressionLimits(ciYaml, '.github/workflows/ci.yml');
    assert.deepEqual(
      wfExprAudit.violations,
      [],
      `GitHub Actions workflow expression length validator failed on .github/workflows/ci.yml: ${wfExprAudit.violations.join('; ')}`
    );
    assert.ok(
      wfExprAudit.maxExpressionScalarLength > 0 && wfExprAudit.maxExpressionScalarLength < 1000,
      `Expected every YAML scalar containing \${{ ... }} in .github/workflows/ci.yml to be < 1,000 chars (well below 21,000 limit), got max=${wfExprAudit.maxExpressionScalarLength}`
    );

    // Negative test: verify validator rejects a synthetic CI #98 workflow scalar > 21,000 chars containing ${{ runner.temp }}
    const syntheticCi98OversizedYaml = [
      'name: Oversized Expression Test',
      'on: [push]',
      'jobs:',
      '  build-and-test:',
      '    runs-on: windows-latest',
      '    steps:',
      '      - name: Oversized Run Block With Expression',
      '        shell: powershell',
      '        run: |',
      "          $ghaRunnerTemp = '${{ runner.temp }}'",
      `          # ${'A'.repeat(21500)}`,
    ].join('\n');
    const negExprAudit = validateGitHubActionsWorkflowExpressionLimits(
      syntheticCi98OversizedYaml,
      'synthetic_ci98.yml'
    );
    assert.equal(
      negExprAudit.violations.length,
      1,
      'GitHub Actions workflow validator must reject any YAML scalar >= 21,000 characters that contains ${{ ... }}'
    );
    assert.ok(negExprAudit.maxExpressionScalarLength >= 21000);
  });

  await t.test('21. HOTFIX #24 FINAL CONSOLIDATION (P0-01..P0-06): Extracted Release Artifact Parity Gate, PS 5.1 Array Safety, Binary/Lockfile Integrity & Docs Sync', () => {
    const releaseCiSrc = fs.readFileSync(
      path.resolve(repoRoot, 'scripts', 'Build_Verify_Release_CI.ps1'),
      'utf8'
    );
    const ciYaml = fs.readFileSync(ciYamlPath, 'utf8');

    // 1. Extracted Release Artifact Parity Gate exists in Build_Verify_Release_CI.ps1 with proper cleanup, isolated sandbox, and PS 5.1 [object[]] normalization
    for (const marker of [
      '$cleanParityApp = Join-Path $env:TEMP "sam_att_ci_clean_parity_$shortSha"',
      '[object[]]$parityPmPrefixArgs = @()',
      'FORBIDDEN_CI_ARTIFACT_IN_EXTRACTED_PARITY',
      'EXTRACTED_PARITY_NPM_CI_FAILED',
      'EXTRACTED_PARITY_TYPECHECK_FAILED',
      'EXTRACTED_PARITY_LINT_FAILED',
      'New-SamAttIsolatedTestSandbox -NodeExe $parityNodeRuntime.NodeExe -Prefix "sam_att_ci_extracted_parity_test"',
      'EXTRACTED_PARITY_TEST_FAILED',
      'EXTRACTED_PARITY_BUILD_FAILED',
      'EXTRACTED_PARITY_BUILD_INCOMPLETE',
    ]) {
      assert.equal(
        releaseCiSrc.includes(marker),
        true,
        `scripts/Build_Verify_Release_CI.ps1 missing Extracted Release Parity marker: ${marker}`
      );
    }
    assert.equal(
      /\$\w+\s*=\s*if\s*\([^\r\n]+\)\s*\{\s*(?:\r?\n\s*)?@\(/.test(releaseCiSrc),
      false,
      'scripts/Build_Verify_Release_CI.ps1 must not contain PS 5.1 inline conditional @() array unrolling'
    );

    // 2. Workflow still invokes Build_Verify_Release_CI.ps1 cleanly and preserves unsafe-skip-flag rejection + zero continue-on-error bypasses
    assert.ok(ciYaml.includes('scripts\\Build_Verify_Release_CI.ps1'));
    assert.ok(ciYaml.includes('"-SkipTests"'));
    assert.equal(/-SkipTests\b/i.test(releaseCiSrc), false);
    assert.equal(/continue-on-error:\s*true/i.test(ciYaml), false);

    // 3. Synchronized yaml@2.9.1 lockfile entry and immutable legacy ScannerSyncCli.exe SHA-256
    const lockJson = JSON.parse(fs.readFileSync(path.resolve(repoRoot, 'package-lock.json'), 'utf8'));
    assert.equal(lockJson.packages?.['node_modules/yaml']?.version, '2.9.1');
    const syncExeBuf = fs.readFileSync(path.resolve(repoRoot, 'ScannerReader', 'ScannerSyncCli.exe'));
    const syncExeSha = crypto.createHash('sha256').update(syncExeBuf).digest('hex').toLowerCase();
    assert.equal(
      syncExeSha,
      '40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2',
      'Legacy ScannerSyncCli.exe SHA-256 must remain byte-identical'
    );

    // 4. Consolidated documentation files stay synchronized with P0-01..P0-06 & honest NOT_RUN/NOT_VERIFIED boundaries
    const changelogSrc = fs.readFileSync(path.resolve(repoRoot, 'CHANGELOG.md'), 'utf8');
    const securityDocSrc = fs.readFileSync(path.resolve(repoRoot, 'docs', 'SECURITY.md'), 'utf8');
    for (const docText of [changelogSrc, securityDocSrc]) {
      assert.ok(docText.includes('P0-01') && docText.includes('P0-06'));
      assert.ok(docText.includes('NOT_RUN') || docText.includes('NOT_VERIFIED'));
    }
  });

  await t.test('22. HOTFIX #24 FINAL CONSOLIDATION (CI #100): Module 05 Native Exit Code Contract Alignment', () => {
    const releaseIdentitySrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'ReleaseIdentity.ps1'), 'utf8');
    const releaseCiSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'Build_Verify_Release_CI.ps1'), 'utf8');

    // 1. ReleaseIdentity.ps1 preserves native preflight exit code separately while normalizing caller LASTEXITCODE = 0 inside finally
    for (const relMarker of [
      '$preflightProbeExecuted = $true',
      '$preflightProbeExitCode = if (Test-Path -LiteralPath variable:\\LASTEXITCODE) { [int]$global:LASTEXITCODE } else { 0 }',
      'PreflightProbeExecuted  = $preflightProbeExecuted',
      'PreflightProbeExitCode  = $preflightProbeExitCode',
      '$global:LASTEXITCODE = 0',
      'PreflightProbeExecuted=$preflightProbeExecuted, PreflightProbeExitCode=$preflightProbeExitCode',
    ]) {
      assert.equal(
        releaseIdentitySrc.includes(relMarker),
        true,
        `scripts/ReleaseIdentity.ps1 must enforce CI #100 preflight exit capture + finally normalization: ${relMarker}`
      );
    }

    // 2. Zero obsolete CI #95 leaked-exit assumptions ($traceXX.PostInvokeLastExit -ne 1) remain anywhere in scripts/ or .github/
    for (const stalePattern of [
      '$trace6b.PostInvokeLastExit -ne 1',
      '$trace7.PostInvokeLastExit -ne 1',
      '$trace8b.PostInvokeLastExit -ne 1',
      '$trace9.PostInvokeLastExit -ne 1',
    ]) {
      assert.equal(
        ciAndReleaseSrc.includes(stalePattern),
        false,
        `Stale CI #95 leaked-exit assertion must be removed: ${stalePattern}`
      );
    }

    // 3. Test6b, Test7, Test8b, and Test9 enforce ThrewException + PostInvokeLastExit=0 + PostAssertLastExit=0 alongside direct probe & out-of-process child checks
    for (const contractMarker of [
      'OptionalOfflineDbProbeContract',
      'MandatoryDbProbeFailClosedContract',
      'Test9b_OutOfProcessChildRollbackExitNonZero',
      '$outProcRb.ExitCode -eq 0',
      '-not $trace6b.ThrewException -or $trace6b.PostInvokeLastExit -ne 0 -or $trace6b.PostAssertLastExit -ne 0',
      '-not $trace7.ThrewException -or $trace7.PostInvokeLastExit -ne 0 -or $trace7.PostAssertLastExit -ne 0',
      '-not $trace8b.ThrewException -or $trace8b.PostInvokeLastExit -ne 0 -or $trace8b.PostAssertLastExit -ne 0',
      '-not $trace9.ThrewException -or $trace9.PostInvokeLastExit -ne 0 -or $trace9.PostAssertLastExit -ne 0',
      'MODULE05_NEG_UNEXPECTED_POST_INVOKE_EXIT',
      'M05_ST09_UnexpectedPostInvokeExitLeak',
      'M05-ST10 FAILED',
    ]) {
      assert.equal(
        releaseCiSrc.includes(contractMarker),
        true,
        `scripts/Build_Verify_Release_CI.ps1 must contain CI #100 aligned Module 05 contract: ${contractMarker}`
      );
    }

    // 4. Modified PS1 scripts stay ASCII, zero UTF-8 BOM, zero inline conditional @() unrolling, zero exit 0 in finally/catch
    for (const relPs of ['scripts/ReleaseIdentity.ps1', 'scripts/Build_Verify_Release_CI.ps1']) {
      const rawBuf = fs.readFileSync(path.resolve(repoRoot, relPs));
      assert.equal(rawBuf.length >= 3 && rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf, false, `${relPs} must not have UTF-8 BOM`);
      const text = rawBuf.toString('utf8');
      assert.equal(/[^\x00-\x7F]/.test(text), false, `${relPs} must be 7-bit ASCII`);
      assert.equal(/\$\w+\s*=\s*if\s*\([^\r\n]+\)\s*\{\s*(?:\r?\n\s*)?@\(/.test(text), false, `${relPs} must not use inline conditional @() array`);
      assert.equal(/\b(?:finally|catch)\s*\{[^}]*\bexit\s+0\b/i.test(text), false, `${relPs} must not use exit 0 inside finally/catch`);
    }

    // 5. Consolidated documentation files reflect CI #100 alignment & honest verification boundaries
    const changelogSrc = fs.readFileSync(path.resolve(repoRoot, 'CHANGELOG.md'), 'utf8');
    const securityDocSrc = fs.readFileSync(path.resolve(repoRoot, 'docs', 'SECURITY.md'), 'utf8');
    for (const docText of [changelogSrc, securityDocSrc]) {
      assert.ok(docText.includes('CI #100'));
      assert.ok(docText.includes('Test6b') || docText.includes('Test 6b'));
      assert.ok(docText.includes('PreflightProbeExitCode'));
      assert.ok(docText.includes('NOT_RUN') || docText.includes('NOT_VERIFIED'));
    }
  });

  await t.test('23. HOTFIX #24.4 FINAL (CI #108): Early Windows PS 5.1 Sandbox Contract Precheck, Nested Ephemeral JWT Contract & Granular Safe Diagnostics', () => {
    const precheckPath = path.resolve(repoRoot, 'scripts', 'Test_Sandbox_Contract_Precheck_CI.ps1');
    const upgradeCiSrc = fs.readFileSync(
      path.resolve(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1'),
      'utf8'
    );
    assert.equal(fs.existsSync(precheckPath), true, 'Missing scripts/Test_Sandbox_Contract_Precheck_CI.ps1');

    // 1. Precheck script encoding, ParamBlock ordering, and PS 5.1 safety
    const precheckBuf = fs.readFileSync(precheckPath);
    assert.equal(
      precheckBuf.length >= 3 && precheckBuf[0] === 0xef && precheckBuf[1] === 0xbb && precheckBuf[2] === 0xbf,
      false,
      'scripts/Test_Sandbox_Contract_Precheck_CI.ps1 must have zero UTF-8 BOM'
    );
    const precheckSrc = precheckBuf.toString('utf8');
    assert.equal(/[^\x00-\x7F]/.test(precheckSrc), false, 'scripts/Test_Sandbox_Contract_Precheck_CI.ps1 must be 7-bit ASCII');
    assert.equal(
      /\$\w+\s*=\s*if\s*\([^\r\n]+\)\s*\{\s*(?:\r?\n\s*)?@\(/.test(precheckSrc),
      false,
      'scripts/Test_Sandbox_Contract_Precheck_CI.ps1 must not use inline conditional @() array'
    );
    assert.equal(
      /\b(?:finally|catch)\s*\{[^}]*\bexit\s+0\b/i.test(precheckSrc),
      false,
      'scripts/Test_Sandbox_Contract_Precheck_CI.ps1 must not use exit 0 inside finally/catch'
    );
    const precheckStripped = precheckSrc
      .replace(/\r\n/g, '\n')
      .replace(/<#[\s\S]*?#>/g, '')
      .replace(/^\s*#.*$/gm, '')
      .trimStart();
    const beforePrecheckParam = (precheckStripped.split(/^\s*param\s*\(/m)[0] || '')
      .replace(/\[CmdletBinding\([^)]*\)\]/gi, '')
      .trim();
    assert.equal(
      beforePrecheckParam,
      '',
      'scripts/Test_Sandbox_Contract_Precheck_CI.ps1 must declare script-level param(...) strictly before executable statements'
    );

    // 2. Workflow runs early Windows PS 5.1 sandbox precheck AFTER Node runtime check and BEFORE npm ci & full Upgrade Harness, and includes it in AST validation
    const nodeVerifyIdx = ciYaml.indexOf('Verify Exact Production Node.js Runtime (v26.13.1)');
    const precheckStepIdx = ciYaml.indexOf('Early Sandbox Contract Precheck — Windows PowerShell 5.1 Ephemeral JWT & Nested Env (WIN108)');
    const npmCiIdx = ciYaml.indexOf('run: npm ci');
    const harnessIdx = ciYaml.indexOf('Run Real Windows Production Upgrade Pipeline Regression Harness');
    const bundleIdx = ciYaml.indexOf('Package Authoritative CI Release Bundle');
    assert.ok(
      nodeVerifyIdx > 0 &&
        precheckStepIdx > nodeVerifyIdx &&
        npmCiIdx > precheckStepIdx &&
        harnessIdx > npmCiIdx &&
        bundleIdx > harnessIdx,
      '.github/workflows/ci.yml must run Early Sandbox Contract Precheck after Node.js v26.13.1 check and strictly before npm ci, full Upgrade Harness, and Release Bundle packaging'
    );
    assert.ok(
      ciYaml.includes('scripts\\Test_Sandbox_Contract_Precheck_CI.ps1') &&
        ciYaml.includes('WIN108_EARLY_SANDBOX_PRECHECK_FAILED') &&
        ciYaml.includes('"scripts\\Test_Sandbox_Contract_Precheck_CI.ps1"'),
      '.github/workflows/ci.yml must invoke scripts\\Test_Sandbox_Contract_Precheck_CI.ps1, fail closed on non-zero exit, and include it in PS 5.1 AST script validation'
    );

    // 3. Test_Windows_Upgrade_CI.ps1 has zero obsolete null-JWT assertions and keeps full WIN108 markers
    assert.equal(upgradeCiSrc.includes('$null -eq $env:JWT_SECRET'), false);
    assert.ok(upgradeCiSrc.includes('Assert-WinCiSandboxEphemeralJwt'));
    assert.ok(upgradeCiSrc.includes('Format-WinCiSafeEnvDiagnostic'));
    assert.ok(upgradeCiSrc.includes('[TEST9-SANDBOX] PASS 9a-1-nested'));
    assert.ok(upgradeCiSrc.includes('[TEST9-SANDBOX] PASS 9-final-cleanup'));

    // 4. Consolidated documentation sync for CI #108 with honest NOT_RUN Windows boundaries
    const changelogSrc = fs.readFileSync(path.resolve(repoRoot, 'CHANGELOG.md'), 'utf8');
    const securityDocSrc = fs.readFileSync(path.resolve(repoRoot, 'docs', 'SECURITY.md'), 'utf8');
    for (const docText of [changelogSrc, securityDocSrc]) {
      assert.ok(docText.includes('CI #108'));
      assert.ok(docText.includes('WIN108'));
      assert.ok(docText.includes('NOT_RUN'));
    }
  });

  await t.test('24. SAM-DEV V1.4 MASTER HOTFIX #01 & STRICT SOURCE TREE SIMPLIFICATION: Zero Case-Insensitive Path Collisions, Canonical Lowercase docs/ UTF-8/LF Policy & Pre/Post ScannerTimeCli Working Tree Integrity', () => {
    // 1. Recursive case-insensitive collision check across the entire repository (files and directories)
    const ignoredDirs = new Set(['node_modules', '.git', 'dist', '.vite', 'coverage']);
    const lowerMap = new Map<string, string>();
    const collisions: string[] = [];

    function walkRepoForCaseCollisions(absDir: string, relDir: string) {
      const entries = fs.readdirSync(absDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() && ignoredDirs.has(entry.name)) {
          continue;
        }
        const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
        const lowerKey = relPath.toLowerCase();
        const existing = lowerMap.get(lowerKey);
        if (existing && existing !== relPath) {
          collisions.push(`${existing} <-> ${relPath}`);
        } else {
          lowerMap.set(lowerKey, relPath);
        }
        if (entry.isDirectory()) {
          walkRepoForCaseCollisions(path.join(absDir, entry.name), relPath);
        }
      }
    }

    walkRepoForCaseCollisions(repoRoot, '');
    assert.deepEqual(
      collisions,
      [],
      `Repository must have ZERO case-insensitive file or directory path collisions for clean Windows NTFS checkout: ${collisions.join('; ')}`
    );

    // Explicitly ensure single canonical lowercase docs/ directory exists and duplicate legacy directories are removed
    const rootEntries = fs.readdirSync(repoRoot, { withFileTypes: true });
    const docsEntries = rootEntries.filter((entry) => entry.name.toLowerCase() === 'docs');
    assert.equal(docsEntries.length, 1, 'Expected exactly one docs/ directory at repository root');
    assert.equal(docsEntries[0].name, 'docs', 'Canonical documentation directory must be lowercase docs/');
    assert.equal(docsEntries[0].isDirectory(), true, 'docs must be a directory');
    for (const removedLegacyDir of ['BAT', 'PowerShell', 'Service']) {
      const duplicateEntries = rootEntries.filter((entry) => entry.name.toLowerCase() === removedLegacyDir.toLowerCase());
      assert.equal(duplicateEntries.length, 0, `Consolidated legacy directory ${removedLegacyDir}/ must not exist at root`);
    }

    // 2. Verify all 13 authoritative SAM-DEV V1.4 documentation files exist in docs/ with exact casing
    const docsFileEntries = new Map(
      fs
        .readdirSync(path.resolve(repoRoot, 'docs'), { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => [entry.name, entry])
    );
    const canonicalDocFiles = [
      'SAM-DEV-V1.4.md',
      'ARCHITECTURE.md',
      'INSTALLATION.md',
      'CONFIGURATION.md',
      'UPDATE.md',
      'BACKUP-RESTORE.md',
      'MIGRATION.md',
      'SECURITY.md',
      'TEST-REPORT.md',
      'IMPLEMENTATION-STATUS.md',
      'SCANNER_TIME_MANAGEMENT.md',
      'CLEANUP-REPORT.md',
      'api.openapi.yaml',
    ];
    for (const docName of canonicalDocFiles) {
      assert.equal(docsFileEntries.has(docName), true, `Canonical documentation file missing: docs/${docName}`);
      const fullPath = path.resolve(repoRoot, 'docs', docName);
      assert.ok(fs.statSync(fullPath).size > 0, `Canonical documentation file must be non-empty: docs/${docName}`);
    }

    // 3. Verify every file under docs/ is UTF-8 without BOM and LF-only (zero 0x0D CR bytes)
    const docsDir = path.resolve(repoRoot, 'docs');
    const docViolations: string[] = [];
    function verifyDocsEncoding(absDir: string, relPrefix: string) {
      for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
        const absPath = path.join(absDir, entry.name);
        const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          verifyDocsEncoding(absPath, relPath);
          continue;
        }
        const buf = fs.readFileSync(absPath);
        if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
          docViolations.push(`docs/${relPath}:UTF8_BOM`);
        }
        if (buf.includes(0x0d)) {
          docViolations.push(`docs/${relPath}:CR_BYTE_0x0D`);
        }
      }
    }
    verifyDocsEncoding(docsDir, '');
    assert.deepEqual(
      docViolations,
      [],
      `All files in docs/ must be UTF-8 (no BOM) with LF line endings: ${docViolations.join(', ')}`
    );

    // 4. Verify .gitattributes enforces /docs/** text eol=lf while preserving all ScannerReader/ScannerTimeCli -text rules
    const gitattributesSrc = fs.readFileSync(path.resolve(repoRoot, '.gitattributes'), 'utf8');
    assert.ok(
      /^\/docs\/\*\*\s+text\s+eol=lf$/m.test(gitattributesSrc),
      '.gitattributes must enforce `/docs/** text eol=lf` for deterministic Windows checkout'
    );
    for (const preservedRule of [
      '/ScannerReader/ScannerTimeCli.exe -text',
      '/ScannerReader/ScannerTimeCli.manifest.json -text',
      '/ScannerReader/ScannerSyncCli.exe -text',
      '/ScannerTimeCli/Program.cs -text',
    ]) {
      assert.ok(gitattributesSrc.includes(preservedRule), `.gitattributes must preserve ${preservedRule}`);
    }

    // 5. Verify .github/workflows/ci.yml enforces early clean checkout + case-collision check, pre-ScannerTimeCli clean tree check,
    //    and preserves post-ScannerTimeCli dirty tree verification without allowlisting Docs/ARCHITECTURE.md or masking via git reset/checkout
    const freshCiYaml = fs.readFileSync(ciYamlPath, 'utf8');
    for (const marker of [
      'Verify Git Working Tree Clean Checkout, Case-Insensitive Path Integrity & Docs UTF-8/LF Policy',
      'CASE_INSENSITIVE_PATH_COLLISION',
      'DIRTY_CHECKOUT_WORKING_TREE',
      'DOCS_ENCODING_OR_EOL_VIOLATION',
      'SCANNER_TIME_PRE_BUILD_DIRTY_WORKING_TREE',
      "$unexpectedDirtyGit = @(git status --porcelain | Where-Object { $_ -notmatch 'ScannerReader/ScannerTimeCli\\.' })",
    ]) {
      assert.ok(
        freshCiYaml.includes(marker),
        `.github/workflows/ci.yml missing working-tree integrity marker: ${marker}`
      );
    }
    assert.equal(
      freshCiYaml.includes('Docs/ARCHITECTURE.md'),
      false,
      '.github/workflows/ci.yml must never add Docs/ARCHITECTURE.md to an allowlist or bypass'
    );
    assert.equal(
      /\bgit\s+(?:reset\s+--hard|checkout\s+--)\b/i.test(freshCiYaml),
      false,
      '.github/workflows/ci.yml must never mask dirty working tree mutations via git reset or git checkout --'
    );
    assert.equal(
      /continue-on-error:\s*true/i.test(freshCiYaml),
      false,
      '.github/workflows/ci.yml must never contain continue-on-error: true'
    );
  });

  await t.test('25. SAM-DEV V1.4 MASTER HOTFIX #03: Complete Path Resolution, Layout Independence & Caller-to-Callee Contract Audit', () => {
    const canonicalScripts = [
      'scripts/Install.ps1',
      'scripts/Configure.ps1',
      'scripts/Manage.ps1',
      'scripts/Update.ps1',
      'scripts/Backup.ps1',
      'scripts/Restore.ps1',
      'scripts/Migrate.ps1',
      'scripts/HealthCheck.ps1',
      'scripts/Uninstall.ps1',
    ];
    const migrationScripts = [
      'scripts/migration/Update_Sam_Att.ps1',
      'scripts/migration/Deploy_Sam_Att.ps1',
      'scripts/migration/Backup_Sam_Att.ps1',
      'scripts/migration/Rollback_Sam_Att.ps1',
      'scripts/migration/Install_Sam_Att.ps1',
      'scripts/migration/Check_Sam_Att.ps1',
      'scripts/migration/Preflight_Sam_Att.ps1',
      'scripts/migration/HealthCheck_Sam_Att.ps1',
      'scripts/migration/Reconcile_BackupMetadata_Sam_Att.ps1',
    ];
    const helperScripts = [
      'scripts/RootResolver.ps1',
      'scripts/BootstrapRuntime.ps1',
      'scripts/LifecycleLock.ps1',
      'scripts/ReleaseIdentity.ps1',
      'scripts/UpdateWorker.ps1',
      'scripts/Register_UpdateWorker.ps1',
      'scripts/Build_SamDev_V14_Package_CI.ps1',
    ];

    // 1. All scripts exist, are 7-bit ASCII without BOM, and have zero invalid Invoke-SamAttRobocopyMirror parameters
    for (const relPath of [...canonicalScripts, ...migrationScripts, ...helperScripts]) {
      const fullPath = path.resolve(repoRoot, relPath);
      assert.equal(fs.existsSync(fullPath), true, `Missing required script: ${relPath}`);
      const buf = fs.readFileSync(fullPath);
      assert.equal(
        buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf,
        false,
        `${relPath} must not contain a UTF-8 BOM`
      );
      const src = buf.toString('utf8');
      assert.equal(/[^\x00-\x7F]/.test(src), false, `${relPath} must be strictly 7-bit ASCII`);
      assert.equal(
        /Invoke-SamAttRobocopyMirror[^\r\n]*-(TargetDir|RootExcludedDirs)\b/.test(src),
        false,
        `${relPath} must call Invoke-SamAttRobocopyMirror with -DestDir / -ExtraExcludeRootDirs (not -TargetDir / -RootExcludedDirs)`
      );
    }

    // 2. Helper modules remain single-source under scripts/ (never duplicated into scripts/migration/)
    for (const helperName of ['BootstrapRuntime.ps1', 'RootResolver.ps1', 'LifecycleLock.ps1', 'ReleaseIdentity.ps1']) {
      assert.equal(
        fs.existsSync(path.resolve(repoRoot, 'scripts', 'migration', helperName)),
        false,
        `Helper module ${helperName} must not be duplicated into scripts/migration/`
      );
    }

    // 3. RootResolver.ps1 & BootstrapRuntime.ps1 define Resolve-SamAttToolkitLayout, handle scripts/migration, and forbid implicit CWD fallback
    for (const resolverRel of ['scripts/RootResolver.ps1', 'scripts/BootstrapRuntime.ps1']) {
      const resolverSrc = fs.readFileSync(path.resolve(repoRoot, resolverRel), 'utf8');
      assert.ok(
        resolverSrc.includes('function Resolve-SamAttToolkitLayout'),
        `${resolverRel} must define Resolve-SamAttToolkitLayout`
      );
      assert.ok(
        resolverSrc.includes('APPLICATION_ROOT_UNRESOLVED'),
        `${resolverRel} must fail closed with APPLICATION_ROOT_UNRESOLVED instead of falling back to CWD`
      );
      assert.equal(
        resolverSrc.includes('[System.IO.Path]::GetFullPath(".")'),
        false,
        `${resolverRel} must not fall back implicitly to CWD`
      );
    }

    // 4. All migrated scripts properly detect scripts\migration -> scripts\ -> toolkitRoot with fail-closed $toolkitHasScriptsDir = $true
    for (const migRel of [
      'scripts/migration/Update_Sam_Att.ps1',
      'scripts/migration/Deploy_Sam_Att.ps1',
      'scripts/migration/Backup_Sam_Att.ps1',
      'scripts/migration/Rollback_Sam_Att.ps1',
      'scripts/migration/Install_Sam_Att.ps1',
      'scripts/migration/Check_Sam_Att.ps1',
      'scripts/migration/Reconcile_BackupMetadata_Sam_Att.ps1',
    ]) {
      const migSrc = fs.readFileSync(path.resolve(repoRoot, migRel), 'utf8');
      assert.ok(
        migSrc.includes('$callerLeaf -ieq "migration" -and $callerParentLeaf -ieq "scripts"') &&
          migSrc.includes('$toolkitHasScriptsDir = $true'),
        `${migRel} must resolve scripts\\migration cleanly and keep $toolkitHasScriptsDir = $true for fail-closed helper enforcement`
      );
    }

    // Specific regression checks on migrated scripts
    const updateSamAttSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/migration/Update_Sam_Att.ps1'), 'utf8');
    assert.ok(
      updateSamAttSrc.includes('$bootstrapHelper = Join-Path $scriptsDir "BootstrapRuntime.ps1"') &&
        updateSamAttSrc.includes('$updateEngineScript = Join-Path $scriptsDir "Update.ps1"') &&
        updateSamAttSrc.includes('$updateEngineScript = Join-Path $toolkitRoot "Update.ps1"'),
      'scripts/migration/Update_Sam_Att.ps1 must resolve BootstrapRuntime.ps1 from $scriptsDir and Update.ps1 across both scripts/ and extracted root layouts'
    );

    const installSamAttSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/migration/Install_Sam_Att.ps1'), 'utf8');
    assert.equal(
      installSamAttSrc.includes('$sourceRoot = $PSScriptRoot'),
      false,
      'scripts/migration/Install_Sam_Att.ps1 must set $sourceRoot = $toolkitRoot (never $PSScriptRoot inside scripts/migration)'
    );
    assert.ok(installSamAttSrc.includes('$sourceRoot = $toolkitRoot'));

    const preflightSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/migration/Preflight_Sam_Att.ps1'), 'utf8');
    assert.equal(
      preflightSrc.includes('Join-Path $PSScriptRoot "ScannerReader"'),
      false,
      'scripts/migration/Preflight_Sam_Att.ps1 must resolve ScannerReader from toolkitRoot, not scripts/migration'
    );

    // 5. All canonical scripts enforce fail-closed helper checks and HealthCheck.ps1 supports -Offline + checks ApplicationRoot existence
    for (const canonRel of canonicalScripts.filter((p) => p !== 'scripts/Update.ps1')) {
      const canonSrc = fs.readFileSync(path.resolve(repoRoot, canonRel), 'utf8');
      assert.ok(
        canonSrc.includes('if (-not (Test-Path -LiteralPath $bootstrapPath -PathType Leaf))') &&
          canonSrc.includes('if (-not (Test-Path -LiteralPath $rootResolverPath -PathType Leaf))'),
        `${canonRel} must fail closed when BootstrapRuntime.ps1 or RootResolver.ps1 is missing`
      );
    }
    const healthV14Src = fs.readFileSync(path.resolve(repoRoot, 'scripts/HealthCheck.ps1'), 'utf8');
    assert.ok(
      healthV14Src.includes('[switch]$Offline') &&
        healthV14Src.includes('$appRootExists = Test-Path -LiteralPath $paths.ApplicationRoot -PathType Container'),
      'scripts/HealthCheck.ps1 must declare -Offline and fail closed when ApplicationRoot does not exist'
    );

    // 6. Caller-to-callee parameter contracts in .github/workflows/ci.yml and scripts/Build_SamDev_V14_Package_CI.ps1
    const freshCiYaml = fs.readFileSync(ciYamlPath, 'utf8');
    assert.equal(
      freshCiYaml.includes('"-Scope", "Config"'),
      false,
      '.github/workflows/ci.yml must not pass unsupported -Scope Config to scripts/Backup.ps1'
    );
    assert.equal(
      freshCiYaml.includes('"-Mode", "Audit"'),
      false,
      '.github/workflows/ci.yml must not pass unsupported -Mode Audit to scripts/Migrate.ps1'
    );
    assert.ok(
      freshCiYaml.includes('"-BackupType", "Application"') &&
        freshCiYaml.includes('"-Mode", "DiscoverLegacy"') &&
        freshCiYaml.includes('-WorkingDirectory $env:TEMP'),
      '.github/workflows/ci.yml must invoke Backup.ps1/Migrate.ps1 with valid parameters and verify arbitrary-CWD execution'
    );

    const pkgCiSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Build_SamDev_V14_Package_CI.ps1'), 'utf8');
    assert.equal(
      pkgCiSrc.includes('-Mode FreshInstall') || pkgCiSrc.includes('-DbPassword') || pkgCiSrc.includes('-Type Full'),
      false,
      'scripts/Build_SamDev_V14_Package_CI.ps1 must not pass unsupported -Mode/-DbPassword/-Type parameters to Install.ps1 or Backup.ps1'
    );
    assert.ok(
      pkgCiSrc.includes('-InstallMode Fresh') &&
        pkgCiSrc.includes('-BackupType Full') &&
        pkgCiSrc.includes('SAMDEV_V14_PKG_MIGRATION_UPDATE_DRYRUN_FAILED'),
      'scripts/Build_SamDev_V14_Package_CI.ps1 must invoke Install.ps1/Backup.ps1 with valid parameters and verify extracted package DryRun execution'
    );
  });

  await t.test('26. SAM-DEV V1.4 MASTER HOTFIX #04: Every CI PowerShell step invoking BootstrapRuntime.ps1 functions loads it within the same step session', () => {
    const parsedCi = YAML.parse(fs.readFileSync(ciYamlPath, 'utf8')) as {
      jobs?: Record<string, { steps?: Array<{ name?: string; shell?: string; run?: string }> }>;
    };
    const jobs = parsedCi?.jobs ?? {};
    const bootstrapFnRegex = /\b(Invoke-SamAttNativeCommand|Test-SamAttPowerShellParameterContracts|Assert-SamAttStateDirectoryResultContract|Initialize-SamAttScannerStateDirectory)\b/;

    let auditedSteps = 0;
    let readinessStepVerified = false;

    for (const [jobId, job] of Object.entries(jobs)) {
      for (const step of job.steps ?? []) {
        if (!step.run || (step.shell && !step.shell.toLowerCase().includes('powershell'))) {
          continue;
        }
        const runBody = step.run;
        const callMatch = bootstrapFnRegex.exec(runBody);
        if (!callMatch) {
          continue;
        }
        auditedSteps += 1;

        // Find dot-source of BootstrapRuntime.ps1 in this same step session
        const dotSourcePatterns = [
          /\.\s+\.\\scripts\\BootstrapRuntime\.ps1\b/,
          /\.\s+\$[A-Za-z_][A-Za-z0-9_]*Boot[A-Za-z0-9_]*\b/,
        ];
        const hasBootstrapPath = runBody.includes('BootstrapRuntime.ps1');
        const dotSourceIdx = dotSourcePatterns
          .map((re) => runBody.search(re))
          .filter((idx) => idx >= 0)
          .sort((a, b) => a - b)[0];

        assert.ok(
          hasBootstrapPath && dotSourceIdx !== undefined && dotSourceIdx >= 0,
          `Workflow job '${jobId}' step '${step.name ?? '(unnamed)'}' invokes '${callMatch[1]}' without dot-sourcing scripts\\BootstrapRuntime.ps1 in the same PowerShell session`
        );
        assert.ok(
          dotSourceIdx < callMatch.index,
          `Workflow job '${jobId}' step '${step.name ?? '(unnamed)'}' invokes '${callMatch[1]}' (offset ${callMatch.index}) before dot-sourcing scripts\\BootstrapRuntime.ps1 (offset ${dotSourceIdx})`
        );

        // Specifically verify Step 16 (Windows PowerShell 5.1 Readiness & SAM-DEV V1.4 DryRun) canonical confinement + fail-closed function check
        if ((step.name ?? '').includes('Validate Windows PowerShell 5.1 AST Parsing')) {
          readinessStepVerified = true;
          const idxStartsWith = runBody.indexOf('$step16BootstrapPath.StartsWith($step16RepoPrefix');
          const idxLeafCheck = runBody.indexOf('Test-Path -LiteralPath $step16BootstrapPath -PathType Leaf');
          const idxReparseCheck = runBody.indexOf('[System.IO.FileAttributes]::ReparsePoint');
          const idxDotSource = runBody.indexOf('. $step16BootstrapPath');
          const idxGetCommand = runBody.indexOf(
            'Get-Command -Name "Invoke-SamAttNativeCommand" -CommandType Function -ErrorAction SilentlyContinue'
          );
          const idxV14Loop = runBody.indexOf('$v14Res = Invoke-SamAttNativeCommand');
          const idxCwdLoop = runBody.indexOf('$cwdRes = Invoke-SamAttNativeCommand');

          assert.ok(idxStartsWith >= 0, 'Step 16 must enforce canonical repository-root containment for BootstrapRuntime.ps1');
          assert.ok(idxLeafCheck > idxStartsWith, 'Step 16 must verify BootstrapRuntime.ps1 exists as a file');
          assert.ok(idxReparseCheck >= 0, 'Step 16 must reject reparse-point/symlink bootstrap targets');
          assert.ok(idxDotSource > idxLeafCheck, 'Step 16 must dot-source $step16BootstrapPath after path validation');
          assert.ok(
            idxGetCommand > idxDotSource,
            'Step 16 must fail closed using Get-Command -CommandType Function immediately after dot-sourcing'
          );
          assert.ok(
            idxV14Loop > idxGetCommand && idxCwdLoop > idxV14Loop,
            'Step 16 must load and assert Invoke-SamAttNativeCommand before both the V1.4 DryRun loop and arbitrary-CWD DryRun loop'
          );
        }
      }
    }

    assert.ok(auditedSteps >= 3, `Expected at least 3 CI steps invoking BootstrapRuntime.ps1 functions, found ${auditedSteps}`);
    assert.ok(readinessStepVerified, 'Step 16 (Validate Windows PowerShell 5.1 AST Parsing...) must be present and verified');
  });

  await t.test('27. SAM-DEV V1.4 MASTER HOTFIX #05: Context-aware Config template allowlist across copy chain without weakening production isolation', () => {
    const bootstrapSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/BootstrapRuntime.ps1'), 'utf8');
    const stageSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Stage_Build_Sam_Att.ps1'), 'utf8');
    const upgradeCiSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Test_Windows_Upgrade_CI.ps1'), 'utf8');
    const buildVerifySrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Build_Verify_Release_CI.ps1'), 'utf8');
    const buildV14Src = fs.readFileSync(path.resolve(repoRoot, 'scripts/Build_SamDev_V14_Package_CI.ps1'), 'utf8');
    const deploySrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/migration/Deploy_Sam_Att.ps1'), 'utf8');
    const backupSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/migration/Backup_Sam_Att.ps1'), 'utf8');
    const rollbackSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/migration/Rollback_Sam_Att.ps1'), 'utf8');

    // 1. BootstrapRuntime.ps1 keeps root Config excluded unconditionally and adds explicit opt-in allowlist helpers
    for (const marker of [
      'function Get-SamAttApprovedConfigTemplateFiles',
      'function Test-SamAttApprovedConfigTemplateContentSafe',
      'function Copy-SamAttApprovedConfigTemplates',
      'function Assert-SamAttApprovedConfigTemplatesComplete',
      '[switch]$IncludeApprovedConfigTemplates',
      '[switch]$RequireApprovedConfigTemplates',
      '"Config/application.config.example.json"',
      '"Config/winsw-sam-att.template.xml"',
      'FORBIDDEN_CONFIG_FILE_IN_STAGING',
    ]) {
      assert.ok(bootstrapSrc.includes(marker), `scripts/BootstrapRuntime.ps1 missing required HF05 contract marker: ${marker}`);
    }
    assert.ok(
      bootstrapSrc.includes('@(".git", ".github", "Config", "Certs", "Logs", "logs", "Tools", "tests")'),
      'scripts/BootstrapRuntime.ps1 must keep root Config unconditionally excluded from Robocopy /XD'
    );

    // 2. Source-to-staging and release packaging boundaries opt into allowlisted Config templates
    assert.ok(
      stageSrc.includes('-IncludeApprovedConfigTemplates') &&
        stageSrc.includes('Assert-SamAttApprovedConfigTemplatesComplete -RootDir $stagedAppDir -ForbidExtraConfigFiles'),
      'scripts/Stage_Build_Sam_Att.ps1 must opt into allowlisted Config templates and fail closed on missing/extra Config files'
    );
    assert.ok(
      upgradeCiSrc.includes('-DestDir $cleanToolkitDir -Mirror -ExcludeNodeModules -IncludeApprovedConfigTemplates -RequireApprovedConfigTemplates') &&
        upgradeCiSrc.includes('Test1b:TamperedSecretTemplate') &&
        upgradeCiSrc.includes('Test7d0:TamperedStagedConfigTemplate'),
      'scripts/Test_Windows_Upgrade_CI.ps1 must preserve templates into CleanToolkit and verify template regression matrix'
    );
    assert.ok(
      buildVerifySrc.includes('-DestDir $stageBundleApp -Mirror -ExcludeNodeModules -IncludeApprovedConfigTemplates -RequireApprovedConfigTemplates') &&
        buildVerifySrc.includes('-DestDir $cleanParityApp -Mirror -ExcludeNodeModules -IncludeApprovedConfigTemplates -RequireApprovedConfigTemplates') &&
        buildVerifySrc.includes('EXTRACTED_PACKAGE_CONFIG_TEMPLATE_MISSING'),
      'scripts/Build_Verify_Release_CI.ps1 (Step 18) must preserve and verify allowlisted Config templates in bundle, clean extract, and parity app'
    );

    // 3. Step 19 (Build_SamDev_V14_Package_CI.ps1) must NOT recursively copy Config/ and must use Copy-SamAttApprovedConfigTemplates
    const copyItemsBlockMatch = buildV14Src.match(/\$copyItems\s*=\s*@\([\s\S]*?\)/);
    assert.ok(copyItemsBlockMatch, 'scripts/Build_SamDev_V14_Package_CI.ps1 must define $copyItems');
    assert.equal(
      copyItemsBlockMatch[0].includes('"Config"'),
      false,
      'scripts/Build_SamDev_V14_Package_CI.ps1 must NOT recursively copy Config/ in $copyItems'
    );
    assert.ok(
      buildV14Src.includes('Copy-SamAttApprovedConfigTemplates -SourceDir $resolvedWorkspace -DestDir $stageDir -RequireAll') &&
        buildV14Src.includes('Assert-SamAttApprovedConfigTemplatesComplete -RootDir $verifyExtractDir -ForbidExtraConfigFiles') &&
        buildV14Src.includes('SAMDEV_V14_POLICY_AUTOUPDATE_FORBIDDEN'),
      'scripts/Build_SamDev_V14_Package_CI.ps1 must copy Config templates strictly via allowlist and verify clean extraction + autoUpdate=false'
    );

    // 4. Production activation, application-only backup, and application-only rollback must NEVER opt into copying Config templates over production
    for (const [label, src] of [
      ['scripts/migration/Deploy_Sam_Att.ps1', deploySrc],
      ['scripts/migration/Backup_Sam_Att.ps1', backupSrc],
      ['scripts/migration/Rollback_Sam_Att.ps1', rollbackSrc],
    ] as const) {
      assert.equal(
        src.includes('-IncludeApprovedConfigTemplates'),
        false,
        `${label} must NEVER pass -IncludeApprovedConfigTemplates when mirroring production AppDir`
      );
    }
  });

  await t.test('28. SAM-DEV V1.4 MASTER HOTFIX #06: PowerShell 5.1 XML adapter collision fix, DTD prohibition, strict boolean autoUpdate & PS/TS validator parity', () => {
    const bootstrapSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/BootstrapRuntime.ps1'), 'utf8');
    const buildV14Src = fs.readFileSync(path.resolve(repoRoot, 'scripts/Build_SamDev_V14_Package_CI.ps1'), 'utf8');
    const upgradeCiSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Test_Windows_Upgrade_CI.ps1'), 'utf8');
    const isolatedStagingSrc = fs.readFileSync(
      path.resolve(repoRoot, 'backend/src/modules/deployment/isolatedStaging.ts'),
      'utf8'
    );
    const winswTemplateSrc = fs.readFileSync(
      path.resolve(repoRoot, 'Config/winsw-sam-att.template.xml'),
      'utf8'
    );

    // 1. Repository WinSW template keeps valid <service> root and <name> child element intact
    assert.ok(
      winswTemplateSrc.includes('<service>') && winswTemplateSrc.includes('<name>Sam_Att V2 Standalone</name>'),
      'Config/winsw-sam-att.template.xml must preserve its valid <service> root and <name> child element'
    );

    // 2. BootstrapRuntime.ps1 must never use PowerShell XML Property Adapter ($xmlDoc.DocumentElement.Name) or bare [xml]$rawText inside template validator
    const fnStart = bootstrapSrc.indexOf('function Test-SamAttApprovedConfigTemplateContentSafe');
    const fnEnd = bootstrapSrc.indexOf('function Copy-SamAttApprovedConfigTemplates', fnStart);
    assert.ok(fnStart >= 0 && fnEnd > fnStart, 'Could not locate Test-SamAttApprovedConfigTemplateContentSafe in BootstrapRuntime.ps1');
    const validatorFnSrc = bootstrapSrc.slice(fnStart, fnEnd);

    assert.equal(
      validatorFnSrc.includes('DocumentElement.Name'),
      false,
      'Test-SamAttApprovedConfigTemplateContentSafe must NOT read DocumentElement.Name (collides with child <name> via PS XML Property Adapter)'
    );
    assert.equal(
      validatorFnSrc.includes('[xml]$rawText'),
      false,
      'Test-SamAttApprovedConfigTemplateContentSafe must NOT use bare [xml]$rawText without secure XmlReaderSettings'
    );
    for (const marker of [
      'New-Object System.Xml.XmlReaderSettings',
      '[System.Xml.DtdProcessing]::Prohibit',
      '$xmlSettings.XmlResolver = $null',
      '$xmlDoc.XmlResolver = $null',
      '$rootEl.psbase.LocalName',
      '$rootEl.psbase.Name',
      '$rootEl.psbase.NamespaceURI',
      '$currNode.psbase.ChildNodes',
      '$currNode.psbase.Attributes',
      '-not ($autoUpdateProp.Value -is [bool])',
      '-not ($archProp.Value -is [string])',
    ]) {
      assert.ok(
        validatorFnSrc.includes(marker),
        `Test-SamAttApprovedConfigTemplateContentSafe missing required HF06 security/parity marker: ${marker}`
      );
    }

    // 3. Build_SamDev_V14_Package_CI.ps1 enforces strict boolean autoUpdate=false
    assert.ok(
      buildV14Src.includes('-not ($stagedAutoUpdateProp.Value -is [bool])'),
      'scripts/Build_SamDev_V14_Package_CI.ps1 must enforce strict [bool] check on approved-releases.json autoUpdate'
    );

    // 4. TypeScript validator enforces full XML well-formedness, DTD/namespace/entity rejection, and strict boolean autoUpdate parity
    for (const tsMarker of [
      'function validateSafeWinSwXmlTemplate',
      'function assertNoForbiddenJsonCredentials',
      "typeof autoUpdateVal !== 'boolean' || autoUpdateVal !== false",
      "typeof parsed.architectureStandard !== 'string' || parsed.architectureStandard !== 'SAM-DEV V1.4'",
      'DOCTYPE|ENTITY|ELEMENT|ATTLIST|NOTATION',
    ]) {
      assert.ok(
        isolatedStagingSrc.includes(tsMarker),
        `backend/src/modules/deployment/isolatedStaging.ts missing required HF06 parity marker: ${tsMarker}`
      );
    }

    // 5. Test_Windows_Upgrade_CI.ps1 executes live PS 5.1 positive and negative XML/JSON template validator matrix
    for (const ciMarker of [
      'HF06_POS_REPO_XML',
      'HF06_POS_MIN_XML',
      'DtdExternalEntity',
      'UnexpectedRootNamespace',
      'AutoUpdateNumericZero',
      'AutoUpdateStringFalse',
      'EmbeddedUnicodeEscapedPassword',
    ]) {
      assert.ok(
        upgradeCiSrc.includes(ciMarker),
        `scripts/Test_Windows_Upgrade_CI.ps1 missing live PS 5.1 HF06 regression test marker: ${ciMarker}`
      );
    }
  });

  await t.test('29) MASTER HOTFIX #07: Self-contained runtime packaging, live lifecycle engines, streamed SQL restore, Master Migration Engine, and Windows CI wiring', () => {
    const buildV14Src = fs.readFileSync(path.resolve(repoRoot, 'scripts/Build_SamDev_V14_Package_CI.ps1'), 'utf8');
    const rootResSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/RootResolver.ps1'), 'utf8');
    const installSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Install.ps1'), 'utf8');
    const migrateSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Migrate.ps1'), 'utf8');
    const restoreSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Restore.ps1'), 'utf8');
    const backupSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Backup.ps1'), 'utf8');
    const masterSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Master_Migrate_SamAtt.ps1'), 'utf8');
    const liveCiSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Test_Live_Lifecycle_CI.ps1'), 'utf8');
    const ciYmlSrc = fs.readFileSync(path.resolve(repoRoot, '.github/workflows/ci.yml'), 'utf8');
    const routesSrc = fs.readFileSync(path.resolve(repoRoot, 'backend/src/modules/settings/routes.ts'), 'utf8');

    for (const marker of [
      'sam-att-v2-standalone-samdev-v1.4-windows-selfcontained.zip',
      'runtime-manifest.json',
      'dependency-manifest.json',
      'build-provenance.json',
      'SHASUMS256.txt',
      'npm ci --omit=dev',
      'Service\\WinSW',
      'OFFLINE_PRIVATE_BOOT_OK',
    ]) {
      assert.ok(buildV14Src.includes(marker), `Build_SamDev_V14_Package_CI.ps1 missing HF07 marker: ${marker}`);
    }

    for (const fnName of [
      'function Get-SamAttRuntimeConstants',
      'function Test-SamAttPathOverlap',
      'function Assert-SamAttZipEntriesSafe',
      'function Set-SamAttScopedSecurityAcls',
      'function Set-SamAttWinSWServiceFiles',
      'PRIVATE_RUNTIME_HASH_MISMATCH',
    ]) {
      assert.ok(rootResSrc.includes(fnName), `RootResolver.ps1 missing HF07 helper: ${fnName}`);
    }

    assert.ok(installSrc.includes('-ConfirmMigration:$ConfirmMigration'), 'Install.ps1 must forward -ConfirmMigration to Migrate.ps1');
    assert.ok(installSrc.includes('HTTPS_PORT_IN_USE'), 'Install.ps1 must fail closed on occupied HTTPS port');
    assert.ok(
      installSrc.includes('-Executable $winswInfo.WinSWExePath -Arguments @("install")'),
      'Install.ps1 must register real WinSW Windows Service via Invoke-SamAttNativeCommand'
    );

    assert.ok(migrateSrc.includes('MIGRATION_NESTED_PATH_FORBIDDEN'), 'Migrate.ps1 must reject nested overlapping paths');
    assert.ok(migrateSrc.includes('IN_PLACE_PROTECTED_STAGING'), 'Migrate.ps1 must use protected staging for in-place migration');
    assert.ok(migrateSrc.includes('ROLLBACK_BLOCKED_DB_INCOMPATIBLE'), 'Migrate.ps1 must check DB schema compatibility before rollback');

    assert.equal(restoreSrc.includes('-e $sqlContent'), false, 'Restore.ps1 must NOT pass SQL file content via -e command-line argument');
    assert.ok(restoreSrc.includes('RedirectStandardInput = $true'), 'Restore.ps1 must stream SQL files via StandardInput');
    assert.ok(restoreSrc.includes('ISOLATED_RECOVERY_PROD_DB_FORBIDDEN'), 'Restore.ps1 must block production DB in IsolatedRecoveryTest');
    assert.ok(restoreSrc.includes('UNSAFE_SQL_DATABASE_SWITCH_BLOCKED'), 'Restore.ps1 must block USE/CREATE/DROP DATABASE in isolated recovery');
    assert.ok(restoreSrc.includes('RESTORE_ARTIFACT_MISSING'), 'Restore.ps1 must fail closed when requested restore artifact is missing');

    assert.ok(backupSrc.includes('$ProtectSnapshot') && backupSrc.includes('.protected'), 'Backup.ps1 must protect pinned snapshots from retention cleanup');

    assert.ok(masterSrc.includes('APPROVAL_GATE') && masterSrc.includes('MANUAL_REQUIRED'), 'Master_Migrate_SamAtt.ps1 must enforce approval gate and honest MANUAL_REQUIRED status');
    assert.ok(liveCiSrc.includes('LIVE-01') && liveCiSrc.includes('NEG-16'), 'Test_Live_Lifecycle_CI.ps1 must contain live and negative test suites');
    assert.ok(ciYmlSrc.includes('scripts\\Master_Migrate_SamAtt.ps1'), 'ci.yml must AST-check scripts\\Master_Migrate_SamAtt.ps1');
    assert.ok(ciYmlSrc.includes('scripts\\Test_Live_Lifecycle_CI.ps1'), 'ci.yml must AST-check and execute scripts\\Test_Live_Lifecycle_CI.ps1');

    assert.ok(routesSrc.includes("'/management/packages/upload-stream'"), 'settings/routes.ts must expose POST /management/packages/upload-stream');
    assert.ok(routesSrc.includes("'/management/releases/promote'"), 'settings/routes.ts must expose POST /management/releases/promote');
  });

  await t.test('30) HOTFIX #07.1: Pre-package source-tree DryRun uses explicit -AllowLegacySystemRuntime while strict private runtime contract stays enforced', () => {
    const ciYmlSrc = fs.readFileSync(path.resolve(repoRoot, '.github/workflows/ci.yml'), 'utf8');
    const installSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Install.ps1'), 'utf8');
    const buildV14Src = fs.readFileSync(path.resolve(repoRoot, 'scripts/Build_SamDev_V14_Package_CI.ps1'), 'utf8');
    const liveCiSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Test_Live_Lifecycle_CI.ps1'), 'utf8');

    // 1. Step 16 pre-package source-tree DryRun calls to Install.ps1 must pass -AllowLegacySystemRuntime explicitly
    const step16InstallMatches = ciYmlSrc.match(/Script\s*=\s*"scripts\\Install\.ps1";\s*Args\s*=\s*@\([^\n]+\)/g) || [];
    assert.equal(step16InstallMatches.length, 2, 'ci.yml Step 16 must have exactly 2 source-tree Install.ps1 DryRun calls (repo CWD & TEMP CWD)');
    for (const line of step16InstallMatches) {
      assert.ok(
        line.includes('"-AllowLegacySystemRuntime"'),
        `Pre-package source-tree Install.ps1 DryRun must explicitly pass -AllowLegacySystemRuntime: ${line}`
      );
    }

    // 2. Step 16 must also verify strict Install.ps1 without -AllowLegacySystemRuntime fails closed with PRIVATE_RUNTIME_MISSING
    assert.ok(
      ciYmlSrc.includes('STRICT_PRIVATE_RUNTIME_CONTRACT_FAILED') && ciYmlSrc.includes('PRIVATE_RUNTIME_MISSING'),
      'ci.yml Step 16 must verify strict Install.ps1 without private runtime or -AllowLegacySystemRuntime fails closed with PRIVATE_RUNTIME_MISSING'
    );

    // 3. Install.ps1 must keep strict private runtime default (never default AllowLegacySystemRuntime to true)
    assert.ok(
      installSrc.includes('[switch]$AllowLegacySystemRuntime') &&
        installSrc.includes('$requirePrivate = (-not $AllowLegacySystemRuntime)') &&
        installSrc.includes('throw "PRIVATE_RUNTIME_MISSING:'),
      'scripts/Install.ps1 must enforce private runtime by default and only allow legacy fallback with explicit -AllowLegacySystemRuntime'
    );
    assert.equal(
      /\$AllowLegacySystemRuntime\s*=\s*\$true/i.test(installSrc),
      false,
      'scripts/Install.ps1 must never default $AllowLegacySystemRuntime to $true'
    );

    // 4. Staged & extracted self-contained package DryRun in Build_SamDev_V14_Package_CI.ps1 must validate private runtime + manifest WITHOUT -AllowLegacySystemRuntime
    assert.ok(
      buildV14Src.includes('SAMDEV_V14_PKG_ROOT_INSTALL_NOT_SELF_CONTAINED') &&
        buildV14Src.includes('SAMDEV_V14_EXTRACT_INSTALL_NOT_SELF_CONTAINED') &&
        buildV14Src.includes('nodeRuntime.ManifestVerified'),
      'scripts/Build_SamDev_V14_Package_CI.ps1 must verify staged and extracted Install.ps1 DryRun against bundled private runtime and runtime-manifest.json'
    );

    // 5. Live lifecycle Fresh/Repair tests and missing/tampered private runtime negative tests remain strict
    assert.ok(
      liveCiSrc.includes('-InstallMode Fresh') &&
        liveCiSrc.includes('-InstallMode Repair') &&
        liveCiSrc.includes('PRIVATE_RUNTIME_MISSING') &&
        liveCiSrc.includes('PRIVATE_RUNTIME_HASH_MISMATCH'),
      'scripts/Test_Live_Lifecycle_CI.ps1 must keep live installs and negative private-runtime tests strict'
    );
  });

  await t.test('31) HOTFIX #07.1 (CI #122): Absolute Windows PowerShell 5.1 host resolution under offline PATH isolation', () => {
    const buildV14Src = fs.readFileSync(path.resolve(repoRoot, 'scripts/Build_SamDev_V14_Package_CI.ps1'), 'utf8');

    // 1. Absolute host resolver validates Desktop PowerShell 5.1 (never pwsh.exe) before entering restricted PATH
    assert.ok(
      buildV14Src.includes('function Resolve-SamAttWindowsPowerShell51Host') &&
        buildV14Src.includes('Join-Path $PowerShellHome "powershell.exe"') &&
        buildV14Src.includes('$WindowsPowerShellExe = Resolve-SamAttWindowsPowerShell51Host') &&
        buildV14Src.includes('SAMDEV_V14_POWERSHELL_HOST_MISSING') &&
        buildV14Src.includes('SAMDEV_V14_POWERSHELL_HOST_INVALID'),
      'Build_SamDev_V14_Package_CI.ps1 must resolve and validate Windows PowerShell 5.1 host via $PSHOME before offline PATH restriction'
    );
    assert.equal(
      /\bpwsh(?:\.exe)?\b/i.test(buildV14Src),
      false,
      'Build_SamDev_V14_Package_CI.ps1 must never substitute pwsh.exe for Windows PowerShell 5.1'
    );

    // 2. Zero unqualified "& powershell.exe" child invocations remain in Build_SamDev_V14_Package_CI.ps1
    assert.equal(
      /&\s+powershell\.exe\b/i.test(buildV14Src),
      false,
      'Build_SamDev_V14_Package_CI.ps1 must replace all unqualified powershell.exe invocations with validated $WindowsPowerShellExe'
    );
    const absInvokeMatches = buildV14Src.match(/&\s+\$WindowsPowerShellExe\b/g) || [];
    assert.ok(
      absInvokeMatches.length >= 8,
      `Build_SamDev_V14_Package_CI.ps1 must invoke child scripts via $WindowsPowerShellExe (found ${absInvokeMatches.length})`
    );

    // 3. Restricted offline PATH is preserved (no WindowsPowerShell or Node.js directory added)
    assert.ok(
      buildV14Src.includes('$restrictedOfflinePath = $env:SystemRoot + "\\System32;" + $env:SystemRoot') &&
        buildV14Src.includes('$env:PATH = $restrictedOfflinePath') &&
        buildV14Src.includes('SAMDEV_V14_RESTRICTED_PATH_INVALID'),
      'Build_SamDev_V14_Package_CI.ps1 must preserve strict offline PATH isolation without adding WindowsPowerShell or Node.js directories'
    );

    // 4. Extracted strict Install.ps1 DryRun inside restricted PATH must NOT pass -AllowLegacySystemRuntime
    const extDryLine = buildV14Src
      .split(/\r?\n/)
      .find((line) => line.includes('$extDryRaw =') && line.includes('Install.ps1'));
    assert.ok(extDryLine, 'Build_SamDev_V14_Package_CI.ps1 must run extracted Install.ps1 DryRun');
    assert.equal(
      extDryLine!.includes('-AllowLegacySystemRuntime'),
      false,
      'Extracted self-contained Install.ps1 DryRun must NOT pass -AllowLegacySystemRuntime'
    );
    assert.ok(
      extDryLine!.includes('$WindowsPowerShellExe'),
      'Extracted self-contained Install.ps1 DryRun must execute via validated $WindowsPowerShellExe'
    );

    // 5. All 9 live Windows regression assertions are wired in Step 8
    for (const marker of [
      'SAMDEV_V14_MISSING_HOST_NOT_BLOCKED',
      'PS51_ISOLATED_OK',
      'SAMDEV_V14_ISOLATED_EXITCODE_PROPAGATION_FAILED',
      'SAMDEV_V14_EXTRACT_INSTALL_NOT_SELF_CONTAINED',
      'SAMDEV_V14_EXTRACT_DRYRUN_MUTATED_DISK',
      'SAMDEV_V14_ISOLATED_MISSING_RT_NOT_BLOCKED',
      'SAMDEV_V14_ISOLATED_TAMPER_RT_NOT_BLOCKED',
      'SAMDEV_V14_ENV_RESTORE_SUCCESS_FAILED',
      'SAMDEV_V14_ENV_RESTORE_FAILURE_FAILED',
    ]) {
      assert.ok(
        buildV14Src.includes(marker),
        `Build_SamDev_V14_Package_CI.ps1 missing offline isolation regression check marker: ${marker}`
      );
    }

    // 6. Verify other restricted-PATH scripts do not invoke unqualified powershell.exe inside their restricted block
    for (const rel of ['scripts/Master_Migrate_SamAtt.ps1', 'scripts/Test_Live_Lifecycle_CI.ps1']) {
      const src = fs.readFileSync(path.resolve(repoRoot, rel), 'utf8');
      const restrictedIdx = src.indexOf('$env:PATH = $env:SystemRoot + "\\System32;" + $env:SystemRoot');
      assert.ok(restrictedIdx > 0, `${rel} expected to contain offline restricted PATH scope`);
      const finallyIdx = src.indexOf('finally {', restrictedIdx);
      assert.ok(finallyIdx > restrictedIdx, `${rel} must restore PATH inside finally block`);
      const restrictedBlock = src.slice(restrictedIdx, finallyIdx);
      assert.equal(
        /\bpowershell\.exe\b/i.test(restrictedBlock),
        false,
        `${rel} must not invoke unqualified powershell.exe inside restricted PATH scope`
      );
    }
  });

  await t.test('32) HOTFIX #07.2 (CI #123): PS5.1 live TLS fixture generation via UTF-8 no-BOM temp script, ProcessStartInfo, crypto/tls validation, and cleanup', () => {
    const liveCiPath = path.resolve(repoRoot, 'scripts/Test_Live_Lifecycle_CI.ps1');
    const liveCiBuf = fs.readFileSync(liveCiPath);
    assert.equal(
      liveCiBuf.length >= 3 && liveCiBuf[0] === 0xef && liveCiBuf[1] === 0xbb && liveCiBuf[2] === 0xbf,
      false,
      'scripts/Test_Live_Lifecycle_CI.ps1 must not contain a UTF-8 BOM'
    );
    for (let i = 0; i < liveCiBuf.length; i += 1) {
      assert.ok(liveCiBuf[i] <= 0x7f, `scripts/Test_Live_Lifecycle_CI.ps1 must remain strict 7-bit ASCII (found byte 0x${liveCiBuf[i].toString(16)} at ${i})`);
    }
    const liveCiSrc = liveCiBuf.toString('utf8');

    // 1. No inline JS passed via $NodeExe -e in New-CiSelfSignedCertViaNode; uses UTF-8 no-BOM temp .js script
    assert.equal(
      /\$NodeExe\s+-e\b/.test(liveCiSrc),
      false,
      'New-CiSelfSignedCertViaNode must NOT execute inline JavaScript via $NodeExe -e'
    );
    assert.ok(
      liveCiSrc.includes('function Format-CiWindowsArgument') &&
        liveCiSrc.includes('function Invoke-CiNativeProcessSafe') &&
        liveCiSrc.includes('function Test-CiTlsFixtureWithPrivateNode') &&
        liveCiSrc.includes('function New-CiSelfSignedCertViaNode') &&
        liveCiSrc.includes('New-Object System.Diagnostics.ProcessStartInfo') &&
        liveCiSrc.includes('$psi.UseShellExecute = $false') &&
        liveCiSrc.includes('$psi.RedirectStandardOutput = $true') &&
        liveCiSrc.includes('$psi.RedirectStandardError = $true') &&
        liveCiSrc.includes('$proc.StandardOutput.ReadToEndAsync()') &&
        liveCiSrc.includes('$proc.StandardError.ReadToEndAsync()') &&
        liveCiSrc.includes('[System.IO.Path]::IsPathRooted($NodeExe)') &&
        liveCiSrc.includes('[System.IO.Path]::IsPathRooted($Executable)') &&
        liveCiSrc.includes('sam_att_ci_certgen_') &&
        liveCiSrc.includes('sam_att_ci_certverify_') &&
        liveCiSrc.includes('LIVE_CI_CERT_GEN_FAILED') &&
        liveCiSrc.includes('New-Object System.Text.UTF8Encoding($false)'),
      'scripts/Test_Live_Lifecycle_CI.ps1 must use absolute Node.exe, UTF-8 no-BOM temp scripts, ProcessStartInfo async stdout/stderr, and LIVE_CI_CERT_GEN_FAILED'
    );
    assert.equal(
      /\bcmd\.exe\b/i.test(liveCiSrc),
      false,
      'scripts/Test_Live_Lifecycle_CI.ps1 must not invoke cmd.exe for TLS fixture generation'
    );

    // 2. Correct JS argument extraction (process.argv.slice(2)) and zero legacy process.argv.slice(1)
    assert.equal(
      liveCiSrc.includes('process.argv.slice(1)'),
      false,
      'Temp JS scripts must use process.argv.slice(2), never process.argv.slice(1)'
    );

    // 3. Both LIVE-03 fixture-generation calls remain enabled (pre-Fresh and pre-Repair)
    const live03Calls = liveCiSrc.match(/New-CiSelfSignedCertViaNode\s+-NodeExe\s+\$privNode\s+-CertPath\s+\$livePaths\.TlsCertPath\s+-KeyPath\s+\$livePaths\.TlsKeyPath/g) || [];
    assert.equal(
      live03Calls.length,
      2,
      `Expected both LIVE-03 fixture-generation calls to remain enabled (found ${live03Calls.length})`
    );

    // 4. Live Windows regression checks LIVE-02B (TLS-REG-01..05) are wired
    for (const marker of ['LIVE-02B', 'TLS-REG-01', 'TLS-REG-02', 'TLS-REG-03', 'TLS-REG-04', 'TLS-REG-05', 'DIAG_STDOUT_OK', 'DIAG_STDERR_OK']) {
      assert.ok(liveCiSrc.includes(marker), `scripts/Test_Live_Lifecycle_CI.ps1 missing live TLS regression marker: ${marker}`);
    }

    // 5. Extract embedded generator & verifier JS scripts and execute them live via Node.js on paths with spaces
    const genMatch = liveCiSrc.match(/\$certScript = @'\r?\n([\s\S]*?)\r?\n'@/);
    const verMatch = liveCiSrc.match(/\$verifyJs = @'\r?\n([\s\S]*?)\r?\n'@/);
    assert.ok(genMatch && genMatch[1], 'Unable to extract $certScript here-string from Test_Live_Lifecycle_CI.ps1');
    assert.ok(verMatch && verMatch[1], 'Unable to extract $verifyJs here-string from Test_Live_Lifecycle_CI.ps1');

    const tmpSpaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sam att hf072 tls '));
    try {
      const genScriptPath = path.join(tmpSpaceRoot, 'gen fixture script.js');
      const verScriptPath = path.join(tmpSpaceRoot, 'verify fixture script.js');
      fs.writeFileSync(genScriptPath, `${genMatch[1].replace(/\r\n/g, '\n')}\n`, 'utf8');
      fs.writeFileSync(verScriptPath, `${verMatch[1].replace(/\r\n/g, '\n')}\n`, 'utf8');

      // Verify written scripts are UTF-8 without BOM
      for (const sp of [genScriptPath, verScriptPath]) {
        const b = fs.readFileSync(sp);
        assert.equal(b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf, false, `${sp} must not have UTF-8 BOM`);
      }

      const certA = path.join(tmpSpaceRoot, 'Hospital Certs', 'server pair A.crt');
      const keyA = path.join(tmpSpaceRoot, 'Hospital Certs', 'server pair A.key');
      const certB = path.join(tmpSpaceRoot, 'Hospital Certs', 'server pair B.crt');
      const keyB = path.join(tmpSpaceRoot, 'Hospital Certs', 'server pair B.key');
      fs.mkdirSync(path.dirname(certA), { recursive: true });

      // Generate pair A & pair B on paths with spaces
      const rGenA = spawnSync(process.execPath, [genScriptPath, certA, keyA], { encoding: 'utf8' });
      assert.equal(rGenA.status, 0, `Generator failed: stdout=${rGenA.stdout} stderr=${rGenA.stderr}`);
      assert.ok(rGenA.stdout.includes('CERT_GENERATED_OK'));
      const rGenB = spawnSync(process.execPath, [genScriptPath, certB, keyB], { encoding: 'utf8' });
      assert.equal(rGenB.status, 0, `Second generator failed: stdout=${rGenB.stdout} stderr=${rGenB.stderr}`);

      // Verify pair A passes embedded verifier script and Node.js crypto/tls APIs
      const rVerA = spawnSync(process.execPath, [verScriptPath, certA, keyA], { encoding: 'utf8' });
      assert.equal(rVerA.status, 0, `Verifier failed: stdout=${rVerA.stdout} stderr=${rVerA.stderr}`);
      assert.ok(rVerA.stdout.includes('TLS_FIXTURE_VERIFIED|'));

      const certAPem = fs.readFileSync(certA, 'utf8');
      const keyAPem = fs.readFileSync(keyA, 'utf8');
      const x509 = new crypto.X509Certificate(certAPem);
      const privObj = crypto.createPrivateKey(keyAPem);
      assert.equal(x509.checkPrivateKey(privObj), true, 'Generated cert and private key must match');
      assert.match(x509.subject, /CN\s*=\s*localhost/i, 'Generated cert must carry CN=localhost');
      assert.doesNotThrow(() => tls.createSecureContext({ cert: certAPem, key: keyAPem }));

      // Negative: mismatched certA + keyB fails closed
      const rMismatch = spawnSync(process.execPath, [verScriptPath, certA, keyB], { encoding: 'utf8' });
      assert.notEqual(rMismatch.status, 0, 'Mismatched cert/key pair must fail closed');
      assert.ok(rMismatch.stderr.includes('CERT_PRIVATE_KEY_MISMATCH'));

      // Negative: corrupt PEM fails closed
      const corruptCert = path.join(tmpSpaceRoot, 'Hospital Certs', 'corrupt.crt');
      fs.writeFileSync(corruptCert, 'CORRUPT_PEM_DATA\n', 'utf8');
      const rCorrupt = spawnSync(process.execPath, [verScriptPath, corruptCert, keyA], { encoding: 'utf8' });
      assert.notEqual(rCorrupt.status, 0, 'Corrupt certificate PEM must fail closed');

      // Negative: missing CLI args fail closed
      const rMissingArgs = spawnSync(process.execPath, [genScriptPath], { encoding: 'utf8' });
      assert.notEqual(rMissingArgs.status, 0, 'Generator without cert/key args must fail closed');
      assert.ok(rMissingArgs.stderr.includes('MISSING_CERT_OR_KEY_PATH'));
    } finally {
      fs.rmSync(tmpSpaceRoot, { recursive: true, force: true });
    }
  });

  await t.test('33) HOTFIX #07.4 (CI #124): Windows Service SID-based ACL resolution, *SID icacls syntax, SYSTEM FullControl deduplication, WinSW parity, and adjacent icacls hardening', () => {
    const psFilesToCheck = [
      'scripts/RootResolver.ps1',
      'scripts/Install.ps1',
      'scripts/Migrate.ps1',
      'scripts/Backup.ps1',
      'scripts/Restore.ps1',
      'scripts/Test_Live_Lifecycle_CI.ps1',
    ];
    for (const rel of psFilesToCheck) {
      const buf = fs.readFileSync(path.resolve(repoRoot, rel));
      assert.equal(
        buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf,
        false,
        `${rel} must not contain a UTF-8 BOM`
      );
      for (let i = 0; i < buf.length; i += 1) {
        assert.ok(buf[i] <= 0x7f, `${rel} must remain strict 7-bit ASCII (found 0x${buf[i].toString(16)} at ${i})`);
      }
      const txt = buf.toString('utf8');
      assert.equal(
        txt.includes('[System.Text.UTF8Encoding]::new('),
        false,
        `${rel} must remain Windows PowerShell 5.1 compatible (use New-Object System.Text.UTF8Encoding)`
      );
    }

    const rootResolverSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/RootResolver.ps1'), 'utf8');
    const installSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Install.ps1'), 'utf8');
    const migrateSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Migrate.ps1'), 'utf8');
    const backupSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Backup.ps1'), 'utf8');
    const restoreSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Restore.ps1'), 'utf8');
    const liveCiSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Test_Live_Lifecycle_CI.ps1'), 'utf8');

    // 1. Canonical SID normalization helpers and well-known Windows service SIDs exist in RootResolver.ps1
    for (const token of [
      'function Resolve-SamAttAclPrincipalSid',
      'function Merge-SamAttAclSidGrants',
      'function Invoke-SamAttIcaclsSafe',
      'function Test-SamAttPathAclBySid',
      'function Set-SamAttRestrictedFileAclBySid',
      'S-1-5-18',
      'S-1-5-19',
      'S-1-5-20',
      'S-1-5-32-544',
      'ACL_IDENTITY_UNRESOLVED',
      'System.Security.Principal.NTAccount',
      'System.Security.Principal.SecurityIdentifier',
      'System.Diagnostics.ProcessStartInfo',
      'ReadToEndAsync()',
      'AreAccessRulesProtected',
      'VerifiedBySid',
    ]) {
      assert.ok(rootResolverSrc.includes(token), `scripts/RootResolver.ps1 missing HOTFIX #07.4 ACL contract token: ${token}`);
    }

    // 2. RootResolver.ps1 must NEVER pass raw localized account names or raw ${ServiceAccount} directly to icacls, and never use 2>&1 on icacls
    assert.equal(rootResolverSrc.includes('"SYSTEM:(OI)(CI)F"'), false, 'RootResolver.ps1 must not pass raw SYSTEM account name to icacls');
    assert.equal(rootResolverSrc.includes('"Administrators:(OI)(CI)F"'), false, 'RootResolver.ps1 must not pass raw Administrators account name to icacls');
    assert.equal(rootResolverSrc.includes('${ServiceAccount}:(OI)(CI)'), false, 'RootResolver.ps1 must not pass raw ServiceAccount name directly to icacls');
    assert.equal(/icacls[^\r\n]*2>&1/i.test(rootResolverSrc), false, 'RootResolver.ps1 must not use 2>&1 redirection on icacls');

    // 3. Mandatory asterisk (*) prefix on numeric SID grants in icacls
    assert.ok(
      rootResolverSrc.includes('IcaclsSid = ("*" + $sidKey)') &&
        rootResolverSrc.includes('($g.IcaclsSid + ":(OI)(CI)" + $g.Right)') &&
        rootResolverSrc.includes('($g.IcaclsSid + ":(" + $g.Right + ")")'),
      'RootResolver.ps1 must enforce mandatory *SID icacls syntax on both directory and file grants'
    );

    // 4. Production default service identity remains NT AUTHORITY\NetworkService everywhere
    assert.ok(
      rootResolverSrc.includes('[string]$ServiceAccount = "NT AUTHORITY\\NetworkService"') &&
        installSrc.includes('[string]$ServiceAccount = "NT AUTHORITY\\NetworkService"') &&
        migrateSrc.includes('[string]$ServiceAccount = "NT AUTHORITY\\NetworkService"'),
      'Production default service identity must remain NT AUTHORITY\\NetworkService'
    );

    // 5. WinSW service XML rendering stays consistent with resolved SID (omits <serviceaccount> for LocalSystem S-1-5-18)
    assert.ok(
      rootResolverSrc.includes('if ($resolvedServicePrincipal.SidValue -eq "S-1-5-18")') &&
        rootResolverSrc.includes('<serviceaccount>.*?</serviceaccount>') &&
        installSrc.includes('-ServiceAccount $ServiceAccount') &&
        migrateSrc.includes('-ServiceAccount $ServiceAccount'),
      'Set-SamAttWinSWServiceFiles, Install.ps1, and Migrate.ps1 must keep WinSW XML service account consistent with resolved SID'
    );

    // 6. Adjacent icacls calls in Backup.ps1 and Restore.ps1 use SID-based deduplicated helper with zero raw SYSTEM/Administrators or 2>&1
    for (const [name, src] of [
      ['scripts/Backup.ps1', backupSrc],
      ['scripts/Restore.ps1', restoreSrc],
    ] as const) {
      assert.ok(src.includes('Set-SamAttRestrictedFileAclBySid'), `${name} must use SID-based Set-SamAttRestrictedFileAclBySid`);
      assert.equal(src.includes('"SYSTEM:(F)"'), false, `${name} must not pass raw SYSTEM:(F) to icacls`);
      assert.equal(src.includes('"Administrators:(F)"'), false, `${name} must not pass raw Administrators:(F) to icacls`);
      assert.equal(/icacls\.exe[^\r\n]*2>&1/i.test(src), false, `${name} must not execute icacls.exe with 2>&1`);
    }

    // 7. Live Windows ACL regression suite LIVE-02C (ACL-REG-01..07) and post-LIVE-03b SID verification are wired
    for (const marker of ['LIVE-02C', 'ACL-REG-01', 'ACL-REG-02', 'ACL-REG-03', 'ACL-REG-04', 'ACL-REG-05', 'ACL-REG-06', 'ACL-REG-07', 'LIVE_03B_ACL_VERIFY_FAILED']) {
      assert.ok(liveCiSrc.includes(marker), `scripts/Test_Live_Lifecycle_CI.ps1 missing HOTFIX #07.4 regression marker: ${marker}`);
    }
  });

  await t.test('34) HOTFIX #07.5 (CI #125): Live Windows Service startup contract, isolated test-mode env loading, Vite dev-only gating, sanitized diagnostics, and strict HTTPS health verification', () => {
    const psFiles = [
      'scripts/RootResolver.ps1',
      'scripts/Install.ps1',
      'scripts/Migrate.ps1',
      'scripts/Test_Live_Lifecycle_CI.ps1',
    ];
    for (const rel of psFiles) {
      const buf = fs.readFileSync(path.resolve(repoRoot, rel));
      assert.equal(buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, false, `${rel} must not have UTF-8 BOM`);
      for (let i = 0; i < buf.length; i += 1) {
        assert.ok(buf[i] <= 0x7f, `${rel} must remain strict 7-bit ASCII (found 0x${buf[i].toString(16)} at ${i})`);
      }
      const txt = buf.toString('utf8');
      assert.equal(txt.includes('[System.Text.UTF8Encoding]::new('), false, `${rel} must remain Windows PowerShell 5.1 compatible`);
    }

    const serverSrc = fs.readFileSync(path.resolve(repoRoot, 'backend/src/server.ts'), 'utf8');
    const envSrc = fs.readFileSync(path.resolve(repoRoot, 'backend/src/config/env.ts'), 'utf8');
    const templateXmlSrc = fs.readFileSync(path.resolve(repoRoot, 'Config/winsw-sam-att.template.xml'), 'utf8');
    const rootResolverSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/RootResolver.ps1'), 'utf8');
    const installSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Install.ps1'), 'utf8');
    const migrateSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Migrate.ps1'), 'utf8');
    const liveCiSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Test_Live_Lifecycle_CI.ps1'), 'utf8');

    // 1. Production template XML MUST preserve production defaults (NODE_ENV=production, SAM_ATT_DB_ENGINE=mysql, NetworkService)
    assert.ok(templateXmlSrc.includes('<env name="NODE_ENV" value="production" />'), 'WinSW template must preserve NODE_ENV=production default');
    assert.ok(templateXmlSrc.includes('<env name="SAM_ATT_DB_ENGINE" value="mysql" />'), 'WinSW template must preserve SAM_ATT_DB_ENGINE=mysql default');
    assert.ok(templateXmlSrc.includes('<user>NetworkService</user>'), 'WinSW template must preserve NetworkService default');

    // 2. backend/src/config/env.ts MUST preserve NODE_ENV=production fail-closed MySQL guard and avoid import-time reload in automated tests
    const envSrcNormalized = envSrc.replace(/\r\n/g, '\n');
    const serverSrcNormalized = serverSrc.replace(/\r\n/g, '\n');
    assert.ok(envSrcNormalized.includes("if (cfg.dbEngine !== 'mysql')"), 'env.ts must keep NODE_ENV=production MySQL fail-closed guard');
    assert.match(
      envSrcNormalized,
      /^if\s*\(\s*!isAutomatedTestRuntime\(\)\s*\)\s*\{\s*reloadEnvConfig\(\s*\{\s*override:\s*false\s*\}\s*\);/m,
      'env.ts must keep automated-test module initialization free of import-time reload'
    );
    assert.equal(
      /^if\s*\(\s*!isAutomatedTestRuntime\(\)\s*\|\|\s*process\.env\.SAM_ATT_ENV_PATH/m.test(envSrcNormalized),
      false,
      'env.ts must not trigger import-time reload on SAM_ATT_ENV_PATH during automated tests'
    );
    assert.ok(envSrcNormalized.includes('UNSAFE_TEST_ENV_PATH'), 'env.ts must keep os.tmpdir() isolation check for SAM_ATT_ENV_PATH');

    // 3. backend/src/server.ts MUST load explicit SAM_ATT_ENV_PATH at startStandaloneServers() boundary and gate Vite strictly on development mode
    assert.match(
      serverSrcNormalized,
      /if\s*\(\s*process\.env\.SAM_ATT_ENV_PATH\?\.trim\(\)\s*\)\s*\{\s*reloadEnvConfig\(\s*\{\s*override:\s*false\s*\}\s*\);/,
      'server.ts must load explicit SAM_ATT_ENV_PATH at startStandaloneServers() startup boundary'
    );
    assert.ok(serverSrcNormalized.includes("if (cfg.nodeEnv === 'development')"), 'server.ts must gate Vite middleware strictly on development mode');
    assert.ok(serverSrcNormalized.includes("if (cfg.nodeEnv === 'development' && cfg.previewHttpPort !== cfg.port)"), 'server.ts must gate HTTP preview bridge strictly on development mode');
    assert.equal(serverSrcNormalized.includes("if (cfg.nodeEnv !== 'production')"), false, 'server.ts must not launch Vite dev server in test/non-development modes');

    // 4. RootResolver.ps1 switches WinSW XML to NODE_ENV=test + TEMP/TMP ONLY when DbEngine is sqlite_sandbox, and provides sanitized diagnostics + strict TLS HTTPS health probe
    for (const token of [
      'if ($normalizedDbEngine -eq "sqlite_sandbox")',
      '<env name="NODE_ENV" value="test" />',
      '<env name="TEMP" value=',
      '<env name="TMP" value=',
      'function Protect-SamAttDiagnosticText',
      'function Get-SamAttServiceStartupDiagnostics',
      'function Test-SamAttHttpsHealthViaPrivateNode',
      'rejectUnauthorized: true',
      'TLS_CERT_FINGERPRINT_MISMATCH',
      'REDACTED_PRIVATE_KEY',
    ]) {
      assert.ok(rootResolverSrc.includes(token), `scripts/RootResolver.ps1 missing HOTFIX #07.5 contract token: ${token}`);
    }
    assert.equal(rootResolverSrc.includes('rejectUnauthorized: false'), false, 'RootResolver.ps1 must NEVER disable TLS certificate verification');

    // 5. Install.ps1, Migrate.ps1, and Test_Live_Lifecycle_CI.ps1 wire real HTTPS health probe & sanitized pre-cleanup diagnostics
    for (const [name, src, tokens] of [
      ['scripts/Install.ps1', installSrc, ['Test-SamAttHttpsHealthViaPrivateNode', 'Get-SamAttServiceStartupDiagnostics', 'SERVICE_HTTPS_HEALTH_FAILED', 'httpsHealthVerified']],
      ['scripts/Migrate.ps1', migrateSrc, ['Test-SamAttHttpsHealthViaPrivateNode', 'Get-SamAttServiceStartupDiagnostics', 'MIGRATION_HEALTH_CHECK_FAILED']],
      ['scripts/Test_Live_Lifecycle_CI.ps1', liveCiSrc, ['"NODE_ENV=test"', 'Test-SamAttHttpsHealthViaPrivateNode', 'Get-SamAttServiceStartupDiagnostics', 'Protect-SamAttDiagnosticText', 'SQLite format 3']],
    ] as const) {
      for (const tok of tokens) {
        assert.ok(src.includes(tok), `${name} missing HOTFIX #07.5 token: ${tok}`);
      }
    }
  });

  await t.test('35) HOTFIX #07.6 (CI #126): Env loading contract regression fix — exact Test 9b UNSAFE_TEST_ENV_PATH probe, automated test isolation, valid temp reload, and production .env loading', () => {
    const envTsUri = pathToFileURL(path.resolve(repoRoot, 'backend/src/config/env.ts')).href;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam-att-hf076-'));
    const parentNodeEnvBefore = process.env.NODE_ENV;
    const parentIsolationBefore = process.env.SAM_ATT_TEST_ISOLATION;
    const parentEnvPathBefore = process.env.SAM_ATT_ENV_PATH;

    // Build isolated child environment handling Windows case-insensitive keys without mutating parent process.env
    const buildChildEnv = (
      overrides: Record<string, string>,
      removeKeys: string[] = []
    ): NodeJS.ProcessEnv => {
      const removeSet = new Set(
        [...removeKeys, ...Object.keys(overrides)].map((k) => k.toUpperCase())
      );
      const nextEnv: NodeJS.ProcessEnv = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (!removeSet.has(k.toUpperCase())) {
          nextEnv[k] = v;
        }
      }
      for (const [k, v] of Object.entries(overrides)) {
        nextEnv[k] = v;
      }
      return nextEnv;
    };

    try {
      // 1. Exact Test 9b probe: dynamic import of env.ts with unsafe SAM_ATT_ENV_PATH outside os.tmpdir() MUST reach try/catch and enforce UNSAFE_TEST_ENV_PATH
      const unsafeOutsideTmp = path.resolve(repoRoot, 'Config', '.env');
      const probe9b = spawnSync(
        process.execPath,
        [
          '--import', 'tsx',
          '--input-type=module',
          '-e',
          `import(${JSON.stringify(envTsUri)}).then((m) => { try { m.resolveDotEnvFilePath(); process.exit(2); } catch (e) { if (String(e.message).includes('UNSAFE_TEST_ENV_PATH')) { process.stdout.write('GUARD_OK'); process.exit(0); } console.error(e); process.exit(3); } });`,
        ],
        {
          env: buildChildEnv({ NODE_ENV: 'test', SAM_ATT_ENV_PATH: unsafeOutsideTmp }),
          encoding: 'utf8',
          timeout: 15000,
        }
      );
      assert.equal(probe9b.status, 0, `Test 9b probe must exit 0 (got ${probe9b.status}, stderr=${probe9b.stderr})`);
      assert.equal(probe9b.stdout.trim(), 'GUARD_OK', `Test 9b probe must output GUARD_OK (got ${JSON.stringify(probe9b.stdout)})`);

      // 2. Automated test import without explicit SAM_ATT_ENV_PATH does not load production .env
      const probeNoPath = spawnSync(
        process.execPath,
        [
          '--import', 'tsx',
          '--input-type=module',
          '-e',
          `import(${JSON.stringify(envTsUri)}).then((m) => { const loaded = m.reloadEnvConfig({ override: false }); process.stdout.write(JSON.stringify({ loaded, nodeEnv: process.env.NODE_ENV })); });`,
        ],
        {
          env: buildChildEnv({ NODE_ENV: 'test' }, ['SAM_ATT_ENV_PATH', 'HF076_TEST_MARKER']),
          encoding: 'utf8',
          timeout: 15000,
        }
      );
      assert.equal(probeNoPath.status, 0, `No-path test import must exit 0 (stderr=${probeNoPath.stderr})`);
      const noPathJson = JSON.parse(probeNoPath.stdout.trim());
      assert.equal(noPathJson.loaded, null, 'Automated test without SAM_ATT_ENV_PATH must not load any .env file');
      assert.equal(noPathJson.nodeEnv, 'test');

      // 3. Automated test with valid temp SAM_ATT_ENV_PATH inside os.tmpdir() loads ONLY when reloadEnvConfig() is called (not at import time)
      const validTmpEnv = path.join(tmpDir, '.env');
      fs.writeFileSync(validTmpEnv, 'HF076_TMP_MARKER=VALID_TEMP_OK\n', 'utf8');
      const probeValidTmp = spawnSync(
        process.execPath,
        [
          '--import', 'tsx',
          '--input-type=module',
          '-e',
          `import(${JSON.stringify(envTsUri)}).then((m) => { const atImport = process.env.HF076_TMP_MARKER || null; m.reloadEnvConfig({ override: false }); const afterReload = process.env.HF076_TMP_MARKER || null; process.stdout.write(JSON.stringify({ atImport, afterReload })); });`,
        ],
        {
          env: buildChildEnv({ NODE_ENV: 'test', SAM_ATT_ENV_PATH: validTmpEnv }, ['HF076_TMP_MARKER']),
          encoding: 'utf8',
          timeout: 15000,
        }
      );
      assert.equal(probeValidTmp.status, 0, `Valid temp env probe must exit 0 (stderr=${probeValidTmp.stderr})`);
      const validTmpJson = JSON.parse(probeValidTmp.stdout.trim());
      assert.equal(validTmpJson.atImport, null, 'Importing env.ts in automated test mode must NOT reload .env at import time');
      assert.equal(validTmpJson.afterReload, 'VALID_TEMP_OK', 'Explicit reloadEnvConfig() with temp SAM_ATT_ENV_PATH must load values cleanly');

      // 4. Production (NODE_ENV=production, without SAM_ATT_TEST_ISOLATION) classifies as non-test runtime and loads isolated fixture .env at module initialization
      const prodEnvFile = path.join(tmpDir, 'prod.env');
      fs.writeFileSync(prodEnvFile, 'HF076_PROD_MARKER=PROD_LOADED_OK\n', 'utf8');
      const prodEnv = buildChildEnv(
        { NODE_ENV: 'production', SAM_ATT_ENV_PATH: prodEnvFile },
        ['SAM_ATT_TEST_ISOLATION', 'HF076_PROD_MARKER']
      );
      const probeProd = spawnSync(
        process.execPath,
        [
          '--import', 'tsx',
          '--input-type=module',
          '-e',
          `import(${JSON.stringify(envTsUri)}).then((m) => { process.stdout.write(JSON.stringify({ isAutomatedTest: m.isAutomatedTestRuntime(), marker: process.env.HF076_PROD_MARKER || '' })); });`,
        ],
        { env: prodEnv, encoding: 'utf8', timeout: 15000 }
      );
      assert.equal(probeProd.status, 0, `Production env import probe must exit 0 (stderr=${probeProd.stderr})`);
      const prodJson = JSON.parse(probeProd.stdout.trim());
      assert.equal(prodJson.isAutomatedTest, false, 'Production probe child process must be classified as non-test runtime');
      assert.equal(prodJson.marker, 'PROD_LOADED_OK', 'Production mode must continue loading Config/.env at module initialization');

      // 5. Parent process environment must remain strictly unchanged
      assert.equal(process.env.NODE_ENV, parentNodeEnvBefore, 'Parent process.env.NODE_ENV must remain unchanged');
      assert.equal(process.env.SAM_ATT_TEST_ISOLATION, parentIsolationBefore, 'Parent process.env.SAM_ATT_TEST_ISOLATION must remain unchanged');
      assert.equal(process.env.SAM_ATT_ENV_PATH, parentEnvPathBefore, 'Parent process.env.SAM_ATT_ENV_PATH must remain unchanged');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await t.test('36) HOTFIX #07.6.3 (CI #129): Master Migration approval gate PS 5.1 OrderedDictionary/IDictionary, STEP_05 stderr safety, exit-code contract, and NEG-15 diagnostic capture', () => {
    const masterPath = path.resolve(repoRoot, 'scripts/Master_Migrate_SamAtt.ps1');
    const liveCiPath = path.resolve(repoRoot, 'scripts/Test_Live_Lifecycle_CI.ps1');
    const masterRaw = fs.readFileSync(masterPath);
    const liveCiRaw = fs.readFileSync(liveCiPath);
    const masterSrc = masterRaw.toString('utf8').replace(/\r\n/g, '\n');
    const liveCiSrc = liveCiRaw.toString('utf8').replace(/\r\n/g, '\n');

    // 1. Strict 7-bit ASCII, zero UTF-8 BOM, zero ::new( on both modified PowerShell scripts
    for (const [label, buf, text] of [
      ['scripts/Master_Migrate_SamAtt.ps1', masterRaw, masterSrc],
      ['scripts/Test_Live_Lifecycle_CI.ps1', liveCiRaw, liveCiSrc],
    ] as const) {
      assert.equal(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, false, `${label} must not contain UTF-8 BOM`);
      for (let i = 0; i < buf.length; i++) {
        assert.ok(buf[i] <= 0x7f, `${label} must be strict 7-bit ASCII (found byte 0x${buf[i].toString(16)} at offset ${i})`);
      }
      assert.equal(text.includes('::new('), false, `${label} must not use ::new( syntax`);
    }

    // 2. Save-MasterReports must accept [System.Collections.IDictionary] (PS 5.1 [ordered]@{} is OrderedDictionary, not Hashtable)
    assert.match(
      masterSrc,
      /function Save-MasterReports\s*\{\s*param\(\[System\.Collections\.IDictionary\]\$ReportObj\)/,
      'Save-MasterReports must declare param([System.Collections.IDictionary]$ReportObj) for PS 5.1 [ordered]@{} compatibility'
    );
    assert.equal(
      /function Save-MasterReports\s*\{\s*param\(\[hashtable\]\$ReportObj\)/.test(masterSrc),
      false,
      'Save-MasterReports must NOT declare param([hashtable]$ReportObj)'
    );

    // 3. STEP_05 staging probe must use Invoke-SamAttNativeCommand (never & $stagedNode ... 2>&1 under $ErrorActionPreference="Stop")
    assert.ok(
      masterSrc.includes('$probeRes = Invoke-SamAttNativeCommand -Executable $stagedNode -Arguments @("--import", "tsx", "-e", $probeCode) -WorkingDirectory $tempStageDir -AllowNonZeroExit -FailureCode "STEP05_STAGING_BOOT_FAILED"'),
      'Master_Migrate_SamAtt.ps1 STEP_05 must invoke staged Node via Invoke-SamAttNativeCommand so stderr warnings do not falsely fail STEP_05'
    );
    assert.equal(
      masterSrc.includes('& $stagedNode --import tsx -e $probeCode 2>&1'),
      false,
      'Master_Migrate_SamAtt.ps1 STEP_05 must not pipe native Node stderr through 2>&1 under Stop error preference'
    );

    // 4. Exit-code contract remains strictly preserved: 1 on preGateFailed, 2 on approval withheld, 0/1 on post-approval
    assert.ok(masterSrc.includes('$overallStatus = "BLOCKED"\n        $exitCode = 1'), 'Pre-gate failure must set exitCode = 1');
    assert.ok(masterSrc.includes('$overallStatus = "BLOCKED"\n            $exitCode = 2'), 'Approval withheld after passing prerequisites must set exitCode = 2');
    assert.ok(masterSrc.includes('$exitCode = if ($anyPostFail) { 1 } else { 0 }'), 'Post-approval outcome must exit 0 on pass or 1 on failure');

    // 5. HOTFIX #07.6.4 (CI #130): Restore.ps1 and HealthCheck.ps1 invocations must use Hashtable splatting (never named-param array splatting)
    assert.match(
      masterSrc,
      /\$rstArgs\s*=\s*@\{[\s\S]*?Mode\s*=\s*"IsolatedRecoveryTest"[\s\S]*?BackupPath\s*=\s*\[string\]\$bkObj\.archivePath[\s\S]*?ApplicationRoot\s*=\s*\$LegacyRootDir[\s\S]*?Json\s*=\s*\$true[\s\S]*?\}/,
      'Master_Migrate_SamAtt.ps1 STEP_03 must use named Hashtable splatting for $rstArgs'
    );
    assert.ok(masterSrc.includes('$rstArgs["TargetDatabase"] = $IsolatedRecoveryDatabase'), 'Master_Migrate_SamAtt.ps1 STEP_03 must assign optional TargetDatabase via hashtable key');
    assert.equal(masterSrc.includes('$rstArgs = @("-Mode"'), false, 'Master_Migrate_SamAtt.ps1 must NOT use array splatting with named parameter strings for $rstArgs');
    assert.match(
      masterSrc,
      /\$hcArgs\s*=\s*@\{[\s\S]*?ApplicationRoot\s*=\s*\$paths\.ApplicationRoot[\s\S]*?ServiceName\s*=\s*\$ServiceName[\s\S]*?HttpsPort\s*=\s*\$HttpsPort[\s\S]*?SkipHttpProbe\s*=\s*\$true[\s\S]*?Json\s*=\s*\$true[\s\S]*?\}/,
      'Master_Migrate_SamAtt.ps1 STEP_07 must use named Hashtable splatting for $hcArgs'
    );
    assert.ok(
      masterSrc.includes('$hcArgs["SkipServiceCheck"] = $true') && masterSrc.includes('$hcArgs["DiagnosticMode"] = $true'),
      'Master_Migrate_SamAtt.ps1 STEP_07 must set conditional SkipServiceCheck and DiagnosticMode switches via hashtable keys'
    );
    assert.equal(masterSrc.includes('$hcArgs = @("-ApplicationRoot"'), false, 'Master_Migrate_SamAtt.ps1 must NOT use array splatting with named parameter strings for $hcArgs');

    // 6. Live CI captures NEG-15 / LIVE-11 / NEG-14 via Invoke-CiNativeProcessSafe without Out-Null and validates report + zero mutations
    for (const token of [
      '$neg15Proc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments $neg15Args',
      'Protect-CiDiagnosticOutput -Text $neg15Proc.StdOut',
      'Protect-CiDiagnosticOutput -Text $neg15Proc.StdErr',
      'Assert-LiveCondition ($neg15Proc.ExitCode -eq 2)',
      '$neg15PreGateFails.Count -eq 0',
      '$neg15GateStep.status -eq "BLOCKED"',
      '$neg15Step06.status -eq "SKIPPED"',
      '$live11Proc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments $live11Args',
      '$live11ManualStep.status -eq "MANUAL_REQUIRED"',
      '$neg14Proc = Invoke-CiNativeProcessSafe -Executable $ps51Exe -Arguments $neg14Args',
      'Assert-LiveCondition ($neg14Proc.ExitCode -eq 1)',
    ]) {
      assert.ok(liveCiSrc.includes(token), `scripts/Test_Live_Lifecycle_CI.ps1 missing HOTFIX #07.6.3 token: ${token}`);
    }
  });

  await t.test('32. MASTER HOTFIX V1.0.1: ReleaseIdentity.ps1 & Build_Verify_Release_CI.ps1 Migration 008 Rollback Compatibility Parity & Fail-Closed Guards', () => {
    const releaseIdPath = path.resolve(repoRoot, 'scripts', 'ReleaseIdentity.ps1');
    const buildVerifyPath = path.resolve(repoRoot, 'scripts', 'Build_Verify_Release_CI.ps1');
    const mig008Path = path.resolve(repoRoot, 'database', 'migrations', '008_department_shift_submissions.sql');

    assert.equal(fs.existsSync(releaseIdPath), true, 'Missing scripts/ReleaseIdentity.ps1');
    assert.equal(fs.existsSync(buildVerifyPath), true, 'Missing scripts/Build_Verify_Release_CI.ps1');
    assert.equal(fs.existsSync(mig008Path), true, 'Missing database/migrations/008_department_shift_submissions.sql');

    const releaseIdBuf = fs.readFileSync(releaseIdPath);
    const buildVerifyBuf = fs.readFileSync(buildVerifyPath);
    const releaseIdSrc = releaseIdBuf.toString('utf8');
    const buildVerifySrc = buildVerifyBuf.toString('utf8');

    for (const [label, buf, text] of [
      ['scripts/ReleaseIdentity.ps1', releaseIdBuf, releaseIdSrc],
      ['scripts/Build_Verify_Release_CI.ps1', buildVerifyBuf, buildVerifySrc],
    ] as const) {
      assert.equal(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, false, `${label} must not contain UTF-8 BOM`);
      for (let i = 0; i < buf.length; i++) {
        assert.ok(buf[i] <= 0x7f, `${label} must be strict 7-bit ASCII (byte 0x${buf[i].toString(16)} at offset ${i})`);
      }
      assert.equal(text.includes('[System.Text.Encoding]::new('), false, `${label} must not use [System.Text.Encoding]::new( syntax`);
    }
    assert.equal(releaseIdSrc.includes('::new('), false, 'scripts/ReleaseIdentity.ps1 must not use ::new( syntax');

    // Verify ReleaseIdentity.ps1 defines Inspect-SamAttMigration008BackwardCompatibility with exact normalized SHA-256 of 008 SQL
    const raw008Sql = fs.readFileSync(mig008Path, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const expected008Sha = crypto.createHash('sha256').update(raw008Sql, 'utf8').digest('hex').toLowerCase();
    assert.equal(expected008Sha, '28bb7660efd2513b3e06bcae3b53621c85818dd2deaf395a3ef33c68fc215eed');

    for (const marker of [
      'function Inspect-SamAttMigration008BackwardCompatibility',
      expected008Sha,
      'MIGRATION_008_DESTRUCTIVE_DDL_DETECTED',
      'MIGRATION_008_HASH_MISMATCH',
      'MIGRATION_008_EXPECTED_TABLE_MISSING',
      'MIGRATION_008_UNSAFE_NOT_NULL_COLUMN',
      'MIGRATION_008_ADDITIVE_BACKWARD_COMPATIBLE',
      'can_submit_department_shift',
      'ForwardMigration008BridgeUsed',
      'Migration008Analysis',
      '008_department_shift_submissions.sql',
      'ADD\\s+COLUMN\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?([a-zA-Z0-9_]+)\\s+([^\\r\\n,;]+)',
    ]) {
      assert.equal(
        releaseIdSrc.includes(marker),
        true,
        `scripts/ReleaseIdentity.ps1 must include Migration 008 parity marker: ${marker}`
      );
    }

    // P0-02 safety invariant must never regress
    assert.equal(
      releaseIdSrc.includes('SqliteSandboxVerificationStatus = "VERIFIED"'),
      false,
      'scripts/ReleaseIdentity.ps1 must NEVER hardcode SqliteSandboxVerificationStatus = "VERIFIED"'
    );

    // Verify Build_Verify_Release_CI.ps1 tests BOTH 007 and 008 plus fail-closed negative guards (009, RequireMariaDbRuntimeVerification)
    for (const ciMarker of [
      '@{ Label = "008"; Versions = @("001","002","003","004","005","006","007","008") }',
      'ForwardMigration008BridgeUsed',
      '"009"',
      '-RequireMariaDbRuntimeVerification',
    ]) {
      assert.equal(
        buildVerifySrc.includes(ciMarker),
        true,
        `scripts/Build_Verify_Release_CI.ps1 must enforce V1.0.1 CI verification token: ${ciMarker}`
      );
    }
  });

  await t.test('38. MASTER HOTFIX PREBUILT DEPLOYMENT COMPATIBILITY V1.0 / V1.0.1: CI AST wiring, archive-bound provenance sidecars, Gate 7n, Migration 008 flow, real 12-check DryRun, Worker+Bootstrap recovery & LIVE-12/13', () => {
    const buildV14Src = fs.readFileSync(path.resolve(repoRoot, 'scripts/Build_SamDev_V14_Package_CI.ps1'), 'utf8');
    const liveCiSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Test_Live_Lifecycle_CI.ps1'), 'utf8');
    const upgradeCiSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Test_Windows_Upgrade_CI.ps1'), 'utf8');
    const upgSafePath = path.resolve(repoRoot, 'scripts/Upgrade_Production_Safe.ps1');
    const upgSafeBuf = fs.readFileSync(upgSafePath);
    const upgSafeSrc = upgSafeBuf.toString('utf8');

    assert.equal(upgSafeBuf[0] === 0xef && upgSafeBuf[1] === 0xbb && upgSafeBuf[2] === 0xbf, false, 'scripts/Upgrade_Production_Safe.ps1 must not contain UTF-8 BOM');
    for (let i = 0; i < upgSafeBuf.length; i++) {
      assert.ok(upgSafeBuf[i] <= 0x7f, `scripts/Upgrade_Production_Safe.ps1 must be strict 7-bit ASCII (byte 0x${upgSafeBuf[i].toString(16)} at offset ${i})`);
    }
    assert.equal(upgSafeSrc.includes('::new('), false, 'scripts/Upgrade_Production_Safe.ps1 must not use ::new( syntax');
    assert.equal(liveCiSrc.includes('::new('), false, 'scripts/Test_Live_Lifecycle_CI.ps1 must not use ::new( syntax');

    assert.ok(ciYaml.includes('"scripts\\Upgrade_Production_Safe.ps1"'), '.github/workflows/ci.yml must AST-check scripts\\Upgrade_Production_Safe.ps1');
    assert.ok(buildV14Src.includes('"scripts\\Upgrade_Production_Safe.ps1"'), 'Build_SamDev_V14_Package_CI.ps1 must AST-check scripts\\Upgrade_Production_Safe.ps1');
    assert.ok(
      buildV14Src.includes('.provenance.json') && buildV14Src.includes('build-provenance-selfcontained.json') && buildV14Src.includes('if (-not (Test-Path -LiteralPath $sharedProvDst -PathType Leaf))'),
      'Build_SamDev_V14_Package_CI.ps1 must emit archive-bound provenance sidecars without overwriting existing source build-provenance.json'
    );
    for (const token of [
      'ApproveSchemaMigration',
      'ApprovedMigrations',
      'AcknowledgeNoDatabaseBackup',
      'DatabaseBackupVerified',
      'MIGRATION_APPROVAL_REQUIRED',
      'DATABASE_BACKUP_ACK_REQUIRED',
      'New-SamAttDirectoryHashSnapshot',
      'Restore-SamAttDirectoryHashSnapshot',
      'worker-manifest.json',
      'bootstrap-manifest.json',
      'RECOVERY_VERIFICATION_FAILED',
      'Invoke-SamAttReadOnlyLifecycleLockCheck',
      'allPreconditionsVerified',
    ]) {
      assert.ok(upgSafeSrc.includes(token), `scripts/Upgrade_Production_Safe.ps1 missing V1.0.1 token: ${token}`);
    }
    assert.ok(
      upgradeCiSrc.includes('Gate7n:WinswNestedHashTamper') &&
        upgradeCiSrc.includes('GATE7N_UPGRADE_SAFE_DRYRUN_FAILED') &&
        upgradeCiSrc.includes('AfterWorkerBootstrapRefresh') &&
        upgradeCiSrc.includes('GATE7N_SHORTPATH_REL_ERROR') &&
        upgradeCiSrc.includes('GetShortPathNameW'),
      'Test_Windows_Upgrade_CI.ps1 Gate 7n must test nested winsw.sha256 tamper, 8.3 short/long path relative normalization, real 12-check DryRun, and Worker+Bootstrap recovery'
    );
    assert.equal(
      upgradeCiSrc.includes('.Substring($pbStageProbe.Length)') ||
        upgradeCiSrc.includes('.Substring($dry7nPkg.Length)') ||
        buildV14Src.includes('.Substring($stageDir.Length)'),
      false,
      'Manifest generators must NEVER slice relative paths via raw .Substring($dir.Length) (use Get-SamAttCanonicalRelativePath)'
    );
    const bootstrapSrc38 = fs.readFileSync(path.resolve(repoRoot, 'scripts/BootstrapRuntime.ps1'), 'utf8');
    const backupSrc38 = fs.readFileSync(path.resolve(repoRoot, 'scripts/Backup.ps1'), 'utf8');
    const adapterSrc38 = fs.readFileSync(path.resolve(repoRoot, 'backend/src/database/adapter.ts'), 'utf8');
    assert.ok(
      bootstrapSrc38.includes('function Resolve-SamAttCanonicalLongPath') &&
        bootstrapSrc38.includes('function Get-SamAttCanonicalRelativePath') &&
        backupSrc38.includes('Get-SamAttCanonicalRelativePath') &&
        upgSafeSrc.includes('function ConvertTo-SamAttUpgradeNodeFileUri') &&
        upgSafeSrc.includes('function Get-SamAttUpgradeRelativePath'),
      'BootstrapRuntime.ps1, Backup.ps1, and Upgrade_Production_Safe.ps1 must enforce V1.0.2 canonical long-path relative normalization & ESM file URI conversion'
    );
    assert.equal(
      liveCiSrc.includes('New-Object System.Uri(') || upgSafeSrc.includes('$tsxLoaderUri = (New-Object System.Uri('),
      false,
      'Test_Live_Lifecycle_CI.ps1 and Upgrade_Production_Safe.ps1 must use ConvertTo-SamAttNodeFileUri / ConvertTo-SamAttUpgradeNodeFileUri instead of raw System.Uri for --import'
    );
    assert.equal(
      adapterSrc38.includes("liveIdx.startsWith('sqlite_autoindex_')"),
      false,
      'backend/src/database/adapter.ts must NEVER treat sqlite_autoindex_* as an automatic substitute for a required named UNIQUE index'
    );
    assert.ok(
      liveCiSrc.includes('LIVE-12') &&
        liveCiSrc.includes('LIVE-13') &&
        liveCiSrc.includes('VERIFIED_SELF_CONTAINED') &&
        liveCiSrc.includes('LIVE12_STAGE_BUILD_FAILED') &&
        liveCiSrc.includes('LIVE13_CASEB3_EXEC') &&
        liveCiSrc.includes('LIVE13_CASEA_EXEC') &&
        liveCiSrc.includes('LIVE13_RECOVERY_EXEC'),
      'Test_Live_Lifecycle_CI.ps1 must execute LIVE-12 and LIVE-13 end-to-end against actual CI-generated self-contained ZIP'
    );

    // V1.0.4: Fail-closed DryRun JSON contract, genuine pre/post readOnlyVerified proof, and Gate 7n Negative Matrix guards
    const upgradeCiBuf = fs.readFileSync(path.resolve(repoRoot, 'scripts/Test_Windows_Upgrade_CI.ps1'));
    assert.equal(
      upgradeCiBuf[0] === 0xef && upgradeCiBuf[1] === 0xbb && upgradeCiBuf[2] === 0xbf,
      false,
      'scripts/Test_Windows_Upgrade_CI.ps1 must not contain UTF-8 BOM'
    );
    for (let i = 0; i < upgradeCiBuf.length; i++) {
      assert.ok(
        upgradeCiBuf[i] <= 0x7f,
        `scripts/Test_Windows_Upgrade_CI.ps1 must be strict 7-bit ASCII (byte 0x${upgradeCiBuf[i].toString(16)} at offset ${i})`
      );
    }
    assert.equal(
      upgradeCiSrc.includes('$deployRoot'),
      false,
      'scripts/Test_Windows_Upgrade_CI.ps1 must NEVER reference undefined variable $deployRoot (CI #157 7n-04a regression guard)'
    );
    assert.equal(
      /readOnlyVerified\s*=\s*\$true\b/.test(upgSafeSrc),
      false,
      'scripts/Upgrade_Production_Safe.ps1 must NEVER hardcode readOnlyVerified = $true; it must compute readOnlyVerified from real pre/post host fingerprints'
    );
    for (const v104Token of [
      'function Write-SamAttDryRunResultAndExit',
      'function Exit-SamAttPreValidationFailure',
      'function Get-SamAttReadOnlyHostFingerprint',
      'function Compare-SamAttReadOnlyHostFingerprints',
      'function ConvertTo-SamAttSafeStringArray',
      'function Protect-SamAttUpgradeOutputText',
      'DRYRUN_READONLY_VIOLATION',
      'INVALID_REQUIRED_PATH',
      'FAIL_MIGRATION_APPROVAL_REQUIRED',
      'ConvertTo-Json -Depth 10',
    ]) {
      assert.ok(
        upgSafeSrc.includes(v104Token),
        `scripts/Upgrade_Production_Safe.ps1 missing V1.0.4 fail-closed DryRun contract token: ${v104Token}`
      );
    }
    for (const gate7nV104Marker of [
      'function Assert-Gate7nDryRunFailClosed',
      '7n-04a-empty-deployments',
      '7n-04a-whitespace-deployments',
      '7n-04a-floating-ref',
      '7n-04a-argv-roundtrip',
      '7n-04c-01-MissingArchive',
      '7n-04c-02-MissingReleaseId',
      '7n-04c-03-MissingPolicy',
      '7n-04c-04-UnapprovedRelease',
      '7n-04c-05-InvalidSha256',
      '7n-04c-06-CorruptedZip',
      '7n-04c-07-ZipTraversal',
      '7n-04c-08-InvalidIntegrityManifest',
      '7n-04c-09-MissingDistIndex',
      '7n-04c-10-MissingDistAsset',
      '7n-04c-11-InvalidPrivateRuntime',
      '7n-04c-12a-InvalidProvenanceMissing',
      '7n-04c-12a2-InvalidProvenanceShort',
      '7n-04c-12b-UnknownCommitUnprovable',
      '7n-04c-12c-InvalidAncestryProofTampered',
      '7n-04c-12c2-InvalidAncestryProofWrongBinding',
      '7n-04c-12d-GenuineDivergedHistory',
      '7n-04c-12e-GenuineDowngradeAttempt',
      '7n-04c-12f-ValidForwardDescendantGit',
      '7n-04c-12f2-ValidForwardDescendantBoundProof',
      '7n-04c-12g-SameCommitPolicy',
      '7n-04c-13-PendingMigration',
      '7n-04c-13b-MissingBackupAck',
      '7n-04c-13c-ApprovedPendingDryRun',
      '7n-04c-13d-MigrationFailureIsolation',
      '7n-04c-14-DbPreflightFailure',
    ]) {
      assert.ok(
        upgradeCiSrc.includes(gate7nV104Marker),
        `scripts/Test_Windows_Upgrade_CI.ps1 Gate 7n missing V1.0.4/V1.0.5 matrix case: ${gate7nV104Marker}`
      );
    }

    // V1.0.5: PowerShell 5.1 empty-string argument transport, System.IO.Compression assembly load & mysql2 transitive deps in 7n-04b
    assert.ok(
      upgradeCiSrc.includes('[Parameter(Mandatory = $true)][AllowEmptyString()][string[]]$ScriptArguments'),
      'scripts/Test_Windows_Upgrade_CI.ps1 Assert-Gate7nDryRunFailClosed MUST declare [Parameter(Mandatory = $true)][AllowEmptyString()][string[]]$ScriptArguments (CI #158 regression guard)'
    );
    assert.ok(
      upgradeCiSrc.includes('Add-Type -AssemblyName System.IO.Compression') &&
        upgradeCiSrc.indexOf('Add-Type -AssemblyName System.IO.Compression') <
          upgradeCiSrc.indexOf('New-Object System.IO.Compression.ZipArchive'),
      'scripts/Test_Windows_Upgrade_CI.ps1 Gate 7n-04c-07 must load System.IO.Compression assembly before constructing ZipArchive on Windows PowerShell 5.1'
    );
    const fixtureHelperEarlySrc = fs.readFileSync(path.resolve(repoRoot, 'scripts/Gate7nFixtureHelper.ps1'), 'utf8');
    assert.ok(
      fixtureHelperEarlySrc.includes('"mysql2"') &&
        fixtureHelperEarlySrc.includes('"express"') &&
        fixtureHelperEarlySrc.includes('nmTopDirs') &&
        upgradeCiSrc.includes('New-SamAttGate7nGoldenPackage'),
      'scripts/Gate7nFixtureHelper.ps1 New-SamAttGate7nGoldenPackage (invoked by Test_Windows_Upgrade_CI.ps1 7n-04b) must copy mysql2, express, and transitive dependencies into Golden Package node_modules for isolated cli-migrate/cli-preflight execution'
    );
    const bootstrapBuf38 = fs.readFileSync(path.resolve(repoRoot, 'scripts/BootstrapRuntime.ps1'));
    assert.equal(
      bootstrapBuf38[0] === 0xef && bootstrapBuf38[1] === 0xbb && bootstrapBuf38[2] === 0xbf,
      false,
      'scripts/BootstrapRuntime.ps1 must not contain UTF-8 BOM'
    );
    for (let i = 0; i < bootstrapBuf38.length; i++) {
      assert.ok(
        bootstrapBuf38[i] <= 0x7f,
        `scripts/BootstrapRuntime.ps1 must be strict 7-bit ASCII (byte 0x${bootstrapBuf38[i].toString(16)} at offset ${i})`
      );
    }
    assert.ok(
      bootstrapSrc38.includes('param([AllowEmptyString()][AllowEmptyCollection()][string[]]$Arguments = @())') &&
        bootstrapSrc38.includes('[AllowEmptyString()][AllowEmptyCollection()][string[]]$Arguments = @(),'),
      'scripts/BootstrapRuntime.ps1 Format-WindowsArgvString and Invoke-SamAttNativeCommand must explicitly allow empty string arguments and empty collections'
    );
    for (const allowEmptyParam of [
      '[AllowEmptyString()][string]$SamAttRoot',
      '[AllowEmptyString()][string]$BackupRootDir',
      '[AllowEmptyString()][string]$DeploymentsDir',
      '[AllowEmptyString()][string]$ApprovedReleaseId',
      '[Parameter(Mandatory = $true)][AllowEmptyString()][string[]]$Arguments',
    ]) {
      assert.ok(
        upgSafeSrc.includes(allowEmptyParam),
        `scripts/Upgrade_Production_Safe.ps1 must declare ${allowEmptyParam} so empty arguments reach fail-closed validation cleanly`
      );
    }

    // V1.0.5: Exact algorithmic verification of Format-WindowsArgvString -> CommandLineToArgvW round-trip across all 8 edge classes
    function formatWindowsArgvJs(args: string[]): string {
      if (!args || args.length === 0) return '';
      const parts: string[] = [];
      for (const rawArg of args) {
        const a = String(rawArg ?? '');
        if (a === '') {
          parts.push('""');
        } else if (!/[\s"]/.test(a)) {
          parts.push(a);
        } else {
          let out = '"';
          let bsCount = 0;
          for (let i = 0; i < a.length; i++) {
            const ch = a[i];
            if (ch === '\\') {
              bsCount++;
            } else if (ch === '"') {
              out += '\\'.repeat(bsCount * 2 + 1) + '"';
              bsCount = 0;
            } else {
              if (bsCount > 0) {
                out += '\\'.repeat(bsCount);
                bsCount = 0;
              }
              out += ch;
            }
          }
          if (bsCount > 0) {
            out += '\\'.repeat(bsCount * 2);
          }
          out += '"';
          parts.push(out);
        }
      }
      return parts.join(' ');
    }
    function parseWindowsCommandLineJs(cmd: string): string[] {
      const out: string[] = [];
      let i = 0;
      while (i < cmd.length) {
        while (i < cmd.length && (cmd[i] === ' ' || cmd[i] === '\t')) i++;
        if (i >= cmd.length) break;
        let arg = '';
        let inQuotes = false;
        while (i < cmd.length) {
          if (!inQuotes && (cmd[i] === ' ' || cmd[i] === '\t')) break;
          if (cmd[i] === '\\') {
            let bs = 0;
            while (i < cmd.length && cmd[i] === '\\') {
              bs++;
              i++;
            }
            if (i < cmd.length && cmd[i] === '"') {
              arg += '\\'.repeat(Math.floor(bs / 2));
              if (bs % 2 === 1) {
                arg += '"';
                i++;
              } else {
                inQuotes = !inQuotes;
                i++;
              }
            } else {
              arg += '\\'.repeat(bs);
            }
          } else if (cmd[i] === '"') {
            inQuotes = !inQuotes;
            i++;
          } else {
            arg += cmd[i];
            i++;
          }
        }
        out.push(arg);
      }
      return out;
    }
    const roundTripSampleArgs = [
      '-SamAttRoot',
      'D:\\WebApps\\Sam_Att',
      '-DeploymentsDir',
      '',
      '-SpaceOnly',
      '   ',
      '-SpacedPath',
      'C:\\Program Files\\Sam Att\\Deploy Dir',
      '-QuotedVal',
      'arg "quoted" value',
      '-TrailingSlashSpaced',
      'C:\\Dir With Space\\',
      '-TrailingSlashPlain',
      'C:\\PlainDir\\',
      '-UnicodePath',
      'C:\\Temp\\SamAtt_\u0e17\u0e14\u0e2a\u0e2d\u0e1a_\u03b1\u03b2',
      '-DryRun',
      '-Json',
    ];
    const encodedCmdLine = formatWindowsArgvJs(roundTripSampleArgs);
    assert.ok(encodedCmdLine.includes('-DeploymentsDir "" -SpaceOnly "   "'), 'Empty and whitespace-only args must be serialized as "" and "   "');
    assert.deepEqual(
      parseWindowsCommandLineJs(encodedCmdLine),
      roundTripSampleArgs,
      'Format-WindowsArgvString must round-trip all 8 Windows argv edge cases losslessly through CommandLineToArgvW rules'
    );

    // V1.0.6: Node.js argv round-trip indexing (slice(1) for node -e, slice(2) for script file), PS 5.1 JSON object parsing, and Targeted Gate 7n CI harness
    assert.equal(
      upgradeCiSrc.includes('@(($nodeArgvRes.StdOut | Out-String).Trim() | ConvertFrom-Json)'),
      false,
      'scripts/Test_Windows_Upgrade_CI.ps1 must NEVER wrap top-level ConvertFrom-Json array output in @(...) on PS 5.1 (CI #159 regression guard)'
    );
    assert.equal(
      upgradeCiSrc.includes('console.log(JSON.stringify(process.argv.slice(2).map('),
      false,
      'scripts/Test_Windows_Upgrade_CI.ps1 must NOT use process.argv.slice(2) with node -e -- (user args begin at slice(1))'
    );
    for (const v106Marker of [
      'const args = process.argv.slice(1);',
      'const args = process.argv.slice(2);',
      'probe_argv_roundtrip.cjs',
      'Node-Eval',
      'Node-Script',
      '[int]$nodeArgvObj.argc -eq $nodeArgvProbeInputs.Count',
    ]) {
      assert.ok(
        upgradeCiSrc.includes(v106Marker),
        `scripts/Test_Windows_Upgrade_CI.ps1 missing V1.0.6 dual-mode Node argv round-trip marker: ${v106Marker}`
      );
    }

    const targetedGate7nPath = path.resolve(repoRoot, 'scripts/Test_Gate7n_Targeted_CI.ps1');
    assert.equal(fs.existsSync(targetedGate7nPath), true, 'Missing scripts/Test_Gate7n_Targeted_CI.ps1');
    const targetedGate7nBuf = fs.readFileSync(targetedGate7nPath);
    const targetedGate7nSrc = targetedGate7nBuf.toString('utf8');
    assert.equal(
      targetedGate7nBuf[0] === 0xef && targetedGate7nBuf[1] === 0xbb && targetedGate7nBuf[2] === 0xbf,
      false,
      'scripts/Test_Gate7n_Targeted_CI.ps1 must not contain UTF-8 BOM'
    );
    for (let i = 0; i < targetedGate7nBuf.length; i++) {
      assert.ok(
        targetedGate7nBuf[i] <= 0x7f,
        `scripts/Test_Gate7n_Targeted_CI.ps1 must be strict 7-bit ASCII (byte 0x${targetedGate7nBuf[i].toString(16)} at offset ${i})`
      );
    }
    assert.equal(targetedGate7nSrc.includes('::new('), false, 'scripts/Test_Gate7n_Targeted_CI.ps1 must not use ::new( syntax');
    assert.ok(
      targetedGate7nSrc.includes('[int]$Iterations = 3') &&
        targetedGate7nSrc.includes('const args = process.argv.slice(1);') &&
        targetedGate7nSrc.includes('const args = process.argv.slice(2);') &&
        targetedGate7nSrc.includes('7n-04c-14-DbPreflightFailure') &&
        targetedGate7nSrc.includes('AfterWorkerBootstrapRefresh'),
      'scripts/Test_Gate7n_Targeted_CI.ps1 must execute full Gate 7n matrix (3x default) with both Node argv modes'
    );
    assert.ok(
      ciYaml.includes('"scripts\\Test_Gate7n_Targeted_CI.ps1"') &&
        ciYaml.includes('scripts\\Test_Gate7n_Targeted_CI.ps1 -WorkspaceRoot $PWD.Path -NodeExecutablePath $ciNodeExe -ExpectedNodeVersion "v26.13.1" -Iterations 3') &&
        ciYaml.includes('GATE7N_TARGETED_CI_FAILED'),
      '.github/workflows/ci.yml must AST-validate and run targeted 3x Gate 7n acceptance before the full Windows Upgrade Harness'
    );
    assert.ok(
      ciYaml.indexOf('Targeted Windows PowerShell 5.1 Gate 7n Acceptance (3x Repeat)') <
        ciYaml.indexOf('Run Real Windows Production Upgrade Pipeline Regression Harness'),
      '.github/workflows/ci.yml must run Targeted Gate 7n strictly BEFORE full Upgrade Harness without replacing it'
    );

    // Live Node.js child_process round-trip verification for BOTH invocation modes (node -e -- and node probe.cjs)
    const node8Cases = [
      '',
      '   ',
      'C:\\Program Files\\Sam Att\\Deploy Dir',
      'arg "quoted" value',
      'C:\\Dir With Space\\',
      'C:\\PlainDir\\',
      'D:\\WebApps\\Sam_Att',
      'C:\\Temp\\SamAtt_\u0e17\u0e14\u0e2a\u0e2d\u0e1a_\u03b1\u03b2',
    ];
    const evalProbeJs =
      'const args = process.argv.slice(1); console.log(JSON.stringify({ mode: "eval", argc: args.length, argv: args.map(s => Buffer.from(s, "utf8").toString("base64")) }));';
    const evalProc = spawnSync(process.execPath, ['-e', evalProbeJs, '--', ...node8Cases], { encoding: 'utf8' });
    assert.equal(evalProc.status, 0, `node -e argv probe must exit 0: ${evalProc.stderr}`);
    const evalParsed = JSON.parse((evalProc.stdout || '').trim());
    assert.equal(evalParsed.mode, 'eval');
    assert.equal(evalParsed.argc, 8);
    assert.equal(evalParsed.argv.length, 8);
    assert.deepEqual(
      evalParsed.argv.map((b: string) => Buffer.from(b, 'base64').toString('utf8')),
      node8Cases
    );

    const tmpProbeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam-att-v106-argv-'));
    try {
      const probeCjs = path.join(tmpProbeDir, 'probe_argv_roundtrip.cjs');
      fs.writeFileSync(
        probeCjs,
        'const args = process.argv.slice(2);\nconsole.log(JSON.stringify({ mode: "script", argc: args.length, argv: args.map(s => Buffer.from(s, "utf8").toString("base64")) }));\n',
        'utf8'
      );
      const scriptProc = spawnSync(process.execPath, [probeCjs, ...node8Cases], { encoding: 'utf8' });
      assert.equal(scriptProc.status, 0, `node probe.cjs argv probe must exit 0: ${scriptProc.stderr}`);
      const scriptParsed = JSON.parse((scriptProc.stdout || '').trim());
      assert.equal(scriptParsed.mode, 'script');
      assert.equal(scriptParsed.argc, 8);
      assert.equal(scriptParsed.argv.length, 8);
      assert.deepEqual(
        scriptParsed.argv.map((b: string) => Buffer.from(b, 'base64').toString('utf8')),
        node8Cases
      );
    } finally {
      fs.rmSync(tmpProbeDir, { recursive: true, force: true });
    }

    // V1.0.7: Scoped Robocopy exclusions (AppRoot vs SourceSubtree), VerifiedFileCount > 0 parity, package completeness, copy policy regression tests, and dispatchable Gate 7n workflow
    for (const v107BootMarker of [
      '[ValidateSet("AppRoot", "SourceSubtree")]',
      '[string]$CopyScope = "AppRoot"',
      'function Assert-SamAttPrebuiltPackageComplete',
      'VerifiedFileCount = $verifiedCount',
      'Duplicate normalized path',
      '"CopyScope"',
    ]) {
      assert.ok(
        bootstrapSrc38.includes(v107BootMarker),
        `scripts/BootstrapRuntime.ps1 missing V1.0.7 marker: ${v107BootMarker}`
      );
    }
    assert.ok(
      upgSafeSrc.includes('file-integrity-manifest.json verified 0 file entries (must be > 0)') &&
        upgSafeSrc.includes('VerifiedFileCount = $vCount') &&
        upgSafeSrc.includes('Duplicate normalized path') &&
        upgSafeSrc.includes('[string]$CopyScope = "AppRoot"'),
      'scripts/Upgrade_Production_Safe.ps1 must fail closed on 0 verified manifest entries, preserve VerifiedFileCount/FileCount parity, reject duplicate paths, and support scoped CopyScope'
    );
    for (const [label, scriptSrc] of [
      ['scripts/Test_Gate7n_Targeted_CI.ps1', targetedGate7nSrc],
      ['scripts/Test_Windows_Upgrade_CI.ps1', upgradeCiSrc],
    ] as const) {
      for (const marker of [
        '-CopyScope SourceSubtree',
        '7n-02c-copy-policy',
        'Assert-SamAttPrebuiltPackageComplete',
        'verifiedFileCount -gt 0',
        '7n-04c-08b-EmptyIntegrityManifest',
        'DuplicateNormalizedPath',
      ]) {
        assert.ok(scriptSrc.includes(marker), `${label} missing V1.0.7 regression marker: ${marker}`);
      }
      assert.equal(
        /Invoke-SamAttRobocopyMirror\s+-SourceDir\s+\(Join-Path\s+\$WorkspaceRoot\s+"backend\\src"\)(?![^\r\n]*-CopyScope\s+SourceSubtree)/.test(
          scriptSrc
        ),
        false,
        `${label} must NEVER copy backend\\src without -CopyScope SourceSubtree (prevents AppRoot Config exclusion from stripping backend\\src\\config\\env.ts)`
      );
    }
    const targetedWfPath = path.resolve(repoRoot, '.github/workflows/gate7n-targeted.yml');
    assert.equal(fs.existsSync(targetedWfPath), true, 'Missing .github/workflows/gate7n-targeted.yml');
    const targetedWfSrc = fs.readFileSync(targetedWfPath, 'utf8');
    assert.ok(
      targetedWfSrc.includes('workflow_dispatch:') &&
        targetedWfSrc.includes('runs-on: windows-latest') &&
        targetedWfSrc.includes("node-version: '26.13.1'") &&
        targetedWfSrc.includes('Test_Gate7n_Targeted_CI.ps1'),
      '.github/workflows/gate7n-targeted.yml must provide independently dispatchable Windows PS 5.1 Targeted Gate 7n verification'
    );

    // V1.0.8: Authentic Release Provenance, Deterministic Real Git Commit Ancestry & Live cli-stage.ts Matrix Verification
    const fixtureHelperPath = path.resolve(repoRoot, 'scripts/Gate7nFixtureHelper.ps1');
    assert.equal(fs.existsSync(fixtureHelperPath), true, 'Missing shared scripts/Gate7nFixtureHelper.ps1');
    const fixtureHelperBuf = fs.readFileSync(fixtureHelperPath);
    const fixtureHelperSrc = fixtureHelperBuf.toString('utf8');
    assert.equal(
      fixtureHelperBuf[0] === 0xef && fixtureHelperBuf[1] === 0xbb && fixtureHelperBuf[2] === 0xbf,
      false,
      'scripts/Gate7nFixtureHelper.ps1 must not contain UTF-8 BOM'
    );
    for (let i = 0; i < fixtureHelperBuf.length; i++) {
      assert.ok(
        fixtureHelperBuf[i] <= 0x7f,
        `scripts/Gate7nFixtureHelper.ps1 must be strict 7-bit ASCII (byte 0x${fixtureHelperBuf[i].toString(16)} at offset ${i})`
      );
    }
    assert.equal(fixtureHelperSrc.includes('::new('), false, 'scripts/Gate7nFixtureHelper.ps1 must not use ::new( syntax');
    for (const helperFn of [
      'function New-SamAttGate7nGitHistoryFixture',
      'function Write-SamAttGate7nApprovedReleasesPolicy',
      'function Write-SamAttGate7nInstalledReleaseManifest',
      'function New-SamAttGate7nPrebuiltZipVariant',
      'function New-SamAttGate7nSignedAncestryProof',
      'function Get-SamAttGate7nPackageDirectorySnapshot',
      'function New-SamAttGate7nIntegrityManifest',
      'function New-SamAttGate7nGoldenPackage',
      'function New-SamAttGate7nClonedFaultZip',
    ]) {
      assert.ok(fixtureHelperSrc.includes(helperFn), `scripts/Gate7nFixtureHelper.ps1 missing ${helperFn}`);
    }
    for (const [label, scriptSrc] of [
      ['scripts/Gate7nFixtureHelper.ps1', fixtureHelperSrc],
      ['scripts/Test_Gate7n_Targeted_CI.ps1', targetedGate7nSrc],
      ['scripts/Test_Windows_Upgrade_CI.ps1', upgradeCiSrc],
    ] as const) {
      assert.equal(
        scriptSrc.includes('New-SamAttGate7nLightNegZipFixture'),
        false,
        `${label} must NOT retain V1.0.8 incomplete New-SamAttGate7nLightNegZipFixture builder (CI #162 root cause)`
      );
    }
    assert.ok(
      fixtureHelperSrc.includes('"express"') &&
        fixtureHelperSrc.includes('Invoke-SamAttRobocopyMirror') &&
        fixtureHelperSrc.includes('BaselineSnapshot') &&
        fixtureHelperSrc.includes('Assert-SamAttPrebuiltPackageComplete'),
      'scripts/Gate7nFixtureHelper.ps1 must construct a complete Golden Package (with express + transitive deps) and verify clone snapshot parity'
    );
    assert.ok(
      ciYaml.includes('"scripts\\Gate7nFixtureHelper.ps1"') &&
        bootstrapSrc38.includes('"scripts\\Gate7nFixtureHelper.ps1"') &&
        bootstrapSrc38.includes('[string]$GitRepoDir = ""') &&
        bootstrapSrc38.includes('[switch]$NoGitHubCompare'),
      'scripts/Gate7nFixtureHelper.ps1 and GitRepoDir/NoGitHubCompare forwarding must be registered in ci.yml and BootstrapRuntime.ps1'
    );
    assert.ok(
      upgSafeSrc.includes('[AllowEmptyString()][string]$GitRepoDir = ""') &&
        upgSafeSrc.includes('[switch]$NoGitHubCompare') &&
        upgSafeSrc.includes('INVALID_RELEASE_PROVENANCE') &&
        upgSafeSrc.includes('$ancInvokeParams["GitRepoDir"] = $GitRepoDir') &&
        upgSafeSrc.includes('$ancInvokeParams["NoGitHubCompare"] = $true') &&
        upgSafeSrc.includes('Assert-SamAttPathNoReparsePointHierarchy -TargetPath $GitRepoDir -FailureCode "ORDERING_UNPROVABLE"') &&
        upgSafeSrc.includes('customGitRepoUsed') &&
        upgSafeSrc.includes('githubCompareDisabled'),
      'scripts/Upgrade_Production_Safe.ps1 must enforce INVALID_RELEASE_PROVENANCE in Check 1, harden -GitRepoDir against reparse points, and audit customGitRepoUsed/githubCompareDisabled in Check 2'
    );
    assert.ok(
      targetedWfSrc.includes('Run Targeted Windows PowerShell 5.1 Gate 7n Acceptance'),
      '.github/workflows/gate7n-targeted.yml must label Targeted Windows Gate 7n Acceptance step'
    );

    for (const [label, scriptSrc] of [
      ['scripts/Test_Gate7n_Targeted_CI.ps1', targetedGate7nSrc],
      ['scripts/Test_Windows_Upgrade_CI.ps1', upgradeCiSrc],
    ] as const) {
      assert.ok(
        scriptSrc.includes('Gate7nFixtureHelper.ps1') &&
          scriptSrc.includes('New-SamAttGate7nGitHistoryFixture') &&
          scriptSrc.includes('New-SamAttGate7nSignedAncestryProof') &&
          scriptSrc.includes('New-SamAttGate7nGoldenPackage') &&
          scriptSrc.includes('New-SamAttGate7nClonedFaultZip') &&
          scriptSrc.includes('GATE7N_MATRIX_FAILURES') &&
          scriptSrc.includes('7n-04c-GoldenPackageImmutability') &&
          scriptSrc.includes("missing mandatory entry 'dist/index\\.html'") &&
          scriptSrc.includes('customGitRepoUsed -eq $true') &&
          scriptSrc.includes('githubCompareDisabled -eq $true'),
        `${label} must use Golden Package + isolated clone negative helpers, failure collector, immutability guard, exact single-fault contracts, and V1.0.9 git audit assertions`
      );
      const gate7nStartIdx = scriptSrc.indexOf('7n-04a-empty-deployments');
      const gate7nSlice = gate7nStartIdx >= 0 ? scriptSrc.slice(gate7nStartIdx) : scriptSrc;
      assert.equal(
        scriptSrc.includes('gate7n-non-descendant') ||
          scriptSrc.includes('7n-04c-12-NonDescendantCommit') ||
          gate7nSlice.includes('("b" * 40)'),
        false,
        `${label} must NOT retain synthetic placeholder non-descendant commit fixtures in Gate 7n (CI #161 root cause)`
      );
      for (const v108Case of [
        '7n-04c-12a-InvalidProvenanceMissing',
        '7n-04c-12a2-InvalidProvenanceShort',
        '7n-04c-12b-UnknownCommitUnprovable',
        '7n-04c-12c-InvalidAncestryProofTampered',
        '7n-04c-12c2-InvalidAncestryProofWrongBinding',
        '7n-04c-12d-GenuineDivergedHistory',
        '7n-04c-12e-GenuineDowngradeAttempt',
        '7n-04c-12f-ValidForwardDescendantGit',
        '7n-04c-12f2-ValidForwardDescendantBoundProof',
        '7n-04c-12g-SameCommitPolicy',
        '7n-04c-13b-MissingBackupAck',
        '7n-04c-13c-ApprovedPendingDryRun',
        '7n-04c-13d-MigrationFailureIsolation',
      ]) {
        assert.ok(scriptSrc.includes(v108Case), `${label} missing V1.0.8/V1.0.9 test case: ${v108Case}`);
      }
    }

    // Live empirical Node.js + real Git verification of cli-stage.ts provenance & commit ancestry matrix (Cases A-G)
    const tsxLoaderPath = path.resolve(repoRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs');
    const cliStagePath = path.resolve(repoRoot, 'backend', 'src', 'modules', 'deployment', 'cli-stage.ts');
    assert.equal(fs.existsSync(tsxLoaderPath), true, 'Missing tsx ESM loader for live cli-stage.ts test');
    assert.equal(fs.existsSync(cliStagePath), true, 'Missing backend/src/modules/deployment/cli-stage.ts');

    const tmpV108Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam-att-v108-ancestry-'));
    try {
      const gitDir = path.join(tmpV108Dir, 'git-repo');
      const appDir = path.join(tmpV108Dir, 'App');
      const cfgDir = path.join(tmpV108Dir, 'Config');
      fs.mkdirSync(gitDir, { recursive: true });
      fs.mkdirSync(appDir, { recursive: true });
      fs.mkdirSync(cfgDir, { recursive: true });

      const runGit = (args: string[]): string => {
        const res = spawnSync('git', args, { cwd: gitDir, encoding: 'utf8' });
        assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
        return (res.stdout || '').trim();
      };
      runGit(['init']);
      runGit(['config', 'user.email', 'ci-v108@sam-att.local']);
      runGit(['config', 'user.name', 'SamAtt V108 CI']);

      const commitFile = (name: string, content: string, msg: string): string => {
        fs.writeFileSync(path.join(gitDir, name), content, 'utf8');
        runGit(['add', name]);
        runGit(['commit', '-m', msg]);
        return runGit(['rev-parse', 'HEAD']).toLowerCase();
      };

      const commonAncestor = commitFile('history.txt', 'v0-common\n', 'chore: common ancestor');
      const activeInstalled = commitFile('history.txt', 'v1-active\n', 'chore: active installed');
      const forwardDescendant = commitFile('history.txt', 'v2-forward\n', 'chore: forward descendant');
      runGit(['checkout', '-b', 'diverged-branch', commonAncestor]);
      const divergedCommit = commitFile('diverged.txt', 'v-diverged\n', 'chore: diverged branch commit');
      const unknownCommit = 'd'.repeat(40);
      const fakeSha256 = 'a'.repeat(64);
      const allowedRepo = 'jk9krnvb6g-ai/Sam_Att-V2-Standalone';

      fs.writeFileSync(
        path.join(appDir, 'release-manifest.json'),
        JSON.stringify(
          {
            serviceName: 'Sam_Att V2 Standalone',
            version: '2.0.0',
            releaseId: 'rel-v108-active',
            commitSha: activeInstalled,
            buildTimestamp: '2026-04-01T00:00:00Z',
            provenance: 'github-actions-ci-v108-active',
          },
          null,
          2
        ) + '\n',
        'utf8'
      );
      const envFilePath = path.join(cfgDir, '.env');
      fs.writeFileSync(envFilePath, 'JWT_SECRET=sam-att-v108-live-ancestry-secret-0123456789abcdef\n', 'utf8');

      const writePolicyFile = (
        fileName: string,
        releaseId: string,
        commitSha: string,
        provenanceMode: 'valid' | 'missing' | 'short'
      ): string => {
        const entry: Record<string, unknown> = {
          id: releaseId,
          version: '2.0.0',
          commitSha,
          releaseTag: `v2.0.0-${releaseId}`,
          allowedBranch: 'main',
          publishedAt: '2026-04-01T00:00:00Z',
          releaseCapability: 'SCANNER_TIME_V1',
          rollbackAllowed: true,
          approved: true,
          minSchemaVersion: '008',
          artifactSha256: fakeSha256,
        };
        if (provenanceMode === 'valid') {
          entry.provenance = `github-actions-ci:v108:${releaseId}`;
        } else if (provenanceMode === 'short') {
          entry.provenance = 'ab';
        }
        const pPath = path.join(tmpV108Dir, fileName);
        fs.writeFileSync(
          pPath,
          JSON.stringify(
            {
              schemaVersion: 1,
              allowedRepository: allowedRepo,
              allowedBranch: 'main',
              approvedReleases: [entry],
            },
            null,
            2
          ) + '\n',
          'utf8'
        );
        return pPath;
      };

      const parseLastJsonLine = (text: string): Record<string, unknown> | null => {
        const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        for (let i = lines.length - 1; i >= 0; i--) {
          if (lines[i].startsWith('{') && lines[i].endsWith('}')) {
            try {
              return JSON.parse(lines[i]) as Record<string, unknown>;
            } catch {
              // continue scanning earlier lines
            }
          }
        }
        return null;
      };

      const runCliStage = (args: string[]) => {
        const proc = spawnSync(
          process.execPath,
          ['--import', pathToFileURL(tsxLoaderPath).href, cliStagePath, ...args],
          { encoding: 'utf8' }
        );
        const rawOut = (proc.stdout || '').trim();
        const rawErr = (proc.stderr || '').trim();
        const parsed = parseLastJsonLine(rawOut) || parseLastJsonLine(rawErr);
        return { status: proc.status, parsed, rawOut, rawErr };
      };

      // Case A1 & A2: Invalid release provenance (missing & <3 chars) MUST fail with INVALID_RELEASE_PROVENANCE
      const polMissingProv = writePolicyFile('pol-missing-prov.json', 'rel-a1', forwardDescendant, 'missing');
      const resA1 = runCliStage([
        'verify-ancestry',
        '--policy', polMissingProv,
        '--app-dir', appDir,
        '--release-id', 'rel-a1',
        '--target-commit', forwardDescendant,
        '--git-repo-dir', gitDir,
        '--no-github-compare',
      ]);
      assert.equal(resA1.status, 1, 'Case A1 missing provenance must exit 1');
      assert.equal(resA1.parsed?.errorCode, 'INVALID_RELEASE_PROVENANCE');

      const polShortProv = writePolicyFile('pol-short-prov.json', 'rel-a2', forwardDescendant, 'short');
      const resA2 = runCliStage([
        'verify-ancestry',
        '--policy', polShortProv,
        '--app-dir', appDir,
        '--release-id', 'rel-a2',
        '--target-commit', forwardDescendant,
        '--git-repo-dir', gitDir,
        '--no-github-compare',
      ]);
      assert.equal(resA2.status, 1, 'Case A2 short provenance must exit 1');
      assert.equal(resA2.parsed?.errorCode, 'INVALID_RELEASE_PROVENANCE');

      // Case B: Authentic provenance + unknown commit -> ORDERING_UNPROVABLE
      const polUnknown = writePolicyFile('pol-unknown.json', 'rel-b', unknownCommit, 'valid');
      const resB = runCliStage([
        'verify-ancestry',
        '--policy', polUnknown,
        '--app-dir', appDir,
        '--release-id', 'rel-b',
        '--target-commit', unknownCommit,
        '--git-repo-dir', gitDir,
        '--no-github-compare',
      ]);
      assert.equal(resB.status, 1, 'Case B unknown commit must exit 1');
      assert.equal(resB.parsed?.errorCode, 'ORDERING_UNPROVABLE');

      // Case F1: Authentic provenance + valid forward descendant via real Git merge-base -> PASS (GIT_MERGE_BASE)
      const polFwd = writePolicyFile('pol-fwd.json', 'rel-f', forwardDescendant, 'valid');
      const resF1 = runCliStage([
        'verify-ancestry',
        '--policy', polFwd,
        '--app-dir', appDir,
        '--release-id', 'rel-f',
        '--target-commit', forwardDescendant,
        '--git-repo-dir', gitDir,
        '--env-file', envFilePath,
        '--no-github-compare',
      ]);
      assert.equal(resF1.status, 0, `Case F1 forward descendant via Git must exit 0: ${resF1.rawErr}`);
      assert.equal(resF1.parsed?.ok, true);
      assert.equal(resF1.parsed?.relation, 'FORWARD_DESCENDANT');
      assert.equal(resF1.parsed?.method, 'GIT_MERGE_BASE');

      // Create real signed bound ancestry proofs for F2, C1 (tampered), and C2 (wrong binding)
      const validProofPath = path.join(tmpV108Dir, 'valid-proof.json');
      const mkValidProof = runCliStage([
        'create-ancestry-proof',
        '--policy', polFwd,
        '--installed-commit', activeInstalled,
        '--target-commit', forwardDescendant,
        '--git-repo-dir', gitDir,
        '--env-file', envFilePath,
        '--out', validProofPath,
        '--no-github-compare',
      ]);
      assert.equal(mkValidProof.status, 0, `create-ancestry-proof valid must exit 0: ${mkValidProof.rawErr}`);

      // Case F2: Authentic provenance + signed bound proof (no --git-repo-dir, offline) -> PASS (BOUND_PROOF)
      const resF2 = runCliStage([
        'verify-ancestry',
        '--policy', polFwd,
        '--app-dir', appDir,
        '--release-id', 'rel-f',
        '--target-commit', forwardDescendant,
        '--proof-file', validProofPath,
        '--env-file', envFilePath,
        '--no-github-compare',
      ]);
      assert.equal(resF2.status, 0, `Case F2 forward descendant via signed bound proof must exit 0: ${resF2.rawErr}`);
      assert.equal(resF2.parsed?.ok, true);
      assert.equal(resF2.parsed?.relation, 'FORWARD_DESCENDANT');
      assert.equal(resF2.parsed?.method, 'BOUND_PROOF');

      // Case C1: Tampered HMAC signature -> INVALID_ANCESTRY_PROOF
      const tamperedProofObj = JSON.parse(fs.readFileSync(validProofPath, 'utf8'));
      tamperedProofObj.hmacSignature = '0'.repeat(64);
      const tamperedProofPath = path.join(tmpV108Dir, 'tampered-proof.json');
      fs.writeFileSync(tamperedProofPath, JSON.stringify(tamperedProofObj, null, 2) + '\n', 'utf8');
      const resC1 = runCliStage([
        'verify-ancestry',
        '--policy', polFwd,
        '--app-dir', appDir,
        '--release-id', 'rel-f',
        '--target-commit', forwardDescendant,
        '--proof-file', tamperedProofPath,
        '--env-file', envFilePath,
        '--no-github-compare',
      ]);
      assert.equal(resC1.status, 1, 'Case C1 tampered HMAC proof must exit 1');
      assert.equal(resC1.parsed?.errorCode, 'INVALID_ANCESTRY_PROOF');

      // Case C2: Valid HMAC proof signed for wrong commit pair (commonAncestor -> activeInstalled) -> INVALID_ANCESTRY_PROOF
      const wrongBindProofPath = path.join(tmpV108Dir, 'wrong-bind-proof.json');
      const mkWrongBind = runCliStage([
        'create-ancestry-proof',
        '--policy', polFwd,
        '--installed-commit', commonAncestor,
        '--target-commit', activeInstalled,
        '--git-repo-dir', gitDir,
        '--env-file', envFilePath,
        '--out', wrongBindProofPath,
        '--no-github-compare',
      ]);
      assert.equal(mkWrongBind.status, 0, `create-ancestry-proof wrong-bind must exit 0: ${mkWrongBind.rawErr}`);
      const resC2 = runCliStage([
        'verify-ancestry',
        '--policy', polFwd,
        '--app-dir', appDir,
        '--release-id', 'rel-f',
        '--target-commit', forwardDescendant,
        '--proof-file', wrongBindProofPath,
        '--env-file', envFilePath,
        '--no-github-compare',
      ]);
      assert.equal(resC2.status, 1, 'Case C2 wrong commit binding proof must exit 1');
      assert.equal(resC2.parsed?.errorCode, 'INVALID_ANCESTRY_PROOF');

      // Case D: Authentic provenance + genuine diverged branch commit -> HISTORY_DIVERGED
      const polDiverged = writePolicyFile('pol-diverged.json', 'rel-d', divergedCommit, 'valid');
      const resD = runCliStage([
        'verify-ancestry',
        '--policy', polDiverged,
        '--app-dir', appDir,
        '--release-id', 'rel-d',
        '--target-commit', divergedCommit,
        '--git-repo-dir', gitDir,
        '--no-github-compare',
      ]);
      assert.equal(resD.status, 1, 'Case D diverged commit must exit 1');
      assert.equal(resD.parsed?.errorCode, 'HISTORY_DIVERGED');

      // Case E: Authentic provenance + genuine older ancestor commit -> DOWNGRADE_NOT_ALLOWED
      const polDowngrade = writePolicyFile('pol-downgrade.json', 'rel-e', commonAncestor, 'valid');
      const resE = runCliStage([
        'verify-ancestry',
        '--policy', polDowngrade,
        '--app-dir', appDir,
        '--release-id', 'rel-e',
        '--target-commit', commonAncestor,
        '--git-repo-dir', gitDir,
        '--no-github-compare',
      ]);
      assert.equal(resE.status, 1, 'Case E older ancestor commit must exit 1');
      assert.equal(resE.parsed?.errorCode, 'DOWNGRADE_NOT_ALLOWED');

      // Case G: Authentic provenance + same commit -> NO_UPDATE_AVAILABLE
      const polSame = writePolicyFile('pol-same.json', 'rel-g', activeInstalled, 'valid');
      const resG = runCliStage([
        'verify-ancestry',
        '--policy', polSame,
        '--app-dir', appDir,
        '--release-id', 'rel-g',
        '--target-commit', activeInstalled,
        '--git-repo-dir', gitDir,
        '--no-github-compare',
      ]);
      assert.equal(resG.status, 1, 'Case G same commit must exit 1');
      assert.equal(resG.parsed?.errorCode, 'NO_UPDATE_AVAILABLE');
    } finally {
      fs.rmSync(tmpV108Dir, { recursive: true, force: true });
    }
  });

  await t.test('39. Master Hotfix V1.0.10: full harness child-process env isolation, shared Gate 7n DB fixture & sanitized diagnostics remain enforced', () => {
    const bootPath = path.join(repoRoot, 'scripts', 'BootstrapRuntime.ps1');
    const helperPath = path.join(repoRoot, 'scripts', 'Gate7nFixtureHelper.ps1');
    const targetedPath = path.join(repoRoot, 'scripts', 'Test_Gate7n_Targeted_CI.ps1');
    const fullPath = path.join(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1');
    const upgSafePath = path.join(repoRoot, 'scripts', 'Upgrade_Production_Safe.ps1');
    const cliMigratePath = path.join(repoRoot, 'backend', 'src', 'database', 'cli-migrate.ts');
    const cliPreflightPath = path.join(repoRoot, 'backend', 'src', 'database', 'cli-preflight.ts');

    for (const psPath of [bootPath, helperPath, targetedPath, fullPath, upgSafePath]) {
      const buf = fs.readFileSync(psPath);
      const src = buf.toString('utf8');
      assert.ok(
        !(buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf),
        `${path.relative(repoRoot, psPath)} must remain UTF-8 without BOM`
      );
      for (let i = 0; i < buf.length; i++) {
        assert.ok(
          buf[i] <= 0x7f,
          `${path.relative(repoRoot, psPath)} must remain strict 7-bit ASCII (byte 0x${buf[i].toString(16)} at offset ${i})`
        );
      }
      assert.equal(src.includes('\uFEFF'), false, `${path.relative(repoRoot, psPath)} must not contain BOM`);
    }
    for (const strictPsPath of [helperPath, targetedPath]) {
      const strictSrc = fs.readFileSync(strictPsPath, 'utf8');
      assert.equal(strictSrc.includes('::new('), false, `${path.relative(repoRoot, strictPsPath)} must not use ::new( syntax`);
    }

    const bootSrc = fs.readFileSync(bootPath, 'utf8');
    const helperSrc = fs.readFileSync(helperPath, 'utf8');
    const targetedSrc = fs.readFileSync(targetedPath, 'utf8');
    const fullSrc = fs.readFileSync(fullPath, 'utf8');
    const upgSafeSrc = fs.readFileSync(upgSafePath, 'utf8');
    const cliMigSrc = fs.readFileSync(cliMigratePath, 'utf8');
    const cliPreSrc = fs.readFileSync(cliPreflightPath, 'utf8');

    // BootstrapRuntime child-process env isolation
    assert.ok(
      bootSrc.includes('[hashtable]$EnvironmentOverrides = $null') &&
        bootSrc.includes('[string[]]$ClearEnvironmentVariables = @()') &&
        bootSrc.includes('[switch]$IsolateSamAttEnvironment') &&
        bootSrc.includes('$psi.EnvironmentVariables.Remove('),
      'BootstrapRuntime.ps1 Invoke-SamAttNativeCommand must support case-insensitive child-process env isolation'
    );

    // Upgrade_Production_Safe case-insensitive env scrubbing including SAM_ATT_DATA_MODE
    assert.ok(
      upgSafeSrc.includes('"SAM_ATT_DATA_MODE"') &&
        upgSafeSrc.includes('StringComparison]::OrdinalIgnoreCase'),
      'Upgrade_Production_Safe.ps1 Invoke-SamAttNodeCliWithEnv must scrub conflicting env vars case-insensitively'
    );

    // Shared Gate7nFixtureHelper isolated DB seeding + post-seed verification + sanitized env diagnostics
    assert.ok(
      helperSrc.includes('function Get-SamAttGate7nSanitizedEnvDiagnostics') &&
        helperSrc.includes('function Write-SamAttGate7nEnvDiagnostics') &&
        helperSrc.includes('function Initialize-SamAttGate7nIsolatedDatabase') &&
        helperSrc.includes('function Invoke-SamAttGate7nIsolatedNodeDbCheck') &&
        helperSrc.includes('GATE7N_PARENT_ENV_MUTATED') &&
        helperSrc.includes('GATE7N_POSTCHECK_WRONG_ENGINE') &&
        helperSrc.includes('GATE7N_POSTCHECK_PENDING_007'),
      'Gate7nFixtureHelper.ps1 must expose shared sanitized diagnostics, isolated DB fixture init, and post-seed verification'
    );

    // Both harnesses MUST use the shared helper instead of ad-hoc inline 4-var Gate 7n seed blocks missing NODE_ENV
    for (const [label, harnessSrc] of [
      ['Test_Gate7n_Targeted_CI.ps1', targetedSrc],
      ['Test_Windows_Upgrade_CI.ps1', fullSrc],
    ] as const) {
      assert.ok(
        harnessSrc.includes('Initialize-SamAttGate7nIsolatedDatabase') &&
          harnessSrc.includes('Invoke-SamAttGate7nIsolatedNodeDbCheck') &&
          harnessSrc.includes('Write-SamAttGate7nEnvDiagnostics'),
        `${label} must use shared Gate7nFixtureHelper DB seeding, extracted package check, and env diagnostics`
      );
      assert.equal(
        harnessSrc.includes('Save-SamAttProcessEnvSnapshot -Names @("SAM_ATT_ENV_PATH", "SAM_ATT_DB_ENGINE", "SAM_ATT_SQLITE_PATH", "SAM_ATT_TEST_ISOLATION")'),
        false,
        `${label} must not retain incomplete Gate 7n env snapshot missing NODE_ENV and SAM_ATT_DATA_MODE`
      );
    }

    // Full harness emits sanitized env diagnostics at all required boundary transitions
    for (const marker of [
      'FullHarness-Test9-Start',
      'FullHarness-PostTest9-BeforeGate7l',
      'FullHarness-Gate7l-Start',
      'FullHarness-Gate7m-Start',
      'FullHarness-Gate7n-Start',
      'FullHarness-Before-7n-04b',
    ]) {
      assert.ok(
        fullSrc.includes(marker),
        `Test_Windows_Upgrade_CI.ps1 must emit sanitized env diagnostics at '${marker}'`
      );
    }

    // CLI migrate & preflight surface sanitized internalDiagnosticMessage + effectiveEnvironment with redactSecretsFromText
    assert.ok(
      cliMigSrc.includes('internalDiagnosticMessage') &&
        cliMigSrc.includes('redactSecretsFromText') &&
        cliMigSrc.includes('effectiveEnvironment'),
      'cli-migrate.ts must surface redacted diagnostic and effective environment telemetry'
    );
    assert.ok(
      cliPreSrc.includes('internalDiagnosticMessage') &&
        cliPreSrc.includes('redactSecretsFromText') &&
        cliPreSrc.includes('effectiveEnvironment'),
      'cli-preflight.ts must surface redacted diagnostic and effective environment telemetry'
    );
  });

  await t.test('40. Master Hotfix V1.0.11: Staging Result JSON Contract parity, LIVE-12/LIVE-13 hardening & targeted contract acceptance remain enforced', () => {
    const readPs = (rel: string) => {
      const full = path.resolve(repoRoot, rel);
      assert.equal(fs.existsSync(full), true, `Missing required script: ${rel}`);
      const buf = fs.readFileSync(full);
      assert.equal(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, false, `${rel} must not have UTF-8 BOM`);
      for (let i = 0; i < buf.length; i++) {
        assert.ok(buf[i] <= 0x7f, `${rel} must remain 7-bit ASCII (byte 0x${buf[i].toString(16)} at ${i})`);
      }
      const text = buf.toString('utf8');
      if (['scripts/Test_Live_Lifecycle_CI.ps1', 'scripts/migration/Deploy_Sam_Att.ps1', 'scripts/Upgrade_Production_Safe.ps1', 'scripts/Test_Staging_Contract_And_Live_CI.ps1'].includes(rel)) {
        assert.equal(text.includes('::new('), false, `${rel} must use New-Object instead of ::new(`);
      }
      return text;
    };

    const bootstrapSrc = readPs('scripts/BootstrapRuntime.ps1');
    const stageBuildSrc = readPs('scripts/Stage_Build_Sam_Att.ps1');
    const liveCiSrc = readPs('scripts/Test_Live_Lifecycle_CI.ps1');
    const deploySrc = readPs('scripts/migration/Deploy_Sam_Att.ps1');
    const upgSafeSrc = readPs('scripts/Upgrade_Production_Safe.ps1');
    const upgradeCiSrc = readPs('scripts/Test_Windows_Upgrade_CI.ps1');
    const contractCiSrc = readPs('scripts/Test_Staging_Contract_And_Live_CI.ps1');
    const ciYaml = fs.readFileSync(path.resolve(repoRoot, '.github/workflows/ci.yml'), 'utf8');

    // Shared validator & diagnostics helpers in BootstrapRuntime.ps1
    for (const marker of [
      'function Get-SamAttStagingResultDiagnostics',
      'function Assert-SamAttStagingResultContract',
      'STAGING_CONTRACT_MISSING_FIELD',
      'STAGING_CONTRACT_INVALID_BOOL_TYPE',
      'STAGING_CONTRACT_UNKNOWN_PACKAGE_MODE',
      'STAGING_CONTRACT_CONTRADICTION',
      'STAGING_CONTRACT_INTEGRITY_FAILED',
      'STAGING_CONTRACT_PROVENANCE_FAILED',
      'STAGING_CONTRACT_STALE_MISMATCH',
    ]) {
      assert.ok(bootstrapSrc.includes(marker), `BootstrapRuntime.ps1 missing V1.0.11 staging contract marker: ${marker}`);
    }

    // Producer canonical schema preserved
    for (const prodField of [
      'packageMode              = $pkgClassification.Mode',
      'prebuiltVerified         = [bool]$pkgClassification.IsPrebuilt',
      'selfContained            = [bool]$pkgClassification.IsSelfContained',
      'metadataVerificationMode = $metadataVerifyResult.Mode',
      'provenanceVerified       = [bool]$metadataVerifyResult.ProvenanceVerified',
      'scannerManifestVerified  = [bool]$metadataVerifyResult.ScannerManifestVerified',
    ]) {
      assert.ok(stageBuildSrc.includes(prodField), `Stage_Build_Sam_Att.ps1 must preserve canonical result field: ${prodField}`);
    }

    // Consumer fix in LIVE-12 & hardened consumers across Deploy_Sam_Att / Upgrade_Production_Safe / Test_Windows_Upgrade_CI
    assert.equal(
      /stageMeta\w*\s*\.\s*isPrebuilt\b/i.test(liveCiSrc),
      false,
      'Test_Live_Lifecycle_CI.ps1 must NEVER reference non-existent .isPrebuilt on staging result JSON'
    );
    assert.equal(/stageMeta\w*\s*\.\s*isPrebuilt\b/i.test(deploySrc), false, 'Deploy_Sam_Att.ps1 must not reference .isPrebuilt');
    assert.equal(/stageMeta\w*\s*\.\s*isPrebuilt\b/i.test(upgSafeSrc), false, 'Upgrade_Production_Safe.ps1 must not reference .isPrebuilt');

    for (const liveMarker of [
      'Get-SamAttStagingResultDiagnostics',
      '$stageMeta12.prebuiltVerified -is [bool]',
      '$stageMeta12.selfContained -is [bool]',
      'Assert-SamAttStagingResultContract',
      '[Stage 3/6] Verified Prebuilt Path B',
      '[Stage 4c/6] Running Production Vite Build',
      '$caseAObj.packageMode -ceq "VERIFIED_SELF_CONTAINED"',
    ]) {
      assert.ok(liveCiSrc.includes(liveMarker), `Test_Live_Lifecycle_CI.ps1 missing LIVE-12/LIVE-13 contract/diagnostic marker: ${liveMarker}`);
    }

    assert.ok(deploySrc.includes('Assert-SamAttStagingResultContract'), 'Deploy_Sam_Att.ps1 must validate Assert-SamAttStagingResultContract');
    assert.ok(upgSafeSrc.includes('Assert-SamAttStagingResultContract'), 'Upgrade_Production_Safe.ps1 must validate Assert-SamAttStagingResultContract');
    assert.ok(
      upgradeCiSrc.includes('WINCI_TEST6_STAGING_CONTRACT_FAILED') && upgradeCiSrc.includes('WINCI_TEST9C_STAGING_CONTRACT_FAILED'),
      'Test_Windows_Upgrade_CI.ps1 must validate Assert-SamAttStagingResultContract on Tests 6/7 and 9c'
    );

    // Targeted contract harness covers 3 positive modes & all 10 negative cases + optional live subset
    for (const cMarker of [
      'SC-NEG-01-MissingPackageMode',
      'SC-NEG-02-MissingPrebuiltVerified',
      'SC-NEG-03-MissingSelfContained',
      'SC-NEG-04-NullBooleanField',
      'SC-NEG-05a-StringBooleanType',
      'SC-NEG-06a-ContradictionSourceWithPrebuilt',
      'SC-NEG-07-UnknownPackageMode',
      'SC-NEG-08a-OkFalse',
      'SC-NEG-09a-ProvenanceFalse',
      'SC-NEG-10a-StaleCommitMismatch',
      '-RunLiveLifecycleSubset',
    ]) {
      assert.ok(contractCiSrc.includes(cMarker), `Test_Staging_Contract_And_Live_CI.ps1 missing marker: ${cMarker}`);
    }

    // CI workflow registers & executes staging contract harness
    assert.ok(
      ciYaml.includes('"scripts\\Test_Staging_Contract_And_Live_CI.ps1"') &&
        ciYaml.includes('Targeted Staging Result JSON Contract Acceptance (V1.0.13)') &&
        ciYaml.includes('Execute Targeted Staging Result JSON Contract Live Subset (Self-Contained Artifact Path B)'),
      '.github/workflows/ci.yml must AST-validate and execute Test_Staging_Contract_And_Live_CI.ps1'
    );
  });

  await t.test('41. Master Hotfix V1.0.12: enforces live service lifecycle preconditions, WinSW/Node process & SCM isolation helpers, hardened LIVE-13 invariants, and fail-closed fallbacks', () => {
    const readPs = (rel: string): string => {
      const full = path.resolve(repoRoot, rel);
      const raw = fs.readFileSync(full);
      assert.equal(
        raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf,
        false,
        `${rel} must be UTF-8 without BOM`
      );
      for (let i = 0; i < raw.length; i++) {
        assert.ok(raw[i] <= 0x7f, `${rel} contains non-ASCII byte 0x${raw[i].toString(16)} at offset ${i}`);
      }
      const text = raw.toString('utf8');
      if (['scripts/Test_Live_Lifecycle_CI.ps1', 'scripts/migration/Deploy_Sam_Att.ps1', 'scripts/Upgrade_Production_Safe.ps1', 'scripts/Test_Staging_Contract_And_Live_CI.ps1'].includes(rel)) {
        assert.equal(text.includes('::new('), false, `${rel} must use New-Object instead of ::new(`);
      }
      return text;
    };

    const bootstrapSrc = readPs('scripts/BootstrapRuntime.ps1');
    const stageBuildSrc = readPs('scripts/Stage_Build_Sam_Att.ps1');
    const liveCiSrc = readPs('scripts/Test_Live_Lifecycle_CI.ps1');
    const deploySrc = readPs('scripts/migration/Deploy_Sam_Att.ps1');
    const upgSafeSrc = readPs('scripts/Upgrade_Production_Safe.ps1');
    const contractCiSrc = readPs('scripts/Test_Staging_Contract_And_Live_CI.ps1');
    const ciYaml = fs.readFileSync(path.resolve(repoRoot, '.github/workflows/ci.yml'), 'utf8');

    // Stage_Build_Sam_Att.ps1 must contain zero Windows service control calls
    assert.equal(/\b(Stop-Service|Start-Service|Restart-Service|sc\.exe)\b/i.test(stageBuildSrc), false, 'Stage_Build_Sam_Att.ps1 must contain zero service control commands');

    // Shared service isolation contract helpers in BootstrapRuntime.ps1
    for (const helperMarker of [
      'function Get-SamAttScmServiceTransitions',
      'function Get-SamAttLiveServiceSnapshot',
      'function Wait-SamAttLiveServiceReady',
      'function Assert-SamAttLiveServiceUnchanged',
      'WinSWProcessCreationUtc',
      'NodeChildIdentities',
      'SERVICE_SCM_TRANSITION_DETECTED',
      'LatestScmRecordId',
    ]) {
      assert.ok(bootstrapSrc.includes(helperMarker), `BootstrapRuntime.ps1 missing V1.0.12 service isolation helper: ${helperMarker}`);
    }

    // LIVE-12 preconditions, timeline checkpoints, Process/SCM isolation, and hardened LIVE-13 checks
    for (const liveMarker of [
      'function Write-LiveServiceStateCheckpoint',
      'After-Explicit-Stop-Before-LIVE-09',
      'LIVE-12-Precondition-Ready',
      'Wait-SamAttLiveServiceReady',
      'LIVE12_PRECONDITION_SERVICE_UNHEALTHY',
      'LIVE12_DRYRUN_SERVICE_ISOLATION_VIOLATION',
      'LIVE12_PATHB_SERVICE_ISOLATION_VIOLATION',
      'LIVE-13-Stopped-For-DB-007-Setup',
      '$caseB3Obj.migrationSummary.initialSchemaVersion -eq "007"',
      'verifiedTablesCount',
      'verifiedIndexesCount',
      'department_shift_submissions',
      'databaseRollback',
      '$caseAObj.migrationSummary.initialSchemaVersion -eq "008"',
    ]) {
      assert.ok(liveCiSrc.includes(liveMarker), `Test_Live_Lifecycle_CI.ps1 missing V1.0.12 precondition/isolation/LIVE-13 marker: ${liveMarker}`);
    }

    // Staging fallback hardening in Deploy_Sam_Att.ps1 and Upgrade_Production_Safe.ps1
    assert.ok(deploySrc.includes('"Assert-SamAttStagingResultContract"') && deploySrc.includes('UNSUPPORTED_BOOTSTRAP_RUNTIME'), 'Deploy_Sam_Att.ps1 must register & fail closed when Assert-SamAttStagingResultContract is missing');
    assert.ok(upgSafeSrc.includes('UNSUPPORTED_BOOTSTRAP_RUNTIME') && upgSafeSrc.includes('Standalone fallback missing mandatory staging result field'), 'Upgrade_Production_Safe.ps1 must fail closed without reduced fallback');

    // 8-case Service State Isolation Matrix (Cases A..H) + live active WinSW isolation subset + 3x CI execution
    for (const matrixMarker of [
      'SVC-ISO-CASE-A',
      'SVC-ISO-CASE-B-RejectImplicitStart',
      'SVC-ISO-CASE-C-DetectPidReuse',
      'SVC-ISO-CASE-D-DetectNodeChildSwap',
      'SVC-ISO-CASE-E-DetectConfigDrift',
      'SVC-ISO-CASE-F-DetectAppManifestDrift',
      'SVC-ISO-CASE-G-DetectServiceRestart',
      'SVC-ISO-CASE-H-RejectUnhealthyPrecondition',
      'LIVE-SVC-ISO-CASE-A-Iter',
      'LIVE-SVC-ISO-CASE-B-RemainStopped',
      'LIVE-SVC-ISO-CASE-D',
      'LIVE-SVC-ISO-CASE-G-DeliberateRestartDetected',
      'LIVE-SVC-ISO-CASE-H1-MissingServicePrecondition',
      'LIVE-SVC-ISO-CASE-H2-StoppedServicePrecondition',
    ]) {
      assert.ok(contractCiSrc.includes(matrixMarker), `Test_Staging_Contract_And_Live_CI.ps1 missing V1.0.12 matrix marker: ${matrixMarker}`);
    }

    assert.ok(ciYaml.includes('-Iterations 3 -RunLiveLifecycleSubset'), '.github/workflows/ci.yml must execute targeted live subset across 3 iterations');
  });

  await t.test('42. Master Hotfix V1.0.13: enforces repo-wide Windows PowerShell 5.1 cryptography compatibility, early TLS fixture regression, Live13MigrationOnly scope, and authoritative Migration 008 LIVE-13 contract parity', () => {
    const psFiles: string[] = [];
    const walkPs1 = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walkPs1(full);
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.ps1')) {
          psFiles.push(full);
        }
      }
    };
    walkPs1(path.resolve(repoRoot, 'scripts'));
    walkPs1(path.resolve(repoRoot, 'tests', 'ci'));
    assert.ok(psFiles.length >= 25, `Expected at least 25 PowerShell scripts under scripts/ and tests/ci/, got ${psFiles.length}`);

    const bannedDotNetCoreApis = [
      'ExportPkcs8PrivateKey',
      'ExportRSAPrivateKey',
      'ExportCertificatePem',
      'ExportPkcs8PrivateKeyPem',
      'ImportFromPem',
      'CreateFromPem',
      'ExportParameters',
    ];
    for (const full of psFiles) {
      const rel = path.relative(repoRoot, full);
      const raw = fs.readFileSync(full);
      assert.equal(
        raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf,
        false,
        `${rel} must be UTF-8 without BOM`
      );
      for (let i = 0; i < raw.length; i++) {
        assert.ok(raw[i] <= 0x7f, `${rel} contains non-ASCII byte 0x${raw[i].toString(16)} at offset ${i}`);
      }
      const text = raw.toString('utf8');
      const normalizedRel = rel.replace(/\\/g, '/');
      if (['scripts/Test_Live_Lifecycle_CI.ps1', 'scripts/migration/Deploy_Sam_Att.ps1', 'scripts/Upgrade_Production_Safe.ps1', 'scripts/Test_Staging_Contract_And_Live_CI.ps1'].includes(normalizedRel)) {
        assert.equal(text.includes('::new('), false, `${rel} must use New-Object instead of ::new(`);
      }
      for (const bannedApi of bannedDotNetCoreApis) {
        assert.equal(
          new RegExp(`\\b${bannedApi}\\b`).test(text),
          false,
          `${rel} contains .NET Core-only cryptography API '${bannedApi}' incompatible with Windows PowerShell 5.1`
        );
      }
    }

    const bootstrapSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');
    const contractCiSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'Test_Staging_Contract_And_Live_CI.ps1'), 'utf8');
    const liveCiSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'Test_Live_Lifecycle_CI.ps1'), 'utf8');
    const ciYaml = fs.readFileSync(path.resolve(repoRoot, '.github/workflows/ci.yml'), 'utf8');

    for (const helperFn of [
      'function Protect-SamAttTlsDiagnosticText',
      'function Test-SamAttTlsFixtureViaNode',
      'function New-SamAttSelfSignedTlsFixtureViaNode',
      'function Test-SamAttPs51CryptoApiCompatibility',
    ]) {
      assert.ok(bootstrapSrc.includes(helperFn), `BootstrapRuntime.ps1 missing V1.0.13 TLS helper: ${helperFn}`);
    }

    assert.ok(
      contractCiSrc.includes('-RunTlsFixtureRegression') &&
        contractCiSrc.includes('Invoke-Ps51TlsFixtureRegressionAcceptance') &&
        contractCiSrc.includes('New-SamAttSelfSignedTlsFixtureViaNode') &&
        contractCiSrc.includes('Test-SamAttPs51CryptoApiCompatibility'),
      'Test_Staging_Contract_And_Live_CI.ps1 must support -RunTlsFixtureRegression and use New-SamAttSelfSignedTlsFixtureViaNode'
    );
    assert.equal(
      /\bNew-SelfSignedCertificate\b/i.test(contractCiSrc),
      false,
      'Test_Staging_Contract_And_Live_CI.ps1 must NOT use New-SelfSignedCertificate or PFX/.NET RSA export APIs'
    );

    // Test_Live_Lifecycle_CI.ps1 supports Live13MigrationOnly & checks exact Migration 008 schema + preflight contract
    assert.ok(
      liveCiSrc.includes('[ValidateSet("All", "Live13MigrationOnly")][string]$TestScope = "All"') &&
        liveCiSrc.includes('$TestScope -eq "All"'),
      'Test_Live_Lifecycle_CI.ps1 must support -TestScope All / Live13MigrationOnly'
    );
    assert.equal(
      liveCiSrc.includes('verifiedTables -contains "department_shift_submissions"'),
      false,
      'Test_Live_Lifecycle_CI.ps1 must NOT assert nonexistent table department_shift_submissions'
    );
    assert.equal(
      liveCiSrc.includes('hasPendingMigrations'),
      false,
      'Test_Live_Lifecycle_CI.ps1 must NOT read non-existent property hasPendingMigrations on cli-migrate --verify-schema JSON'
    );
    for (const marker of [
      '"departments"',
      '"shift_submission_batches"',
      '"shift_submission_items"',
      '"hr_shift_batch_runs"',
      'can_submit_department_shift',
      'idx_departments_active_name',
      'uq_hsbr_idempotency',
      'idx_hsbr_period_created',
      'cli-migrate.ts"), "--check-only"',
      '@($postB3MigVerObj.pendingFiles).Count -eq 0',
      'LIVE13_CASEB3_PREFLIGHT',
    ]) {
      assert.ok(liveCiSrc.includes(marker), `Test_Live_Lifecycle_CI.ps1 missing V1.0.13 Migration 008 assertion marker: ${marker}`);
    }

    // CI workflow executes early TLS fixture regression BEFORE Gate 7n and full upgrade pipeline
    const tlsStepIdx = ciYaml.indexOf('Windows PowerShell 5.1 TLS Fixture Regression Acceptance (V1.0.13)');
    const gate7nIdx = ciYaml.indexOf('Targeted Windows PowerShell 5.1 Gate 7n Acceptance (3x Repeat)');
    const fullUpgradeIdx = ciYaml.indexOf('Run Real Windows Production Upgrade Pipeline Regression Harness (P0-01 to P0-09)');
    assert.ok(tlsStepIdx > 0, '.github/workflows/ci.yml must include Windows PowerShell 5.1 TLS Fixture Regression Acceptance (V1.0.13)');
    assert.ok(ciYaml.includes('-Iterations 3 -RunTlsFixtureRegression'), '.github/workflows/ci.yml must run -Iterations 3 -RunTlsFixtureRegression');
    assert.ok(tlsStepIdx < gate7nIdx && tlsStepIdx < fullUpgradeIdx, 'TLS fixture regression step must run BEFORE Gate 7n and full upgrade harness');
  });

  await t.test('43. Master Hotfix V1.0.14: enforces Assert-SamAttLiveDryRunResult sanitized diagnostics, LIVE-12 .env/BOUND_PROOF parity, 12-case negative matrix (Cases A..L), and targeted-live-acceptance workflow', () => {
    const readAsciiNoBom = (rel: string): string => {
      const full = path.resolve(repoRoot, rel);
      assert.ok(fs.existsSync(full), `Required file missing: ${rel}`);
      const raw = fs.readFileSync(full);
      assert.equal(raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf, false, `${rel} must be UTF-8 without BOM`);
      if (rel.toLowerCase().endsWith('.ps1')) {
        for (let i = 0; i < raw.length; i++) {
          assert.ok(raw[i] <= 0x7f, `${rel} contains non-ASCII byte 0x${raw[i].toString(16)} at offset ${i}`);
        }
      }
      return raw.toString('utf8');
    };

    const bootstrapSrc = readAsciiNoBom('scripts/BootstrapRuntime.ps1');
    const contractCiSrc = readAsciiNoBom('scripts/Test_Staging_Contract_And_Live_CI.ps1');
    const ciYaml = readAsciiNoBom('.github/workflows/ci.yml');
    const targetedWorkflow = readAsciiNoBom('.github/workflows/targeted-live-acceptance.yml');

    assert.equal(contractCiSrc.includes('::new('), false, 'Test_Staging_Contract_And_Live_CI.ps1 must strictly use New-Object');

    // BootstrapRuntime.ps1 exports Protect-SamAttDryRunDiagnosticText & Assert-SamAttLiveDryRunResult with 12-check schema
    for (const marker of [
      'function Protect-SamAttDryRunDiagnosticText',
      'function Assert-SamAttLiveDryRunResult',
      'Get-Command -Name "Assert-SamAttLiveDryRunResult"',
      'DRYRUN_PROCESS_RESULT_NULL',
      'EMPTY_DRYRUN_STDOUT',
      'MALFORMED_DRYRUN_JSON',
      'MISSING_MANDATORY_FIELDS',
      'MISSING_MANDATORY_CHECK_KEYS',
      'NON_ZERO_EXIT_CODE',
      'FALSE_GREEN_OR_FAILED_OK',
      'migrationInventoryAndPreflight',
      'lifecycleLockAvailability',
    ]) {
      assert.ok(bootstrapSrc.includes(marker), `BootstrapRuntime.ps1 missing V1.0.14 DryRun diagnostics marker: ${marker}`);
    }

    // Test_Staging_Contract_And_Live_CI.ps1 enforces LIVE-12 fixture parity, separate DryRun + Path B isolation, and all 12 Cases A..L
    for (const marker of [
      '[string]$DiagnosticOutputDir = ""',
      '"NODE_ENV=test"',
      '("SAM_ATT_HTTPS_PORT=" + $subsetHttpsPort)',
      '"SAM_ATT_DATA_MODE=REAL"',
      '("SCANNER_INGEST_SHARED_TOKEN=" + $subsetScannerToken)',
      'create-ancestry-proof',
      'Assert-SamAttLiveDryRunResult',
      'LIVE-SVC-ISO-DRYRUN-Iter',
      'LIVE-SVC-ISO-CASE-A-Iter',
      'LIVE-DRYRUN-NEG-CASE-A',
      'LIVE-DRYRUN-NEG-CASE-B',
      'LIVE-SVC-ISO-CASE-C',
      'LIVE-DRYRUN-NEG-CASE-D',
      'LIVE-SVC-ISO-CASE-D',
      'LIVE-DRYRUN-NEG-CASE-E',
      'LIVE-DRYRUN-NEG-CASE-F',
      'LIVE-DRYRUN-NEG-CASE-G',
      'LIVE-DRYRUN-NEG-CASE-H',
      'LIVE-DRYRUN-NEG-CASE-I',
      'LIVE-DRYRUN-NEG-CASE-J',
      'LIVE-DRYRUN-NEG-CASE-K',
      'LIVE-DRYRUN-NEG-CASE-L',
    ]) {
      assert.ok(contractCiSrc.includes(marker), `Test_Staging_Contract_And_Live_CI.ps1 missing V1.0.14 marker: ${marker}`);
    }
    const envBodyMatch = contractCiSrc.match(/\$envBody = @\([\s\S]*?\[System\.IO\.File\]::WriteAllText\(\$subsetPaths\.EnvFilePath/);
    assert.ok(envBodyMatch && envBodyMatch[0], 'Test_Staging_Contract_And_Live_CI.ps1 must define positive $envBody');
    assert.equal(envBodyMatch[0].includes('SAM_ATT_DATA_MODE=DEMO'), false, 'Positive LIVE-12 baseline $envBody must NOT configure SAM_ATT_DATA_MODE=DEMO');
    assert.equal(envBodyMatch[0].includes('NODE_ENV=production'), false, 'Positive LIVE-12 baseline $envBody must NOT configure NODE_ENV=production');
    assert.ok(contractCiSrc.includes('$caseFEnvBody'), 'Test_Staging_Contract_And_Live_CI.ps1 must include Negative Case F invalid .env fixture');

    // Targeted workflow configuration & explicit non-production marking
    for (const wfMarker of [
      'workflow_dispatch:',
      'runs-on: windows-latest',
      'fetch-depth: 0',
      'Test_Workflow_PowerShell_Ast.ps1',
      "node-version: '26.13.1'",
      '-RunTlsFixtureRegression',
      'Build_SamDev_V14_Package_CI.ps1',
      '-RunLiveLifecycleSubset -DiagnosticOutputDir',
      '-TestScope Live13MigrationOnly',
      'sam-att-v2-targeted-live-diagnostics',
      'NOT PRODUCTION-APPROVED',
    ]) {
      assert.ok(targetedWorkflow.includes(wfMarker), `.github/workflows/targeted-live-acceptance.yml missing marker: ${wfMarker}`);
    }

    // Main CI workflow uploads sanitized diagnostics on failure
    assert.ok(
      ciYaml.includes('-RunLiveLifecycleSubset -DiagnosticOutputDir') &&
        ciYaml.includes('sam-att-v2-targeted-live-diagnostics-ci'),
      '.github/workflows/ci.yml must capture -DiagnosticOutputDir and upload sanitized failure diagnostics'
    );
  });

  await t.test('44. Deployment Refactor V2.0 Phase 02: unified os.tmpdir() contract, harness/workflow alignment, and fail-closed security invariants', () => {
    const readUtf8NoBom = (rel: string): string => {
      const full = path.resolve(repoRoot, rel);
      assert.ok(fs.existsSync(full), `Missing file: ${rel}`);
      const raw = fs.readFileSync(full);
      assert.equal(raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf, false, `${rel} must not have UTF-8 BOM`);
      if (rel.toLowerCase().endsWith('.ps1')) {
        for (let i = 0; i < raw.length; i++) {
          assert.ok(raw[i] <= 0x7f, `${rel} contains non-ASCII byte 0x${raw[i].toString(16)} at offset ${i}`);
        }
      }
      return raw.toString('utf8');
    };

    const bootstrapSrc = readUtf8NoBom('scripts/BootstrapRuntime.ps1');
    const stagingCiSrc = readUtf8NoBom('scripts/Test_Staging_Contract_And_Live_CI.ps1');
    const liveCiSrc = readUtf8NoBom('scripts/Test_Live_Lifecycle_CI.ps1');
    const targetedWfSrc = readUtf8NoBom('.github/workflows/targeted-live-acceptance.yml');
    const mainCiWfSrc = readUtf8NoBom('.github/workflows/ci.yml');

    // Static script & workflow Phase 02 contract checks
    for (const marker of [
      'function Test-SamAttPathWithinBaseDir',
      'function Get-SamAttTempContractDiagnostics',
      'function Write-SamAttTempContractDiagnostics',
      'function Resolve-SamAttAuthoritativeSandboxRoot',
      'REDIRECTED_TO_AUTHORITATIVE_OS_TEMP',
      'REQUESTED_WITHIN_OS_TEMP',
      'TEMP-CONTRACT-DIAG',
      'hostOsTempCanon',
    ]) {
      assert.ok(bootstrapSrc.includes(marker), `BootstrapRuntime.ps1 missing Phase 02 temp-contract marker: ${marker}`);
    }

    assert.equal(stagingCiSrc.includes('::new('), false, 'Test_Staging_Contract_And_Live_CI.ps1 must strictly use New-Object');
    assert.equal(liveCiSrc.includes('::new('), false, 'Test_Live_Lifecycle_CI.ps1 must strictly use New-Object');

    for (const marker of [
      'Resolve-SamAttAuthoritativeSandboxRoot',
      'Get-SamAttTempContractDiagnostics',
      'Write-SamAttTempContractDiagnostics',
      'TARGETED_LIVE12_TEMP_CONTRACT_FAILED',
      'TARGETED_LIVE12_NODE_TEMP_CONTRACT_FAILED',
      'Targeted-LIVE12-EnvContract',
    ]) {
      assert.ok(stagingCiSrc.includes(marker), `Test_Staging_Contract_And_Live_CI.ps1 missing Phase 02 marker: ${marker}`);
    }

    for (const marker of [
      'Resolve-SamAttAuthoritativeSandboxRoot',
      'Get-SamAttTempContractDiagnostics',
      'Write-SamAttTempContractDiagnostics',
      'LIVE_CI_TEMP_CONTRACT_FAILED',
      'LIVE_CI_NODE_TEMP_CONTRACT_FAILED',
      'LIVE-12-PreMigrate',
      'LIVE-13-PreSeed',
    ]) {
      assert.ok(liveCiSrc.includes(marker), `Test_Live_Lifecycle_CI.ps1 missing Phase 02 marker: ${marker}`);
    }

    // Both workflows pass -RunnerTempDir $env:TEMP to live/subset sandboxes while preserving runner.temp artifact upload paths
    assert.ok(
      targetedWfSrc.includes('Test_Staging_Contract_And_Live_CI.ps1 -WorkspaceRoot $PWD.Path -RunnerTempDir $env:TEMP -SelfContainedZipPath $selfContainedZip -Iterations $iterCount -RunLiveLifecycleSubset -DiagnosticOutputDir $diagDir'),
      '.github/workflows/targeted-live-acceptance.yml must pass -RunnerTempDir $env:TEMP to Test_Staging_Contract_And_Live_CI.ps1 -RunLiveLifecycleSubset'
    );
    assert.ok(
      targetedWfSrc.includes('Test_Live_Lifecycle_CI.ps1 -WorkspaceRoot $PWD.Path -RunnerTempDir $env:TEMP -SelfContainedZipPath $selfContainedZip -TestScope Live13MigrationOnly'),
      '.github/workflows/targeted-live-acceptance.yml must pass -RunnerTempDir $env:TEMP to Test_Live_Lifecycle_CI.ps1'
    );
    assert.equal(
      targetedWfSrc.includes('Test_Staging_Contract_And_Live_CI.ps1 -WorkspaceRoot $PWD.Path -RunnerTempDir $env:SAM_ATT_GHA_RUNNER_TEMP'),
      false,
      '.github/workflows/targeted-live-acceptance.yml must NOT pass runner.temp as -RunnerTempDir to Test_Staging_Contract_And_Live_CI.ps1'
    );
    assert.equal(
      targetedWfSrc.includes('Test_Live_Lifecycle_CI.ps1 -WorkspaceRoot $PWD.Path -RunnerTempDir $env:SAM_ATT_GHA_RUNNER_TEMP'),
      false,
      '.github/workflows/targeted-live-acceptance.yml must NOT pass runner.temp as -RunnerTempDir to Test_Live_Lifecycle_CI.ps1'
    );

    assert.ok(
      mainCiWfSrc.includes('Test_Staging_Contract_And_Live_CI.ps1 -WorkspaceRoot $PWD.Path -RunnerTempDir $env:TEMP -SelfContainedZipPath $selfContainedZip -Iterations 3 -RunLiveLifecycleSubset -DiagnosticOutputDir $targetedDiagDir'),
      '.github/workflows/ci.yml must pass -RunnerTempDir $env:TEMP to Test_Staging_Contract_And_Live_CI.ps1 -RunLiveLifecycleSubset'
    );
    assert.ok(
      mainCiWfSrc.includes('Test_Live_Lifecycle_CI.ps1 -WorkspaceRoot $PWD.Path -RunnerTempDir $env:TEMP -SelfContainedZipPath $selfContainedZip'),
      '.github/workflows/ci.yml must pass -RunnerTempDir $env:TEMP to Test_Live_Lifecycle_CI.ps1'
    );

    // Runtime child-process security & migration invariant matrix (executed against actual cli-migrate.ts & cli-preflight.ts)
    const osTmpCanon = fs.realpathSync(os.tmpdir());
    const sandboxTmpRoot = fs.mkdtempSync(path.join(osTmpCanon, 'sam_att_phase02_tmp_'));
    const altParentCandidates = ['/var/tmp', path.dirname(osTmpCanon), repoRoot].filter((cand) => {
      try {
        if (!fs.existsSync(cand)) return false;
        const real = fs.realpathSync(cand);
        return real !== osTmpCanon && !real.startsWith(osTmpCanon + path.sep);
      } catch {
        return false;
      }
    });
    assert.ok(altParentCandidates.length > 0, 'Need an alternate directory outside os.tmpdir() to test fail-closed guards');
    const outsideBaseDir = fs.mkdtempSync(path.join(altParentCandidates[0], 'sam_att_phase02_out_'));

    const tsxLoaderUrl = pathToFileURL(path.resolve(repoRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
    const cliMigratePath = path.resolve(repoRoot, 'backend', 'src', 'database', 'cli-migrate.ts');
    const cliPreflightPath = path.resolve(repoRoot, 'backend', 'src', 'database', 'cli-preflight.ts');
    const migrationsDir = path.resolve(repoRoot, 'database', 'migrations');
    const cleanBaseEnv: NodeJS.ProcessEnv = { ...process.env };
    for (const k of [
      'NODE_ENV',
      'SAM_ATT_ENV_PATH',
      'SAM_ATT_DB_ENGINE',
      'SAM_ATT_SQLITE_PATH',
      'SAM_ATT_DATA_MODE',
      'SAM_ATT_TEST_ISOLATION',
      'SAM_ATT_ROOT',
      'JWT_SECRET',
      'SCANNER_INGEST_SHARED_TOKEN',
      'SAM_ATT_DB_PASSWORD',
      'DATABASE_URL',
    ]) {
      delete cleanBaseEnv[k];
    }

    const writeEnv = (filePath: string, lines: string[]) => {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, lines.join('\n') + '\n', 'utf8');
    };

    const runCliMigrate = (args: string[], envOverrides: NodeJS.ProcessEnv) =>
      spawnSync(process.execPath, ['--import', tsxLoaderUrl, cliMigratePath, ...args], {
        cwd: repoRoot,
        env: { ...cleanBaseEnv, ...envOverrides },
        encoding: 'utf8',
      });

    const runCliPreflight = (args: string[], envOverrides: NodeJS.ProcessEnv) =>
      spawnSync(process.execPath, ['--import', tsxLoaderUrl, cliPreflightPath, ...args], {
        cwd: repoRoot,
        env: { ...cleanBaseEnv, ...envOverrides },
        encoding: 'utf8',
      });

    try {
      const validEnvPath = path.join(sandboxTmpRoot, 'valid', 'Config', '.env');
      const validDbPath = path.join(sandboxTmpRoot, 'valid', 'Data', 'phase02.sqlite').replace(/\\/g, '/');
      const jwt = 'p2'.repeat(24);
      const tok = 't2'.repeat(24);

      writeEnv(validEnvPath, [
        'NODE_ENV=test',
        'PORT=14125',
        'SAM_ATT_HTTPS_PORT=14125',
        'HOST=127.0.0.1',
        'SAM_ATT_DATA_MODE=REAL',
        'SAM_ATT_DB_ENGINE=sqlite_sandbox',
        `SAM_ATT_SQLITE_PATH=${validDbPath}`,
        'SAM_ATT_DB_NAME=samchuk_attendance_v2',
        `JWT_SECRET=${jwt}`,
        `SCANNER_INGEST_SHARED_TOKEN=${tok}`,
      ]);

      // 1. Valid isolated .env & SQLite inside os.tmpdir() accepted (schema 008 init + no-op check)
      const initValid = runCliMigrate([`--migrations-dir=${migrationsDir}`, '--no-seed', '--json'], { SAM_ATT_ENV_PATH: validEnvPath });
      assert.equal(initValid.status, 0, `Valid isolated sandbox init failed: ${initValid.stderr}`);

      // Child env isolation: even if parent passes poisoned NODE_ENV=production or DB_ENGINE=mysql, explicit isolated .env with SAM_ATT_ENV_PATH & clean spawn stays isolated
      const chkValid = runCliMigrate(['--check-only', `--migrations-dir=${migrationsDir}`, '--json'], { SAM_ATT_ENV_PATH: validEnvPath });
      assert.equal(chkValid.status, 0, `Schema 008 --check-only failed: ${chkValid.stderr}`);
      const chkValidJson = JSON.parse(chkValid.stdout.trim());
      assert.ok(chkValidJson.appliedVersions.includes('008'));
      assert.deepEqual(chkValidJson.pendingFiles, []);

      const preValid = runCliPreflight(['--json'], { SAM_ATT_ENV_PATH: validEnvPath });
      assert.equal(preValid.status, 0, `Schema 008 cli-preflight failed: ${preValid.stderr}`);
      assert.equal(JSON.parse(preValid.stdout.trim()).ok, true);

      // 2. .env outside os.tmpdir() (simulated runner.temp / repo / production path) -> UNSAFE_TEST_ENV_PATH
      const outsideEnvPath = path.join(outsideBaseDir, 'Sam_Att', 'Config', '.env');
      const outsideDbPath = path.join(outsideBaseDir, 'Sam_Att', 'Data', 'outside.sqlite').replace(/\\/g, '/');
      writeEnv(outsideEnvPath, [
        'NODE_ENV=test',
        'SAM_ATT_DATA_MODE=REAL',
        'SAM_ATT_DB_ENGINE=sqlite_sandbox',
        `SAM_ATT_SQLITE_PATH=${outsideDbPath}`,
        `JWT_SECRET=${jwt}`,
        `SCANNER_INGEST_SHARED_TOKEN=${tok}`,
      ]);
      const resOutsideEnv = runCliMigrate(['--check-only', `--migrations-dir=${migrationsDir}`, '--json'], { SAM_ATT_ENV_PATH: outsideEnvPath });
      assert.notEqual(resOutsideEnv.status, 0, 'Outside os.tmpdir() SAM_ATT_ENV_PATH must fail closed');
      assert.match(`${resOutsideEnv.stdout}\n${resOutsideEnv.stderr}`, /UNSAFE_TEST_ENV_PATH/);

      // 3. Valid os.tmpdir() .env pointing to SQLite outside os.tmpdir() -> UNSAFE_TEST_SQLITE_PATH
      const badSqliteEnvPath = path.join(sandboxTmpRoot, 'bad_sqlite', '.env');
      writeEnv(badSqliteEnvPath, [
        'NODE_ENV=test',
        'SAM_ATT_DATA_MODE=REAL',
        'SAM_ATT_DB_ENGINE=sqlite_sandbox',
        `SAM_ATT_SQLITE_PATH=${outsideDbPath}`,
        `JWT_SECRET=${jwt}`,
        `SCANNER_INGEST_SHARED_TOKEN=${tok}`,
      ]);
      const resBadSqlite = runCliMigrate(['--check-only', `--migrations-dir=${migrationsDir}`, '--json'], { SAM_ATT_ENV_PATH: badSqliteEnvPath });
      assert.notEqual(resBadSqlite.status, 0, 'Outside os.tmpdir() SAM_ATT_SQLITE_PATH must fail closed');
      assert.match(`${resBadSqlite.stdout}\n${resBadSqlite.stderr}`, /UNSAFE_TEST_SQLITE_PATH/);

      // 4. Traversal escaping os.tmpdir() -> rejected cleanly
      const relEscape = path.relative(path.join(sandboxTmpRoot, 'trav'), outsideEnvPath);
      const traversalEnvPath = path.join(sandboxTmpRoot, 'trav', relEscape);
      const resTraversalEnv = runCliMigrate(['--check-only', `--migrations-dir=${migrationsDir}`, '--json'], { SAM_ATT_ENV_PATH: traversalEnvPath });
      assert.notEqual(resTraversalEnv.status, 0, 'Traversal SAM_ATT_ENV_PATH must fail closed');
      assert.match(`${resTraversalEnv.stdout}\n${resTraversalEnv.stderr}`, /UNSAFE_TEST_ENV_PATH/);

      const traversalSqliteEnvPath = path.join(sandboxTmpRoot, 'trav_sql', '.env');
      const relDbEscape = path.relative(repoRoot, outsideDbPath).replace(/\\/g, '/');
      writeEnv(traversalSqliteEnvPath, [
        'NODE_ENV=test',
        'SAM_ATT_DATA_MODE=REAL',
        'SAM_ATT_DB_ENGINE=sqlite_sandbox',
        `SAM_ATT_SQLITE_PATH=${relDbEscape}`,
        `JWT_SECRET=${jwt}`,
        `SCANNER_INGEST_SHARED_TOKEN=${tok}`,
      ]);
      const resTraversalSqlite = runCliMigrate(['--check-only', `--migrations-dir=${migrationsDir}`, '--json'], { SAM_ATT_ENV_PATH: traversalSqliteEnvPath });
      assert.notEqual(resTraversalSqlite.status, 0, 'Traversal SAM_ATT_SQLITE_PATH must fail closed');
      assert.match(`${resTraversalSqlite.stdout}\n${resTraversalSqlite.stderr}`, /UNSAFE_TEST_SQLITE_PATH/);

      // 5. Symlink escape inside os.tmpdir() pointing outside os.tmpdir() -> rejected cleanly via realpathSync
      const symlinkEnvPath = path.join(sandboxTmpRoot, 'symlink_escape.env');
      try {
        fs.symlinkSync(outsideEnvPath, symlinkEnvPath);
        const resSymEnv = runCliMigrate(['--check-only', `--migrations-dir=${migrationsDir}`, '--json'], { SAM_ATT_ENV_PATH: symlinkEnvPath });
        assert.notEqual(resSymEnv.status, 0, 'Symlink escape SAM_ATT_ENV_PATH must fail closed');
        assert.match(`${resSymEnv.stdout}\n${resSymEnv.stderr}`, /UNSAFE_TEST_ENV_PATH/);
      } catch (err: any) {
        if (!['EPERM', 'EACCES', 'ENOSYS'].includes(err?.code)) throw err;
      }

      // 6. Production MySQL fail-closed preserved (NODE_ENV=production + sqlite_sandbox forbidden)
      const prodSqliteEnvPath = path.join(sandboxTmpRoot, 'prod_sqlite', '.env');
      writeEnv(prodSqliteEnvPath, [
        'NODE_ENV=production',
        'SAM_ATT_DATA_MODE=DEMO',
        'SAM_ATT_DB_ENGINE=sqlite_sandbox',
        `SAM_ATT_SQLITE_PATH=${validDbPath}`,
        `JWT_SECRET=${jwt}`,
        `SCANNER_INGEST_SHARED_TOKEN=${tok}`,
      ]);
      const resProdSqlite = runCliMigrate(['--check-only', `--migrations-dir=${migrationsDir}`, '--json'], { SAM_ATT_ENV_PATH: prodSqliteEnvPath });
      assert.notEqual(resProdSqlite.status, 0, 'NODE_ENV=production + sqlite_sandbox must remain forbidden');
      assert.match(`${resProdSqlite.stdout}\n${resProdSqlite.stderr}`, /REAL_MODE_SQLITE_FALLBACK_FORBIDDEN/);

      // 7. Schema 007 -> 008 upgrade path preserved cleanly inside authoritative os.tmpdir() sandbox
      const mig007StageDir = path.join(sandboxTmpRoot, 'mig007_only');
      fs.mkdirSync(mig007StageDir, { recursive: true });
      const sql001To007 = fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql') && !f.startsWith('008_'))
        .sort();
      for (const f of sql001To007) {
        fs.copyFileSync(path.join(migrationsDir, f), path.join(mig007StageDir, f));
      }
      const mig007EnvPath = path.join(sandboxTmpRoot, 'mig007', '.env');
      const mig007DbPath = path.join(sandboxTmpRoot, 'mig007', 'schema007.sqlite').replace(/\\/g, '/');
      writeEnv(mig007EnvPath, [
        'NODE_ENV=test',
        'SAM_ATT_DATA_MODE=REAL',
        'SAM_ATT_DB_ENGINE=sqlite_sandbox',
        `SAM_ATT_SQLITE_PATH=${mig007DbPath}`,
        'SAM_ATT_DB_NAME=samchuk_attendance_v2',
        `JWT_SECRET=${jwt}`,
        `SCANNER_INGEST_SHARED_TOKEN=${tok}`,
      ]);
      const seed007 = runCliMigrate([`--migrations-dir=${mig007StageDir}`, `--approved-migrations=${sql001To007.join(',')}`, '--no-seed', '--json'], {
        SAM_ATT_ENV_PATH: mig007EnvPath,
      });
      assert.equal(seed007.status, 0, `Seed 001..007 failed: ${seed007.stderr}`);

      const pre007 = runCliPreflight(['--json'], { SAM_ATT_ENV_PATH: mig007EnvPath });
      assert.equal(pre007.status, 1);
      const pre007Obj = JSON.parse(pre007.stdout.trim());
      assert.ok(pre007Obj.pendingMigrations.includes('008_department_shift_submissions.sql'));

      const upgrade008 = runCliMigrate(
        [`--migrations-dir=${migrationsDir}`, '--approved-migrations=008_department_shift_submissions.sql', '--no-seed', '--json'],
        { SAM_ATT_ENV_PATH: mig007EnvPath }
      );
      assert.equal(upgrade008.status, 0, `Upgrade 007->008 failed: ${upgrade008.stderr}`);

      const verify008 = runCliMigrate(['--verify-schema', '--json'], { SAM_ATT_ENV_PATH: mig007EnvPath });
      assert.equal(verify008.status, 0, `Schema 008 verification failed: ${verify008.stderr}`);
      const verify008Obj = JSON.parse(verify008.stdout.trim());
      assert.equal(verify008Obj.schemaVerification.ok, true);
      assert.ok(verify008Obj.appliedVersions.includes('008'));
      assert.deepEqual(verify008Obj.pendingFiles, []);
    } finally {
      fs.rmSync(sandboxTmpRoot, { recursive: true, force: true });
      fs.rmSync(outsideBaseDir, { recursive: true, force: true });
    }
  });

  await t.test('45. DEPLOYMENT REFACTOR V2.0 PHASE 02B & MASTER CI V2.0: Shared Authoritative Scanner Contract, Case G Early Fail-Closed Guard, Collect-All Parallel Workflow & Strict Final Quality Gate', () => {
    const collectAllWfPath = path.resolve(repoRoot, '.github', 'workflows', 'ci-v2-collect-all.yml');
    const targetedWfPath = path.resolve(repoRoot, '.github', 'workflows', 'targeted-live-acceptance.yml');
    const parallelPsPath = path.resolve(repoRoot, 'scripts', 'Test_Parallel_CollectAll_CI.ps1');
    const v2RunnerPath = path.resolve(repoRoot, 'tests', 'ci', 'ci-v2-runner.ts');
    const fastSuitePath = path.resolve(repoRoot, 'tests', 'ci', 'phase02b-fast-acceptance.test.ts');
    const releaseSelPath = path.resolve(repoRoot, 'backend', 'src', 'modules', 'deployment', 'releaseSelection.ts');
    const cliStagePath = path.resolve(repoRoot, 'backend', 'src', 'modules', 'deployment', 'cli-stage.ts');
    const stagingContractCiPath = path.resolve(repoRoot, 'scripts', 'Test_Staging_Contract_And_Live_CI.ps1');
    const buildPkgCiPath = path.resolve(repoRoot, 'scripts', 'Build_SamDev_V14_Package_CI.ps1');

    for (const reqFile of [
      collectAllWfPath,
      targetedWfPath,
      scannerCiPath,
      parallelPsPath,
      v2RunnerPath,
      fastSuitePath,
    ]) {
      assert.equal(fs.existsSync(reqFile), true, `Missing Phase 02B / CI V2.0 file: ${path.relative(repoRoot, reqFile)}`);
    }

    const collectAllWfSrc = fs.readFileSync(collectAllWfPath, 'utf8');
    const targetedWfSrc = fs.readFileSync(targetedWfPath, 'utf8');
    const freshCiYaml = fs.readFileSync(ciYamlPath, 'utf8');
    const parallelPsSrc = fs.readFileSync(parallelPsPath, 'utf8');
    const releaseSelSrc = fs.readFileSync(releaseSelPath, 'utf8');
    const cliStageSrc = fs.readFileSync(cliStagePath, 'utf8');
    const stagingContractCiSrc = fs.readFileSync(stagingContractCiPath, 'utf8');
    const buildPkgCiSrc = fs.readFileSync(buildPkgCiPath, 'utf8');

    // 1. All 3 workflows consolidate onto shared Build_And_Verify_ScannerTimeCli_CI.ps1 (.NET 10.0.404 win-x86) + npm run test:fast
    for (const [wfName, wfSrc] of [
      ['ci.yml', freshCiYaml],
      ['targeted-live-acceptance.yml', targetedWfSrc],
      ['ci-v2-collect-all.yml', collectAllWfSrc],
    ] as const) {
      assert.ok(wfSrc.includes('actions/setup-dotnet@v4'), `${wfName} must use actions/setup-dotnet@v4`);
      assert.ok(wfSrc.includes("dotnet-version: '10.0.404'"), `${wfName} must pin .NET 10.0.404`);
      assert.ok(
        wfSrc.includes('scripts\\Build_And_Verify_ScannerTimeCli_CI.ps1'),
        `${wfName} must invoke shared Build_And_Verify_ScannerTimeCli_CI.ps1`
      );
      assert.ok(wfSrc.includes('npm run test:fast'), `${wfName} must execute fast-feedback suite npm run test:fast`);
    }

    // ci.yml still registers new scripts in AST check & preserves zero continue-on-error
    assert.ok(freshCiYaml.includes('"scripts\\Build_And_Verify_ScannerTimeCli_CI.ps1"'));
    assert.ok(freshCiYaml.includes('"scripts\\Test_Parallel_CollectAll_CI.ps1"'));
    assert.equal(/^\s*continue-on-error\s*:/m.test(freshCiYaml), false);

    // 2. Early fail-fast scanner manifest preflight in package builder & live subset runner
    assert.ok(
      buildPkgCiSrc.includes('-ExpectedCommitSha $preflightCommitSha') &&
        buildPkgCiSrc.includes('-RequireAuthoritativeRole') &&
        buildPkgCiSrc.includes('SCANNER_MANIFEST_MISMATCH'),
      'Build_SamDev_V14_Package_CI.ps1 must fail fast before Node/WinSW downloads on SCANNER_MANIFEST_MISMATCH'
    );
    assert.ok(
      stagingContractCiSrc.includes('-RootDir $extractDir') &&
        stagingContractCiSrc.includes('Assert-SamAttScannerTimeCliIntegrity') &&
        stagingContractCiSrc.includes('-RequireAuthoritativeRole') &&
        stagingContractCiSrc.includes('[switch]$CollectAllFailures') &&
        stagingContractCiSrc.includes('staging-contract-live-subset.results.json'),
      'Test_Staging_Contract_And_Live_CI.ps1 must preflight ScannerTimeCli manifest and support -CollectAllFailures JSON output'
    );

    // 3. Negative Case G fail-closed fix before online GITHUB_COMPARE fallback
    assert.ok(
      releaseSelSrc.includes('explicitProofSupplied?: boolean') &&
        releaseSelSrc.includes('params.explicitProofSupplied') &&
        cliStageSrc.includes('explicitProofSupplied'),
      'releaseSelection.ts and cli-stage.ts must enforce fail-closed explicit proof verification before GITHUB_COMPARE fallback (Case G)'
    );

    // 4. ci-v2-collect-all.yml parses cleanly, respects expression limits, and enforces strict Final Quality Gate
    const doc = YAML.parseDocument(collectAllWfSrc);
    assert.equal(doc.errors.length, 0, '.github/workflows/ci-v2-collect-all.yml must parse cleanly as YAML');
    YAML.visit(doc, {
      Scalar(_k, node) {
        if (typeof node.value === 'string' && node.value.includes('${{')) {
          assert.ok(
            node.value.length < 1000,
            `YAML expression scalar in ci-v2-collect-all.yml must stay < 1000 chars (got ${node.value.length})`
          );
        }
      },
    });
    for (const marker of [
      'preflight-and-fast-feedback',
      'build-once-candidate',
      'parallel-diagnostic-groups',
      'fail-fast: false',
      'consolidate-and-quality-gate',
      '--strict-gate',
      'release-publication',
      'retest_failed_ids',
      'retest_groups',
    ]) {
      assert.ok(collectAllWfSrc.includes(marker), `.github/workflows/ci-v2-collect-all.yml missing required marker: ${marker}`);
    }

    // 5. Test_Parallel_CollectAll_CI.ps1 7-bit ASCII, no BOM, zero Write-GroupResults() syntax bug, and canonical catalog IDs
    const psBuf = fs.readFileSync(parallelPsPath);
    assert.equal(psBuf[0] === 0xef && psBuf[1] === 0xbb && psBuf[2] === 0xbf, false, 'Test_Parallel_CollectAll_CI.ps1 must have no BOM');
    assert.equal(/[^\x00-\x7F]/.test(parallelPsSrc), false, 'Test_Parallel_CollectAll_CI.ps1 must be 7-bit ASCII');
    assert.equal(parallelPsSrc.includes('Write-GroupResults()'), false, 'Test_Parallel_CollectAll_CI.ps1 must NOT contain invalid Write-GroupResults() call');
    assert.ok(parallelPsSrc.includes('$BuildFailedUpstream'), 'Test_Parallel_CollectAll_CI.ps1 must support -BuildFailedUpstream blocking');
    for (const cid of ['PKG-01', 'STG-01', 'ISO-01', 'NEG-01', 'WIN-01', 'SQL-01', 'MDB-01', 'BKP-01', 'RBK-01', 'LCK-01', 'LEG-01']) {
      assert.ok(parallelPsSrc.includes(`"${cid}"`), `Test_Parallel_CollectAll_CI.ps1 missing canonical catalog ID ${cid}`);
    }

    // 6. Comprehensive collect-all AST validation & early parameter contracts before npm ci / setup-dotnet across all workflows
    const astGateSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'Test_Workflow_PowerShell_Ast.ps1'), 'utf8');
    const bootstrapPsSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');
    assert.equal(
      astGateSrc.includes("$psSource.Contains('${{')"),
      false,
      'Test_Workflow_PowerShell_Ast.ps1 must not use naive raw-text $psSource.Contains on .ps1 scripts'
    );
    assert.ok(
      astGateSrc.includes('$sortedPsEntries') &&
        astGateSrc.includes('ST-08:') &&
        astGateSrc.includes('ST-09:') &&
        astGateSrc.includes('Find-SamAttUnresolvedGitHubExpressionsInScript') &&
        astGateSrc.includes('Get-SamAttSourceLocationFromOffset'),
      'Test_Workflow_PowerShell_Ast.ps1 must validate all repo .ps1 files with context-aware expression detection and include ST-08 + ST-09 self-tests'
    );
    assert.ok(
      bootstrapPsSrc.includes('$contractErrors = New-Object System.Collections.Generic.List[string]') &&
        bootstrapPsSrc.includes('POWERSHELL_PARAMETER_CONTRACT_FAILED'),
      'BootstrapRuntime.ps1 Test-SamAttPowerShellParameterContracts must collect all errors before throwing'
    );
    for (const [wfName, wfSrc] of [
      ['ci.yml', freshCiYaml],
      ['targeted-live-acceptance.yml', targetedWfSrc],
      ['ci-v2-collect-all.yml', collectAllWfSrc],
    ] as const) {
      const paramContractIdx = wfSrc.indexOf('Test-SamAttPowerShellParameterContracts');
      const nodeSetupIdx = wfSrc.indexOf('Set up Production Node.js');
      const npmCiIdx = wfSrc.indexOf('run: npm ci');
      const dotnetIdx = wfSrc.indexOf('actions/setup-dotnet@v4');
      assert.ok(
        paramContractIdx > 0 && paramContractIdx < nodeSetupIdx && paramContractIdx < npmCiIdx && paramContractIdx < dotnetIdx,
        `${wfName} must execute Test-SamAttPowerShellParameterContracts BEFORE Node setup, npm ci, and .NET SDK setup`
      );
    }

    // 7. ci-v2-collect-all.yml must never hardcode durationMs=1000 or infer build success purely from ZIP existence
    assert.equal(collectAllWfSrc.includes('durationMs = 1000'), false, 'ci-v2-collect-all.yml must measure real Stopwatch durationMs');
    assert.equal(collectAllWfSrc.includes('[System.Text.UTF8Encoding]::new($false)'), false, 'ci-v2-collect-all.yml must use New-Object System.Text.UTF8Encoding($false) for PS 5.1 safety');
    assert.ok(
      collectAllWfSrc.includes('candidate_build_ok') &&
        collectAllWfSrc.includes('Test_Workflow_PowerShell_Ast.ps1") -RepoRoot $PWD.Path -RunSelfTests') &&
        collectAllWfSrc.includes('BUILD-LINT-01') &&
        collectAllWfSrc.includes('BUILD-PKG-01') &&
        collectAllWfSrc.includes('if: ${{ !cancelled() }}') &&
        stagingContractCiSrc.includes('SC-NEG-MATRIX-ITER') &&
        stagingContractCiSrc.includes('TLS-FIXTURE-REG'),
      'ci-v2-collect-all.yml and Test_Staging_Contract_And_Live_CI.ps1 must track explicit build/test results and real timings in collect-all mode'
    );
  });

  await t.test('46. MASTER CI V2.0 SCOPE CORRECTION & CONSOLIDATED FIXES: App-Deploy vs Conditional MariaDB Acceptance, PS 5.1 AST/LASTEXITCODE, Provenance & Ephemeral Root CA', () => {
    const dbWfPath = path.resolve(repoRoot, '.github', 'workflows', 'database-acceptance.yml');
    const collectAllWfPath = path.resolve(repoRoot, '.github', 'workflows', 'ci-v2-collect-all.yml');
    const astGatePath = path.resolve(repoRoot, 'scripts', 'Test_Workflow_PowerShell_Ast.ps1');
    const parallelPsPath = path.resolve(repoRoot, 'scripts', 'Test_Parallel_CollectAll_CI.ps1');
    const buildPkgCiPath = path.resolve(repoRoot, 'scripts', 'Build_SamDev_V14_Package_CI.ps1');
    const liveLifecyclePath = path.resolve(repoRoot, 'scripts', 'Test_Live_Lifecycle_CI.ps1');

    assert.equal(fs.existsSync(dbWfPath), true, 'Missing .github/workflows/database-acceptance.yml');
    const dbWfSrc = fs.readFileSync(dbWfPath, 'utf8');
    const collectAllWfSrc = fs.readFileSync(collectAllWfPath, 'utf8');
    const astGateSrc = fs.readFileSync(astGatePath, 'utf8');
    const parallelPsSrc = fs.readFileSync(parallelPsPath, 'utf8');
    const buildPkgCiSrc = fs.readFileSync(buildPkgCiPath, 'utf8');
    const liveLifecycleSrc = fs.readFileSync(liveLifecyclePath, 'utf8');

    // 1. All .github/workflows/*.yml parse cleanly, stay 7-bit ASCII without BOM, and avoid PS Core ::new(
    const wfDir = path.resolve(repoRoot, '.github', 'workflows');
    const ymlFiles = fs.readdirSync(wfDir).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'));
    assert.ok(ymlFiles.includes('database-acceptance.yml'));
    for (const wfFile of ymlFiles) {
      const full = path.join(wfDir, wfFile);
      const rawBuf = fs.readFileSync(full);
      const rawTxt = rawBuf.toString('utf8');
      assert.equal(rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf, false, `${wfFile} must have no UTF-8 BOM`);
      if (wfFile !== 'ci.yml') {
        assert.equal(/[^\x00-\x7F]/.test(rawTxt), false, `${wfFile} must be strictly 7-bit ASCII`);
        assert.equal(rawTxt.includes('[System.Text.UTF8Encoding]::new($false)'), false, `${wfFile} must not use ::new(`);
      }
      const wfDoc = YAML.parseDocument(rawTxt);
      assert.equal(wfDoc.errors.length, 0, `${wfFile} must parse cleanly as YAML`);
      YAML.visit(wfDoc, {
        Pair(_k, pair) {
          if (YAML.isScalar(pair.key) && pair.key.value === 'run' && YAML.isScalar(pair.value) && typeof pair.value.value === 'string') {
            assert.equal(/[^\x00-\x7F]/.test(pair.value.value), false, `${wfFile} executable run block must be strictly 7-bit ASCII`);
          }
        },
        Scalar(_k, node) {
          if (typeof node.value === 'string' && node.value.includes('${{')) {
            assert.ok(node.value.length < 1000, `${wfFile} expression scalar must remain < 1000 chars`);
          }
        },
      });
    }

    // 2. database-acceptance.yml ordering, isolated 127.0.0.1:3307 binding, strict MDB-01=PASS enforcement & zero prod DB leakage
    const dbAstIdx = dbWfSrc.indexOf('Test_Workflow_PowerShell_Ast.ps1');
    const dbParamIdx = dbWfSrc.indexOf('Test-SamAttPowerShellParameterContracts');
    const dbNodeIdx = dbWfSrc.indexOf('Set up Production Node.js');
    const dbNpmIdx = dbWfSrc.indexOf('run: npm ci');
    assert.ok(
      dbAstIdx > 0 && dbParamIdx > dbAstIdx && dbParamIdx < dbNodeIdx && dbNodeIdx < dbNpmIdx,
      'database-acceptance.yml must run AST validation and parameter contracts BEFORE Node setup and npm ci'
    );
    assert.equal(dbWfSrc.includes('10.1.0.201'), false, 'database-acceptance.yml must never touch external DB 10.1.0.201');
    assert.ok(dbWfSrc.includes('--bind-address=127.0.0.1') && dbWfSrc.includes('--port=3307'));
    assert.ok(dbWfSrc.includes('-CiScope "database"') && dbWfSrc.includes('$mdb.status -ne "PASS"'));

    // 3. ci-v2-collect-all.yml scope separation (app-deploy, no inline MariaDB provisioning, qualityGate.reasonCode reporting)
    assert.equal(collectAllWfSrc.includes('Provision Isolated Ephemeral MariaDB Server'), false);
    assert.ok(
      collectAllWfSrc.includes('--ci-scope app-deploy') &&
        collectAllWfSrc.includes('-CiScope "app-deploy"') &&
        collectAllWfSrc.includes('qualityGate.reasonCode') &&
        collectAllWfSrc.includes('$sum.ciScope -eq "app-deploy"'),
      'ci-v2-collect-all.yml must enforce app-deploy scope and strict qualityGate reasonCode reporting'
    );

    // 4. PS51-01 LASTEXITCODE & New-Object UTF8Encoding fix
    assert.ok(astGateSrc.includes('New-Object System.Text.UTF8Encoding($false)'));
    assert.ok(/\$global:LASTEXITCODE\s*=\s*0\s*\r?\n\s*exit 0\s*$/.test(astGateSrc), 'Test_Workflow_PowerShell_Ast.ps1 must end cleanly with $global:LASTEXITCODE = 0 and exit 0');

    // 5. Test_Parallel_CollectAll_CI.ps1 -CiScope, safe LASTEXITCODE checks & NOT_APPLICABLE solely in app-deploy
    assert.ok(
      parallelPsSrc.includes('[string]$CiScope = ""') &&
        parallelPsSrc.includes('$null -ne $LASTEXITCODE') &&
        parallelPsSrc.includes('MARIADB_NOT_APPLICABLE_IN_APP_DEPLOY_SCOPE') &&
        parallelPsSrc.includes('"NOT_APPLICABLE"'),
      'Test_Parallel_CollectAll_CI.ps1 must support -CiScope, null-safe LASTEXITCODE checks, and app-deploy NOT_APPLICABLE semantics'
    );

    // 6. BUILD-PKG-01 provenance packageVersion/builtAt & Invoke-SamAttNativeCommand smoke boot
    assert.ok(
      buildPkgCiSrc.includes('packageVersion = [string]$pkgObj.version') &&
        buildPkgCiSrc.includes('builtAt = $builtTimestampUtc') &&
        buildPkgCiSrc.includes('Invoke-SamAttNativeCommand -Executable $extractedNodeExe'),
      'Build_SamDev_V14_Package_CI.ps1 must populate packageVersion/builtAt in provenance and avoid PS 5.1 2>&1 NativeCommandError'
    );

    // 7. LIVE-13 ephemeral LocalMachine\Root cert trust & cleanup in finally
    assert.equal(liveLifecycleSrc.includes('::new('), false, 'Test_Live_Lifecycle_CI.ps1 must use New-Object for PS 5.1 compatibility');
    assert.ok(
      liveLifecycleSrc.includes('function Import-CiTestCertToLocalMachineRoot') &&
        liveLifecycleSrc.includes('function Remove-CiTestCertsFromLocalMachineRoot') &&
        liveLifecycleSrc.includes('finally {'),
      'Test_Live_Lifecycle_CI.ps1 must import generated CI test Root CA certs during test execution and remove them in finally'
    );
  });

  await t.test('47. CI176 MARIADB ACCEPTANCE RUNNER HOTFIX: Pinned Isolated MariaDB 10.11.10 Binary Provisioning (No MySQL Fallback) & Absolute File-URI Runner Temp Probes', () => {
    const dbWfPath = path.resolve(repoRoot, '.github', 'workflows', 'database-acceptance.yml');
    const parallelPsPath = path.resolve(repoRoot, 'scripts', 'Test_Parallel_CollectAll_CI.ps1');

    const dbWfSrc = fs.readFileSync(dbWfPath, 'utf8');
    const parallelPsSrc = fs.readFileSync(parallelPsPath, 'utf8');

    // 1. database-acceptance.yml must pin MariaDB 10.11.10 from archive.mariadb.org with sha256sums.txt verification and cache
    assert.ok(
      dbWfSrc.includes('mariadb-10.11.10-winx64.zip') &&
        dbWfSrc.includes('https://archive.mariadb.org/mariadb-10.11.10/winx64-packages/sha256sums.txt') &&
        dbWfSrc.includes('MARIADB_ARCHIVE_SHA256_MISMATCH') &&
        dbWfSrc.includes('actions/cache@v4') &&
        dbWfSrc.includes('--basedir='),
      'database-acceptance.yml must provision pinned MariaDB 10.11.10 winx64 with SHA-256 verification, cache, and --basedir'
    );

    // 2. database-acceptance.yml must verify all MariaDB executables & live SELECT VERSION(), never fall back to mysqld.exe/mysql.exe/choco
    for (const reqExe of ['mariadbd.exe', 'mariadb.exe', 'mariadb-install-db.exe', 'mariadb-admin.exe']) {
      assert.ok(dbWfSrc.includes(reqExe), `database-acceptance.yml must require ${reqExe}`);
    }
    assert.ok(
      dbWfSrc.includes('SELECT VERSION();') && dbWfSrc.includes('MARIADB_WRONG_SERVER_VERSION'),
      'database-acceptance.yml must verify connected SELECT VERSION() is MariaDB 10.11.10'
    );
    for (const forbidden of ['mysqld.exe', 'mysql.exe', 'mysql_install_db.exe', 'choco install mariadb']) {
      assert.equal(dbWfSrc.includes(forbidden), false, `database-acceptance.yml must NEVER use or fall back to ${forbidden}`);
    }

    // 3. Test_Parallel_CollectAll_CI.ps1 MDB-01 must forbid mysql CLI fallback, verify MariaDB 10.11.10 SELECT VERSION(), and resolve TS probes via file:/// URIs
    const mdbBlockStart = parallelPsSrc.indexOf('"mariadb-migrations" {');
    const mdbBlockEnd = parallelPsSrc.indexOf('"backup-restore", "rollback-recovery"', mdbBlockStart);
    assert.ok(mdbBlockStart > 0 && mdbBlockEnd > mdbBlockStart, 'Could not locate mariadb-migrations switch block in Test_Parallel_CollectAll_CI.ps1');
    const mdbBlock = parallelPsSrc.slice(mdbBlockStart, mdbBlockEnd);

    assert.equal(mdbBlock.includes('Get-Command mysql'), false, 'MDB-01 must NEVER fall back to Get-Command mysql');
    assert.equal(mdbBlock.includes('./backend/src/'), false, 'Runner Temp TypeScript probes in MDB-01 must NEVER use relative ./backend/src/ imports');
    assert.equal(mdbBlock.includes('if ($null -ne $mdbClient)'), false, 'MDB-01 steps 7 & 8 must execute unconditionally without nullable client skip');
    assert.ok(
      mdbBlock.includes('ConvertTo-SamAttNodeFileUri') &&
        mdbBlock.includes('$envTsUri') &&
        mdbBlock.includes('$adapterTsUri') &&
        mdbBlock.includes('SELECT VERSION();') &&
        mdbBlock.includes('MARIADB_WRONG_SERVER_VERSION') &&
        mdbBlock.includes('UPDATE shift_submission_items SET `row_number` = ?'),
      'MDB-01 must resolve env.ts/adapter.ts via ConvertTo-SamAttNodeFileUri, verify SELECT VERSION(), and exercise INSERT/SELECT/UPDATE row_number CRUD'
    );
  });

  await t.test('48. CI177 MARIADB SHA256 PROVISIONING HOTFIX: Strict Official sha256sums.txt Parser (Relative ./ Paths & Fail-Closed Conflict/Missing Guards)', () => {
    const resolverPsPath = path.resolve(repoRoot, 'scripts', 'Resolve_MariaDb_Sha256_CI.ps1');
    const dbWfPath = path.resolve(repoRoot, '.github', 'workflows', 'database-acceptance.yml');

    assert.equal(fs.existsSync(resolverPsPath), true, 'Missing scripts/Resolve_MariaDb_Sha256_CI.ps1');
    const psBuf = fs.readFileSync(resolverPsPath);
    const psSrc = psBuf.toString('utf8');
    const dbWfSrc = fs.readFileSync(dbWfPath, 'utf8');

    // 1. PowerShell 5.1 script safety invariants
    assert.equal(psBuf[0] === 0xef && psBuf[1] === 0xbb && psBuf[2] === 0xbf, false, 'Resolve_MariaDb_Sha256_CI.ps1 must have no UTF-8 BOM');
    assert.equal(/[^\x00-\x7F]/.test(psSrc), false, 'Resolve_MariaDb_Sha256_CI.ps1 must be strictly 7-bit ASCII');
    assert.equal(psSrc.includes('::new('), false, 'Resolve_MariaDb_Sha256_CI.ps1 must use New-Object instead of ::new(');
    assert.ok(
      psSrc.includes('function Resolve-SamAttMariaDbSha256Manifest') &&
        psSrc.includes('function Invoke-SamAttMariaDbSha256SelfTests') &&
        psSrc.includes('MARIADB_CHECKSUM_ENTRY_NOT_FOUND') &&
        psSrc.includes('MARIADB_CHECKSUM_MANIFEST_CONFLICT') &&
        psSrc.includes('MARIADB_CHECKSUM_MANIFEST_DUPLICATE') &&
        psSrc.includes('MARIADB_CHECKSUM_MANIFEST_MALFORMED') &&
        psSrc.includes('MARIADB_CHECKSUM_MANIFEST_EMPTY'),
      'Resolve_MariaDb_Sha256_CI.ps1 must implement strict relative-path manifest resolution and fail-closed guards'
    );

    // 2. database-acceptance.yml wiring, self-test gate, and path triggers
    assert.ok(
      dbWfSrc.includes('scripts/Resolve_MariaDb_Sha256_CI.ps1') &&
        dbWfSrc.includes('.\\scripts\\Resolve_MariaDb_Sha256_CI.ps1 -RunSelfTests') &&
        dbWfSrc.includes('.\\scripts\\Resolve_MariaDb_Sha256_CI.ps1 -ManifestPath $sumsPath -TargetFileName $mdbZipName -Json') &&
        dbWfSrc.includes('MARIADB_ARCHIVE_SHA256_MISMATCH'),
      'database-acceptance.yml must run Resolve_MariaDb_Sha256_CI.ps1 self-tests and verify SHA-256 via parsed manifest'
    );

    // 3. Exact parser specification regression matrix against real MariaDB 10.11.10 official manifest format
    const resolveManifestTs = (manifestContent: string, targetFileName: string) => {
      if (!targetFileName || /[\\/*?\s]/.test(targetFileName.trim()) || targetFileName.includes('..')) {
        throw new Error('MARIADB_CHECKSUM_INVALID_TARGET');
      }
      const cleanTarget = targetFileName.trim();
      const text = manifestContent.replace(/^\uFEFF/, '');
      if (!text.trim()) {
        throw new Error('MARIADB_CHECKSUM_MANIFEST_EMPTY');
      }
      const matches: Array<{ rawPath: string; sha256: string }> = [];
      const distinct = new Set<string>();
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        if (line.startsWith('<')) throw new Error('MARIADB_CHECKSUM_MANIFEST_MALFORMED');
        let hex = '';
        let rawPath = '';
        const gnu = /^([a-fA-F0-9]{64})[ \t]+(\*?)(.+?)$/.exec(line);
        const bsd = /^SHA256\s*\((.+?)\)\s*=\s*([a-fA-F0-9]{64})$/.exec(line);
        if (gnu) {
          hex = gnu[1].toLowerCase();
          rawPath = gnu[3].trim();
        } else if (bsd) {
          rawPath = bsd[1].trim();
          hex = bsd[2].toLowerCase();
        } else {
          throw new Error('MARIADB_CHECKSUM_MANIFEST_MALFORMED');
        }
        const normPath = rawPath.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
        if (normPath === cleanTarget) {
          distinct.add(hex);
          matches.push({ rawPath, sha256: hex });
        }
      }
      if (matches.length === 0) throw new Error('MARIADB_CHECKSUM_ENTRY_NOT_FOUND');
      if (distinct.size > 1) throw new Error('MARIADB_CHECKSUM_MANIFEST_CONFLICT');
      if (matches.length > 1) throw new Error('MARIADB_CHECKSUM_MANIFEST_DUPLICATE');
      return matches[0];
    };

    const officialOfficial101110 = [
      '1e41546768453a3602ccadbc6ea9cfcd82e22030cb2a6653de267f270233f9b5  ./mariadb-10.11.10-winx64-debugsymbols.zip',
      '45077ffe04e30a5e43cca6e2206207f6ac8f241afc7232260de9c7f139f04898  ./mariadb-10.11.10-winx64.msi',
      '5626478891370011b568e3776ba76d840846c2a08261b14b82de97f0608311cf  ./mariadb-10.11.10-winx64.zip',
    ].join('\n');

    const resolvedZip = resolveManifestTs(officialOfficial101110, 'mariadb-10.11.10-winx64.zip');
    assert.equal(resolvedZip.sha256, '5626478891370011b568e3776ba76d840846c2a08261b14b82de97f0608311cf');
    assert.equal(resolvedZip.rawPath, './mariadb-10.11.10-winx64.zip');

    assert.equal(
      resolveManifestTs('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa *./mariadb-10.11.10-winx64.zip', 'mariadb-10.11.10-winx64.zip').sha256,
      'a'.repeat(64)
    );
    assert.equal(
      resolveManifestTs('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb  .\\mariadb-10.11.10-winx64.zip', 'mariadb-10.11.10-winx64.zip').sha256,
      'b'.repeat(64)
    );
    assert.equal(
      resolveManifestTs('cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc  mariadb-10.11.10-winx64.zip', 'mariadb-10.11.10-winx64.zip').sha256,
      'c'.repeat(64)
    );
    assert.equal(
      resolveManifestTs('SHA256 (./mariadb-10.11.10-winx64.zip) = dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd', 'mariadb-10.11.10-winx64.zip').sha256,
      'd'.repeat(64)
    );

    assert.throws(
      () => resolveManifestTs('1e41546768453a3602ccadbc6ea9cfcd82e22030cb2a6653de267f270233f9b5  ./mariadb-10.11.10-winx64-debugsymbols.zip\n45077ffe04e30a5e43cca6e2206207f6ac8f241afc7232260de9c7f139f04898  ./mariadb-10.11.10-winx64.zip.asc', 'mariadb-10.11.10-winx64.zip'),
      /MARIADB_CHECKSUM_ENTRY_NOT_FOUND/
    );
    assert.throws(
      () => resolveManifestTs('5626478891370011b568e3776ba76d840846c2a08261b14b82de97f0608311cf  ./nested/mariadb-10.11.10-winx64.zip', 'mariadb-10.11.10-winx64.zip'),
      /MARIADB_CHECKSUM_ENTRY_NOT_FOUND/
    );
    assert.throws(
      () => resolveManifestTs(`1111${'1'.repeat(60)}  ./mariadb-10.11.10-winx64.zip\n2222${'2'.repeat(60)}  mariadb-10.11.10-winx64.zip`, 'mariadb-10.11.10-winx64.zip'),
      /MARIADB_CHECKSUM_MANIFEST_CONFLICT/
    );
    assert.throws(
      () => resolveManifestTs(`5626478891370011b568e3776ba76d840846c2a08261b14b82de97f0608311cf  ./mariadb-10.11.10-winx64.zip\n5626478891370011b568e3776ba76d840846c2a08261b14b82de97f0608311cf  mariadb-10.11.10-winx64.zip`, 'mariadb-10.11.10-winx64.zip'),
      /MARIADB_CHECKSUM_MANIFEST_DUPLICATE/
    );
    assert.throws(() => resolveManifestTs('<html>404</html>', 'mariadb-10.11.10-winx64.zip'), /MARIADB_CHECKSUM_MANIFEST_MALFORMED/);
    assert.throws(() => resolveManifestTs('   ', 'mariadb-10.11.10-winx64.zip'), /MARIADB_CHECKSUM_MANIFEST_EMPTY/);
  });
});
