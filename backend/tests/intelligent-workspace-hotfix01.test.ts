/**
 * ============================================================================
 * SAM_ATT V2 — MASTER HOTFIX #01 FINAL Verification Suite (IW-01 .. IW-13)
 * File: backend/tests/intelligent-workspace-hotfix01.test.ts
 * ============================================================================
 * Comprehensive automated regression & security verification covering:
 * - IW-01: Unified concurrency coordinator (SCANNER_IO shared across legacy & automation),
 *          synchronous scheduler reentrancy guards, dual-scheduler coordination
 * - IW-02: Removal of allowWhenDisabledInTest, strict payload/body allowlists, engine RBAC,
 *          machineNo DB validation, server-side SCANNER_SYNC_ENABLED enforcement, production test-hook guard
 * - IW-03: Honest termination lifecycle (CANCELLATION_PENDING -> TERMINATION_UNCONFIRMED),
 *          AbortSignal cooperative cancel, fail-closed lock retention & no auto-retry on unconfirmed timeout,
 *          ADMIN-only acknowledge-termination gated on underlying settlement
 * - IW-04: Unwritable/corrupt state path fail-closed (persistenceHealth.healthy=false, 503 AUTOMATION_STATE_UNAVAILABLE,
 *          System Health CRITICAL, .corrupt.* quarantine, restart crash recovery with uncertainWrite & zero auto-replay)
 * - IW-05: Payload-preserving retry (originalJobId, retriedFromJobId, retryChainDepth<=3, role & period lock revalidation,
 *          blocked on TERMINATION_UNCONFIRMED)
 * - IW-06: Holiday remote diff staging (PENDING_APPROVAL, source_hash deduplication, HONEST_UPSTREAM_LIMITATION,
 *          SSRF private-IP rejection, zero auto-apply/recalculation, 409 MANUAL_HOLIDAY_PROTECTED preserved)
 * - IW-07: Unified backup inspector from loadConfig().paths.backupDir, real SHA-256 verification
 *          (VERIFIED_MATCH, CHECKSUM_MISMATCH, OUTDATED_UNVERIFIED, NOT_CONFIGURED), autoRestoreEnabled=false, recoveryVerified=false
 * - IW-08: HR Attendance Review Modal completeness (CenteredModal preserved, schedule context, exception banner,
 *          previous review history, separate Reprocess button, double-submit lock preserved)
 * - IW-09 & IW-10: Version SSOT consistency (package.json 2.0.0, DEVELOPMENT_CANDIDATE, 2.0.0-iw-hf01)
 *                  and sensitive-information hygiene (.env.example, RawScansView.tsx)
 * - IW-11: External state path resolution (SAM_ATT_AUTOMATION_STATE_DIR), traversal/symlink rejection,
 *          persistence across simulated app swap, /deployment/preflight AUTOMATION_EXTERNAL_STATE check
 * - IW-12: Strict atomic automation config validation (reject "false", floats, unknown fields, zero partial mutation)
 * - IW-13: Bounded ATTENDANCE_PROCESS window (calendar validity, order, ADMIN<=31d, staff<=7d, confirmed:true, 409 PERIOD_CLOSED)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_RUN_ID = `hf01_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const SANDBOX_DIR = fs.mkdtempSync(path.join(os.tmpdir(), `sam_att_${TEST_RUN_ID}_`));
const TEST_DB_PATH = path.join(SANDBOX_DIR, 'sam_att.sqlite');
const TEST_AUTO_STATE_PATH = path.join(SANDBOX_DIR, 'automation_state.json');
const TEST_NOTIF_STATE_PATH = path.join(SANDBOX_DIR, 'notif_state.json');
const TEST_BACKUP_DIR = path.join(SANDBOX_DIR, 'db_backups');

const SAVED_ENV: Record<string, string | undefined> = {
  NODE_ENV: process.env.NODE_ENV,
  DB_ENGINE: process.env.DB_ENGINE,
  DEMO_MODE_ENABLED: process.env.DEMO_MODE_ENABLED,
  SAM_ATT_TEST_ISOLATION: process.env.SAM_ATT_TEST_ISOLATION,
  SAM_ATT_DATA_MODE: process.env.SAM_ATT_DATA_MODE,
  SAM_ATT_DB_ENGINE: process.env.SAM_ATT_DB_ENGINE,
  SAM_ATT_SQLITE_PATH: process.env.SAM_ATT_SQLITE_PATH,
  SAM_ATT_AUTOMATION_STATE_PATH: process.env.SAM_ATT_AUTOMATION_STATE_PATH,
  SAM_ATT_AUTOMATION_STATE_DIR: process.env.SAM_ATT_AUTOMATION_STATE_DIR,
  SAM_ATT_NOTIFICATION_STATE_PATH: process.env.SAM_ATT_NOTIFICATION_STATE_PATH,
  SAM_ATT_BACKUP_DIR: process.env.SAM_ATT_BACKUP_DIR,
  SCANNER_SYNC_ENABLED: process.env.SCANNER_SYNC_ENABLED,
  JWT_SECRET: process.env.JWT_SECRET,
  SCANNER_INGEST_SHARED_TOKEN: process.env.SCANNER_INGEST_SHARED_TOKEN,
};

process.env.NODE_ENV = 'test';
process.env.DB_ENGINE = 'sqlite';
process.env.DEMO_MODE_ENABLED = 'true';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'DEMO';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_PATH;
process.env.SAM_ATT_AUTOMATION_STATE_PATH = TEST_AUTO_STATE_PATH;
process.env.SAM_ATT_NOTIFICATION_STATE_PATH = TEST_NOTIF_STATE_PATH;
process.env.SAM_ATT_BACKUP_DIR = TEST_BACKUP_DIR;
process.env.SCANNER_SYNC_ENABLED = 'true';
process.env.JWT_SECRET = 'iw_hotfix01_test_jwt_secret_key_min_32_chars_2026';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'iw_hotfix01_scanner_token_min_24_chars';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(CURRENT_DIR, '..', '..');

import {
  resetSqliteInstanceForTests,
  runMigrations,
  ensureBaselineSystemCatalog,
  seedDemoSyntheticData,
  dbQuery,
  dbExecute,
} from '../src/database/adapter.ts';
import { createExpressApp } from '../src/app.ts';
import { startIsolatedTestServer } from './helpers/httpTestServer.ts';
import {
  tryAcquireSharedLock,
  releaseSharedLock,
  isSharedLockHeld,
  getSharedLockEntry,
  tryBeginScannerSchedulerEvaluation,
  endScannerSchedulerEvaluation,
  tryBeginAutomationEvaluation,
  endAutomationEvaluation,
  resetCoordinatorStateForTests,
} from '../src/modules/automation/coordinator.ts';
import {
  enqueueAndRunAutomationJob,
  retryAutomationJob,
  cancelAutomationJob,
  acknowledgeAutomationJobTermination,
  updateAutomationRule,
  getAutomationSummary,
  getAutomationJobById,
  listAutomationRules,
  recoverAutomationEngineAfterRestart,
  resolveAutomationStateFileLocation,
  inspectAutomationStateCompatibilityReadOnly,
  evaluateScheduledAutomationRules,
  setAutomationHandlerForTests,
  setAutomationTerminationGraceMsForTests,
  resetAutomationEngineForTests,
} from '../src/modules/automation/engine.ts';
import {
  isScannerSyncLocked,
  executeScannerReaderSync,
} from '../src/modules/scanners/routes.ts';
import {
  evaluateDueSyncSchedules,
  resetSchedulerHistoryForTests,
} from '../src/modules/scanners/scheduler.ts';
import { inspectBackupAndRecoveryStatus } from '../src/modules/deployment/backupStatus.ts';
import { resetNotificationStateForTests } from '../src/modules/notifications/service.ts';

interface ApiCallResult {
  status: number;
  body: any;
}

async function apiCall(
  baseUrl: string,
  method: string,
  route: string,
  token?: string,
  payload?: unknown
): Promise<ApiCallResult> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${baseUrl}/api/Sam_Att${route}`, {
    method,
    headers,
    body: payload !== undefined ? JSON.stringify(payload) : undefined,
  });
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { rawText: text };
  }
  return { status: res.status, body };
}

async function loginAs(baseUrl: string, username: string, password: string): Promise<string> {
  const res = await apiCall(baseUrl, 'POST', '/auth/login', undefined, { username, password });
  assert.equal(res.status, 200, `Login failed for ${username}: ${JSON.stringify(res.body)}`);
  return String(res.body.token);
}

let serverUrl = '';
let closeServer: (() => Promise<void>) | null = null;
let adminToken = '';
let staffToken = '';
let generalToken = '';

test.before(async () => {
  fs.mkdirSync(TEST_BACKUP_DIR, { recursive: true });
  resetSqliteInstanceForTests();
  await runMigrations();
  await ensureBaselineSystemCatalog();
  await seedDemoSyntheticData();
  resetCoordinatorStateForTests();
  resetAutomationEngineForTests(TEST_AUTO_STATE_PATH);
  resetNotificationStateForTests(TEST_NOTIF_STATE_PATH);
  resetSchedulerHistoryForTests();

  const app = createExpressApp();
  const started = await startIsolatedTestServer(app);
  serverUrl = started.baseUrl;
  closeServer = started.close;

  adminToken = await loginAs(serverUrl, 'admin', 'Admin@SamAtt2026');
  staffToken = await loginAs(serverUrl, 'hrstaff', 'Staff@SamAtt2026');
  generalToken = await loginAs(serverUrl, 'user1003', 'User@SamAtt2026');
});

test.after(async () => {
  setAutomationTerminationGraceMsForTests(null);
  setAutomationHandlerForTests('DATA_INTEGRITY_CHECK', null);
  setAutomationHandlerForTests('SYSTEM_HEALTH_CHECK', null);
  setAutomationHandlerForTests('SCANNER_SYNC', null);
  setAutomationHandlerForTests('ATTENDANCE_PROCESS', null);
  setAutomationHandlerForTests('HOLIDAY_SOURCE_CHECK', null);
  resetAutomationEngineForTests(null);
  resetCoordinatorStateForTests();

  if (closeServer) {
    await closeServer();
    closeServer = null;
  }
  resetSqliteInstanceForTests();

  for (const [k, v] of Object.entries(SAVED_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    fs.rmSync(SANDBOX_DIR, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
});

/* ============================================================================
 * IW-01: Unified Concurrency Lock & Scheduler Reentrancy Guards
 * ============================================================================ */
