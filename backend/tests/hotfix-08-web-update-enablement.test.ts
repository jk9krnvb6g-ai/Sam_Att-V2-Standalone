/**
 * ============================================================================
 * MASTER HOTFIX #08 — WEB UPDATE CENTER PRODUCTION ENABLEMENT TEST SUITE
 * File: backend/tests/hotfix-08-web-update-enablement.test.ts
 * ============================================================================
 * Verifies:
 * 1. Unified SAM-DEV V1.4 Update\Policy\approved-releases.json resolution & autoUpdate=false
 * 2. Truthful Update Worker status (never fakes ONLINE when worker files, task, or heartbeat missing)
 * 3. Deployment readiness fail-closed defaults (SAM_ATT_WEB_UPDATE_ENABLED=false, worker offline, policy invalid)
 * 4. Explicit MariaDB/MySQL dump tool path inspection (no auto-download, fail-closed guidance)
 * 5. Manual ZIP upload / local package verification (rejects autoUpdate=true inside ZIP, tampered, untrusted)
 * 6. Static PowerShell 5.1 & SAM-DEV V1.4 contracts across UpdateWorker.ps1, Register_UpdateWorker.ps1,
 *    RootResolver.ps1, Install.ps1, Migrate.ps1, Backup.ps1, Build_SamDev_V14_Package_CI.ps1
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const TEST_ID = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const TMP_BASE = path.join(os.tmpdir(), `sam_att_hf08_${TEST_ID}`);
const UNIFIED_ROOT = path.join(TMP_BASE, 'Hospital Apps', 'Sam_Att');

fs.mkdirSync(path.join(UNIFIED_ROOT, 'App'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT, 'Config'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT, 'Certs'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT, 'State'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT, 'Backups', 'Full'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT, 'Backups', 'Database'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT, 'Update', 'Engine'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT, 'Update', 'Policy'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT, 'Update', 'Downloads'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT, 'Update', 'Requests', 'pending'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT, 'Update', 'Requests', 'processing'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT, 'Update', 'state'), { recursive: true });

process.env.NODE_ENV = 'test';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'REAL';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = path.join(TMP_BASE, 'hf08.sqlite');
process.env.SAM_ATT_ROOT = UNIFIED_ROOT;
process.env.SAM_ATT_UNIFIED_ROOT = 'true';
process.env.SAM_ATT_CONFIG_DIR = path.join(UNIFIED_ROOT, 'Config');
process.env.SAM_ATT_BACKUP_DIR = path.join(UNIFIED_ROOT, 'Backups');
process.env.SAM_ATT_DEPLOYMENTS_DIR = path.join(UNIFIED_ROOT, 'Update');
process.env.SAM_ATT_DEPLOY_REQUESTS_DIR = path.join(UNIFIED_ROOT, 'Update', 'Requests');
process.env.SAM_ATT_DEPLOY_JOBS_DIR = path.join(UNIFIED_ROOT, 'Update', 'state', 'deploy_jobs');
process.env.SAM_ATT_WEB_SUBMISSIONS_DIR = path.join(UNIFIED_ROOT, 'Update', 'state', 'web_submissions');
process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'false';
process.env.JWT_SECRET = 'hf08_isolated_test_jwt_secret_minimum_32_characters_2026';

import {
  getUpdateWorkerHeartbeatStatus,
  loadApprovedReleasePolicy,
  resolveApprovedReleasesPolicyPath,
  writeUpdateWorkerHeartbeat,
} from '../src/modules/deployment/releasePolicy.ts';
import {
  evaluateDeploymentReadiness,
  setGitHubFetcherForTests,
} from '../src/modules/deployment/githubUpdateCenter.ts';
import { loadCentralConfiguration } from '../src/config/centralConfig.ts';
import { inspectBackupAndRecoveryStatus } from '../src/modules/deployment/backupStatus.ts';
import { createDeterministicZipBuffer } from '../src/modules/deployment/zipUtil.ts';
import {
  computeDetachedPackageTrustHmac,
  storeUploadedZipPackage,
} from '../src/modules/deployment/universalUpdateEngine.ts';
import {
  ensureBaselineSystemCatalog,
  resetSqliteInstanceForTests,
  runMigrations,
} from '../src/database/adapter.ts';
import { writeReleaseManifest } from '../src/config/release.ts';
import { createExpressApp } from '../src/app.ts';
import { startIsolatedTestServer } from './helpers/httpTestServer.ts';

function cleanupEnvVar(key: string, prev: string | undefined): void {
  if (prev === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = prev;
  }
}

test('MASTER HOTFIX #08 — Web Update Center Production Enablement', async (t) => {
  t.after(() => {
    try {
      resetSqliteInstanceForTests();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(TMP_BASE, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  await t.test('HF08-T01: Resolves unified Update/Policy/approved-releases.json and rejects autoUpdate=true', () => {
    const prevPolicyFile = process.env.SAM_ATT_APPROVED_RELEASES_FILE;
    const prevPolicyDir = process.env.SAM_ATT_UPDATE_POLICY_DIR;
    delete process.env.SAM_ATT_APPROVED_RELEASES_FILE;
    delete process.env.SAM_ATT_UPDATE_POLICY_DIR;

    try {
      const expectedPolicyPath = path.join(UNIFIED_ROOT, 'Update', 'Policy', 'approved-releases.json');
      const policyDoc = {
        schemaVersion: 1,
        autoUpdate: false,
        allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
        allowedBranch: 'main',
        updatedAt: new Date().toISOString(),
        approvedReleases: [],
      };
      fs.writeFileSync(expectedPolicyPath, JSON.stringify(policyDoc, null, 2) + '\n', 'utf8');

      const resolved = resolveApprovedReleasesPolicyPath(UNIFIED_ROOT);
      assert.equal(resolved, expectedPolicyPath);

      const loaded = loadApprovedReleasePolicy(UNIFIED_ROOT);
      assert.equal(loaded.policyPresent, true);
      assert.equal(loaded.policyValid, true);
      assert.equal(loaded.policy.autoUpdate, false);

      // Tampering autoUpdate=true must fail closed
      fs.writeFileSync(
        expectedPolicyPath,
        JSON.stringify({ ...policyDoc, autoUpdate: true }, null, 2) + '\n',
        'utf8'
      );
      const invalidLoaded = loadApprovedReleasePolicy(UNIFIED_ROOT);
      assert.equal(invalidLoaded.policyValid, false);
      assert.match(invalidLoaded.policyError || '', /POLICY_AUTO_UPDATE_FORBIDDEN/);

      // Restore valid autoUpdate=false policy
      fs.writeFileSync(expectedPolicyPath, JSON.stringify(policyDoc, null, 2) + '\n', 'utf8');
    } finally {
      cleanupEnvVar('SAM_ATT_APPROVED_RELEASES_FILE', prevPolicyFile);
      cleanupEnvVar('SAM_ATT_UPDATE_POLICY_DIR', prevPolicyDir);
    }
  });

  await t.test('HF08-T02: Worker status is strictly truthful (OFFLINE when files/task/heartbeat missing, ONLINE only on fresh valid heartbeat)', () => {
    const prevReqHb = process.env.SAM_ATT_REQUIRE_WORKER_HEARTBEAT;
    delete process.env.SAM_ATT_REQUIRE_WORKER_HEARTBEAT;
    try {
    const workerScript = path.join(UNIFIED_ROOT, 'Update', 'Engine', 'UpdateWorker.ps1');
    const regState = path.join(UNIFIED_ROOT, 'State', 'worker-registration.json');
    const hbFile = path.join(UNIFIED_ROOT, 'Update', 'state', 'worker_heartbeat.json');
    const rootHbFile = path.join(UNIFIED_ROOT, 'State', 'worker_heartbeat.json');

    for (const f of [workerScript, regState, hbFile, rootHbFile]) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }

    // 1. Missing worker files -> OFFLINE (WORKER_FILES_MISSING), NEVER workerOnline=true
    const statusMissingFiles = getUpdateWorkerHeartbeatStatus();
    assert.equal(statusMissingFiles.workerOnline, false);
    assert.equal(statusMissingFiles.workerStatus, 'OFFLINE');
    assert.equal(statusMissingFiles.workerFilesPresent, false);
    assert.equal(statusMissingFiles.reasonCode, 'WORKER_FILES_MISSING');

    // 2. Worker files present, task not registered -> OFFLINE (WORKER_TASK_NOT_REGISTERED)
    fs.writeFileSync(workerScript, '# stub worker\n', 'utf8');
    const statusUnregistered = getUpdateWorkerHeartbeatStatus();
    assert.equal(statusUnregistered.workerOnline, false);
    assert.equal(statusUnregistered.workerStatus, 'OFFLINE');
    assert.equal(statusUnregistered.workerFilesPresent, true);
    assert.equal(statusUnregistered.reasonCode, 'WORKER_TASK_NOT_REGISTERED');

    // 3. Task registered, but no heartbeat yet -> OFFLINE (WORKER_HEARTBEAT_MISSING)
    fs.writeFileSync(
      regState,
      JSON.stringify({ schemaVersion: 1, taskName: 'SamAttUpdateWorker', registered: true }),
      'utf8'
    );
    const statusNoHb = getUpdateWorkerHeartbeatStatus();
    assert.equal(statusNoHb.workerOnline, false);
    assert.equal(statusNoHb.workerStatus, 'OFFLINE');
    assert.equal(statusNoHb.taskRegistered, true);
    assert.equal(statusNoHb.reasonCode, 'WORKER_HEARTBEAT_MISSING');

    // 4. Stale heartbeat -> STALE (workerOnline=false)
    writeUpdateWorkerHeartbeat({
      workerStatus: 'ONLINE',
      heartbeatAt: new Date(Date.now() - 3600 * 1000).toISOString(),
      message: 'stale test',
      securityBoundaryOk: true,
      policyValid: true,
    });
    const statusStale = getUpdateWorkerHeartbeatStatus({ maxAgeMs: 60_000 });
    assert.equal(statusStale.workerOnline, false);
    assert.equal(statusStale.workerStatus, 'STALE');
    assert.equal(statusStale.reasonCode, 'WORKER_HEARTBEAT_STALE');

    // 5. Security boundary failure in heartbeat -> OFFLINE (WORKER_SECURITY_BOUNDARY_FAILED)
    writeUpdateWorkerHeartbeat({
      workerStatus: 'ONLINE',
      message: 'boundary failed',
      securityBoundaryOk: false,
      policyValid: true,
    });
    const statusBadBoundary = getUpdateWorkerHeartbeatStatus();
    assert.equal(statusBadBoundary.workerOnline, false);
    assert.equal(statusBadBoundary.reasonCode, 'WORKER_SECURITY_BOUNDARY_FAILED');

    // 6. Fresh valid heartbeat -> ONLINE (workerOnline=true)
    writeUpdateWorkerHeartbeat({
      workerStatus: 'ONLINE',
      message: 'healthy idle',
      lastExecutionResult: 'IDLE',
      securityBoundaryOk: true,
      policyValid: true,
    });
    const statusOnline = getUpdateWorkerHeartbeatStatus();
    assert.equal(statusOnline.workerOnline, true);
    assert.equal(statusOnline.workerStatus, 'ONLINE');
    assert.equal(statusOnline.reasonCode, 'WORKER_ONLINE');
    assert.equal(statusOnline.workerFilesPresent, true);
    assert.equal(statusOnline.taskRegistered, true);
    assert.equal(statusOnline.lastExecutionResult, 'IDLE');
    assert.equal(statusOnline.securityBoundaryOk, true);
    } finally {
      cleanupEnvVar('SAM_ATT_REQUIRE_WORKER_HEARTBEAT', prevReqHb);
    }
  });

  await t.test('HF08-T03: Deployment readiness enforces SAM_ATT_WEB_UPDATE_ENABLED=false default and blocks when worker offline', () => {
    const prevWeb = process.env.SAM_ATT_WEB_UPDATE_ENABLED;
    const prevReqHb = process.env.SAM_ATT_REQUIRE_WORKER_HEARTBEAT;
    const hbFile = path.join(UNIFIED_ROOT, 'Update', 'state', 'worker_heartbeat.json');
    if (fs.existsSync(hbFile)) fs.unlinkSync(hbFile);

    try {
      process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'false';
      const defaultReadiness = evaluateDeploymentReadiness({
        actorRole: 'ADMIN',
        githubCheck: null,
        dbInspection: {
          appliedMigrations: [{ version: '006', filename: '006.sql', checksum: 'a', appliedAt: new Date().toISOString() }],
          pendingMigrations: [],
          checksumMismatches: [],
          migrationsTablePresent: true,
        } as any,
        combinedPendingMigrations: [],
        hasCustomDeployRunner: true,
      });
      assert.equal(defaultReadiness.canDeploy, false);
      const gateCheck = defaultReadiness.checks.find((c) => c.id === 'WEB_UPDATE_GATE');
      assert.equal(gateCheck?.status, 'FAIL');
      const policyCheck = defaultReadiness.checks.find((c) => c.id === 'APPROVED_RELEASE_POLICY');
      assert.ok(policyCheck, 'APPROVED_RELEASE_POLICY check must be present');

      // Enabling web update without worker heartbeat when required must FAIL closed
      process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'true';
      process.env.SAM_ATT_REQUIRE_WORKER_HEARTBEAT = 'true';
      const offlineReadiness = evaluateDeploymentReadiness({
        actorRole: 'ADMIN',
        githubCheck: null,
        dbInspection: {
          appliedMigrations: [{ version: '006', filename: '006.sql', checksum: 'a', appliedAt: new Date().toISOString() }],
          pendingMigrations: [],
          checksumMismatches: [],
          migrationsTablePresent: true,
        } as any,
        combinedPendingMigrations: [],
        hasCustomDeployRunner: true,
      });
      assert.equal(offlineReadiness.canDeploy, false);
      const workerCheck = offlineReadiness.checks.find((c) => c.id === 'UPDATE_WORKER_STATUS');
      assert.equal(workerCheck?.status, 'FAIL');
      assert.equal(workerCheck?.blocking, true);
    } finally {
      cleanupEnvVar('SAM_ATT_WEB_UPDATE_ENABLED', prevWeb);
      cleanupEnvVar('SAM_ATT_REQUIRE_WORKER_HEARTBEAT', prevReqHb);
    }
  });

  await t.test('HF08-T04: Explicit MariaDB/MySQL dump tool path inspection fails closed when missing and succeeds when valid', async () => {
    const prevDump = process.env.SAM_ATT_DB_DUMP_PATH;
    const prevPath = process.env.PATH;
    try {
      // 1. Missing explicit path -> fails closed cleanly
      process.env.SAM_ATT_DB_DUMP_PATH = path.join(TMP_BASE, 'does-not-exist-mariadb-dump.exe');
      const cfgMissing = loadCentralConfiguration({ applicationRoot: UNIFIED_ROOT, forceUnifiedMode: true });
      assert.equal(cfgMissing.domains.database.dumpExecutablePath, process.env.SAM_ATT_DB_DUMP_PATH);

      const statusMissing = await inspectBackupAndRecoveryStatus();
      assert.equal(statusMissing.databaseBackups.dumpToolConfigured, true);
      assert.equal(statusMissing.databaseBackups.dumpToolAvailable, false);
      assert.equal(statusMissing.databaseBackups.dumpToolSource, 'ENV_SAM_ATT_DB_DUMP_PATH');
      assert.ok(statusMissing.databaseBackups.dumpToolGuidanceThai);

      // 2. Empty PATH and no explicit path -> NOT_FOUND with actionable Thai guidance
      delete process.env.SAM_ATT_DB_DUMP_PATH;
      process.env.PATH = '';
      const statusNoPath = await inspectBackupAndRecoveryStatus();
      assert.equal(statusNoPath.databaseBackups.dumpToolAvailable, false);
      assert.equal(statusNoPath.databaseBackups.dumpToolSource, 'NOT_FOUND');
      assert.match(statusNoPath.databaseBackups.dumpToolGuidanceThai || '', /SAM_ATT_DB_DUMP_PATH/);

      // 3. Valid explicit file -> dumpToolAvailable=true
      const fakeDumpBin = path.join(TMP_BASE, 'mariadb-dump.exe');
      fs.writeFileSync(fakeDumpBin, 'binary-placeholder', 'utf8');
      process.env.SAM_ATT_DB_DUMP_PATH = fakeDumpBin;
      const statusValid = await inspectBackupAndRecoveryStatus();
      assert.equal(statusValid.databaseBackups.dumpToolConfigured, true);
      assert.equal(statusValid.databaseBackups.dumpToolAvailable, true);
      assert.equal(statusValid.databaseBackups.dumpToolPath, fakeDumpBin);
      assert.equal(statusValid.databaseBackups.dumpToolGuidanceThai, null);
    } finally {
      cleanupEnvVar('SAM_ATT_DB_DUMP_PATH', prevDump);
      cleanupEnvVar('PATH', prevPath);
    }
  });

  await t.test('HF08-T05: Manual ZIP upload rejects embedded autoUpdate=true even with detached trust anchor', () => {
    const trustKey = 'hf08_detached_trust_hmac_secret_2026_test_key';
    const policyDir = path.join(UNIFIED_ROOT, 'Update', 'Policy');
    fs.writeFileSync(path.join(policyDir, 'release-trust.key'), trustKey, 'utf8');

    const commitSha = 'a'.repeat(40);
    const badZip = createDeterministicZipBuffer([
      {
        path: 'application-manifest.json',
        content: JSON.stringify({
          applicationId: 'sam-att-v2-standalone',
          applicationName: 'Sam_Att V2 Standalone',
          serviceName: 'SamAttV2Standalone',
          architectureStandard: 'SAM-DEV V1.4',
          version: '2.0.1',
        }),
      },
      {
        path: 'release-manifest.json',
        content: JSON.stringify({
          applicationId: 'sam-att-v2-standalone',
          version: '2.0.1',
          releaseTag: 'v2.0.1',
          commitSha,
          minSchemaVersion: '006',
        }),
      },
      {
        path: 'Update/Policy/approved-releases.json',
        content: JSON.stringify({
          schemaVersion: 1,
          autoUpdate: true,
          allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
          allowedBranch: 'main',
          approvedReleases: [],
        }),
      },
    ]);

    const archiveSha = crypto.createHash('sha256').update(badZip).digest('hex');
    const hmac = computeDetachedPackageTrustHmac(
      {
        applicationId: 'sam-att-v2-standalone',
        version: '2.0.1',
        commitSha,
        archiveSha256: archiveSha,
      },
      trustKey
    );
    fs.writeFileSync(
      path.join(policyDir, 'bad-autoupdate.zip.trust.json'),
      JSON.stringify({
        schemaVersion: 1,
        applicationId: 'sam-att-v2-standalone',
        version: '2.0.1',
        commitSha,
        archiveSha256: archiveSha,
        hmacSha256: hmac,
      }),
      'utf8'
    );

    const res = storeUploadedZipPackage({
      originalFileName: 'bad-autoupdate.zip',
      zipBuffer: badZip,
      applicationRoot: UNIFIED_ROOT,
    });
    assert.equal(res.inspection.valid, false);
    assert.ok(
      res.inspection.errors.some((e) => e.code === 'POLICY_AUTO_UPDATE_FORBIDDEN'),
      'Embedded autoUpdate=true inside ZIP must be rejected'
    );
  });

  await t.test('HF08-T06: PowerShell 5.1 & SAM-DEV V1.4 static contracts across all HOTFIX #08 modified scripts', () => {
    const repoRoot = process.cwd();
    const psFiles = [
      'scripts/RootResolver.ps1',
      'scripts/Install.ps1',
      'scripts/Migrate.ps1',
      'scripts/Backup.ps1',
      'scripts/Register_UpdateWorker.ps1',
      'scripts/UpdateWorker.ps1',
      'scripts/Build_SamDev_V14_Package_CI.ps1',
      'scripts/Test_Live_Lifecycle_CI.ps1',
    ];

    for (const rel of psFiles) {
      const fullPath = path.join(repoRoot, rel);
      const rawBuf = fs.readFileSync(fullPath);
      assert.ok(
        !(rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf),
        `${rel} must not contain UTF-8 BOM`
      );
      const text = rawBuf.toString('utf8');
      assert.equal(
        /[^\x00-\x7F]/.test(text),
        false,
        `${rel} must contain strict 7-bit ASCII characters for Windows PowerShell 5.1`
      );
      assert.equal(
        /::new\(/.test(text),
        false,
        `${rel} must not use ::new(...) syntax (PS 5.1 compatibility)`
      );
    }

    const regText = fs.readFileSync(path.join(repoRoot, 'scripts/Register_UpdateWorker.ps1'), 'utf8');
    assert.ok(regText.includes('ValidateSet("Register", "Repair", "Verify", "Unregister")'));
    assert.ok(regText.includes('Test-SamAttWorkerSecurityBoundary'));
    assert.ok(regText.includes('Resolve-SamAttAclPrincipalSid'));
    assert.ok(regText.includes('(OI)(CI)(RX,W)'));
    assert.ok(regText.includes('scripts\\ReleaseIdentity.ps1'));
    assert.ok(regText.includes('Join-Path $PSHOME "powershell.exe"'));
    assert.ok(!regText.includes('D:\\Deployments\\Sam_Att\\worker'));

    const workerText = fs.readFileSync(path.join(repoRoot, 'scripts/UpdateWorker.ps1'), 'utf8');
    assert.ok(workerText.includes('[switch]$SingleRun'));
    assert.ok(workerText.includes('Write-UpdateHistoryEntry'));
    assert.ok(workerText.includes('POLICY_AUTO_UPDATE_FORBIDDEN'));

    const rootResText = fs.readFileSync(path.join(repoRoot, 'scripts/RootResolver.ps1'), 'utf8');
    assert.ok(rootResText.includes('function Sync-SamAttUpdateEngineFiles'));
    assert.ok(rootResText.includes('function Resolve-SamAttDatabaseToolPath'));
    assert.ok(rootResText.includes('function Test-SamAttWorkerSecurityBoundary'));

    const envExample = fs.readFileSync(path.join(repoRoot, '.env.example'), 'utf8');
    assert.ok(envExample.includes('SAM_ATT_WEB_UPDATE_ENABLED=false'));
    assert.ok(envExample.includes('SAM_ATT_DB_DUMP_PATH='));
  });

  await t.test('HF08-T07: Validation ordering preserves auth/policy/downgrade/rollback errors when Worker is offline while blocking valid enqueue until Worker is online', async () => {
    const prevWeb = process.env.SAM_ATT_WEB_UPDATE_ENABLED;
    const prevReqHb = process.env.SAM_ATT_REQUIRE_WORKER_HEARTBEAT;
    const prevManifest = process.env.SAM_ATT_RELEASE_MANIFEST_PATH;
    const prevPolicy = process.env.SAM_ATT_APPROVED_RELEASES_FILE;
    const prevLock = process.env.SAM_ATT_DEPLOY_LOCK_FILE;
    const prevSnap = process.env.SAM_ATT_DEPLOY_SNAPSHOT_DIR;
    const prevHbPath = process.env.SAM_ATT_WORKER_HEARTBEAT_PATH;

    const testManifestPath = path.join(UNIFIED_ROOT, 'App', 'release-manifest.json');
    const testPolicyPath = path.join(UNIFIED_ROOT, 'Update', 'Policy', 'approved-releases.json');
    const testLockPath = path.join(UNIFIED_ROOT, 'State', 'hf08_t07.lock');
    const testSnapRoot = path.join(UNIFIED_ROOT, 'Backups');
    const testHbPath = path.join(UNIFIED_ROOT, 'State', 'worker_heartbeat.json');
    const testMirrorHbPath = path.join(UNIFIED_ROOT, 'Update', 'state', 'worker_heartbeat.json');
    const pendingDir = path.join(UNIFIED_ROOT, 'Update', 'Requests', 'pending');

    const curCommit = '1'.repeat(40);
    const oldCommit = '0'.repeat(40);
    const nextCommit = '2'.repeat(40);
    const unapprovedSnapCommit = '9'.repeat(40);

    process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'true';
    process.env.SAM_ATT_REQUIRE_WORKER_HEARTBEAT = 'true';
    process.env.SAM_ATT_RELEASE_MANIFEST_PATH = testManifestPath;
    process.env.SAM_ATT_APPROVED_RELEASES_FILE = testPolicyPath;
    process.env.SAM_ATT_DEPLOY_LOCK_FILE = testLockPath;
    process.env.SAM_ATT_DEPLOY_SNAPSHOT_DIR = testSnapRoot;
    process.env.SAM_ATT_WORKER_HEARTBEAT_PATH = testHbPath;

    writeReleaseManifest(
      {
        serviceName: 'SamAttV2Standalone',
        version: '2.0.0',
        releaseId: 'v2.0.0-cur',
        commitSha: curCommit,
        buildTimestamp: new Date().toISOString(),
        provenance: 'hf08-t07',
      },
      testManifestPath
    );

    // 1. Corrupt heartbeat JSON -> OFFLINE (WORKER_HEARTBEAT_READ_ERROR)
    fs.writeFileSync(testHbPath, '{not-valid-json', 'utf8');
    const corruptStatus = getUpdateWorkerHeartbeatStatus();
    assert.equal(corruptStatus.workerOnline, false);
    assert.equal(corruptStatus.workerStatus, 'OFFLINE');
    assert.equal(corruptStatus.reasonCode, 'WORKER_HEARTBEAT_READ_ERROR');

    // 1b. Invalid Worker identity (spoofed serviceName) -> OFFLINE (WORKER_IDENTITY_INVALID)
    fs.writeFileSync(
      testHbPath,
      JSON.stringify({
        schemaVersion: 1,
        serviceName: 'SpoofedWorker',
        workerStatus: 'ONLINE',
        lastHeartbeatAt: new Date().toISOString(),
        securityBoundaryOk: true,
      }),
      'utf8'
    );
    const badIdentityStatus = getUpdateWorkerHeartbeatStatus();
    assert.equal(badIdentityStatus.workerOnline, false);
    assert.equal(badIdentityStatus.workerStatus, 'OFFLINE');
    assert.equal(badIdentityStatus.reasonCode, 'WORKER_IDENTITY_INVALID');

    // 1c. Invalid heartbeat status field -> OFFLINE (WORKER_HEARTBEAT_INVALID)
    fs.writeFileSync(
      testHbPath,
      JSON.stringify({
        schemaVersion: 1,
        serviceName: 'SamAttUpdateWorker',
        workerStatus: 'UNKNOWN_SPOOFED_STATE',
        lastHeartbeatAt: new Date().toISOString(),
        securityBoundaryOk: true,
      }),
      'utf8'
    );
    const badStatusHb = getUpdateWorkerHeartbeatStatus();
    assert.equal(badStatusHb.workerOnline, false);
    assert.equal(badStatusHb.workerStatus, 'OFFLINE');
    assert.equal(badStatusHb.reasonCode, 'WORKER_HEARTBEAT_INVALID');

    // 1d. Backup readiness failure (snapshot directory inside app cwd) -> blocks Mode B
    process.env.SAM_ATT_DEPLOY_SNAPSHOT_DIR = path.join(process.cwd(), 'unsafe_inline_snapshots');
    const backupFailReadiness = evaluateDeploymentReadiness({
      actorRole: 'ADMIN',
      githubCheck: null,
      dbInspection: {
        appliedMigrations: [{ version: '006', filename: '006.sql', checksum: 'a', appliedAt: new Date().toISOString() }],
        pendingMigrations: [],
        checksumMismatches: [],
        migrationsTablePresent: true,
      } as any,
      combinedPendingMigrations: [],
      hasCustomDeployRunner: true,
      approvedUpdateAvailable: true,
      selectionStatus: 'UPDATE_AVAILABLE',
    });
    assert.equal(backupFailReadiness.canDeploy, false);
    assert.equal(backupFailReadiness.modeStatus?.modeB_ManualWebUpdate.enabled, false);
    assert.ok(
      backupFailReadiness.checks.some((c) => c.id === 'BACKUP_AND_ISOLATION' && c.status === 'FAIL' && c.blocking),
      'Backup readiness failure must block Mode B deployment'
    );
    process.env.SAM_ATT_DEPLOY_SNAPSHOT_DIR = testSnapRoot;

    // Remove heartbeat files so Worker is genuinely OFFLINE
    for (const f of [testHbPath, testMirrorHbPath]) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }

    // 2. Missing policy reports policyPresent=false cleanly
    if (fs.existsSync(testPolicyPath)) fs.unlinkSync(testPolicyPath);
    const missingPolicy = loadApprovedReleasePolicy(UNIFIED_ROOT);
    assert.equal(missingPolicy.policyPresent, false);
    assert.equal(missingPolicy.policy.autoUpdate, false);

    // Write valid approved-releases.json with older & next forward releases (autoUpdate=false)
    fs.writeFileSync(
      testPolicyPath,
      JSON.stringify(
        {
          schemaVersion: 1,
          autoUpdate: false,
          allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
          allowedBranch: 'main',
          updatedAt: new Date().toISOString(),
          approvedReleases: [
            {
              id: 'rel-older-hf08',
              version: '1.9.9',
              releaseTag: 'v1.9.9',
              commitSha: oldCommit,
              artifactSha256: 'a'.repeat(64),
              minSchemaVersion: '006',
              publishedAt: '2026-10-01T00:00:00Z',
              provenance: 'ci-test',
              notesThai: 'Older release',
              rollbackAllowed: true,
              releaseCapability: 'SCANNER_TIME_CAPABLE',
            },
            {
              id: 'rel-next-hf08',
              version: '2.0.1',
              releaseTag: 'v2.0.1',
              commitSha: nextCommit,
              artifactSha256: 'b'.repeat(64),
              minSchemaVersion: '006',
              publishedAt: '2026-12-15T00:00:00Z',
              provenance: 'ci-test',
              notesThai: 'Next release',
              rollbackAllowed: true,
              releaseCapability: 'SCANNER_TIME_CAPABLE',
            },
          ],
        },
        null,
        2
      ),
      'utf8'
    );

    // Prepare unapproved snapshot on disk for rollback authorization test
    const badSnap = path.join(testSnapRoot, 'app_snapshot_hf08_unapproved');
    fs.mkdirSync(path.join(badSnap, 'AppSnapshot', 'dist'), { recursive: true });
    fs.writeFileSync(path.join(badSnap, 'AppSnapshot', 'dist', 'index.html'), '<html>bad</html>', 'utf8');
    fs.writeFileSync(
      path.join(badSnap, 'backup-manifest.json'),
      JSON.stringify({ snapshotName: 'app_snapshot_hf08_unapproved', commitHash: unapprovedSnapCommit }),
      'utf8'
    );

    resetSqliteInstanceForTests(process.env.SAM_ATT_SQLITE_PATH!);
    await runMigrations();
    await ensureBaselineSystemCatalog();

    const app = createExpressApp();
    const { server, baseUrl } = await startIsolatedTestServer(app);
    const callJson = async (urlPath: string, body: Record<string, unknown>, token?: string) => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Origin: baseUrl,
      };
      if (token) headers.Authorization = `Bearer ${token}`;
      const resp = await fetch(`${baseUrl}${urlPath}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      const data = await resp.json().catch(() => ({}));
      return { status: resp.status, data };
    };

    setGitHubFetcherForTests(async (url) => {
      if (url.includes(`/compare/${curCommit}...${oldCommit}`)) {
        return { ok: true, status: 200, headers: {}, json: { status: 'behind', ahead_by: 0, behind_by: 1 } };
      }
      if (url.includes(`/compare/${curCommit}...${nextCommit}`)) {
        return { ok: true, status: 200, headers: {}, json: { status: 'ahead', ahead_by: 1, behind_by: 0 } };
      }
      return { ok: false, status: 404, headers: {}, json: {} };
    });

    try {
      const login = await callJson('/api/Sam_Att/auth/login', {
        username: 'admin',
        password: 'Admin@SamAtt2026',
      });
      assert.equal(login.status, 200);
      const token = String(login.data.token);

      // A. Unauthorized release -> 403 RELEASE_NOT_APPROVED (not masked by offline Worker)
      const unauthRel = await callJson(
        '/api/Sam_Att/deployment/request-update',
        { approvedReleaseId: 'rel-nonexistent', confirmPassword: 'Admin@SamAtt2026', impactAcknowledged: true },
        token
      );
      assert.equal(unauthRel.status, 403);
      assert.equal(unauthRel.data.error, 'RELEASE_NOT_APPROVED');

      // B. Downgrade request -> 409 DOWNGRADE_NOT_ALLOWED (not masked by offline Worker)
      const downgradeRes = await callJson(
        '/api/Sam_Att/deployment/request-update',
        { approvedReleaseId: 'rel-older-hf08', confirmPassword: 'Admin@SamAtt2026', impactAcknowledged: true },
        token
      );
      assert.equal(downgradeRes.status, 409);
      assert.equal(downgradeRes.data.error, 'DOWNGRADE_NOT_ALLOWED');

      // C. Unapproved rollback -> 403 ROLLBACK_NOT_APPROVED (not masked by offline Worker)
      const unapprovedRb = await callJson(
        '/api/Sam_Att/deployment/request-rollback',
        { snapshotDir: badSnap, confirmPassword: 'Admin@SamAtt2026', impactAcknowledged: true },
        token
      );
      assert.equal(unapprovedRb.status, 403);
      assert.equal(unapprovedRb.data.error, 'ROLLBACK_NOT_APPROVED');

      // D. Valid approved forward update while Worker is OFFLINE -> blocked 409 UPDATE_WORKER_OFFLINE & nothing queued
      const pendingBefore = fs.readdirSync(pendingDir).filter((f) => f.endsWith('.json')).length;
      const offlineValidRes = await callJson(
        '/api/Sam_Att/deployment/request-update',
        { approvedReleaseId: 'rel-next-hf08', confirmPassword: 'Admin@SamAtt2026', impactAcknowledged: true },
        token
      );
      assert.equal(offlineValidRes.status, 409);
      assert.equal(offlineValidRes.data.error, 'UPDATE_WORKER_OFFLINE');
      const pendingAfterOffline = fs.readdirSync(pendingDir).filter((f) => f.endsWith('.json')).length;
      assert.equal(pendingAfterOffline, pendingBefore, 'Offline Worker must never allow queueing');

      // E. Bring isolated Worker ONLINE with valid heartbeat -> valid approved update queues with HTTP 202
      fs.writeFileSync(path.join(UNIFIED_ROOT, 'Update', 'Engine', 'UpdateWorker.ps1'), '# worker\n', 'utf8');
      fs.writeFileSync(
        path.join(UNIFIED_ROOT, 'State', 'worker-registration.json'),
        JSON.stringify({ schemaVersion: 1, taskName: 'SamAttUpdateWorker', registered: true }),
        'utf8'
      );
      writeUpdateWorkerHeartbeat({
        workerStatus: 'ONLINE',
        message: 'hf08-t07 online worker',
        lastExecutionResult: 'IDLE',
        securityBoundaryOk: true,
        policyValid: true,
      });

      const onlineValidRes = await callJson(
        '/api/Sam_Att/deployment/request-update',
        { approvedReleaseId: 'rel-next-hf08', confirmPassword: 'Admin@SamAtt2026', impactAcknowledged: true },
        token
      );
      assert.equal(onlineValidRes.status, 202);
      assert.equal(onlineValidRes.data.queued, true);
    } finally {
      setGitHubFetcherForTests(null);
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanupEnvVar('SAM_ATT_WEB_UPDATE_ENABLED', prevWeb);
      cleanupEnvVar('SAM_ATT_REQUIRE_WORKER_HEARTBEAT', prevReqHb);
      cleanupEnvVar('SAM_ATT_RELEASE_MANIFEST_PATH', prevManifest);
      cleanupEnvVar('SAM_ATT_APPROVED_RELEASES_FILE', prevPolicy);
      cleanupEnvVar('SAM_ATT_DEPLOY_LOCK_FILE', prevLock);
      cleanupEnvVar('SAM_ATT_DEPLOY_SNAPSHOT_DIR', prevSnap);
      cleanupEnvVar('SAM_ATT_WORKER_HEARTBEAT_PATH', prevHbPath);
    }
  });

  await t.test('HF08-T08: Register_UpdateWorker runtime resolution & honest DryRun contract (HOTFIX #08.2)', () => {
    const repoRoot = process.cwd();
    const regText = fs.readFileSync(path.join(repoRoot, 'scripts/Register_UpdateWorker.ps1'), 'utf8').replace(/\r\n/g, '\n');
    const rootResText = fs.readFileSync(path.join(repoRoot, 'scripts/RootResolver.ps1'), 'utf8').replace(/\r\n/g, '\n');

    // 1. Strict private runtime contract must never infer legacy fallback from DryRun
    assert.ok(regText.includes('$requirePrivate = (-not $AllowLegacySystemRuntime)'));
    assert.equal(/\$requirePrivate\s*=.*DryRun/i.test(regText), false, 'Register_UpdateWorker.ps1 must never relax private runtime requirement during -DryRun');
    assert.equal(/\$AllowLegacySystemRuntime\s*=\s*\$true/i.test(regText), false, 'Register_UpdateWorker.ps1 must never default AllowLegacySystemRuntime to true');
    assert.ok(regText.includes('Get-SamAttRuntimeConstants'));
    assert.ok(regText.includes('-ExpectedArch $expectedNodeArch'));
    assert.ok(regText.includes('-ExpectedVersion $expectedNodeVersion'));

    // 2. DryRun block must remain strictly read-only and must NEVER fake securityBoundaryPassed = $true or productionReady = $true
    const dryRunMatch = regText.match(/^if\s*\(\$isDryRun\)\s*\{([\s\S]*?)^\}/m);
    assert.ok(dryRunMatch && dryRunMatch[1], 'Register_UpdateWorker.ps1 must contain $isDryRun handler');
    const dryRunBlock = dryRunMatch[1];
    assert.equal(/\$result\.securityBoundaryPassed\s*=\s*\$true/.test(dryRunBlock), false, 'DryRun must NEVER set securityBoundaryPassed = $true without auditing');
    assert.ok(dryRunBlock.includes('$result.securityBoundaryAudited = $false'));
    assert.ok(dryRunBlock.includes('$result.securityBoundaryPlanned = $true'));
    assert.ok(dryRunBlock.includes('$result.securityBoundaryPassed = $false'));
    assert.ok(dryRunBlock.includes('$result.productionReady = $false'));
    assert.ok(dryRunBlock.includes('$result.runtimeVerified = $true') || regText.includes('$result.runtimeVerified = $true'));

    // 3. RootResolver supports ExpectedVersion validation and manifest version/arch validation
    assert.ok(rootResText.includes('[string]$ExpectedVersion = ""'));
    assert.ok(rootResText.includes('RUNTIME_VERSION_MISMATCH'));
    assert.ok(rootResText.includes('RUNTIME_MANIFEST_VERSION_MISMATCH'));
    assert.ok(rootResText.includes('RUNTIME_MANIFEST_ARCH_MISMATCH'));
  });

  await t.test('HF08-T09: Canonical Update\\Engine\\verifier path contract, fail-closed gates, and real isolated transitive closure execution (HOTFIX #08.3)', () => {
    const repoRoot = process.cwd();
    const liveCiSrc = fs.readFileSync(path.join(repoRoot, 'scripts/Test_Live_Lifecycle_CI.ps1'), 'utf8').replace(/\r\n/g, '\n');
    const rootResSrc = fs.readFileSync(path.join(repoRoot, 'scripts/RootResolver.ps1'), 'utf8').replace(/\r\n/g, '\n');
    const workerSrc = fs.readFileSync(path.join(repoRoot, 'scripts/UpdateWorker.ps1'), 'utf8').replace(/\r\n/g, '\n');
    const installSrc = fs.readFileSync(path.join(repoRoot, 'scripts/Install.ps1'), 'utf8').replace(/\r\n/g, '\n');
    const migrateSrc = fs.readFileSync(path.join(repoRoot, 'scripts/Migrate.ps1'), 'utf8').replace(/\r\n/g, '\n');
    const regWorkerSrc = fs.readFileSync(path.join(repoRoot, 'scripts/Register_UpdateWorker.ps1'), 'utf8').replace(/\r\n/g, '\n');

    // 1. Canonical nested path contract enforced everywhere; flattened verifier\cli-stage.ts assertion removed
    assert.ok(liveCiSrc.includes('backend\\src\\modules\\deployment\\cli-stage.ts'));
    assert.ok(liveCiSrc.includes('node_modules\\tsx\\dist\\loader.mjs'));
    assert.ok(!liveCiSrc.includes('Install must populate Update\\Engine\\verifier\\cli-stage.ts'));
    assert.ok(liveCiSrc.includes('Test-SamAttUpdateVerifierComplete'));
    assert.ok(rootResSrc.includes('function Test-SamAttUpdateVerifierComplete'));
    assert.ok(workerSrc.includes('RuntimeDir    = $v14EngineVerifierRoot'));
    assert.ok(installSrc.includes('UPDATE_VERIFIER_STAGING_FAILED'));
    assert.ok(migrateSrc.includes('MIGRATION_VERIFIER_STAGING_FAILED'));
    assert.ok(regWorkerSrc.includes('-RequireVerifier:$requirePrivate'));

    // 2. Real isolated staging & execution of the Sync-SamAttUpdateEngineFiles dependency closure inside path with spaces
    const isoParent = fs.mkdtempSync(path.join(os.tmpdir(), 'sam att hf083 verifier '));
    try {
      const isoVerifierDir = path.join(isoParent, 'Update', 'Engine', 'verifier');
      fs.mkdirSync(path.join(isoVerifierDir, 'backend'), { recursive: true });
      fs.cpSync(path.join(repoRoot, 'backend', 'src'), path.join(isoVerifierDir, 'backend', 'src'), { recursive: true });
      fs.copyFileSync(path.join(repoRoot, 'package.json'), path.join(isoVerifierDir, 'package.json'));
      fs.copyFileSync(path.join(repoRoot, 'tsconfig.json'), path.join(isoVerifierDir, 'tsconfig.json'));

      const srcNm = path.join(repoRoot, 'node_modules');
      const dstNm = path.join(isoVerifierDir, 'node_modules');
      fs.mkdirSync(dstNm, { recursive: true });

      const queue: string[] = ['tsx', 'esbuild', 'dotenv', 'mysql2', 'get-tsconfig', 'resolve-pkg-maps'];
      const seen = new Set<string>(queue);
      while (queue.length > 0) {
        const pkgName = queue.shift()!;
        const pkgSrc = path.join(srcNm, ...pkgName.split('/'));
        if (!fs.existsSync(pkgSrc)) continue;
        const pkgDst = path.join(dstNm, ...pkgName.split('/'));
        fs.mkdirSync(path.dirname(pkgDst), { recursive: true });
        fs.cpSync(pkgSrc, pkgDst, { recursive: true });

        const pkgJsonFiles: string[] = [];
        const rootPkgJson = path.join(pkgSrc, 'package.json');
        if (fs.existsSync(rootPkgJson)) pkgJsonFiles.push(rootPkgJson);
        const nestedNm = path.join(pkgSrc, 'node_modules');
        if (fs.existsSync(nestedNm)) {
          const walkNested = (dir: string) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
              const full = path.join(dir, entry.name);
              if (entry.isDirectory()) walkNested(full);
              else if (entry.name === 'package.json') pkgJsonFiles.push(full);
            }
          };
          walkNested(nestedNm);
        }
        for (const pjPath of pkgJsonFiles) {
          const pj = JSON.parse(fs.readFileSync(pjPath, 'utf8'));
          for (const dep of Object.keys(pj.dependencies || {})) {
            if (!seen.has(dep)) {
              seen.add(dep);
              queue.push(dep);
            }
          }
          for (const optDep of Object.keys(pj.optionalDependencies || {})) {
            if (fs.existsSync(path.join(srcNm, ...optDep.split('/'))) && !seen.has(optDep)) {
              seen.add(optDep);
              queue.push(optDep);
            }
          }
        }
      }
      const esbuildScopeSrc = path.join(srcNm, '@esbuild');
      if (fs.existsSync(esbuildScopeSrc)) {
        fs.cpSync(esbuildScopeSrc, path.join(dstNm, '@esbuild'), { recursive: true });
      }

      const smokePolicyPath = path.join(isoParent, 'approved-releases.json');
      fs.writeFileSync(
        smokePolicyPath,
        JSON.stringify(
          {
            schemaVersion: 1,
            autoUpdate: false,
            allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
            allowedBranch: 'main',
            updatedAt: '2026-12-16T00:00:00.000Z',
            approvedReleases: [
              {
                id: 'hf083-smoke',
                version: '2.0.0',
                releaseTag: 'v2.0.0',
                commitSha: 'a'.repeat(40),
                artifactSha256: 'b'.repeat(64),
                minSchemaVersion: '006',
                publishedAt: '2026-12-16T00:00:00.000Z',
                provenance: 'hf083-test',
                notesThai: 'smoke',
                rollbackAllowed: true,
                releaseCapability: 'SCANNER_TIME_CAPABLE',
              },
            ],
          },
          null,
          2
        ),
        'utf8'
      );

      const cliStagePath = path.join(isoVerifierDir, 'backend', 'src', 'modules', 'deployment', 'cli-stage.ts');
      const loaderUri = pathToFileURL(path.join(isoVerifierDir, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
      const runOk = spawnSync(
        process.execPath,
        ['--import', loaderUri, cliStagePath, 'verify-release', '--policy', smokePolicyPath, '--release-id', 'hf083-smoke'],
        { cwd: isoVerifierDir, encoding: 'utf8', timeout: 20000 }
      );
      assert.equal(runOk.status, 0, `Isolated verifier closure must exit 0 (stderr=${runOk.stderr})`);
      const okJson = JSON.parse(runOk.stdout.trim());
      assert.equal(okJson.ok, true);
      assert.equal(okJson.approvedEntry.id, 'hf083-smoke');

      // Deleting mysql2 dependency inside isolated verifier must fail closed
      fs.unlinkSync(path.join(isoVerifierDir, 'node_modules', 'mysql2', 'promise.js'));
      const runMissingDep = spawnSync(
        process.execPath,
        ['--import', loaderUri, cliStagePath, 'verify-release', '--policy', smokePolicyPath, '--release-id', 'hf083-smoke'],
        { cwd: isoVerifierDir, encoding: 'utf8', timeout: 20000 }
      );
      assert.notEqual(runMissingDep.status, 0, 'Isolated verifier missing mysql2/promise must fail closed');
    } finally {
      fs.rmSync(isoParent, { recursive: true, force: true });
    }
  });

  await t.test('HF08-T10: Subtree Robocopy separation, early packaging gates & missing config/env.ts fail-closed behavior (HOTFIX #08.4)', () => {
    const repoRoot = process.cwd();
    const rootResSrc = fs.readFileSync(path.join(repoRoot, 'scripts/RootResolver.ps1'), 'utf8').replace(/\r\n/g, '\n');
    const bootSrc = fs.readFileSync(path.join(repoRoot, 'scripts/BootstrapRuntime.ps1'), 'utf8').replace(/\r\n/g, '\n');
    const pkgCiSrc = fs.readFileSync(path.join(repoRoot, 'scripts/Build_SamDev_V14_Package_CI.ps1'), 'utf8').replace(/\r\n/g, '\n');
    const installSrc = fs.readFileSync(path.join(repoRoot, 'scripts/Install.ps1'), 'utf8').replace(/\r\n/g, '\n');
    const migrateSrc = fs.readFileSync(path.join(repoRoot, 'scripts/Migrate.ps1'), 'utf8').replace(/\r\n/g, '\n');

    // 1. Subtree helper must NOT inject root-level Config/Certs/Logs/Tools exclusions, while root helper preserves Config exclusion
    assert.ok(bootSrc.includes('@(".git", ".github", "Config", "Certs", "Logs", "logs", "Tools", "tests")'));
    const subtreeFnMatch = rootResSrc.match(/function Invoke-SamAttSubtreeRobocopyMirror[\s\S]*?function Test-SamAttUpdateVerifierComplete/);
    assert.ok(subtreeFnMatch && subtreeFnMatch[0], 'RootResolver.ps1 must define Invoke-SamAttSubtreeRobocopyMirror');
    assert.equal(subtreeFnMatch[0].includes('"Config"'), false, 'Subtree Robocopy helper must never inject root Config exclusion');

    const syncFnStart = rootResSrc.indexOf('function Sync-SamAttUpdateEngineFiles');
    assert.ok(syncFnStart >= 0, 'RootResolver.ps1 must contain Sync-SamAttUpdateEngineFiles');
    const syncFnNext = rootResSrc.indexOf('\nfunction ', syncFnStart + 10);
    const syncFnBody = syncFnNext >= 0 ? rootResSrc.slice(syncFnStart, syncFnNext) : rootResSrc.slice(syncFnStart);
    assert.equal(syncFnBody.includes('Invoke-SamAttRobocopyMirror'), false, 'Sync-SamAttUpdateEngineFiles must use Invoke-SamAttSubtreeRobocopyMirror, not app-root Invoke-SamAttRobocopyMirror');
    assert.ok(syncFnBody.includes('Invoke-SamAttSubtreeRobocopyMirror -SourceDir (Join-Path $backendSourceRoot "backend\\src")'));

    // 2. Canonical verifier checklist includes all reachable config/module/preflight TS files & runs unconditionally
    for (const rel of [
      'backend\\src\\config\\release.ts',
      'backend\\src\\config\\env.ts',
      'backend\\src\\config\\rootResolver.ts',
      'backend\\src\\database\\cli-preflight.ts',
      'backend\\src\\modules\\deployment\\cli-stage.ts',
      'backend\\src\\modules\\deployment\\isolatedStaging.ts',
      'backend\\src\\modules\\deployment\\releasePolicy.ts',
      'backend\\src\\modules\\deployment\\releaseSelection.ts',
      'backend\\src\\modules\\deployment\\githubUpdateCenter.ts',
      'backend\\src\\modules\\deployment\\jobStore.ts',
      'backend\\src\\database\\adapter.ts',
      'backend\\src\\modules\\audit\\service.ts',
      'backend\\src\\utils\\crypto.ts',
      'backend\\src\\utils\\logger.ts',
      'WORKER_VERIFIER_SECRET_FORBIDDEN',
    ]) {
      assert.ok(rootResSrc.includes(rel), `RootResolver.ps1 missing HOTFIX #08.4 contract item: ${rel}`);
    }

    // 3. Early package staging, ZIP entry inventory, clean extract, offline verifier CLI smoke, & Install/Migrate strict guards
    for (const gateToken of [
      'SAMDEV_V14_PACKAGE_STAGE_VERIFIER_INCOMPLETE',
      'SAMDEV_V14_ZIP_VERIFIER_INCOMPLETE',
      'SAMDEV_V14_ZIP_SECRET_LEAK_BLOCKED',
      'SAMDEV_V14_EXTRACT_VERIFIER_INCOMPLETE',
      'SAMDEV_V14_EXTRACT_VERIFIER_SMOKE_FAILED',
    ]) {
      assert.ok(pkgCiSrc.includes(gateToken), `Build_SamDev_V14_Package_CI.ps1 missing early gate ${gateToken}`);
    }
    assert.ok(installSrc.includes('required source scripts\\UpdateWorker.ps1 not found'));
    assert.ok(migrateSrc.includes('required source scripts\\UpdateWorker.ps1 not found'));

    // 4. Real isolated Node behavioral check: missing backend/src/config/env.ts fails closed even when App Config/.env exists outside verifier
    const isoParent = fs.mkdtempSync(path.join(os.tmpdir(), 'sam att hf084 cfg '));
    try {
      fs.mkdirSync(path.join(isoParent, 'Config'), { recursive: true });
      fs.writeFileSync(path.join(isoParent, 'Config', '.env'), 'SAM_ATT_DB_HOST=127.0.0.1\n', 'utf8');
      const isoVerifierDir = path.join(isoParent, 'Update', 'Engine', 'verifier');
      fs.mkdirSync(path.join(isoVerifierDir, 'backend'), { recursive: true });
      fs.cpSync(path.join(repoRoot, 'backend', 'src'), path.join(isoVerifierDir, 'backend', 'src'), { recursive: true });
      fs.copyFileSync(path.join(repoRoot, 'package.json'), path.join(isoVerifierDir, 'package.json'));
      fs.copyFileSync(path.join(repoRoot, 'tsconfig.json'), path.join(isoVerifierDir, 'tsconfig.json'));
      fs.symlinkSync(path.join(repoRoot, 'node_modules'), path.join(isoVerifierDir, 'node_modules'), 'junction');

      const smokePolicyPath = path.join(isoParent, 'approved-releases.json');
      fs.writeFileSync(
        smokePolicyPath,
        JSON.stringify(
          {
            schemaVersion: 1,
            autoUpdate: false,
            allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
            allowedBranch: 'main',
            updatedAt: '2026-12-16T00:00:00.000Z',
            approvedReleases: [
              {
                id: 'hf084-cfg-smoke',
                version: '2.0.0',
                releaseTag: 'v2.0.0',
                commitSha: 'e'.repeat(40),
                artifactSha256: 'f'.repeat(64),
                minSchemaVersion: '006',
                publishedAt: '2026-12-16T00:00:00.000Z',
                provenance: 'hf084-test',
                notesThai: 'smoke',
                rollbackAllowed: true,
                releaseCapability: 'SCANNER_TIME_CAPABLE',
              },
            ],
          },
          null,
          2
        ),
        'utf8'
      );

      const cliStagePath = path.join(isoVerifierDir, 'backend', 'src', 'modules', 'deployment', 'cli-stage.ts');
      const loaderUri = pathToFileURL(path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
      const runOk = spawnSync(
        process.execPath,
        ['--import', loaderUri, cliStagePath, 'verify-release', '--policy', smokePolicyPath, '--release-id', 'hf084-cfg-smoke'],
        { cwd: isoVerifierDir, encoding: 'utf8', timeout: 20000 }
      );
      assert.equal(runOk.status, 0, `Isolated verifier with intact backend/src/config/ must exit 0 (stderr=${runOk.stderr})`);

      fs.unlinkSync(path.join(isoVerifierDir, 'backend', 'src', 'config', 'env.ts'));
      const runMissingEnvTs = spawnSync(
        process.execPath,
        ['--import', loaderUri, cliStagePath, 'verify-release', '--policy', smokePolicyPath, '--release-id', 'hf084-cfg-smoke'],
        { cwd: isoVerifierDir, encoding: 'utf8', timeout: 20000 }
      );
      assert.notEqual(runMissingEnvTs.status, 0, 'Missing backend/src/config/env.ts must fail closed');
      assert.match(runMissingEnvTs.stderr, /env\.ts/);
    } finally {
      fs.rmSync(isoParent, { recursive: true, force: true });
    }
  });
});



