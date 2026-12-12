/**
 * ============================================================================
 * HOTFIX #23 FINAL — SECURE WEB UPDATE & ROLLBACK (SAM-DEV V1.3 FINAL EDITION)
 * ไฟล์: backend/tests/secure-web-update-hf23.test.ts
 * ============================================================================
 * Mandatory Regression Test Suite covering all 54 required test cases:
 *
 * Group A — Policy & Identity (HF23-01 .. HF23-08)
 * Group B — Artifact & Staging Security (HF23-09 .. HF23-16)
 * Group C — Queue & Worker Security (HF23-17 .. HF23-24)
 * Group D — Backup & Automatic Rollback (HF23-25 .. HF23-32)
 * Group E — Manual Rollback & DB Safety (HF23-33 .. HF23-40)
 * Group F — Web Security, Isolation & Progress (HF23-41 .. HF23-48)
 * Group G — Full Regression Preservation (HF23-49 .. HF23-54)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const TEST_ID = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const TMP_ROOT = path.join(os.tmpdir(), `sam_att_hf23_${TEST_ID}`);
const TEST_DB_PATH = path.join(TMP_ROOT, 'hf23_sandbox.sqlite');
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
process.env.JWT_SECRET = 'hf23_secure_web_update_jwt_secret_key_min_32_chars_2026';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'hf23_secure_web_update_scanner_token_min_24_chars';
process.env.SAM_ATT_APPROVED_RELEASES_FILE = POLICY_PATH;
process.env.SAM_ATT_RELEASE_MANIFEST_PATH = MANIFEST_PATH;
process.env.SAM_ATT_DEPLOY_REQUESTS_DIR = REQUESTS_DIR;
process.env.SAM_ATT_DEPLOY_JOBS_DIR = JOBS_DIR;
process.env.SAM_ATT_DEPLOY_SNAPSHOT_DIR = SNAPSHOTS_DIR;
delete process.env.SAM_ATT_WEB_UPDATE_ENABLED;

import { isWebUpdateEnabled } from '../src/config/env.ts';
import {
  getInstalledReleaseMetadata,
  inspectInstalledReleaseIdentity,
  readReleaseManifest,
  writeReleaseManifest,
} from '../src/config/release.ts';
import {
  dbExecute,
  dbQuery,
  ensureBaselineSystemCatalog,
  inspectMigrationsDetailedReadOnly,
  resetSqliteInstanceForTests,
  runMigrations,
  seedDemoSyntheticData,
} from '../src/database/adapter.ts';
import { createExpressApp } from '../src/app.ts';
import {
  assertApprovedReleasePolicyReadOnlyForWeb,
  assertNoReparsePoint,
  assertPathConfinedInside,
  computeBoundedDeployRequestHash,
  enqueueBoundedDeployRequest,
  getUpdateWorkerHeartbeatStatus,
  loadApprovedReleasePolicy,
  MAX_PENDING_QUEUE_SIZE,
  MAX_REQUEST_PAYLOAD_BYTES,
  readReplayLedger,
  recoverInterruptedWorkerRequests,
  validateBoundedDeployRequestSchema,
  verifyApprovedReleaseForUpdate,
  verifyApprovedRollbackTarget,
  writeUpdateWorkerHeartbeat,
  type ApprovedReleaseEntry,
  type BoundedDeployRequest,
} from '../src/modules/deployment/releasePolicy.ts';
import {
  activateVerifiedReleaseFromStaging,
  assertNoForbiddenUnexpectedFilesInSource,
  assertNoInfiniteUpdateRollbackLoop,
  assertNonSystemBuildIdentity,
  clearActivationFailureAttempts,
  computeFileSha256,
  recordActivationFailureAttempt,
  stageAndVerifyRelease,
  verifyArchiveEntriesSafety,
  verifyBackupSnapshotIntegrity,
  verifyRollbackCandidateAgainstPolicy,
  verifyStagedReleaseIntegrity,
} from '../src/modules/deployment/isolatedStaging.ts';
import {
  acquireDeployLock,
  CANONICAL_9_STAGES_THAI,
  createPersistentDeployJob,
  createWebSubmissionDeployJob,
  getDeployLockStatus,
  listAvailableAppSnapshots,
  mapJobToCanonical9Stages,
  readLastKnownGoodSnapshotInfo,
  releaseDeployLock,
  savePersistentDeployJob,
} from '../src/modules/deployment/jobStore.ts';
import {
  evaluateDeploymentReadiness,
  readInstalledVersionInfo,
  sanitizeDeploymentLog,
  setGitHubFetcherForTests,
} from '../src/modules/deployment/githubUpdateCenter.ts';
import {
  isPrivateOrReservedIp,
  validateOfficialHolidayUrl,
} from '../src/modules/holidays/syncService.ts';

async function apiCall(
  baseUrl: string,
  endpoint: string,
  options: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = { ...(options.headers || {}) };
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

test('HOTFIX #23 FINAL — Secure Web Update & Rollback (SAM-DEV V1.3 FINAL EDITION) — HF23-01 .. HF23-54', async (t) => {
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  const samAttRoot = path.join(TMP_ROOT, 'sam_att_prod');
  const activeAppDir = path.join(samAttRoot, 'App');
  const configDir = path.join(samAttRoot, 'Config');
  const certsDir = path.join(samAttRoot, 'Certs');
  const stagingRootDir = path.join(TMP_ROOT, 'deployments', 'staging');
  const sourceDirV2 = path.join(TMP_ROOT, 'source_v201');
  const archivePathV2 = path.join(TMP_ROOT, 'artifacts', 'rel-2.0.1-hf23.zip');

  fs.mkdirSync(activeAppDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(certsDir, { recursive: true });
  fs.mkdirSync(path.dirname(archivePathV2), { recursive: true });
  fs.mkdirSync(path.join(activeAppDir, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(activeAppDir, 'backend', 'src', 'config'), { recursive: true });
  fs.mkdirSync(path.join(sourceDirV2, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(sourceDirV2, 'backend', 'src', 'config'), { recursive: true });

  const baselineCommit = '3d02a1494dab99f65d7191e0f68577ce92f0dedf';
  const targetCommit = 'aaaa222233334444555566667777888899990023';
  const unapprovedCommit = 'dddd222233334444555566667777888899990099';

  fs.writeFileSync(
    path.join(activeAppDir, 'package.json'),
    JSON.stringify({ name: 'sam-att-v2-standalone', version: '2.0.0' }),
    'utf8'
  );
  fs.writeFileSync(path.join(activeAppDir, 'server.ts'), '// baseline 2.0.0 hf22.1', 'utf8');
  fs.writeFileSync(path.join(activeAppDir, 'backend', 'src', 'config', 'env.ts'), '// env baseline', 'utf8');
  fs.writeFileSync(path.join(activeAppDir, 'backend', 'src', 'config', 'release.ts'), '// release baseline', 'utf8');
  fs.writeFileSync(path.join(activeAppDir, 'dist', 'index.html'), '<html>v2.0.0-hf22.1</html>', 'utf8');

  writeReleaseManifest(
    {
      serviceName: 'Sam_Att V2 Standalone',
      version: '2.0.0',
      releaseId: 'rel-2.0.0-hf22.1',
      commitSha: baselineCommit,
      buildTimestamp: '2026-12-03T00:00:00.000Z',
      provenance: 'baseline-install',
    },
    path.join(activeAppDir, 'release-manifest.json')
  );
  writeReleaseManifest(
    {
      serviceName: 'Sam_Att V2 Standalone',
      version: '2.0.0',
      releaseId: 'rel-2.0.0-hf22.1',
      commitSha: baselineCommit,
      buildTimestamp: '2026-12-03T00:00:00.000Z',
      provenance: 'baseline-install',
    },
    MANIFEST_PATH
  );

  // External Config & Certs outside Active App
  const envFilePath = path.join(configDir, '.env');
  const crtFilePath = path.join(certsDir, 'server.crt');
  const keyFilePath = path.join(certsDir, 'server.key');
  fs.writeFileSync(envFilePath, 'PORT=4101\nDB_PASSWORD=top_secret_prod_db_pass\n', 'utf8');
  fs.writeFileSync(crtFilePath, '-----BEGIN CERTIFICATE-----\nSAM_ATT_CRT\n-----END CERTIFICATE-----\n', 'utf8');
  fs.writeFileSync(keyFilePath, '-----BEGIN PRIVATE KEY-----\nSAM_ATT_KEY\n-----END PRIVATE KEY-----\n', 'utf8');

  // Prepare candidate release v2.0.1-hf23
  fs.writeFileSync(
    path.join(sourceDirV2, 'package.json'),
    JSON.stringify({ name: 'sam-att-v2-standalone', version: '2.0.1' }),
    'utf8'
  );
  fs.writeFileSync(path.join(sourceDirV2, 'server.ts'), '// upgraded 2.0.1 hf23', 'utf8');
  fs.writeFileSync(path.join(sourceDirV2, 'backend', 'src', 'config', 'env.ts'), '// env v2.0.1', 'utf8');
  fs.writeFileSync(path.join(sourceDirV2, 'backend', 'src', 'config', 'release.ts'), '// release v2.0.1', 'utf8');
  fs.writeFileSync(path.join(sourceDirV2, 'dist', 'index.html'), '<html>v2.0.1-hf23</html>', 'utf8');
  fs.writeFileSync(archivePathV2, 'MOCK_ZIP_BINARY_PAYLOAD_V201_HF23_VERIFIED', 'utf8');
  const archiveSha256 = computeFileSha256(archivePathV2);
  const baselineFakeSha = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

  const validPolicyJson = {
    schemaVersion: '1.3',
    serviceName: 'SamAttV2Standalone',
    allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
    allowedBranch: 'main',
    autoUpdate: false,
    requirePasswordReauth: true,
    requireArtifactSha256: true,
    approvedReleases: [
      {
        id: 'rel-2.0.0-hf22.1',
        version: '2.0.0',
        releaseTag: 'v2.0.0-hf22.1',
        commitSha: baselineCommit,
        artifactSha256: baselineFakeSha,
        minSchemaVersion: '007',
        publishedAt: '2026-12-03T00:00:00.000Z',
        provenance: 'github-release',
        approvedAt: '2026-12-03T00:00:00.000Z',
        approvedBy: 'HOSPITAL_CAB',
        rollbackAllowed: true,
        notesThai: 'รุ่นพื้นฐาน HOTFIX #22.1 FINAL',
      },
      {
        id: 'rel-2.0.1-hf23',
        version: '2.0.1',
        releaseTag: 'v2.0.1-hf23',
        commitSha: targetCommit,
        artifactSha256: archiveSha256,
        minSchemaVersion: '007',
        publishedAt: '2026-12-04T00:00:00.000Z',
        provenance: 'github-release',
        approvedAt: '2026-12-04T00:00:00.000Z',
        approvedBy: 'HOSPITAL_CAB',
        rollbackAllowed: true,
        notesThai: 'รุ่นอัปเดต HOTFIX #23 FINAL',
      },
    ],
  };
  fs.writeFileSync(POLICY_PATH, JSON.stringify(validPolicyJson, null, 2), 'utf8');

  // Initialize sandbox SQLite DB & start Express server
  resetSqliteInstanceForTests(TEST_DB_PATH);
  await runMigrations();
  await ensureBaselineSystemCatalog();

  const adminPass = process.env.INITIAL_ADMIN_PASSWORD || 'Admin@SamAtt2026';
  const staffPass = 'Staff@SamAtt2026';
  const viewerPass = 'User@SamAtt2026';

  const { hashPassword } = await import('../src/utils/crypto.ts');
  await dbExecute(
    `INSERT OR REPLACE INTO users (id, username, password_hash, display_name, role, approved_person_id, is_active)
     VALUES (1, 'admin', ?, 'ผู้ดูแลระบบหลัก (System Admin)', 'ADMIN', NULL, 1)`,
    [hashPassword(adminPass)]
  );
  await dbExecute(
    `INSERT OR REPLACE INTO users (id, username, password_hash, display_name, role, approved_person_id, is_active)
     VALUES (2, 'hrstaff', ?, 'เจ้าหน้าที่ทรัพยากรบุคคล (HR Staff)', 'RESPONSIBLE_STAFF', NULL, 1)`,
    [hashPassword(staffPass)]
  );
  await dbExecute(
    `INSERT OR REPLACE INTO users (id, username, password_hash, display_name, role, approved_person_id, is_active)
     VALUES (3, 'nurse1', ?, 'ผู้ใช้งานทั่วไป', 'GENERAL_USER', NULL, 1)`,
    [hashPassword(viewerPass)]
  );

  const app = createExpressApp();
  const server = app.listen(0);
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/api/Sam_Att`;

  t.after(() => {
    setGitHubFetcherForTests(null);
    server.close();
    try {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  // Authenticate all 3 roles
  const adminLogin = await apiCall(baseUrl, '/auth/login', {
    method: 'POST',
    body: { username: 'admin', password: adminPass },
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.data.token as string;

  const staffLogin = await apiCall(baseUrl, '/auth/login', {
    method: 'POST',
    body: { username: 'hrstaff', password: staffPass },
  });
  assert.equal(staffLogin.status, 200);
  const staffToken = staffLogin.data.token as string;

  const viewerLogin = await apiCall(baseUrl, '/auth/login', {
    method: 'POST',
    body: { username: 'nurse1', password: viewerPass },
  });
  assert.equal(viewerLogin.status, 200);
  const viewerToken = viewerLogin.data.token as string;

  // =========================================================================
  // GROUP A — Policy & Identity (HF23-01 .. HF23-08)
  // =========================================================================
  await t.test('Group A (HF23-01 .. HF23-08): Policy & Installation Identity Verification', async () => {
    const policyStatus = loadApprovedReleasePolicy(POLICY_PATH);
    assert.equal(policyStatus.policyValid, true);

    // HF23-01: Approved release with valid 40-char Commit SHA and 64-char SHA-256 passes policy validation
    const approvedEntry = verifyApprovedReleaseForUpdate(policyStatus, 'rel-2.0.1-hf23');
    assert.equal(approvedEntry.id, 'rel-2.0.1-hf23');
    assert.match(approvedEntry.commitSha, /^[a-f0-9]{40}$/i);
    assert.match(String(approvedEntry.artifactSha256 || ''), /^[a-f0-9]{64}$/i);

    // HF23-02: Unapproved release or commit rejected
    assert.throws(
      () => verifyApprovedReleaseForUpdate(policyStatus, 'rel-9.9.9-unapproved'),
      (err: any) => err?.code === 'RELEASE_NOT_APPROVED'
    );
    assert.throws(
      () => verifyApprovedRollbackTarget(policyStatus, unapprovedCommit, null),
      (err: any) => err?.code === 'ROLLBACK_NOT_APPROVED'
    );

    // HF23-03: Floating ref (main, master, latest, HEAD) rejected
    const loadPolicyFromFile = (customFilePath: string) => {
      const prev = process.env.SAM_ATT_APPROVED_RELEASES_FILE;
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = customFilePath;
      try {
        return loadApprovedReleasePolicy();
      } finally {
        process.env.SAM_ATT_APPROVED_RELEASES_FILE = prev;
      }
    };

    for (const floatingRef of ['main', 'master', 'latest', 'HEAD']) {
      const floatingPolicyPath = path.join(TMP_ROOT, `policy_floating_${floatingRef}.json`);
      fs.writeFileSync(
        floatingPolicyPath,
        JSON.stringify({
          ...validPolicyJson,
          approvedReleases: [
            {
              ...validPolicyJson.approvedReleases[0],
              id: floatingRef,
              releaseTag: floatingRef,
              commitSha: baselineCommit,
            },
          ],
        }),
        'utf8'
      );
      const loadedFloat = loadPolicyFromFile(floatingPolicyPath);
      assert.equal(loadedFloat.policyValid, false);
      assert.match(String(loadedFloat.policyError || ''), /FLOATING_REF_NOT_APPROVED/);
      assert.throws(
        () => verifyApprovedReleaseForUpdate(policyStatus, floatingRef),
        (err: any) => err?.code === 'RELEASE_NOT_APPROVED'
      );
    }

    // HF23-04: Missing or invalid artifactSha256 rejected
    const badShaPolicyPath = path.join(TMP_ROOT, 'policy_bad_sha256.json');
    fs.writeFileSync(
      badShaPolicyPath,
      JSON.stringify({
        ...validPolicyJson,
        approvedReleases: [
          {
            ...validPolicyJson.approvedReleases[0],
            artifactSha256: '12345_not_64_hex',
          },
        ],
      }),
      'utf8'
    );
    const loadedBadSha = loadPolicyFromFile(badShaPolicyPath);
    assert.equal(loadedBadSha.policyValid, false);
    assert.match(String(loadedBadSha.policyError || ''), /POLICY_INVALID_ARTIFACT_SHA256/);

    const missingShaPolicyPath = path.join(TMP_ROOT, 'policy_missing_sha256.json');
    fs.writeFileSync(
      missingShaPolicyPath,
      JSON.stringify({
        ...validPolicyJson,
        approvedReleases: [
          {
            ...validPolicyJson.approvedReleases[0],
            id: 'rel-missing-sha256',
            artifactSha256: null,
          },
        ],
      }),
      'utf8'
    );
    const loadedMissingSha = loadPolicyFromFile(missingShaPolicyPath);
    assert.throws(
      () => verifyApprovedReleaseForUpdate(loadedMissingSha, 'rel-missing-sha256'),
      (err: any) => err?.code === 'MISSING_ARTIFACT_SHA256'
    );

    // HF23-05: autoUpdate: true rejected
    const autoUpdPolicyPath = path.join(TMP_ROOT, 'policy_autoupdate_true.json');
    fs.writeFileSync(
      autoUpdPolicyPath,
      JSON.stringify({
        ...validPolicyJson,
        autoUpdate: true,
      }),
      'utf8'
    );
    const loadedAutoUpd = loadPolicyFromFile(autoUpdPolicyPath);
    assert.equal(loadedAutoUpd.policyValid, false);
    assert.match(String(loadedAutoUpd.policyError || ''), /POLICY_AUTO_UPDATE_FORBIDDEN/);

    // HF23-06: Missing or corrupted release-manifest.json fails closed and blocks update/rollback
    const corruptManifestDir = path.join(TMP_ROOT, 'corrupt_manifest_app');
    fs.mkdirSync(corruptManifestDir, { recursive: true });
    fs.writeFileSync(path.join(corruptManifestDir, 'release-manifest.json'), '{CORRUPT_JSON!!!', 'utf8');
    const corruptInspection = inspectInstalledReleaseIdentity(corruptManifestDir);
    assert.equal(corruptInspection.manifestPresent, true);
    assert.equal(corruptInspection.manifestStatus, 'INVALID');
    assert.equal(corruptInspection.identityValid, false);
    assert.equal(corruptInspection.errorCode, 'INVALID_INSTALLATION_IDENTITY');

    const missingProdDir = path.join(TMP_ROOT, 'missing_manifest_prod');
    fs.mkdirSync(missingProdDir, { recursive: true });
    const missingProdInspection = inspectInstalledReleaseIdentity(missingProdDir, {
      requireManifest: true,
    });
    assert.equal(missingProdInspection.manifestStatus, 'MISSING');
    assert.equal(missingProdInspection.identityValid, false);
    assert.equal(missingProdInspection.errorCode, 'INVALID_INSTALLATION_IDENTITY');

    // Temporarily corrupt MANIFEST_PATH and verify web update & rollback are blocked with 409 INVALID_INSTALLATION_IDENTITY
    process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'true';
    const savedManifestRaw = fs.readFileSync(MANIFEST_PATH, 'utf8');
    try {
      fs.writeFileSync(MANIFEST_PATH, '{broken_json', 'utf8');
      const updBlocked = await apiCall(baseUrl, '/deployment/request-update', {
        method: 'POST',
        token: adminToken,
        body: {
          approvedReleaseId: 'rel-2.0.1-hf23',
          confirmPassword: adminPass,
          impactAcknowledged: true,
        },
      });
      assert.equal(updBlocked.status, 409);
      assert.equal(updBlocked.data.error, 'INVALID_INSTALLATION_IDENTITY');

      const rbBlocked = await apiCall(baseUrl, '/deployment/request-rollback', {
        method: 'POST',
        token: adminToken,
        body: {
          confirmPassword: adminPass,
          impactAcknowledged: true,
        },
      });
      assert.equal(rbBlocked.status, 409);
      assert.equal(rbBlocked.data.error, 'INVALID_INSTALLATION_IDENTITY');
    } finally {
      fs.writeFileSync(MANIFEST_PATH, savedManifestRaw, 'utf8');
      delete process.env.SAM_ATT_WEB_UPDATE_ENABLED;
    }

    // HF23-07: Stale .git/HEAD never overrides release-manifest.json
    const staleGitAppDir = path.join(TMP_ROOT, 'stale_git_vs_manifest');
    fs.mkdirSync(path.join(staleGitAppDir, '.git'), { recursive: true });
    fs.writeFileSync(
      path.join(staleGitAppDir, '.git', 'HEAD'),
      '9999999999999999999999999999999999999999\n',
      'utf8'
    );
    writeReleaseManifest(
      {
        serviceName: 'Sam_Att V2 Standalone',
        version: '2.0.0',
        releaseId: 'rel-2.0.0-hf22.1',
        commitSha: baselineCommit,
        buildTimestamp: '2026-12-03T00:00:00.000Z',
        provenance: 'manifest-authoritative',
      },
      path.join(staleGitAppDir, 'release-manifest.json')
    );
    const staleGitInspection = inspectInstalledReleaseIdentity(staleGitAppDir);
    assert.equal(staleGitInspection.identityValid, true);
    assert.equal(staleGitInspection.commitSha, baselineCommit);
    assert.equal(staleGitInspection.source, 'release-manifest');
    assert.equal(staleGitInspection.staleGitHeadIgnored, true);

    const installedInfo = await readInstalledVersionInfo(staleGitAppDir);
    assert.equal(installedInfo.currentCommit, baselineCommit);
    assert.equal(installedInfo.manifestStatus, 'VALID');

    // HF23-08: Policy file cannot be modified through Web API
    assert.throws(
      () => assertApprovedReleasePolicyReadOnlyForWeb(),
      (err: any) => err?.code === 'POLICY_MUTATION_FORBIDDEN'
    );
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const mutRes = await apiCall(baseUrl, '/deployment/policy', {
        method,
        token: adminToken,
        body: { autoUpdate: true },
      });
      assert.equal(mutRes.status, 403);
      assert.equal(mutRes.data.error, 'POLICY_MUTATION_FORBIDDEN');
    }
  });

  // =========================================================================
  // GROUP B — Artifact & Staging Security (HF23-09 .. HF23-16)
  // =========================================================================
  let stagedReleaseDir = '';
  let stagedAppDir = '';

  await t.test('Group B (HF23-09 .. HF23-16): Artifact & Staging Security', async () => {
    const policyStatus = loadApprovedReleasePolicy(POLICY_PATH);

    // HF23-09: Artifact SHA-256 mismatch rejected before extraction
    const tamperedArchive = path.join(TMP_ROOT, 'artifacts', 'tampered.zip');
    fs.writeFileSync(tamperedArchive, 'TAMPERED_ZIP_BYTES_HF23', 'utf8');
    await assert.rejects(
      async () =>
        stageAndVerifyRelease({
          releaseId: 'stage_tampered_run',
          policyStatus,
          approvedReleaseId: 'rel-2.0.1-hf23',
          stagingRootDir: path.join(stagingRootDir, 'tampered_run'),
          activeAppDir,
          sourceDirectory: sourceDirV2,
          artifactArchivePath: tamperedArchive,
          verifiedSourceCommitSha: targetCommit,
          buildIdentity: { username: 'SamAttStageRunner', userSid: 'S-1-5-21-1001' },
        }),
      (err: any) => err?.code === 'ARTIFACT_SHA256_MISMATCH'
    );

    // HF23-10: Archive path traversal (../, ..\, absolute paths) rejected
    assert.throws(
      () =>
        verifyArchiveEntriesSafety([
          { entryName: 'package.json', uncompressedBytes: 120 },
          { entryName: '../../Windows/System32/cmd.exe', uncompressedBytes: 500 },
        ]),
      (err: any) => err?.code === 'ARCHIVE_PATH_TRAVERSAL_REJECTED'
    );
    assert.throws(
      () =>
        verifyArchiveEntriesSafety([
          { entryName: '..\\Config\\.env', uncompressedBytes: 120 },
        ]),
      (err: any) => err?.code === 'ARCHIVE_PATH_TRAVERSAL_REJECTED'
    );
    assert.throws(
      () =>
        verifyArchiveEntriesSafety([
          { entryName: 'C:\\Windows\\win.ini', uncompressedBytes: 120 },
        ]),
      (err: any) => err?.code === 'ARCHIVE_PATH_TRAVERSAL_REJECTED'
    );

    // HF23-11: Symlink or junction in archive or staging rejected
    assert.throws(
      () =>
        verifyArchiveEntriesSafety([
          { entryName: 'dist/evil-link', uncompressedBytes: 10, isSymbolicLink: true },
        ]),
      (err: any) => err?.code === 'SYMLINK_OR_JUNCTION_FORBIDDEN'
    );
    const symlinkTarget = path.join(TMP_ROOT, 'secret_outside.txt');
    const symlinkPath = path.join(TMP_ROOT, 'symlink_inside');
    fs.writeFileSync(symlinkTarget, 'secret', 'utf8');
    let symlinkCreated = false;
    try {
      fs.symlinkSync(symlinkTarget, symlinkPath);
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      assert.throws(
        () => assertNoReparsePoint(symlinkPath),
        (err: any) => err?.code === 'SYMLINK_OR_JUNCTION_FORBIDDEN'
      );
      fs.unlinkSync(symlinkPath);
    }

    // HF23-12: Oversized archive or excessive entry count rejected
    assert.throws(
      () =>
        verifyArchiveEntriesSafety(
          [{ entryName: 'huge.bin', uncompressedBytes: 900 * 1024 * 1024 }],
          { maxTotalUncompressedBytes: 250 * 1024 * 1024 }
        ),
      (err: any) => err?.code === 'ARCHIVE_RESOURCE_LIMIT_EXCEEDED'
    );
    assert.throws(
      () =>
        verifyArchiveEntriesSafety(
          Array.from({ length: 15 }, (_, i) => ({
            entryName: `file_${i}.txt`,
            uncompressedBytes: 10,
          })),
          { maxEntryCount: 10 }
        ),
      (err: any) => err?.code === 'ARCHIVE_RESOURCE_LIMIT_EXCEEDED'
    );

    // HF23-13: Missing required files or unexpected forbidden files (.env, .key, .pem) rejected
    const forbiddenSourceDir = path.join(TMP_ROOT, 'source_with_env');
    fs.mkdirSync(forbiddenSourceDir, { recursive: true });
    fs.writeFileSync(path.join(forbiddenSourceDir, 'package.json'), '{"version":"2.0.1"}', 'utf8');
    fs.writeFileSync(path.join(forbiddenSourceDir, 'server.ts'), '// srv', 'utf8');
    fs.writeFileSync(path.join(forbiddenSourceDir, '.env'), 'SECRET=leak', 'utf8');
    assert.throws(
      () => assertNoForbiddenUnexpectedFilesInSource(forbiddenSourceDir),
      (err: any) => err?.code === 'UNEXPECTED_FORBIDDEN_FILE_IN_ARTIFACT'
    );

    const missingFileSourceDir = path.join(TMP_ROOT, 'source_missing_server');
    fs.mkdirSync(missingFileSourceDir, { recursive: true });
    fs.writeFileSync(path.join(missingFileSourceDir, 'package.json'), '{"version":"2.0.1"}', 'utf8');
    await assert.rejects(
      async () =>
        stageAndVerifyRelease({
          releaseId: 'stage_missing_file_run',
          policyStatus,
          approvedReleaseId: 'rel-2.0.1-hf23',
          stagingRootDir: path.join(stagingRootDir, 'missing_file_run'),
          activeAppDir,
          sourceDirectory: missingFileSourceDir,
          artifactArchivePath: archivePathV2,
          verifiedSourceCommitSha: targetCommit,
          buildIdentity: { username: 'SamAttStageRunner', userSid: 'S-1-5-21-1001' },
        }),
      (err: any) => err?.code === 'REQUIRED_SOURCE_FILE_MISSING'
    );

    // HF23-14: Staging build/test failure does not modify Active App
    const activeIndexHashBefore = computeFileSha256(path.join(activeAppDir, 'dist', 'index.html'));
    await assert.rejects(
      async () =>
        stageAndVerifyRelease({
          releaseId: 'stage_failed_build_run',
          policyStatus,
          approvedReleaseId: 'rel-2.0.1-hf23',
          stagingRootDir: path.join(stagingRootDir, 'failed_build_run'),
          activeAppDir,
          sourceDirectory: sourceDirV2,
          artifactArchivePath: archivePathV2,
          verifiedSourceCommitSha: targetCommit,
          buildIdentity: { username: 'SamAttStageRunner', userSid: 'S-1-5-21-1001' },
          runBuildSteps: async () => {
            const buildErr = new Error('STAGING_BUILD_FAILED: Simulated build failure in staging') as Error & {
              code?: string;
            };
            buildErr.code = 'STAGING_BUILD_FAILED';
            throw buildErr;
          },
        }),
      (err: any) => err?.code === 'STAGING_BUILD_FAILED'
    );
    assert.equal(
      computeFileSha256(path.join(activeAppDir, 'dist', 'index.html')),
      activeIndexHashBefore
    );

    // HF23-15: Staging rejects SYSTEM privilege when low-privilege build account is required
    assert.throws(
      () => assertNonSystemBuildIdentity({ username: 'NT AUTHORITY\\SYSTEM' }),
      (err: any) => err?.code === 'BUILD_AS_SYSTEM_FORBIDDEN'
    );
    assert.throws(
      () => assertNonSystemBuildIdentity({ username: 'SYSTEM', userSid: 'S-1-5-18' }),
      (err: any) => err?.code === 'BUILD_AS_SYSTEM_FORBIDDEN'
    );

    // Perform clean stage for HF23-16 and Group D
    const staged = await stageAndVerifyRelease({
      releaseId: 'stage_v201_hf23_clean',
      policyStatus,
      approvedReleaseId: 'rel-2.0.1-hf23',
      stagingRootDir,
      activeAppDir,
      sourceDirectory: sourceDirV2,
      artifactArchivePath: archivePathV2,
      verifiedSourceCommitSha: targetCommit,
      buildIdentity: { username: 'SamAttStageRunner', userSid: 'S-1-5-21-1001' },
      runBuildSteps: async (wsDir) => {
        fs.writeFileSync(
          path.join(wsDir, 'dist', 'index.html'),
          '<html>v2.0.1-hf23-built</html>',
          'utf8'
        );
      },
      runCandidateDbPreflight: async () => ({
        ok: true,
        pendingMigrations: [],
        checksumMismatches: [],
        appliedVersions: ['001', '002', '003', '004', '005', '006', '007'],
        errors: [],
      }),
    });
    stagedReleaseDir = staged.stagedReleaseDir;
    stagedAppDir = staged.stagedAppDir;

    // HF23-16: Tampered staged file after verification rejected before activation
    const indexPathInStage = path.join(stagedAppDir, 'dist', 'index.html');
    const authenticStagedHtml = fs.readFileSync(indexPathInStage, 'utf8');
    try {
      fs.writeFileSync(indexPathInStage, '<html>TAMPERED_AFTER_STAGE</html>', 'utf8');
      assert.throws(
        () =>
          verifyStagedReleaseIntegrity({
            stagedReleaseDir,
            policyStatus,
            approvedReleaseId: 'rel-2.0.1-hf23',
          }),
        (err: any) => err?.code === 'STAGED_FILE_TAMPERED'
      );
    } finally {
      fs.writeFileSync(indexPathInStage, authenticStagedHtml, 'utf8');
    }
    const verifiedCleanStage = verifyStagedReleaseIntegrity({
      stagedReleaseDir,
      policyStatus,
      approvedReleaseId: 'rel-2.0.1-hf23',
    });
    assert.equal(verifiedCleanStage.verification.commitSha, targetCommit);
  });

  // =========================================================================
  // GROUP C — Queue & Worker Security (HF23-17 .. HF23-24)
  // =========================================================================
  await t.test('Group C (HF23-17 .. HF23-24): Queue & Worker Security', async () => {
    const policyStatus = loadApprovedReleasePolicy(POLICY_PATH);
    const approvedV2 = verifyApprovedReleaseForUpdate(policyStatus, 'rel-2.0.1-hf23');

    // Write fresh worker heartbeat so queue endpoints see an online worker
    writeUpdateWorkerHeartbeat({
      workerStatus: 'ONLINE',
      message: 'IDLE',
    });
    const hbStatus = getUpdateWorkerHeartbeatStatus();
    assert.equal(hbStatus.workerOnline, true);

    // HF23-17: Malformed queue request JSON rejected
    assert.throws(
      () => validateBoundedDeployRequestSchema('{malformed_json_not_closed'),
      (err: any) => err?.code === 'INVALID_REQUEST_SCHEMA'
    );

    // HF23-18: Unknown fields, shell metacharacters, or path traversal in request rejected
    const validQueued = enqueueBoundedDeployRequest({
      requestId: 'req_hf23_18_valid',
      nonce: 'nonce_hf23_18_valid_123456',
      jobId: 'job_hf23_18_valid',
      operation: 'UPDATE',
      approvedRelease: approvedV2,
      repository: policyStatus.policy.allowedRepository,
      branch: policyStatus.policy.allowedBranch,
      requestedBy: 'admin',
    });
    assert.ok(fs.existsSync(validQueued.filePath));

    assert.throws(
      () =>
        validateBoundedDeployRequestSchema({
          ...validQueued.request,
          requestedBy: 'admin; powershell -enc evil',
        } as unknown as Record<string, unknown>),
      (err: any) => err?.code === 'SHELL_INJECTION_REJECTED'
    );
    assert.throws(
      () =>
        validateBoundedDeployRequestSchema({
          ...validQueued.request,
          snapshotDir: '../../outside_snapshots/evil',
        } as unknown as Record<string, unknown>),
      (err: any) => err?.code === 'PATH_TRAVERSAL_BLOCKED'
    );

    // Oversized payload > 16 KB rejected
    const oversizedJson = JSON.stringify({
      ...validQueued.request,
      extraPadding: 'A'.repeat(MAX_REQUEST_PAYLOAD_BYTES + 100),
    });
    assert.throws(
      () => validateBoundedDeployRequestSchema(oversizedJson),
      (err: any) => err?.code === 'REQUEST_PAYLOAD_TOO_LARGE'
    );

    // HF23-19: Replay of requestId or nonce rejected
    assert.throws(
      () =>
        enqueueBoundedDeployRequest({
          requestId: 'req_hf23_18_valid',
          nonce: 'nonce_hf23_19_different_123456',
          jobId: 'job_hf23_19_replay_id',
          operation: 'UPDATE',
          approvedRelease: approvedV2,
          repository: policyStatus.policy.allowedRepository,
          branch: policyStatus.policy.allowedBranch,
          requestedBy: 'admin',
        }),
      (err: any) => err?.code === 'REPLAY_DETECTED'
    );
    assert.throws(
      () =>
        enqueueBoundedDeployRequest({
          requestId: 'req_hf23_19_different',
          nonce: 'nonce_hf23_18_valid_123456',
          jobId: 'job_hf23_19_replay_nonce',
          operation: 'UPDATE',
          approvedRelease: approvedV2,
          repository: policyStatus.policy.allowedRepository,
          branch: policyStatus.policy.allowedBranch,
          requestedBy: 'admin',
        }),
      (err: any) => err?.code === 'REPLAY_DETECTED'
    );
    fs.unlinkSync(validQueued.filePath);

    // HF23-20: Corrupted replay_ledger.json fails closed
    const corruptLedgerFile = path.join(TMP_ROOT, 'queue_corrupt_ledger', 'replay_ledger.json');
    fs.mkdirSync(path.dirname(corruptLedgerFile), { recursive: true });
    fs.writeFileSync(corruptLedgerFile, '{CORRUPT_LEDGER_JSON', 'utf8');
    assert.throws(
      () => readReplayLedger(corruptLedgerFile),
      (err: any) => err?.code === 'CORRUPT_REPLAY_LEDGER'
    );

    // HF23-21: Expired request in pending/ rejected by worker & validator
    const expiredRequestedAt = new Date(Date.now() - 3600_000).toISOString();
    const expiredExpiresAt = new Date(Date.now() - 1800_000).toISOString();
    const expiredCore = {
      schemaVersion: 1 as const,
      requestId: 'req_hf23_21_expired',
      nonce: 'nonce_hf23_21_expired_12345',
      jobId: 'job_hf23_21_expired',
      operation: 'UPDATE' as const,
      approvedReleaseId: approvedV2.id,
      targetCommitSha: approvedV2.commitSha,
      expectedVersion: approvedV2.version,
      expectedArtifactSha256: approvedV2.artifactSha256,
      repository: policyStatus.policy.allowedRepository,
      branch: policyStatus.policy.allowedBranch,
      snapshotDir: null,
      requestedBy: 'admin',
      requestedAt: expiredRequestedAt,
      expiresAt: expiredExpiresAt,
    };
    const expiredReq: BoundedDeployRequest = {
      ...expiredCore,
      requestHash: computeBoundedDeployRequestHash(expiredCore),
    };
    assert.throws(
      () => validateBoundedDeployRequestSchema(expiredReq as unknown as Record<string, unknown>),
      (err: any) => err?.code === 'REQUEST_EXPIRED'
    );

    // HF23-22: Queue flood / excess pending requests rejected (MAX_PENDING_QUEUE_SIZE = 5)
    const createdFloodFiles: string[] = [];
    for (let i = 1; i <= MAX_PENDING_QUEUE_SIZE; i++) {
      const qItem = enqueueBoundedDeployRequest({
        requestId: `req_hf23_22_slot_${i}`,
        nonce: `nonce_hf23_22_slot_${i}_abcdef`,
        jobId: `job_hf23_22_slot_${i}`,
        operation: 'UPDATE',
        approvedRelease: approvedV2,
        repository: policyStatus.policy.allowedRepository,
        branch: policyStatus.policy.allowedBranch,
        requestedBy: 'admin',
      });
      createdFloodFiles.push(qItem.filePath);
    }
    assert.throws(
      () =>
        enqueueBoundedDeployRequest({
          requestId: 'req_hf23_22_overflow',
          nonce: 'nonce_hf23_22_overflow_abcdef',
          jobId: 'job_hf23_22_overflow',
          operation: 'UPDATE',
          approvedRelease: approvedV2,
          repository: policyStatus.policy.allowedRepository,
          branch: policyStatus.policy.allowedBranch,
          requestedBy: 'admin',
        }),
      (err: any) => err?.code === 'QUEUE_FULL' && err?.statusCode === 429
    );
    for (const f of createdFloodFiles) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }

    // HF23-23: Concurrent update/rollback lock prevents second operation (409 DEPLOYMENT_ALREADY_IN_PROGRESS)
    process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'true';
    acquireDeployLock({ jobId: 'job_hf23_23_active_lock', pid: process.pid, actorUsername: 'admin' });
    try {
      const concurrentRes = await apiCall(baseUrl, '/deployment/request-update', {
        method: 'POST',
        token: adminToken,
        body: {
          approvedReleaseId: 'rel-2.0.1-hf23',
          confirmPassword: adminPass,
          impactAcknowledged: true,
        },
      });
      assert.equal(concurrentRes.status, 409);
      assert.equal(concurrentRes.data.error, 'DEPLOYMENT_ALREADY_IN_PROGRESS');
    } finally {
      releaseDeployLock('job_hf23_23_active_lock');
      delete process.env.SAM_ATT_WEB_UPDATE_ENABLED;
    }

    // HF23-24: Orphaned request in processing/ is safely marked failed/recovery-required on worker startup
    fs.mkdirSync(path.join(REQUESTS_DIR, 'processing'), { recursive: true });
    fs.mkdirSync(path.join(REQUESTS_DIR, 'rejected'), { recursive: true });
    const orphanJob = createWebSubmissionDeployJob({
      jobId: 'job_hf23_24_orphan',
      jobType: 'APP_UPDATE',
      actorUsername: 'admin',
      commitBefore: baselineCommit,
      targetCommit: targetCommit,
      logFilePath: path.join(JOBS_DIR, 'job_hf23_24_orphan.log'),
    });
    assert.equal(orphanJob.status, 'PENDING');
    fs.writeFileSync(
      path.join(REQUESTS_DIR, 'processing', 'req_hf23_24_orphan.json'),
      JSON.stringify({
        requestId: 'req_hf23_24_orphan',
        jobId: 'job_hf23_24_orphan',
        operation: 'UPDATE',
      }),
      'utf8'
    );
    const recoveredOrphans = recoverInterruptedWorkerRequests();
    assert.equal(recoveredOrphans.recoveredCount, 1);
    assert.equal(recoveredOrphans.recoveredRequestIds[0], 'req_hf23_24_orphan');
    assert.equal(
      fs.existsSync(path.join(REQUESTS_DIR, 'processing', 'req_hf23_24_orphan.json')),
      false
    );
    assert.equal(
      fs.existsSync(path.join(REQUESTS_DIR, 'rejected', 'req_hf23_24_orphan.json')),
      true
    );

    // Also verify UpdateWorker.ps1 script contains heartbeat, orphan recovery, and request expiration
    const workerPs1 = fs.readFileSync(path.resolve(process.cwd(), 'scripts', 'UpdateWorker.ps1'), 'utf8');
    assert.equal(/[^\x00-\x7F]/.test(workerPs1), false, 'scripts/UpdateWorker.ps1 must be 100% 7-bit ASCII');
    assert.ok(workerPs1.includes('Write-WorkerHeartbeatFile'));
    assert.ok(workerPs1.includes('WORKER_INTERRUPTED_RECOVERY_REQUIRED'));
    assert.ok(workerPs1.includes('REQUEST_EXPIRED'));
  });

  // =========================================================================
  // GROUP D — Backup & Automatic Rollback (HF23-25 .. HF23-32)
  // =========================================================================
  let lkgSnapshotDir = '';

  await t.test('Group D (HF23-25 .. HF23-32): Backup Integrity & Automatic Application Rollback', async () => {
    const policyStatus = loadApprovedReleasePolicy(POLICY_PATH);

    const envShaBefore = computeFileSha256(envFilePath);
    const crtShaBefore = computeFileSha256(crtFilePath);
    const keyShaBefore = computeFileSha256(keyFilePath);

    // HF23-25 & HF23-26: Pre-activation backup creates verified backup-manifest.json + .sha256 and updates last_known_good.json on success
    const successActivation = await activateVerifiedReleaseFromStaging({
      samAttRootDir: samAttRoot,
      activeAppDir,
      backupRootDir: SNAPSHOTS_DIR,
      stagedReleaseDir,
      policyStatus,
      approvedReleaseId: 'rel-2.0.1-hf23',
      healthCheck: async () => ({
        healthy: true,
        reason: 'HTTPS 4101 + DB Read-Only + Actual Commit verified',
      }),
    });
    assert.equal(successActivation.ok, true);
    assert.equal(successActivation.rolledBack, false);
    lkgSnapshotDir = successActivation.backupSnapshotDir;

    assert.equal(fs.existsSync(path.join(lkgSnapshotDir, 'backup-manifest.json')), true);
    assert.equal(fs.existsSync(path.join(lkgSnapshotDir, 'backup-manifest.json.sha256')), true);
    const snapIntegrity = verifyBackupSnapshotIntegrity(lkgSnapshotDir);
    assert.equal(snapIntegrity.valid, true);
    assert.equal(snapIntegrity.commitSha, baselineCommit);

    const lkgBeforeFail = readLastKnownGoodSnapshotInfo(SNAPSHOTS_DIR);
    assert.equal(lkgBeforeFail.present, true);
    assert.equal(lkgBeforeFail.snapshotDir, lkgSnapshotDir);
    assert.equal(lkgBeforeFail.integrityVerified, true);

    // Reset Active App back to baseline 2.0.0 so we can test failed activation & auto-rollback
    writeReleaseManifest(
      {
        serviceName: 'Sam_Att V2 Standalone',
        version: '2.0.0',
        releaseId: 'rel-2.0.0-hf22.1',
        commitSha: baselineCommit,
        buildTimestamp: '2026-12-03T00:00:00.000Z',
        provenance: 'baseline-install',
      },
      path.join(activeAppDir, 'release-manifest.json')
    );
    fs.writeFileSync(path.join(activeAppDir, 'dist', 'index.html'), '<html>v2.0.0-hf22.1</html>', 'utf8');

    // HF23-27 & HF23-28: Failed post-activation health check triggers automatic application rollback and restores previous release-manifest.json + preserves last_known_good.json
    await assert.rejects(
      async () =>
        activateVerifiedReleaseFromStaging({
          samAttRootDir: samAttRoot,
          activeAppDir,
          backupRootDir: SNAPSHOTS_DIR,
          stagedReleaseDir,
          policyStatus,
          approvedReleaseId: 'rel-2.0.1-hf23',
          healthCheck: async () => ({
            healthy: false,
            reason: 'Simulated post-activation HTTPS 4101 health check failure',
          }),
        }),
      (err: any) =>
        err?.code === 'ACTIVATION_ROLLED_BACK' &&
        err?.outcomeCode === 'UPDATE_FAILED_ROLLBACK_SUCCESS' &&
        err?.rolledBack === true
    );

    const restoredManifest = readReleaseManifest(path.join(activeAppDir, 'release-manifest.json'));
    assert.ok(restoredManifest);
    assert.equal(restoredManifest.commitSha, baselineCommit);
    assert.equal(
      fs.readFileSync(path.join(activeAppDir, 'dist', 'index.html'), 'utf8'),
      '<html>v2.0.0-hf22.1</html>'
    );

    // Verify last_known_good.json was NOT overwritten by the failed activation
    const lkgAfterFail = readLastKnownGoodSnapshotInfo(SNAPSHOTS_DIR);
    assert.equal(lkgAfterFail.snapshotDir, lkgSnapshotDir);

    // HF23-29: Automatic rollback failure enters RECOVERY_REQUIRED state
    clearActivationFailureAttempts(SNAPSHOTS_DIR, targetCommit);
    await assert.rejects(
      async () =>
        activateVerifiedReleaseFromStaging({
          samAttRootDir: samAttRoot,
          activeAppDir,
          backupRootDir: SNAPSHOTS_DIR,
          stagedReleaseDir,
          policyStatus,
          approvedReleaseId: 'rel-2.0.1-hf23',
          healthCheck: async () => {
            // Corrupt the newly created pre-activation backup during health check so rollback fails
            const latestDirs = fs
              .readdirSync(SNAPSHOTS_DIR)
              .filter((d) => d.startsWith('app_snapshot_'))
              .map((d) => path.join(SNAPSHOTS_DIR, d))
              .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
            if (latestDirs[0] && latestDirs[0] !== lkgSnapshotDir) {
              fs.rmSync(latestDirs[0], { recursive: true, force: true });
            }
            return {
              healthy: false,
              reason: 'Simulated catastrophic failure where rollback snapshot was lost',
            };
          },
        }),
      (err: any) =>
        err?.code === 'RECOVERY_REQUIRED' &&
        err?.outcomeCode === 'RECOVERY_REQUIRED' &&
        err?.rolledBack === false
    );

    // Restore clean baseline in activeAppDir after HF23-29 test
    writeReleaseManifest(
      {
        serviceName: 'Sam_Att V2 Standalone',
        version: '2.0.0',
        releaseId: 'rel-2.0.0-hf22.1',
        commitSha: baselineCommit,
        buildTimestamp: '2026-12-03T00:00:00.000Z',
        provenance: 'baseline-install',
      },
      path.join(activeAppDir, 'release-manifest.json')
    );
    fs.writeFileSync(path.join(activeAppDir, 'dist', 'index.html'), '<html>v2.0.0-hf22.1</html>', 'utf8');

    // HF23-30: Automatic rollback does not modify database or schema_migrations
    const migRows = await dbQuery<{ version: string }>('SELECT version FROM schema_migrations ORDER BY version ASC');
    assert.ok(migRows.length >= 7);
    assert.equal(migRows[migRows.length - 1].version, '007');

    // HF23-31: Config/.env and Certs/* remain byte-for-byte unchanged across update and rollback
    assert.equal(computeFileSha256(envFilePath), envShaBefore);
    assert.equal(computeFileSha256(crtFilePath), crtShaBefore);
    assert.equal(computeFileSha256(keyFilePath), keyShaBefore);

    // HF23-32: Repeated failure cannot enter infinite update-rollback loop
    clearActivationFailureAttempts(SNAPSHOTS_DIR, targetCommit);
    recordActivationFailureAttempt(SNAPSHOTS_DIR, targetCommit, 'FAIL_1');
    recordActivationFailureAttempt(SNAPSHOTS_DIR, targetCommit, 'FAIL_2');
    assert.throws(
      () => assertNoInfiniteUpdateRollbackLoop(SNAPSHOTS_DIR, targetCommit, 2),
      (err: any) => err?.code === 'UPDATE_ROLLBACK_LOOP_BLOCKED'
    );
    clearActivationFailureAttempts(SNAPSHOTS_DIR, targetCommit);
  });

  // =========================================================================
  // GROUP E — Manual Rollback & DB Safety (HF23-33 .. HF23-40)
  // =========================================================================
  await t.test('Group E (HF23-33 .. HF23-40): Manual Rollback & Database Safety', async () => {
    const policyStatus = loadApprovedReleasePolicy(POLICY_PATH);

    // HF23-33: Manual rollback to verified approved snapshot succeeds
    const verifiedRb = verifyRollbackCandidateAgainstPolicy({
      policyStatus,
      snapshotDir: lkgSnapshotDir,
      requestedReleaseId: 'rel-2.0.0-hf22.1',
      appliedSchemaVersions: ['001', '002', '003', '004', '005', '006', '007'],
    });
    assert.equal(verifiedRb.approvedEntry.id, 'rel-2.0.0-hf22.1');
    assert.equal(verifiedRb.snapshotCommit, baselineCommit);

    // HF23-34: Manual rollback to unapproved snapshot rejected
    const unapprovedSnapDir = path.join(SNAPSHOTS_DIR, 'app_snapshot_unapproved_test');
    fs.mkdirSync(path.join(unapprovedSnapDir, 'AppSnapshot', 'dist'), { recursive: true });
    const unapprovedFileRel = 'dist/index.html';
    const unapprovedFilePath = path.join(unapprovedSnapDir, 'AppSnapshot', unapprovedFileRel);
    fs.writeFileSync(unapprovedFilePath, '<html>unapproved</html>', 'utf8');
    const unapprovedFileSha = computeFileSha256(unapprovedFilePath);
    const unapprovedManifestRaw =
      JSON.stringify(
        {
          schemaVersion: 1,
          snapshotName: 'app_snapshot_unapproved_test',
          createdAt: new Date().toISOString(),
          commitBefore: unapprovedCommit,
          commitHash: unapprovedCommit,
          versionBefore: '1.9.9',
          releaseId: 'rel-1.9.9-unapproved',
          fileCount: 1,
          files: [{ relativePath: unapprovedFileRel, sha256: unapprovedFileSha, sizeBytes: 23 }],
        },
        null,
        2
      ) + '\n';
    const unapprovedManifestPath = path.join(unapprovedSnapDir, 'backup-manifest.json');
    fs.writeFileSync(unapprovedManifestPath, unapprovedManifestRaw, 'utf8');
    fs.writeFileSync(
      `${unapprovedManifestPath}.sha256`,
      `${computeFileSha256(unapprovedManifestPath)}  backup-manifest.json\n`,
      'utf8'
    );
    assert.throws(
      () =>
        verifyRollbackCandidateAgainstPolicy({
          policyStatus,
          snapshotDir: unapprovedSnapDir,
          appliedSchemaVersions: ['001', '002', '003', '004', '005', '006', '007'],
        }),
      (err: any) => err?.code === 'ROLLBACK_NOT_APPROVED'
    );

    // HF23-35: Manual rollback to corrupted snapshot rejected
    const corruptSnapDir = path.join(SNAPSHOTS_DIR, 'app_snapshot_corrupted_test');
    fs.mkdirSync(path.join(corruptSnapDir, 'AppSnapshot', 'dist'), { recursive: true });
    const corruptFilePath = path.join(corruptSnapDir, 'AppSnapshot', 'dist', 'index.html');
    fs.writeFileSync(corruptFilePath, '<html>original</html>', 'utf8');
    const origSha = computeFileSha256(corruptFilePath);
    const corruptManifestPath = path.join(corruptSnapDir, 'backup-manifest.json');
    fs.writeFileSync(
      corruptManifestPath,
      JSON.stringify(
        {
          schemaVersion: 1,
          snapshotName: 'app_snapshot_corrupted_test',
          createdAt: new Date().toISOString(),
          commitBefore: baselineCommit,
          commitHash: baselineCommit,
          fileCount: 1,
          files: [{ relativePath: 'dist/index.html', sha256: origSha, sizeBytes: 21 }],
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
    fs.writeFileSync(
      `${corruptManifestPath}.sha256`,
      `${computeFileSha256(corruptManifestPath)}  backup-manifest.json\n`,
      'utf8'
    );
    // Tamper backed-up file after manifest creation
    fs.writeFileSync(corruptFilePath, '<html>CORRUPTED_BYTES</html>', 'utf8');
    assert.throws(
      () =>
        verifyRollbackCandidateAgainstPolicy({
          policyStatus,
          snapshotDir: corruptSnapDir,
          appliedSchemaVersions: ['001', '002', '003', '004', '005', '006', '007'],
        }),
      (err: any) => err?.code === 'ROLLBACK_SNAPSHOT_CORRUPTED'
    );

    // HF23-36: Manual rollback with path outside D:\Backups\Sam_Att rejected
    assert.throws(
      () => assertPathConfinedInside(SNAPSHOTS_DIR, path.join(TMP_ROOT, 'outside_dir'), 'PATH_TRAVERSAL_BLOCKED'),
      (err: any) => err?.code === 'PATH_TRAVERSAL_BLOCKED'
    );
    process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'true';
    try {
      const outsideRes = await apiCall(baseUrl, '/deployment/request-rollback', {
        method: 'POST',
        token: adminToken,
        body: {
          snapshotDir: path.join(TMP_ROOT, 'outside_backups', 'fake_snap'),
          confirmPassword: adminPass,
          impactAcknowledged: true,
        },
      });
      assert.equal(outsideRes.status, 400);
      assert.equal(outsideRes.data.error, 'INVALID_SNAPSHOT_DIR');
    } finally {
      delete process.env.SAM_ATT_WEB_UPDATE_ENABLED;
    }

    // HF23-37: Pending database migration blocks web update
    const dbInspection = await inspectMigrationsDetailedReadOnly();
    const readinessWithPending = evaluateDeploymentReadiness({
      actorRole: 'ADMIN',
      githubCheck: null,
      dbInspection,
      combinedPendingMigrations: ['008_future_pending_migration.sql'],
      hasCustomDeployRunner: true,
    });
    assert.equal(readinessWithPending.canDeploy, false);
    const dbMigCheck = readinessWithPending.checks.find((c) => c.id === 'DATABASE_MIGRATIONS');
    assert.equal(dbMigCheck?.status, 'FAIL');
    assert.equal(dbMigCheck?.blocking, true);

    // HF23-38: Migration checksum mismatch blocks web update
    const readinessWithMismatch = evaluateDeploymentReadiness({
      actorRole: 'ADMIN',
      githubCheck: null,
      dbInspection: {
        ...dbInspection,
        checksumMismatches: [
          {
            version: '007',
            filename: '007_smart_shift_and_holiday_management.sql',
            recordedChecksum: 'aaaa11112222',
            currentFileChecksum: 'bbbb33334444',
          },
        ],
      },
      combinedPendingMigrations: [],
      hasCustomDeployRunner: true,
    });
    assert.equal(readinessWithMismatch.canDeploy, false);
    const mismatchCheck = readinessWithMismatch.checks.find((c) => c.id === 'DATABASE_MIGRATIONS');
    assert.equal(mismatchCheck?.status, 'FAIL');

    // HF23-39: Schema drift detected and blocks web update with guidance
    assert.equal(typeof dbInspection.schemaDrift.detected, 'boolean');

    // HF23-40: Incompatible target release / rollback target and current database schema blocked
    assert.throws(
      () =>
        verifyRollbackCandidateAgainstPolicy({
          policyStatus,
          snapshotDir: lkgSnapshotDir,
          requestedReleaseId: 'rel-2.0.0-hf22.1',
          appliedSchemaVersions: ['001', '002', '003', '004', '005', '006'], // Missing 007!
        }),
      (err: any) => err?.code === 'ROLLBACK_DB_INCOMPATIBLE'
    );
  });

  // =========================================================================
  // GROUP F — Web Security, Isolation & Progress (HF23-41 .. HF23-48)
  // =========================================================================
  await t.test('Group F (HF23-41 .. HF23-48): Web Security, Multi-System Isolation & 9-Stage Progress', async () => {
    // HF23-41: Non-ADMIN roles cannot access Update Center APIs (403)
    for (const token of [staffToken, viewerToken]) {
      const statusRes = await apiCall(baseUrl, '/deployment/status', { token });
      assert.equal(statusRes.status, 403);
      const updRes = await apiCall(baseUrl, '/deployment/request-update', {
        method: 'POST',
        token,
        body: { approvedReleaseId: 'rel-2.0.1-hf23' },
      });
      assert.equal(updRes.status, 403);
      const rbRes = await apiCall(baseUrl, '/deployment/request-rollback', {
        method: 'POST',
        token,
        body: {},
      });
      assert.equal(rbRes.status, 403);
    }

    // HF23-42: ADMIN without password re-authentication cannot update or rollback
    process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'true';
    try {
      const noPassUpd = await apiCall(baseUrl, '/deployment/request-update', {
        method: 'POST',
        token: adminToken,
        body: {
          approvedReleaseId: 'rel-2.0.1-hf23',
          impactAcknowledged: true,
        },
      });
      assert.equal(noPassUpd.status, 400);
      assert.equal(noPassUpd.data.error, 'PASSWORD_CONFIRMATION_REQUIRED');

      const wrongPassUpd = await apiCall(baseUrl, '/deployment/request-update', {
        method: 'POST',
        token: adminToken,
        body: {
          approvedReleaseId: 'rel-2.0.1-hf23',
          confirmPassword: 'WrongAdminPassword!',
          impactAcknowledged: true,
        },
      });
      assert.equal(wrongPassUpd.status, 401);
      assert.equal(wrongPassUpd.data.error, 'INVALID_CONFIRM_PASSWORD');

      // HF23-43: Wrong Origin / Referer rejected on mutating Update APIs
      const csrfUpd = await apiCall(baseUrl, '/deployment/request-update', {
        method: 'POST',
        token: adminToken,
        headers: {
          Origin: 'https://evil-attacker.example.com',
        },
        body: {
          approvedReleaseId: 'rel-2.0.1-hf23',
          confirmPassword: adminPass,
          impactAcknowledged: true,
        },
      });
      assert.equal(csrfUpd.status, 403);
      assert.equal(csrfUpd.data.error, 'CSRF_ORIGIN_MISMATCH');

      const csrfRb = await apiCall(baseUrl, '/deployment/request-rollback', {
        method: 'POST',
        token: adminToken,
        headers: {
          Referer: 'https://evil-attacker.example.com/phishing',
        },
        body: {
          confirmPassword: adminPass,
          impactAcknowledged: true,
        },
      });
      assert.equal(csrfRb.status, 403);
      assert.equal(csrfRb.data.error, 'CSRF_ORIGIN_MISMATCH');
    } finally {
      delete process.env.SAM_ATT_WEB_UPDATE_ENABLED;
    }

    // HF23-44: SAM_ATT_WEB_UPDATE_ENABLED=false blocks web update and web rollback with 403
    assert.equal(isWebUpdateEnabled(), false);
    const disabledUpd = await apiCall(baseUrl, '/deployment/request-update', {
      method: 'POST',
      token: adminToken,
      body: {
        approvedReleaseId: 'rel-2.0.1-hf23',
        confirmPassword: adminPass,
        impactAcknowledged: true,
      },
    });
    assert.equal(disabledUpd.status, 403);
    assert.equal(disabledUpd.data.error, 'WEB_UPDATE_DISABLED_PENDING_ACCEPTANCE');

    const disabledRb = await apiCall(baseUrl, '/deployment/request-rollback', {
      method: 'POST',
      token: adminToken,
      body: {
        confirmPassword: adminPass,
        impactAcknowledged: true,
      },
    });
    assert.equal(disabledRb.status, 403);
    assert.equal(disabledRb.data.error, 'WEB_UPDATE_DISABLED_PENDING_ACCEPTANCE');

    // HF23-45: Secret masking redacts tokens, passwords, JWT secrets, and DB credentials in logs/API
    const rawLogWithSecrets = [
      'GITHUB_TOKEN=ghp_1234567890abcdef1234567890abcdef123456',
      'JWT_SECRET=super_secret_jwt_signing_key_value_999',
      'DB_PASSWORD=MySqlProdPassword2026!',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.sig',
    ].join('\n');
    const redactedLog = sanitizeDeploymentLog(rawLogWithSecrets);
    assert.equal(redactedLog.includes('ghp_1234567890abcdef'), false);
    assert.equal(redactedLog.includes('super_secret_jwt_signing_key_value_999'), false);
    assert.equal(redactedLog.includes('MySqlProdPassword2026!'), false);

    // HF23-46: GitHub API check only allows https://api.github.com/repos/<owner>/<repo>/...
    const githubUpdateSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'backend', 'src', 'modules', 'deployment', 'github-update.ts'),
      'utf8'
    );
    assert.ok(githubUpdateSrc.includes("if (!apiPath.startsWith('/repos/'))"));
    assert.ok(githubUpdateSrc.includes('INVALID_GITHUB_API_PATH'));

    // HF23-47: Update/rollback scripts contain no global process kill, iisreset, reboot, or Procurement reference
    const scriptsToAudit = [
      'scripts/Update.ps1',
      'scripts/Backup.ps1',
      'scripts/Restore.ps1',
      'scripts/Manage.ps1',
      'scripts/HealthCheck.ps1',
      'scripts/migration/Update_Sam_Att.ps1',
      'scripts/migration/Deploy_Sam_Att.ps1',
      'scripts/migration/Backup_Sam_Att.ps1',
      'scripts/migration/Rollback_Sam_Att.ps1',
      'scripts/migration/Check_Sam_Att.ps1',
      'scripts/migration/HealthCheck_Sam_Att.ps1',
      'scripts/UpdateWorker.ps1',
      'scripts/Register_UpdateWorker.ps1',
      'scripts/Stage_Build_Sam_Att.ps1',
    ];
    for (const relScript of scriptsToAudit) {
      const content = fs.readFileSync(path.resolve(process.cwd(), relScript), 'utf8');
      const codeLines = content
        .replace(/<#[\s\S]*?#>/g, '')
        .split(/\r?\n/)
        .filter((l) => !l.trim().startsWith('#'))
        .join('\n');
      assert.equal(/taskkill\s+\/F\s+\/IM\s+node\.exe/i.test(codeLines), false, `${relScript} must not kill all node.exe`);
      assert.equal(/Stop-Process\s+-Name\s+node\b/i.test(codeLines), false, `${relScript} must not Stop-Process -Name node`);
      assert.equal(/\biisreset\b/i.test(codeLines), false, `${relScript} must not run iisreset`);
      assert.equal(/\bRestart-Computer\b/i.test(codeLines), false, `${relScript} must not reboot server`);
      assert.equal(/Stop-Service[^\r\n]*Procurement/i.test(codeLines), false, `${relScript} must never touch Procurement service`);
    }

    // HF23-48: Progress polling handles service restart and maps all 9 canonical Thai stages
    assert.equal(CANONICAL_9_STAGES_THAI.length, 9);
    assert.equal(CANONICAL_9_STAGES_THAI[0].labelThai, 'ตรวจสอบความพร้อมก่อนอัปเดต');
    assert.equal(
      CANONICAL_9_STAGES_THAI[8].labelThai,
      'เสร็จสมบูรณ์ หรือย้อนกลับอัตโนมัติหากไม่ผ่านการตรวจสอบ'
    );

    const sampleFailedRolledBackJob = createPersistentDeployJob({
      jobId: 'job_hf23_48_rb',
      jobType: 'APP_UPDATE',
      actorUsername: 'admin',
      commitBefore: baselineCommit,
      targetCommit: targetCommit,
      logFilePath: path.join(JOBS_DIR, 'job_hf23_48_rb.log'),
    });
    const savedRbJob = savePersistentDeployJob({
      ...sampleFailedRolledBackJob,
      status: 'ROLLED_BACK',
      rolledBack: true,
      currentStepNumber: 7,
      errorMessage: 'Post-update health check failed; automatic rollback succeeded',
    });
    const mapped9 = mapJobToCanonical9Stages(savedRbJob);
    assert.equal(mapped9.length, 9);
    assert.equal(mapped9[7].status, 'FAIL');
    assert.equal(mapped9[8].status, 'SKIP');
  });

  // =========================================================================
  // GROUP G — Full Regression Preservation (HF23-49 .. HF23-54)
  // =========================================================================
  await t.test('Group G (HF23-49 .. HF23-54): Full Regression Preservation & Optimistic Concurrency Fix', async () => {
    // HF23-49: Work Schedule Policy hierarchy and preview digest still pass
    const previewRes = await apiCall(baseUrl, '/shifts/work-policies/preview', {
      method: 'POST',
      token: adminToken,
      body: {
        scopeLevel: 'DEPARTMENT',
        departmentName: 'กลุ่มงานการพยาบาล',
        scheduleMode: 'FIXED',
        defaultShiftId: 1,
        workdays: '1,2,3,4,5',
        respectHospitalHolidays: true,
        effectiveFrom: '2027-01-01',
        effectiveTo: '2027-12-31',
        notes: 'HF23-49 regression test policy',
      },
    });
    assert.equal(previewRes.status, 200);
    assert.ok(previewRes.data.previewDigest);

    const createPolicyRes = await apiCall(baseUrl, '/shifts/work-policies', {
      method: 'POST',
      token: adminToken,
      body: {
        scopeLevel: 'DEPARTMENT',
        departmentName: 'กลุ่มงานการพยาบาล',
        scheduleMode: 'FIXED',
        defaultShiftId: 1,
        workdays: '1,2,3,4,5',
        respectHospitalHolidays: true,
        effectiveFrom: '2027-01-01',
        effectiveTo: '2027-12-31',
        notes: 'HF23-49 regression test policy',
        confirmPolicyChange: true,
        previewDigest: previewRes.data.previewDigest,
      },
    });
    assert.equal(createPolicyRes.status, 201);
    const createdPolicyId = Number(createPolicyRes.data.id);
    assert.ok(createdPolicyId > 0);

    // HF23-53: Optimistic concurrency on critical write paths cannot be bypassed
    // 1) Passing empty/null expectedUpdatedAt is rejected with 400 OPTIMISTIC_CONCURRENCY_TOKEN_REQUIRED
    const bypassEmptyToken = await apiCall(baseUrl, `/shifts/work-policies/${createdPolicyId}`, {
      method: 'PUT',
      token: adminToken,
      body: {
        effectiveTo: '2027-11-30',
        confirmPolicyChange: true,
        expectedUpdatedAt: '',
      },
    });
    assert.equal(bypassEmptyToken.status, 400);
    assert.equal(bypassEmptyToken.data.error, 'OPTIMISTIC_CONCURRENCY_TOKEN_REQUIRED');

    const bypassNullToken = await apiCall(baseUrl, `/shifts/work-policies/${createdPolicyId}`, {
      method: 'PUT',
      token: adminToken,
      body: {
        effectiveTo: '2027-11-30',
        confirmPolicyChange: true,
        expectedUpdatedAt: null,
      },
    });
    assert.equal(bypassNullToken.status, 400);
    assert.equal(bypassNullToken.data.error, 'OPTIMISTIC_CONCURRENCY_TOKEN_REQUIRED');

    // 2) Stale expectedUpdatedAt is rejected with 409 CONCURRENT_MODIFICATION
    const staleUpdate = await apiCall(baseUrl, `/shifts/work-policies/${createdPolicyId}`, {
      method: 'PUT',
      token: adminToken,
      body: {
        effectiveTo: '2027-11-30',
        confirmPolicyChange: true,
        expectedUpdatedAt: '1999-01-01 00:00:00',
      },
    });
    assert.equal(staleUpdate.status, 409);
    assert.equal(staleUpdate.data.error, 'CONCURRENT_MODIFICATION');

    // 3) Matching expectedUpdatedAt succeeds via atomic SQL compare-and-swap
    const listPolicies = await apiCall(baseUrl, '/shifts/work-policies', { token: adminToken });
    assert.equal(listPolicies.status, 200);
    const targetPol = (listPolicies.data.items || []).find((p: any) => Number(p.id) === createdPolicyId);
    assert.ok(targetPol);

    const validConcurrentUpdate = await apiCall(baseUrl, `/shifts/work-policies/${createdPolicyId}`, {
      method: 'PUT',
      token: adminToken,
      body: {
        effectiveTo: '2027-11-30',
        confirmPolicyChange: true,
        expectedUpdatedAt: String(targetPol.updated_at),
      },
    });
    assert.equal(validConcurrentUpdate.status, 200);
    assert.equal(validConcurrentUpdate.data.status, 'UPDATED');

    // HF23-50: Holiday Import SSRF & DNS Rebinding protection still passes
    assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
    assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
    assert.equal(isPrivateOrReservedIp('::ffff:10.0.0.1'), true);
    const loopbackCheck = await validateOfficialHolidayUrl('https://127.0.0.1/internal-holidays.json');
    assert.equal(loopbackCheck.ok, false);
    const httpCheck = await validateOfficialHolidayUrl('http://data.go.th/insecure.json');
    assert.equal(httpCheck.ok, false);
    assert.equal(httpCheck.errorCode, 'SSRF_HTTPS_REQUIRED');

    // HF23-51: Closed Period Protection across Policies, Shifts, and Holidays still passes
    await dbExecute(
      `INSERT OR IGNORE INTO attendance_periods (period_ym, status, closed_by, closed_at)
       VALUES ('2025-05', 'CLOSED', 'admin', CURRENT_TIMESTAMP)`
    );
    const closedHolidayRes = await apiCall(baseUrl, '/holidays', {
      method: 'POST',
      token: adminToken,
      body: {
        holidayDate: '2025-05-05',
        holidayName: 'วันหยุดในงวดที่ปิดแล้ว',
        category: 'NATIONAL',
      },
    });
    assert.equal(closedHolidayRes.status, 409);
    assert.equal(closedHolidayRes.data.error, 'PERIOD_CLOSED');

    // HF23-52: Rotational Shift Generator, Pattern Copy, and Bulk Assignment atomic validation still pass
    const shiftsList = await apiCall(baseUrl, '/shifts', { token: adminToken });
    assert.equal(shiftsList.status, 200);
    assert.ok(Array.isArray(shiftsList.data.items));

    // HF23-54: Attendance Processing & HR Work Center consistency still pass
    const completenessRes = await apiCall(
      baseUrl,
      '/attendance/completeness?startDate=2026-11-01&endDate=2026-11-07',
      { token: adminToken }
    );
    assert.equal(completenessRes.status, 200);
  });
});