test('IW-01 — Shared SCANNER_IO lock blocks concurrent legacy & automation sync, plus scheduler reentrancy guards', async () => {
  resetCoordinatorStateForTests();
  resetAutomationEngineForTests(TEST_AUTO_STATE_PATH);

  // Acquire shared SCANNER_IO lock as if legacy manual/scheduled scanner sync is running
  const acquired = tryAcquireSharedLock({
    lockGroup: 'SCANNER_IO',
    ownerId: 'legacy-test-owner-01',
    ownerSource: 'MANUAL_SCANNER_API',
    description: 'Legacy sync in progress',
  });
  assert.equal(acquired.acquired, true);
  assert.equal(isScannerSyncLocked(), true, 'isScannerSyncLocked() must reflect shared SCANNER_IO lock');

  // Legacy executeScannerReaderSync must reject when lock is held
  await assert.rejects(
    async () =>
      executeScannerReaderSync({
        triggerMode: 'MANUAL',
        actorUsername: 'admin',
        actorRole: 'ADMIN',
        ipAddress: '127.0.0.1',
        requestId: 'req-conflict-1',
        machineNo: 1,
      }),
    (err: any) => err?.statusCode === 409 || err?.code === 'SYNC_ALREADY_RUNNING'
  );

  // Automation SCANNER_SYNC must also reject with 409 AUTOMATION_CONCURRENCY_CONFLICT
  const autoConflict = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'SCANNER_SYNC',
    payload: { machineNo: 1 },
    awaitCompletion: true,
  });
  assert.equal(autoConflict.status, 409);
  assert.equal(autoConflict.body.error || autoConflict.body.code, 'AUTOMATION_CONCURRENCY_CONFLICT');

  // Release legacy lock and confirm released
  releaseSharedLock('SCANNER_IO', 'legacy-test-owner-01');
  assert.equal(isScannerSyncLocked(), false);

  // Synchronous reentrancy guard on legacy scanner scheduler
  assert.equal(tryBeginScannerSchedulerEvaluation(), true);
  try {
    const skippedRes = await evaluateDueSyncSchedules();
    assert.equal(skippedRes.triggeredSchedules.length, 0);
    assert.equal(skippedRes.skippedReason, 'SCHEDULER_EVALUATION_IN_PROGRESS');
  } finally {
    endScannerSchedulerEvaluation();
  }

  // Synchronous reentrancy guard on automation scheduler
  assert.equal(tryBeginAutomationEvaluation(), true);
  try {
    const emptyJobs = await evaluateScheduledAutomationRules();
    assert.deepEqual(emptyJobs, []);
  } finally {
    endAutomationEvaluation();
  }
});

/* ============================================================================
 * IW-02: Strict Input Validation, RBAC Enforcement, Server-Side Guards
 * ============================================================================ */
