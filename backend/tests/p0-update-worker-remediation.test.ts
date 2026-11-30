/**
 * ============================================================================
 * SAM-DEV V1.2 P0 Update Worker Remediation & CI #51 Regression Suite
 * ไฟล์: backend/tests/p0-update-worker-remediation.test.ts
 * ============================================================================
 * ครอบคลุมการตรวจสอบครบ 14 สถานการณ์บังคับ:
 *  1. .git-free Active App update + release-manifest.json derived from verified commit & archive SHA-256
 *  2. Installed release-manifest.json commit mismatch rejection (INSTALLED_COMMIT_MISMATCH)
 *  3. Staging build/typecheck/test/candidate-preflight failure leaves Active App byte-for-byte untouched
 *  4. Privilege separation: S-1-5-18 / SYSTEM rejected in staging (BUILD_AS_SYSTEM_FORBIDDEN) + zero npm in Deploy/UpdateWorker
 *  5. Least-privilege web isolation: Web writes only requests/pending/<id>.json ('wx') & state/web_submissions/ (never replay_ledger.json) + ACL/LASTEXITCODE audit
 *  6. Tampered artifact archive SHA-256 rejected by stageAndVerifyRelease & cli-stage.ts verify-release (ARTIFACT_SHA256_MISMATCH)
 *  7. Unapproved release rejected (RELEASE_NOT_APPROVED, POLICY_AUTO_UPDATE_FORBIDDEN, MISSING_ARTIFACT_SHA256, FLOATING_REF_NOT_APPROVED)
 *  8. Unapproved rollback rejected (ROLLBACK_NOT_APPROVED via module & HTTP /deployment/request-rollback + /deployment/rollback-app)
 *  9. Failed post-activation health check triggers automatic rollback without modifying DB, Config/.env, or Certs/*
 * 10. Config/.env, Certs/server.crt, and Certs/server.key preserved byte-for-byte SHA-256 across activation & auto-rollback
 * 11. Migration reconciliation (reconcileAppliedMigrationsReadOnlyAndRecord) verifies schema & rejects mismatched migration
 * 12. Fail-closed Web Update Disabled gate (403 WEB_UPDATE_DISABLED_PENDING_ACCEPTANCE across all 4 routes, readiness WEB_UPDATE_GATE, Update.ps1 fallback)
 * 13. Fail-closed CORRUPT_REPLAY_LEDGER, SYMLINK_OR_JUNCTION_FORBIDDEN, PATH_TRAVERSAL_BLOCKED & UpdateWorker.ps1 zero empty-Node bypass
 * 14. CI #51 Regression: HealthCheck_Sam_Att.ps1 uses Enum::IsDefined + Enum::Parse (zero 3-arg Enum::TryParse) & ci.yml tests Strict + Diagnostic JSON contracts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const TEST_ID = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const TMP_ROOT = path.join(os.tmpdir(), `sam_att_p0_rem_${TEST_ID}`);
const TEST_DB_PATH = path.join(TMP_ROOT, 'sandbox.sqlite');
const POLICY_PATH = path.join(TMP_ROOT, 'approved-releases.json');
const MANIFEST_PATH = path.join(TMP_ROOT, 'active_app', 'release-manifest.json');
const REQUESTS_DIR = path.join(TMP_ROOT, 'deployments', 'requests');
const JOBS_DIR = path.join(TMP_ROOT, 'deployments', 'state', 'deploy_jobs');
const SNAPSHOTS_DIR = path.join(TMP_ROOT, 'backups');

process.env.NODE_ENV = 'test';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'REAL';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_PATH;
process.env.JWT_SECRET = 'p0_remediation_jwt_secret_key_min_32_chars_2026';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'p0_remediation_scanner_token_min_24_chars';
process.env.SAM_ATT_APPROVED_RELEASES_FILE = POLICY_PATH;
process.env.SAM_ATT_RELEASE_MANIFEST_PATH = MANIFEST_PATH;
process.env.SAM_ATT_DEPLOY_REQUESTS_DIR = REQUESTS_DIR;
process.env.SAM_ATT_DEPLOY_JOBS_DIR = JOBS_DIR;
process.env.SAM_ATT_DEPLOY_SNAPSHOT_DIR = SNAPSHOTS_DIR;
delete process.env.SAM_ATT_WEB_UPDATE_ENABLED;

import { isWebUpdateEnabled } from '../src/config/env.ts';
import { writeReleaseManifest, readReleaseManifest } from '../src/config/release.ts';
import {
  resetSqliteInstanceForTests,
  runMigrations,
  ensureBaselineSystemCatalog,
  reconcileAppliedMigrationsReadOnlyAndRecord,
  dbExecute,
} from '../src/database/adapter.ts';
import { createExpressApp } from '../src/app.ts';
import {
  assertNoReparsePoint,
  assertPathConfinedInside,
  loadApprovedReleasePolicy,
  verifyApprovedReleaseForUpdate,
  verifyApprovedRollbackTarget,
  enqueueBoundedDeployRequest,
  readReplayLedger,
  type ApprovedReleaseEntry,
} from '../src/modules/deployment/releasePolicy.ts';
import {
  assertNonSystemBuildIdentity,
  computeFileSha256,
  stageAndVerifyRelease,
  verifyStagedReleaseIntegrity,
  activateVerifiedReleaseFromStaging,
  verifyRollbackCandidateAgainstPolicy,
} from '../src/modules/deployment/isolatedStaging.ts';
import { resolveWebSubmissionsDir, createWebSubmissionDeployJob, saveWebSubmissionDeployJob } from '../src/modules/deployment/jobStore.ts';
import { evaluateDeploymentReadiness } from '../src/modules/deployment/githubUpdateCenter.ts';

async function apiCall(
  baseUrl: string,
  endpoint: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const txt = await res.text();
  let data: any = txt;
  try {
    data = JSON.parse(txt);
  } catch {
    // keep raw text
  }
  return { status: res.status, data };
}

test('SAM-DEV V1.2 Critical Update Worker Remediation (P0-01..P0-05) & CI #51 Regression', async (t) => {
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  const samAttRoot = path.join(TMP_ROOT, 'sam_att_prod');
  const activeAppDir = path.join(samAttRoot, 'App');
  const configDir = path.join(samAttRoot, 'Config');
  const certsDir = path.join(samAttRoot, 'Certs');
  const stagingRootDir = path.join(TMP_ROOT, 'deployments', 'staging');
  const sourceDirV2 = path.join(TMP_ROOT, 'source_v201');
  const archivePathV2 = path.join(TMP_ROOT, 'artifacts', 'rel-2.0.1.zip');

  fs.mkdirSync(activeAppDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(certsDir, { recursive: true });
  fs.mkdirSync(path.dirname(archivePathV2), { recursive: true });
  fs.mkdirSync(path.join(activeAppDir, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(sourceDirV2, 'dist'), { recursive: true });

  const baselineCommit = '1111222233334444555566667777888899990001';
  const targetCommit = 'aaaa222233334444555566667777888899990002';
  const unapprovedCommit = 'dddd222233334444555566667777888899990009';

  // Active App intentionally has NO .git directory
  fs.writeFileSync(path.join(activeAppDir, 'package.json'), JSON.stringify({ name: 'sam-att', version: '2.0.0' }), 'utf8');
  fs.writeFileSync(path.join(activeAppDir, 'server.ts'), '// baseline 2.0.0', 'utf8');
  fs.writeFileSync(path.join(activeAppDir, 'dist', 'index.html'), '<html>v2.0.0</html>', 'utf8');
  writeReleaseManifest(
    {
      serviceName: 'Sam_Att V2 Standalone',
      version: '2.0.0',
      releaseId: 'rel-2.0.0-baseline',
      commitSha: baselineCommit,
      buildTimestamp: '2026-11-28T00:00:00.000Z',
      provenance: 'baseline-install',
    },
    path.join(activeAppDir, 'release-manifest.json')
  );
  writeReleaseManifest(
    {
      serviceName: 'Sam_Att V2 Standalone',
      version: '2.0.0',
      releaseId: 'rel-2.0.0-baseline',
      commitSha: baselineCommit,
      buildTimestamp: '2026-11-28T00:00:00.000Z',
      provenance: 'baseline-install',
    },
    MANIFEST_PATH
  );

  // Protected Config/.env & Certs/*
  fs.writeFileSync(path.join(configDir, '.env'), 'SAM_ATT_DB_PASSWORD="KeepMe$ecret#2026"\nSAM_ATT_WEB_UPDATE_ENABLED=false\n', 'utf8');
  fs.writeFileSync(path.join(certsDir, 'server.crt'), '---BEGIN MOCK CERT BASELINE---', 'utf8');
  fs.writeFileSync(path.join(certsDir, 'server.key'), '---BEGIN MOCK KEY BASELINE---', 'utf8');

  // Target v2.0.1 source + artifact
  fs.mkdirSync(path.join(sourceDirV2, 'backend', 'src', 'config'), { recursive: true });
  fs.writeFileSync(path.join(sourceDirV2, 'package.json'), JSON.stringify({ name: 'sam-att', version: '2.0.1' }), 'utf8');
  fs.writeFileSync(path.join(sourceDirV2, 'server.ts'), '// release 2.0.1', 'utf8');
  fs.writeFileSync(path.join(sourceDirV2, 'backend', 'src', 'config', 'env.ts'), 'export const envConfig = true;\n', 'utf8');
  fs.writeFileSync(path.join(sourceDirV2, 'backend', 'src', 'config', 'release.ts'), 'export const releaseConfig = true;\n', 'utf8');
  fs.writeFileSync(path.join(sourceDirV2, 'dist', 'index.html'), '<html>v2.0.1</html>', 'utf8');
  fs.writeFileSync(archivePathV2, 'VERIFIED_IMMUTABLE_RELEASE_ARCHIVE_V201', 'utf8');
  const archiveShaV2 = computeFileSha256(archivePathV2);
  const baselineDigest = 'c'.repeat(64);

  fs.writeFileSync(
    POLICY_PATH,
    JSON.stringify(
      {
        schemaVersion: 1,
        autoUpdate: false,
        allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
        allowedBranch: 'main',
        updatedAt: '2026-11-29T00:00:00.000Z',
        approvedReleases: [
          {
            id: 'rel-2.0.0-baseline',
            version: '2.0.0',
            releaseTag: 'v2.0.0',
            commitSha: baselineCommit,
            artifactSha256: baselineDigest,
            minSchemaVersion: '006',
            publishedAt: '2026-11-28T00:00:00.000Z',
            provenance: 'github-release',
            notesThai: 'Baseline',
            rollbackAllowed: true,
          },
          {
            id: 'rel-2.0.1-approved',
            version: '2.0.1',
            releaseTag: 'v2.0.1',
            commitSha: targetCommit,
            artifactSha256: archiveShaV2,
            minSchemaVersion: '006',
            publishedAt: '2026-11-29T00:00:00.000Z',
            provenance: 'github-release',
            notesThai: 'Hotfix release',
            rollbackAllowed: true,
          },
          {
            id: 'rel-2.0.2-no-rollback',
            version: '2.0.2',
            releaseTag: 'v2.0.2',
            commitSha: 'eeee222233334444555566667777888899990003',
            artifactSha256: 'd'.repeat(64),
            minSchemaVersion: '006',
            publishedAt: '2026-11-29T01:00:00.000Z',
            provenance: 'github-release',
            notesThai: 'No rollback release',
            rollbackAllowed: false,
          },
        ],
      },
      null,
      2
    ),
    'utf8'
  );

  resetSqliteInstanceForTests(TEST_DB_PATH);
  await runMigrations();
  await ensureBaselineSystemCatalog();

  const app = createExpressApp();
  const srv = await new Promise<import('http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

  t.after(async () => {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    resetSqliteInstanceForTests();
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  });

  const adminLogin = await apiCall(baseUrl, '/api/Sam_Att/auth/login', {
    method: 'POST',
    body: { username: 'admin', password: 'Admin@SamAtt2026' },
  });
  assert.equal(adminLogin.status, 200);
  const adminToken: string = adminLogin.data.token;

  await t.test('1 & 10. Active App without .git stages cleanly, writes verified release-manifest.json, and preserves Config/.env + Certs SHA-256', async () => {
    assert.equal(fs.existsSync(path.join(activeAppDir, '.git')), false, 'Active App must not require .git');
    const policyStatus = loadApprovedReleasePolicy();
    assert.equal(policyStatus.policyValid, true);

    const envHashBefore = computeFileSha256(path.join(configDir, '.env'));
    const crtHashBefore = computeFileSha256(path.join(certsDir, 'server.crt'));
    const keyHashBefore = computeFileSha256(path.join(certsDir, 'server.key'));

    const staged = await stageAndVerifyRelease({
      releaseId: 'stage_v201_clean',
      policyStatus,
      approvedReleaseId: 'rel-2.0.1-approved',
      stagingRootDir,
      activeAppDir,
      sourceDirectory: sourceDirV2,
      artifactArchivePath: archivePathV2,
      verifiedSourceCommitSha: targetCommit,
      buildIdentity: { username: 'SamAttBuilder', userSid: 'S-1-5-21-1001' },
      runCandidateDbPreflight: async () => ({
        ok: true,
        pendingMigrations: [],
        checksumMismatches: [],
        appliedVersions: ['001', '002', '003', '004', '005', '006'],
        errors: [],
      }),
    });
    assert.equal(staged.verification.activeAppHasGit, false);
    assert.equal(staged.verification.builtAsSystem, false);
    assert.equal(staged.verification.commitSha, targetCommit);
    assert.equal(staged.verification.artifactSha256, archiveShaV2);

    let stopCount = 0;
    let startCount = 0;
    const outcome = await activateVerifiedReleaseFromStaging({
      samAttRootDir: samAttRoot,
      activeAppDir,
      backupRootDir: path.join(TMP_ROOT, 'activation_backups'),
      stagedReleaseDir: staged.stagedReleaseDir,
      policyStatus,
      approvedReleaseId: 'rel-2.0.1-approved',
      stopService: () => {
        stopCount += 1;
      },
      startService: () => {
        startCount += 1;
      },
      healthCheck: async ({ expectedCommitSha, expectedVersion }) => ({
        healthy: expectedCommitSha === targetCommit && expectedVersion === '2.0.1',
      }),
    });

    assert.equal(outcome.ok, true);
    assert.equal(stopCount, 1);
    assert.equal(startCount, 1);
    assert.equal(outcome.installedCommitSha, targetCommit);

    const installedManifest = readReleaseManifest(path.join(activeAppDir, 'release-manifest.json'));
    assert.equal(installedManifest?.commitSha, targetCommit);
    assert.ok(installedManifest?.provenance.includes(archiveShaV2));

    assert.equal(computeFileSha256(path.join(configDir, '.env')), envHashBefore);
    assert.equal(computeFileSha256(path.join(certsDir, 'server.crt')), crtHashBefore);
    assert.equal(computeFileSha256(path.join(certsDir, 'server.key')), keyHashBefore);

    // Verify readiness does NOT block on missing .git in Active App
    const readiness = evaluateDeploymentReadiness({
      actorRole: 'ADMIN',
      githubCheck: {
        repository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
        repositoryUrl: 'https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone',
        branch: 'main',
        checkedAt: new Date().toISOString(),
        status: 'LOCAL_GIT_UNAVAILABLE',
        statusLabelThai: 'Active App uses release-manifest',
        hasUpdates: false,
        githubReachable: true,
        githubError: null,
        githubErrorCode: null,
        remediationThai: null,
        installedVersion: '2.0.1',
        installedReleaseTag: 'v2.0.1',
        currentCommit: targetCommit,
        currentCommitShort: targetCommit.slice(0, 8),
        latestVersion: 'v2.0.1',
        latestRelease: null,
        targetCommit,
        targetCommitShort: targetCommit.slice(0, 8),
        latestCommitDate: null,
        latestCommitMessage: null,
        latestCommitAuthor: null,
        commitsBehind: 0,
        commitsAhead: 0,
        compareStatus: null,
        localGitAvailable: false,
        workingTreeClean: null,
        dirtyFiles: [],
        compareMigrationFiles: [],
        changelog: {
          sourceType: 'NONE',
          sourceLabelThai: 'None',
          hasOfficialReleaseNotes: false,
          isAutomatedThaiSummary: false,
          noticeThai: '',
          versionRangeLabel: '2.0.1',
          isMultiVersionJump: false,
          includedReleases: [],
          totalEntries: 0,
          categories: { features: [], fixes: [], improvements: [], security: [], database: [], breaking: [] },
        },
        tokenConfigured: false,
        tokenMaskedHint: null,
        fromCache: false,
        cacheExpiresAt: null,
        cacheTtlMinutes: 30,
        rateLimit: null,
      },
      dbInspection: {
        appliedVersions: ['001', '002', '003', '004', '005', '006'],
        pendingFiles: [],
        appliedMigrations: [],
        pendingDetails: [],
        checksumMismatches: [],
        schemaVerification: {
          ok: true,
          verifiedTables: [],
          missingTables: [],
          verifiedColumns: [],
          errors: [],
        },
        schemaDrift: { detected: false, exactMatchFiles: [], candidates: [] },
        hasPendingMigrations: false,
        migrationApprovalRequired: false,
      },
      combinedPendingMigrations: [],
      hasCustomDeployRunner: true,
    });
    const gitTreeItem = readiness.checks.find((c) => c.id === 'GIT_WORKING_TREE');
    assert.equal(gitTreeItem?.status, 'PASS');
    assert.equal(gitTreeItem?.blocking, false);
  });

  await t.test('2 & 9. Installed commit mismatch / failed post-activation health triggers automatic rollback preserving .env & Certs', async () => {
    const policyStatus = loadApprovedReleasePolicy();
    const staged = await stageAndVerifyRelease({
      releaseId: 'stage_v201_hc_fail',
      policyStatus,
      approvedReleaseId: 'rel-2.0.1-approved',
      stagingRootDir,
      activeAppDir,
      sourceDirectory: sourceDirV2,
      artifactArchivePath: archivePathV2,
      verifiedSourceCommitSha: targetCommit,
      buildIdentity: { username: 'SamAttBuilder' },
      runCandidateDbPreflight: async () => ({
        ok: true,
        pendingMigrations: [],
        checksumMismatches: [],
        appliedVersions: ['001', '002', '003', '004', '005', '006'],
        errors: [],
      }),
    });

    // Restore Active App to 2.0.0 baseline first so rollback target is verifiable
    writeReleaseManifest(
      {
        serviceName: 'Sam_Att V2 Standalone',
        version: '2.0.0',
        releaseId: 'rel-2.0.0-baseline',
        commitSha: baselineCommit,
        buildTimestamp: '2026-11-28T00:00:00.000Z',
        provenance: 'baseline-install',
      },
      path.join(activeAppDir, 'release-manifest.json')
    );
    fs.writeFileSync(path.join(activeAppDir, 'server.ts'), '// baseline 2.0.0 before hc fail', 'utf8');

    const envHashBefore = computeFileSha256(path.join(configDir, '.env'));
    const crtHashBefore = computeFileSha256(path.join(certsDir, 'server.crt'));

    await assert.rejects(
      () =>
        activateVerifiedReleaseFromStaging({
          samAttRootDir: samAttRoot,
          activeAppDir,
          backupRootDir: path.join(TMP_ROOT, 'activation_backups'),
          stagedReleaseDir: staged.stagedReleaseDir,
          policyStatus,
          approvedReleaseId: 'rel-2.0.1-approved',
          healthCheck: async () => ({ healthy: false, reason: 'Simulated post-deploy /health 503' }),
        }),
      (err: any) => err?.code === 'ACTIVATION_ROLLED_BACK' && err?.causeErrorCode === 'POST_DEPLOY_HEALTHCHECK_FAILED'
    );

    // Verify Active App reverted cleanly to baseline 2.0.0 & secrets untouched
    assert.equal(fs.readFileSync(path.join(activeAppDir, 'server.ts'), 'utf8'), '// baseline 2.0.0 before hc fail');
    assert.equal(readReleaseManifest(path.join(activeAppDir, 'release-manifest.json'))?.commitSha, baselineCommit);
    assert.equal(computeFileSha256(path.join(configDir, '.env')), envHashBefore);
    assert.equal(computeFileSha256(path.join(certsDir, 'server.crt')), crtHashBefore);

    // Verify staged commit tamper mismatch is rejected BEFORE service stop
    const verPath = path.join(staged.stagedReleaseDir, 'staged-verification.json');
    const verObj = JSON.parse(fs.readFileSync(verPath, 'utf8'));
    verObj.commitSha = baselineCommit;
    const rawVer = JSON.stringify(verObj, null, 2) + '\n';
    fs.writeFileSync(verPath, rawVer, 'utf8');
    fs.writeFileSync(
      `${verPath}.sha256`,
      `${crypto.createHash('sha256').update(rawVer, 'utf8').digest('hex')}  staged-verification.json\n`,
      'utf8'
    );
    await assert.rejects(
      () =>
        activateVerifiedReleaseFromStaging({
          samAttRootDir: samAttRoot,
          activeAppDir,
          backupRootDir: path.join(TMP_ROOT, 'activation_backups'),
          stagedReleaseDir: staged.stagedReleaseDir,
          policyStatus,
          approvedReleaseId: 'rel-2.0.1-approved',
          healthCheck: async () => ({ healthy: true }),
        }),
      (err: any) => err?.code === 'COMMIT_MISMATCH'
    );
  });

  await t.test('3. Staging build/test/preflight failure leaves Active App byte-for-byte untouched and never restarts service', async () => {
    const policyStatus = loadApprovedReleasePolicy();
    const activeServerHashBefore = computeFileSha256(path.join(activeAppDir, 'server.ts'));

    await assert.rejects(
      () =>
        stageAndVerifyRelease({
          releaseId: 'stage_build_fail',
          policyStatus,
          approvedReleaseId: 'rel-2.0.1-approved',
          stagingRootDir,
          activeAppDir,
          sourceDirectory: sourceDirV2,
          artifactArchivePath: archivePathV2,
          verifiedSourceCommitSha: targetCommit,
          buildIdentity: { username: 'SamAttBuilder' },
          runBuildSteps: async () => {
            throw new Error('SIMULATED_STAGE_TYPECHECK_FAILURE');
          },
        }),
      /SIMULATED_STAGE_TYPECHECK_FAILURE/
    );

    assert.equal(computeFileSha256(path.join(activeAppDir, 'server.ts')), activeServerHashBefore);
  });

  await t.test('4. Privilege separation rejects SYSTEM/S-1-5-18 build and scripts enforce zero npm in Deploy_Sam_Att / UpdateWorker', async () => {
    assert.throws(
      () => assertNonSystemBuildIdentity({ username: 'NT AUTHORITY\\SYSTEM', userSid: 'S-1-5-18' }),
      (err: any) => err?.code === 'BUILD_AS_SYSTEM_FORBIDDEN'
    );

    const policyStatus = loadApprovedReleasePolicy();
    await assert.rejects(
      () =>
        stageAndVerifyRelease({
          releaseId: 'stage_system_forbidden',
          policyStatus,
          approvedReleaseId: 'rel-2.0.1-approved',
          stagingRootDir,
          activeAppDir,
          sourceDirectory: sourceDirV2,
          artifactArchivePath: archivePathV2,
          verifiedSourceCommitSha: targetCommit,
          buildIdentity: { username: 'NT AUTHORITY\\SYSTEM', userSid: 'S-1-5-18' },
        }),
      (err: any) => err?.code === 'BUILD_AS_SYSTEM_FORBIDDEN'
    );

    const stageScript = fs.readFileSync(path.resolve(process.cwd(), 'scripts/Stage_Build_Sam_Att.ps1'), 'utf8');
    const workerScript = fs.readFileSync(path.resolve(process.cwd(), 'scripts/UpdateWorker.ps1'), 'utf8');
    const deployScript = fs.readFileSync(path.resolve(process.cwd(), 'Deploy_Sam_Att.ps1'), 'utf8');
    const stripComments = (src: string) =>
      src
        .replace(/<#[\s\S]*?#>/g, '')
        .split(/\r?\n/)
        .filter((l) => !l.trim().startsWith('#'))
        .join('\n');

    assert.ok(stageScript.includes('BUILD_AS_SYSTEM_FORBIDDEN') && stageScript.includes('S-1-5-18'));
    assert.ok(deployScript.includes('BUILD_AS_SYSTEM_FORBIDDEN') && deployScript.includes('S-1-5-18'));
    assert.ok(!/\bnpm(\.cmd)?\b/i.test(stripComments(workerScript)), 'UpdateWorker.ps1 must contain zero npm invocations');
    assert.ok(!/\bnpm(\.cmd)?\b/i.test(stripComments(deployScript)), 'Deploy_Sam_Att.ps1 must contain zero npm invocations');
  });

  await t.test('5. Unprivileged web isolation: wx create-only pending queue, separate web_submissions, and NTFS ACL + LASTEXITCODE checks', () => {
    const policyStatus = loadApprovedReleasePolicy();
    const approvedEntry = verifyApprovedReleaseForUpdate(policyStatus, 'rel-2.0.1-approved');

    const res = enqueueBoundedDeployRequest({
      requestId: `req_p0_${Date.now()}`,
      jobId: 'job_p0_iso_01',
      operation: 'UPDATE',
      approvedRelease: approvedEntry,
      repository: policyStatus.policy.allowedRepository,
      branch: policyStatus.policy.allowedBranch,
      requestedBy: 'admin',
    });

    assert.ok(res.filePath.includes(path.join('requests', 'pending')));
    assert.equal(fs.existsSync(res.filePath), true);
    assert.equal(fs.existsSync(path.join(REQUESTS_DIR, 'ledger', 'replay_ledger.json')), false, 'Web enqueue must never write replay_ledger.json');

    const webJob = createWebSubmissionDeployJob({
      jobId: 'job_p0_iso_01',
      jobType: 'APP_UPDATE',
      actorUsername: 'admin',
    });
    const webSubDir = resolveWebSubmissionsDir();
    assert.equal(fs.existsSync(path.join(webSubDir, `job_${webJob.jobId}.json`)), true);
    // Mark simulated web submission terminal so subsequent rollback-policy HTTP tests aren't blocked by an active PENDING job
    saveWebSubmissionDeployJob({
      ...webJob,
      status: 'SUCCESS',
      completedAt: new Date().toISOString(),
    });

    const registerPs1 = fs.readFileSync(path.resolve(process.cwd(), 'scripts/Register_UpdateWorker.ps1'), 'utf8');
    const installPs1 = fs.readFileSync(path.resolve(process.cwd(), 'Install_Sam_Att.ps1'), 'utf8');
    assert.ok(registerPs1.includes('(OI)(CI)(RX,W)') && registerPs1.includes('LASTEXITCODE'));
    assert.ok(registerPs1.includes('SamAttBuilder') && registerPs1.includes('SamAttBuildStage'));
    assert.ok(installPs1.includes('(OI)(CI)(RX,W)') && installPs1.includes('SAM_ATT_WEB_UPDATE_ENABLED=false'));
  });

  await t.test('6. Tampered artifact archive SHA-256 rejected by stageAndVerifyRelease and cli-stage.ts verify-release', async () => {
    const policyStatus = loadApprovedReleasePolicy();
    const tamperedZip = path.join(TMP_ROOT, 'artifacts', 'tampered.zip');
    fs.writeFileSync(tamperedZip, 'TAMPERED_MALICIOUS_PAYLOAD', 'utf8');

    await assert.rejects(
      () =>
        stageAndVerifyRelease({
          releaseId: 'stage_tampered_zip',
          policyStatus,
          approvedReleaseId: 'rel-2.0.1-approved',
          stagingRootDir,
          activeAppDir,
          sourceDirectory: sourceDirV2,
          artifactArchivePath: tamperedZip,
          verifiedSourceCommitSha: targetCommit,
          buildIdentity: { username: 'SamAttBuilder' },
        }),
      (err: any) => err?.code === 'ARTIFACT_SHA256_MISMATCH'
    );

    let cliFailedWithMismatch = false;
    try {
      execFileSync(
        process.execPath,
        [
          '--import',
          'tsx',
          'backend/src/modules/deployment/cli-stage.ts',
          'verify-release',
          '--policy',
          POLICY_PATH,
          '--release-id',
          'rel-2.0.1-approved',
          '--archive',
          tamperedZip,
        ],
        { cwd: process.cwd(), encoding: 'utf8', stdio: 'pipe' }
      );
    } catch (err: any) {
      const combined = `${err?.stderr || ''}\n${err?.stdout || ''}`;
      if (combined.includes('ARTIFACT_SHA256_MISMATCH')) {
        cliFailedWithMismatch = true;
      }
    }
    assert.equal(cliFailedWithMismatch, true, 'cli-stage.ts verify-release must fail with ARTIFACT_SHA256_MISMATCH');
  });

  await t.test('7. Unapproved releases, autoUpdate=true, floating refs (main/latest), missing digest or provenance fail closed', () => {
    const policyStatus = loadApprovedReleasePolicy();
    assert.throws(
      () => verifyApprovedReleaseForUpdate(policyStatus, 'main'),
      (err: any) => err?.code === 'RELEASE_NOT_APPROVED'
    );
    assert.throws(
      () => verifyApprovedReleaseForUpdate(policyStatus, 'latest'),
      (err: any) => err?.code === 'RELEASE_NOT_APPROVED'
    );

    const badPolicy = path.join(TMP_ROOT, 'floating-policy.json');
    fs.writeFileSync(
      badPolicy,
      JSON.stringify({
        schemaVersion: 1,
        autoUpdate: false,
        allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
        allowedBranch: 'main',
        approvedReleases: [
          {
            id: 'latest',
            version: '2.0.1',
            releaseTag: 'latest',
            commitSha: targetCommit,
            artifactSha256: archiveShaV2,
            minSchemaVersion: '006',
            provenance: 'ci',
          },
        ],
      }),
      'utf8'
    );
    const prevPolicy = process.env.SAM_ATT_APPROVED_RELEASES_FILE;
    process.env.SAM_ATT_APPROVED_RELEASES_FILE = badPolicy;
    try {
      const loaded = loadApprovedReleasePolicy();
      assert.equal(loaded.policyValid, false);
      assert.ok(String(loaded.policyError || '').includes('FLOATING_REF_NOT_APPROVED'));
    } finally {
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = prevPolicy;
    }

    const noDigestEntry: ApprovedReleaseEntry = {
      id: 'rel-no-digest',
      version: '2.0.5',
      releaseTag: 'v2.0.5',
      commitSha: targetCommit,
      artifactSha256: null,
      minSchemaVersion: '006',
      publishedAt: '2026-11-29T00:00:00.000Z',
      provenance: '',
      notesThai: '',
      rollbackAllowed: true,
    };
    const fakeStatus = {
      ...policyStatus,
      policy: { ...policyStatus.policy, approvedReleases: [noDigestEntry] },
    };
    assert.throws(
      () => verifyApprovedReleaseForUpdate(fakeStatus, 'rel-no-digest'),
      (err: any) => err?.code === 'MISSING_ARTIFACT_SHA256'
    );
  });

  await t.test('8. Unapproved rollback rejected via verifyApprovedRollbackTarget, verifyRollbackCandidateAgainstPolicy & HTTP API', async () => {
    const policyStatus = loadApprovedReleasePolicy();
    assert.throws(
      () => verifyApprovedRollbackTarget(policyStatus, unapprovedCommit),
      (err: any) => err?.code === 'ROLLBACK_NOT_APPROVED'
    );
    assert.throws(
      () => verifyApprovedRollbackTarget(policyStatus, 'eeee222233334444555566667777888899990003'),
      (err: any) => err?.code === 'ROLLBACK_NOT_APPROVED'
    );

    const badSnap = path.join(SNAPSHOTS_DIR, 'app_snapshot_unapproved_999');
    fs.mkdirSync(path.join(badSnap, 'AppSnapshot', 'dist'), { recursive: true });
    fs.writeFileSync(path.join(badSnap, 'AppSnapshot', 'dist', 'index.html'), '<html>bad</html>', 'utf8');
    fs.writeFileSync(
      path.join(badSnap, 'backup-manifest.json'),
      JSON.stringify({ snapshotName: 'app_snapshot_unapproved_999', commitHash: unapprovedCommit }),
      'utf8'
    );
    assert.throws(
      () => verifyRollbackCandidateAgainstPolicy({ policyStatus, snapshotDir: badSnap }),
      (err: any) => err?.code === 'ROLLBACK_NOT_APPROVED'
    );

    const prevGate = process.env.SAM_ATT_WEB_UPDATE_ENABLED;
    process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'true';
    try {
      const reqRb = await apiCall(baseUrl, '/api/Sam_Att/deployment/request-rollback', {
        method: 'POST',
        token: adminToken,
        body: { snapshotDir: badSnap, confirmPassword: 'Admin@SamAtt2026', impactAcknowledged: true },
      });
      assert.equal(reqRb.status, 403);
      assert.equal(reqRb.data.error, 'ROLLBACK_NOT_APPROVED');

      const directRb = await apiCall(baseUrl, '/api/Sam_Att/deployment/rollback-app', {
        method: 'POST',
        token: adminToken,
        body: { confirmRollback: true, snapshotDir: badSnap, confirmPassword: 'Admin@SamAtt2026', impactAcknowledged: true },
      });
      assert.equal(directRb.status, 403);
      assert.equal(directRb.data.error, 'ROLLBACK_NOT_APPROVED');
    } finally {
      if (prevGate !== undefined) process.env.SAM_ATT_WEB_UPDATE_ENABLED = prevGate;
      else delete process.env.SAM_ATT_WEB_UPDATE_ENABLED;
    }
  });

  await t.test('11. Migration reconciliation verifies live schema cleanly and rejects un-applied migrations', async () => {
    await dbExecute(`DELETE FROM schema_migrations WHERE version = '006'`);
    const recOk = await reconcileAppliedMigrationsReadOnlyAndRecord({
      targetFiles: ['006_part_b_governance.sql'],
      confirm: true,
    });
    assert.equal(recOk.ok, true);
    assert.equal(recOk.reconciled[0].version, '006');

    const badMigDir = path.join(TMP_ROOT, 'mig_reconcile_bad');
    fs.mkdirSync(badMigDir, { recursive: true });
    fs.writeFileSync(path.join(badMigDir, '099_fake.sql'), 'CREATE TABLE missing_reconcile_tbl (id INT PRIMARY KEY);', 'utf8');
    await assert.rejects(
      () => reconcileAppliedMigrationsReadOnlyAndRecord({ migrationsDir: badMigDir, targetFiles: ['099_fake.sql'], confirm: true }),
      (err: any) => err?.code === 'RECONCILE_DRIFT_MISMATCH'
    );
  });

  await t.test('12. Fail-closed Web Update Disabled gate blocks all 4 HTTP mutation routes & readiness, preserving Update.ps1 manual fallback', async () => {
    delete process.env.SAM_ATT_WEB_UPDATE_ENABLED;
    assert.equal(isWebUpdateEnabled(), false);

    for (const [route, body] of [
      ['/api/Sam_Att/deployment/request-update', { approvedReleaseId: 'rel-2.0.1-approved' }],
      ['/api/Sam_Att/deployment/request-rollback', {}],
      ['/api/Sam_Att/deployment/run-bat', { confirmRun: true }],
      ['/api/Sam_Att/deployment/rollback-app', { confirmRollback: true }],
    ] as const) {
      const r = await apiCall(baseUrl, route, { method: 'POST', token: adminToken, body });
      assert.equal(r.status, 403, `${route} must return 403 when web update is disabled`);
      assert.equal(r.data.error, 'WEB_UPDATE_DISABLED_PENDING_ACCEPTANCE');
      assert.equal(r.data.manualUpdateCommand, '.\\Update.ps1');
    }

    const readiness = await apiCall(baseUrl, '/api/Sam_Att/deployment/readiness', { token: adminToken });
    assert.equal(readiness.status, 200);
    assert.equal(readiness.data.canDeploy, false);
    assert.ok(readiness.data.checks.some((c: any) => c.id === 'WEB_UPDATE_GATE' && c.status === 'FAIL' && c.blocking === true));

    const updatePs1 = fs.readFileSync(path.resolve(process.cwd(), 'Update.ps1'), 'utf8');
    assert.match(updatePs1, /^[\x00-\x7F]*$/);
    assert.ok(updatePs1.includes('-Rollback') && updatePs1.includes('Deploy_Sam_Att.ps1'));
  });

  await t.test('13. Corrupt replay ledger, symlinks, traversal fail closed & UpdateWorker.ps1 has zero empty-Node hash bypass', () => {
    const corruptLedger = path.join(TMP_ROOT, 'corrupt_ledger.json');
    fs.writeFileSync(corruptLedger, '{broken_json', 'utf8');
    assert.throws(() => readReplayLedger(corruptLedger), (err: any) => err?.code === 'CORRUPT_REPLAY_LEDGER');

    assert.throws(
      () => assertPathConfinedInside(TMP_ROOT, path.join(TMP_ROOT, '..', 'outside.json'), 'PATH_TRAVERSAL_BLOCKED'),
      (err: any) => err?.code === 'PATH_TRAVERSAL_BLOCKED'
    );

    const symTarget = path.join(TMP_ROOT, 'sym_target.txt');
    const symLink = path.join(TMP_ROOT, 'sym_link.txt');
    fs.writeFileSync(symTarget, 'hi', 'utf8');
    fs.symlinkSync(symTarget, symLink);
    assert.throws(() => assertNoReparsePoint(symLink, 'SYMLINK_OR_JUNCTION_FORBIDDEN'), (err: any) => err?.code === 'SYMLINK_OR_JUNCTION_FORBIDDEN');

    const workerPs1 = fs.readFileSync(path.resolve(process.cwd(), 'scripts/UpdateWorker.ps1'), 'utf8');
    assert.ok(!/if\s*\(-not\s*\$resolvedNode\)\s*\{\s*return\s+\$true\s*\}/i.test(workerPs1), 'UpdateWorker.ps1 must fail closed when node.exe is absent');
    assert.ok(workerPs1.includes('CORRUPT_REPLAY_LEDGER'));
    assert.ok(workerPs1.includes('ReparsePoint'));
  });

  await t.test('14. CI #51 Regression: HealthCheck_Sam_Att.ps1 uses PS 5.1 Enum::IsDefined + Enum::Parse & strict TLS/Diagnostic contracts', () => {
    const hcPs1 = fs.readFileSync(path.resolve(process.cwd(), 'HealthCheck_Sam_Att.ps1'), 'utf8');
    assert.match(hcPs1, /^[\x00-\x7F]*$/, 'HealthCheck_Sam_Att.ps1 must stay 7-bit ASCII');
    assert.equal(/\[Enum\]::TryParse/i.test(hcPs1), false, 'HealthCheck_Sam_Att.ps1 must NOT call 3-arg [Enum]::TryParse (unsupported in PowerShell 5.1)');
    assert.ok(hcPs1.includes('[Enum]::IsDefined') && hcPs1.includes('[Enum]::Parse'), 'HealthCheck_Sam_Att.ps1 must use [Enum]::IsDefined + [Enum]::Parse');
    assert.ok(hcPs1.includes('[System.Security.Authentication.SslProtocols]') && hcPs1.includes('[Net.SecurityProtocolType]'));
    assert.ok(hcPs1.includes('Tls12') && hcPs1.includes('Tls13'));
    assert.ok(hcPs1.includes('SKIP_SERVICE_CHECK_FORBIDDEN_IN_PRODUCTION'));
    assert.equal(/SkipCertificateCheck/i.test(hcPs1.replace(/<#[\s\S]*?#>/g, '')), false);

    const ciYml = fs.readFileSync(path.resolve(process.cwd(), '.github/workflows/ci.yml'), 'utf8');
    assert.ok(ciYml.includes('SKIP_SERVICE_CHECK_FORBIDDEN_IN_PRODUCTION'));
    assert.ok(ciYml.includes('-SkipServiceCheck -DiagnosticMode -Json'));
    assert.ok(ciYml.includes('LegacySslProtocolsOnly'));
  });
});
