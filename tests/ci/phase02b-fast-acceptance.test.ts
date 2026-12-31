/**
 * ============================================================================
 * Phase 02B & Master CI V2.0 Fast-Feedback Acceptance Suite (< 5s execution)
 * File: tests/ci/phase02b-fast-acceptance.test.ts
 * ============================================================================
 * Validates:
 * 1. ScannerTimeCli parity & fail-fast contract across workflows & scripts.
 * 2. All 7 Fail-Closed Forward Ancestry scenarios + Case G reproduction
 *    (explicit invalid proof MUST fail even when GitHub Compare is available).
 * 3. Master CI V2.0 Collect-All failure collection, dependency BLOCKED
 *    propagation, consolidated reports, cache invalidation & strict gate.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import YAML from 'yaml';
import {
  createBoundForwardAncestryProof,
  verifyBoundForwardAncestryProof,
  verifyForwardUpdateAncestryFailClosed,
} from '../../backend/src/modules/deployment/releaseSelection.ts';
import {
  buildConsolidatedSummary,
  CI_V2_CATALOG,
  consolidateResultArtifacts,
  evaluateQualityGate,
  isCliEntrypoint,
  runParallelCollectAll,
  type CiTestResultRecord,
} from './ci-v2-runner.ts';

const REPO_ROOT = process.cwd();

test('Phase 02B + CI V2.0 Fast-Feedback Suite (Scanner Parity, 7 Ancestry Scenarios + Case G, Collect-All & Quality Gate)', async (t) => {
  const suiteStart = Date.now();
  const timings: Record<string, number> = {};

  await t.test('1. Scanner Build Parity, Byte-Exact Manifest & Fail-Fast Preflight Contract', () => {
    const t0 = Date.now();
    const expectedSyncSha = '40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2';
    const syncExePath = path.join(REPO_ROOT, 'ScannerReader', 'ScannerSyncCli.exe');
    assert.equal(fs.existsSync(syncExePath), true, 'Missing ScannerReader/ScannerSyncCli.exe');
    const actualSyncSha = crypto.createHash('sha256').update(fs.readFileSync(syncExePath)).digest('hex');
    assert.equal(actualSyncSha, expectedSyncSha, 'ScannerSyncCli.exe SHA-256 must remain untouched');

    const manifestPath = path.join(REPO_ROOT, 'ScannerReader', 'ScannerTimeCli.manifest.json');
    const rawManBytes = fs.readFileSync(manifestPath);
    assert.equal(rawManBytes[0] === 0xef && rawManBytes[1] === 0xbb && rawManBytes[2] === 0xbf, false, 'Zero UTF-8 BOM in ScannerTimeCli.manifest.json');
    assert.equal(rawManBytes.includes(13), false, 'Zero CR (0x0D) in ScannerTimeCli.manifest.json');
    const manifest = JSON.parse(rawManBytes.toString('utf8'));
    for (const [fileName, meta] of Object.entries(manifest.runtimeArtifacts as Record<string, { sha256: string; sizeBytes: number }>)) {
      const fPath = path.join(REPO_ROOT, 'ScannerReader', fileName);
      assert.equal(fs.existsSync(fPath), true, `Missing ScannerReader/${fileName}`);
      const buf = fs.readFileSync(fPath);
      assert.equal(buf.length, meta.sizeBytes, `Size mismatch on ScannerReader/${fileName}`);
      assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), meta.sha256.toLowerCase(), `SHA-256 mismatch on ScannerReader/${fileName}`);
    }

    // Workflow & preflight consolidation
    const ciYaml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    const targetedYaml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'targeted-live-acceptance.yml'), 'utf8');
    const collectAllYaml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci-v2-collect-all.yml'), 'utf8');
    const pkgScript = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'Build_SamDev_V14_Package_CI.ps1'), 'utf8');
    const liveSubsetScript = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'Test_Staging_Contract_And_Live_CI.ps1'), 'utf8');
    const bootstrapPs1 = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');

    for (const wf of [ciYaml, targetedYaml, collectAllYaml]) {
      assert.ok(wf.includes('actions/setup-dotnet@v4'), 'Workflow must setup .NET SDK');
      assert.ok(wf.includes("dotnet-version: '10.0.404'"), 'Workflow must pin .NET 10.0.404');
      assert.ok(wf.includes('Build_And_Verify_ScannerTimeCli_CI.ps1'), 'Workflow must invoke shared Build_And_Verify_ScannerTimeCli_CI.ps1');
    }
    assert.ok(bootstrapPs1.includes('[string]$ExpectedCommitSha = ""') && bootstrapPs1.includes('[switch]$RequireAuthoritativeRole'));
    assert.ok(pkgScript.includes('SCANNER_MANIFEST_MISMATCH') && pkgScript.includes('-RequireAuthoritativeRole'));
    assert.ok(liveSubsetScript.includes('SCANNER_MANIFEST_MISMATCH') && liveSubsetScript.includes('-RequireAuthoritativeRole'));
    timings.scannerParityMs = Date.now() - t0;
  });

  await t.test('2. Forward Ancestry All 7 Scenarios + Actual Negative Case G CLI Reproduction', async () => {
    const t0 = Date.now();
    const tmpDir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sam_att_p02b_anc_'));
    const secret = 'phase02b_fast_acceptance_secret_0123456789abcdef';
    const repoSlug = 'jk9krnvb6g-ai/Sam_Att-V2-Standalone';
    const installedSha = '1'.repeat(40);
    const targetSha = '2'.repeat(40);
    const olderSha = '3'.repeat(40);
    const divergedSha = '4'.repeat(40);

    try {
      const appDir = path.join(tmpDir, 'App');
      fs.mkdirSync(appDir, { recursive: true });
      fs.writeFileSync(path.join(appDir, 'package.json'), '{"name":"sam-att"}', 'utf8');
      fs.writeFileSync(path.join(appDir, 'release-manifest.json'), JSON.stringify({ version: '2.1.37', commitSha: installedSha }), 'utf8');

      const validProof = createBoundForwardAncestryProof({
        repository: repoSlug,
        installedCommitSha: installedSha,
        targetCommitSha: targetSha,
        method: 'GIT_MERGE_BASE',
        secret,
      });

      // (a) Valid bound proof -> PASS
      const resA = await verifyForwardUpdateAncestryFailClosed({
        appDir,
        allowedRepository: repoSlug,
        targetCommitSha: targetSha,
        passedProof: validProof,
        secret,
        allowGitHubCompare: false,
      });
      assert.equal(resA.ok, true);
      assert.equal(resA.method, 'BOUND_PROOF');

      // (a2) 60-minute ancestry proof expiry boundary MUST remain enforced (CI #172 ~68m regression guard)
      const nowAnchor = Date.UTC(2026, 11, 29, 12, 0, 0);
      const freshTimedProof = createBoundForwardAncestryProof({
        repository: repoSlug,
        installedCommitSha: installedSha,
        targetCommitSha: targetSha,
        method: 'GIT_MERGE_BASE',
        secret,
        verifiedAt: new Date(nowAnchor - 5 * 60_000).toISOString(),
      });
      const expired68mProof = createBoundForwardAncestryProof({
        repository: repoSlug,
        installedCommitSha: installedSha,
        targetCommitSha: targetSha,
        method: 'GIT_MERGE_BASE',
        secret,
        verifiedAt: new Date(nowAnchor - 68 * 60_000).toISOString(),
      });
      const freshTimedCheck = verifyBoundForwardAncestryProof({
        proof: freshTimedProof,
        expectedRepository: repoSlug,
        expectedInstalledCommitSha: installedSha,
        expectedTargetCommitSha: targetSha,
        secret,
        nowMs: nowAnchor,
      });
      assert.equal(freshTimedCheck.ok, true, 'Fresh 5-minute proof must pass');
      const expiredTimedCheck = verifyBoundForwardAncestryProof({
        proof: expired68mProof,
        expectedRepository: repoSlug,
        expectedInstalledCommitSha: installedSha,
        expectedTargetCommitSha: targetSha,
        secret,
        nowMs: nowAnchor,
      });
      assert.equal(expiredTimedCheck.ok, false, '68-minute expired ancestry proof MUST fail closed');
      assert.equal(expiredTimedCheck.errorCode, 'INVALID_ANCESTRY_PROOF');

      // (b) Tampered bound proof -> FAIL
      const resB = await verifyForwardUpdateAncestryFailClosed({
        appDir,
        allowedRepository: repoSlug,
        targetCommitSha: targetSha,
        passedProof: { ...validProof, hmacSignature: 'f'.repeat(64) },
        secret,
        allowGitHubCompare: false,
      });
      assert.equal(resB.ok, false);
      assert.equal(resB.errorCode, 'INVALID_ANCESTRY_PROOF');

      // (c) Missing proof + offline -> FAIL ORDERING_UNPROVABLE
      const resC = await verifyForwardUpdateAncestryFailClosed({
        appDir,
        allowedRepository: repoSlug,
        targetCommitSha: targetSha,
        secret,
        allowGitHubCompare: false,
      });
      assert.equal(resC.ok, false);
      assert.equal(resC.errorCode, 'ORDERING_UNPROVABLE');

      // (d) Valid trusted online comparison (GITHUB_COMPARE) without explicit proof -> PASS
      const resD = await verifyForwardUpdateAncestryFailClosed({
        appDir,
        allowedRepository: repoSlug,
        targetCommitSha: targetSha,
        secret,
        allowGitHubCompare: true,
        customProver: async () => ({
          relation: 'FORWARD_DESCENDANT',
          method: 'GITHUB_COMPARE',
          reasonCode: null,
          detailThai: 'mocked trusted compare',
        }),
      });
      assert.equal(resD.ok, true);
      assert.equal(resD.method, 'GITHUB_COMPARE');

      // (e) Offline ordering unprovable -> FAIL ORDERING_UNPROVABLE
      const resE = await verifyForwardUpdateAncestryFailClosed({
        appDir,
        allowedRepository: repoSlug,
        targetCommitSha: targetSha,
        secret,
        allowGitHubCompare: false,
        customProver: async () => ({
          relation: 'ORDERING_UNPROVABLE',
          method: 'NONE',
          reasonCode: 'ORDERING_UNPROVABLE',
          detailThai: 'offline',
        }),
      });
      assert.equal(resE.ok, false);
      assert.equal(resE.errorCode, 'ORDERING_UNPROVABLE');

      // (f) Authentic non-descendant git history (ANCESTOR_OLDER / DIVERGED / IDENTICAL)
      const resF1 = await verifyForwardUpdateAncestryFailClosed({
        appDir,
        allowedRepository: repoSlug,
        targetCommitSha: olderSha,
        secret,
        allowGitHubCompare: false,
        customProver: async () => ({
          relation: 'ANCESTOR_OLDER',
          method: 'GIT_MERGE_BASE',
          reasonCode: 'DOWNGRADE_NOT_ALLOWED',
          detailThai: 'older',
        }),
      });
      assert.equal(resF1.ok, false);
      assert.equal(resF1.errorCode, 'DOWNGRADE_NOT_ALLOWED');

      const resF2 = await verifyForwardUpdateAncestryFailClosed({
        appDir,
        allowedRepository: repoSlug,
        targetCommitSha: divergedSha,
        secret,
        allowGitHubCompare: false,
        customProver: async () => ({
          relation: 'DIVERGED',
          method: 'GIT_MERGE_BASE',
          reasonCode: 'HISTORY_DIVERGED',
          detailThai: 'diverged',
        }),
      });
      assert.equal(resF2.ok, false);
      assert.equal(resF2.errorCode, 'HISTORY_DIVERGED');

      // Fake .git directory so local git cross-check runs even when a forged/old validProof is passed
      const fakeGitDir = path.join(tmpDir, 'fake_repo');
      fs.mkdirSync(path.join(fakeGitDir, '.git'), { recursive: true });
      const resF3 = await verifyForwardUpdateAncestryFailClosed({
        appDir,
        gitRepoDir: fakeGitDir,
        allowedRepository: repoSlug,
        targetCommitSha: olderSha,
        passedProof: createBoundForwardAncestryProof({
          repository: repoSlug,
          installedCommitSha: installedSha,
          targetCommitSha: olderSha,
          method: 'GITHUB_COMPARE',
          secret,
        }),
        secret,
        customProver: async () => ({
          relation: 'ANCESTOR_OLDER',
          method: 'GIT_MERGE_BASE',
          reasonCode: 'DOWNGRADE_NOT_ALLOWED',
          detailThai: 'authentic non-descendant history overrides proof',
        }),
      });
      assert.equal(resF3.ok, false);
      assert.equal(resF3.errorCode, 'DOWNGRADE_NOT_ALLOWED');

      // (g) NEGATIVE CASE G REPRODUCTION:
      // Invalid / tampered / null explicit proof MUST FAIL CLOSED with INVALID_ANCESTRY_PROOF
      // EVEN WHEN allowGitHubCompare=true AND GitHub Compare prover would return FORWARD_DESCENDANT!
      let githubCompareInvoked = false;
      const resG = await verifyForwardUpdateAncestryFailClosed({
        appDir,
        allowedRepository: repoSlug,
        targetCommitSha: targetSha,
        passedProof: { schemaVersion: 1, relation: 'FORWARD_DESCENDANT', hmacSha256: '0'.repeat(64) },
        explicitProofSupplied: true,
        secret,
        allowGitHubCompare: true,
        customProver: async () => {
          githubCompareInvoked = true;
          return {
            relation: 'FORWARD_DESCENDANT',
            method: 'GITHUB_COMPARE',
            reasonCode: null,
            detailThai: 'must NEVER bypass invalid explicit proof!',
          };
        },
      });
      assert.equal(resG.ok, false, 'Negative Case G: Invalid explicit proof must fail closed even with GITHUB_COMPARE enabled');
      assert.equal(resG.errorCode, 'INVALID_ANCESTRY_PROOF');
      assert.equal(githubCompareInvoked, false, 'Online GITHUB_COMPARE must never execute to rescue an explicit invalid proof');

      // Also verify `null` JSON explicit proof with explicitProofSupplied=true fails closed
      const resGNull = await verifyForwardUpdateAncestryFailClosed({
        appDir,
        allowedRepository: repoSlug,
        targetCommitSha: targetSha,
        passedProof: null,
        explicitProofSupplied: true,
        secret,
        allowGitHubCompare: true,
        customProver: async () => ({
          relation: 'FORWARD_DESCENDANT',
          method: 'GITHUB_COMPARE',
          reasonCode: null,
          detailThai: 'must NEVER bypass null explicit proof!',
        }),
      });
      assert.equal(resGNull.ok, false);
      assert.equal(resGNull.errorCode, 'INVALID_ANCESTRY_PROOF');

      // Actual CLI (`cli-stage.ts verify-ancestry`) Case G reproduction without --no-github-compare
      const badProofPath = path.join(tmpDir, 'caseG_badproof.json');
      fs.writeFileSync(badProofPath, '{"schemaVersion":1,"relation":"FORWARD_DESCENDANT","hmacSha256":"0000000000000000000000000000000000000000000000000000000000000000"}', 'utf8');
      const envPath = path.join(tmpDir, '.env');
      fs.writeFileSync(envPath, `JWT_SECRET=${secret}\n`, 'utf8');
      const policyPath = path.join(tmpDir, 'approved-releases.json');
      fs.writeFileSync(
        policyPath,
        JSON.stringify({
          schemaVersion: 1,
          autoUpdate: false,
          allowedRepository: repoSlug,
          allowedBranch: 'main',
          approvedReleases: [],
        }),
        'utf8'
      );
      const tsxLoaderUrl = pathToFileURL(path.resolve(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
      const cliStagePath = path.resolve(REPO_ROOT, 'backend', 'src', 'modules', 'deployment', 'cli-stage.ts');
      const cliRes = spawnSync(
        process.execPath,
        [
          '--import',
          tsxLoaderUrl,
          cliStagePath,
          'verify-ancestry',
          '--app-dir',
          appDir,
          '--target-commit',
          targetSha,
          '--proof-file',
          badProofPath,
          '--env-file',
          envPath,
          '--policy',
          policyPath,
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' }
      );
      assert.notEqual(cliRes.status, 0, 'cli-stage.ts verify-ancestry MUST exit non-zero on Case G bad proof even without --no-github-compare');
      assert.match(`${cliRes.stdout}\n${cliRes.stderr}`, /INVALID_ANCESTRY_PROOF/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    timings.ancestryAndCaseGMs = Date.now() - t0;
  });

  await t.test('3. Master CI V2.0 Collect-All Engine, Dependency BLOCKED Propagation, Focused Retest & Quality Gate', async () => {
    const t0 = Date.now();
    const tmpOut = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sam_att_p02b_civ2_'));
    const prevDrill = process.env.SAM_ATT_CI_V2_DIAGNOSTIC_DRILL;
    process.env.SAM_ATT_CI_V2_DIAGNOSTIC_DRILL = 'true';

    try {
      // Run fast subset WITH two intentional independent injected failures:
      // Inject fail on BUILD-01 (upstream of BUILD-02 -> PKG-01 -> STG-01) and SCN-01
      const { summary, exitCode } = await runParallelCollectAll({
        repoRoot: REPO_ROOT,
        outDir: tmpOut,
        mode: 'diagnostic-collect-all',
        commitSha: 'a'.repeat(40),
        artifactSha256: 'b'.repeat(64),
        selectedGroups: ['ts-lint-frontend-build', 'powershell-compatibility', 'scanner-integrity', 'package-integrity'],
        injectFailures: ['BUILD-01', 'SCN-01'],
        dependencyAware: true,
      });

      assert.equal(exitCode, 1, 'Mandatory quality gate MUST fail when injected failures & blocked tests exist');
      assert.equal(summary.qualityGate.passed, false);
      assert.equal(summary.releasePublicationAllowed, false);

      // Verify both injected independent failures were collected (did NOT stop at first!)
      const byId = new Map(summary.results.map((r) => [r.testId, r]));
      assert.equal(byId.get('BUILD-01')?.status, 'FAIL');
      assert.equal(byId.get('SCN-01')?.status, 'FAIL');

      // Verify unrelated independent test PS51-01 continued and PASSED!
      assert.equal(byId.get('PS51-01')?.status, 'PASS');

      // Verify unsafe downstream dependents BUILD-02 and PKG-01 were marked BLOCKED!
      assert.equal(byId.get('BUILD-02')?.status, 'BLOCKED');
      assert.equal(byId.get('PKG-01')?.status, 'BLOCKED');

      // Verify all 5 consolidated report files exist on disk
      for (const fName of ['ci-summary.json', 'ci-summary.md', 'failed-tests.json', 'blocked-tests.json', 'test-duration-report.json']) {
        assert.equal(fs.existsSync(path.join(tmpOut, fName)), true, `Missing consolidated report file: ${fName}`);
      }

      // Verify cache invalidation on commit/artifact change in Focused Retest Mode
      const retestOutDiffCommit = path.join(tmpOut, 'retest_new_commit');
      const { summary: invalidatedSummary } = await runParallelCollectAll({
        repoRoot: REPO_ROOT,
        outDir: retestOutDiffCommit,
        mode: 'focused-retest',
        commitSha: 'c'.repeat(40),
        artifactSha256: 'b'.repeat(64),
        previousSummaryPath: path.join(tmpOut, 'ci-summary.json'),
        failedIds: ['SCN-01'],
        dependencyAware: true,
      });
      assert.equal(invalidatedSummary.invalidatedPreviousResults, true, 'New commit SHA must invalidate previous PASS cache');
      assert.equal(invalidatedSummary.releasePublicationAllowed, false, 'Focused retest mode must NEVER allow release publication');

      // Verify Final Quality Gate rejects FAIL, BLOCKED, SKIPPED, NOT_VERIFIED, and Missing mandatory tests
      const makeRec = (id: string, status: CiTestResultRecord['status']): CiTestResultRecord => ({
        testId: id,
        testName: id,
        testGroup: 'app-business-logic',
        status,
        mandatory: true,
        durationMs: 10,
        commitSha: 'a'.repeat(40),
        artifactSha256: 'b'.repeat(64),
        dependencyIds: [],
        errorCode: status === 'PASS' ? null : `${status}_CODE`,
        errorMessage: status === 'PASS' ? null : status,
        expectedResult: 'PASS',
        actualResult: status,
        diagnosticLogPath: null,
        sourceLocation: 'test',
        reproductionCommand: 'test',
        sharedRootCauseGroup: null,
      });
      const mandatoryIds = CI_V2_CATALOG.filter((c) => c.mandatory).map((c) => c.testId);
      assert.equal(evaluateQualityGate(mandatoryIds.map((id) => makeRec(id, 'PASS')), mandatoryIds).passed, true);
      assert.equal(evaluateQualityGate(mandatoryIds.map((id, idx) => makeRec(id, idx === 0 ? 'NOT_VERIFIED' : 'PASS')), mandatoryIds).passed, false);
      assert.equal(evaluateQualityGate(mandatoryIds.map((id, idx) => makeRec(id, idx === 1 ? 'SKIPPED' : 'PASS')), mandatoryIds).passed, false);
      assert.equal(evaluateQualityGate(mandatoryIds.slice(1).map((id) => makeRec(id, 'PASS')), mandatoryIds).passed, false);
      // Duplicate testId must preserve worst status (FAIL beats later PASS)
      const dupRecs = [...mandatoryIds.map((id) => makeRec(id, 'PASS')), makeRec(mandatoryIds[0], 'FAIL'), makeRec(mandatoryIds[0], 'PASS')];
      assert.equal(evaluateQualityGate(dupRecs, mandatoryIds).passed, false);
      // Spoofing mandatory=false on a mandatory catalog ID cannot bypass quality gate
      const spoofedMandatory = mandatoryIds.map((id, idx) =>
        idx === 0 ? { ...makeRec(id, 'NOT_VERIFIED'), mandatory: false } : makeRec(id, 'PASS')
      );
      assert.equal(evaluateQualityGate(spoofedMandatory, mandatoryIds).passed, false, 'mandatory=false spoof must not bypass quality gate');

      // Scope-aware NOT_APPLICABLE rules: ONLY MDB-01 under ciScope='app-deploy' may be NOT_APPLICABLE; NOT_VERIFIED is NEVER allowed
      const mdbNotVerRecs = mandatoryIds.map((id) => makeRec(id, id === 'MDB-01' ? 'NOT_VERIFIED' : 'PASS'));
      const mdbNvGate = evaluateQualityGate(mdbNotVerRecs, mandatoryIds, 'app-deploy');
      assert.equal(mdbNvGate.passed, false, 'MDB-01 NOT_VERIFIED must still fail even in app-deploy scope');
      assert.equal(mdbNvGate.reasonCode, 'MANDATORY_TESTS_NOT_VERIFIED');

      const mdbNaRecs = mandatoryIds.map((id) => makeRec(id, id === 'MDB-01' ? 'NOT_APPLICABLE' : 'PASS'));
      const mdbNaAppGate = evaluateQualityGate(mdbNaRecs, mandatoryIds, 'app-deploy');
      assert.equal(mdbNaAppGate.passed, true, 'MDB-01 NOT_APPLICABLE must be permitted in app-deploy scope');
      assert.deepEqual(mdbNaAppGate.notApplicableMandatoryIds, ['MDB-01']);
      assert.deepEqual(mdbNaAppGate.invalidNotApplicableMandatoryIds, []);

      for (const strictScope of ['database', 'full'] as const) {
        const strictGate = evaluateQualityGate(mdbNaRecs, mandatoryIds, strictScope);
        assert.equal(strictGate.passed, false, `MDB-01 NOT_APPLICABLE must fail in ${strictScope} scope`);
        assert.equal(strictGate.reasonCode, 'MANDATORY_TESTS_NOT_APPLICABLE');
        assert.deepEqual(strictGate.invalidNotApplicableMandatoryIds, ['MDB-01']);
      }

      const spoofedBuildNa = mandatoryIds.map((id) => makeRec(id, id === 'BUILD-01' ? 'NOT_APPLICABLE' : 'PASS'));
      const spoofedBuildGate = evaluateQualityGate(spoofedBuildNa, mandatoryIds, 'app-deploy');
      assert.equal(spoofedBuildGate.passed, false, 'Non-MariaDB test BUILD-01 must NEVER be allowed as NOT_APPLICABLE');
      assert.equal(spoofedBuildGate.reasonCode, 'MANDATORY_TESTS_NOT_APPLICABLE');
      assert.deepEqual(spoofedBuildGate.invalidNotApplicableMandatoryIds, ['BUILD-01']);

      // Verify runParallelCollectAll emits NOT_APPLICABLE (never PASS) for MDB-01 in app-deploy scope without SAM_ATT_MARIADB_TEST_URL
      const prevMdbUrl = process.env.SAM_ATT_MARIADB_TEST_URL;
      delete process.env.SAM_ATT_MARIADB_TEST_URL;
      try {
        const mdbAppRun = await runParallelCollectAll({
          repoRoot: REPO_ROOT,
          outDir: path.join(tmpOut, 'mdb_scope_app'),
          mode: 'diagnostic-collect-all',
          ciScope: 'app-deploy',
          commitSha: 'a'.repeat(40),
          artifactSha256: 'b'.repeat(64),
          selectedGroups: ['mariadb-migrations'],
        });
        const mdbAppRec = mdbAppRun.summary.results.find((r) => r.testId === 'MDB-01');
        assert.equal(mdbAppRec?.status, 'NOT_APPLICABLE');
        assert.notEqual(mdbAppRec?.status, 'PASS');

        const mdbDbRun = await runParallelCollectAll({
          repoRoot: REPO_ROOT,
          outDir: path.join(tmpOut, 'mdb_scope_db'),
          mode: 'diagnostic-collect-all',
          ciScope: 'database',
          commitSha: 'a'.repeat(40),
          artifactSha256: 'b'.repeat(64),
          selectedGroups: ['mariadb-migrations'],
        });
        const mdbDbRec = mdbDbRun.summary.results.find((r) => r.testId === 'MDB-01');
        assert.equal(mdbDbRec?.status, 'NOT_VERIFIED');
        assert.equal(mdbDbRun.exitCode, 1);
      } finally {
        if (prevMdbUrl === undefined) delete process.env.SAM_ATT_MARIADB_TEST_URL;
        else process.env.SAM_ATT_MARIADB_TEST_URL = prevMdbUrl;
      }

      // Verify isCliEntrypoint resolves across absolute/relative paths cleanly
      const runnerAbs = path.resolve(REPO_ROOT, 'tests', 'ci', 'ci-v2-runner.ts');
      const runnerUrl = pathToFileURL(runnerAbs).href;
      assert.equal(isCliEntrypoint(runnerAbs, runnerUrl), true);
      assert.equal(isCliEntrypoint('tests/ci/ci-v2-runner.ts', runnerUrl), true);
      assert.equal(isCliEntrypoint(path.resolve(REPO_ROOT, 'tests', 'ci', 'other.ts'), runnerUrl), false);
      const runnerSrc = fs.readFileSync(runnerAbs, 'utf8');
      assert.equal(runnerSrc.includes('new URL(import.meta.url).pathname'), false, 'ci-v2-runner.ts must use fileURLToPath instead of URL.pathname');

      // Verify zero Verb-Noun() PowerShell empty-parens call defects (including Write-GroupResults()) across all .ps1 files
      const walkPs1 = (dir: string): string[] => {
        if (!fs.existsSync(dir)) return [];
        const out: string[] = [];
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          if (ent.name === 'node_modules' || ent.name === '.git') continue;
          const full = path.join(dir, ent.name);
          if (ent.isDirectory()) out.push(...walkPs1(full));
          else if (ent.isFile() && ent.name.endsWith('.ps1')) out.push(full);
        }
        return out;
      };
      const allPs1 = [...walkPs1(path.join(REPO_ROOT, 'scripts')), ...walkPs1(path.join(REPO_ROOT, 'deployment')), ...walkPs1(path.join(REPO_ROOT, 'tests', 'ci'))];
      assert.ok(allPs1.length >= 40);
      for (const psPath of allPs1) {
        const txt = fs.readFileSync(psPath, 'utf8');
        const rel = path.relative(REPO_ROOT, psPath);
        assert.equal(txt.includes('Write-GroupResults()'), false, `${rel} must not contain invalid Write-GroupResults() call`);
        assert.equal(/\b(?:Write|Get|Set|Test|Assert|Invoke|New|Remove|Add|Resolve|Copy|Wait|Start|Stop|Convert|Protect|Format|Normalize|Finalize)-[A-Za-z0-9]+\(\)/.test(txt), false, `${rel} must not invoke PowerShell cmdlet/function with empty ()`);
      }

      // Verify ci-v2-collect-all.yml zero hardcoded durationMs = 1000, app-deploy scope separation & Phase 4/5 strict gate
      const collectAllYaml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci-v2-collect-all.yml'), 'utf8');
      assert.equal(collectAllYaml.includes('durationMs = 1000'), false, 'ci-v2-collect-all.yml must not emit hardcoded durationMs = 1000');
      assert.equal(collectAllYaml.includes('Provision Isolated Ephemeral MariaDB Server'), false, 'ci-v2-collect-all.yml must NOT provision mandatory MariaDB in ordinary app-deploy CI');
      assert.ok(collectAllYaml.includes('candidate_build_ok'), 'ci-v2-collect-all.yml must track explicit per-step candidate_build_ok');
      assert.ok(collectAllYaml.includes('-BuildFailedUpstream'), 'ci-v2-collect-all.yml must pass -BuildFailedUpstream to collect-all worker');
      assert.ok(collectAllYaml.includes('Test_Workflow_PowerShell_Ast.ps1') && collectAllYaml.includes('-RunSelfTests'), 'ci-v2-collect-all.yml must run Test_Workflow_PowerShell_Ast.ps1 -RunSelfTests');
      for (const gateMarker of [
        'quality_gate_passed:',
        'release_publication_allowed:',
        "needs.consolidate-and-quality-gate.outputs.quality_gate_passed == 'true'",
        "needs.consolidate-and-quality-gate.outputs.release_publication_allowed == 'true'",
        '--ci-scope app-deploy',
        '-CiScope "app-deploy"',
        'PUBLICATION_BLOCKED:',
      ]) {
        assert.ok(collectAllYaml.includes(gateMarker), `ci-v2-collect-all.yml missing Phase 4/5 gate marker: ${gateMarker}`);
      }

      // Verify separated conditional database-acceptance.yml retains isolated 127.0.0.1:3307 MariaDB verification
      const dbAcceptancePath = path.join(REPO_ROOT, '.github', 'workflows', 'database-acceptance.yml');
      assert.equal(fs.existsSync(dbAcceptancePath), true, 'Missing .github/workflows/database-acceptance.yml');
      const dbAcceptanceYaml = fs.readFileSync(dbAcceptancePath, 'utf8');
      for (const dbMarker of [
        'Provision Isolated Ephemeral MariaDB Server (127.0.0.1:3307)',
        '-CiScope "database"',
        'Stop & Clean Isolated Ephemeral MariaDB Server',
        'MDB-01',
        'Resolve_MariaDb_Sha256_CI.ps1 -RunSelfTests',
        'Resolve_MariaDb_Sha256_CI.ps1 -ManifestPath $sumsPath -TargetFileName $mdbZipName -Json',
      ]) {
        assert.ok(dbAcceptanceYaml.includes(dbMarker), `database-acceptance.yml missing marker: ${dbMarker}`);
      }
      assert.equal(dbAcceptanceYaml.includes('10.1.0.201'), false, 'database-acceptance.yml must NEVER reference production DB server 10.1.0.201');
      assert.equal(fs.existsSync(path.join(REPO_ROOT, 'scripts', 'Resolve_MariaDb_Sha256_CI.ps1')), true, 'Missing scripts/Resolve_MariaDb_Sha256_CI.ps1');

      // Verify Test_Workflow_PowerShell_Ast.ps1 uses context-aware expression detection (no naive raw-text Contains) and validates itself
      const astGateSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'Test_Workflow_PowerShell_Ast.ps1'), 'utf8');
      assert.equal(astGateSrc.includes("$psSource.Contains('${{')"), false, 'Test_Workflow_PowerShell_Ast.ps1 must not use naive raw-text $psSource.Contains on .ps1 scripts');
      for (const marker of [
        'function Find-SamAttUnresolvedGitHubExpressionsInScript',
        'function Get-SamAttSourceLocationFromOffset',
        'TokenKind]::Comment',
        'TokenKind]::HereStringLiteral',
        'ST-09:',
        'scripts/Test_Workflow_PowerShell_Ast.ps1',
      ]) {
        assert.ok(astGateSrc.includes(marker), `Test_Workflow_PowerShell_Ast.ps1 missing context-aware validator marker: ${marker}`);
      }

      // Verify consolidate helper output structure + fail-closed error conditions & CLI subprocess --strict-gate
      const consolidated = buildConsolidatedSummary({
        mode: 'final-release-acceptance',
        commitSha: 'a'.repeat(40),
        artifactSha256: 'b'.repeat(64),
        buildConfigHash: 'h',
        totalDurationMs: 100,
        results: mandatoryIds.map((id, idx) => makeRec(id, idx === 0 ? 'FAIL' : 'PASS')),
      });
      assert.equal(consolidated.summary.qualityGate.passed, false);
      assert.equal(consolidated.failedTests.length, 1);

      const commitOk = 'a'.repeat(40);
      const artOk = 'b'.repeat(64);
      const missingOut = path.join(tmpOut, 'consolidate_missing_dir');
      const missingRes = consolidateResultArtifacts({
        inputDir: path.join(tmpOut, 'does_not_exist'),
        outDir: missingOut,
        commitSha: commitOk,
        artifactSha256: artOk,
        mode: 'diagnostic-collect-all',
        repoRoot: REPO_ROOT,
        strictGate: true,
      });
      assert.equal(missingRes.exitCode, 1);
      assert.equal(missingRes.bundle.summary.releasePublicationAllowed, false);
      assert.ok(missingRes.bundle.failedTests.some((f) => f.errorCode === 'MISSING_COLLECT_ALL_RESULTS'));
      assert.equal(fs.existsSync(path.join(missingOut, 'ci-summary.json')), true);

      const malformedIn = path.join(tmpOut, 'consolidate_malformed_in');
      fs.mkdirSync(malformedIn, { recursive: true });
      fs.writeFileSync(path.join(malformedIn, 'bad.results.json'), '{not-valid-json', 'utf8');
      const malRes = consolidateResultArtifacts({
        inputDir: malformedIn,
        outDir: path.join(tmpOut, 'consolidate_malformed_out'),
        commitSha: commitOk,
        artifactSha256: artOk,
        mode: 'diagnostic-collect-all',
        repoRoot: REPO_ROOT,
        strictGate: true,
      });
      assert.equal(malRes.exitCode, 1);
      assert.ok(malRes.bundle.failedTests.some((f) => f.errorCode === 'MALFORMED_RESULT_ARTIFACT'));

      const badRecIn = path.join(tmpOut, 'consolidate_bad_records_in');
      fs.mkdirSync(badRecIn, { recursive: true });
      fs.writeFileSync(path.join(badRecIn, 'empty.results.json'), '[]', 'utf8');
      fs.writeFileSync(
        path.join(badRecIn, 'all.results.json'),
        JSON.stringify([
          { ...makeRec('BUILD-01', 'PASS'), status: 'UNKNOWN' },
          { ...makeRec('PKG-01', 'PASS'), commitSha: 'd'.repeat(40) },
          ...mandatoryIds.filter((id) => id !== 'BUILD-01' && id !== 'PKG-01').map((id) => makeRec(id, 'PASS')),
        ]),
        'utf8'
      );
      const badRecRes = consolidateResultArtifacts({
        inputDir: badRecIn,
        outDir: path.join(tmpOut, 'consolidate_bad_records_out'),
        commitSha: commitOk,
        artifactSha256: artOk,
        mode: 'diagnostic-collect-all',
        repoRoot: REPO_ROOT,
        strictGate: true,
      });
      assert.equal(badRecRes.exitCode, 1);
      assert.ok(badRecRes.bundle.failedTests.some((f) => f.errorCode === 'EMPTY_RESULT_ARTIFACT'));
      assert.ok(badRecRes.bundle.failedTests.some((f) => f.errorCode === 'INVALID_RESULT_STATUS'));
      assert.ok(badRecRes.bundle.failedTests.some((f) => f.errorCode === 'RESULT_PROVENANCE_MISMATCH'));

      // Real CLI consolidate --strict-gate: NOT_VERIFIED blocks release, full PASS allows release
      const tsxLoaderUrl = pathToFileURL(path.resolve(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
      const cliInMdbNotVer = path.join(tmpOut, 'cli_in_mdb_nv');
      fs.mkdirSync(cliInMdbNotVer, { recursive: true });
      fs.writeFileSync(
        path.join(cliInMdbNotVer, 'all.results.json'),
        JSON.stringify(
          mandatoryIds.map((id) =>
            id === 'MDB-01' ? makeRec(id, 'NOT_VERIFIED') : makeRec(id, 'PASS')
          )
        ),
        'utf8'
      );
      const cliMdbNvRes = spawnSync(
        process.execPath,
        [
          '--import',
          tsxLoaderUrl,
          runnerAbs,
          'consolidate',
          '--input-dir',
          cliInMdbNotVer,
          '--out-dir',
          path.join(tmpOut, 'cli_out_mdb_nv'),
          '--commit-sha',
          commitOk,
          '--artifact-sha256',
          artOk,
          '--mode',
          'diagnostic-collect-all',
          '--strict-gate',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' }
      );
      assert.equal(cliMdbNvRes.status, 1, `consolidate --strict-gate MUST exit 1 when MDB-01 is NOT_VERIFIED (stdout=${cliMdbNvRes.stdout})`);
      const nvJson = JSON.parse(cliMdbNvRes.stdout.trim());
      assert.equal(nvJson.ok, false);
      assert.equal(nvJson.releasePublicationAllowed, false);

      const cliInAllPass = path.join(tmpOut, 'cli_in_all_pass');
      fs.mkdirSync(cliInAllPass, { recursive: true });
      fs.writeFileSync(
        path.join(cliInAllPass, 'all.results.json'),
        JSON.stringify(mandatoryIds.map((id) => makeRec(id, 'PASS'))),
        'utf8'
      );
      const cliPassRes = spawnSync(
        process.execPath,
        [
          '--import',
          tsxLoaderUrl,
          runnerAbs,
          'consolidate',
          '--input-dir',
          cliInAllPass,
          '--out-dir',
          path.join(tmpOut, 'cli_out_all_pass'),
          '--commit-sha',
          commitOk,
          '--artifact-sha256',
          artOk,
          '--mode',
          'diagnostic-collect-all',
          '--strict-gate',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' }
      );
      assert.equal(cliPassRes.status, 0, `consolidate --strict-gate MUST exit 0 when all mandatory tests PASS (stderr=${cliPassRes.stderr})`);
      const passJson = JSON.parse(cliPassRes.stdout.trim());
      assert.equal(passJson.ok, true);
      assert.equal(passJson.releasePublicationAllowed, true);

      // CLI consolidate --strict-gate with MDB-01=NOT_APPLICABLE: passes in app-deploy, blocked in database
      const cliInMdbNa = path.join(tmpOut, 'cli_in_mdb_na');
      fs.mkdirSync(cliInMdbNa, { recursive: true });
      fs.writeFileSync(
        path.join(cliInMdbNa, 'all.results.json'),
        JSON.stringify(mandatoryIds.map((id) => makeRec(id, id === 'MDB-01' ? 'NOT_APPLICABLE' : 'PASS'))),
        'utf8'
      );
      const cliNaAppRes = spawnSync(
        process.execPath,
        [
          '--import',
          tsxLoaderUrl,
          runnerAbs,
          'consolidate',
          '--input-dir',
          cliInMdbNa,
          '--out-dir',
          path.join(tmpOut, 'cli_out_mdb_na_app'),
          '--commit-sha',
          commitOk,
          '--artifact-sha256',
          artOk,
          '--mode',
          'diagnostic-collect-all',
          '--ci-scope',
          'app-deploy',
          '--strict-gate',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' }
      );
      assert.equal(cliNaAppRes.status, 0, `consolidate --strict-gate --ci-scope app-deploy MUST exit 0 when only MDB-01 is NOT_APPLICABLE (stderr=${cliNaAppRes.stderr})`);
      const naAppJson = JSON.parse(cliNaAppRes.stdout.trim());
      assert.equal(naAppJson.ok, true);
      assert.equal(naAppJson.releasePublicationAllowed, true);
      assert.equal(naAppJson.counts.notApplicable, 1);

      const cliNaDbRes = spawnSync(
        process.execPath,
        [
          '--import',
          tsxLoaderUrl,
          runnerAbs,
          'consolidate',
          '--input-dir',
          cliInMdbNa,
          '--out-dir',
          path.join(tmpOut, 'cli_out_mdb_na_db'),
          '--commit-sha',
          commitOk,
          '--artifact-sha256',
          artOk,
          '--mode',
          'diagnostic-collect-all',
          '--ci-scope',
          'database',
          '--strict-gate',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' }
      );
      assert.equal(cliNaDbRes.status, 1, 'consolidate --strict-gate --ci-scope database MUST exit 1 when MDB-01 is NOT_APPLICABLE');
      const naDbJson = JSON.parse(cliNaDbRes.stdout.trim());
      assert.equal(naDbJson.ok, false);
      assert.equal(naDbJson.releasePublicationAllowed, false);

      // Spoofing BUILD-01 as NOT_APPLICABLE in app-deploy scope MUST exit 1
      const cliInBuildNa = path.join(tmpOut, 'cli_in_build_na');
      fs.mkdirSync(cliInBuildNa, { recursive: true });
      fs.writeFileSync(
        path.join(cliInBuildNa, 'all.results.json'),
        JSON.stringify(mandatoryIds.map((id) => makeRec(id, id === 'BUILD-01' ? 'NOT_APPLICABLE' : 'PASS'))),
        'utf8'
      );
      const cliBuildNaRes = spawnSync(
        process.execPath,
        [
          '--import',
          tsxLoaderUrl,
          runnerAbs,
          'consolidate',
          '--input-dir',
          cliInBuildNa,
          '--out-dir',
          path.join(tmpOut, 'cli_out_build_na'),
          '--commit-sha',
          commitOk,
          '--artifact-sha256',
          artOk,
          '--mode',
          'diagnostic-collect-all',
          '--ci-scope',
          'app-deploy',
          '--strict-gate',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' }
      );
      assert.equal(cliBuildNaRes.status, 1, 'consolidate --strict-gate MUST reject spoofed BUILD-01=NOT_APPLICABLE even in app-deploy scope');
      const buildNaJson = JSON.parse(cliBuildNaRes.stdout.trim());
      assert.equal(buildNaJson.ok, false);
      assert.equal(buildNaJson.releasePublicationAllowed, false);
    } finally {
      if (prevDrill === undefined) delete process.env.SAM_ATT_CI_V2_DIAGNOSTIC_DRILL;
      else process.env.SAM_ATT_CI_V2_DIAGNOSTIC_DRILL = prevDrill;
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
    timings.ciV2CollectAllDrillMs = Date.now() - t0;
  });

  await t.test('4. BUILD-PKG-01 Provenance, 3 CI Execution Tiers & Workflow YAML/ASCII Hygiene', () => {
    // 4a. BUILD-PKG-01 provenance fix + app-deploy NOT_APPLICABLE semantics
    const collectAllWf = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci-v2-collect-all.yml'), 'utf8');
    const buildPkgSection = collectAllWf.slice(
      collectAllWf.indexOf('BUILD-PKG-01'),
      collectAllWf.indexOf('actions/upload-artifact@v4', collectAllWf.indexOf('BUILD-PKG-01'))
    );
    assert.ok(
      buildPkgSection.includes('SAM_ATT_COMMIT_SHA: ${{ github.sha }}'),
      'BUILD-PKG-01 pre-packaging step must export SAM_ATT_COMMIT_SHA to match candidate provenance'
    );

    const tmpConsDir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sam_att_cons_pkg01_'));
    try {
      const inDir = path.join(tmpConsDir, 'in');
      const outDir = path.join(tmpConsDir, 'out');
      fs.mkdirSync(inDir, { recursive: true });
      const commitSha = 'a'.repeat(40);
      const artifactSha256 = 'b'.repeat(64);
      const buildPreflightRecords = [
        {
          testId: 'BUILD-PKG-01',
          testName: 'Package Pre-Assembly Gate',
          testGroup: 'package-integrity',
          status: 'PASS',
          mandatory: true,
          durationMs: 1200,
          commitSha,
          artifactSha256: 'pending-build-once',
          dependencyIds: [],
          errorCode: null,
          errorMessage: null,
          expectedResult: 'PASS',
          actualResult: 'PASS',
          diagnosticLogPath: null,
          sourceLocation: 'scripts/Build_SamDev_V14_Package_CI.ps1',
          reproductionCommand: 'npm run build',
        },
        {
          testId: 'MDB-01',
          testName: 'Real MariaDB 007->008 Migration Verification',
          testGroup: 'mariadb-migrations',
          status: 'NOT_APPLICABLE',
          mandatory: true,
          durationMs: 0,
          commitSha,
          artifactSha256,
          dependencyIds: ['SQL-01'],
          errorCode: 'MARIADB_NOT_APPLICABLE_IN_APP_DEPLOY_SCOPE',
          errorMessage: 'Not applicable in app-deploy scope',
          expectedResult: 'NOT_APPLICABLE in app-deploy scope',
          actualResult: 'NOT_APPLICABLE (ciScope=app-deploy)',
          diagnosticLogPath: null,
          sourceLocation: 'database/migrations',
          reproductionCommand: 'gh workflow run database-acceptance.yml',
        },
      ];
      fs.writeFileSync(path.join(inDir, 'pkg01.results.json'), JSON.stringify(buildPreflightRecords), 'utf8');
      const summary = consolidateResultArtifacts({
        inputDir: inDir,
        outDir,
        commitSha,
        artifactSha256,
        mode: 'diagnostic-collect-all',
        ciScope: 'app-deploy',
        repoRoot: REPO_ROOT,
      });
      const pkgRec = summary.bundle.summary.results.find((r) => r.testId === 'BUILD-PKG-01');
      assert.ok(pkgRec, 'BUILD-PKG-01 must exist in consolidated summary');
      assert.equal(pkgRec.status, 'PASS', `BUILD-PKG-01 expected PASS, got ${pkgRec.status}: ${pkgRec.errorMessage}`);
      const mdbRec = summary.bundle.summary.results.find((r) => r.testId === 'MDB-01');
      assert.equal(mdbRec?.status, 'NOT_APPLICABLE');
    } finally {
      fs.rmSync(tmpConsDir, { recursive: true, force: true });
    }

    // 4b. 3 CI Execution Tiers & YAML/ASCII/no-BOM validation
    const appCiPath = path.join(REPO_ROOT, '.github', 'workflows', 'app-ci.yml');
    assert.equal(fs.existsSync(appCiPath), true, 'Tier 1 Application CI workflow (.github/workflows/app-ci.yml) must exist');
    for (const wfName of ['app-ci.yml', 'ci-v2-collect-all.yml', 'ci.yml', 'database-acceptance.yml']) {
      const wfPath = path.join(REPO_ROOT, '.github', 'workflows', wfName);
      const rawBuf = fs.readFileSync(wfPath);
      const rawText = rawBuf.toString('utf8');
      assert.equal(rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf, false, `${wfName} must have no UTF-8 BOM`);
      if (wfName !== 'ci.yml') {
        assert.equal(/[^\x00-\x7F]/.test(rawText), false, `${wfName} must remain strictly 7-bit ASCII`);
      }
      const parsedYaml = YAML.parseDocument(rawText);
      assert.equal(parsedYaml.errors.length, 0, `${wfName} must parse cleanly as YAML`);
    }
  });

  timings.totalSuiteMs = Date.now() - suiteStart;
  process.stdout.write(`[FAST-TIMING] ${JSON.stringify(timings)}\n`);
});