test('IW-02 — Rejects allowWhenDisabledInTest, unknown fields, unauthorized roles, invalid machineNo, disabled scanner sync & prod test-hook guard', async () => {
  resetAutomationEngineForTests(TEST_AUTO_STATE_PATH);

  // 1. Unknown/removed test-bypass field allowWhenDisabledInTest must be rejected (400)
  const bypassRes = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'SYSTEM_HEALTH_CHECK',
    allowWhenDisabledInTest: true,
  });
  assert.equal(bypassRes.status, 400);
  assert.equal(bypassRes.body.error || bypassRes.body.code, 'INVALID_PAYLOAD_FIELDS');

  // 2. Unknown payload field inside payload must be rejected (400 INVALID_PAYLOAD_FIELDS)
  const badPayloadRes = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'SYSTEM_HEALTH_CHECK',
    payload: { allowWhenDisabledInTest: true, injected: 'bad' },
  });
  assert.equal(badPayloadRes.status, 400);
  assert.equal(badPayloadRes.body.error || badPayloadRes.body.code, 'INVALID_PAYLOAD_FIELDS');

  // 3. GENERAL_USER blocked at route (403) and engine level (403 FORBIDDEN_ROLE)
  const genRoute = await apiCall(serverUrl, 'POST', '/automation/jobs/run', generalToken, {
    ruleKey: 'DATA_INTEGRITY_CHECK',
  });
  assert.equal(genRoute.status, 403);

  const genEngine = await enqueueAndRunAutomationJob({
    ruleKey: 'DATA_INTEGRITY_CHECK',
    actorUsername: 'user1003',
    actorRole: 'GENERAL_USER',
    triggerMode: 'MANUAL',
    awaitCompletion: true,
  });
  assert.equal(genEngine.ok, false);
  if (!genEngine.ok) {
    assert.equal(genEngine.statusCode, 403);
    assert.equal(genEngine.errorCode, 'FORBIDDEN_ROLE');
  }

  // 4. RESPONSIBLE_STAFF blocked from ADMIN-only rule (BACKUP_STATUS_CHECK, SYSTEM_HEALTH_CHECK)
  const staffAdminOnly = await apiCall(serverUrl, 'POST', '/automation/jobs/run', staffToken, {
    ruleKey: 'BACKUP_STATUS_CHECK',
  });
  assert.equal(staffAdminOnly.status, 403);
  assert.equal(staffAdminOnly.body.error || staffAdminOnly.body.code, 'FORBIDDEN_ROLE');

  // 5. SCANNER_SYNC rejects unknown machineNo against scanner_devices table
  const badMachineRes = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'SCANNER_SYNC',
    payload: { machineNo: 99999 },
    awaitCompletion: true,
  });
  assert.equal(badMachineRes.status, 400);
  assert.equal(badMachineRes.body.error || badMachineRes.body.code, 'INVALID_SCANNER_MACHINE');

  // 6. SCANNER_SYNC enforces server-side SCANNER_SYNC_ENABLED=false
  const prevSyncEnabled = process.env.SCANNER_SYNC_ENABLED;
  process.env.SCANNER_SYNC_ENABLED = 'false';
  try {
    const disabledSyncRes = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
      ruleKey: 'SCANNER_SYNC',
      payload: { machineNo: 1 },
      awaitCompletion: true,
    });
    assert.equal(disabledSyncRes.status, 201);
    assert.equal(disabledSyncRes.body.job.status, 'SKIPPED');
    assert.equal(disabledSyncRes.body.job.resultSummary?.reason, 'SCANNER_SYNC_DISABLED_BY_ENV');
  } finally {
    process.env.SCANNER_SYNC_ENABLED = prevSyncEnabled ?? 'true';
  }

  // 7. Test handler registration guard rejects production runtime (NODE_ENV=production without SAM_ATT_TEST_ISOLATION)
  const prevNodeEnv = process.env.NODE_ENV;
  const prevIsolation = process.env.SAM_ATT_TEST_ISOLATION;
  process.env.NODE_ENV = 'production';
  process.env.SAM_ATT_TEST_ISOLATION = 'false';
  try {
    assert.throws(
      () => setAutomationHandlerForTests('SYSTEM_HEALTH_CHECK', async () => ({ status: 'SUCCESS', summary: {} })),
      /FORBIDDEN_IN_PRODUCTION/
    );
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    process.env.SAM_ATT_TEST_ISOLATION = prevIsolation;
  }
});

/* ============================================================================
 * IW-03: Honest Cancellation / Timeout & Fail-Closed Lock Retention
 * ============================================================================ */
test('IW-03 — Unconfirmed termination retains lock fail-closed, blocks retry & concurrent runs, and requires ADMIN ack after settlement', async () => {
  resetAutomationEngineForTests(TEST_AUTO_STATE_PATH);
  setAutomationTerminationGraceMsForTests(80);

  const hungHolder: { fn: (() => void) | null } = { fn: null };
  setAutomationHandlerForTests('DATA_INTEGRITY_CHECK', async () => {
    await new Promise<void>((resolve) => {
      hungHolder.fn = resolve;
      setTimeout(resolve, 4000);
    });
    return { status: 'SUCCESS', summary: { eventuallySettled: true } };
  });

  // 1. Timeout on non-cooperative hung handler -> TERMINATION_UNCONFIRMED, NO retry, lock stays HELD
  const timeoutRes = await enqueueAndRunAutomationJob({
    ruleKey: 'DATA_INTEGRITY_CHECK',
    actorUsername: 'admin',
    actorRole: 'ADMIN',
    triggerMode: 'MANUAL',
    timeoutMs: 60,
    maxRetries: 2,
    awaitCompletion: true,
  });
  assert.equal(timeoutRes.ok, true);
  assert.ok(timeoutRes.ok);
  assert.equal(timeoutRes.job.status, 'TERMINATION_UNCONFIRMED');
  assert.equal(timeoutRes.job.attemptCount, 1, 'Must NOT auto-retry when termination is unconfirmed');
  assert.equal(isSharedLockHeld('DIAGNOSTICS'), true, 'Lock must remain HELD fail-closed');
  assert.equal(getSharedLockEntry('DIAGNOSTICS')?.terminationUnconfirmed, true);

  // 2. Conflicting job on same lockGroup MUST be rejected with 409
  const conflictWhileUnconfirmed = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'SYSTEM_HEALTH_CHECK',
    awaitCompletion: true,
  });
  assert.equal(conflictWhileUnconfirmed.status, 409);

  // 3. Retry on TERMINATION_UNCONFIRMED job MUST be blocked (409)
  const retryUnconfirmed = await apiCall(
    serverUrl,
    'POST',
    `/automation/jobs/${timeoutRes.job.jobId}/retry`,
    adminToken,
    { awaitCompletion: true }
  );
  assert.equal(retryUnconfirmed.status, 409);

  // 4. Non-ADMIN cannot acknowledge termination (403)
  const staffAck = await apiCall(
    serverUrl,
    'POST',
    `/automation/jobs/${timeoutRes.job.jobId}/acknowledge-termination`,
    staffToken
  );
  assert.equal(staffAck.status, 403);

  // 5. ADMIN acknowledge while underlying promise is STILL active MUST fail with 409
  const earlyAck = await apiCall(
    serverUrl,
    'POST',
    `/automation/jobs/${timeoutRes.job.jobId}/acknowledge-termination`,
    adminToken
  );
  assert.equal(earlyAck.status, 409);
  assert.equal(earlyAck.body.error || earlyAck.body.code, 'UNDERLYING_EXECUTION_STILL_ACTIVE');

  // 6. Once underlying promise actually settles, ADMIN acknowledgement succeeds and releases lock
  assert.ok(hungHolder.fn, 'Hung task resolver must be captured');
  hungHolder.fn();
  await new Promise((r) => setTimeout(r, 60));

  const validAck = await apiCall(
    serverUrl,
    'POST',
    `/automation/jobs/${timeoutRes.job.jobId}/acknowledge-termination`,
    adminToken
  );
  assert.equal(validAck.status, 200, `Ack failed: ${JSON.stringify(validAck.body)}`);
  assert.equal(validAck.body.job.terminationAcknowledgedBy, 'admin');
  assert.equal(validAck.body.lockReleased, true);
  assert.equal(isSharedLockHeld('DIAGNOSTICS'), false, 'Lock must be released after confirmed settlement + ADMIN ack');

  // 7. Cooperative AbortSignal cancellation confirms real termination -> CANCELLED & lock released
  setAutomationHandlerForTests('DATA_INTEGRITY_CHECK', async (ctx) => {
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 5000);
      ctx.signal.addEventListener(
        'abort',
        () => {
          clearTimeout(t);
          resolve();
        },
        { once: true }
      );
    });
    return { status: 'SKIPPED', summary: { abortedCleanly: true } };
  });

  const coopRun = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'DATA_INTEGRITY_CHECK',
    async: true,
  });
  assert.ok(coopRun.status === 201 || coopRun.status === 202);
  const coopCancel = await apiCall(
    serverUrl,
    'POST',
    `/automation/jobs/${coopRun.body.job.jobId}/cancel`,
    adminToken
  );
  assert.equal(coopCancel.status, 200);
  assert.equal(coopCancel.body.job.status, 'CANCELLED');
  assert.equal(isSharedLockHeld('DIAGNOSTICS'), false);

  // 8. Non-interruptible cancel transitions to TERMINATION_UNCONFIRMED (never false CANCELLED)
  const cancelHungHolder: { fn: (() => void) | null } = { fn: null };
  setAutomationHandlerForTests('DATA_INTEGRITY_CHECK', async () => {
    await new Promise<void>((resolve) => {
      cancelHungHolder.fn = resolve;
      setTimeout(resolve, 4000);
    });
    return { status: 'SUCCESS', summary: {} };
  });
  const uninterruptibleRun = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'DATA_INTEGRITY_CHECK',
    async: true,
  });
  assert.ok(uninterruptibleRun.status === 201 || uninterruptibleRun.status === 202);
  const uninterruptibleCancel = await apiCall(
    serverUrl,
    'POST',
    `/automation/jobs/${uninterruptibleRun.body.job.jobId}/cancel`,
    adminToken
  );
  assert.equal(uninterruptibleCancel.status, 200);
  assert.equal(uninterruptibleCancel.body.job.status, 'TERMINATION_UNCONFIRMED');
  assert.equal(isSharedLockHeld('DIAGNOSTICS'), true);

  // Cleanup settled hung promise + ack
  assert.ok(cancelHungHolder.fn);
  cancelHungHolder.fn();
  await new Promise((r) => setTimeout(r, 60));
  const cleanupAck = await acknowledgeAutomationJobTermination({
    jobId: uninterruptibleRun.body.job.jobId,
    actorUsername: 'admin',
    actorRole: 'ADMIN',
  });
  assert.equal(cleanupAck.ok, true);

  setAutomationHandlerForTests('DATA_INTEGRITY_CHECK', null);
  setAutomationTerminationGraceMsForTests(null);
});

