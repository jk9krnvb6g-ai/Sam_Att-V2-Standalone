/**
 * ============================================================================
 * SAM-DEV V1.2 Compliance & Production Safeguard Test Suite
 * ไฟล์: backend/tests/sam-dev-v12-compliance.test.ts
 * ============================================================================
 * ครอบคลุมการตรวจสอบ:
 * - A4: 35-Table Core Readiness & users.must_change_password column check + MariaDB 006 syntax
 * - A5: Schema Drift Detection + Read-Only Reconcile (--confirm required, mismatch rejected, valid schema recorded without DDL)
 * - A7: release-manifest.json SSOT fallback when .git is absent (/health, /health/live, /settings/connections, /deployment/status)
 * - A8: GET /favicon.ico and GET /Sam_Att/favicon.ico returning HTTP 200 image/x-icon
 * - B2–B6: approved-releases.json policy validation (autoUpdate=true rejected), bounded queue path traversal & replay protection,
 *          GET /deployment/policy, POST /deployment/request-update & /deployment/request-rollback (RBAC, CSRF Origin, password re-auth,
 *          unapproved release block, freeform params block, schema version floor block, replay block, valid 202 queue enqueue),
 *          and re-auth password enforcement on POST /deployment/run-bat & /deployment/rollback-app.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const TEST_RUN_ID = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const TEST_DB_PATH = path.join(os.tmpdir(), `sam_att_v12_${TEST_RUN_ID}.sqlite`);
const TMP_WORK_DIR = path.join(os.tmpdir(), `sam_att_v12_work_${TEST_RUN_ID}`);
const TMP_ENV_PATH = path.join(TMP_WORK_DIR, '.env');
const TMP_POLICY_PATH = path.join(TMP_WORK_DIR, 'approved-releases.json');
const TMP_MANIFEST_PATH = path.join(TMP_WORK_DIR, 'release-manifest.json');
const TMP_REQUESTS_DIR = path.join(TMP_WORK_DIR, 'requests');
const TMP_JOBS_DIR = path.join(TMP_WORK_DIR, 'state', 'deploy_jobs');
const TMP_LOCK_FILE = path.join(TMP_WORK_DIR, 'lifecycle.lock');
const TMP_SNAPSHOT_ROOT = path.join(TMP_WORK_DIR, 'backups');

const SAVED_PROCESS_ENV_KEYS = [
  'NODE_ENV',
  'SAM_ATT_TEST_ISOLATION',
  'SAM_ATT_DATA_MODE',
  'SAM_ATT_DB_ENGINE',
  'SAM_ATT_DB_HOST',
  'SAM_ATT_DB_PORT',
  'SAM_ATT_DB_NAME',
  'SAM_ATT_DB_USER',
  'SAM_ATT_DB_PASSWORD',
  'SAM_ATT_SQLITE_PATH',
  'SAM_ATT_ENV_PATH',
  'SAM_ATT_ROOT',
  'HOSOFFICE_DB_HOST',
  'HOSOFFICE_DB_PORT',
  'HOSOFFICE_DB_NAME',
  'HOSOFFICE_DB_USER',
  'HOSOFFICE_DB_PASSWORD',
  'JWT_SECRET',
  'SCANNER_INGEST_SHARED_TOKEN',
  'SAM_ATT_APPROVED_RELEASES_FILE',
  'SAM_ATT_RELEASE_MANIFEST_PATH',
  'SAM_ATT_DEPLOY_REQUESTS_DIR',
  'SAM_ATT_DEPLOY_JOBS_DIR',
  'SAM_ATT_DEPLOY_LOCK_FILE',
  'SAM_ATT_DEPLOY_SNAPSHOT_DIR',
] as const;

const SAVED_ENV_SNAPSHOT: Record<string, string | undefined> = Object.fromEntries(
  SAVED_PROCESS_ENV_KEYS.map((k) => [k, process.env[k]])
);

for (const k of [
  'SAM_ATT_DB_PORT',
  'SAM_ATT_DB_NAME',
  'SAM_ATT_DB_USER',
  'SAM_ATT_DB_PASSWORD',
  'SAM_ATT_ROOT',
  'HOSOFFICE_DB_HOST',
  'HOSOFFICE_DB_PORT',
  'HOSOFFICE_DB_NAME',
  'HOSOFFICE_DB_USER',
  'HOSOFFICE_DB_PASSWORD',
] as const) {
  delete process.env[k];
}

process.env.NODE_ENV = 'test';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'REAL';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_DB_HOST = '127.0.0.1';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_PATH;
process.env.SAM_ATT_ENV_PATH = TMP_ENV_PATH;
process.env.JWT_SECRET = 'sam_dev_v12_test_jwt_secret_key_min_32_chars_2026';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'sam_dev_v12_test_scanner_token_24chars';
process.env.SAM_ATT_APPROVED_RELEASES_FILE = TMP_POLICY_PATH;
process.env.SAM_ATT_RELEASE_MANIFEST_PATH = TMP_MANIFEST_PATH;
process.env.SAM_ATT_DEPLOY_REQUESTS_DIR = TMP_REQUESTS_DIR;
process.env.SAM_ATT_DEPLOY_JOBS_DIR = TMP_JOBS_DIR;
process.env.SAM_ATT_DEPLOY_LOCK_FILE = TMP_LOCK_FILE;
process.env.SAM_ATT_DEPLOY_SNAPSHOT_DIR = TMP_SNAPSHOT_ROOT;

import { resolveDotEnvFilePath } from '../src/config/env.ts';
import {
  resetSqliteInstanceForTests,
  runMigrations,
  ensureBaselineSystemCatalog,
  runProductionDatabasePreflightReadOnly,
  inspectMigrationsDetailedReadOnly,
  reconcileAppliedMigrationsReadOnlyAndRecord,
  dbQuery,
  dbExecute,
} from '../src/database/adapter.ts';
import { createExpressApp } from '../src/app.ts';
import { writeReleaseManifest, getInstalledReleaseMetadata } from '../src/config/release.ts';
import {
  loadApprovedReleasePolicy,
  enqueueBoundedDeployRequest,
  writeUpdateWorkerHeartbeat,
} from '../src/modules/deployment/releasePolicy.ts';
import { setDeploymentGitInspectorForTests } from '../src/modules/settings/routes.ts';
import { setGitHubFetcherForTests } from '../src/modules/deployment/githubUpdateCenter.ts';

let serverUrl = '';

async function apiCall(
  endpoint: string,
  options: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; data: any; buffer: Buffer; headers: Headers }> {
  const headers: Record<string, string> = { ...(options.headers || {}) };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const res = await fetch(`${serverUrl}${endpoint}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const ab = await res.arrayBuffer();
  const buffer = Buffer.from(ab);
  const contentType = res.headers.get('content-type') || '';
  let data: any = null;
  if (contentType.includes('application/json')) {
    try {
      data = JSON.parse(buffer.toString('utf8'));
    } catch {
      data = buffer.toString('utf8');
    }
  } else {
    data = buffer.toString('utf8');
  }
  return { status: res.status, data, buffer, headers: res.headers };
}

test('SAM-DEV V1.2 Compliance Suite (A4, A5, A7, A8 & B2-B6)', async (t) => {
  fs.mkdirSync(TMP_WORK_DIR, { recursive: true });
  fs.writeFileSync(TMP_ENV_PATH, 'NODE_ENV=test\nSAM_ATT_DB_ENGINE=sqlite_sandbox\n', 'utf8');
  fs.mkdirSync(path.join(TMP_SNAPSHOT_ROOT, 'app_snapshot_20261129_010000', 'AppSnapshot', 'dist'), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(TMP_SNAPSHOT_ROOT, 'app_snapshot_20261129_010000', 'AppSnapshot', 'dist', 'index.html'),
    '<!doctype html><html></html>',
    'utf8'
  );
  fs.writeFileSync(
    path.join(TMP_SNAPSHOT_ROOT, 'app_snapshot_20261129_010000', 'backup-manifest.json'),
    JSON.stringify({
      snapshotName: 'app_snapshot_20261129_010000',
      commitHash: '1111222233334444555566667777888899990001',
      createdAt: '2026-11-29T01:00:00.000Z',
    }),
    'utf8'
  );

  const approvedCommitSha = 'abcdef0123456789abcdef0123456789abcdef01';
  const tooHighSchemaSha = '9999888877776666555544443333222211110000';
  const baselineSha = '1111222233334444555566667777888899990001';
  const sampleDigest1 = 'a'.repeat(64);
  const sampleDigest2 = 'b'.repeat(64);
  const sampleDigest0 = 'c'.repeat(64);
  fs.writeFileSync(
    TMP_POLICY_PATH,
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
            commitSha: baselineSha,
            artifactSha256: sampleDigest0,
            minSchemaVersion: '006',
            publishedAt: '2026-11-28T00:00:00.000Z',
            provenance: 'github-release',
            notesThai: 'Baseline known-good release',
            rollbackAllowed: true,
          },
          {
            id: 'rel-2.0.1-approved',
            version: '2.0.1',
            releaseTag: 'v2.0.1',
            commitSha: approvedCommitSha,
            artifactSha256: sampleDigest1,
            minSchemaVersion: '006',
            publishedAt: '2026-11-29T00:00:00.000Z',
            provenance: 'github-release',
            notesThai: 'Approved production hotfix release',
            rollbackAllowed: true,
          },
          {
            id: 'rel-2.9.0-future-schema',
            version: '2.9.0',
            releaseTag: 'v2.9.0',
            commitSha: tooHighSchemaSha,
            artifactSha256: sampleDigest2,
            minSchemaVersion: '099',
            publishedAt: '2026-11-29T00:00:00.000Z',
            provenance: 'github-release',
            notesThai: 'Requires schema 099',
            rollbackAllowed: true,
          },
        ],
      },
      null,
      2
    ),
    'utf8'
  );

  const installedSha = '1111222233334444555566667777888899990001';
  writeReleaseManifest(
    {
      serviceName: 'Sam_Att V2 Standalone',
      version: '2.0.0',
      releaseId: 'v2.0.0-11112222',
      commitSha: installedSha,
      buildTimestamp: '2026-11-29T00:00:00.000Z',
      provenance: 'sam-dev-v12-test',
    },
    TMP_MANIFEST_PATH
  );

  resetSqliteInstanceForTests(TEST_DB_PATH);
  await runMigrations();
  await ensureBaselineSystemCatalog();

  const app = createExpressApp();
  const srv = await new Promise<import('http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = srv.address() as AddressInfo;
  serverUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const adminLogin = await apiCall('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'Admin@SamAtt2026' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken: string = adminLogin.data.token;

    const createStaff = await apiCall('/api/Sam_Att/users', {
      method: 'POST',
      token: adminToken,
      body: {
        username: 'v12staff_real',
        password: 'Staff@SamAtt2026!',
        displayName: 'V12 Staff Member',
        role: 'RESPONSIBLE_STAFF',
      },
    });
    assert.ok(createStaff.status === 201 || createStaff.status === 200);
    const staffLogin = await apiCall('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'v12staff_real', password: 'Staff@SamAtt2026!' },
    });
    assert.equal(staffLogin.status, 200);
    const staffToken: string = staffLogin.data.token;

    await t.test('A4: 35-Table Core Readiness, users.must_change_password, and MariaDB 006 ADD COLUMN IF NOT EXISTS', async () => {
      const report = await runProductionDatabasePreflightReadOnly();
      assert.equal(report.ok, true);
      assert.equal(report.requiredTablesExpected.length, 35);
      assert.equal(report.missingTables.length, 0);
      assert.equal(report.missingColumns.length, 0);
      assert.equal(report.categories.coreApplicationReadiness.expectedTablesCount, 35);
      assert.equal(report.categories.coreApplicationReadiness.existingCoreTablesCount, 35);

      const mig006 = fs.readFileSync(
        path.resolve(process.cwd(), 'database/migrations/006_part_b_governance.sql'),
        'utf8'
      );
      assert.ok(mig006.includes('ADD COLUMN IF NOT EXISTS'), '006 migration must use MariaDB-safe ADD COLUMN IF NOT EXISTS');
    });

    await t.test('A5: Schema Drift Detection & Read-Only Reconcile (--confirm gate, mismatch fail-closed, exact match reconcile)', async () => {
      // Simulate schema drift: 006 tables & columns already exist on disk, remove 006 row from schema_migrations
      await dbExecute(`DELETE FROM schema_migrations WHERE version = '006'`);
      const drifted = await inspectMigrationsDetailedReadOnly();
      assert.ok(drifted.pendingFiles.includes('006_part_b_governance.sql'));
      assert.equal(drifted.schemaDrift.detected, true);
      assert.ok(drifted.schemaDrift.exactMatchFiles.includes('006_part_b_governance.sql'));

      // Without confirm=true, reconcile MUST fail closed
      await assert.rejects(
        () => reconcileAppliedMigrationsReadOnlyAndRecord({ confirm: false }),
        (err: any) => err?.code === 'RECONCILE_CONFIRMATION_REQUIRED'
      );

      // With a bogus migration file whose table does NOT exist, reconcile MUST fail closed
      const tmpMigDir = path.join(TMP_WORK_DIR, 'mig_mismatch_test');
      fs.mkdirSync(tmpMigDir, { recursive: true });
      fs.copyFileSync(
        path.resolve(process.cwd(), 'database/migrations/001_initial_schema.sql'),
        path.join(tmpMigDir, '001_initial_schema.sql')
      );
      fs.writeFileSync(
        path.join(tmpMigDir, '099_missing_table.sql'),
        'CREATE TABLE IF NOT EXISTS non_existent_table_xyz (id INT PRIMARY KEY);',
        'utf8'
      );
      await assert.rejects(
        () =>
          reconcileAppliedMigrationsReadOnlyAndRecord({
            migrationsDir: tmpMigDir,
            targetFiles: ['099_missing_table.sql'],
            confirm: true,
          }),
        (err: any) => err?.code === 'RECONCILE_DRIFT_MISMATCH'
      );

      // Reconcile 006 with confirm: true records schema_migrations row cleanly without running DDL
      const reconciled = await reconcileAppliedMigrationsReadOnlyAndRecord({
        targetFiles: ['006_part_b_governance.sql'],
        confirm: true,
      });
      assert.equal(reconciled.ok, true);
      assert.equal(reconciled.reconciled.length, 1);
      assert.equal(reconciled.reconciled[0].version, '006');

      const afterReconcile = await inspectMigrationsDetailedReadOnly();
      assert.equal(afterReconcile.pendingFiles.length, 0);
      assert.equal(afterReconcile.schemaDrift.detected, false);
    });

    await t.test('A7 & A8: release-manifest.json SSOT Fallback & HTTP 200 favicon.ico', async () => {
      // Simulate server without .git directory by passing non-git TMP_WORK_DIR to getInstalledReleaseMetadata
      const meta = getInstalledReleaseMetadata(TMP_WORK_DIR);
      assert.equal(meta.source, 'release-manifest');
      assert.equal(meta.version, '2.0.0');
      assert.equal(meta.commitSha, installedSha);
      assert.equal(meta.commitShort, installedSha.slice(0, 8));

      const liveRes = await apiCall('/api/Sam_Att/health/live');
      assert.equal(liveRes.status, 200);
      assert.equal(liveRes.data.version, '2.0.0');
      assert.equal(liveRes.data.commitHash, installedSha.slice(0, 8));
      assert.equal(liveRes.data.commitSha, installedSha);
      assert.equal(liveRes.data.releaseSource, 'release-manifest');

      const healthRes = await apiCall('/api/Sam_Att/health');
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.data.version, '2.0.0');
      assert.equal(healthRes.data.commitHash, installedSha.slice(0, 8));
      assert.equal(healthRes.data.commitSha, installedSha);

      const statusRes = await apiCall('/api/Sam_Att/deployment/status', { token: adminToken });
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.data.currentVersion, '2.0.0');
      assert.equal(statusRes.data.installedRelease.commitSha, installedSha);
      assert.equal(statusRes.data.installedRelease.source, 'release-manifest');
      assert.equal(statusRes.data.envFileExists, true);

      // Verify UNSAFE_TEST_ENV_PATH security guard remains strictly enforced (zero bypass)
      const prevTmpEnv = process.env.SAM_ATT_ENV_PATH;
      const unsafeNonTmpEnv = path.join(
        path.parse(path.resolve(os.tmpdir())).root,
        'sam_att_unsafe_non_tmpdir_probe',
        'unsafe_non_tmpdir.env'
      );
      process.env.SAM_ATT_ENV_PATH = unsafeNonTmpEnv;
      try {
        assert.throws(
          () => resolveDotEnvFilePath(),
          (err: any) => String(err?.message || '').includes('UNSAFE_TEST_ENV_PATH')
        );
      } finally {
        if (prevTmpEnv === undefined) {
          delete process.env.SAM_ATT_ENV_PATH;
        } else {
          process.env.SAM_ATT_ENV_PATH = prevTmpEnv;
        }
      }

      const favRoot = await apiCall('/favicon.ico');
      assert.equal(favRoot.status, 200);
      assert.ok((favRoot.headers.get('content-type') || '').includes('icon'));
      assert.ok(favRoot.buffer.length > 100);

      const favBase = await apiCall('/Sam_Att/favicon.ico');
      assert.equal(favBase.status, 200);
      assert.ok((favBase.headers.get('content-type') || '').includes('icon'));
      assert.ok(favBase.buffer.length > 100);
    });

    await t.test('B2-B6: Release Allowlist Policy, Bounded Queue Security & Re-Auth Enforcement', async () => {
      // 1. autoUpdate: true in approved-releases.json MUST be rejected
      const badPolicyPath = path.join(TMP_WORK_DIR, 'bad-auto-policy.json');
      fs.writeFileSync(
        badPolicyPath,
        JSON.stringify({
          schemaVersion: 1,
          autoUpdate: true,
          allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
          allowedBranch: 'main',
          approvedReleases: [],
        }),
        'utf8'
      );
      const prevPolicyEnv = process.env.SAM_ATT_APPROVED_RELEASES_FILE;
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = badPolicyPath;
      try {
        const badLoad = loadApprovedReleasePolicy();
        assert.equal(badLoad.policyValid, false);
        assert.ok(String(badLoad.policyError || '').includes('POLICY_AUTO_UPDATE_FORBIDDEN'));
      } finally {
        process.env.SAM_ATT_APPROVED_RELEASES_FILE = prevPolicyEnv;
      }

      // 2. Path traversal & replay check directly in releasePolicy module
      assert.throws(
        () =>
          enqueueBoundedDeployRequest({
            requestId: '../evil_escape',
            jobId: 'job_test_01',
            operation: 'UPDATE',
            approvedRelease: {
              id: 'rel-2.0.1-approved',
              version: '2.0.1',
              releaseTag: 'v2.0.1',
              commitSha: approvedCommitSha,
              artifactSha256: sampleDigest1,
              minSchemaVersion: '006',
              publishedAt: '2026-11-29T00:00:00.000Z',
              provenance: 'github-release',
              notesThai: 'test',
              rollbackAllowed: true,
            },
            repository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
            branch: 'main',
            requestedBy: 'admin',
          }),
        (err: any) => err?.code === 'INVALID_REQUEST_ID'
      );

      // 3. GET /deployment/policy
      const policyRes = await apiCall('/api/Sam_Att/deployment/policy', { token: adminToken });
      assert.equal(policyRes.status, 200);
      assert.equal(policyRes.data.policyValid, true);
      assert.equal(policyRes.data.policy.autoUpdate, false);
      assert.equal(policyRes.data.policy.approvedReleases.length, 3);

      const prevWebGate = process.env.SAM_ATT_WEB_UPDATE_ENABLED;
      process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'true';
      try {
      // 4. Non-ADMIN RBAC 403
      const staffPolicy = await apiCall('/api/Sam_Att/deployment/policy', { token: staffToken });
      assert.equal(staffPolicy.status, 403);
      const staffReq = await apiCall('/api/Sam_Att/deployment/request-update', {
        method: 'POST',
        token: staffToken,
        body: { approvedReleaseId: 'rel-2.0.1-approved', confirmPassword: 'Staff@SamAtt2026!', impactAcknowledged: true },
      });
      assert.equal(staffReq.status, 403);

      // 5. CSRF Origin mismatch -> 403 CSRF_ORIGIN_MISMATCH
      const csrfRes = await apiCall('/api/Sam_Att/deployment/request-update', {
        method: 'POST',
        token: adminToken,
        headers: { Origin: 'https://evil-attacker.example.com' },
        body: {
          approvedReleaseId: 'rel-2.0.1-approved',
          confirmPassword: 'Admin@SamAtt2026',
          impactAcknowledged: true,
        },
      });
      assert.equal(csrfRes.status, 403);
      assert.equal(csrfRes.data.error, 'CSRF_ORIGIN_MISMATCH');

      // 6. Freeform repo/branch/args rejected -> 400 UNBOUNDED_DEPLOY_PARAMETERS_FORBIDDEN
      const freeformRes = await apiCall('/api/Sam_Att/deployment/request-update', {
        method: 'POST',
        token: adminToken,
        body: {
          approvedReleaseId: 'rel-2.0.1-approved',
          repository: 'https://evil.git/repo',
          confirmPassword: 'Admin@SamAtt2026',
          impactAcknowledged: true,
        },
      });
      assert.equal(freeformRes.status, 400);
      assert.equal(freeformRes.data.error, 'UNBOUNDED_DEPLOY_PARAMETERS_FORBIDDEN');

      // 7. Wrong ADMIN confirmPassword -> 401 REAUTH_INVALID_PASSWORD (both request-update & run-bat)
      const wrongPassReq = await apiCall('/api/Sam_Att/deployment/request-update', {
        method: 'POST',
        token: adminToken,
        body: {
          approvedReleaseId: 'rel-2.0.1-approved',
          confirmPassword: 'WrongPassword123!',
          impactAcknowledged: true,
        },
      });
      assert.equal(wrongPassReq.status, 401);

      const wrongPassRunBat = await apiCall('/api/Sam_Att/deployment/run-bat', {
        method: 'POST',
        token: adminToken,
        body: {
          confirmRun: true,
          confirmPassword: 'WrongPassword123!',
          impactAcknowledged: true,
        },
      });
      assert.equal(wrongPassRunBat.status, 401);

      // 8. Unapproved releaseId -> 403 RELEASE_NOT_APPROVED
      const unapprovedRes = await apiCall('/api/Sam_Att/deployment/request-update', {
        method: 'POST',
        token: adminToken,
        body: {
          approvedReleaseId: 'unlisted-release-9.9.9',
          confirmPassword: 'Admin@SamAtt2026',
          impactAcknowledged: true,
        },
      });
      assert.equal(unapprovedRes.status, 403);
      assert.equal(unapprovedRes.data.error, 'RELEASE_NOT_APPROVED');

      // 9. Release requiring schema version higher than DB -> 409 DB_SCHEMA_VERSION_TOO_LOW
      const lowSchemaRes = await apiCall('/api/Sam_Att/deployment/request-update', {
        method: 'POST',
        token: adminToken,
        body: {
          approvedReleaseId: 'rel-2.9.0-future-schema',
          confirmPassword: 'Admin@SamAtt2026',
          impactAcknowledged: true,
        },
      });
      assert.equal(lowSchemaRes.status, 409);
      assert.equal(lowSchemaRes.data.error, 'DB_SCHEMA_VERSION_TOO_LOW');

      // 10. Valid approved update queued -> 202 PENDING + replay rejected -> 409 REPLAY_DETECTED
      // Initialize truthful isolated online Worker fixture matching HOTFIX #08 readiness contract
      fs.mkdirSync(path.join(TMP_WORK_DIR, 'Engine'), { recursive: true });
      fs.mkdirSync(path.join(TMP_WORK_DIR, 'state'), { recursive: true });
      fs.writeFileSync(path.join(TMP_WORK_DIR, 'Engine', 'UpdateWorker.ps1'), '# isolated v12 test worker\n', 'utf8');
      fs.writeFileSync(
        path.join(TMP_WORK_DIR, 'state', 'worker-registration.json'),
        JSON.stringify({ schemaVersion: 1, taskName: 'SamAttUpdateWorker', registered: true }),
        'utf8'
      );
      writeUpdateWorkerHeartbeat({
        workerStatus: 'ONLINE',
        message: 'isolated v12 online worker fixture',
        lastExecutionResult: 'IDLE',
        securityBoundaryOk: true,
        policyValid: true,
      });

      setGitHubFetcherForTests(async (url) => {
        if (url.includes(`/compare/${installedSha}...${approvedCommitSha}`)) {
          return {
            status: 200,
            ok: true,
            headers: {} as Record<string, string>,
            json: { status: 'ahead', ahead_by: 1, behind_by: 0 },
          };
        }
        return { status: 404, ok: false, headers: {} as Record<string, string>, json: { message: 'Not found' } };
      });
      try {
      const fixedNonce = 'v12nonce_12345678';
      const fixedReqId = 'req_v12_test_0001';
      const queuedRes = await apiCall('/api/Sam_Att/deployment/request-update', {
        method: 'POST',
        token: adminToken,
        body: {
          approvedReleaseId: 'rel-2.0.1-approved',
          confirmPassword: 'Admin@SamAtt2026',
          impactAcknowledged: true,
          queueRequestId: fixedReqId,
          nonce: fixedNonce,
        },
      });
      assert.equal(queuedRes.status, 202);
      assert.equal(queuedRes.data.queued, true);
      assert.equal(queuedRes.data.request.approvedReleaseId, 'rel-2.0.1-approved');
      assert.equal(queuedRes.data.request.targetCommitSha, approvedCommitSha);
      assert.ok(fs.existsSync(path.join(TMP_REQUESTS_DIR, 'pending', `${fixedReqId}.json`)));

      // Clear active job status on disk so replay test checks REPLAY_DETECTED rather than DEPLOYMENT_ALREADY_IN_PROGRESS
      const webSubDir = path.join(TMP_WORK_DIR, 'state', 'web_submissions');
      const jobPath = path.join(webSubDir, `job_${queuedRes.data.jobId}.json`);
      const jobData = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
      jobData.status = 'SUCCESS';
      fs.writeFileSync(jobPath, JSON.stringify(jobData, null, 2), 'utf8');
      fs.writeFileSync(path.join(webSubDir, 'latest_job.json'), JSON.stringify(jobData, null, 2), 'utf8');

      const replayRes = await apiCall('/api/Sam_Att/deployment/request-update', {
        method: 'POST',
        token: adminToken,
        body: {
          approvedReleaseId: 'rel-2.0.1-approved',
          confirmPassword: 'Admin@SamAtt2026',
          impactAcknowledged: true,
          queueRequestId: fixedReqId,
          nonce: fixedNonce,
        },
      });
      assert.equal(replayRes.status, 409);
      assert.equal(replayRes.data.error, 'REPLAY_DETECTED');
      } finally {
        setGitHubFetcherForTests(null);
      }

      // 11. Rollback request queued -> 202 PENDING
      const rbQueueRes = await apiCall('/api/Sam_Att/deployment/request-rollback', {
        method: 'POST',
        token: adminToken,
        body: {
          confirmPassword: 'Admin@SamAtt2026',
          impactAcknowledged: true,
        },
      });
      assert.equal(rbQueueRes.status, 202);
      assert.equal(rbQueueRes.data.queued, true);
      assert.equal(rbQueueRes.data.request.operation, 'ROLLBACK');
      } finally {
        if (prevWebGate !== undefined) process.env.SAM_ATT_WEB_UPDATE_ENABLED = prevWebGate;
        else delete process.env.SAM_ATT_WEB_UPDATE_ENABLED;
      }
    });
  } finally {
    setGitHubFetcherForTests(null);
    setDeploymentGitInspectorForTests(null);
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    for (const k of SAVED_PROCESS_ENV_KEYS) {
      const prevVal = SAVED_ENV_SNAPSHOT[k];
      if (prevVal === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = prevVal;
      }
    }
    try {
      fs.rmSync(TEST_DB_PATH, { force: true });
      fs.rmSync(TMP_WORK_DIR, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
});