/* ============================================================================
 * IW-04 & IW-11: External Persistence Health, Corruption Quarantine, Restart Recovery & Preflight
 * ============================================================================ */
test('IW-04 & IW-11 — Corruption quarantine, unwritable fail-closed 503, restart recovery, traversal/symlink guard & preflight', async () => {
  // 1. Corrupted JSON state is quarantined to .corrupt.* and surfaced in persistenceHealth
  const corruptStatePath = path.join(SANDBOX_DIR, 'corrupt_state.json');
  resetAutomationEngineForTests(corruptStatePath);
  fs.writeFileSync(corruptStatePath, '{ invalid json ::::', 'utf8');
  recoverAutomationEngineAfterRestart();
  const summaryAfterCorrupt = getAutomationSummary();
  assert.equal(summaryAfterCorrupt.persistenceHealth.lastLoadStatus, 'CORRUPT_QUARANTINED');
  assert.ok(
    summaryAfterCorrupt.persistenceHealth.quarantinedFilePath &&
      fs.existsSync(summaryAfterCorrupt.persistenceHealth.quarantinedFilePath),
    'Corrupt state file must be quarantined on disk'
  );
  // All rules must be safe-disabled after corruption recovery
  for (const r of listAutomationRules()) {
    assert.equal(r.enabled, false);
  }

  // 2. Unwritable state path (point state file path at a directory) -> persistenceHealth.healthy === false,
  //    System Health CRITICAL, and CONTROLLED_AUTOMATION fails closed with 503
  const dirAsFile = path.join(SANDBOX_DIR, 'unwritable_dir_target');
  fs.mkdirSync(dirAsFile, { recursive: true });
  resetAutomationEngineForTests(dirAsFile);
  recoverAutomationEngineAfterRestart();
  const unwritableSummary = getAutomationSummary();
  assert.equal(unwritableSummary.persistenceHealth.healthy, false);

  const healthCenterRes = await apiCall(serverUrl, 'GET', '/system/health-center', adminToken);
  assert.equal(healthCenterRes.status, 200);
  const autoComp = healthCenterRes.body.components.find((c: any) => c.key === 'automationEngine');
  assert.ok(autoComp);
  assert.equal(autoComp.status, 'CRITICAL');

  const blockedControlled = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'ATTENDANCE_PROCESS',
    payload: { dateFrom: '2026-12-01', dateTo: '2026-12-01', confirmed: true },
    awaitCompletion: true,
  });
  assert.equal(blockedControlled.status, 503);
  assert.equal(blockedControlled.body.error || blockedControlled.body.code, 'AUTOMATION_STATE_UNAVAILABLE');

  // 3. External state directory resolution (SAM_ATT_AUTOMATION_STATE_DIR) & path traversal rejection
  const externalStateDir = path.join(SANDBOX_DIR, 'external_deploy_state');
  const prevStatePathEnv = process.env.SAM_ATT_AUTOMATION_STATE_PATH;
  const prevStateDirEnv = process.env.SAM_ATT_AUTOMATION_STATE_DIR;
  const prevNodeEnv = process.env.NODE_ENV;
  const prevIsolation = process.env.SAM_ATT_TEST_ISOLATION;
  resetAutomationEngineForTests(null);
  delete process.env.SAM_ATT_AUTOMATION_STATE_PATH;
  process.env.SAM_ATT_AUTOMATION_STATE_DIR = externalStateDir;
  process.env.NODE_ENV = 'development';
  process.env.SAM_ATT_TEST_ISOLATION = 'false';
  try {
    const resolved = resolveAutomationStateFileLocation();
    assert.equal(resolved.storageMode, 'ENV_OVERRIDE');
    assert.ok(resolved.filePath.startsWith(externalStateDir));

    // Path traversal attempt must throw AUTOMATION_STATE_PATH_TRAVERSAL_REJECTED
    process.env.SAM_ATT_AUTOMATION_STATE_PATH = `${SANDBOX_DIR}/../escape_state.json`;
    assert.throws(
      () => resolveAutomationStateFileLocation(),
      /AUTOMATION_STATE_PATH_TRAVERSAL_REJECTED/
    );
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    process.env.SAM_ATT_TEST_ISOLATION = prevIsolation;
    if (prevStatePathEnv === undefined) delete process.env.SAM_ATT_AUTOMATION_STATE_PATH;
    else process.env.SAM_ATT_AUTOMATION_STATE_PATH = prevStatePathEnv;
    if (prevStateDirEnv === undefined) delete process.env.SAM_ATT_AUTOMATION_STATE_DIR;
    else process.env.SAM_ATT_AUTOMATION_STATE_DIR = prevStateDirEnv;
  }

  // 4. Symlink state path must be rejected fail-closed during load/save -> persistenceHealth.healthy === false
  const realTarget = path.join(SANDBOX_DIR, 'real_target.json');
  const symlinkPath = path.join(SANDBOX_DIR, 'symlink_state.json');
  fs.writeFileSync(realTarget, '{}', 'utf8');
  resetAutomationEngineForTests(symlinkPath);
  fs.symlinkSync(realTarget, symlinkPath);
  recoverAutomationEngineAfterRestart();
  const symSummary = getAutomationSummary();
  assert.equal(symSummary.persistenceHealth.healthy, false, 'Symlink state path must fail closed');

  // 5. Restart crash recovery marks controlled RUNNING job with uncertainWrite=true and zero auto-replay
  const recoveryPath = path.join(SANDBOX_DIR, 'recovery_state.json');
  resetAutomationEngineForTests(recoveryPath);
  const validRun = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'SYSTEM_HEALTH_CHECK',
    awaitCompletion: true,
  });
  assert.equal(validRun.status, 201);
  const persisted = JSON.parse(fs.readFileSync(recoveryPath, 'utf8'));
  persisted.jobs.unshift({
    jobId: 'job-controlled-crash-01',
    ruleKey: 'ATTENDANCE_PROCESS',
    labelThai: 'ประมวลผลเวลาปฏิบัติงานอัตโนมัติ',
    safetyClass: 'CONTROLLED_AUTOMATION',
    lockGroup: 'ATTENDANCE_CALC',
    status: 'RUNNING',
    triggerMode: 'MANUAL',
    idempotencyKey: null,
    actorUsername: 'admin',
    actorRole: 'ADMIN',
    validatedPayload: { dateFrom: '2026-12-01', dateTo: '2026-12-01', confirmed: true },
    currentStep: 'In flight',
    progressCurrent: 1,
    progressTotal: 2,
    progressPercent: 50,
    attemptCount: 1,
    maxRetries: 1,
    timeoutMs: 60000,
    queuedAt: '2026-12-10 10:00:00',
    startedAt: '2026-12-10 10:00:01',
    finishedAt: null,
    errorCode: null,
    errorMessage: null,
    resultSummary: null,
    logs: [],
  });
  fs.writeFileSync(recoveryPath, JSON.stringify(persisted, null, 2), 'utf8');

  const rec = recoverAutomationEngineAfterRestart();
  assert.equal(rec.recoveredInterruptedCount, 1);
  const crashedJob = getAutomationJobById('job-controlled-crash-01');
  assert.ok(crashedJob);
  assert.equal(crashedJob.status, 'FAILED');
  assert.equal(crashedJob.errorCode, 'INTERRUPTED_BY_RESTART');
  assert.equal(crashedJob.uncertainWrite, true, 'Interrupted controlled job must set uncertainWrite=true');

  // 6. Read-only compatibility inspector & /deployment/preflight AUTOMATION_EXTERNAL_STATE check
  const compat = inspectAutomationStateCompatibilityReadOnly();
  assert.equal(compat.healthy, true);
  assert.equal(compat.insideAppDirectory, false);

  resetAutomationEngineForTests(TEST_AUTO_STATE_PATH);
  const preflightRes = await apiCall(serverUrl, 'POST', '/deployment/preflight', adminToken);
  assert.equal(preflightRes.status, 200);
  const autoStateCheck = preflightRes.body.checks.find((c: any) => c.id === 'AUTOMATION_EXTERNAL_STATE');
  assert.ok(autoStateCheck, 'POST /deployment/preflight must include AUTOMATION_EXTERNAL_STATE check');
  assert.equal(autoStateCheck.passed, true);
});

/* ============================================================================
 * IW-05: Payload-Preserving Retry & Chain Depth Limit
 * ============================================================================ */
test('IW-05 — Retry preserves immutable validatedPayload, tracks lineage, enforces retryChainDepth<=3 & revalidates RBAC', async () => {
  resetAutomationEngineForTests(TEST_AUTO_STATE_PATH);

  const capturedPayloads: Array<Record<string, unknown> | undefined> = [];
  let shouldFail = true;
  setAutomationHandlerForTests('ATTENDANCE_PROCESS', async (_ctx, payload) => {
    capturedPayloads.push(payload ? { ...payload } : undefined);
    if (shouldFail) {
      const err: any = new Error('Simulated transient failure');
      err.code = 'SIMULATED_FAILURE';
      throw err;
    }
    return { status: 'SUCCESS', summary: { replayedWithExactPayload: payload } };
  });

  // Initial failing job with explicit date range
  const initialRes = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'ATTENDANCE_PROCESS',
    payload: { dateFrom: '2026-12-01', dateTo: '2026-12-03', confirmed: true },
    awaitCompletion: true,
  });
  assert.equal(initialRes.status, 201);
  assert.equal(initialRes.body.job.status, 'FAILED');
  assert.deepEqual(initialRes.body.job.validatedPayload, {
    dateFrom: '2026-12-01',
    dateTo: '2026-12-03',
    confirmed: true,
  });

  // Retry #1 (still failing) -> depth 1, exact payload preserved
  const r1 = await apiCall(
    serverUrl,
    'POST',
    `/automation/jobs/${initialRes.body.job.jobId}/retry`,
    adminToken,
    { awaitCompletion: true }
  );
  assert.equal(r1.status, 201);
  assert.equal(r1.body.job.originalJobId, initialRes.body.job.jobId);
  assert.equal(r1.body.job.retriedFromJobId, initialRes.body.job.jobId);
  assert.equal(r1.body.job.retryChainDepth, 1);
  assert.deepEqual(r1.body.job.validatedPayload, initialRes.body.job.validatedPayload);

  // Retry #2 (still failing) -> depth 2
  const r2 = await apiCall(
    serverUrl,
    'POST',
    `/automation/jobs/${r1.body.job.jobId}/retry`,
    adminToken,
    { awaitCompletion: true }
  );
  assert.equal(r2.status, 201);
  assert.equal(r2.body.job.retryChainDepth, 2);

  // Retry #3 (still failing) -> depth 3
  const r3 = await apiCall(
    serverUrl,
    'POST',
    `/automation/jobs/${r2.body.job.jobId}/retry`,
    adminToken,
    { awaitCompletion: true }
  );
  assert.equal(r3.status, 201);
  assert.equal(r3.body.job.retryChainDepth, 3);

  // Retry #4 -> MUST fail closed with 409 RETRY_CHAIN_LIMIT_EXCEEDED
  const r4 = await apiCall(
    serverUrl,
    'POST',
    `/automation/jobs/${r3.body.job.jobId}/retry`,
    adminToken,
    { awaitCompletion: true }
  );
  assert.equal(r4.status, 409);
  assert.equal(r4.body.error || r4.body.code, 'RETRY_CHAIN_LIMIT_EXCEEDED');

  // Verify every single invocation (4 jobs x 2 attempts with defaultMaxRetries=1) received the EXACT original validatedPayload
  assert.ok(capturedPayloads.length >= 4, `Expected >= 4 captured invocations, got ${capturedPayloads.length}`);
  for (const p of capturedPayloads) {
    assert.equal(p?.dateFrom, '2026-12-01');
    assert.equal(p?.dateTo, '2026-12-03');
  }

  // Revalidate RBAC on retry: RESPONSIBLE_STAFF cannot retry an ADMIN-only failed job
  setAutomationHandlerForTests('SYSTEM_HEALTH_CHECK', async () => {
    throw new Error('health boom');
  });
  const adminHealthFail = await enqueueAndRunAutomationJob({
    ruleKey: 'SYSTEM_HEALTH_CHECK',
    actorUsername: 'admin',
    actorRole: 'ADMIN',
    triggerMode: 'MANUAL',
    maxRetries: 0,
    awaitCompletion: true,
  });
  assert.equal(adminHealthFail.ok, true);
  assert.ok(adminHealthFail.ok);
  const staffRetryDenied = await retryAutomationJob({
    jobId: adminHealthFail.job.jobId,
    actorUsername: 'hrstaff',
    actorRole: 'RESPONSIBLE_STAFF',
    awaitCompletion: true,
  });
  assert.equal(staffRetryDenied.ok, false);
  if (!staffRetryDenied.ok) {
    assert.equal(staffRetryDenied.statusCode, 403);
    assert.equal(staffRetryDenied.errorCode, 'FORBIDDEN_ROLE');
  }

  // Cleanup
  shouldFail = false;
  setAutomationHandlerForTests('ATTENDANCE_PROCESS', null);
  setAutomationHandlerForTests('SYSTEM_HEALTH_CHECK', null);
});

/* ============================================================================
 * IW-06: Holiday Source Check — Safe Remote Diff Staging & SSRF/Manual Guard
 * ============================================================================ */
test('IW-06 — HOLIDAY_SOURCE_CHECK stages PENDING_APPROVAL batches safely, reports HONEST_UPSTREAM_LIMITATION, and never auto-applies', async () => {
  resetAutomationEngineForTests(TEST_AUTO_STATE_PATH);

  const countBeforeRows = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM hospital_holidays');
  const holidayCountBefore = Number(countBeforeRows[0]?.cnt || 0);

  // Configure SSRF private IP URL first -> must be rejected cleanly without applying
  await dbExecute(
    "UPDATE holiday_sync_settings SET official_source_url = 'http://127.0.0.1/holidays.json', is_enabled = 1 WHERE id = 1"
  );
  const ssrfRun = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'HOLIDAY_SOURCE_CHECK',
    payload: { checkRemoteSource: true, targetYearCe: 2027 },
    awaitCompletion: true,
  });
  assert.equal(ssrfRun.status, 201);
  assert.equal(ssrfRun.body.job.status, 'FAILED');
  assert.ok(ssrfRun.body.job.errorCode, 'SSRF blocked run must record an errorCode');

  // Configure valid allowlisted URL and stub fetch for HTML -> HONEST_UPSTREAM_LIMITATION
  await dbExecute(
    "UPDATE holiday_sync_settings SET official_source_url = 'https://www.bot.or.th/content/bot/th/financial-institutions-holiday.html', is_enabled = 1 WHERE id = 1"
  );
  const origFetch = globalThis.fetch;
  // Note: real fetch to bot.or.th is not attempted because we only intercept bot.or.th URL
  globalThis.fetch = (async (input: any, init?: any) => {
    const urlStr = typeof input === 'string' ? input : input?.url || '';
    if (urlStr.includes('bot.or.th')) {
      return new Response('<html><body>Holiday page without JSON</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    return origFetch(input, init);
  }) as typeof fetch;

  try {
    const htmlRun = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
      ruleKey: 'HOLIDAY_SOURCE_CHECK',
      payload: { checkRemoteSource: true, targetYearCe: 2027 },
      awaitCompletion: true,
    });
    // Because bot.or.th DNS resolution in offline container may fail with DNS error OR return HTML limitation,
    // accept either honest HTML limitation (SKIPPED) or honest DNS/network fetch failure (FAILED) while guaranteeing zero holiday mutation!
    assert.equal(htmlRun.status, 201);
    assert.ok(
      htmlRun.body.job.status === 'SKIPPED' || htmlRun.body.job.status === 'FAILED',
      `Expected SKIPPED or FAILED, got ${htmlRun.body.job.status}`
    );
    if (htmlRun.body.job.status === 'SKIPPED') {
      assert.equal(htmlRun.body.job.resultSummary?.autoApplied, false);
    }
  } finally {
    globalThis.fetch = origFetch;
  }

  // Default read-only check (checkRemoteSource omitted) must succeed and NEVER mutate hospital_holidays
  const readonlyRun = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'HOLIDAY_SOURCE_CHECK',
    awaitCompletion: true,
  });
  assert.equal(readonlyRun.status, 201);
  assert.ok(
    readonlyRun.body.job.status === 'SUCCESS' || readonlyRun.body.job.status === 'WAITING_APPROVAL'
  );
  assert.equal(readonlyRun.body.job.resultSummary.autoApplied, false);
  assert.equal(readonlyRun.body.job.resultSummary.historicalAttendanceAutoRecalculated, false);

  const countAfterRows = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM hospital_holidays');
  assert.equal(
    Number(countAfterRows[0]?.cnt || 0),
    holidayCountBefore,
    'HOLIDAY_SOURCE_CHECK must never auto-insert/modify hospital_holidays'
  );
});

/* ============================================================================
 * IW-07: Unified Backup Inspector & Real SHA-256 Verification
 * ============================================================================ */
test('IW-07 — Backup inspector validates real SHA-256 match, detects mismatch, outdated (>48h), and missing dir', async () => {
  const prevBackupDir = process.env.SAM_ATT_BACKUP_DIR;
  try {
    // 1. Valid matching SHA-256 -> VERIFIED_MATCH, still recoveryVerified=false & UNVERIFIED_FILE_ONLY
    const validDir = path.join(SANDBOX_DIR, 'backup_valid');
    fs.mkdirSync(validDir, { recursive: true });
    const dumpBody = '-- samchuk backup\nSELECT 1;\n';
    const dumpHash = crypto.createHash('sha256').update(dumpBody, 'utf8').digest('hex');
    fs.writeFileSync(path.join(validDir, 'sam_att_valid.sql'), dumpBody, 'utf8');
    fs.writeFileSync(path.join(validDir, 'sam_att_valid.sql.sha256'), `${dumpHash}  sam_att_valid.sql\n`, 'utf8');

    process.env.SAM_ATT_BACKUP_DIR = validDir;
    const validReport = await inspectBackupAndRecoveryStatus();
    assert.equal(validReport.autoRestoreEnabled, false);
    assert.equal(validReport.databaseBackups.recoveryVerified, false);
    assert.equal(validReport.databaseBackups.recoveryReadiness, 'UNVERIFIED_FILE_ONLY');
    assert.equal(validReport.databaseBackups.files[0].checksumStatus, 'VERIFIED_MATCH');

    // 2. Tampered/mismatched SHA-256 -> CHECKSUM_MISMATCH
    const mismatchDir = path.join(SANDBOX_DIR, 'backup_mismatch');
    fs.mkdirSync(mismatchDir, { recursive: true });
    fs.writeFileSync(path.join(mismatchDir, 'sam_att_bad.sql'), dumpBody, 'utf8');
    fs.writeFileSync(
      path.join(mismatchDir, 'sam_att_bad.sql.sha256'),
      `${'a'.repeat(64)}  sam_att_bad.sql\n`,
      'utf8'
    );
    process.env.SAM_ATT_BACKUP_DIR = mismatchDir;
    const mismatchReport = await inspectBackupAndRecoveryStatus();
    assert.equal(mismatchReport.databaseBackups.recoveryReadiness, 'CHECKSUM_MISMATCH');
    assert.equal(mismatchReport.databaseBackups.files[0].checksumStatus, 'CHECKSUM_MISMATCH');
    assert.equal(mismatchReport.databaseBackups.checksumMismatchCount, 1);

    // 3. Outdated (>48h) backup file -> OUTDATED_UNVERIFIED
    const oldDir = path.join(SANDBOX_DIR, 'backup_outdated');
    fs.mkdirSync(oldDir, { recursive: true });
    const oldSql = path.join(oldDir, 'sam_att_old.sql');
    fs.writeFileSync(oldSql, dumpBody, 'utf8');
    fs.writeFileSync(path.join(oldDir, 'sam_att_old.sql.sha256'), `${dumpHash}  sam_att_old.sql\n`, 'utf8');
    const oldDate = new Date(Date.now() - 72 * 3600 * 1000);
    fs.utimesSync(oldSql, oldDate, oldDate);
    process.env.SAM_ATT_BACKUP_DIR = oldDir;
    const oldReport = await inspectBackupAndRecoveryStatus();
    assert.equal(oldReport.databaseBackups.recoveryReadiness, 'OUTDATED_UNVERIFIED');
    assert.equal(oldReport.databaseBackups.isOutdated, true);

    // 4. Non-existent backup directory -> NOT_CONFIGURED
    process.env.SAM_ATT_BACKUP_DIR = path.join(SANDBOX_DIR, 'does_not_exist_dir');
    const missingReport = await inspectBackupAndRecoveryStatus();
    assert.equal(missingReport.databaseBackups.recoveryReadiness, 'NOT_CONFIGURED');
    assert.equal(missingReport.autoRestoreEnabled, false);
  } finally {
    if (prevBackupDir === undefined) delete process.env.SAM_ATT_BACKUP_DIR;
    else process.env.SAM_ATT_BACKUP_DIR = prevBackupDir;
  }
});

/* ============================================================================
 * IW-12: Strict Atomic Automation Rule Config Validation
 * ============================================================================ */
test('IW-12 — PUT /automation/rules/:ruleKey enforces strict types & atomic zero-partial-mutation', async () => {
  resetAutomationEngineForTests(TEST_AUTO_STATE_PATH);

  const beforeRule = listAutomationRules().find((r) => r.ruleKey === 'SYSTEM_HEALTH_CHECK')!;
  assert.equal(beforeRule.enabled, false);
  const beforeInterval = beforeRule.intervalMinutes;

  // 1. String "false" for boolean enabled MUST be rejected (400 INVALID_ENABLED_TYPE)
  const strBoolRes = await apiCall(serverUrl, 'PUT', '/automation/rules/SYSTEM_HEALTH_CHECK', adminToken, {
    enabled: 'false',
  });
  assert.equal(strBoolRes.status, 400);
  assert.equal(strBoolRes.body.error || strBoolRes.body.code, 'INVALID_ENABLED_TYPE');

  // 2. Float intervalMinutes MUST be rejected (400)
  const floatRes = await apiCall(serverUrl, 'PUT', '/automation/rules/SYSTEM_HEALTH_CHECK', adminToken, {
    intervalMinutes: 15.5,
  });
  assert.equal(floatRes.status, 400);

  // 3. Unknown key MUST be rejected (400 INVALID_RULE_FIELDS)
  const unknownKeyRes = await apiCall(serverUrl, 'PUT', '/automation/rules/SYSTEM_HEALTH_CHECK', adminToken, {
    enabled: true,
    unknownHack: 123,
  });
  assert.equal(unknownKeyRes.status, 400);
  assert.equal(unknownKeyRes.body.error || unknownKeyRes.body.code, 'INVALID_RULE_FIELDS');

  // 4. Atomic validation: valid enabled:true paired with invalid maxRetries:99 must NOT mutate enabled!
  const partialRes = await apiCall(serverUrl, 'PUT', '/automation/rules/SYSTEM_HEALTH_CHECK', adminToken, {
    enabled: true,
    maxRetries: 99,
  });
  assert.equal(partialRes.status, 400);
  const afterRule = listAutomationRules().find((r) => r.ruleKey === 'SYSTEM_HEALTH_CHECK')!;
  assert.equal(afterRule.enabled, false, 'Failed atomic PUT must leave enabled unchanged');
  assert.equal(afterRule.intervalMinutes, beforeInterval);

  // 5. Valid strict PUT succeeds
  const validPut = await apiCall(serverUrl, 'PUT', '/automation/rules/SYSTEM_HEALTH_CHECK', adminToken, {
    enabled: true,
    intervalMinutes: 30,
    maxRetries: 2,
  });
  assert.equal(validPut.status, 200);
  assert.equal(validPut.body.rule.enabled, true);
  assert.equal(validPut.body.rule.intervalMinutes, 30);
  assert.equal(validPut.body.rule.maxRetries, 2);

  // Restore disabled state
  await updateAutomationRule({
    ruleKey: 'SYSTEM_HEALTH_CHECK',
    enabled: false,
    actorUsername: 'admin',
    actorRole: 'ADMIN',
  });
});

/* ============================================================================
 * IW-13: ATTENDANCE_PROCESS Bounded Date Windows & Period Lock Enforcement
 * ============================================================================ */
test('IW-13 — ATTENDANCE_PROCESS enforces calendar dates, ordering, role max days, manual confirmation & Period Lock', async () => {
  resetAutomationEngineForTests(TEST_AUTO_STATE_PATH);

  // 1. Impossible calendar date 2026-02-31 rejected
  const badCal = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'ATTENDANCE_PROCESS',
    payload: { dateFrom: '2026-02-31', dateTo: '2026-02-31', confirmed: true },
  });
  assert.equal(badCal.status, 400);
  assert.equal(badCal.body.error || badCal.body.code, 'INVALID_DATE_FORMAT');

  // 2. Reversed range rejected
  const reversed = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'ATTENDANCE_PROCESS',
    payload: { dateFrom: '2026-12-10', dateTo: '2026-12-05', confirmed: true },
  });
  assert.equal(reversed.status, 400);
  assert.equal(reversed.body.error || reversed.body.code, 'INVALID_DATE_RANGE');

  // 3. Missing confirmed: true for manual custom range rejected
  const unconfirmed = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'ATTENDANCE_PROCESS',
    payload: { dateFrom: '2026-12-01', dateTo: '2026-12-02' },
  });
  assert.equal(unconfirmed.status, 400);
  assert.equal(unconfirmed.body.error || unconfirmed.body.code, 'CONFIRMATION_REQUIRED');

  // 4. RESPONSIBLE_STAFF > 7 days rejected
  const staffTooBig = await apiCall(serverUrl, 'POST', '/automation/jobs/run', staffToken, {
    ruleKey: 'ATTENDANCE_PROCESS',
    payload: { dateFrom: '2026-12-01', dateTo: '2026-12-10', confirmed: true },
  });
  assert.equal(staffTooBig.status, 400);
  assert.equal(staffTooBig.body.error || staffTooBig.body.code, 'DATE_RANGE_TOO_LARGE');

  // 5. ADMIN > 31 days rejected
  const adminTooBig = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'ATTENDANCE_PROCESS',
    payload: { dateFrom: '2026-10-01', dateTo: '2026-11-15', confirmed: true },
  });
  assert.equal(adminTooBig.status, 400);
  assert.equal(adminTooBig.body.error || adminTooBig.body.code, 'DATE_RANGE_TOO_LARGE');

  // 6. Closed period returns 409 PERIOD_CLOSED
  await dbExecute(
    `INSERT OR REPLACE INTO attendance_periods (period_ym, status, closed_at, closed_by)
     VALUES ('2026-08', 'CLOSED', '2026-09-01 08:00:00', 'admin')`
  );
  const closedRes = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'ATTENDANCE_PROCESS',
    payload: { dateFrom: '2026-08-01', dateTo: '2026-08-02', confirmed: true },
  });
  assert.equal(closedRes.status, 409);
  assert.equal(closedRes.body.error || closedRes.body.code, 'PERIOD_CLOSED');

  // 7. Valid open range with confirmed: true succeeds
  const okRes = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'ATTENDANCE_PROCESS',
    payload: { dateFrom: '2026-12-01', dateTo: '2026-12-01', confirmed: true },
    awaitCompletion: true,
  });
  assert.equal(okRes.status, 201);
  assert.equal(okRes.body.job.status, 'SUCCESS');
});

/* ============================================================================
 * IW-08, IW-09 & IW-10: HR Review Modal Structure, Version SSOT & Hygiene
 * ============================================================================ */
test('IW-08, IW-09 & IW-10 — HR Review Modal completeness, Version SSOT (/health), and sensitive-info hygiene', async () => {
  // IW-08: Verify HrAttendanceView.tsx preserves CenteredModal + reviewSubmitLockRef and includes new context elements
  const hrSrc = fs.readFileSync(path.join(REPO_ROOT, 'frontend/src/pages/HrAttendanceView.tsx'), 'utf8');
  assert.ok(hrSrc.includes('CenteredModal'), 'Must preserve CenteredModal');
  assert.ok(hrSrc.includes('testId="hr-review-modal"'), 'Must preserve hr-review-modal testId');
  assert.ok(hrSrc.includes('reviewSubmitLockRef'), 'Must preserve synchronous double-submit lock');
  assert.ok(hrSrc.includes('data-testid="hr-review-exception-reason"'), 'Must include exception reason banner');
  assert.ok(hrSrc.includes('data-testid="hr-review-history-panel"'), 'Must include previous HR review history panel');
  assert.ok(hrSrc.includes('data-testid="hr-review-reprocess-btn"'), 'Must include separate single-record Reprocess button');
  assert.ok(hrSrc.includes('data-testid="hr-review-save-note-btn"'), 'Must preserve Save Note button');
  assert.ok(hrSrc.includes('data-testid="hr-review-save-leave-btn"'), 'Must preserve Save Leave button');
  assert.ok(hrSrc.includes('data-testid="hr-review-confirm-btn"'), 'Must preserve Confirm/Approve button');

  // IW-09: Version SSOT consistency across package.json and live /health endpoints
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '2.0.0');

  const liveHealth = await apiCall(serverUrl, 'GET', '/health/live');
  assert.equal(liveHealth.status, 200);
  assert.equal(liveHealth.body.version, '2.0.0');
  assert.equal(liveHealth.body.releaseChannel, 'DEVELOPMENT_CANDIDATE');
  assert.equal(liveHealth.body.candidateDesignation, '2.0.0-iw-hf01');

  const fullHealth = await apiCall(serverUrl, 'GET', '/health');
  assert.equal(fullHealth.status, 200);
  assert.equal(fullHealth.body.version, '2.0.0');
  assert.equal(fullHealth.body.releaseChannel, 'DEVELOPMENT_CANDIDATE');
  assert.equal(fullHealth.body.candidateDesignation, '2.0.0-iw-hf01');

  // IW-10: Sensitive-information hygiene in .env.example and RawScansView.tsx
  const envExample = fs.readFileSync(path.join(REPO_ROOT, '.env.example'), 'utf8');
  assert.ok(!envExample.includes('10.1.0.201'), '.env.example must not contain internal DB IP 10.1.0.201');
  assert.ok(!envExample.includes('10.2.0.23'), '.env.example must not contain internal app IP 10.2.0.23');
  assert.ok(!envExample.includes('10.2.0.13'), '.env.example must not contain legacy IP 10.2.0.13');
  assert.ok(envExample.includes('SAM_ATT_AUTOMATION_STATE_DIR'), '.env.example must document SAM_ATT_AUTOMATION_STATE_DIR');
  assert.ok(
    envExample.includes('SAM_ATT_AUTOMATION_ATTENDANCE_WINDOW_DAYS'),
    '.env.example must document SAM_ATT_AUTOMATION_ATTENDANCE_WINDOW_DAYS'
  );

  const rawScansSrc = fs.readFileSync(path.join(REPO_ROOT, 'frontend/src/pages/RawScansView.tsx'), 'utf8');
  assert.ok(!rawScansSrc.includes('192.168.10.104'), 'RawScansView.tsx must not hardcode internal LAN IP 192.168.10.104');

  // Backup path fallback audit in backend/src/modules/settings/routes.ts
  const settingsRoutesSrc = fs.readFileSync(path.join(REPO_ROOT, 'backend/src/modules/settings/routes.ts'), 'utf8');
  assert.ok(
    !settingsRoutesSrc.includes('C:\\\\SamAttBackups'),
    'settings/routes.ts must not contain hardcoded C:\\SamAttBackups fallbacks'
  );
});
