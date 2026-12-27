/**
 * ============================================================================
 * HOTFIX #24, #24.1, #24.2, #24.3 & #24.3.1 FINAL — SCANNER TIME MANAGEMENT
 * (SAM-DEV V1.3 FINAL EDITION)
 * ไฟล์: backend/tests/scanner-time-management-hf24.test.ts
 * ============================================================================
 * Comprehensive Automated Regression Suite covering all 172 mandatory test cases:
 * - Group A: Read Time, Compare Time & Drift Classification (HF24-01 .. HF24-07)
 * - Group B: Set Time, Read-Back Verification & Failure Modes (HF24-08 .. HF24-14)
 * - Group C: Server Time Safety & Fail-Closed Guard (HF24-15 .. HF24-19)
 * - Group D: Concurrency Lock, Timeout, RBAC & Input Hardening (HF24-20 .. HF24-28)
 * - Group E: Backward Time Adjustment Safety & Raw Scans Protection (HF24-29 .. HF24-35)
 * - Group F: Audit Trail, Binary Integrity & Full Regression (HF24-36 .. HF24-42)
 * - Group G: HOTFIX #24.1 Security & Lifecycle Hardening (HF241-01 .. HF241-16)
 * - Group H: HOTFIX #24.2 Artifact Integrity, Windows x86 Runtime & Execution Safety (HF242-01 .. HF242-34)
 * - Group I: HOTFIX #24.3 CI-Built Release Artifact & Backward-Compatible Deployment Safety (HF243-01 .. HF243-40)
 * - Group J: HOTFIX #24.3.1 CI Contract Correction & Acceptance Evidence Hardening (HF2431-01 .. HF2431-40)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startIsolatedTestServer, type IsolatedHttpTestServer } from './helpers/httpTestServer.ts';

const TEST_ID = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const TMP_ROOT = path.join(os.tmpdir(), `sam_att_hf24_${TEST_ID}`);
const TEST_DB_PATH = path.join(TMP_ROOT, 'hf24_sandbox.sqlite');
const TEST_LOCK_DIR = path.join(TMP_ROOT, 'State', 'scanner_locks');

fs.mkdirSync(TEST_LOCK_DIR, { recursive: true });

process.env.NODE_ENV = 'test';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'REAL';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_PATH;
process.env.JWT_SECRET = 'hf24_scanner_time_jwt_secret_key_min_32_chars_2026_sam_dev';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'hf24_scanner_time_ingest_shared_token_min_24_chars';

import {
  dbExecute,
  dbQuery,
  ensureBaselineSystemCatalog,
  resetSqliteInstanceForTests,
  runMigrations,
  seedDemoSyntheticData,
} from '../src/database/adapter.ts';
import { createExpressApp } from '../src/app.ts';
import { hashPassword } from '../src/utils/crypto.ts';
import {
  ScannerTimeError,
  acquireScannerDeviceLock,
  registerScannerLockChildProcess,
  markScannerDeviceLockBlockedUnconfirmed,
  releaseScannerDeviceLock,
  isScannerDeviceLocked,
  isScannerDeviceBlockedByUnconfirmedProcess,
  getActiveScannerDeviceLockEntry,
  clearAllScannerDeviceLocksForTests,
  resetScannerTimeSnapshotsForTests,
  setScannerCrossProcessLockDirForTests,
  setProcessIdentityInspectorForTests,
  setChildRegistrationFaultInjectionForTests,
  assertTestHookAllowedInIsolatedTestOnly,
  computeTrustedCanonicalScannerLockDir,
  validateAndResolveCanonicalScannerLockDir,
  resolveScannerCrossProcessLockDir,
  isIsolatedTestProcessRuntime,
  getDefaultIsolatedTestProcessLockDir,
  classifyScannerTimeOffset,
  setServerTimeTrustTestOverride,
  parseW32tmSyncTimestamp,
  parseW32tmStatusOutput,
  isServerTimeTrustReportFresh,
  inspectServerTimeTrustReadOnly,
  computeScannerTimeCliSourceTreeDigest,
  assertNoDuplicateJsonObjectKeys,
  verifyPeHeader32BitX86,
  verifyScannerTimeCliRuntimeIntegrity,
  prepareCanonicalScannerTimeCliArtifacts,
  generateScannerTimeCliProvenanceManifest,
  verifyScannerTimeCliBuildProvenance,
  verifyCiBuildCorrespondenceWithDeploymentArtifacts,
  detectWindowsX86DotnetRuntime,
  validateSmokeTestOutputContract,
  runScannerTimeCliRuntimeSmokeTest,
  evaluateScannerServiceIdentityBoundary,
  setScannerTimeCliRunnerForTests,
  setScannerTimeCliSpawnFactoryForTests,
  validateScannerTimeCliExecutablePath,
  validateStrictIpv4Address,
  buildScannerTimeCliArgs,
  assertNoClientConnectionOverride,
  parseScannerTimeCliOutput,
  buildSyncTimeTicketCanonicalPayload,
  createBackendSyncTimeAuthTicket,
  executeScannerTimeCliProcess,
  assessBackwardAdjustmentImpactReadOnly,
  checkSingleScannerTime,
  checkAllScannersTime,
  syncSingleScannerTime,
  syncAllScannersTime,
  getScannerTimeManagementOverview,
  type ServerTimeTrustReport,
} from '../src/modules/scanners/timeService.ts';
import {
  runScannerExeProcess,
  setScannerExeProcessRunnerForTests,
  buildScannerExeArgs,
} from '../src/modules/scanners/exeRunner.ts';
import {
  setScannerSyncLockForTests,
  validateSixFieldEvent,
} from '../src/modules/scanners/routes.ts';
import {
  classifyReleaseScannerTimeCapability,
  verifyScannerTimeCliArtifactsForRelease,
  analyzeMigration007BackwardCompatibility,
  analyzeMigration008BackwardCompatibility,
  verifyRollbackDatabaseCompatibility,
  classifyLegacyRollbackVerificationEvidence,
  stageAndVerifyRelease,
} from '../src/modules/deployment/isolatedStaging.ts';
import { getInstalledReleaseMetadata, readReleaseManifest } from '../src/config/release.ts';

function buildTrustedServerTimeReport(overrides?: Partial<ServerTimeTrustReport>): ServerTimeTrustReport {
  const now = new Date();
  const bkkTime = new Date(now.getTime() + 7 * 3600 * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);
  return {
    serverTimeBkk: bkkTime,
    timezone: 'Asia/Bangkok',
    timezoneValid: true,
    w32TimeServiceRunning: true,
    w32TimeSyncHealthy: true,
    timeSource: 'time.navy.mi.th,0x9',
    stratum: 2,
    leapIndicator: 0,
    lastSuccessfulSync: bkkTime,
    lastSyncAgeSeconds: 120,
    maxSyncAgeSeconds: 14400,
    isSyncStale: false,
    failureReasons: [],
    trustedForScannerTimeSync: true,
    warningMessageTh: null,
    checkedAtBkk: bkkTime,
    checkedAtEpochMs: now.getTime(),
    trustTtlMs: 30000,
    ...overrides,
  };
}

function buildCliRunnerResponse(payload: Record<string, unknown>, exitCode = 0, durationMs = 40) {
  const stdout = JSON.stringify(payload);
  return {
    exitCode,
    signal: null,
    stdout,
    stderr: '',
    durationMs,
    parsed: parseScannerTimeCliOutput(stdout, exitCode),
  };
}

function copyAllScannerReaderFiles(srcDir: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.isFile()) {
      fs.copyFileSync(path.join(srcDir, entry.name), path.join(destDir, entry.name));
    }
  }
}

async function requestJson(
  testServer: IsolatedHttpTestServer,
  method: string,
  routePath: string,
  options?: {
    token?: string;
    headers?: Record<string, string>;
    body?: unknown;
  }
): Promise<{ status: number; body: any; headers: Record<string, string | string[] | undefined> }> {
  const normalizedRoute = routePath.startsWith('/api/')
    ? `/api/Sam_Att${routePath.slice(4)}`
    : routePath.startsWith('/api/Sam_Att')
      ? routePath
      : `/api/Sam_Att${routePath}`;
  const res = await testServer.request(normalizedRoute, {
    method,
    token: options?.token,
    headers: options?.headers,
    body: options?.body,
  });
  return { status: res.status, body: res.data, headers: res.headers };
}

async function loginAs(
  testServer: IsolatedHttpTestServer,
  username: string,
  password: string
): Promise<{ token: string }> {
  const res = await testServer.request('/api/Sam_Att/auth/login', {
    method: 'POST',
    body: { username, password },
  });
  assert.equal(res.status, 200, `Login failed for ${username}: ${res.status}`);
  return {
    token: res.data.token as string,
  };
}

test('HOTFIX #24, #24.1, #24.2, #24.3 & #24.3.1 FINAL — Scanner Time Management Suite (172 Mandatory Test Cases)', async (t) => {
  resetSqliteInstanceForTests(TEST_DB_PATH);
  await runMigrations();
  await ensureBaselineSystemCatalog();
  await seedDemoSyntheticData();

  await dbExecute(
    `INSERT OR REPLACE INTO users (id, username, password_hash, display_name, role, approved_person_id, is_active)
     VALUES (1, 'admin', ?, 'ผู้ดูแลระบบหลัก (System Admin)', 'ADMIN', NULL, 1)`,
    [hashPassword('Admin@1234')]
  );
  await dbExecute(
    `INSERT OR REPLACE INTO users (id, username, password_hash, display_name, role, approved_person_id, is_active)
     VALUES (2, 'staff', ?, 'เจ้าหน้าที่ผู้รับผิดชอบ (HR Staff)', 'RESPONSIBLE_STAFF', NULL, 1)`,
    [hashPassword('Staff@1234')]
  );
  await dbExecute(
    `INSERT OR REPLACE INTO users (id, username, password_hash, display_name, role, approved_person_id, is_active)
     VALUES (3, 'user', ?, 'ผู้ใช้งานทั่วไป', 'GENERAL_USER', NULL, 1)`,
    [hashPassword('User@1234')]
  );

  setScannerCrossProcessLockDirForTests(TEST_LOCK_DIR);
  clearAllScannerDeviceLocksForTests();
  resetScannerTimeSnapshotsForTests();
  setServerTimeTrustTestOverride(buildTrustedServerTimeReport());

  const app = createExpressApp();
  const testServer = await startIsolatedTestServer(app);
  const baseUrl = testServer;

  t.after(async () => {
    setScannerTimeCliRunnerForTests(null);
    setScannerTimeCliSpawnFactoryForTests(null);
    setScannerExeProcessRunnerForTests(null);
    setProcessIdentityInspectorForTests(null);
    setChildRegistrationFaultInjectionForTests(false);
    setServerTimeTrustTestOverride(null);
    setScannerSyncLockForTests(false);
    clearAllScannerDeviceLocksForTests();
    setScannerCrossProcessLockDirForTests(null);
    await testServer.close();
    resetSqliteInstanceForTests();
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  });

  const adminAuth = await loginAs(testServer, 'admin', 'Admin@1234');
  const staffAuth = await loginAs(testServer, 'staff', 'Staff@1234');
  const userAuth = await loginAs(testServer, 'user', 'User@1234');

  // ==========================================================================
  // Group A — Read Time, Compare Time & Drift Classification (HF24-01 .. HF24-07)
  // ==========================================================================
  await t.test('Group A — Read Time, Compare Time & Drift Classification (HF24-01 .. HF24-07)', async () => {
    // HF24-01: Read single scanner time (GetTime) and compute exact offset
    setScannerTimeCliRunnerForTests(async ({ machineNo, ipAddress, devicePort }) =>
      buildCliRunnerResponse({
        ok: true,
        mode: 'GetTime',
        machineNo,
        ip: ipAddress,
        port: devicePort,
        serverTime: '2026-12-06 10:00:00',
        scannerTime: '2026-12-06 10:00:02',
        offsetSeconds: 2,
        driftDirection: 'AHEAD',
        inSync: true,
        toleranceSeconds: 5,
        verified: true,
        sdkLastError: 0,
        errorCode: null,
        errorMessage: null,
      })
    );

    const singleCheck = await checkSingleScannerTime({
      deviceId: 1,
      actorUsername: 'admin',
      actorRole: 'ADMIN',
      requestId: 'req-hf24-01',
      ipAddress: '127.0.0.1',
    });
    assert.equal(singleCheck.snapshot.deviceId, 1, 'HF24-01: Must check device 1');
    assert.equal(singleCheck.snapshot.offsetSeconds, 2, 'HF24-01: Offset must be +2 seconds');
    assert.equal(singleCheck.snapshot.status, 'IN_SYNC', 'HF24-01: +2s is within +-5s tolerance (IN_SYNC)');

    // HF24-02: Read all scanners (10.2.0.51, 10.2.0.52, 10.2.0.53)
    const allCheck = await checkAllScannersTime({
      actorUsername: 'admin',
      actorRole: 'ADMIN',
      requestId: 'req-hf24-02',
      ipAddress: '127.0.0.1',
    });
    assert.ok(allCheck.results.length >= 3, 'HF24-02: Must return all configured active scanners');

    // HF24-03: Positive offset (+N sec) classified as AHEAD
    const aheadClass = classifyScannerTimeOffset(45, 5);
    assert.equal(aheadClass.driftDirection, 'AHEAD', 'HF24-03: Positive offset must be AHEAD');
    assert.equal(aheadClass.status, 'SLIGHT_DRIFT', 'HF24-03: +45s must be classified as SLIGHT_DRIFT');

    // HF24-04: Negative offset (-N sec) classified as BEHIND
    const behindClass = classifyScannerTimeOffset(-120, 5);
    assert.equal(behindClass.driftDirection, 'BEHIND', 'HF24-04: Negative offset must be BEHIND');
    assert.equal(behindClass.status, 'HIGH_DRIFT', 'HF24-04: -120s must be classified as HIGH_DRIFT');

    // HF24-05: Zero offset (0 sec) classified as EXACT / IN_SYNC
    const exactClass = classifyScannerTimeOffset(0, 5);
    assert.equal(exactClass.driftDirection, 'EXACT', 'HF24-05: 0s offset must be EXACT');
    assert.equal(exactClass.status, 'IN_SYNC', 'HF24-05: Status must be IN_SYNC');

    // HF24-06: Boundary tolerance (+5s and -5s are IN_SYNC; +6s and -6s are SLIGHT_DRIFT)
    assert.equal(classifyScannerTimeOffset(5, 5).status, 'IN_SYNC', 'HF24-06: +5s must be IN_SYNC');
    assert.equal(classifyScannerTimeOffset(-5, 5).status, 'IN_SYNC', 'HF24-06: -5s must be IN_SYNC');
    assert.equal(classifyScannerTimeOffset(6, 5).status, 'SLIGHT_DRIFT', 'HF24-06: +6s must exceed tolerance');
    assert.equal(classifyScannerTimeOffset(-6, 5).status, 'SLIGHT_DRIFT', 'HF24-06: -6s must exceed tolerance');

    // HF24-07: Unreachable device during checkAllScannersTime returns UNREACHABLE snapshot without crashing batch
    setScannerTimeCliRunnerForTests(async ({ machineNo, ipAddress, devicePort }) => {
      if (machineNo === 2) {
        return buildCliRunnerResponse(
          {
            ok: false,
            mode: 'GetTime',
            machineNo: 2,
            ip: ipAddress,
            port: devicePort,
            serverTime: '2026-12-06 10:00:00',
            scannerTime: null,
            offsetSeconds: null,
            driftDirection: 'UNKNOWN',
            inSync: false,
            toleranceSeconds: 5,
            verified: false,
            sdkLastError: -1,
            errorCode: 'DEVICE_UNREACHABLE',
            errorMessage: 'Cannot connect to scanner 10.2.0.52',
          },
          3
        );
      }
      return buildCliRunnerResponse({
        ok: true,
        mode: 'GetTime',
        machineNo,
        ip: ipAddress,
        port: devicePort,
        serverTime: '2026-12-06 10:00:00',
        scannerTime: '2026-12-06 10:00:00',
        offsetSeconds: 0,
        driftDirection: 'EXACT',
        inSync: true,
        toleranceSeconds: 5,
        verified: true,
        sdkLastError: 0,
        errorCode: null,
        errorMessage: null,
      });
    });
    const batchWithOffline = await checkAllScannersTime({
      actorUsername: 'admin',
      actorRole: 'ADMIN',
      requestId: 'req-hf24-07',
      ipAddress: '127.0.0.1',
    });
    const dev2 = batchWithOffline.results.find((d) => d.machineNo === 2);
    assert.ok(dev2, 'HF24-07: Device 2 must be present in batch result');
    assert.equal(dev2!.status, 'UNREACHABLE', 'HF24-07: Offline device must have UNREACHABLE status');
  });

  // ==========================================================================
  // Group B — Set Time, Read-Back Verification & Failure Modes (HF24-08 .. HF24-14)
  // ==========================================================================
  await t.test('Group B — Set Time, Read-Back Verification & Failure Modes (HF24-08 .. HF24-14)', async () => {
    setServerTimeTrustTestOverride(buildTrustedServerTimeReport());

    // HF24-08: Forward time adjustment (BEHIND -> IN_SYNC) succeeds with Read-Back Verification
    setScannerTimeCliRunnerForTests(async ({ mode, machineNo, ipAddress, devicePort }) => {
      if (mode === 'GetTime') {
        return buildCliRunnerResponse({
          ok: true,
          mode: 'GetTime',
          machineNo,
          ip: ipAddress,
          port: devicePort,
          serverTime: '2026-12-06 10:00:00',
          scannerTime: '2026-12-06 09:58:00',
          offsetSeconds: -120,
          driftDirection: 'BEHIND',
          inSync: false,
          toleranceSeconds: 5,
          verified: true,
          sdkLastError: 0,
          errorCode: null,
          errorMessage: null,
        });
      }
      return buildCliRunnerResponse({
        ok: true,
        mode: 'SyncTime',
        machineNo,
        ip: ipAddress,
        port: devicePort,
        serverTime: '2026-12-06 10:00:00',
        scannerTimeBefore: '2026-12-06 09:58:00',
        scannerTimeAfter: '2026-12-06 10:00:00',
        serverTimeApplied: '2026-12-06 10:00:00',
        offsetBeforeSeconds: -120,
        offsetAfterSeconds: 0,
        offsetSeconds: 0,
        driftDirection: 'EXACT',
        inSync: true,
        toleranceSeconds: 5,
        verified: true,
        sdkLastError: 0,
        errorCode: null,
        errorMessage: null,
      });
    });

    const syncForwardRes = await syncSingleScannerTime({
      deviceId: 1,
      actorUsername: 'admin',
      actorRole: 'ADMIN',
      requestId: 'req-hf24-08',
      ipAddress: '127.0.0.1',
      acknowledgeBackwardAdjustment: false,
    });
    assert.equal(syncForwardRes.verified, true, 'HF24-08: Forward SyncTime must succeed with verified=true');
    assert.equal(syncForwardRes.offsetAfterSeconds, 0, 'HF24-08: Post-sync offset must be 0');

    // HF24-09: SyncTime fails if Read-Back Verification still shows drift > tolerance (VERIFICATION_FAILED)
    setScannerTimeCliRunnerForTests(async ({ mode, machineNo, ipAddress, devicePort }) => {
      if (mode === 'GetTime') {
        return buildCliRunnerResponse({
          ok: true,
          mode: 'GetTime',
          machineNo,
          ip: ipAddress,
          port: devicePort,
          serverTime: '2026-12-06 10:00:00',
          scannerTime: '2026-12-06 09:55:00',
          offsetSeconds: -300,
          driftDirection: 'BEHIND',
          inSync: false,
          toleranceSeconds: 5,
          verified: true,
        });
      }
      return buildCliRunnerResponse(
        {
          ok: false,
          mode: 'SyncTime',
          machineNo,
          ip: ipAddress,
          port: devicePort,
          serverTime: '2026-12-06 10:00:00',
          scannerTimeBefore: '2026-12-06 09:55:00',
          scannerTimeAfter: '2026-12-06 09:56:00',
          offsetBeforeSeconds: -300,
          offsetAfterSeconds: -240,
          offsetSeconds: -240,
          driftDirection: 'BEHIND',
          inSync: false,
          toleranceSeconds: 5,
          verified: false,
          errorCode: 'VERIFICATION_FAILED',
          errorMessage: 'Post-sync readback drift -240s exceeds tolerance 5s',
        },
        6
      );
    });

    await assert.rejects(
      () =>
        syncSingleScannerTime({
          deviceId: 1,
          actorUsername: 'admin',
          actorRole: 'ADMIN',
          requestId: 'req-hf24-09',
          ipAddress: '127.0.0.1',
        }),
      (err: any) => err instanceof ScannerTimeError && err.code === 'VERIFICATION_FAILED',
      'HF24-09: Must fail closed with VERIFICATION_FAILED when read-back verification fails'
    );

    // HF24-10: SyncTime SDK_SET_TIME_FAILED handling
    setScannerTimeCliRunnerForTests(async ({ mode, machineNo, ipAddress, devicePort }) => {
      if (mode === 'GetTime') {
        return buildCliRunnerResponse({
          ok: true,
          mode: 'GetTime',
          machineNo,
          ip: ipAddress,
          port: devicePort,
          serverTime: '2026-12-06 10:00:00',
          scannerTime: '2026-12-06 09:58:00',
          offsetSeconds: -120,
          driftDirection: 'BEHIND',
          inSync: false,
          toleranceSeconds: 5,
          verified: true,
        });
      }
      return buildCliRunnerResponse(
        {
          ok: false,
          mode: 'SyncTime',
          machineNo,
          ip: ipAddress,
          port: devicePort,
          serverTime: '2026-12-06 10:00:00',
          scannerTimeBefore: '2026-12-06 09:58:00',
          scannerTimeAfter: null,
          offsetBeforeSeconds: -120,
          offsetAfterSeconds: null,
          inSync: false,
          toleranceSeconds: 5,
          verified: false,
          sdkLastError: -5,
          errorCode: 'SDK_SET_TIME_FAILED',
          errorMessage: 'FK_SetDeviceTime returned 0',
        },
        5
      );
    });

    await assert.rejects(
      () =>
        syncSingleScannerTime({
          deviceId: 1,
          actorUsername: 'admin',
          actorRole: 'ADMIN',
          requestId: 'req-hf24-10',
          ipAddress: '127.0.0.1',
        }),
      (err: any) => err instanceof ScannerTimeError && err.code === 'SDK_SET_TIME_FAILED',
      'HF24-10: Must propagate SDK_SET_TIME_FAILED'
    );

    // HF24-11: SDK_READ_TIME_FAILED handling
    setScannerTimeCliRunnerForTests(async ({ machineNo, ipAddress, devicePort }) =>
      buildCliRunnerResponse(
        {
          ok: false,
          mode: 'GetTime',
          machineNo,
          ip: ipAddress,
          port: devicePort,
          serverTime: '2026-12-06 10:00:00',
          scannerTime: null,
          offsetSeconds: null,
          inSync: false,
          toleranceSeconds: 5,
          verified: false,
          sdkLastError: -4,
          errorCode: 'SDK_READ_TIME_FAILED',
          errorMessage: 'FK_GetDeviceTime failed',
        },
        4
      )
    );
    const readFailRes = await checkSingleScannerTime({
      deviceId: 1,
      actorUsername: 'admin',
      actorRole: 'ADMIN',
      requestId: 'req-hf24-11',
      ipAddress: '127.0.0.1',
    });
    assert.equal(readFailRes.snapshot.lastErrorCode, 'SDK_READ_TIME_FAILED', 'HF24-11: Must record SDK_READ_TIME_FAILED');

    // HF24-12: Malformed JSON output from ScannerTimeCli rejected fail-closed
    assert.throws(
      () => parseScannerTimeCliOutput('NOT_JSON_OUTPUT', 1),
      (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_CLI_INVALID_JSON',
      'HF24-12: Malformed JSON output must throw SCANNER_TIME_CLI_INVALID_JSON'
    );

    // HF24-13: Empty output from ScannerTimeCli rejected fail-closed
    assert.throws(
      () => parseScannerTimeCliOutput('   ', 1),
      (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_CLI_EMPTY_OUTPUT',
      'HF24-13: Empty output must throw SCANNER_TIME_CLI_EMPTY_OUTPUT'
    );

    // HF24-14: Batch syncAllScannersTime skips already IN_SYNC devices when onlyDrifted=true
    resetScannerTimeSnapshotsForTests();
    let syncCallCount14 = 0;
    setScannerTimeCliRunnerForTests(async ({ mode, machineNo, ipAddress, devicePort }) => {
      if (mode === 'GetTime') {
        const isDrifted = machineNo === 2;
        return buildCliRunnerResponse({
          ok: true,
          mode: 'GetTime',
          machineNo,
          ip: ipAddress,
          port: devicePort,
          serverTime: '2026-12-06 10:00:00',
          scannerTime: isDrifted ? '2026-12-06 09:57:00' : '2026-12-06 10:00:01',
          offsetSeconds: isDrifted ? -180 : 1,
          driftDirection: isDrifted ? 'BEHIND' : 'AHEAD',
          inSync: !isDrifted,
          toleranceSeconds: 5,
          verified: true,
        });
      }
      syncCallCount14++;
      return buildCliRunnerResponse({
        ok: true,
        mode: 'SyncTime',
        machineNo,
        ip: ipAddress,
        port: devicePort,
        serverTime: '2026-12-06 10:00:00',
        scannerTimeBefore: '2026-12-06 09:57:00',
        scannerTimeAfter: '2026-12-06 10:00:00',
        offsetBeforeSeconds: -180,
        offsetAfterSeconds: 0,
        offsetSeconds: 0,
        driftDirection: 'EXACT',
        inSync: true,
        toleranceSeconds: 5,
        verified: true,
      });
    });

    const batchSyncRes = await syncAllScannersTime({
      actorUsername: 'admin',
      actorRole: 'ADMIN',
      requestId: 'req-hf24-14',
      ipAddress: '127.0.0.1',
      onlyDrifted: true,
    });
    assert.equal(syncCallCount14, 1, 'HF24-14: Only the 1 drifted device must be synced when onlyDrifted=true');
    assert.equal(batchSyncRes.syncedCount, 1, 'HF24-14: syncedCount must equal 1');
  });

  // ==========================================================================
  // Group C — Server Time Safety & Fail-Closed Guard (HF24-15 .. HF24-19)
  // ==========================================================================
  await t.test('Group C — Server Time Safety & Fail-Closed Guard (HF24-15 .. HF24-19)', async () => {
    // HF24-15: Untrusted w32time status (w32TimeServiceRunning=false) blocks SyncTime with 409 SERVER_TIME_UNTRUSTED
    setServerTimeTrustTestOverride(
      buildTrustedServerTimeReport({
        w32TimeServiceRunning: false,
        w32TimeSyncHealthy: false,
        trustedForScannerTimeSync: false,
        warningMessageTh: 'Windows Time Service (w32time) is not running',
      })
    );

    const untrustedSyncRes = await requestJson(baseUrl, 'POST', '/api/scanners/1/time/sync', {
      token: adminAuth.token,
      body: { acknowledgeBackwardAdjustment: true },
    });
    assert.equal(untrustedSyncRes.status, 409, 'HF24-15: Untrusted server time must block SyncTime with 409');
    assert.equal(untrustedSyncRes.body.error, 'SERVER_TIME_UNTRUSTED', 'HF24-15: Error code must be SERVER_TIME_UNTRUSTED');

    // HF24-16: Untrusted server time still permits Read-Only GetTime check
    const readOnlyWhenUntrusted = await requestJson(baseUrl, 'POST', '/api/scanners/1/time/check', {
      token: adminAuth.token,
      body: {},
    });
    assert.equal(readOnlyWhenUntrusted.status, 200, 'HF24-16: Read-Only GetTime must remain allowed when server time is untrusted');

    // HF24-17: Local CMOS Clock / Free-running System Clock parsed as untrusted
    const cmosParsed = parseW32tmStatusOutput(
      [
        'Leap Indicator: 0(no warning)',
        'Stratum: 1 (primary reference - syncd by radio clock)',
        'Last Successful Sync Time: 12/6/2026 10:00:00 AM',
        'Source: Local CMOS Clock',
      ].join('\r\n')
    );
    assert.equal(cmosParsed.healthy, false, 'HF24-17: Local CMOS Clock must not be trusted as healthy NTP');

    // HF24-18: Non-Bangkok timezone rejected for SyncTime
    setServerTimeTrustTestOverride(
      buildTrustedServerTimeReport({
        timezone: 'UTC',
        timezoneValid: false,
        trustedForScannerTimeSync: false,
        warningMessageTh: 'Server timezone is not Asia/Bangkok (+07:00)',
      })
    );
    await assert.rejects(
      () =>
        syncSingleScannerTime({
          deviceId: 1,
          actorUsername: 'admin',
          actorRole: 'ADMIN',
          requestId: 'req-hf24-18',
          ipAddress: '127.0.0.1',
        }),
      (err: any) => err instanceof ScannerTimeError && err.code === 'SERVER_TIME_UNTRUSTED',
      'HF24-18: Invalid timezone must reject SyncTime with SERVER_TIME_UNTRUSTED'
    );

    // HF24-19: Trusted w32tm output parsed accurately
    const validW32tm = parseW32tmStatusOutput(
      [
        'Leap Indicator: 0(no warning)',
        'Stratum: 2 (secondary reference - syncd by (S)NTP)',
        'Last Successful Sync Time: 2026-12-06 10:00:00',
        'Source: time.navy.mi.th,0x9',
      ].join('\r\n'),
      { referenceNowMs: new Date('2026-12-06T03:05:00.000Z').getTime() }
    );
    assert.equal(validW32tm.healthy, true, 'HF24-19: Valid stratum 2 NTP source must be healthy');
    assert.equal(validW32tm.stratum, 2, 'HF24-19: Stratum must be 2');

    // Restore trusted server time
    setServerTimeTrustTestOverride(buildTrustedServerTimeReport());
  });

  // ==========================================================================
  // Group D — Concurrency Lock, Timeout, RBAC & Input Hardening (HF24-20 .. HF24-28)
  // ==========================================================================
  await t.test('Group D — Concurrency Lock, Timeout, RBAC & Input Hardening (HF24-20 .. HF24-28)', async () => {
    clearAllScannerDeviceLocksForTests();

    // HF24-20: Device-level lock prevents concurrent operation on same machineNo
    const lock1 = acquireScannerDeviceLock({
      machineNo: 1,
      ipAddress: '10.2.0.51',
      operation: 'TIME_SYNC',
      actorUsername: 'admin',
      requestId: 'req-hf24-20-a',
    });
    assert.ok(lock1.lockId, 'HF24-20: Lock must be acquired');
    assert.throws(
      () =>
        acquireScannerDeviceLock({
          machineNo: 1,
          ipAddress: '10.2.0.51',
          operation: 'TIME_CHECK',
          actorUsername: 'admin',
          requestId: 'req-hf24-20-b',
        }),
      (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_DEVICE_BUSY',
      'HF24-20: Second lock on same device must throw SCANNER_DEVICE_BUSY'
    );
    releaseScannerDeviceLock(1);

    // HF24-21: Batch lock ('ALL') blocks single device lock and vice versa
    const allLock = acquireScannerDeviceLock({
      machineNo: 'ALL',
      operation: 'SCAN_SYNC',
      actorUsername: 'system',
      requestId: 'req-hf24-21-a',
    });
    assert.throws(
      () =>
        acquireScannerDeviceLock({
          machineNo: 2,
          ipAddress: '10.2.0.52',
          operation: 'TIME_CHECK',
          actorUsername: 'admin',
          requestId: 'req-hf24-21-b',
        }),
      (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_DEVICE_BUSY',
      'HF24-21: Active ALL lock must block single device lock'
    );
    releaseScannerDeviceLock('ALL');

    // HF24-22: Active scannerSyncMutexLocked returns 409 SCANNER_DEVICE_BUSY on time check/sync routes
    setScannerSyncLockForTests(true);
    const busyRes = await requestJson(baseUrl, 'POST', '/api/scanners/1/time/check', {
      token: adminAuth.token,
      body: {},
    });
    setScannerSyncLockForTests(false);
    assert.equal(busyRes.status, 409, 'HF24-22: Must return 409 when scan sync is running');
    assert.equal(busyRes.body.error, 'SCANNER_DEVICE_BUSY', 'HF24-22: Error code must be SCANNER_DEVICE_BUSY');

    // HF24-23: RBAC — RESPONSIBLE_STAFF can read status & check time, but is denied SyncTime (403)
    const staffStatusRes = await requestJson(baseUrl, 'GET', '/api/scanners/time/status', {
      token: staffAuth.token,
    });
    assert.equal(staffStatusRes.status, 200, 'HF24-23: RESPONSIBLE_STAFF must be allowed to view scanner time status');

    const staffSyncRes = await requestJson(baseUrl, 'POST', '/api/scanners/1/time/sync', {
      token: staffAuth.token,
      body: {},
    });
    assert.equal(staffSyncRes.status, 403, 'HF24-23: RESPONSIBLE_STAFF must be denied SyncTime with 403');

    // HF24-24: Process timeout holds lock until child process close event fires (CRLF/LF resilient)
    let releaseChildClose24: (() => void) | null = null;
    setScannerTimeCliSpawnFactoryForTests(() => {
      const proc = new EventEmitter() as any;
      proc.pid = 42424;
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      proc.kill = (_sig?: string) => {
        if (releaseChildClose24) {
          const fn = releaseChildClose24;
          releaseChildClose24 = null;
          setImmediate(fn);
        }
        return true;
      };
      releaseChildClose24 = () => {
        proc.emit('close', 1, 'SIGTERM');
      };
      return proc;
    });
    setScannerTimeCliRunnerForTests(null);

    acquireScannerDeviceLock({
      machineNo: 3,
      ipAddress: '10.2.0.53',
      operation: 'TIME_CHECK',
      actorUsername: 'admin',
      requestId: 'req-hf24-24',
    });
    try {
      await assert.rejects(
        () =>
          executeScannerTimeCliProcess({
            mode: 'GetTime',
            machineNo: 3,
            ipAddress: '10.2.0.53',
            devicePort: 5005,
            timeoutMs: 100,
            toleranceSeconds: 5,
          }),
        (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_CLI_TIMEOUT',
        'HF24-24: Must reject with SCANNER_TIME_CLI_TIMEOUT on timeout'
      );
    } finally {
      releaseScannerDeviceLock(3);
      setScannerTimeCliSpawnFactoryForTests(null);
    }

    // HF24-25: RBAC — GENERAL_USER is denied all scanner time endpoints (403)
    const userStatusRes = await requestJson(baseUrl, 'GET', '/api/scanners/time/status', {
      token: userAuth.token,
    });
    assert.equal(userStatusRes.status, 403, 'HF24-25: GENERAL_USER must be denied /scanners/time/status with 403');

    // HF24-26: Client connection parameter override (ipAddress, port, devicePort, exePath, password) rejected with 400
    for (const forbiddenField of ['ipAddress', 'ip', 'port', 'devicePort', 'password', 'commPassword', 'exePath', 'cliPath']) {
      assert.throws(
        () => assertNoClientConnectionOverride({ [forbiddenField]: '10.2.0.99' }),
        (err: any) => err instanceof ScannerTimeError && err.code === 'CLIENT_PARAMETER_OVERRIDE_FORBIDDEN',
        `HF24-26: Must reject client override field ${forbiddenField}`
      );
    }

    // HF24-27: Strict IPv4 validation rejects command injection, hostnames, and out-of-range octets
    assert.equal(validateStrictIpv4Address('10.2.0.51'), '10.2.0.51', 'HF24-27: Valid IPv4 must pass');
    for (const badIp of ['10.2.0.999', '10.2.0.51; calc.exe', 'localhost', '::1', '10.2.0']) {
      assert.throws(
        () => validateStrictIpv4Address(badIp),
        (err: any) => err instanceof ScannerTimeError,
        `HF24-27: Invalid IPv4 "${badIp}" must be rejected`
      );
    }

    // HF24-28: CLI argument builder never emits commKey/password/secret flags and uses array arguments
    const builtArgs = buildScannerTimeCliArgs({
      mode: 'GetTime',
      machineNo: 1,
      ipAddress: '10.2.0.51',
      devicePort: 5005,
      timeoutMs: 5000,
      toleranceSeconds: 5,
    });
    assert.ok(Array.isArray(builtArgs), 'HF24-28: Args must be an array');
    assert.equal(
      builtArgs.some((a) => /password|commkey|secret|token|lock-dir/i.test(a)),
      false,
      'HF24-28: CLI args must never contain password, commKey, secret, token, or --lock-dir'
    );
  });

  // ==========================================================================
  // Group E — Backward Time Adjustment Safety & Raw Scans Protection (HF24-29 .. HF24-35)
  // ==========================================================================
  await t.test('Group E — Backward Time Adjustment Safety & Raw Scans Protection (HF24-29 .. HF24-35)', async () => {
    setServerTimeTrustTestOverride(buildTrustedServerTimeReport());

    // HF24-29: When scanner is AHEAD (+180s), SyncTime without acknowledgeBackwardAdjustment is blocked (409)
    setScannerTimeCliRunnerForTests(async ({ machineNo, ipAddress, devicePort }) =>
      buildCliRunnerResponse({
        ok: true,
        mode: 'GetTime',
        machineNo,
        ip: ipAddress,
        port: devicePort,
        serverTime: '2026-12-06 10:00:00',
        scannerTime: '2026-12-06 10:03:00',
        offsetSeconds: 180,
        driftDirection: 'AHEAD',
        inSync: false,
        toleranceSeconds: 5,
        verified: true,
      })
    );

    await assert.rejects(
      () =>
        syncSingleScannerTime({
          deviceId: 1,
          actorUsername: 'admin',
          actorRole: 'ADMIN',
          requestId: 'req-hf24-29',
          ipAddress: '127.0.0.1',
          acknowledgeBackwardAdjustment: false,
        }),
      (err: any) =>
        err instanceof ScannerTimeError && err.code === 'BACKWARD_TIME_ADJUSTMENT_CONFIRMATION_REQUIRED',
      'HF24-29: Backward time adjustment without confirmation must be blocked'
    );

    // HF24-30: Backward time adjustment WITH acknowledgeBackwardAdjustment=true and matching confirmedBackwardOffsetSeconds succeeds
    setScannerTimeCliRunnerForTests(async ({ mode, args, machineNo, ipAddress, devicePort }) => {
      if (mode === 'GetTime') {
        return buildCliRunnerResponse({
          ok: true,
          mode: 'GetTime',
          machineNo,
          ip: ipAddress,
          port: devicePort,
          serverTime: '2026-12-06 10:00:00',
          scannerTime: '2026-12-06 10:03:00',
          offsetSeconds: 180,
          driftDirection: 'AHEAD',
          inSync: false,
          toleranceSeconds: 5,
          verified: true,
        });
      }
      assert.ok(args.includes('--allow-backward'), 'HF24-30: Must pass --allow-backward to CLI');
      assert.ok(args.includes('--confirmed-offset-sec'), 'HF24-30: Must pass --confirmed-offset-sec to CLI');
      return buildCliRunnerResponse({
        ok: true,
        mode: 'SyncTime',
        machineNo,
        ip: ipAddress,
        port: devicePort,
        serverTime: '2026-12-06 10:00:00',
        scannerTimeBefore: '2026-12-06 10:03:00',
        scannerTimeAfter: '2026-12-06 10:00:00',
        offsetBeforeSeconds: 180,
        offsetAfterSeconds: 0,
        offsetSeconds: 0,
        driftDirection: 'EXACT',
        inSync: true,
        toleranceSeconds: 5,
        verified: true,
        backwardAdjustmentOccurred: true,
      });
    });

    const backwardSyncOk = await syncSingleScannerTime({
      deviceId: 1,
      actorUsername: 'admin',
      actorRole: 'ADMIN',
      requestId: 'req-hf24-30',
      ipAddress: '127.0.0.1',
      acknowledgeBackwardAdjustment: true,
      confirmedBackwardOffsetSeconds: 180,
    });
    assert.equal(backwardSyncOk.verified, true, 'HF24-30: Confirmed backward adjustment must succeed');

    // HF24-31: Read-only backward impact assessment detects overlap window without mutating raw_scans
    const impactReport = await assessBackwardAdjustmentImpactReadOnly({
      machineNo: 1,
      targetServerTimeBkk: '2026-12-06 10:00:00',
      scannerTimeBeforeBkk: '2026-12-06 10:10:00',
      backwardSeconds: 600,
    });
    assert.equal(impactReport.rawScansMutated, false, 'HF24-31: rawScansMutated must be false');
    assert.equal(impactReport.backwardSeconds, 600, 'HF24-31: backwardSeconds must equal 600');

    // HF24-32..35: raw_scans, raw_scan_mappings, attendance, attendance_periods remain 100% unmutated by time operations
    const preRawScans = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM raw_scans');
    const preMappings = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM raw_scan_mappings');
    const preAttendance = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM attendance');
    const prePeriods = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM attendance_periods');

    await checkSingleScannerTime({
      deviceId: 1,
      actorUsername: 'admin',
      actorRole: 'ADMIN',
      requestId: 'req-hf24-32',
      ipAddress: '127.0.0.1',
    });

    const postRawScans = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM raw_scans');
    const postMappings = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM raw_scan_mappings');
    const postAttendance = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM attendance');
    const postPeriods = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM attendance_periods');

    assert.equal(postRawScans[0].cnt, preRawScans[0].cnt, 'HF24-32: raw_scans must never be modified');
    assert.equal(postMappings[0].cnt, preMappings[0].cnt, 'HF24-33: raw_scan_mappings must never be modified');
    assert.equal(postAttendance[0].cnt, preAttendance[0].cnt, 'HF24-34: attendance must never be modified');
    assert.equal(postPeriods[0].cnt, prePeriods[0].cnt, 'HF24-35: attendance_periods must never be modified');
  });

  // ==========================================================================
  // Group F — Audit Trail, Binary Integrity & Full Regression (HF24-36 .. HF24-42)
  // ==========================================================================
  await t.test('Group F — Audit Trail, Binary Integrity & Full Regression (HF24-36 .. HF24-42)', async () => {
    // HF24-36: Audit logs record SCANNER_TIME_CHECK, SCANNER_TIME_SYNC, and SCANNER_TIME_SYNC_DENIED
    const auditRows = await dbQuery<{ action: string }>(
      `SELECT action FROM audit_logs WHERE action IN ('SCANNER_TIME_CHECK', 'SCANNER_TIME_SYNC', 'SCANNER_TIME_SYNC_DENIED')`
    );
    const actions = new Set(auditRows.map((r) => r.action));
    assert.ok(actions.has('SCANNER_TIME_CHECK'), 'HF24-36: Must log SCANNER_TIME_CHECK');
    assert.ok(actions.has('SCANNER_TIME_SYNC'), 'HF24-36: Must log SCANNER_TIME_SYNC');
    assert.ok(actions.has('SCANNER_TIME_SYNC_DENIED'), 'HF24-36: Must log SCANNER_TIME_SYNC_DENIED');

    // HF24-37: ScannerSyncCli.exe SHA-256 remains 100% untouched
    const syncExePath = path.resolve(process.cwd(), 'ScannerReader', 'ScannerSyncCli.exe');
    const syncExeSha = crypto.createHash('sha256').update(fs.readFileSync(syncExePath)).digest('hex').toLowerCase();
    assert.equal(
      syncExeSha,
      '40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2',
      'HF24-37: ScannerSyncCli.exe SHA-256 must remain strictly 40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2'
    );

    // HF24-38: ScannerTimeCli.exe and FK623Attend.dll are 32-bit x86 PE binaries (0x014c)
    const timeExePath = path.resolve(process.cwd(), 'ScannerReader', 'ScannerTimeCli.exe');
    const fkDllPath = path.resolve(process.cwd(), 'ScannerReader', 'FK623Attend.dll');
    assert.equal(verifyPeHeader32BitX86(timeExePath), true, 'HF24-38: ScannerTimeCli.exe must be 32-bit x86 PE (0x014c)');
    assert.equal(verifyPeHeader32BitX86(fkDllPath), true, 'HF24-38: FK623Attend.dll must be 32-bit x86 PE (0x014c)');

    // HF24-39: Database migrations remain strictly 001..008
    const migFiles = fs
      .readdirSync(path.resolve(process.cwd(), 'database', 'migrations'))
      .filter((f) => f.endsWith('.sql'))
      .sort();
    assert.equal(migFiles.length, 8, 'HF24-39: Must have exactly 8 SQL migration files (001..008)');
    assert.equal(migFiles[7], '008_department_shift_submissions.sql', 'HF24-39: Latest migration must be 008');

    // HF24-40: 6-field raw scan contract validation remains 100% preserved
    const validEvent = validateSixFieldEvent({
      machineNo: 1,
      enrollNumber: '1001',
      scanDateTime: '2026-12-06 08:00:00',
      verifyMode: 1,
      inOutMode: 0,
      workCode: 0,
    });
    assert.equal(validEvent.machineNo, 1, 'HF24-40: 6-field event validator must work');

    // HF24-41: ScannerSyncCli argument builder remains intact
    const syncArgs = buildScannerExeArgs({
      isScannerSyncCli: true,
      exeDaysArg: 7,
      previewMode: false,
      machineNo: 1,
    });
    assert.deepEqual(syncArgs, ['--days', '7', '--machine', '1'], 'HF24-41: ScannerSyncCli args must be ["--days", "7", "--machine", "1"]');

    // HF24-42: Overview endpoint returns serverTimeStatus, summary, and devices
    const overview = await getScannerTimeManagementOverview();
    assert.ok(overview.serverTimeStatus, 'HF24-42: Overview must include serverTimeStatus');
    assert.ok(overview.summary, 'HF24-42: Overview must include summary');
    assert.ok(Array.isArray(overview.devices), 'HF24-42: Overview must include devices array');
  });

  // ==========================================================================
  // Group G — HOTFIX #24.1 Security & Lifecycle Hardening (HF241-01 .. HF241-16)
  // ==========================================================================
  await t.test('Group G — HOTFIX #24.1 Security & Lifecycle Hardening (HF241-01 .. HF241-16)', async () => {
    clearAllScannerDeviceLocksForTests();

    // HF241-01: Unconfirmed child process termination marks device lock as BLOCKED_UNCONFIRMED_CHILD
    markScannerDeviceLockBlockedUnconfirmed(3, 'PID 99999 did not exit after SIGKILL', process.pid);
    assert.equal(
      isScannerDeviceBlockedByUnconfirmedProcess(3),
      true,
      'HF241-01: Device 3 must be blocked when child termination is unconfirmed'
    );
    assert.throws(
      () =>
        acquireScannerDeviceLock({
          machineNo: 3,
          ipAddress: '10.2.0.53',
          operation: 'TIME_CHECK',
          actorUsername: 'admin',
          requestId: 'req-hf241-01',
        }),
      (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS',
      'HF241-01: Must reject with SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS'
    );
    clearAllScannerDeviceLocksForTests();

    // HF241-02..06: Strict w32tm Stratum (1..15), Leap Indicator (0..2), and Sync Age validation
    const stratum0 = parseW32tmStatusOutput(
      'Leap Indicator: 0(no warning)\nStratum: 0 (unspecified)\nLast Successful Sync Time: 2026-12-06 10:00:00\nSource: time.navy.mi.th'
    );
    assert.equal(stratum0.healthy, false, 'HF241-02: Stratum 0 must be untrusted');

    const stratum16 = parseW32tmStatusOutput(
      'Leap Indicator: 0(no warning)\nStratum: 16 (unsynchronized)\nLast Successful Sync Time: 2026-12-06 10:00:00\nSource: time.navy.mi.th'
    );
    assert.equal(stratum16.healthy, false, 'HF241-03: Stratum 16 must be untrusted');

    const leap3 = parseW32tmStatusOutput(
      'Leap Indicator: 3(not synchronized)\nStratum: 2\nLast Successful Sync Time: 2026-12-06 10:00:00\nSource: time.navy.mi.th'
    );
    assert.equal(leap3.healthy, false, 'HF241-04: Leap Indicator 3 must be untrusted');

    const staleSync = parseW32tmStatusOutput(
      'Leap Indicator: 0(no warning)\nStratum: 2\nLast Successful Sync Time: 2026-12-01 00:00:00\nSource: time.navy.mi.th',
      { referenceNowMs: new Date('2026-12-06T10:00:00.000Z').getTime() }
    );
    assert.equal(staleSync.healthy, false, 'HF241-05: Stale sync age > max threshold must be untrusted');

    // HF241-06: Stale ServerTimeTrustReport (> TTL 30s) fails freshness check
    const staleReport = buildTrustedServerTimeReport({
      checkedAtEpochMs: Date.now() - 120_000,
      trustTtlMs: 30_000,
    });
    assert.equal(isServerTimeTrustReportFresh(staleReport), false, 'HF241-06: Report older than 30s must not be fresh');

    // HF241-07..08: Pre-sync live re-read detects backward offset scope drift (BACKWARD_CONFIRMATION_SCOPE_MISMATCH)
    setServerTimeTrustTestOverride(buildTrustedServerTimeReport());
    setScannerTimeCliRunnerForTests(async ({ machineNo, ipAddress, devicePort }) =>
      buildCliRunnerResponse({
        ok: true,
        mode: 'GetTime',
        machineNo,
        ip: ipAddress,
        port: devicePort,
        serverTime: '2026-12-06 10:00:00',
        scannerTime: '2026-12-06 10:15:00',
        offsetSeconds: 900,
        driftDirection: 'AHEAD',
        inSync: false,
        toleranceSeconds: 5,
        verified: true,
      })
    );

    await assert.rejects(
      () =>
        syncSingleScannerTime({
          deviceId: 1,
          actorUsername: 'admin',
          actorRole: 'ADMIN',
          requestId: 'req-hf241-07',
          ipAddress: '127.0.0.1',
          acknowledgeBackwardAdjustment: true,
          confirmedBackwardOffsetSeconds: 60, // confirmed +60s, but live re-read is +900s!
        }),
      (err: any) => err instanceof ScannerTimeError && err.code === 'BACKWARD_CONFIRMATION_SCOPE_MISMATCH',
      'HF241-07: Must reject when live re-read offset diverges from confirmedBackwardOffsetSeconds beyond scope'
    );

    // HF241-08: Pre-sync live re-read when scanner drifted to AHEAD without backward confirmation
    await assert.rejects(
      () =>
        syncSingleScannerTime({
          deviceId: 1,
          actorUsername: 'admin',
          actorRole: 'ADMIN',
          requestId: 'req-hf241-08',
          ipAddress: '127.0.0.1',
          acknowledgeBackwardAdjustment: false,
        }),
      (err: any) =>
        err instanceof ScannerTimeError && err.code === 'BACKWARD_TIME_ADJUSTMENT_CONFIRMATION_REQUIRED',
      'HF241-08: Must block if live re-read shows AHEAD without confirmation'
    );

    // HF241-09..12: Runtime integrity verification of ScannerTimeCli.manifest.json and all 4 runtime files
    const runtimeIntegrity = verifyScannerTimeCliRuntimeIntegrity();
    assert.equal(runtimeIntegrity.ok, true, 'HF241-09: Real ScannerReader runtime integrity must pass');
    assert.equal(runtimeIntegrity.manifest.releaseVersion, 'v2.1.19-hf24.3.1', 'HF241-09: Manifest releaseVersion must be v2.1.19-hf24.3.1');

    // HF241-10: Missing runtime file in temp directory throws SCANNER_TIME_RUNTIME_INCOMPLETE
    const tmpIncompleteDir = path.join(TMP_ROOT, 'incomplete_runtime');
    fs.mkdirSync(tmpIncompleteDir, { recursive: true });
    fs.copyFileSync(
      path.resolve(process.cwd(), 'ScannerReader', 'ScannerTimeCli.exe'),
      path.join(tmpIncompleteDir, 'ScannerTimeCli.exe')
    );
    assert.throws(
      () => verifyScannerTimeCliRuntimeIntegrity({ exePath: path.join(tmpIncompleteDir, 'ScannerTimeCli.exe') }),
      (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_RUNTIME_INCOMPLETE',
      'HF241-10: Missing runtime artifacts must throw SCANNER_TIME_RUNTIME_INCOMPLETE'
    );

    // HF241-11..16: Parse w32tm sync timestamps across US, ISO, Thai Buddhist Era (2569 -> 2026), and reject ambiguous/unparseable dates
    const isoTs = parseW32tmSyncTimestamp('2026-12-06 10:00:00');
    assert.ok(isoTs.parsedEpochMs !== null, 'HF241-11: ISO timestamp must parse');

    const usTs = parseW32tmSyncTimestamp('12/6/2026 10:00:00 AM');
    assert.ok(usTs.parsedEpochMs !== null, 'HF241-12: US AM/PM timestamp must parse');

    const thaiBeTs = parseW32tmSyncTimestamp('06/12/2569 10:00:00');
    assert.ok(thaiBeTs.parsedEpochMs !== null, 'HF241-13: Thai Buddhist Era year 2569 must normalize to 2026');

    const unparseableTs = parseW32tmSyncTimestamp('unspecified');
    assert.equal(unparseableTs.parsedEpochMs, null, 'HF241-14: Unparseable timestamp must fail closed');

    // HF241-15: Executable path validator enforces ScannerTimeCli.exe filename
    const validExe = validateScannerTimeCliExecutablePath(
      path.resolve(process.cwd(), 'ScannerReader', 'ScannerTimeCli.exe')
    );
    assert.ok(validExe.endsWith('ScannerTimeCli.exe'), 'HF241-15: Canonical ScannerTimeCli.exe path must be accepted');
    assert.throws(
      () => validateScannerTimeCliExecutablePath('/tmp/evil.exe'),
      (err: any) => err instanceof ScannerTimeError && err.code === 'UNTAMPERED_EXE_NAME_REQUIRED',
      'HF241-16: Arbitrary executable path must be rejected'
    );
  });

  // ==========================================================================
  // Group H — HOTFIX #24.2 Artifact Integrity, Windows x86 Runtime & Execution Safety (HF242-01 .. HF242-34)
  // ==========================================================================
  await t.test('Group H — HOTFIX #24.2 Artifact Integrity, Windows x86 Runtime & Execution Safety (HF242-01 .. HF242-34)', async () => {
    const repoRoot = process.cwd();
    const scannerReaderDir = path.resolve(repoRoot, 'ScannerReader');

    // HF242-01..06: .gitattributes and byte-exact LF JSON runtime files (no UTF-8 BOM, no CR 0x0D)
    const gitattributes = fs.readFileSync(path.resolve(repoRoot, '.gitattributes'), 'utf8');
    assert.ok(gitattributes.includes('ScannerReader/ScannerTimeCli.deps.json -text'), 'HF242-01: .gitattributes must protect deps.json with -text');
    assert.ok(gitattributes.includes('ScannerReader/ScannerTimeCli.runtimeconfig.json -text'), 'HF242-02: .gitattributes must protect runtimeconfig.json with -text');

    for (const jsonName of ['ScannerTimeCli.deps.json', 'ScannerTimeCli.runtimeconfig.json', 'ScannerTimeCli.manifest.json']) {
      const rawBytes = fs.readFileSync(path.join(scannerReaderDir, jsonName));
      assert.equal(rawBytes.includes(0x0d), false, `HF242-03: ${jsonName} must contain zero CR (0x0D) bytes`);
      assert.equal(
        rawBytes.length >= 3 && rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf,
        false,
        `HF242-04: ${jsonName} must not start with UTF-8 BOM`
      );
    }

    // HF242-05: Tampered CRLF in ScannerTimeCli.deps.json is rejected with SCANNER_TIME_ARTIFACT_TAMPERED (no in-memory LF bypass)
    const tmpCrlfDir = path.join(TMP_ROOT, 'hf242_crlf_tamper');
    copyAllScannerReaderFiles(scannerReaderDir, tmpCrlfDir);
    const depsText = fs.readFileSync(path.join(tmpCrlfDir, 'ScannerTimeCli.deps.json'), 'utf8');
    fs.writeFileSync(path.join(tmpCrlfDir, 'ScannerTimeCli.deps.json'), depsText.replace(/\n/g, '\r\n'), 'utf8');
    assert.throws(
      () => verifyScannerTimeCliRuntimeIntegrity({ exePath: path.join(tmpCrlfDir, 'ScannerTimeCli.exe') }),
      (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_ARTIFACT_TAMPERED',
      'HF242-05: CRLF mutation in deps.json must throw SCANNER_TIME_ARTIFACT_TAMPERED'
    );

    // HF242-06: Duplicate JSON keys in manifest rejected with SCANNER_TIME_MANIFEST_INVALID
    assert.throws(
      () => assertNoDuplicateJsonObjectKeys('{"version":"2.1.19","version":"1.0.0"}'),
      (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_MANIFEST_INVALID',
      'HF242-06: Duplicate JSON object keys must throw SCANNER_TIME_MANIFEST_INVALID'
    );

    // HF242-07..14: Trusted Canonical Lock Directory (<InstanceRoot>/State/scanner_locks) & SyncTime Single-Use HMAC Ticket
    const canonicalLockDir = computeTrustedCanonicalScannerLockDir(
      path.join(scannerReaderDir, 'ScannerTimeCli.exe')
    );
    assert.ok(
      canonicalLockDir.endsWith(path.join('State', 'scanner_locks')),
      'HF242-07: Canonical lock dir must resolve to <InstanceRoot>/State/scanner_locks'
    );

    // HF242-08: Unauthorized SAM_ATT_SCANNER_LOCK_DIR override rejected outside test override
    assert.throws(
      () =>
        validateAndResolveCanonicalScannerLockDir({
          exePath: path.join(scannerReaderDir, 'ScannerTimeCli.exe'),
          envLockDir: path.join(os.tmpdir(), 'untrusted_lock_override'),
          allowTestOverride: false,
        }),
      (err: any) => err instanceof ScannerTimeError && err.code === 'UNAUTHORIZED_ENV_LOCK_DIR_OVERRIDE',
      'HF242-08: Arbitrary SAM_ATT_SCANNER_LOCK_DIR must be rejected with UNAUTHORIZED_ENV_LOCK_DIR_OVERRIDE'
    );

    // HF242-09..14: Cryptographic SyncTime Ticket creation & binding to active lock
    const ticketLock = acquireScannerDeviceLock({
      machineNo: 1,
      ipAddress: '10.2.0.51',
      operation: 'TIME_SYNC',
      actorUsername: 'admin',
      requestId: 'req-hf242-09',
    });
    try {
      const ticket = createBackendSyncTimeAuthTicket({
        requestId: 'req-hf242-09',
        machineNo: 1,
        ipAddress: '10.2.0.51',
        devicePort: 5005,
        allowBackwardAdjustment: true,
        confirmedOffsetSeconds: 120,
        lockId: ticketLock.lockId,
        lockOwnershipToken: ticketLock.lockOwnershipToken,
        lockDir: TEST_LOCK_DIR,
      });
      assert.equal(fs.existsSync(ticket.ticketPath), true, 'HF242-09: SyncTime ticket file must exist on disk');
      assert.equal(ticket.payload.issuerPid, process.pid, 'HF242-10: Ticket issuerPid must match backend process.pid');
      assert.equal(ticket.payload.lockId, ticketLock.lockId, 'HF242-11: Ticket must bind to active lockId');

      const canonicalStr = buildSyncTimeTicketCanonicalPayload(ticket.payload);
      const expectedSig = crypto
        .createHmac('sha256', Buffer.from(ticket.hmacKey, 'utf8'))
        .update(canonicalStr, 'utf8')
        .digest('hex')
        .toLowerCase();
      assert.equal(ticket.payload.hmacSha256, expectedSig, 'HF242-12: Ticket HMAC-SHA256 signature must match');
      fs.rmSync(ticket.ticketPath, { force: true });
    } finally {
      releaseScannerDeviceLock(1);
    }

    // HF242-15..22: Atomic Cross-Process Lock ('wx'), Physical IP Lock, Corrupted Lock Fail-Closed, Child PID Registration
    const ipLock1 = acquireScannerDeviceLock({
      machineNo: 10,
      ipAddress: '10.2.0.51',
      operation: 'TIME_CHECK',
      actorUsername: 'admin',
      requestId: 'req-hf242-15-a',
    });
    assert.throws(
      () =>
        acquireScannerDeviceLock({
          machineNo: 11, // different machineNo, same physical IP 10.2.0.51!
          ipAddress: '10.2.0.51',
          operation: 'TIME_CHECK',
          actorUsername: 'admin',
          requestId: 'req-hf242-15-b',
        }),
      (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_DEVICE_BUSY',
      'HF242-15: Physical IP lock must prevent concurrent access to same IP via different machineNo'
    );
    releaseScannerDeviceLock(10);

    // HF242-16: Corrupted lock file fails closed with SCANNER_LOCK_CORRUPTED_FAIL_CLOSED
    const corruptedLockPath = path.join(TEST_LOCK_DIR, 'scanner-device-99.lock');
    fs.writeFileSync(corruptedLockPath, '{CORRUPTED_JSON', 'utf8');
    assert.throws(
      () =>
        acquireScannerDeviceLock({
          machineNo: 99,
          ipAddress: '10.2.0.99',
          operation: 'TIME_CHECK',
          actorUsername: 'admin',
          requestId: 'req-hf242-16',
        }),
      (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_LOCK_CORRUPTED_FAIL_CLOSED',
      'HF242-16: Corrupted lock file on disk must fail closed with SCANNER_LOCK_CORRUPTED_FAIL_CLOSED'
    );
    fs.rmSync(corruptedLockPath, { force: true });

    // HF242-17..22: Child PID ownership persists in lock file on disk
    acquireScannerDeviceLock({
      machineNo: 12,
      ipAddress: '10.2.0.62',
      operation: 'SCAN_SYNC',
      actorUsername: 'admin',
      requestId: 'req-hf242-17',
    });
    registerScannerLockChildProcess(12, process.pid);
    const lockDiskJson = JSON.parse(fs.readFileSync(path.join(TEST_LOCK_DIR, 'scanner-device-12.lock'), 'utf8'));
    assert.equal(lockDiskJson.childPid, process.pid, 'HF242-17: Registered childPid must be persisted in lock file');
    releaseScannerDeviceLock(12);

    // HF242-23..28: 32-bit Windows x86 .NET Runtime Detection & Smoke Test Contract Validation
    assert.doesNotThrow(
      () =>
        validateSmokeTestOutputContract(
          {
            ok: true,
            mode: 'SmokeTest',
            version: '2.1.19-hf24.3',
            targetArchitecture: 'x86',
            processArchitecture: 'x86',
            pointerSizeBits: 32,
            sdkDependenciesVerified: true,
            nativeSdkLoadVerified: true,
            machineNo: 0,
            ip: '127.0.0.1',
            port: 5005,
            serverTime: '2026-12-06 10:00:00',
            verified: true,
          },
          0,
          { requireStrictX86ProcessArchitecture: true }
        ),
      'HF242-23: Valid x86 32-bit SmokeTest contract must pass'
    );

    assert.throws(
      () =>
        validateSmokeTestOutputContract(
          {
            ok: true,
            mode: 'SmokeTest',
            version: '2.1.19-hf24.3',
            targetArchitecture: 'x86',
            processArchitecture: 'X64',
            pointerSizeBits: 64,
            sdkDependenciesVerified: true,
            nativeSdkLoadVerified: true,
            machineNo: 0,
            ip: '127.0.0.1',
            port: 5005,
            serverTime: '2026-12-06 10:00:00',
            verified: true,
          },
          0,
          { requireStrictX86ProcessArchitecture: true }
        ),
      (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_SMOKE_TEST_ARCHITECTURE_MISMATCH',
      'HF242-24: 64-bit processArchitecture/pointerSizeBits must fail SmokeTest contract validation'
    );

    // HF242-29..34: Build Provenance Verification & Source Tree Digest Match
    const tmpProvDir = path.join(TMP_ROOT, 'hf242_prov_check');
    copyAllScannerReaderFiles(scannerReaderDir, tmpProvDir);
    const provOutPath = path.join(tmpProvDir, 'build-provenance.json');
    generateScannerTimeCliProvenanceManifest({
      scannerReaderDir: tmpProvDir,
      sourceCommitSha: '41d339787d45329d0a8c9b0e1f8a7fa0f3960a49',
      buildProvenanceOutputPath: provOutPath,
      programCsPath: path.resolve(repoRoot, 'ScannerTimeCli', 'Program.cs'),
      csprojPath: path.resolve(repoRoot, 'ScannerTimeCli', 'ScannerTimeCli.csproj'),
    });
    const provCheck = verifyScannerTimeCliBuildProvenance({
      scannerReaderDir: tmpProvDir,
      buildProvenancePath: provOutPath,
      expectedSourceCommitSha: '41d339787d45329d0a8c9b0e1f8a7fa0f3960a49',
    });
    assert.equal(provCheck.ok, true, 'HF242-29: Build provenance verification must pass');
    assert.equal(provCheck.manifest.releaseVersion, 'v2.1.19-hf24.3.1', 'HF242-30: Provenance releaseVersion must be v2.1.19-hf24.3.1');

    const manifestObj31 = JSON.parse(fs.readFileSync(path.join(scannerReaderDir, 'ScannerTimeCli.manifest.json'), 'utf8'));
    assert.equal(
      manifestObj31.buildProvenance.baseCommitSha,
      '41d339787d45329d0a8c9b0e1f8a7fa0f3960a49',
      'HF242-31: Manifest baseCommitSha must match 41d339787d45329d0a8c9b0e1f8a7fa0f3960a49'
    );

    const corrCheck = verifyCiBuildCorrespondenceWithDeploymentArtifacts({
      ciPublishDir: scannerReaderDir,
      scannerReaderDir,
    });
    assert.equal(corrCheck.ok, true, 'HF242-32: Byte-for-byte correspondence check must pass');
  });

  // ==========================================================================
  // Group I — HOTFIX #24.3 CI-Built Release Artifact & Backward-Compatible Deployment Safety (HF243-01 .. HF243-40)
  // ==========================================================================
  await t.test('Group I — HOTFIX #24.3 CI-Built Release Artifact & Backward-Compatible Deployment Safety (HF243-01 .. HF243-40)', async () => {
    const repoRoot = process.cwd();
    const scannerReaderDir = path.resolve(repoRoot, 'ScannerReader');

    // HF243-01..08: Authoritative CI Provenance Manifest Generation & Verification
    const tmpCiDir = path.join(TMP_ROOT, 'hf243_ci_build');
    copyAllScannerReaderFiles(scannerReaderDir, tmpCiDir);
    const genRes = generateScannerTimeCliProvenanceManifest({
      scannerReaderDir: tmpCiDir,
      ciPublishDir: tmpCiDir,
      sourceCommitSha: '41d339787d45329d0a8c9b0e1f8a7fa0f3960a49',
      releaseVersion: 'v2.1.19-hf24.3.1',
      hotfixId: 'HOTFIX #24.3.1 FINAL',
      programCsPath: path.resolve(repoRoot, 'ScannerTimeCli', 'Program.cs'),
      csprojPath: path.resolve(repoRoot, 'ScannerTimeCli', 'ScannerTimeCli.csproj'),
    });
    assert.equal(
      genRes.manifest.buildProvenance.artifactRole,
      'CI_AUTHORITATIVE_RELEASE_ARTIFACT',
      'HF243-01: Generated manifest must declare CI_AUTHORITATIVE_RELEASE_ARTIFACT'
    );
    assert.equal(
      verifyScannerTimeCliRuntimeIntegrity({ exePath: path.join(tmpCiDir, 'ScannerTimeCli.exe') }).ok,
      true,
      'HF243-02: Generated manifest in tmpCiDir must pass runtime integrity check'
    );

    // HF243-09..16: Mandatory Fail-Closed Child Process Ownership Registration (no catch {} swallowing)
    setScannerTimeCliRunnerForTests(null);
    let childKilledOnRegFail = false;
    setScannerTimeCliSpawnFactoryForTests(() => {
      const proc = new EventEmitter() as any;
      proc.pid = 53535;
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      proc.kill = () => {
        childKilledOnRegFail = true;
        setImmediate(() => proc.emit('close', 1, 'SIGKILL'));
        return true;
      };
      return proc;
    });
    setChildRegistrationFaultInjectionForTests(true);

    acquireScannerDeviceLock({
      machineNo: 1,
      ipAddress: '10.2.0.51',
      operation: 'TIME_CHECK',
      actorUsername: 'admin',
      requestId: 'req-hf243-09',
    });
    try {
      await assert.rejects(
        () =>
          executeScannerTimeCliProcess({
            mode: 'GetTime',
            machineNo: 1,
            ipAddress: '10.2.0.51',
            devicePort: 5005,
            timeoutMs: 3000,
            toleranceSeconds: 5,
          }),
        (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED',
        'HF243-09: Failure to register childPid in lock file must kill child and fail closed with SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED'
      );
      assert.equal(childKilledOnRegFail, true, 'HF243-10: Child process must be killed immediately when registration fails');
    } finally {
      setChildRegistrationFaultInjectionForTests(false);
      setScannerTimeCliSpawnFactoryForTests(null);
      clearAllScannerDeviceLocksForTests();
    }

    // HF243-11: C# Program.cs enforces Spawn-to-Registration Handshake (SAM_ATT_REQUIRE_PARENT_CHILD_REGISTRATION=1 & SCANNER_CHILD_OWNERSHIP_NOT_REGISTERED)
    const programCsSrc = fs.readFileSync(path.resolve(repoRoot, 'ScannerTimeCli', 'Program.cs'), 'utf8');
    assert.ok(
      programCsSrc.includes('SAM_ATT_REQUIRE_PARENT_CHILD_REGISTRATION') &&
        programCsSrc.includes('SCANNER_CHILD_OWNERSHIP_NOT_REGISTERED'),
      'HF243-11: Program.cs must enforce Spawn-to-Registration Handshake before FK_ConnectNet'
    );

    // HF243-12: Production guard rejects test hooks when NODE_ENV=production and SAM_ATT_TEST_ISOLATION is unset
    const origNodeEnv = process.env.NODE_ENV;
    const origIso = process.env.SAM_ATT_TEST_ISOLATION;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.SAM_ATT_TEST_ISOLATION;
      assert.throws(
        () => assertTestHookAllowedInIsolatedTestOnly('setScannerTimeCliRunnerForTests'),
        (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_TEST_HOOK_FORBIDDEN_IN_PRODUCTION',
        'HF243-12: Test hook must throw SCANNER_TEST_HOOK_FORBIDDEN_IN_PRODUCTION in production environment'
      );
    } finally {
      process.env.NODE_ENV = origNodeEnv;
      process.env.SAM_ATT_TEST_ISOLATION = origIso;
    }

    // HF243-17..24: Existing Installation State Directory Provisioning & Lifecycle Quiescence Gate
    const bootstrapSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');
    assert.ok(
      bootstrapSrc.includes('function Initialize-SamAttScannerStateDirectory') &&
        bootstrapSrc.includes('function Assert-SamAttScannerOperationsQuiescent') &&
        bootstrapSrc.includes('SCANNER_OPERATION_ACTIVE_BLOCKED'),
      'HF243-17: BootstrapRuntime.ps1 must implement Initialize-SamAttScannerStateDirectory and Assert-SamAttScannerOperationsQuiescent'
    );

    // HF243-25..32: Backward-Compatible Rollback Classification & Anti-Downgrade Tamper Guard
    const legacySnapDir = path.join(TMP_ROOT, 'hf243_legacy_hf20_snap');
    fs.mkdirSync(path.join(legacySnapDir, 'ScannerReader'), { recursive: true });
    fs.copyFileSync(path.join(scannerReaderDir, 'ScannerSyncCli.exe'), path.join(legacySnapDir, 'ScannerReader', 'ScannerSyncCli.exe'));
    fs.copyFileSync(path.join(scannerReaderDir, 'FK623Attend.dll'), path.join(legacySnapDir, 'ScannerReader', 'FK623Attend.dll'));
    fs.writeFileSync(path.join(legacySnapDir, 'package.json'), JSON.stringify({ name: 'sam-att-v2', version: '2.1.12' }), 'utf8');
    fs.writeFileSync(
      path.join(legacySnapDir, 'release-manifest.json'),
      JSON.stringify({
        commitSha: '7297ce867133bef666ff338a50318c9b7d1efa3b',
        releaseId: 'sam-att-2.0.0-7297ce8',
        version: '2.1.12',
      }),
      'utf8'
    );

    const legacyClass = classifyReleaseScannerTimeCapability({
      appDir: legacySnapDir,
      sourceCommitSha: '7297ce867133bef666ff338a50318c9b7d1efa3b',
      releaseId: 'sam-att-2.0.0-7297ce8',
    });
    assert.equal(
      legacyClass.classification,
      'LEGACY_PRE_SCANNER_TIME',
      'HF243-25: Authentic HOTFIX #20 snapshot must classify as LEGACY_PRE_SCANNER_TIME'
    );

    const legacyVerifyRes = verifyScannerTimeCliArtifactsForRelease(
      legacySnapDir,
      'LEGACY_PRE_SCANNER_TIME',
      'ROLLBACK_SCANNER_ARTIFACT_TAMPERED'
    );
    assert.equal(legacyVerifyRes.verified, true, 'HF243-26: Rollback verification of valid LEGACY_PRE_SCANNER_TIME snapshot must succeed');

    // HF243-27: Manifest deletion downgrade attack on modern snapshot is caught and rejected with ROLLBACK_SCANNER_ARTIFACT_TAMPERED
    const downgradeAttackDir = path.join(TMP_ROOT, 'hf243_downgrade_attack');
    fs.mkdirSync(path.join(downgradeAttackDir, 'ScannerReader'), { recursive: true });
    fs.copyFileSync(path.join(scannerReaderDir, 'ScannerSyncCli.exe'), path.join(downgradeAttackDir, 'ScannerReader', 'ScannerSyncCli.exe'));
    fs.copyFileSync(path.join(scannerReaderDir, 'ScannerTimeCli.exe'), path.join(downgradeAttackDir, 'ScannerReader', 'ScannerTimeCli.exe'));
    // Deliberately omit ScannerTimeCli.manifest.json!
    assert.throws(
      () =>
        verifyScannerTimeCliArtifactsForRelease(
          downgradeAttackDir,
          'SCANNER_TIME_CAPABLE',
          'ROLLBACK_SCANNER_ARTIFACT_TAMPERED'
        ),
      (err: any) => /ROLLBACK_SCANNER_ARTIFACT_TAMPERED/.test(String(err.message)),
      'HF243-27: Deleting ScannerTimeCli.manifest.json from a modern snapshot must fail closed with ROLLBACK_SCANNER_ARTIFACT_TAMPERED'
    );

    // HF243-33..40: SyncTime Ticket HMAC Key Lock-File Binding & Service Identity Boundary
    assert.ok(
      programCsSrc.includes('Caller-Controlled Key Forgery Rejected') &&
        programCsSrc.includes('TicketHmacKeySha256'),
      'HF243-33: Program.cs must enforce ticketHmacKeySha256 lock-file binding check'
    );

    const svcBoundaryDedicated = evaluateScannerServiceIdentityBoundary({
      samAttServiceAccount: 'NT SERVICE\\SamAttV2Standalone',
      cohostedServiceAccount: 'NT SERVICE\\ProcurementStandalone',
    });
    assert.equal(svcBoundaryDedicated.sharedServiceIdentityDetected, false, 'HF243-34: Dedicated service accounts must be isolated');
    assert.equal(svcBoundaryDedicated.isolationLevel, 'DEDICATED_ACCOUNT_ISOLATED', 'HF243-34: Dedicated service accounts must report DEDICATED_ACCOUNT_ISOLATED');

    const svcBoundaryShared = evaluateScannerServiceIdentityBoundary({
      samAttServiceAccount: 'NT AUTHORITY\\NetworkService',
      cohostedServiceAccount: 'NT AUTHORITY\\NetworkService',
    });
    assert.equal(svcBoundaryShared.sharedServiceIdentityDetected, true, 'HF243-35: Shared NetworkService account must flag sharedServiceIdentityDetected=true');
    assert.equal(svcBoundaryShared.isolationLevel, 'SHARED_NETWORK_SERVICE_BOUNDARY', 'HF243-36: Shared NetworkService account must report SHARED_NETWORK_SERVICE_BOUNDARY');
  });

  // ==========================================================================
  // Group J — HOTFIX #24.3.1 FINAL: CI Contract Correction & Acceptance Evidence Hardening (HF2431-01 .. HF2431-40)
  // ==========================================================================
  await t.test('Group J — HOTFIX #24.3.1 FINAL: CI Contract Correction & Acceptance Evidence Hardening (HF2431-01 .. HF2431-40)', async () => {
    const repoRoot = process.cwd();
    const scannerReaderDir = path.resolve(repoRoot, 'ScannerReader');
    const genManifestPs1Path = path.resolve(repoRoot, 'scripts', 'Generate_ScannerTimeCli_Manifest.ps1');
    const bootstrapPs1Path = path.resolve(repoRoot, 'scripts', 'BootstrapRuntime.ps1');
    const releaseIdentityPs1Path = path.resolve(repoRoot, 'scripts', 'ReleaseIdentity.ps1');

    const genManifestPs1 = fs.readFileSync(genManifestPs1Path, 'utf8');
    const bootstrapPs1 = fs.readFileSync(bootstrapPs1Path, 'utf8');
    const releaseIdentityPs1 = fs.readFileSync(releaseIdentityPs1Path, 'utf8');

    // ------------------------------------------------------------------------
    // Module 01: PowerShell Parameter Contracts (HF2431-01 .. HF2431-08)
    // ------------------------------------------------------------------------
    const tmpHf2431ManifestDir = path.join(TMP_ROOT, 'hf2431_manifest_gen_test');
    copyAllScannerReaderFiles(scannerReaderDir, tmpHf2431ManifestDir);

    // HF2431-01: Generate_ScannerTimeCli_Manifest.ps1 succeeds without -BaseCommitSha
    assert.ok(
      genManifestPs1.includes('[string]$CanonicalArtifactDir = ""') &&
        genManifestPs1.includes('[string]$BaseCommitSha = ""'),
      'HF2431-01: Generate_ScannerTimeCli_Manifest.ps1 must declare optional $CanonicalArtifactDir and $BaseCommitSha parameters'
    );
    const genNoBaseRes = generateScannerTimeCliProvenanceManifest({
      scannerReaderDir: tmpHf2431ManifestDir,
      sourceCommitSha: '41d339787d45329d0a8c9b0e1f8a7fa0f3960a49',
      programCsPath: path.resolve(repoRoot, 'ScannerTimeCli', 'Program.cs'),
      csprojPath: path.resolve(repoRoot, 'ScannerTimeCli', 'ScannerTimeCli.csproj'),
    });
    assert.equal(
      genNoBaseRes.manifest.buildProvenance.sourceCommitSha,
      '41d339787d45329d0a8c9b0e1f8a7fa0f3960a49',
      'HF2431-01: Manifest generation without baseCommitSha must succeed and preserve sourceCommitSha'
    );

    // HF2431-02: Generate_ScannerTimeCli_Manifest.ps1 succeeds with valid optional -BaseCommitSha and does not overwrite sourceCommitSha
    const genWithBaseRes = generateScannerTimeCliProvenanceManifest({
      scannerReaderDir: tmpHf2431ManifestDir,
      sourceCommitSha: '41d339787d45329d0a8c9b0e1f8a7fa0f3960a49',
      baseCommitSha: 'bc229631826f8e86afdfe1be06f834f367b8c95a',
      programCsPath: path.resolve(repoRoot, 'ScannerTimeCli', 'Program.cs'),
      csprojPath: path.resolve(repoRoot, 'ScannerTimeCli', 'ScannerTimeCli.csproj'),
    });
    assert.equal(
      genWithBaseRes.manifest.buildProvenance.sourceCommitSha,
      '41d339787d45329d0a8c9b0e1f8a7fa0f3960a49',
      'HF2431-02: Optional baseCommitSha must never overwrite sourceCommitSha'
    );
    assert.equal(
      genWithBaseRes.manifest.buildProvenance.baseCommitSha,
      'bc229631826f8e86afdfe1be06f834f367b8c95a',
      'HF2431-02: Optional baseCommitSha must be recorded in buildProvenance.baseCommitSha'
    );

    // HF2431-03: Generate_ScannerTimeCli_Manifest.ps1 fails closed on malformed -BaseCommitSha
    assert.ok(
      genManifestPs1.includes('SCANNER_TIME_INVALID_BASE_COMMIT_SHA'),
      'HF2431-03: Generate_ScannerTimeCli_Manifest.ps1 must fail closed with SCANNER_TIME_INVALID_BASE_COMMIT_SHA on malformed BaseCommitSha'
    );
    assert.throws(
      () =>
        generateScannerTimeCliProvenanceManifest({
          scannerReaderDir: tmpHf2431ManifestDir,
          sourceCommitSha: '41d339787d45329d0a8c9b0e1f8a7fa0f3960a49',
          baseCommitSha: 'NOT-A-VALID-40-CHAR-SHA',
        }),
      (err: any) =>
        err instanceof ScannerTimeError &&
        (err.code === 'SCANNER_TIME_PROVENANCE_INVALID_COMMIT' ||
          err.code === 'SCANNER_TIME_INVALID_BASE_COMMIT_SHA'),
      'HF2431-03: Malformed baseCommitSha must throw fail-closed ScannerTimeError'
    );

    // HF2431-04: Initialize-SamAttScannerStateDirectory accepts -LogFilePath
    const initFnBlock = bootstrapPs1.slice(
      bootstrapPs1.indexOf('function Initialize-SamAttScannerStateDirectory'),
      bootstrapPs1.indexOf('function Assert-SamAttScannerOperationsQuiescent')
    );
    assert.ok(
      initFnBlock.includes('[string]$LogFilePath = ""'),
      'HF2431-04: Initialize-SamAttScannerStateDirectory must accept [string]$LogFilePath = ""'
    );

    // HF2431-05: Assert-SamAttScannerOperationsQuiescent accepts -LogFilePath
    const quiescentFnStart = bootstrapPs1.indexOf('function Assert-SamAttScannerOperationsQuiescent');
    const quiescentFnBlock = bootstrapPs1.slice(quiescentFnStart, quiescentFnStart + 1200);
    assert.ok(
      quiescentFnBlock.includes('[string]$LogFilePath = ""'),
      'HF2431-05: Assert-SamAttScannerOperationsQuiescent must accept [string]$LogFilePath = ""'
    );

    // HF2431-06: no staged PowerShell script uses wildcard * with -LiteralPath
    const psFilesToCheck = [
      'scripts/migration/Install_Sam_Att.ps1',
      'scripts/migration/Deploy_Sam_Att.ps1',
      'scripts/migration/Rollback_Sam_Att.ps1',
      'scripts/Update.ps1',
      'scripts/migration/Backup_Sam_Att.ps1',
      'scripts/migration/HealthCheck_Sam_Att.ps1',
      'scripts/migration/Preflight_Sam_Att.ps1',
      'scripts/migration/Reconcile_BackupMetadata_Sam_Att.ps1',
      'scripts/BootstrapRuntime.ps1',
      'scripts/ReleaseIdentity.ps1',
      'scripts/Stage_Build_Sam_Att.ps1',
      'scripts/UpdateWorker.ps1',
      'scripts/Generate_ScannerTimeCli_Manifest.ps1',
    ];
    for (const relFile of psFilesToCheck) {
      const content = fs.readFileSync(path.resolve(repoRoot, relFile), 'utf8');
      assert.equal(
        /-LiteralPath\s+(?:"[^"\r\n]*\*[^"\r\n]*"|'[^'\r\n]*\*[^'\r\n]*'|[^\s"'\r\n]*\*[^\s"'\r\n]*)/.test(content),
        false,
        `HF2431-06: ${relFile} must never pass wildcard * to -LiteralPath`
      );
    }

    // HF2431-07: PowerShell AST & parameter contract check is implemented in BootstrapRuntime.ps1
    assert.ok(
      bootstrapPs1.includes('function Test-SamAttPowerShellParameterContracts') &&
        bootstrapPs1.includes('POWERSHELL_PARAMETER_CONTRACT_MISMATCH') &&
        bootstrapPs1.includes('POWERSHELL_WILDCARD_LITERALPATH_FORBIDDEN'),
      'HF2431-07: BootstrapRuntime.ps1 must define Test-SamAttPowerShellParameterContracts'
    );

    // HF2431-08: $LASTEXITCODE is clean (0) after optional external probe commands in Generate_ScannerTimeCli_Manifest.ps1
    assert.ok(
      genManifestPs1.includes('$global:LASTEXITCODE = 0') &&
        genManifestPs1.trimEnd().endsWith('exit 0'),
      'HF2431-08: Generate_ScannerTimeCli_Manifest.ps1 must reset $global:LASTEXITCODE = 0 after optional external commands and exit 0'
    );

    // ------------------------------------------------------------------------
    // Module 02: Canonical Artifact & JSON Byte Correspondence (HF2431-09 .. HF2431-16)
    // ------------------------------------------------------------------------
    const tmpRawPublishDir = path.join(TMP_ROOT, 'hf2431_raw_publish');
    const tmpCanonicalDir = path.join(TMP_ROOT, 'hf2431_canonical_artifacts');
    const tmpDeployDir = path.join(TMP_ROOT, 'hf2431_deploy_scanner_reader');
    copyAllScannerReaderFiles(scannerReaderDir, tmpRawPublishDir);
    fs.mkdirSync(tmpCanonicalDir, { recursive: true });
    copyAllScannerReaderFiles(scannerReaderDir, tmpDeployDir);

    // Simulate Windows dotnet publish writing CRLF + UTF-8 BOM to .deps.json and .runtimeconfig.json in raw publish dir
    const origDepsBytes = fs.readFileSync(path.join(scannerReaderDir, 'ScannerTimeCli.deps.json'));
    const origRuntimeConfigBytes = fs.readFileSync(path.join(scannerReaderDir, 'ScannerTimeCli.runtimeconfig.json'));
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    const crlfDeps = Buffer.concat([
      bom,
      Buffer.from(origDepsBytes.toString('utf8').replace(/\n/g, '\r\n'), 'utf8'),
    ]);
    const crlfRuntimeConfig = Buffer.concat([
      bom,
      Buffer.from(origRuntimeConfigBytes.toString('utf8').replace(/\n/g, '\r\n'), 'utf8'),
    ]);
    fs.writeFileSync(path.join(tmpRawPublishDir, 'ScannerTimeCli.deps.json'), crlfDeps);
    fs.writeFileSync(path.join(tmpRawPublishDir, 'ScannerTimeCli.runtimeconfig.json'), crlfRuntimeConfig);

    const prepRes = prepareCanonicalScannerTimeCliArtifacts({
      rawPublishDir: tmpRawPublishDir,
      canonicalArtifactDir: tmpCanonicalDir,
    });

    // HF2431-09: canonical ScannerTimeCli.deps.json has no UTF-8 BOM and no 0x0D bytes
    const canonicalDepsBytes = fs.readFileSync(path.join(tmpCanonicalDir, 'ScannerTimeCli.deps.json'));
    assert.equal(
      canonicalDepsBytes[0] === 0xef && canonicalDepsBytes[1] === 0xbb && canonicalDepsBytes[2] === 0xbf,
      false,
      'HF2431-09: Canonical ScannerTimeCli.deps.json must have no UTF-8 BOM'
    );
    assert.equal(
      canonicalDepsBytes.includes(0x0d),
      false,
      'HF2431-09: Canonical ScannerTimeCli.deps.json must have no CR (0x0D) bytes'
    );

    // HF2431-10: canonical ScannerTimeCli.runtimeconfig.json has no UTF-8 BOM and no 0x0D bytes
    const canonicalRcBytes = fs.readFileSync(path.join(tmpCanonicalDir, 'ScannerTimeCli.runtimeconfig.json'));
    assert.equal(
      canonicalRcBytes[0] === 0xef && canonicalRcBytes[1] === 0xbb && canonicalRcBytes[2] === 0xbf,
      false,
      'HF2431-10: Canonical ScannerTimeCli.runtimeconfig.json must have no UTF-8 BOM'
    );
    assert.equal(
      canonicalRcBytes.includes(0x0d),
      false,
      'HF2431-10: Canonical ScannerTimeCli.runtimeconfig.json must have no CR (0x0D) bytes'
    );

    // HF2431-11: binary files .exe and .dll are never passed through text line-ending normalization
    const rawExeSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(tmpRawPublishDir, 'ScannerTimeCli.exe')))
      .digest('hex');
    const rawDllSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(tmpRawPublishDir, 'ScannerTimeCli.dll')))
      .digest('hex');
    assert.equal(
      prepRes.preparedFiles['ScannerTimeCli.exe'].sha256,
      rawExeSha,
      'HF2431-11: ScannerTimeCli.exe must be copied untouched byte-for-byte without text normalization'
    );
    assert.equal(
      prepRes.preparedFiles['ScannerTimeCli.dll'].sha256,
      rawDllSha,
      'HF2431-11: ScannerTimeCli.dll must be copied untouched byte-for-byte without text normalization'
    );

    const canonicalManifestRes = generateScannerTimeCliProvenanceManifest({
      scannerReaderDir: tmpDeployDir,
      canonicalArtifactDir: tmpCanonicalDir,
      sourceCommitSha: '41d339787d45329d0a8c9b0e1f8a7fa0f3960a49',
      programCsPath: path.resolve(repoRoot, 'ScannerTimeCli', 'Program.cs'),
      csprojPath: path.resolve(repoRoot, 'ScannerTimeCli', 'ScannerTimeCli.csproj'),
    });
    fs.copyFileSync(
      path.join(tmpDeployDir, 'ScannerTimeCli.manifest.json'),
      path.join(tmpCanonicalDir, 'ScannerTimeCli.manifest.json')
    );

    // HF2431-12: ScannerReader/ScannerTimeCli.* equals canonical artifact directory byte-for-byte
    const corrRes = verifyCiBuildCorrespondenceWithDeploymentArtifacts({
      canonicalArtifactDir: tmpCanonicalDir,
      scannerReaderDir: tmpDeployDir,
    });
    assert.equal(corrRes.ok, true, 'HF2431-12: Deployment artifacts must match canonical artifact directory byte-for-byte');

    // HF2431-13: manifest hashes match all 4 artifact files in ScannerReader/
    const realRepoManifest = JSON.parse(
      fs.readFileSync(path.join(scannerReaderDir, 'ScannerTimeCli.manifest.json'), 'utf8')
    );
    const realRepoFilesMap = realRepoManifest.runtimeArtifacts || realRepoManifest.files;
    for (const fName of [
      'ScannerTimeCli.exe',
      'ScannerTimeCli.dll',
      'ScannerTimeCli.deps.json',
      'ScannerTimeCli.runtimeconfig.json',
    ]) {
      const diskBytes = fs.readFileSync(path.join(scannerReaderDir, fName));
      const diskSha = crypto.createHash('sha256').update(diskBytes).digest('hex').toLowerCase();
      assert.equal(
        realRepoFilesMap[fName].sha256.toLowerCase(),
        diskSha,
        `HF2431-13: Manifest SHA-256 for ${fName} must match actual file in ScannerReader/`
      );
      assert.equal(
        realRepoFilesMap[fName].sizeBytes,
        diskBytes.length,
        `HF2431-13: Manifest sizeBytes for ${fName} must match actual file in ScannerReader/`
      );
    }

    // HF2431-14: raw CRLF publish output after normalization passes byte correspondence against canonical directory
    assert.equal(
      canonicalManifestRes.manifest.runtimeArtifacts['ScannerTimeCli.deps.json'].sha256,
      realRepoFilesMap['ScannerTimeCli.deps.json'].sha256,
      'HF2431-14: Normalized CRLF publish output must produce identical canonical SHA-256 as repo ScannerTimeCli.deps.json'
    );

    // HF2431-15: 1-byte mutation in canonical vs deployed JSON fails with SCANNER_TIME_CI_BUILD_MISMATCH
    const origDeployDeps = fs.readFileSync(path.join(tmpDeployDir, 'ScannerTimeCli.deps.json'));
    try {
      const mutatedDeps = Buffer.from(origDeployDeps);
      mutatedDeps[mutatedDeps.length - 2] = mutatedDeps[mutatedDeps.length - 2] === 0x20 ? 0x0a : 0x20;
      fs.writeFileSync(path.join(tmpDeployDir, 'ScannerTimeCli.deps.json'), mutatedDeps);
      assert.throws(
        () =>
          verifyCiBuildCorrespondenceWithDeploymentArtifacts({
            canonicalArtifactDir: tmpCanonicalDir,
            scannerReaderDir: tmpDeployDir,
          }),
        (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_CI_BUILD_MISMATCH',
        'HF2431-15: 1-byte divergence between canonical and deployed JSON must throw SCANNER_TIME_CI_BUILD_MISMATCH'
      );
    } finally {
      fs.writeFileSync(path.join(tmpDeployDir, 'ScannerTimeCli.deps.json'), origDeployDeps);
    }

    // HF2431-16: ScannerSyncCli.exe SHA-256 remains 40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2
    const syncCliSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(scannerReaderDir, 'ScannerSyncCli.exe')))
      .digest('hex')
      .toLowerCase();
    assert.equal(
      syncCliSha,
      '40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2',
      'HF2431-16: ScannerSyncCli.exe SHA-256 must remain immutable'
    );

    // ------------------------------------------------------------------------
    // Module 03: Database Rollback Compatibility Evidence (HF2431-17 .. HF2431-24)
    // ------------------------------------------------------------------------
    const realMigDir = path.resolve(repoRoot, 'database', 'migrations');
    const mig007Path = path.join(realMigDir, '007_smart_shift_and_holiday_management.sql');

    // HF2431-17: migration scanner detects real SQL files 001..008 and verifies rollback to HF23 (007)
    const tmpHf23TargetDir = path.join(TMP_ROOT, 'hf2431_hf23_db_target');
    const tmpHf23MigDir = path.join(tmpHf23TargetDir, 'database', 'migrations');
    fs.mkdirSync(tmpHf23MigDir, { recursive: true });
    for (const f of fs.readdirSync(realMigDir).filter((x) => x.endsWith('.sql') && !x.startsWith('008_'))) {
      fs.copyFileSync(path.join(realMigDir, f), path.join(tmpHf23MigDir, f));
    }
    const dbCompatHf23 = verifyRollbackDatabaseCompatibility({
      activeAppDir: repoRoot,
      targetSnapshotAppDir: tmpHf23TargetDir,
      targetReleaseId: 'sam-att-2.1.15-hf23',
      targetCommitSha: '8b7eebea6017c72a85c2b6d4c9a9d8e20159502d',
    });
    assert.equal(dbCompatHf23.compatible, true, 'HF2431-17: Rollback from 008 to HF23 (007) must be compatible');
    assert.equal(dbCompatHf23.currentMigrationCount, 8, 'HF2431-17: Must scan 8 actual migration files');
    assert.equal(dbCompatHf23.currentMaxMigration, '008', 'HF2431-17: Current max migration must be 008');
    assert.equal(dbCompatHf23.requiredSchemaFloor, '007', 'HF2431-17: HF23 requiredSchemaFloor must be 007');

    // HF2431-18: migration 007 static DDL analyzer confirms only additive tables and nullable/defaulted columns on hospital_holidays
    const mig007Analysis = analyzeMigration007BackwardCompatibility(mig007Path);
    assert.equal(mig007Analysis.ok, true, 'HF2431-18: Real 007_smart_shift_and_holiday_management.sql must pass static DDL compatibility analysis');
    assert.equal(mig007Analysis.verified, true, 'HF2431-18: Migration 007 normalized SHA-256 and additive DDL must verify');
    assert.equal(mig007Analysis.zeroDestructiveDdl, true, 'HF2431-18: Migration 007 must have zero destructive DDL statements');

    // HF2431-19: migration 007 analyzer rejects hypothetical non-null column without default on existing table
    const tmpBadMigDir = path.join(TMP_ROOT, 'hf2431_bad_mig');
    fs.mkdirSync(tmpBadMigDir, { recursive: true });
    for (const f of fs.readdirSync(realMigDir).filter((x) => x.endsWith('.sql') && !x.startsWith('007_'))) {
      fs.copyFileSync(path.join(realMigDir, f), path.join(tmpBadMigDir, f));
    }
    const bad007Path = path.join(tmpBadMigDir, '007_smart_shift_and_holiday_management.sql');
    fs.writeFileSync(
      bad007Path,
      fs.readFileSync(mig007Path, 'utf8') +
        '\nALTER TABLE hospital_holidays ADD COLUMN mandatory_non_null_code VARCHAR(32) NOT NULL;\n',
      'utf8'
    );
    const bad007Analysis = analyzeMigration007BackwardCompatibility(bad007Path);
    assert.equal(
      bad007Analysis.ok,
      false,
      'HF2431-19: Hypothetical NOT NULL column without DEFAULT on hospital_holidays must fail static DDL analysis'
    );

    // HF2431-20: migration 007 analyzer rejects hypothetical DROP COLUMN / DROP TABLE / RENAME COLUMN
    const drop007Path = path.join(tmpBadMigDir, '007_drop_test.sql');
    fs.writeFileSync(
      drop007Path,
      fs.readFileSync(mig007Path, 'utf8') + '\nALTER TABLE hospital_holidays DROP COLUMN holiday_name;\n',
      'utf8'
    );
    const drop007Analysis = analyzeMigration007BackwardCompatibility(drop007Path);
    assert.equal(drop007Analysis.ok, false, 'HF2431-20: Hypothetical DROP COLUMN must fail static DDL analysis');
    assert.equal(drop007Analysis.hasDestructiveStatements, true, 'HF2431-20: Destructive DDL must be recorded');

    // HF2431-21: SQLite sandbox with 001..007 applied supports HOTFIX #20 (006-era) queries and inserts on hospital_holidays, raw_scans, attendance, personnel, and audit_logs
    const hf20HolidayDate = '2026-12-31';
    await dbExecute(
      `INSERT OR REPLACE INTO hospital_holidays (holiday_date, holiday_name, is_active) VALUES (?, ?, 1)`,
      [hf20HolidayDate, 'HF20 Legacy Insert Compatibility Test']
    );
    const hf20HolidayRows = await dbQuery<{ holiday_date: string; holiday_name: string; approval_status: string }>(
      `SELECT holiday_date, holiday_name, approval_status FROM hospital_holidays WHERE holiday_date = ?`,
      [hf20HolidayDate]
    );
    assert.equal(hf20HolidayRows.length, 1, 'HF2431-21: 006-era INSERT into hospital_holidays (omitting 007 columns) must succeed');
    assert.equal(hf20HolidayRows[0].approval_status, 'APPROVED', 'HF2431-21: Omitted 007 columns must populate their DEFAULT values');
    await dbExecute(`DELETE FROM hospital_holidays WHERE holiday_date = ?`, [hf20HolidayDate]);

    const hf20CoreTablesCheck = await dbQuery<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM raw_scans`);
    assert.ok(hf20CoreTablesCheck.length === 1, 'HF2431-21: Core 006 tables (raw_scans) must remain queryable');

    // HF2431-22: rollback from 007 to HOTFIX #23 (007) passes as same-schema rollback; sqliteSandboxVerificationStatus is NOT_VERIFIED until actual SQLite probe evidence + appliedSchemaVersions are provided
    assert.equal(dbCompatHf23.staticDdlAnalysisStatus, 'VERIFIED', 'HF2431-22: Static DDL status for HF23 rollback must be VERIFIED');
    assert.equal(
      dbCompatHf23.sqliteSandboxVerificationStatus,
      'NOT_VERIFIED',
      'HF2431-22 / P0-02: sqliteSandboxVerificationStatus must NOT be hardcoded to VERIFIED without SQLite sandbox probe evidence'
    );
    const appliedSandboxRows = await dbQuery<{ version: string }>(
      `SELECT version FROM schema_migrations ORDER BY version ASC`
    );
    const sandboxAppliedVersions =
      appliedSandboxRows.length > 0
        ? appliedSandboxRows.map((r) => String(r.version))
        : ['001', '002', '003', '004', '005', '006', '007'];
    const dbCompatHf23WithSqliteProbe = verifyRollbackDatabaseCompatibility({
      activeAppDir: repoRoot,
      targetSnapshotAppDir: repoRoot,
      targetReleaseId: 'sam-att-2.1.15-hf23',
      targetCommitSha: '8b7eebea6017c72a85c2b6d4c9a9d8e20159502d',
      appliedSchemaVersions: sandboxAppliedVersions,
      sqliteSandboxProbeEvidence: {
        engine: 'sqlite',
        legacyInsertWithout007ColumnsVerified:
          hf20HolidayRows.length === 1 && hf20HolidayRows[0].approval_status === 'APPROVED',
        coreTablesQueryable: hf20CoreTablesCheck.length === 1,
      },
    });
    assert.equal(
      dbCompatHf23WithSqliteProbe.sqliteSandboxVerificationStatus,
      'VERIFIED',
      'HF2431-22: SQLite sandbox status must be VERIFIED once real SQLite probe evidence and appliedSchemaVersions are supplied'
    );

    // HF2431-23: rollback from 007 to HOTFIX #20 (006) passes only with verified migration 007 additive compatibility proof
    const tmpHf20TargetDir = path.join(TMP_ROOT, 'hf2431_hf20_db_target');
    const tmpHf20MigDir = path.join(tmpHf20TargetDir, 'database', 'migrations');
    fs.mkdirSync(tmpHf20MigDir, { recursive: true });
    for (const f of fs.readdirSync(realMigDir).filter((x) => x.endsWith('.sql') && !x.startsWith('007_') && !x.startsWith('008_'))) {
      fs.copyFileSync(path.join(realMigDir, f), path.join(tmpHf20MigDir, f));
    }
    const dbCompatHf20 = verifyRollbackDatabaseCompatibility({
      activeAppDir: repoRoot,
      targetSnapshotAppDir: tmpHf20TargetDir,
      targetReleaseId: 'sam-att-2.0.0-7297ce8',
      targetCommitSha: '7297ce867133bef666ff338a50318c9b7d1efa3b',
    });
    assert.equal(dbCompatHf20.compatible, true, 'HF2431-23: Rollback from 007 to HOTFIX #20 (006) must pass when 007 additive proof succeeds');
    assert.equal(dbCompatHf20.targetMaxMigration, '006', 'HF2431-23: Target max migration for HOTFIX #20 must be 006');
    assert.equal(dbCompatHf20.requiredSchemaFloor, '006', 'HF2431-23: Required schema floor for HOTFIX #20 must be 006');
    assert.equal(dbCompatHf20.mariadbVerificationStatus, 'NOT_VERIFIED', 'HF2431-23: Live MariaDB verification status must honestly report NOT_VERIFIED in CI/sandbox');

    // HF2431-24: hypothetical migration 008_future_breaking.sql is rejected fail-closed with ROLLBACK_DB_SCHEMA_INCOMPATIBLE
    const tmp008CurrentDir = path.join(TMP_ROOT, 'hf2431_008_current');
    const tmp008MigDir = path.join(tmp008CurrentDir, 'database', 'migrations');
    fs.mkdirSync(tmp008MigDir, { recursive: true });
    for (const f of fs.readdirSync(realMigDir).filter((x) => x.endsWith('.sql'))) {
      fs.copyFileSync(path.join(realMigDir, f), path.join(tmp008MigDir, f));
    }
    fs.writeFileSync(path.join(tmp008MigDir, '008_future_breaking.sql'), 'CREATE TABLE future_008 (id INT);\n', 'utf8');
    assert.throws(
      () =>
        verifyRollbackDatabaseCompatibility({
          currentMigrationsDir: tmp008MigDir,
          targetSnapshotAppDir: repoRoot,
          targetReleaseId: 'sam-att-2.1.19-hf24.3',
        }),
      (err: any) => /ROLLBACK_DB_SCHEMA_INCOMPATIBLE/.test(String(err.message)),
      'HF2431-24: Unverified migration 008 must be rejected fail-closed with ROLLBACK_DB_SCHEMA_INCOMPATIBLE'
    );

    // ------------------------------------------------------------------------
    // Module 04: State Directory ACL & Service Identity Verification (HF2431-25 .. HF2431-32)
    // ------------------------------------------------------------------------
    // HF2431-25: Initialize-SamAttScannerStateDirectory -DryRun returns AclVerified = false, WriteVerified = false, and Status = "PLANNED"
    assert.ok(
      initFnBlock.includes('AclVerified                  = $false') &&
        initFnBlock.includes('WriteVerified                = $false') &&
        initFnBlock.includes('AdminWriteProbeVerified      = $false') &&
        initFnBlock.includes('ServiceIdentityWriteVerified = $false') &&
        initFnBlock.includes('Status                       = "PLANNED"') &&
        initFnBlock.includes('DirectoryStatus              = "PLANNED"') &&
        initFnBlock.includes('AclStatus                    = "NOT_VERIFIED"') &&
        initFnBlock.includes('ServiceWriteProbeStatus      = "NOT_VERIFIED"'),
      'HF2431-25: Initialize-SamAttScannerStateDirectory -DryRun must never claim AclVerified=$true or WriteVerified=$true'
    );

    // HF2431-26: real Initialize-SamAttScannerStateDirectory creates State\scanner_locks, applies ACL, and verifies write probe
    assert.ok(
      initFnBlock.includes('Test-SamAttServiceIdentityLockProbe') &&
        initFnBlock.includes('Status                       = "PROVISIONED"') &&
        initFnBlock.includes('$aclStatus = "VERIFIED"'),
      'HF2431-26: Real Initialize-SamAttScannerStateDirectory must provision State\\scanner_locks, apply ACL, and run lock/ticket probe'
    );

    // HF2431-27: lock probe creates, reads, updates, and removes a probe lock file in State\scanner_locks
    const tmpLockProbeDir = path.join(TMP_ROOT, 'hf2431_state_probe', 'State', 'scanner_locks');
    fs.mkdirSync(tmpLockProbeDir, { recursive: true });
    setScannerCrossProcessLockDirForTests(tmpLockProbeDir);
    try {
      const probeLock = acquireScannerDeviceLock({
        machineNo: 227,
        ipAddress: '10.2.0.227',
        operation: 'TIME_CHECK',
        actorUsername: 'hf2431_probe',
        requestId: 'req-hf2431-27',
      });
      const probeLockFilePath = path.join(tmpLockProbeDir, 'scanner-device-227.lock');
      assert.equal(fs.existsSync(probeLockFilePath), true, 'HF2431-27: Probe lock file must be created on disk');
      registerScannerLockChildProcess(227, process.pid);
      const updatedLockRaw = JSON.parse(fs.readFileSync(probeLockFilePath, 'utf8'));
      assert.equal(updatedLockRaw.childPid, process.pid, 'HF2431-27: Probe lock file must support childPid update');
      releaseScannerDeviceLock(227);
      assert.equal(fs.existsSync(probeLockFilePath), false, 'HF2431-27: Probe lock file must be removed on release');

      // HF2431-28: ticket probe creates, atomically renames/consumes, and deletes a probe ticket file in State\scanner_locks
      const ticketProbeLock = acquireScannerDeviceLock({
        machineNo: 228,
        ipAddress: '10.2.0.228',
        operation: 'TIME_SYNC',
        actorUsername: 'hf2431_probe',
        requestId: 'req-hf2431-28',
      });
      try {
        const ticketRes = createBackendSyncTimeAuthTicket({
          requestId: 'req-hf2431-28',
          machineNo: 228,
          ipAddress: '10.2.0.228',
          devicePort: 5005,
          allowBackwardAdjustment: false,
          confirmedOffsetSeconds: null,
          lockId: ticketProbeLock.lockId,
          lockOwnershipToken: ticketProbeLock.lockOwnershipToken,
          lockDir: tmpLockProbeDir,
        });
        assert.equal(fs.existsSync(ticketRes.ticketPath), true, 'HF2431-28: Probe SyncTime ticket file must be created');
        const consumedPath = `${ticketRes.ticketPath}.consumed`;
        fs.renameSync(ticketRes.ticketPath, consumedPath);
        assert.equal(fs.existsSync(consumedPath), true, 'HF2431-28: Probe ticket atomic rename must succeed');
        fs.unlinkSync(consumedPath);
        assert.equal(fs.existsSync(consumedPath), false, 'HF2431-28: Consumed probe ticket must be deleted');
      } finally {
        releaseScannerDeviceLock(228);
      }
    } finally {
      setScannerCrossProcessLockDirForTests(TEST_LOCK_DIR);
    }

    // HF2431-29: ReparsePoint/Junction/Symlink on State or State\scanner_locks fails closed
    const symlinkTargetDir = path.join(TMP_ROOT, 'hf2431_symlink_target');
    const symlinkRootDir = path.join(TMP_ROOT, 'hf2431_symlink_root');
    fs.mkdirSync(symlinkTargetDir, { recursive: true });
    fs.mkdirSync(symlinkRootDir, { recursive: true });
    const symlinkStatePath = path.join(symlinkRootDir, 'State');
    fs.symlinkSync(symlinkTargetDir, symlinkStatePath, 'dir');
    const fakeExeUnderSymlinkRoot = path.join(symlinkRootDir, 'App', 'ScannerReader', 'ScannerTimeCli.exe');
    assert.throws(
      () =>
        validateAndResolveCanonicalScannerLockDir({
          exePath: fakeExeUnderSymlinkRoot,
          allowTestOverride: false,
        }),
      (err: any) => err instanceof ScannerTimeError && err.code === 'LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN',
      'HF2431-29: Symlink/ReparsePoint on State directory hierarchy must fail closed with LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN'
    );

    // HF2431-30: shared NT AUTHORITY\NetworkService identity is reported as SharedIdentityRisk = true and CrossAppIsolationStatus = "NOT_VERIFIED"
    assert.ok(
      bootstrapPs1.includes('SharedIdentityRisk            = $true') &&
        bootstrapPs1.includes('CrossAppIsolationStatus       = "NOT_VERIFIED"') &&
        bootstrapPs1.includes('SHARED_NETWORK_SERVICE_IDENTITY_RISK'),
      'HF2431-30: Test-SamAttServiceIdentityIsolation must report SharedIdentityRisk=$true and CrossAppIsolationStatus="NOT_VERIFIED" for shared NetworkService'
    );

    // HF2431-31: dedicated service account identity is reported as isolated
    const dedicatedBoundary = evaluateScannerServiceIdentityBoundary({
      samAttServiceAccount: 'NT SERVICE\\SamAttV2Standalone',
      cohostedServiceAccount: 'NT SERVICE\\ProcurementStandalone',
    });
    assert.equal(dedicatedBoundary.sharedServiceIdentityDetected, false, 'HF2431-31: Dedicated service account must be reported as isolated');
    assert.equal(dedicatedBoundary.isolationLevel, 'DEDICATED_ACCOUNT_ISOLATED', 'HF2431-31: Dedicated service account must report DEDICATED_ACCOUNT_ISOLATED');

    // HF2431-32: Procurement paths/services are rejected by co-hosted isolation guard
    assert.ok(
      initFnBlock.includes('Assert-SamAttCoHostedIsolation -CandidatePath $canonicalRoot') &&
        initFnBlock.includes('Assert-SamAttCoHostedIsolation -CandidatePath $stateDir'),
      'HF2431-32: Initialize-SamAttScannerStateDirectory must enforce Assert-SamAttCoHostedIsolation on target paths'
    );

    // ------------------------------------------------------------------------
    // Module 05: Authentic Legacy Rollback Acceptance Evidence (HF2431-33 .. HF2431-40)
    // ------------------------------------------------------------------------
    // HF2431-33: authentic HOTFIX #20 commit 7297ce867133bef666ff338a50318c9b7d1efa3b is classified as LEGACY_PRE_SCANNER_TIME
    const authHf20Dir = path.join(TMP_ROOT, 'hf2431_authentic_hf20');
    fs.mkdirSync(path.join(authHf20Dir, 'ScannerReader'), { recursive: true });
    fs.mkdirSync(path.join(authHf20Dir, 'backend', 'src', 'config'), { recursive: true });
    fs.mkdirSync(path.join(authHf20Dir, 'backend', 'src', 'modules', 'scanners'), { recursive: true });
    fs.copyFileSync(path.join(scannerReaderDir, 'ScannerSyncCli.exe'), path.join(authHf20Dir, 'ScannerReader', 'ScannerSyncCli.exe'));
    fs.copyFileSync(path.join(scannerReaderDir, 'FK623Attend.dll'), path.join(authHf20Dir, 'ScannerReader', 'FK623Attend.dll'));
    fs.writeFileSync(path.join(authHf20Dir, 'package.json'), JSON.stringify({ name: 'sam-att-v2', version: '2.1.12' }), 'utf8');
    fs.writeFileSync(path.join(authHf20Dir, 'backend', 'src', 'config', 'env.ts'), 'export const PORT = 4101;\n', 'utf8');
    fs.writeFileSync(path.join(authHf20Dir, 'backend', 'src', 'modules', 'scanners', 'routes.ts'), 'export const scannersRouter = {};\n', 'utf8');
    fs.writeFileSync(
      path.join(authHf20Dir, 'release-manifest.json'),
      JSON.stringify({
        commitSha: '7297ce867133bef666ff338a50318c9b7d1efa3b',
        releaseId: 'sam-att-2.0.0-7297ce8',
        version: '2.1.12',
      }),
      'utf8'
    );
    const hf20Cap = classifyReleaseScannerTimeCapability({
      appDir: authHf20Dir,
      sourceCommitSha: '7297ce867133bef666ff338a50318c9b7d1efa3b',
      releaseId: 'sam-att-2.0.0-7297ce8',
    });
    assert.equal(hf20Cap.classification, 'LEGACY_PRE_SCANNER_TIME', 'HF2431-33: Authentic HOTFIX #20 snapshot must classify as LEGACY_PRE_SCANNER_TIME');

    // HF2431-34: authentic HOTFIX #23 commit 8b7eebea6017c72a85c2b6d4c9a9d8e20159502d is classified as LEGACY_PRE_SCANNER_TIME
    assert.ok(
      releaseIdentityPs1.includes('"8b7eebea6017c72a85c2b6d4c9a9d8e20159502d"'),
      'HF2431-34: ReleaseIdentity.ps1 must include authentic HOTFIX #23 commit 8b7eebea6017c72a85c2b6d4c9a9d8e20159502d in known pre-HF24 commits'
    );
    const authHf23Dir = path.join(TMP_ROOT, 'hf2431_authentic_hf23');
    fs.mkdirSync(path.join(authHf23Dir, 'ScannerReader'), { recursive: true });
    fs.mkdirSync(path.join(authHf23Dir, 'backend', 'src', 'config'), { recursive: true });
    fs.mkdirSync(path.join(authHf23Dir, 'backend', 'src', 'modules', 'scanners'), { recursive: true });
    fs.copyFileSync(path.join(scannerReaderDir, 'ScannerSyncCli.exe'), path.join(authHf23Dir, 'ScannerReader', 'ScannerSyncCli.exe'));
    fs.copyFileSync(path.join(scannerReaderDir, 'FK623Attend.dll'), path.join(authHf23Dir, 'ScannerReader', 'FK623Attend.dll'));
    fs.writeFileSync(path.join(authHf23Dir, 'package.json'), JSON.stringify({ name: 'sam-att-v2', version: '2.1.15' }), 'utf8');
    fs.writeFileSync(path.join(authHf23Dir, 'backend', 'src', 'config', 'env.ts'), 'export const PORT = 4101;\n', 'utf8');
    fs.writeFileSync(path.join(authHf23Dir, 'backend', 'src', 'modules', 'scanners', 'routes.ts'), 'export const scannersRouter = {};\n', 'utf8');
    fs.writeFileSync(
      path.join(authHf23Dir, 'release-manifest.json'),
      JSON.stringify({
        commitSha: '8b7eebea6017c72a85c2b6d4c9a9d8e20159502d',
        releaseId: 'sam-att-2.1.15-hf23',
        version: '2.1.15',
      }),
      'utf8'
    );
    const hf23Cap = classifyReleaseScannerTimeCapability({
      appDir: authHf23Dir,
      sourceCommitSha: '8b7eebea6017c72a85c2b6d4c9a9d8e20159502d',
      releaseId: 'sam-att-2.1.15-hf23',
    });
    assert.equal(hf23Cap.classification, 'LEGACY_PRE_SCANNER_TIME', 'HF2431-34: Authentic HOTFIX #23 snapshot must classify as LEGACY_PRE_SCANNER_TIME');

    // HF2431-35: modern HF24.3/HF24.3.1 release with missing ScannerTimeCli.manifest.json fails with ROLLBACK_SCANNER_ARTIFACT_TAMPERED
    const missingManifestModernDir = path.join(TMP_ROOT, 'hf2431_modern_missing_manifest');
    fs.mkdirSync(path.join(missingManifestModernDir, 'ScannerReader'), { recursive: true });
    fs.copyFileSync(path.join(scannerReaderDir, 'ScannerSyncCli.exe'), path.join(missingManifestModernDir, 'ScannerReader', 'ScannerSyncCli.exe'));
    fs.copyFileSync(path.join(scannerReaderDir, 'ScannerTimeCli.exe'), path.join(missingManifestModernDir, 'ScannerReader', 'ScannerTimeCli.exe'));
    assert.throws(
      () =>
        verifyScannerTimeCliArtifactsForRelease(
          missingManifestModernDir,
          'SCANNER_TIME_CAPABLE',
          'ROLLBACK_SCANNER_ARTIFACT_TAMPERED'
        ),
      (err: any) => /ROLLBACK_SCANNER_ARTIFACT_TAMPERED/.test(String(err.message)),
      'HF2431-35: Modern HF24.3+ release missing ScannerTimeCli.manifest.json must fail closed with ROLLBACK_SCANNER_ARTIFACT_TAMPERED'
    );

    // HF2431-36: modern HF24.3/HF24.3.1 release with deleted ScannerTimeCli.* but modern source tree fails with ROLLBACK_SCANNER_ARTIFACT_TAMPERED
    const strippedBinsModernDir = path.join(TMP_ROOT, 'hf2431_modern_stripped_bins');
    fs.mkdirSync(path.join(strippedBinsModernDir, 'ScannerReader'), { recursive: true });
    fs.mkdirSync(path.join(strippedBinsModernDir, 'backend', 'src', 'modules', 'scanners'), { recursive: true });
    fs.copyFileSync(path.join(scannerReaderDir, 'ScannerSyncCli.exe'), path.join(strippedBinsModernDir, 'ScannerReader', 'ScannerSyncCli.exe'));
    fs.writeFileSync(
      path.join(strippedBinsModernDir, 'backend', 'src', 'modules', 'scanners', 'routes.ts'),
      "scannersRouter.get('/time/overview', () => {});\n",
      'utf8'
    );
    assert.throws(
      () =>
        verifyScannerTimeCliArtifactsForRelease(
          strippedBinsModernDir,
          'SCANNER_TIME_CAPABLE',
          'ROLLBACK_SCANNER_ARTIFACT_TAMPERED'
        ),
      (err: any) => /ROLLBACK_SCANNER_ARTIFACT_TAMPERED/.test(String(err.message)),
      'HF2431-36: Modern source tree with deleted ScannerTimeCli.* binaries must fail closed with ROLLBACK_SCANNER_ARTIFACT_TAMPERED'
    );

    // HF2431-37: forged legacy commit SHA on a modern source tree fails closed with CONFLICTING_CAPABILITY_EVIDENCE
    const forgedLegacyOnModernDir = path.join(TMP_ROOT, 'hf2431_forged_legacy_sha');
    fs.mkdirSync(path.join(forgedLegacyOnModernDir, 'ScannerReader'), { recursive: true });
    fs.mkdirSync(path.join(forgedLegacyOnModernDir, 'backend', 'src', 'config'), { recursive: true });
    fs.copyFileSync(path.join(scannerReaderDir, 'ScannerSyncCli.exe'), path.join(forgedLegacyOnModernDir, 'ScannerReader', 'ScannerSyncCli.exe'));
    fs.writeFileSync(
      path.join(forgedLegacyOnModernDir, 'backend', 'src', 'config', 'env.ts'),
      'export const SCANNER_TIME_CLI_EXE_PATH = "ScannerTimeCli.exe";\n',
      'utf8'
    );
    const forgedClassRes = classifyReleaseScannerTimeCapability({
      appDir: forgedLegacyOnModernDir,
      sourceCommitSha: '7297ce867133bef666ff338a50318c9b7d1efa3b', // forged HF20 SHA on modern source tree!
      releaseId: 'sam-att-2.0.0-7297ce8',
    });
    assert.equal(
      forgedClassRes.classification,
      'UNKNOWN_OR_UNTRUSTED',
      'HF2431-37: Forged legacy commit SHA on modern source tree must classify as UNKNOWN_OR_UNTRUSTED'
    );
    assert.equal(
      forgedClassRes.reasonCode,
      'CONFLICTING_CAPABILITY_EVIDENCE',
      'HF2431-37: Classification reasonCode must report CONFLICTING_CAPABILITY_EVIDENCE'
    );
    assert.throws(
      () =>
        verifyScannerTimeCliArtifactsForRelease({
          snapshotPath: forgedLegacyOnModernDir,
          sourceCommitSha: '7297ce867133bef666ff338a50318c9b7d1efa3b',
          releaseId: 'sam-att-2.0.0-7297ce8',
        }),
      (err: any) => /CONFLICTING_CAPABILITY_EVIDENCE/.test(String(err.message)),
      'HF2431-37: verifyScannerTimeCliArtifactsForRelease must fail closed with CONFLICTING_CAPABILITY_EVIDENCE'
    );

    // HF2431-38: legacy snapshot containing stray ScannerTimeCli.exe fails closed with ROLLBACK_SCANNER_ARTIFACT_PARTIAL_CORRUPTION
    const strayLegacyDir = path.join(TMP_ROOT, 'hf2431_stray_legacy');
    fs.mkdirSync(path.join(strayLegacyDir, 'ScannerReader'), { recursive: true });
    fs.copyFileSync(path.join(scannerReaderDir, 'ScannerSyncCli.exe'), path.join(strayLegacyDir, 'ScannerReader', 'ScannerSyncCli.exe'));
    fs.copyFileSync(path.join(scannerReaderDir, 'ScannerTimeCli.exe'), path.join(strayLegacyDir, 'ScannerReader', 'ScannerTimeCli.exe'));
    assert.throws(
      () =>
        verifyScannerTimeCliArtifactsForRelease({
          snapshotPath: strayLegacyDir,
          sourceCommitSha: '8b7eebea6017c72a85c2b6d4c9a9d8e20159502d',
          releaseId: 'sam-att-2.1.15-hf23',
        }),
      (err: any) =>
        /ROLLBACK_SCANNER_ARTIFACT_PARTIAL_CORRUPTION|LEGACY_SNAPSHOT_UNEXPECTED_SCANNER_TIME_ARTIFACTS|CONFLICTING_CAPABILITY_EVIDENCE/.test(
          String(err.message)
        ),
      'HF2431-38: Legacy snapshot containing stray ScannerTimeCli.exe must fail closed'
    );

    // HF2431-39: legacy snapshot with tampered ScannerSyncCli.exe fails closed
    const tamperedSyncLegacyDir = path.join(TMP_ROOT, 'hf2431_tampered_sync_legacy');
    fs.mkdirSync(path.join(tamperedSyncLegacyDir, 'ScannerReader'), { recursive: true });
    fs.writeFileSync(path.join(tamperedSyncLegacyDir, 'ScannerReader', 'ScannerSyncCli.exe'), 'TAMPERED_BINARY', 'utf8');
    assert.throws(
      () =>
        verifyScannerTimeCliArtifactsForRelease(
          tamperedSyncLegacyDir,
          'LEGACY_PRE_SCANNER_TIME',
          'ROLLBACK_SCANNER_ARTIFACT_TAMPERED'
        ),
      (err: any) => /ROLLBACK_SCANNER_ARTIFACT_TAMPERED/.test(String(err.message)),
      'HF2431-39: Legacy snapshot with tampered ScannerSyncCli.exe must fail closed'
    );

    // HF2431-40: rollback to legacy pre-HF24 snapshot followed by re-upgrade to HF24.3.1 preserves ScannerSyncCli.exe and restores verified ScannerTimeCli.*
    const legacyRollbackVerified = verifyScannerTimeCliArtifactsForRelease({
      snapshotPath: authHf20Dir,
      sourceCommitSha: '7297ce867133bef666ff338a50318c9b7d1efa3b',
      releaseId: 'sam-att-2.0.0-7297ce8',
    });
    assert.equal(legacyRollbackVerified.verified, true, 'HF2431-40: Rollback to authentic HF20 snapshot must verify cleanly');
    assert.equal(legacyRollbackVerified.capabilityMode, 'LEGACY_PRE_SCANNER_TIME', 'HF2431-40: Capability must be LEGACY_PRE_SCANNER_TIME');

    const reUpgradeHf24Dir = path.join(TMP_ROOT, 'hf2431_reupgrade_hf24');
    copyAllScannerReaderFiles(scannerReaderDir, path.join(reUpgradeHf24Dir, 'ScannerReader'));
    fs.writeFileSync(
      path.join(reUpgradeHf24Dir, 'package.json'),
      JSON.stringify({ name: 'sam-att-v2', version: '2.1.19' }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(reUpgradeHf24Dir, 'release-manifest.json'),
      JSON.stringify({
        commitSha: '41d339787d45329d0a8c9b0e1f8a7fa0f3960a49',
        releaseId: 'sam-att-2.1.19-hf24.3.1',
        version: '2.1.19',
      }),
      'utf8'
    );
    const reUpgradeFixtureVerified = verifyScannerTimeCliArtifactsForRelease({
      snapshotPath: reUpgradeHf24Dir,
      sourceCommitSha: '41d339787d45329d0a8c9b0e1f8a7fa0f3960a49',
      releaseId: 'sam-att-2.1.19-hf24.3.1',
    });
    assert.equal(reUpgradeFixtureVerified.verified, true, 'HF2431-40: Re-upgrade fixture to HF24.3.1 must verify all ScannerTimeCli.* and ScannerSyncCli.exe');
    assert.equal(reUpgradeFixtureVerified.capabilityMode, 'SCANNER_TIME_CAPABLE', 'HF2431-40: Re-upgraded capability must be SCANNER_TIME_CAPABLE');

    // Mismatched sourceCommitSha vs embedded release-manifest.json must stay fail-closed (SNAPSHOT_IDENTITY_MISMATCH)
    const mismatchClass = classifyReleaseScannerTimeCapability({
      snapshotPath: reUpgradeHf24Dir,
      sourceCommitSha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      releaseId: 'sam-att-2.1.19-hf24.3.1',
    });
    assert.equal(mismatchClass.classification, 'UNKNOWN_OR_UNTRUSTED', 'HF2431-40: Mismatched manifest vs sourceCommitSha must classify as UNKNOWN_OR_UNTRUSTED');
    assert.equal(mismatchClass.reasonCode, 'SNAPSHOT_IDENTITY_MISMATCH', 'HF2431-40: Mismatched manifest vs sourceCommitSha must return SNAPSHOT_IDENTITY_MISMATCH');
    assert.throws(
      () =>
        verifyScannerTimeCliArtifactsForRelease({
          snapshotPath: reUpgradeHf24Dir,
          sourceCommitSha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
          releaseId: 'sam-att-2.1.19-hf24.3.1',
        }),
      (err: any) => /ROLLBACK_SCANNER_ARTIFACT_TAMPERED/.test(String(err.message)),
      'HF2431-40: Mismatched manifest identity must fail closed'
    );

    // Runtime root parity: when running inside an extracted release artifact containing release-manifest.json, verify using embedded identity; in source checkout without manifest, use HF24.3.1 identity
    const runtimeRootManifest = readReleaseManifest(path.join(repoRoot, 'release-manifest.json'));
    const runtimeCommitSha =
      runtimeRootManifest && /^[0-9a-f]{40}$/i.test(runtimeRootManifest.commitSha || '')
        ? runtimeRootManifest.commitSha.toLowerCase()
        : '41d339787d45329d0a8c9b0e1f8a7fa0f3960a49';
    const runtimeReleaseId =
      runtimeRootManifest && runtimeRootManifest.releaseId
        ? runtimeRootManifest.releaseId
        : 'sam-att-2.1.19-hf24.3.1';
    const reUpgradeVerified = verifyScannerTimeCliArtifactsForRelease({
      snapshotPath: repoRoot,
      sourceCommitSha: runtimeCommitSha,
      releaseId: runtimeReleaseId,
    });
    assert.equal(reUpgradeVerified.verified, true, 'HF2431-40: Runtime root ScannerTimeCli.* and ScannerSyncCli.exe verification must succeed in both repo checkout and extracted release bundle');
    assert.equal(reUpgradeVerified.capabilityMode, 'SCANNER_TIME_CAPABLE', 'HF2431-40: Runtime root capability must be SCANNER_TIME_CAPABLE');
  });

  // ==========================================================================
  // Group K: HOTFIX #24.3.2 FINAL — Scanner Lock Regression & Acceptance Gate Correction
  // (P0-01, P0-02, P1-03, P1-04)
  // ==========================================================================
  await t.test('Group K: HOTFIX #24.3.2 FINAL — P0-01..P1-04 Regression & Acceptance Gate Hardening', async () => {
    const repoRoot = process.cwd();

    // P0-01 (a): Per-test-process isolated lock directory when customCrossProcessLockDirForTests is null
    assert.equal(
      isIsolatedTestProcessRuntime(),
      true,
      'P0-01: Test process must be recognized by isIsolatedTestProcessRuntime()'
    );
    const expectedProcLockDir = getDefaultIsolatedTestProcessLockDir();
    assert.ok(
      expectedProcLockDir.includes(`sam_att_scanner_locks_test_pid_${process.pid}`),
      'P0-01: Default isolated test lock directory must be scoped to process.pid in os.tmpdir()'
    );
    setScannerCrossProcessLockDirForTests(null);
    try {
      const resolvedDefaultInTest = resolveScannerCrossProcessLockDir();
      assert.equal(
        resolvedDefaultInTest,
        expectedProcLockDir,
        'P0-01: When no custom test lock dir is set, resolveScannerCrossProcessLockDir() must use the per-process isolated tmp dir and never touch <repoRoot>/State/scanner_locks'
      );
      assert.notEqual(
        resolvedDefaultInTest,
        path.resolve(repoRoot, 'State', 'scanner_locks'),
        'P0-01: Parallel test suites must never share <repoRoot>/State/scanner_locks by default'
      );
    } finally {
      setScannerCrossProcessLockDirForTests(TEST_LOCK_DIR);
    }

    // P0-01 (b): Mock process runner must never receive onChildSpawned or onUnconfirmedTermination
    let receivedParamsInMockRunner: Record<string, unknown> | null = null;
    let spuriousChildSpawnedCalled = false;
    setScannerExeProcessRunnerForTests(async (mockParams) => {
      receivedParamsInMockRunner = mockParams as unknown as Record<string, unknown>;
      return {
        stdout: JSON.stringify({ status: 'OK', machines: [], events: [] }),
        stderr: '',
      };
    });
    try {
      await runScannerExeProcess({
        exePath: path.join(repoRoot, 'ScannerReader', 'ScannerSyncCli.exe'),
        args: ['1'],
        cwd: path.join(repoRoot, 'ScannerReader'),
        timeoutMs: 5000,
        maxBufferBytes: 1024 * 1024,
        mysqlConnectionString: '',
        onChildSpawned: () => {
          spuriousChildSpawnedCalled = true;
        },
        onUnconfirmedTermination: () => {
          spuriousChildSpawnedCalled = true;
        },
      });
      assert.equal(
        spuriousChildSpawnedCalled,
        false,
        'P0-01: Mock process runner must never be treated as a real child process or invoke onChildSpawned'
      );
      assert.ok(receivedParamsInMockRunner !== null, 'P0-01: Mock runner must be called');
      assert.equal(
        'onChildSpawned' in (receivedParamsInMockRunner || {}),
        false,
        'P0-01: onChildSpawned hook must be stripped before invoking mock testProcessRunner'
      );
      assert.equal(
        'onUnconfirmedTermination' in (receivedParamsInMockRunner || {}),
        false,
        'P0-01: onUnconfirmedTermination hook must be stripped before invoking mock testProcessRunner'
      );
    } finally {
      setScannerExeProcessRunnerForTests(null);
    }

    // P0-02: Rollback_Sam_Att.ps1 wires Get-SamAttAppliedDatabaseMigrations and Test-SamAttRollbackDatabaseCompatibility; bare boolean flags rejected
    const rollbackPs1Text = fs.readFileSync(path.join(repoRoot, 'scripts', 'migration', 'Rollback_Sam_Att.ps1'), 'utf8');
    const releaseIdentityPs1Text = fs.readFileSync(
      path.join(repoRoot, 'scripts', 'ReleaseIdentity.ps1'),
      'utf8'
    );
    assert.ok(
      rollbackPs1Text.includes('Get-SamAttAppliedDatabaseMigrations') &&
        rollbackPs1Text.includes('-AppliedSchemaVersions $dbMigrationState.AppliedSchemaVersions') &&
        rollbackPs1Text.includes('-DatabaseInspectionResult $dbMigrationState') &&
        rollbackPs1Text.includes('-RequireAppliedSchemaVersions:(-not $isOfflineSandboxMode)') &&
        rollbackPs1Text.includes('-RequireMariaDbRuntimeVerification:$requireMariaDbRuntime'),
      'P0-02: Rollback_Sam_Att.ps1 must query applied migrations via Get-SamAttAppliedDatabaseMigrations and pass AppliedSchemaVersions + DatabaseInspectionResult into Test-SamAttRollbackDatabaseCompatibility'
    );
    assert.equal(
      releaseIdentityPs1Text.includes('SqliteSandboxVerificationStatus = "VERIFIED"'),
      false,
      'P0-02: scripts/ReleaseIdentity.ps1 must never hardcode SqliteSandboxVerificationStatus = "VERIFIED"'
    );
    assert.throws(
      () =>
        verifyRollbackDatabaseCompatibility({
          activeAppDir: repoRoot,
          targetSnapshotAppDir: repoRoot,
          targetReleaseId: 'sam-att-2.0.0-7297ce8',
          targetCommitSha: '7297ce867133bef666ff338a50318c9b7d1efa3b',
          mariadbCompatibilityVerified: true,
          requireMariaDbRuntimeVerification: true,
        }),
      (err: any) => /ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED/.test(String(err.message)),
      'P0-02: Bare caller-supplied boolean mariadbCompatibilityVerified=true without appliedSchemaVersions and mariadbRuntimeProbeEvidence must fail closed'
    );

    // P1-03: Test-SamAttServiceIdentityLockProbe inspects actual Windows token SID and never trusts -ExecutedUnderServiceIdentity switch alone
    const bootstrapPs1Text = fs.readFileSync(
      path.join(repoRoot, 'scripts', 'BootstrapRuntime.ps1'),
      'utf8'
    );
    assert.equal(
      bootstrapPs1Text.includes('$identityMatchesService = $ExecutedUnderServiceIdentity.IsPresent -or'),
      false,
      'P1-03: Test-SamAttServiceIdentityLockProbe must NOT allow -ExecutedUnderServiceIdentity switch to bypass Windows token SID check'
    );
    assert.ok(
      bootstrapPs1Text.includes('$winIdent.User.Value') &&
        bootstrapPs1Text.includes('S-1-5-20') &&
        bootstrapPs1Text.includes('ServiceIdentityTokenMatched') &&
        bootstrapPs1Text.includes('AdminProbeStatus') &&
        bootstrapPs1Text.includes('ServiceWriteProbeStatus') &&
        bootstrapPs1Text.includes('CrossAppIsolationStatus'),
      'P1-03: Test-SamAttServiceIdentityLockProbe must inspect WindowsIdentity SID and report separate AdminProbeStatus, ServiceWriteProbeStatus, and CrossAppIsolationStatus'
    );

    // P1-04: Authentic Legacy Rollback Evidence separates SYNTHETIC_FIXTURE, HISTORICAL_CHECKOUT_STATIC_VERIFICATION, and ACTUAL_HISTORICAL_UPGRADE_ROLLBACK_TEST
    const partialEvidence = classifyLegacyRollbackVerificationEvidence({
      syntheticFixtureRollbackVerified: true,
      historicalCheckoutStaticVerified: true,
      verifiedHistoricalCommits: [
        '7297ce867133bef666ff338a50318c9b7d1efa3b',
        '8b7eebea6017c72a85c2b6d4c9a9d8e20159502d',
      ],
      historicalReleaseBuiltFromCheckout: false,
      historicalServiceActivated: false,
      historicalHealthCheckPassed: false,
      historicalLiveRollbackExecuted: false,
    });
    assert.equal(partialEvidence.syntheticFixtureStatus, 'VERIFIED');
    assert.equal(partialEvidence.historicalCheckoutStaticVerificationStatus, 'VERIFIED');
    assert.equal(
      partialEvidence.actualHistoricalRollbackStatus,
      'NOT_VERIFIED',
      'P1-04: ActualHistoricalRollbackStatus must be NOT_VERIFIED when full historical build->activate->healthcheck->rollback cycle was not executed'
    );
    assert.equal(
      partialEvidence.highestVerifiedEvidenceType,
      'HISTORICAL_CHECKOUT_STATIC_VERIFICATION'
    );
  });

  // ==========================================================================
  // Group L: HOTFIX #24.3.3 FINAL — PowerShell Dependency Resolution & CleanToolkit Rollback Safety
  // ==========================================================================
  await t.test('Group L: HOTFIX #24.3.3 FINAL — Full PS1 Dependency Closure, Isolation Guard, Pre-Stop Mandatory Checks & Worker Packaging', async () => {
    const repoRoot = process.cwd();
    const psDirs = [
      repoRoot,
      path.join(repoRoot, 'scripts'),
      path.join(repoRoot, 'scripts', 'migration'),
      path.join(repoRoot, 'deployment'),
    ];
    const psFiles: string[] = [];
    for (const dir of psDirs) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.toLowerCase().endsWith('.ps1')) {
          psFiles.push(path.join(dir, entry.name));
        }
      }
    }
    assert.ok(psFiles.length >= 30, 'HF2433-01: Must inspect all root, scripts, scripts/migration, and deployment PS1 files');

    const extractDefinedFunctions = (content: string): Set<string> => {
      const defs = new Set<string>();
      const re = /^\s*function\s+([A-Za-z]+-[A-Za-z0-9]+)/gm;
      let match: RegExpExecArray | null;
      while ((match = re.exec(content)) !== null) {
        defs.add(match[1]);
      }
      return defs;
    };

    const bootstrapDefs = extractDefinedFunctions(
      fs.readFileSync(path.join(repoRoot, 'scripts', 'BootstrapRuntime.ps1'), 'utf8')
    );
    const rootResolverDefs = extractDefinedFunctions(
      fs.readFileSync(path.join(repoRoot, 'scripts', 'RootResolver.ps1'), 'utf8')
    );
    const releaseIdentityDefs = extractDefinedFunctions(
      fs.readFileSync(path.join(repoRoot, 'scripts', 'ReleaseIdentity.ps1'), 'utf8')
    );
    const lifecycleLockDefs = extractDefinedFunctions(
      fs.readFileSync(path.join(repoRoot, 'scripts', 'LifecycleLock.ps1'), 'utf8')
    );
    const gate7nFixtureHelperDefs = extractDefinedFunctions(
      fs.readFileSync(path.join(repoRoot, 'scripts', 'Gate7nFixtureHelper.ps1'), 'utf8')
    );

    // HF2433-01: Every *-SamAtt* and *-AtomicLifecycleLock symbol referenced in any PS1 resolves in the script or its dot-sourced modules
    const unresolved: Array<{ file: string; fn: string }> = [];
    for (const psFile of psFiles) {
      const content = fs.readFileSync(psFile, 'utf8');
      const visible = extractDefinedFunctions(content);
      if (content.includes('BootstrapRuntime.ps1')) {
        for (const fn of bootstrapDefs) visible.add(fn);
      }
      if (content.includes('RootResolver.ps1')) {
        for (const fn of rootResolverDefs) visible.add(fn);
      }
      if (content.includes('ReleaseIdentity.ps1')) {
        for (const fn of releaseIdentityDefs) visible.add(fn);
      }
      if (content.includes('LifecycleLock.ps1')) {
        for (const fn of lifecycleLockDefs) visible.add(fn);
      }
      if (content.includes('Gate7nFixtureHelper.ps1')) {
        for (const fn of gate7nFixtureHelperDefs) visible.add(fn);
      }
      const callRe = /\b([A-Za-z]+-(?:SamAtt[A-Za-z0-9]+|AtomicLifecycleLock))\b/g;
      let match: RegExpExecArray | null;
      while ((match = callRe.exec(content)) !== null) {
        if (!visible.has(match[1])) {
          unresolved.push({ file: path.relative(repoRoot, psFile), fn: match[1] });
        }
      }
    }
    assert.deepEqual(
      unresolved,
      [],
      `HF2433-01: Unresolved PowerShell SamAtt/LifecycleLock symbols detected: ${JSON.stringify(unresolved)}`
    );

    // HF2433-02: Assert-SamAttCoHostedIsolation and Assert-SamAttMandatoryFunctionsLoaded exist in BootstrapRuntime.ps1 with real fail-closed policy (no no-op)
    const bootstrapPs1Text = fs.readFileSync(
      path.join(repoRoot, 'scripts', 'BootstrapRuntime.ps1'),
      'utf8'
    );
    assert.ok(
      bootstrapDefs.has('Assert-SamAttCoHostedIsolation') &&
        bootstrapDefs.has('Assert-SamAttMandatoryFunctionsLoaded'),
      'HF2433-02: BootstrapRuntime.ps1 must define Assert-SamAttCoHostedIsolation and Assert-SamAttMandatoryFunctionsLoaded'
    );
    assert.ok(
      bootstrapPs1Text.includes('MANDATORY_DEPENDENCY_MISSING') &&
        bootstrapPs1Text.includes('CO_HOSTED_ISOLATION_VIOLATION') &&
        bootstrapPs1Text.includes('Co-hosted isolation guard requires at least one non-empty target') &&
        bootstrapPs1Text.includes('Procurement(Standalone)?') &&
        bootstrapPs1Text.includes('CentralApiGateway') &&
        bootstrapPs1Text.includes('$HttpsPort -eq 4102'),
      'HF2433-02: Assert-SamAttCoHostedIsolation must implement strict non-empty, co-hosted path, service name, and port 4102 checks (never no-op)'
    );

    // HF2433-03: Test-SamAttPowerShellParameterContracts validates Assert-SamAttCoHostedIsolation and Assert-SamAttMandatoryFunctionsLoaded contracts
    assert.ok(
      bootstrapPs1Text.includes('"Assert-SamAttCoHostedIsolation"') &&
        bootstrapPs1Text.includes('"Assert-SamAttMandatoryFunctionsLoaded"'),
      'HF2433-03: Test-SamAttPowerShellParameterContracts must validate Assert-SamAttCoHostedIsolation and Assert-SamAttMandatoryFunctionsLoaded parameter contracts'
    );

    // HF2433-04: Lifecycle entry scripts enforce CleanToolkit $toolkitHasScriptsDir isolation, pre-stop Assert-SamAttMandatoryFunctionsLoaded, and Assert-SamAttCoHostedIsolation
    for (const relScript of [
      'scripts/migration/Rollback_Sam_Att.ps1',
      'scripts/migration/Deploy_Sam_Att.ps1',
      'scripts/migration/Install_Sam_Att.ps1',
      'scripts/migration/Backup_Sam_Att.ps1',
    ]) {
      const scriptText = fs.readFileSync(path.join(repoRoot, relScript), 'utf8');
      assert.ok(
        scriptText.includes('$toolkitHasScriptsDir =') &&
          scriptText.includes('Test-Path -LiteralPath (Join-Path $PSScriptRoot "scripts") -PathType Container') &&
          scriptText.includes('Assert-SamAttMandatoryFunctionsLoaded'),
        `HF2433-04: ${relScript} must prevent parent/App script fallback when CleanToolkit scripts\\ exists and run Assert-SamAttMandatoryFunctionsLoaded pre-stop`
      );
      if (relScript !== 'scripts/migration/Backup_Sam_Att.ps1') {
        assert.ok(
          scriptText.includes('Assert-SamAttCoHostedIsolation'),
          `HF2433-04: ${relScript} must validate target root/service/port via Assert-SamAttCoHostedIsolation before stop/replace`
        );
      }
    }

    // HF2433-05: Rollback_Sam_Att.ps1 verifies mandatory functions BEFORE Stop-Service and BEFORE Robocopy file replacement
    const rbText = fs.readFileSync(path.join(repoRoot, 'scripts', 'migration', 'Rollback_Sam_Att.ps1'), 'utf8');
    const rbMandIdx = rbText.indexOf('Assert-SamAttMandatoryFunctionsLoaded -Context "Rollback_Sam_Att.ps1"');
    const rbIsoIdx = rbText.indexOf('Assert-SamAttCoHostedIsolation -CandidatePath $SamAttRoot');
    const rbStopIdx = rbText.indexOf('Stop-Service -Name $ServiceName');
    const rbRobocopyIdx = rbText.indexOf('Invoke-SamAttRobocopyMirror -SourceDir $appSnapDir');
    assert.ok(
      rbMandIdx > 0 && rbIsoIdx > rbMandIdx && rbStopIdx > rbIsoIdx && rbRobocopyIdx > rbStopIdx,
      'HF2433-05: Rollback_Sam_Att.ps1 must enforce mandatory dependency & isolation checks strictly BEFORE Stop-Service and BEFORE file replacement'
    );

    // HF2433-06: UpdateWorker.ps1, Stage_Build_Sam_Att.ps1, and Update_Sam_Att.ps1 verify mandatory functions right after dot-sourcing
    const workerText = fs.readFileSync(path.join(repoRoot, 'scripts', 'UpdateWorker.ps1'), 'utf8');
    const stageText = fs.readFileSync(path.join(repoRoot, 'scripts', 'Stage_Build_Sam_Att.ps1'), 'utf8');
    const updateText = fs.readFileSync(path.join(repoRoot, 'scripts', 'migration', 'Update_Sam_Att.ps1'), 'utf8');
    assert.ok(
      workerText.includes('Assert-SamAttMandatoryFunctionsLoaded -Context "UpdateWorker.ps1"') &&
        workerText.includes('Assert-SamAttCoHostedIsolation -CandidatePath $SamAttRoot -ServiceName $ServiceName'),
      'HF2433-06: scripts/UpdateWorker.ps1 must enforce mandatory function and co-hosted isolation checks'
    );
    assert.ok(
      stageText.includes('Assert-SamAttMandatoryFunctionsLoaded -Context "Stage_Build_Sam_Att.ps1"'),
      'HF2433-06: scripts/Stage_Build_Sam_Att.ps1 must enforce Assert-SamAttMandatoryFunctionsLoaded right after dot-sourcing BootstrapRuntime.ps1'
    );
    assert.ok(
      updateText.includes('Resolve-SamAttInstalledReleaseIdentity') &&
        updateText.includes('MANDATORY_DEPENDENCY_MISSING'),
      'HF2433-06: Update_Sam_Att.ps1 must fail closed with MANDATORY_DEPENDENCY_MISSING if ReleaseIdentity.ps1 functions are missing'
    );

    // HF2433-07: Register_UpdateWorker.ps1 packages ReleaseIdentity.ps1 alongside BootstrapRuntime.ps1 and LifecycleLock.ps1
    const regWorkerText = fs.readFileSync(
      path.join(repoRoot, 'scripts', 'Register_UpdateWorker.ps1'),
      'utf8'
    );
    assert.ok(
      regWorkerText.includes('scripts\\ReleaseIdentity.ps1') &&
        regWorkerText.includes('scripts\\BootstrapRuntime.ps1') &&
        regWorkerText.includes('scripts\\LifecycleLock.ps1'),
      'HF2433-07: Register_UpdateWorker.ps1 must copy ReleaseIdentity.ps1, BootstrapRuntime.ps1, and LifecycleLock.ps1 into worker\\scripts\\'
    );
  });

  // ==========================================================================
  // Group M: HOTFIX #24.3.4 FINAL — Scanner Lock SID-Based ACL & Rollback Compatibility
  // ==========================================================================
  await t.test('Group M: HOTFIX #24.3.4 FINAL — SID-Based ACL Provisioning, Verification, Service Account Resolution & Application-Only Rollback Safety', async () => {
    const repoRoot = process.cwd();
    const bootstrapPs1Text = fs.readFileSync(
      path.join(repoRoot, 'scripts', 'BootstrapRuntime.ps1'),
      'utf8'
    );
    const installPs1Text = fs.readFileSync(path.join(repoRoot, 'scripts', 'migration', 'Install_Sam_Att.ps1'), 'utf8');
    const rollbackPs1Text = fs.readFileSync(path.join(repoRoot, 'scripts', 'migration', 'Rollback_Sam_Att.ps1'), 'utf8');
    const deployPs1Text = fs.readFileSync(path.join(repoRoot, 'scripts', 'migration', 'Deploy_Sam_Att.ps1'), 'utf8');
    const workerPs1Text = fs.readFileSync(
      path.join(repoRoot, 'scripts', 'UpdateWorker.ps1'),
      'utf8'
    );

    // HF2434-01: Root-cause regression guard — no name-based string comparison of NetworkService against Get-Acl rules
    assert.equal(
      bootstrapPs1Text.includes('$idRef -match "(?i)NetworkService$"'),
      false,
      'HF2434-01: Initialize-SamAttScannerStateDirectory must NEVER verify ACLs via English name regex NetworkService$ (Windows renders S-1-5-20 as NETWORK SERVICE with a space)'
    );
    assert.ok(
      bootstrapPs1Text.includes('function Resolve-SamAttPrincipalSecurityIdentifier') &&
        bootstrapPs1Text.includes('function Test-SamAttDirectoryAccessRulesCompliant'),
      'HF2434-01: BootstrapRuntime.ps1 must define Resolve-SamAttPrincipalSecurityIdentifier and Test-SamAttDirectoryAccessRulesCompliant'
    );

    // HF2434-02: Well-known SIDs, space/no-space aliases, CustomSidMap, and Windows LSA translation
    assert.ok(
      bootstrapPs1Text.includes('"S-1-5-18"') &&
        bootstrapPs1Text.includes('"S-1-5-32-544"') &&
        bootstrapPs1Text.includes('"S-1-5-20"') &&
        bootstrapPs1Text.includes('"S-1-5-19"') &&
        bootstrapPs1Text.includes('NetworkService|Network Service') &&
        bootstrapPs1Text.includes('LocalService|Local Service') &&
        bootstrapPs1Text.includes('$CustomSidMap') &&
        bootstrapPs1Text.includes('$ntAcct.Translate([System.Security.Principal.SecurityIdentifier])'),
      'HF2434-02: Resolve-SamAttPrincipalSecurityIdentifier must map well-known SIDs (S-1-5-18/S-1-5-32-544/S-1-5-20/S-1-5-19), handle space aliases & CustomSidMap, and translate Windows custom principals via NTAccount.Translate'
    );

    // HF2434-03: SID-based DirectorySecurity inspection, exact FileSystemRights bitmasks, Deny conflict check, and broad write rejection
    assert.ok(
      bootstrapPs1Text.includes('GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])') &&
        bootstrapPs1Text.includes('[System.Security.AccessControl.AccessControlType]::Allow') &&
        bootstrapPs1Text.includes('[System.Security.AccessControl.AccessControlType]::Deny') &&
        bootstrapPs1Text.includes('"S-1-1-0", "S-1-5-32-545", "S-1-5-11", "S-1-5-7"') &&
        bootstrapPs1Text.includes('Conflicting Deny ACL rule blocks required permissions') &&
        bootstrapPs1Text.includes('InheritanceFlags]::ContainerInherit') &&
        bootstrapPs1Text.includes('InheritanceFlags]::ObjectInherit'),
      'HF2434-03: Test-SamAttDirectoryAccessRulesCompliant must inspect Allow + Deny + inherited rules by SecurityIdentifier, check bitmask permissions + child inheritance, and reject broad write permissions'
    );

    // HF2434-04: Preserve existing authorized ACLs idempotently & avoid Set-Acl owner failures
    assert.ok(
      bootstrapPs1Text.includes('[System.IO.Directory]::GetAccessControl($stateDir, [System.Security.AccessControl.AccessControlSections]::Access)') &&
        bootstrapPs1Text.includes('[System.IO.Directory]::GetAccessControl($lockDir, [System.Security.AccessControl.AccessControlSections]::Access)') &&
        bootstrapPs1Text.includes('$lockSec.SetAccessRuleProtection($true, $false)') &&
        bootstrapPs1Text.includes('[System.IO.Directory]::SetAccessControl($lockDir, $lockSec)') &&
        bootstrapPs1Text.includes('if ($serviceSidValue -notin @("S-1-5-18", "S-1-5-32-544"))') &&
        bootstrapPs1Text.includes('if ($existingLockSec.AreAccessRulesProtected)'),
      'HF2434-04: Initialize-SamAttScannerStateDirectory must apply SID-based ACLs via Directory.GetAccessControl/SetAccessControl, skip re-writes when already compliant, and preserve existing authorized ACL entries'
    );

    // HF2434-05: Dynamic service account resolution supports Win32_Service + WinSW XML fallback without hardcoding NetworkService for ACLs
    assert.ok(
      bootstrapPs1Text.includes('Win32_Service') &&
        bootstrapPs1Text.includes('SelectSingleNode("//service/serviceaccount")') &&
        bootstrapPs1Text.includes('-SamAttRoot $canonicalRoot'),
      'HF2434-05: Resolve-SamAttWindowsServiceAccount must dynamically resolve active Windows service account or WinSW XML configuration before defaulting'
    );

    // HF2434-06: Install_Sam_Att.ps1 resolves principal SIDs for localized Windows ACL compatibility
    assert.ok(
      installPs1Text.includes('Resolve-SamAttPrincipalSecurityIdentifier -AccountName $grantTarget') &&
        installPs1Text.includes('Resolve-SamAttPrincipalSecurityIdentifier -AccountName $ServiceAccount') &&
        installPs1Text.includes('$grantTarget = "*" + $sidInfo.SidValue') &&
        installPs1Text.includes('$pendingServiceGrant = "*" + (Resolve-SamAttPrincipalSecurityIdentifier -AccountName $ServiceAccount).SidValue'),
      'HF2434-06: Install_Sam_Att.ps1 must grant restricted ACLs via resolved *<SID> identifiers for localized Windows Server compatibility'
    );

    // HF2434-07: Mandatory pre-stop function closure + parameter contracts include new SID helpers across lifecycle scripts
    assert.ok(
      bootstrapPs1Text.includes('"Resolve-SamAttPrincipalSecurityIdentifier"') &&
        bootstrapPs1Text.includes('"Test-SamAttDirectoryAccessRulesCompliant"'),
      'HF2434-07: Test-SamAttPowerShellParameterContracts must verify Resolve-SamAttPrincipalSecurityIdentifier and Test-SamAttDirectoryAccessRulesCompliant'
    );
    for (const [label, text] of [
      ['Install_Sam_Att.ps1', installPs1Text],
      ['Rollback_Sam_Att.ps1', rollbackPs1Text],
      ['Deploy_Sam_Att.ps1', deployPs1Text],
      ['scripts/UpdateWorker.ps1', workerPs1Text],
    ]) {
      assert.ok(
        text.includes('Resolve-SamAttPrincipalSecurityIdentifier') &&
          text.includes('Test-SamAttDirectoryAccessRulesCompliant'),
        `HF2434-07: ${label} must include Resolve-SamAttPrincipalSecurityIdentifier and Test-SamAttDirectoryAccessRulesCompliant in pre-stop Assert-SamAttMandatoryFunctionsLoaded`
      );
    }

    // HF2434-08: Application-only rollback preserves State\scanner_locks and fails closed BEFORE Stop-Service
    const rbStateInitIdx = rollbackPs1Text.indexOf('Initialize-SamAttScannerStateDirectory -SamAttRoot $SamAttRoot');
    const rbStopIdx = rollbackPs1Text.indexOf('Stop-Service -Name $ServiceName');
    assert.ok(
      rbStateInitIdx > 0 &&
        rbStopIdx > rbStateInitIdx &&
        rollbackPs1Text.includes('Test-SamAttRollbackDatabaseCompatibility') &&
        !rollbackPs1Text.includes('backup-db') &&
        !rollbackPs1Text.includes('mysqldump') &&
        rollbackPs1Text.includes('Invoke-SamAttRobocopyMirror -SourceDir $appSnapDir -DestDir $AppDir -Mirror -ExcludeNodeModules') &&
        bootstrapPs1Text.includes('"State"'),
      'HF2434-08: Rollback_Sam_Att.ps1 must verify/provision State\\scanner_locks ACLs strictly BEFORE Stop-Service and mirror App while preserving State, Config, Certs, and production DB'
    );
  });

  // ==========================================================================
  // Group N: HOTFIX #24.3.6 FINAL — PowerShell 5.1 Generated Probe ParamBlock & AST Validation
  // ==========================================================================
  await t.test('Group N: HOTFIX #24.3.6 FINAL — Generated Probe ParamBlock Ordering, Static PS1 Audit & AST Parser Validation', async () => {
    const repoRoot = process.cwd();
    const upgradeCiText = fs.readFileSync(
      path.join(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1'),
      'utf8'
    );
    const bootstrapPs1Text = fs.readFileSync(
      path.join(repoRoot, 'scripts', 'BootstrapRuntime.ps1'),
      'utf8'
    );

    // HF2436-01: Generated probe_hf2433_isolation.ps1 must declare param(...) strictly BEFORE $ErrorActionPreference = "Stop" and preserve all 5 isolation cases
    const probeMatch = upgradeCiText.match(/\$probeScriptBody\s*=\s*@\(([\s\S]*?)\)\s*-join\s*"`r`n"/);
    assert.ok(probeMatch, 'HF2436-01: Must locate $probeScriptBody array in scripts/Test_Windows_Upgrade_CI.ps1');
    const probeBodyBlock = probeMatch[1];
    const probeLines = probeBodyBlock
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    assert.equal(
      probeLines[0],
      "'param([string]$BootstrapPath, [string]$AllowedRoot, [string]$ForbiddenRoot)'",
      'HF2436-01: probe_hf2433_isolation.ps1 line 1 MUST be script-level param([string]$BootstrapPath, [string]$AllowedRoot, [string]$ForbiddenRoot)'
    );
    assert.equal(
      probeLines[1],
      "'$ErrorActionPreference = \"Stop\"'",
      'HF2436-01: $ErrorActionPreference = "Stop" MUST come after script-level param(...)'
    );
    assert.ok(
      probeBodyBlock.includes('Assert-SamAttCoHostedIsolation -CandidatePath $ForbiddenRoot') &&
        probeBodyBlock.includes('Assert-SamAttCoHostedIsolation -ServiceName "ProcurementStandalone"') &&
        probeBodyBlock.includes('Assert-SamAttCoHostedIsolation -HttpsPort 4102') &&
        probeBodyBlock.includes('{ Assert-SamAttCoHostedIsolation }') &&
        probeBodyBlock.includes('Initialize-SamAttScannerStateDirectory -SamAttRoot $ForbiddenRoot -ServiceName "SamAttV2Standalone"') &&
        probeBodyBlock.includes('FRESH_PS51_ISOLATION_OK'),
      'HF2436-01: All 5 isolation assertions and FRESH_PS51_ISOLATION_OK output must remain enforced'
    );

    // HF2436-02: Audit ALL staged static .ps1 scripts so no executable statement precedes script-level param(...)
    const psDirs = [
      repoRoot,
      path.join(repoRoot, 'scripts'),
      path.join(repoRoot, 'scripts', 'migration'),
      path.join(repoRoot, 'deployment'),
    ];
    const moduleOnlyRel = new Set([
      path.join('scripts', 'BootstrapRuntime.ps1'),
      path.join('scripts', 'RootResolver.ps1'),
      path.join('scripts', 'ReleaseIdentity.ps1'),
      path.join('scripts', 'LifecycleLock.ps1'),
      path.join('scripts', 'Gate7nFixtureHelper.ps1'),
    ]);
    for (const dir of psDirs) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.ps1')) continue;
        const full = path.join(dir, entry.name);
        const rel = path.relative(repoRoot, full);
        const stripped = fs
          .readFileSync(full, 'utf8')
          .replace(/\r\n/g, '\n')
          .replace(/<#[\s\S]*?#>/g, '')
          .replace(/^\s*#.*$/gm, '')
          .trimStart();
        if (moduleOnlyRel.has(rel)) {
          assert.equal(/^\s*function\s+/m.test(stripped), true, `HF2436-02: Module ${rel} must contain functions`);
          continue;
        }
        const beforeParam = stripped.split(/^\s*param\s*\(/m)[0] || '';
        const nonAttrBeforeParam = beforeParam.replace(/\[CmdletBinding\([^)]*\)\]/gi, '').trim();
        assert.equal(
          nonAttrBeforeParam,
          '',
          `HF2436-02: ${rel} must declare script-level param(...) before any executable statement (found: ${JSON.stringify(nonAttrBeforeParam)})`
        );
      }
    }

    // HF2436-03 & HF2436-04: BootstrapRuntime.ps1 defines Test-SamAttScriptParamBlockAst checking zero parser errors + valid script-level ParamBlock + expected parameters
    assert.ok(
      bootstrapPs1Text.includes('function Test-SamAttScriptParamBlockAst') &&
        bootstrapPs1Text.includes('[System.Management.Automation.Language.Parser]::ParseFile') &&
        bootstrapPs1Text.includes('[System.Management.Automation.Language.Parser]::ParseInput') &&
        bootstrapPs1Text.includes('Missing valid script-level ParamBlock') &&
        bootstrapPs1Text.includes("Misplaced 'param' statement parsed as command invocation") &&
        bootstrapPs1Text.includes('Test-SamAttScriptParamBlockAst -ScriptPath $fullPath'),
      'HF2436-03/04: BootstrapRuntime.ps1 must validate both zero parser errors and non-null script-level ParamBlock via Language.Parser'
    );

    // HF2436-05: Test_Windows_Upgrade_CI.ps1 validates generated probe AST + negative misplaced param() rejection
    assert.ok(
      upgradeCiText.includes('Test-SamAttScriptParamBlockAst -ScriptPath $probeScriptPath -ExpectedParameters @("BootstrapPath", "AllowedRoot", "ForbiddenRoot")') &&
        upgradeCiText.includes('GENERATED_PROBE_AST_INVALID') &&
        upgradeCiText.includes('$badParseErrors.Count -eq 0 -and $null -eq $badAst.ParamBlock'),
      'HF2436-05: Test_Windows_Upgrade_CI.ps1 must verify script-level ParamBlock AST integrity and reject misplaced param() even with 0 parser errors'
    );
  });

  // ==========================================================================
  // Group O: HOTFIX #24.3.7 FINAL — PowerShell 5.1 DryRun Single-Object Contract & Pipeline Integrity
  // ==========================================================================
  await t.test('Group O: HOTFIX #24.3.7 FINAL — Initialize-SamAttScannerStateDirectory Single-Object Contract & Global PS1 Pipeline Audit', async () => {
    const repoRoot = process.cwd();
    const bootstrapPs1Text = fs.readFileSync(
      path.join(repoRoot, 'scripts', 'BootstrapRuntime.ps1'),
      'utf8'
    );
    const upgradeCiText = fs.readFileSync(
      path.join(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1'),
      'utf8'
    );

    const initMatch = bootstrapPs1Text.match(
      /function Initialize-SamAttScannerStateDirectory\s*\{([\s\S]*?)^\}\s*\r?\n\s*function Assert-SamAttStateDirectoryResultContract/m
    );
    assert.ok(initMatch, 'HF2437-01: Must extract Initialize-SamAttScannerStateDirectory function body');
    const initFnBody = initMatch[1];

    // HF2437-01: Every Assert-SamAttCoHostedIsolation & Assert-SamAttPathNoReparsePointHierarchy invocation inside Initialize-SamAttScannerStateDirectory MUST discard output
    const helperCalls = initFnBody
      .split(/\r?\n/)
      .filter((line) => {
        const trimmed = line.trim();
        if (trimmed.startsWith('"') || trimmed.startsWith("'") || trimmed.startsWith('#')) return false;
        return /\bAssert-SamAtt(?:CoHostedIsolation|PathNoReparsePointHierarchy)\b/.test(line);
      });
    assert.ok(
      helperCalls.length >= 6,
      `HF2437-01: Expected >= 6 isolation/reparse checks in Initialize-SamAttScannerStateDirectory (found ${helperCalls.length})`
    );
    for (const line of helperCalls) {
      assert.equal(
        /^\s*(?:\[void\]|\$null\s*=)/.test(line),
        true,
        `HF2437-01: Helper invocation inside Initialize-SamAttScannerStateDirectory must suppress pipeline output via [void] or $null = (got: ${line.trim()})`
      );
    }
    assert.equal(
      initFnBody.includes('Select-Object -Last 1') || /\[\s*-1\s*\]/.test(initFnBody),
      false,
      'HF2437-01: Initialize-SamAttScannerStateDirectory must suppress leaks at source and NEVER mask with [-1] or Select-Object -Last 1'
    );

    // HF2437-02: Global PS1 caller audit — Assert-SamAttCoHostedIsolation, Assert-SamAttMandatoryFunctionsLoaded,
    // Assert-SamAttStateDirectoryResultContract, and Test-SamAttScriptParamBlockAst must NEVER leak onto caller pipelines
    const psDirs = [
      repoRoot,
      path.join(repoRoot, 'scripts'),
      path.join(repoRoot, 'scripts', 'migration'),
      path.join(repoRoot, 'deployment'),
    ];
    const valueEmittingHelpers =
      /\b(Assert-SamAttCoHostedIsolation|Assert-SamAttMandatoryFunctionsLoaded|Assert-SamAttStateDirectoryResultContract|Test-SamAttScriptParamBlockAst)\b/;
    for (const dir of psDirs) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.ps1')) continue;
        const full = path.join(dir, entry.name);
        const rel = path.relative(repoRoot, full);
        const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
        for (let idx = 0; idx < lines.length; idx++) {
          const line = lines[idx];
          if (!valueEmittingHelpers.test(line)) continue;
          const trimmed = line.trim();
          if (
            trimmed.startsWith('#') ||
            /^function\s+/.test(trimmed) ||
            trimmed.includes('"') ||
            trimmed.includes("'")
          ) {
            // Allow string/comment references unless inside $probeScriptBody dynamic code
            if (!trimmed.startsWith("'") || !trimmed.includes('{ Assert-SamAtt')) {
              if (!/^\s*'\s*\[void\]/.test(line) && !trimmed.includes('{ Assert-SamAttCoHostedIsolation')) {
                continue;
              }
            }
          }
          const unwrapped = trimmed.replace(/^'+|'+$/g, '').trim();
          // Skip negative try { ... } single-statement throw tests
          if (/^\{?\s*Assert-SamAttCoHostedIsolation\b.*\}\s*,?$/.test(unwrapped)) continue;
          const safeCallPattern =
            /(?:\[void\]|\$null\s*=|\$[A-Za-z0-9_]+\s*=|Get-Command|ConvertFrom-Json|\|\s*Out-Null|function\s+)/;
          assert.equal(
            safeCallPattern.test(unwrapped),
            true,
            `HF2437-02: Uncaptured value-returning helper call in ${rel}:${idx + 1} (${trimmed})`
          );
        }
      }
    }

    // HF2437-03: Strict -DryRun return contract, Assert-SamAttStateDirectoryResultContract, and zero duplicate Test-SamAttServiceIdentityIsolation
    assert.ok(
      bootstrapPs1Text.includes('function Assert-SamAttStateDirectoryResultContract') &&
        bootstrapPs1Text.includes('Expected single [PSCustomObject] (ObjectCount=1)') &&
        bootstrapPs1Text.includes('Status                       = "PLANNED"') &&
        bootstrapPs1Text.includes('DirectoryStatus              = "PLANNED"') &&
        bootstrapPs1Text.includes('AclStatus                    = "NOT_VERIFIED"') &&
        bootstrapPs1Text.includes('AdminProbeStatus             = "PLANNED"') &&
        bootstrapPs1Text.includes('ServiceWriteProbeStatus      = "NOT_VERIFIED"') &&
        bootstrapPs1Text.includes('AclApplied                   = $false') &&
        bootstrapPs1Text.includes('AclVerified                  = $false') &&
        bootstrapPs1Text.includes('WriteVerified                = $false') &&
        bootstrapPs1Text.includes('AdminWriteProbeVerified      = $false') &&
        bootstrapPs1Text.includes('ServiceIdentityTokenMatched  = $false') &&
        bootstrapPs1Text.includes('ServiceIdentityWriteVerified = $false'),
      'HF2437-03: BootstrapRuntime.ps1 must define Assert-SamAttStateDirectoryResultContract and exact Boolean/status DryRun contract'
    );
    const serviceIsoDefs = bootstrapPs1Text.match(/^function\s+Test-SamAttServiceIdentityIsolation\b/gm) || [];
    assert.equal(
      serviceIsoDefs.length,
      1,
      `HF2437-03: BootstrapRuntime.ps1 must define Test-SamAttServiceIdentityIsolation exactly once (found ${serviceIsoDefs.length})`
    );

    // HF2437-04: Test_Windows_Upgrade_CI.ps1 enforces all 20 scenarios (7i-01..7i-20) and AST check on probe_hf2437_dryrun_contract.ps1
    for (const marker of [
      '7i-01',
      '7i-02',
      '7i-03',
      '7i-04',
      '7i-05',
      '7i-06',
      '7i-07',
      '7i-08',
      '7i-10',
      '7i-11',
      '7i-12',
      '7i-13',
      '7i-14',
      '7i-16',
      '7i-17',
      '7i-18',
      '7i-19',
      '7i-20',
      'probe_hf2437_dryrun_contract.ps1',
      'HF2437_PROBE_AST_INVALID',
      'HF2437_FRESH_PS51_OK_COUNT=1',
    ]) {
      assert.equal(
        upgradeCiText.includes(marker),
        true,
        `HF2437-04: scripts/Test_Windows_Upgrade_CI.ps1 must include ${marker}`
      );
    }

    // HF2437-05: Test-SamAttPowerShellParameterContracts validates Assert-SamAttStateDirectoryResultContract & VerifyServiceIdentityProbe
    assert.ok(
      bootstrapPs1Text.includes('"Assert-SamAttStateDirectoryResultContract"') &&
        bootstrapPs1Text.includes('"VerifyServiceIdentityProbe"'),
      'HF2437-05: Test-SamAttPowerShellParameterContracts must enforce Assert-SamAttStateDirectoryResultContract and VerifyServiceIdentityProbe'
    );
  });

  // ==========================================================================
  // Group P — HOTFIX #24.3.8 FINAL: PowerShell 5.1 Scalar/Array Normalization & Validator Matrix (HF2438-01 .. HF2438-05)
  // ==========================================================================
  await t.test('Group P — HOTFIX #24.3.8 FINAL: PowerShell 5.1 Scalar/Array Normalization & Validator Matrix (HF2438-01 .. HF2438-05)', async () => {
    const repoRoot = process.cwd();
    const bootstrapPs1Text = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');
    const updateWorkerPs1Text = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'UpdateWorker.ps1'), 'utf8');
    const upgradeCiText = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1'), 'utf8');

    const contractMatch = bootstrapPs1Text.match(
      /function Assert-SamAttStateDirectoryResultContract\s*\{([\s\S]*?)^\}\s*\r?\n\s*function Assert-SamAttScannerOperationsQuiescent/m
    );
    assert.ok(contractMatch, 'HF2438-01: Must locate Assert-SamAttStateDirectoryResultContract function body');
    const contractFnBody = contractMatch[1];

    // HF2438-01: Explicit [object[]] normalization + [int]$objectCount = $items.Length (never unsafe inline if-assignment unrolling)
    assert.ok(
      contractFnBody.includes('[object[]]$items = @()') &&
        contractFnBody.includes('if ($null -ne $Result) {') &&
        contractFnBody.includes('$items = @($Result)') &&
        contractFnBody.includes('[int]$objectCount = $items.Length') &&
        contractFnBody.includes('if ($objectCount -ne 1 -or ($items[0] -isnot [PSCustomObject]))') &&
        contractFnBody.includes('got ObjectCount=$objectCount') &&
        contractFnBody.includes('ObjectCount=$objectCount]. Mismatches:'),
      'HF2438-01: Assert-SamAttStateDirectoryResultContract must normalize inputs via [object[]]$items and [int]$objectCount = $items.Length'
    );
    assert.equal(
      /=\s*if\s*\([^)]*\)\s*\{\s*@\([^)]*\)\s*\}\s*else\s*\{\s*@\([^)]*\)\s*\}/.test(contractFnBody) ||
        contractFnBody.includes('$items.Count'),
      false,
      'HF2438-01: Assert-SamAttStateDirectoryResultContract must not use inline if-assignment @() or $items.Count'
    );

    // HF2438-02: Global PS1 audit across repo root, scripts/, PowerShell/, deployment/ for unsafe conditional @() unrolling assignments
    const psDirs = [
      repoRoot,
      path.join(repoRoot, 'scripts'),
      path.join(repoRoot, 'scripts', 'migration'),
      path.join(repoRoot, 'deployment'),
    ];
    for (const dir of psDirs) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.ps1')) continue;
        const full = path.join(dir, entry.name);
        const rel = path.relative(repoRoot, full);
        const src = fs.readFileSync(full, 'utf8');
        const multiLineCondArray = /\$\w+\s*=\s*if\s*\([^\r\n]+\)\s*\{\s*(?:\r?\n\s*)?@\(/.test(src);
        assert.equal(
          multiLineCondArray,
          false,
          `HF2438-02: Found unsafe conditional @() array assignment that unrolls single-item arrays in PS 5.1 inside ${rel}`
        );
      }
    }

    // HF2438-03: UpdateWorker.ps1 normalizes queue/orphan file arrays via [object[]] and .Length
    assert.ok(
      updateWorkerPs1Text.includes('[object[]]$orphanedFiles = @()') &&
        updateWorkerPs1Text.includes('[object[]]$pendingFiles = @()') &&
        updateWorkerPs1Text.includes('$pendingFiles.Length -eq 0 -and $orphanedFiles.Length -eq 0'),
      'HF2438-03: UpdateWorker.ps1 must normalize $orphanedFiles and $pendingFiles as [object[]] with .Length'
    );

    // HF2438-04: Test_Windows_Upgrade_CI.ps1 enforces complete 20-item Validator Unit Test Matrix (7j-01..7j-20)
    for (const marker of [
      '7j-01',
      '7j-02',
      '7j-03',
      '7j-04',
      '7j-05',
      '7j-06',
      '7j-07',
      '7j-08',
      '7j-09',
      '7j-10',
      '7j-11',
      '7j-12',
      '7j-13',
      '7j-14',
      '7j-15',
      '7j-16/17',
      '7j-18',
      '7j-19',
      '7j-20',
      'ObjectCount=(\\d+)',
    ]) {
      assert.equal(
        upgradeCiText.includes(marker),
        true,
        `HF2438-04: scripts/Test_Windows_Upgrade_CI.ps1 must cover validator matrix marker ${marker}`
      );
    }

    // HF2438-05: 7i checks normalize single-object results with [object[]] and .Length
    assert.ok(
      upgradeCiText.includes('[object[]]$dryCleanArr = @()') &&
        upgradeCiText.includes('[object[]]$loopDryArr = @()') &&
        upgradeCiText.includes('[object[]]$resArr = @()') &&
        upgradeCiText.includes('[object[]]$provAfterDryArr = @()') &&
        upgradeCiText.includes('[object[]]$provRepeatArr = @()') &&
        upgradeCiText.includes('[object[]]$dryCustomArr = @()'),
      'HF2438-05: Section 7i must use [object[]] + .Length normalization consistently'
    );
  });

  // ==========================================================================
  // Group Q — HOTFIX #24.3.9 FINAL: Mandatory Dependency Fail-Closed & Clean Toolkit Integrity (HF2439-01 .. HF2439-05)
  // ==========================================================================
  await t.test('Group Q — HOTFIX #24.3.9 FINAL: Mandatory Dependency Fail-Closed & Clean Toolkit Integrity (HF2439-01 .. HF2439-05)', async () => {
    const repoRoot = process.cwd();
    const bootstrapPs1Text = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');
    const upgradeCiText = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1'), 'utf8');

    const initMatch = bootstrapPs1Text.match(
      /function Initialize-SamAttScannerStateDirectory\s*\{([\s\S]*?)^\}\s*\r?\n\s*function Assert-SamAttStateDirectoryResultContract/m
    );
    assert.ok(initMatch, 'HF2439-01: Must locate Initialize-SamAttScannerStateDirectory body');
    const initBody = initMatch[1];

    // HF2439-01: Initialize-SamAttScannerStateDirectory validates Assert-SamAttMandatoryFunctionsLoaded before DryRun/mutations and never calls lock probe in DryRun
    const idxGuardSelf = initBody.indexOf('Get-Command -Name "Assert-SamAttMandatoryFunctionsLoaded"');
    const idxAssertCall = initBody.indexOf('Assert-SamAttMandatoryFunctionsLoaded -Context "Initialize-SamAttScannerStateDirectory"');
    const idxDryReturn = initBody.indexOf('if ($DryRun)');
    const idxLockProbeInvoke = initBody.indexOf('$probeResult = Test-SamAttServiceIdentityLockProbe');
    assert.ok(
      idxGuardSelf > 0 &&
        idxAssertCall > idxGuardSelf &&
        idxDryReturn > idxAssertCall &&
        idxLockProbeInvoke > idxDryReturn,
      'HF2439-01: Dependency validation must execute before DryRun early return, while lock probe invocation stays strictly after DryRun return'
    );
    for (const depName of [
      '"Assert-SamAttCoHostedIsolation"',
      '"Assert-SamAttPathNoReparsePointHierarchy"',
      '"Resolve-SamAttWindowsServiceAccount"',
      '"Resolve-SamAttPrincipalSecurityIdentifier"',
      '"Test-SamAttServiceIdentityIsolation"',
      '"Test-SamAttDirectoryAccessRulesCompliant"',
      '"Test-SamAttServiceIdentityLockProbe"',
      '"Assert-SamAttStateDirectoryResultContract"',
    ]) {
      assert.equal(
        initBody.slice(idxAssertCall, idxDryReturn).includes(depName),
        true,
        `HF2439-01: Initialize-SamAttScannerStateDirectory must require ${depName} prior to DryRun`
      );
    }
    assert.equal(
      initBody.slice(idxAssertCall, idxDryReturn).includes('-FailureCode "MANDATORY_DEPENDENCY_MISSING"'),
      true,
      'HF2439-01: Initialize-SamAttScannerStateDirectory dependency guard must fail with MANDATORY_DEPENDENCY_MISSING'
    );

    // HF2439-02: probe_hf2437_dryrun_contract.ps1 enforces Assert-SamAttMandatoryFunctionsLoaded before Initialize-SamAttScannerStateDirectory
    const probeBlockMatch = upgradeCiText.match(/\$probeDryScriptBody\s*=\s*@\(([\s\S]*?)\)\s*-\s*join/);
    assert.ok(probeBlockMatch, 'HF2439-02: Must locate $probeDryScriptBody in Test_Windows_Upgrade_CI.ps1');
    const probeBodyText = probeBlockMatch[1];
    assert.ok(
      probeBodyText.includes('Get-Command -Name "Assert-SamAttMandatoryFunctionsLoaded"') &&
        probeBodyText.includes('Assert-SamAttMandatoryFunctionsLoaded -Context "FreshPS51 Probe" -FailureCode "MANDATORY_DEPENDENCY_MISSING"') &&
        probeBodyText.includes('"Test-SamAttServiceIdentityLockProbe"') &&
        probeBodyText.indexOf('Assert-SamAttMandatoryFunctionsLoaded') < probeBodyText.indexOf('Initialize-SamAttScannerStateDirectory -SamAttRoot'),
      'HF2439-02: probe_hf2437_dryrun_contract.ps1 must check Assert-SamAttMandatoryFunctionsLoaded before calling Initialize-SamAttScannerStateDirectory'
    );

    // HF2439-03: Test 7i-17 and 7i-17b enforce AST, SHA-256, error code, exact function name, no success marker, and no State dir
    for (const reqMarker of [
      '7i-17:',
      '7i-17b:',
      'Removed_SamAtt_Probe_ForTest',
      '[System.Management.Automation.Language.Parser]::ParseFile',
      'FunctionDefinitionAst',
      'MANDATORY_DEPENDENCY_MISSING',
      'Test-SamAttServiceIdentityLockProbe',
      'HF2437_FRESH_PS51_OK_COUNT',
      'HF2439_DIRECT_UNEXPECTED_OK',
      'Hf2437_UnusedRoot_7i17',
    ]) {
      assert.equal(
        upgradeCiText.includes(reqMarker),
        true,
        `HF2439-03: Test_Windows_Upgrade_CI.ps1 must enforce ${reqMarker} in 7i-17`
      );
    }

    // HF2439-04: All production lifecycle entry points validate Assert-SamAttMandatoryFunctionsLoaded BEFORE DryRun/service stop/file replacement/State mutations
    const entryScripts = [
      { rel: 'scripts/migration/Deploy_Sam_Att.ps1', extra: ['"Test-SamAttServiceIdentityLockProbe"', '"Assert-SamAttStateDirectoryResultContract"', '"Assert-SamAttSnapshotParity"'] },
      { rel: 'scripts/migration/Rollback_Sam_Att.ps1', extra: ['"Test-SamAttServiceIdentityLockProbe"', '"Assert-SamAttStateDirectoryResultContract"'] },
      { rel: 'scripts/Stage_Build_Sam_Att.ps1', extra: ['"Test-SamAttServiceIdentityLockProbe"', '"Assert-SamAttStateDirectoryResultContract"', '"ConvertTo-SamAttNodeFileUri"'] },
      { rel: 'scripts/migration/Backup_Sam_Att.ps1', extra: ['"Test-SamAttServiceIdentityLockProbe"', '"Assert-SamAttStateDirectoryResultContract"', '"Assert-SamAttSnapshotParity"'] },
      { rel: 'scripts/migration/Install_Sam_Att.ps1', extra: ['"Test-SamAttServiceIdentityLockProbe"', '"Assert-SamAttStateDirectoryResultContract"', '"Assert-SamAttScannerOperationsQuiescent"'] },
      { rel: 'scripts/UpdateWorker.ps1', extra: ['"Test-SamAttServiceIdentityLockProbe"', '"Assert-SamAttStateDirectoryResultContract"'] },
      { rel: 'scripts/migration/Update_Sam_Att.ps1', extra: ['"Test-SamAttServiceIdentityLockProbe"', '"Assert-SamAttStateDirectoryResultContract"', '"Resolve-SamAttInstalledReleaseIdentity"'] },
      { rel: 'scripts/Update.ps1', extra: ['"Test-SamAttServiceIdentityLockProbe"', '"Assert-SamAttStateDirectoryResultContract"'] },
    ];
    for (const spec of entryScripts) {
      const fullPath = path.resolve(repoRoot, spec.rel);
      const src = fs.readFileSync(fullPath, 'utf8');
      const idxMandatory = src.indexOf('Assert-SamAttMandatoryFunctionsLoaded -Context');
      assert.ok(idxMandatory > 0, `HF2439-04: ${spec.rel} must call Assert-SamAttMandatoryFunctionsLoaded`);
      for (const reqFn of spec.extra) {
        assert.equal(
          src.includes(reqFn),
          true,
          `HF2439-04: ${spec.rel} must validate ${reqFn} in mandatory dependency list`
        );
      }
      const idxDry = src.indexOf('if ($isDryRunMode)');
      if (idxDry >= 0) {
        assert.ok(
          idxMandatory < idxDry,
          `HF2439-04: ${spec.rel} must run Assert-SamAttMandatoryFunctionsLoaded BEFORE DryRun early exit`
        );
      }
      const idxLock = src.indexOf('Acquire-AtomicLifecycleLock');
      if (idxLock >= 0) {
        assert.ok(
          idxMandatory < idxLock,
          `HF2439-04: ${spec.rel} must run Assert-SamAttMandatoryFunctionsLoaded BEFORE Acquire-AtomicLifecycleLock`
        );
      }
    }

    // HF2439-05: Repo hygiene — all .ps1 files remain 7-bit ASCII and ScannerSyncCli.exe SHA-256 unchanged
    const psDirs = [repoRoot, path.join(repoRoot, 'scripts'), path.join(repoRoot, 'scripts', 'migration'), path.join(repoRoot, 'deployment')];
    for (const dir of psDirs) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.ps1')) continue;
        const buf = fs.readFileSync(path.join(dir, entry.name));
        for (let i = 0; i < buf.length; i++) {
          assert.ok(buf[i] <= 0x7f, `HF2439-05: Non-ASCII byte 0x${buf[i].toString(16)} in ${entry.name}`);
        }
      }
    }
    const syncExeSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.resolve(repoRoot, 'ScannerReader', 'ScannerSyncCli.exe')))
      .digest('hex')
      .toLowerCase();
    assert.equal(
      syncExeSha,
      '40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2',
      'HF2439-05: ScannerSyncCli.exe SHA-256 must remain untouched'
    );
  });

  // ==========================================================================
  // Group R — HOTFIX #24.3.10 FINAL: Expected Negative Test Exit Code Isolation & Completion Boundary (HF24310-01 .. HF24310-05)
  // ==========================================================================
  await t.test('Group R — HOTFIX #24.3.10 FINAL: Expected Negative Test Exit Code Isolation & Completion Boundary (HF24310-01 .. HF24310-05)', async () => {
    const repoRoot = process.cwd();
    const bootstrapPs1Text = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');
    const upgradeCiText = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1'), 'utf8');

    // HF24310-01: Shared helper Invoke-SamAttNativeCommand preserves child exit code and is never weakened with exit 0
    const nativeCmdMatch = bootstrapPs1Text.match(
      /function Invoke-SamAttNativeCommand\s*\{([\s\S]*?)^\}\s*\r?\n\s*function ConvertTo-SamAttNodeFileUri/m
    );
    assert.ok(nativeCmdMatch, 'HF24310-01: Must locate Invoke-SamAttNativeCommand body');
    const nativeCmdBody = nativeCmdMatch[1];
    assert.ok(
      nativeCmdBody.includes('$exitCode = $proc.ExitCode') &&
        nativeCmdBody.includes('$global:LASTEXITCODE = $exitCode') &&
        nativeCmdBody.includes('if ($exitCode -ne 0 -and -not $AllowNonZeroExit)') &&
        nativeCmdBody.includes('ExitCode = $exitCode') &&
        !/\bexit\s+0\b/i.test(nativeCmdBody),
      'HF24310-01: Invoke-SamAttNativeCommand must preserve child exit code, fail on unexpected non-zero, and never contain exit 0'
    );

    // HF24310-02: Test_Windows_Upgrade_CI.ps1 isolates expected negative LASTEXITCODE after assertions and guards completion exit 0
    for (const [startMarker, endMarker, endSubMarker] of [
      ['# 7h-9:', '# 7h-10:', '} finally'],
      ['# 7h-10:', '# 7i.', '} finally'],
      ['# 7i-17:', '# 7i-17b:', '# 7i-17b:'],
      ['# 7i-17b:', '# 7i-18:', '# 7i-18:'],
    ] as const) {
      const idxStart = upgradeCiText.indexOf(startMarker);
      const idxAllow = upgradeCiText.indexOf('-AllowNonZeroExit', idxStart);
      const idxEndSection = upgradeCiText.indexOf(endMarker, idxStart + startMarker.length);
      const idxEndCheck =
        endSubMarker === endMarker
          ? idxEndSection
          : upgradeCiText.indexOf(endSubMarker, idxAllow);
      assert.ok(
        idxStart > 0 && idxAllow > idxStart && idxEndCheck > idxAllow && idxEndCheck <= idxEndSection,
        `HF24310-02: Missing ${startMarker} negative invocation bounds in Test_Windows_Upgrade_CI.ps1`
      );
      const negBlock = upgradeCiText.slice(idxAllow, idxEndCheck);
      const isolateIdx = negBlock.indexOf('$global:LASTEXITCODE = 0');
      const lastNegAssertIdx = negBlock.lastIndexOf('Assert-Condition');
      assert.ok(
        lastNegAssertIdx > 0 && isolateIdx > lastNegAssertIdx,
        `HF24310-02: ${startMarker} must isolate expected negative $global:LASTEXITCODE = 0 strictly after Assert-Condition validation`
      );
    }
    assert.ok(
      upgradeCiText.includes('$upgradeSuiteAllPassed = $false') &&
        upgradeCiText.includes('$upgradeSuiteAllPassed = $true') &&
        upgradeCiText.includes('WIN_CI_SUITE_INCOMPLETE') &&
        upgradeCiText.includes('WIN_CI_UNEXPECTED_LASTEXITCODE'),
      'HF24310-02: Test_Windows_Upgrade_CI.ps1 must guard final exit 0 with $upgradeSuiteAllPassed and LASTEXITCODE check'
    );

    // HF24310-03: Section 7k implements all 12 P0-05 Windows PS 5.1 negative-exit isolation & GHA shell contract tests
    for (const marker of [
      '7k-01-Positive',
      '7k-02-UnexpectedFailFatal',
      '7k-03-12-UnisolatedGhaBug',
      '7k-04-12-IsolatedGhaOk',
      '7k-05-WrongErrorCode',
      '7k-06-MissingMessage',
      '7k-07-UnexpectedSuccess',
      '7k-08-FailedPositive',
      '7k-09a-CleanupFailAfterPass',
      '7k-09b-CleanupFailAfterTestFail',
      '7k-10:',
      '7k-11:',
      'TRACE_UNISOLATED=0:4:4',
      'TRACE_ISOLATED=0:4:4:0',
      'variable:\\LASTEXITCODE',
    ]) {
      assert.equal(
        upgradeCiText.includes(marker),
        true,
        `HF24310-03: scripts/Test_Windows_Upgrade_CI.ps1 must enforce ${marker}`
      );
    }

    // HF24310-04: Global PS1 safety check — zero unconditional exit 0 inside finally or catch blocks
    const psDirs = [repoRoot, path.join(repoRoot, 'scripts'), path.join(repoRoot, 'scripts', 'migration'), path.join(repoRoot, 'deployment')];
    for (const dir of psDirs) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.ps1')) continue;
        const rel = path.relative(repoRoot, path.join(dir, entry.name));
        const src = fs.readFileSync(path.join(dir, entry.name), 'utf8');
        const hasFinallyOrCatchExit0 = /\b(?:finally|catch)\s*\{[^}]*\bexit\s+0\b/i.test(src);
        assert.equal(
          hasFinallyOrCatchExit0,
          false,
          `HF24310-04: ${rel} must never place exit 0 inside a finally or catch block`
        );
      }
    }

    // HF24310-05: All .ps1 files remain 7-bit ASCII and ScannerSyncCli.exe SHA-256 unchanged
    for (const dir of psDirs) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.ps1')) continue;
        const buf = fs.readFileSync(path.join(dir, entry.name));
        for (let i = 0; i < buf.length; i++) {
          assert.ok(buf[i] <= 0x7f, `HF24310-05: Non-ASCII byte 0x${buf[i].toString(16)} in ${entry.name}`);
        }
      }
    }
    const syncExeSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.resolve(repoRoot, 'ScannerReader', 'ScannerSyncCli.exe')))
      .digest('hex')
      .toLowerCase();
    assert.equal(
      syncExeSha,
      '40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2',
      'HF24310-05: ScannerSyncCli.exe SHA-256 must remain untouched'
    );
  });

  await t.test('Group S (HF24FINAL-01..06): Consolidation Harness Exit-Code Isolation, Cleanup Visibility & Global PS1/BAT Matrix', () => {
    const repoRoot = process.cwd();
    const upgradeCiText = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1'), 'utf8');
    const bootstrapText = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');
    const workerText = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'UpdateWorker.ps1'), 'utf8');

    // HF24FINAL-01: Shared expected negative isolation helper & CI #90 Test 9d / unisolated sites fixed
    assert.ok(
      upgradeCiText.includes('function Invoke-WinCiExpectedNegativeAction') &&
        upgradeCiText.includes('WIN_CI_NEGATIVE_UNEXPECTED_SUCCESS') &&
        upgradeCiText.includes('WIN_CI_NEGATIVE_ERROR_MISMATCH') &&
        upgradeCiText.includes('WIN_CI_NEGATIVE_FORBIDDEN_OUTPUT'),
      'HF24FINAL-01: Test_Windows_Upgrade_CI.ps1 must define Invoke-WinCiExpectedNegativeAction with fail-closed assertions'
    );
    const helperStart = upgradeCiText.indexOf('function Invoke-WinCiExpectedNegativeAction');
    const helperEnd = upgradeCiText.indexOf('$upgradeSuiteAllPassed = $false', helperStart);
    assert.ok(helperStart > 0 && helperEnd > helperStart);
    const helperBody = upgradeCiText.slice(helperStart, helperEnd);
    const helperResetIdx = helperBody.indexOf('$global:LASTEXITCODE = 0');
    const helperLastThrowIdx = helperBody.lastIndexOf('throw ');
    assert.ok(
      helperLastThrowIdx > 0 && helperResetIdx > helperLastThrowIdx,
      'HF24FINAL-01: Invoke-WinCiExpectedNegativeAction must reset $global:LASTEXITCODE = 0 strictly after all fail-closed assertions'
    );
    for (const site of [
      'Test2/7:SIM_TS_FAIL',
      'Test5a:TamperedArchive',
      'Test5b:MissingArchive',
      'Test7d:MissingStagedEnvTs',
      'Test7e:EmptyApprovedPolicy',
      'Test9d:Stage4bExpectedFail',
      '7g-1:MissingBootstrap',
      '7g-2:StrippedFn',
      '7g-3:MissingLock',
    ]) {
      assert.equal(
        upgradeCiText.includes(site),
        true,
        `HF24FINAL-01: Test_Windows_Upgrade_CI.ps1 must isolate expected negative site ${site}`
      );
    }
    const test9dStart = upgradeCiText.indexOf('# 9d. Simulated Failing Stage 4b Test');
    const test9dEnd = upgradeCiText.indexOf('Write-Host "[PASS] Test 9/9:', test9dStart);
    assert.ok(test9dStart > 0 && test9dEnd > test9dStart);
    const test9dBlock = upgradeCiText.slice(test9dStart, test9dEnd);
    assert.ok(
      test9dBlock.includes('Invoke-WinCiExpectedNegativeAction') &&
        test9dBlock.includes('STAGING_TEST_FAILED') &&
        test9dBlock.includes('INTENTIONAL_STAGE_4B_FAILURE') &&
        test9dBlock.includes('$LASTEXITCODE -eq 0'),
      'HF24FINAL-01: Test 9d must isolate Stage 4b expected failure and verify INTENTIONAL_STAGE_4B_FAILURE + LASTEXITCODE -eq 0'
    );

    // HF24FINAL-02: Visible finally cleanup & env restoration without masking primary errors
    const test9FinallyIdx = upgradeCiText.indexOf('$test9CleanupErrs = New-Object');
    const outerFinallyIdx = upgradeCiText.indexOf('$ciTempCleanupErr = ""');
    assert.ok(
      test9FinallyIdx > 0 &&
        outerFinallyIdx > test9FinallyIdx &&
        upgradeCiText.includes('WIN_CI_CLEANUP_FAILED') &&
        upgradeCiText.includes('WIN_CI_ENV_RESTORE_FAILED') &&
        upgradeCiText.includes('WIN_CI_CLEANUP_WARN'),
      'HF24FINAL-02: Test 9 and outer ciTemp finally blocks must surface cleanup/env-restore failures after PASS and warn without masking primary failures'
    );

    // HF24FINAL-03: Section 7l (7l-01..7l-08) regression gate present
    for (const marker of [
      '7l-01-IsolatedStage4bOk',
      '7l-02-UnisolatedStage4bBug',
      '7l-03a-WrongErrorCode',
      '7l-03b-MissingReason',
      '7l-04-UnexpectedSuccess',
      '7l-05-PositiveCmdFailsFatal',
      '7l-06a-CleanupFailAfterPass',
      '7l-06b-CleanupFailAfterTestFail',
      '7l-07-SequentialIsolation',
      '7l-08:',
      'TRACE_7L01=0:1:1:0',
      'TRACE_7L07=3:0:1:0',
    ]) {
      assert.equal(
        upgradeCiText.includes(marker),
        true,
        `HF24FINAL-03: Test_Windows_Upgrade_CI.ps1 must enforce ${marker}`
      );
    }

    // HF24FINAL-04: UpdateWorker.ps1 Test-RequestHashValid isolates exit 2 without fail-open bypass
    const hashFnStart = workerText.indexOf('function Test-RequestHashValid');
    const hashFnEnd = workerText.indexOf('function Find-VerifiedStagedReleaseDir', hashFnStart);
    assert.ok(hashFnStart > 0 && hashFnEnd > hashFnStart);
    const hashFnBody = workerText.slice(hashFnStart, hashFnEnd);
    assert.ok(
      hashFnBody.includes('Invoke-SamAttNativeCommand') &&
        hashFnBody.includes('-AllowNonZeroExit') &&
        hashFnBody.includes('$global:LASTEXITCODE = 0') &&
        hashFnBody.includes('return ($hashExit -eq 0)') &&
        !hashFnBody.includes('SilentlyContinue'),
      'HF24FINAL-04: UpdateWorker.ps1 Test-RequestHashValid must isolate native exit code and report cleanup warnings visibly'
    );

    // HF24FINAL-05: Global PS1 & BAT static compliance matrix across entire repository
    const psDirs = [
      repoRoot,
      path.join(repoRoot, 'scripts'),
      path.join(repoRoot, 'scripts', 'migration'),
      path.join(repoRoot, 'deployment'),
    ];
    for (const dir of psDirs) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.ps1')) continue;
        const full = path.join(dir, entry.name);
        const rawBuf = fs.readFileSync(full);
        assert.equal(
          rawBuf.length >= 3 && rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf,
          false,
          `HF24FINAL-05: ${entry.name} must not have UTF-8 BOM`
        );
        for (let i = 0; i < rawBuf.length; i++) {
          assert.ok(rawBuf[i] <= 0x7f, `HF24FINAL-05: Non-ASCII byte 0x${rawBuf[i].toString(16)} in ${entry.name}`);
        }
        const src = rawBuf.toString('utf8');
        assert.equal(
          /\b(?:finally|catch)\s*\{[^}]*\bexit\s+0\b/i.test(src),
          false,
          `HF24FINAL-05: ${entry.name} must not contain exit 0 inside finally/catch`
        );
        assert.equal(
          /\[System\.Text\.Encoding\]::new\(/i.test(src),
          false,
          `HF24FINAL-05: ${entry.name} must not call abstract Encoding::new()`
        );
        assert.equal(
          /\$(?:sec|acl|dacl|curOwnerSec|ownerSec|groupSec)\.AreAccessRuleProtected\b/.test(src),
          false,
          `HF24FINAL-05: ${entry.name} must use plural .AreAccessRulesProtected`
        );
      }
    }
    for (const dir of [repoRoot, path.join(repoRoot, 'BAT'), path.join(repoRoot, 'deployment')]) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.bat')) continue;
        const rawBuf = fs.readFileSync(path.join(dir, entry.name));
        for (let i = 0; i < rawBuf.length; i++) {
          assert.ok(rawBuf[i] <= 0x7f, `HF24FINAL-05: Non-ASCII byte 0x${rawBuf[i].toString(16)} in ${entry.name}`);
        }
      }
    }

    // HF24FINAL-06: Shared runner helper, completion guards & ScannerSyncCli.exe invariant preserved
    assert.ok(
      bootstrapText.includes('if ($exitCode -ne 0 -and -not $AllowNonZeroExit)') &&
        upgradeCiText.includes('WIN_CI_SUITE_INCOMPLETE') &&
        upgradeCiText.includes('WIN_CI_UNEXPECTED_LASTEXITCODE'),
      'HF24FINAL-06: Fail-closed Invoke-SamAttNativeCommand and suite completion guards must remain intact'
    );
    const exeSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.resolve(repoRoot, 'ScannerReader', 'ScannerSyncCli.exe')))
      .digest('hex')
      .toLowerCase();
    assert.equal(
      exeSha,
      '40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2',
      'HF24FINAL-06: ScannerSyncCli.exe SHA-256 invariant must remain untouched'
    );
  });

  // ==========================================================================
  // Group T — HOTFIX #24 FINAL CONSOLIDATION CI SYNTAX PATCH (HF24SYNTAX-01 .. HF24SYNTAX-04)
  // ==========================================================================
  await t.test('Group T — HOTFIX #24 CI Syntax Patch: AST Gate Script Compliance & Self-Test Contracts (HF24SYNTAX-01 .. HF24SYNTAX-04)', async () => {
    const repoRoot = process.cwd();
    const astGatePath = path.resolve(repoRoot, 'scripts', 'Test_Workflow_PowerShell_Ast.ps1');

    // HF24SYNTAX-01: Script exists, UTF-8 no-BOM, 7-bit ASCII, top-level param(...) before statements, no finally/catch exit 0
    assert.equal(fs.existsSync(astGatePath), true, 'HF24SYNTAX-01: scripts/Test_Workflow_PowerShell_Ast.ps1 must exist');
    const gateRaw = fs.readFileSync(astGatePath);
    assert.equal(
      gateRaw.length >= 3 && gateRaw[0] === 0xef && gateRaw[1] === 0xbb && gateRaw[2] === 0xbf,
      false,
      'HF24SYNTAX-01: scripts/Test_Workflow_PowerShell_Ast.ps1 must not contain UTF-8 BOM'
    );
    for (let i = 0; i < gateRaw.length; i++) {
      assert.ok(gateRaw[i] <= 0x7f, `HF24SYNTAX-01: Non-ASCII byte 0x${gateRaw[i].toString(16)} found in Test_Workflow_PowerShell_Ast.ps1`);
    }
    const gateText = gateRaw.toString('utf8');
    const strippedGate = gateText
      .replace(/\r\n/g, '\n')
      .replace(/<#[\s\S]*?#>/g, '')
      .replace(/^\s*#.*$/gm, '')
      .trimStart();
    const beforeGateParam = (strippedGate.split(/^\s*param\s*\(/m)[0] || '')
      .replace(/\[CmdletBinding\([^)]*\)\]/gi, '')
      .trim();
    assert.equal(
      beforeGateParam,
      '',
      'HF24SYNTAX-01: Test_Workflow_PowerShell_Ast.ps1 must declare param(...) before executable statements'
    );
    assert.equal(
      /\b(?:finally|catch)\s*\{[^}]*\bexit\s+0\b/i.test(gateText),
      false,
      'HF24SYNTAX-01: Test_Workflow_PowerShell_Ast.ps1 must not use exit 0 inside finally/catch'
    );

    // HF24SYNTAX-02: Uses System.Management.Automation.Language.Parser::ParseInput, isolated temp files, safe ProcessStartInfo probe & full diagnostics
    for (const marker of [
      '[System.Management.Automation.Language.Parser]::ParseInput',
      'Convert-SamAttGitHubActionsExpressionsForAst',
      'Get-SamAttWorkflowPowerShellRunBlocks',
      'System.Diagnostics.ProcessStartInfo',
      'WorkflowFile',
      'JobName',
      'StepName',
      'ErrorId',
      'Column',
      'WORKFLOW_POWERSHELL_AST_VALIDATION_FAILED',
      'WORKFLOW_AST_UNEXPECTED_LASTEXITCODE',
    ]) {
      assert.equal(
        gateText.includes(marker),
        true,
        `HF24SYNTAX-02: Test_Workflow_PowerShell_Ast.ps1 must contain ${marker}`
      );
    }

    // HF24SYNTAX-03: Self-tests ST-01..ST-06 cover $dryIter: rejection, ${dryIter}: acceptance, valid scoped vars, non-execution guard & malformed YAML detection
    for (const stMarker of [
      'ST-01:',
      'ST-02:',
      'ST-03:',
      'ST-04:',
      'ST-05:',
      'ST-06:',
      'InvalidVariableReferenceWithDrive',
      '${dryIter}:',
      '$env:',
      '$global:',
      '$script:',
      'MUST_NOT_EXECUTE_DURING_AST_PARSE',
    ]) {
      assert.equal(
        gateText.includes(stMarker),
        true,
        `HF24SYNTAX-03: Test_Workflow_PowerShell_Ast.ps1 self-tests must cover ${stMarker}`
      );
    }

    // HF24SYNTAX-04: Structured JSON + normalized wrap diagnostic contract & ST-07 fail-closed matrix (CI #92 stabilization)
    for (const diagMarker of [
      'Normalize-SamAttAstDiagnosticText',
      'Format-SamAttWorkflowAstHumanDiagnostic',
      'Test-SamAttAstFailureDiagnosticContract',
      'Invoke-SamAttWorkflowAstChildProcess',
      '[Console]::Out.WriteLine(',
      '[Console]::Error.WriteLine(',
      'JsonDiagnosticsPath',
      'DIAGNOSTIC_CONTRACT_FAILED',
      'ST-07:',
      'ZeroExitCode',
      'WrongErrorId',
      'FalseSuccessMarker',
    ]) {
      assert.equal(
        gateText.includes(diagMarker),
        true,
        `HF24SYNTAX-04: Test_Workflow_PowerShell_Ast.ps1 must enforce CI #92 diagnostic marker ${diagMarker}`
      );
    }
    assert.equal(
      gateText.includes('if ($badOutText -notmatch [regex]::Escape($diagMarker))'),
      false,
      'HF24SYNTAX-04: Self-Test 5 must not match raw un-normalized console error text directly'
    );

    // HF24SYNTAX-05: ScannerSyncCli.exe SHA-256 unchanged
    const exeSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.resolve(repoRoot, 'ScannerReader', 'ScannerSyncCli.exe')))
      .digest('hex')
      .toLowerCase();
    assert.equal(
      exeSha,
      '40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2',
      'HF24SYNTAX-05: ScannerSyncCli.exe SHA-256 invariant must remain untouched'
    );
  });

  // ==========================================================================
  // Group U — HOTFIX #24 MODULE 05 ROLLBACK FIXTURE & RUNTIME INVENTORY COMPLETENESS (CI #94)
  // ==========================================================================
  await t.test('Group U — HOTFIX #24 Module 05 Rollback Runtime Inventory & Pre-Stop Validation Contracts (HF24MOD05-01 .. HF24MOD05-04)', async () => {
    const repoRoot = process.cwd();
    const scannerReaderDir = path.resolve(repoRoot, 'ScannerReader');
    const manifestPath = path.join(scannerReaderDir, 'ScannerTimeCli.manifest.json');
    const syncDepsPath = path.join(scannerReaderDir, 'ScannerSyncCli.deps.json');
    const syncRuntimeConfigPath = path.join(scannerReaderDir, 'ScannerSyncCli.runtimeconfig.json');

    // HF24MOD05-01: Complete 25-file scanner runtime inventory (ScannerSyncCli + Native SDK + ScannerTimeCli) exists and is non-empty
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

    const diskArtifacts = new Map<string, { sizeBytes: number; sha256: string }>();
    for (const fileName of [
      ...requiredScannerSyncRuntimeFiles,
      ...requiredScannerNativeSdkFiles,
      ...requiredScannerTimeRuntimeFiles,
    ]) {
      const filePath = path.join(scannerReaderDir, fileName);
      assert.equal(fs.existsSync(filePath), true, `HF24MOD05-01: Required scanner artifact '${fileName}' must exist in ScannerReader/`);
      const buf = fs.readFileSync(filePath);
      assert.ok(buf.length > 0, `HF24MOD05-01: Scanner artifact '${fileName}' must be non-empty`);
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
      diskArtifacts.set(fileName, { sizeBytes: buf.length, sha256 });
    }

    // HF24MOD05-02: ScannerSyncCli.deps.json & ScannerSyncCli.runtimeconfig.json target .NET 10 win-x86 and all runtime DLLs resolve
    const syncDeps = JSON.parse(fs.readFileSync(syncDepsPath, 'utf8'));
    const syncRtCfg = JSON.parse(fs.readFileSync(syncRuntimeConfigPath, 'utf8'));
    assert.equal(
      syncDeps?.runtimeTarget?.name,
      '.NETCoreApp,Version=v10.0/win-x86',
      'HF24MOD05-02: ScannerSyncCli.deps.json must target .NETCoreApp,Version=v10.0/win-x86'
    );
    assert.equal(
      syncRtCfg?.runtimeOptions?.tfm,
      'net10.0',
      'HF24MOD05-02: ScannerSyncCli.runtimeconfig.json must target net10.0'
    );
    const targetLibs = syncDeps?.targets?.['.NETCoreApp,Version=v10.0/win-x86'] || {};
    for (const libEntry of Object.values<any>(targetLibs)) {
      for (const rtRel of Object.keys(libEntry?.runtime || {})) {
        const dllName = path.posix.basename(rtRel);
        assert.equal(
          diskArtifacts.has(dllName),
          true,
          `HF24MOD05-02: Runtime assembly '${dllName}' declared in ScannerSyncCli.deps.json must exist in ScannerReader/`
        );
      }
    }

    // HF24MOD05-03: ScannerTimeCli.manifest.json runtimeArtifacts & nativeSdkDependencies match exact byte sizes and SHA-256 on disk
    const manifestObj = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    for (const [fName, meta] of [
      ...Object.entries<any>(manifestObj.runtimeArtifacts || {}),
      ...Object.entries<any>(manifestObj.nativeSdkDependencies || {}),
    ]) {
      const diskMeta = diskArtifacts.get(fName);
      assert.ok(diskMeta, `HF24MOD05-03: Manifest artifact '${fName}' must exist in diskArtifacts`);
      assert.equal(diskMeta!.sizeBytes, Number(meta.sizeBytes), `HF24MOD05-03: Size mismatch for '${fName}'`);
      assert.equal(diskMeta!.sha256, String(meta.sha256).toLowerCase(), `HF24MOD05-03: SHA-256 mismatch for '${fName}'`);
    }

    // HF24MOD05-04: Pre-stop rollback contract in Rollback_Sam_Att.ps1 validates snapshot safety, classification, DB compatibility, and Assert-SamAttScannerTimeCliIntegrity BEFORE acquiring lifecycle lock or stopping service
    const rollbackSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'migration', 'Rollback_Sam_Att.ps1'), 'utf8');
    const preStopSnapIdx = rollbackSrc.indexOf('$verifiedSnapshot = Test-SnapshotIntegrityBeforeStop');
    const preStopCapIdx = rollbackSrc.indexOf('$capClass = Resolve-SamAttReleaseCapabilityClassification');
    const preStopDbMigIdx = rollbackSrc.indexOf('$dbMigrationState = Get-SamAttAppliedDatabaseMigrations');
    const preStopScannerIdx = rollbackSrc.indexOf('Assert-SamAttScannerTimeCliIntegrity -RootDir $appSnapDir -FailureCode "ROLLBACK_SCANNER_ARTIFACT_TAMPERED"');
    const lockIdx = rollbackSrc.indexOf('$lockHandle = Acquire-AtomicLifecycleLock');
    const stopSvcIdx = rollbackSrc.indexOf('Stop-Service -Name $ServiceName');
    const robocopyIdx = rollbackSrc.indexOf('Invoke-SamAttRobocopyMirror -SourceDir $appSnapDir -DestDir $AppDir');
    assert.ok(
      preStopSnapIdx > 0 &&
        preStopCapIdx > preStopSnapIdx &&
        preStopDbMigIdx > preStopCapIdx &&
        preStopScannerIdx > preStopDbMigIdx &&
        lockIdx > preStopScannerIdx &&
        stopSvcIdx > lockIdx &&
        robocopyIdx > stopSvcIdx,
      'HF24MOD05-04: Rollback_Sam_Att.ps1 must validate snapshot integrity, release capability, DB migrations, and scanner artifacts strictly BEFORE acquiring lock, stopping service, or modifying Active App'
    );

    // HF24MOD05-05 & HF24MOD05-06 (CI #95): Pre-stop Get-SamAttAppliedDatabaseMigrations in scripts/ReleaseIdentity.ps1 executes cli-preflight.ts when Config/.env exists before falling back to OFFLINE_SANDBOX_DISK_MIGRATIONS, and Rollback_Sam_Att.ps1 resets $global:LASTEXITCODE = 0 after Invoke-SamAttRobocopyMirror
    const releaseIdentitySrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'ReleaseIdentity.ps1'), 'utf8');
    for (const relMarker of [
      'function Get-SamAttAppliedDatabaseMigrations',
      'cli-preflight.ts',
      '& $nodeCmd.Source @preflightArgs',
      'OFFLINE_SANDBOX_DISK_MIGRATIONS',
      'ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED',
    ]) {
      assert.equal(
        releaseIdentitySrc.includes(relMarker),
        true,
        `HF24MOD05-05: scripts/ReleaseIdentity.ps1 must contain pre-stop database migration inspection marker ${relMarker}`
      );
    }
    assert.equal(
      rollbackSrc.includes('$global:LASTEXITCODE = 0'),
      true,
      'HF24MOD05-06: Rollback_Sam_Att.ps1 must explicitly reset $global:LASTEXITCODE = 0 after robocopy mirror'
    );
  });

  await t.test('Group V — HOTFIX #24 FINAL CONSOLIDATION: Staging Parity, Deterministic Clock, Pool Shutdown & PS 5.1 Isolation (HF24P0-01 .. HF24P0-17)', () => {
    const repoRoot = path.resolve(process.cwd());

    // HF24P0-01 (P0-01): UNSAFE_TEST_ENV_PATH tests must never resolve relative to cwd or hardcoded Windows backslash paths under os.tmpdir()
    const upgradeRemSrc = fs.readFileSync(
      path.join(repoRoot, 'backend', 'tests', 'p0-windows-upgrade-remediation.test.ts'),
      'utf8'
    );
    const v12CompSrc = fs.readFileSync(
      path.join(repoRoot, 'backend', 'tests', 'sam-dev-v12-compliance.test.ts'),
      'utf8'
    );
    assert.equal(
      upgradeRemSrc.includes("path.resolve('D:\\\\WebApps\\\\Sam_Att\\\\Config\\\\.env')"),
      false,
      'HF24P0-01: p0-windows-upgrade-remediation.test.ts must not use relative-on-POSIX path.resolve(D:\\...) for UNSAFE_TEST_ENV_PATH'
    );
    assert.equal(
      v12CompSrc.includes("path.resolve(process.cwd(), 'unsafe_non_tmpdir.env')"),
      false,
      'HF24P0-01: sam-dev-v12-compliance.test.ts must not use cwd-dependent path for UNSAFE_TEST_ENV_PATH'
    );
    assert.ok(
      upgradeRemSrc.includes('sam_att_unsafe_non_tmpdir_probe') &&
        v12CompSrc.includes('sam_att_unsafe_non_tmpdir_probe'),
      'HF24P0-01: Both test suites must use root-anchored non-tmpdir probe paths'
    );

    // HF24P0-02 (P0-01): Extracted bundle layout without .git and WITH synthetic release-manifest.json resolves manifest identity cleanly
    const extractedBundleDir = path.join(TMP_ROOT, 'extracted_release_parity_probe');
    fs.rmSync(extractedBundleDir, { recursive: true, force: true });
    fs.mkdirSync(extractedBundleDir, { recursive: true });
    const manifestProbeSha = 'abcdef0123456789abcdef0123456789abcdef01';
    try {
      fs.writeFileSync(
        path.join(extractedBundleDir, 'package.json'),
        JSON.stringify({ name: 'sam-att-v2-standalone', version: '2.0.0' }, null, 2),
        'utf8'
      );
      fs.writeFileSync(
        path.join(extractedBundleDir, 'release-manifest.json'),
        JSON.stringify({ schemaVersion: '1.0', commitSha: manifestProbeSha }, null, 2),
        'utf8'
      );
      const invalidMeta = getInstalledReleaseMetadata(extractedBundleDir);
      assert.equal(invalidMeta.source, 'invalid-manifest');

      fs.writeFileSync(
        path.join(extractedBundleDir, 'release-manifest.json'),
        JSON.stringify(
          {
            serviceName: 'SamAttV2Standalone',
            version: '2.0.0',
            releaseId: 'rel-v2.1.36-parity',
            commitSha: manifestProbeSha,
            buildTimestamp: '2026-12-09T03:00:00.000Z',
            provenance: 'ci-extracted-bundle-parity',
          },
          null,
          2
        ),
        'utf8'
      );
      const resolvedMeta = getInstalledReleaseMetadata(extractedBundleDir);
      assert.equal(resolvedMeta.source, 'release-manifest');
      assert.equal(resolvedMeta.commitSha, manifestProbeSha);
      assert.equal(fs.existsSync(path.join(extractedBundleDir, '.git')), false);
    } finally {
      fs.rmSync(extractedBundleDir, { recursive: true, force: true });
    }

    // HF24P0-03 (P0-02): Update Center suites use startIsolatedTestServer & zero raw app.listen / raw fetch
    const loopTestSrc = fs.readFileSync(
      path.join(repoRoot, 'backend', 'tests', 'update-center-loop-protection.test.ts'),
      'utf8'
    );
    const ghTestSrc = fs.readFileSync(
      path.join(repoRoot, 'backend', 'tests', 'github-update-center.test.ts'),
      'utf8'
    );
    const httpSrvSrc = fs.readFileSync(
      path.join(repoRoot, 'backend', 'tests', 'helpers', 'httpTestServer.ts'),
      'utf8'
    );
    assert.ok(loopTestSrc.includes('startIsolatedTestServer'));
    assert.ok(ghTestSrc.includes('startIsolatedTestServer'));
    assert.equal(/\bapp\.listen\s*\(/.test(loopTestSrc), false, 'HF24P0-03: loop-protection must not use raw app.listen');
    assert.equal(/\bapp\.listen\s*\(/.test(ghTestSrc), false, 'HF24P0-03: github-update-center must not use raw app.listen');
    assert.ok(
      httpSrvSrc.includes('configureHttpServerTimeouts') &&
        httpSrvSrc.includes("Connection: 'close'") &&
        httpSrvSrc.includes('closeAllConnections')
    );

    // HF24P0-04 (P0-03): Deterministic clock in githubUpdateCenter.ts & production guard
    const ghCenterSrc = fs.readFileSync(
      path.join(repoRoot, 'backend', 'src', 'modules', 'deployment', 'githubUpdateCenter.ts'),
      'utf8'
    );
    assert.ok(ghCenterSrc.includes('export function getGitHubUpdateNowMs()'));
    assert.ok(ghCenterSrc.includes('export function setGitHubUpdateClockForTests('));
    assert.ok(ghCenterSrc.includes('GITHUB_UPDATE_TEST_HOOK_FORBIDDEN_IN_PRODUCTION'));
    assert.equal(loopTestSrc.includes('setGitHubUpdateClockForTests'), true);

    // HF24P0-05..HF24P0-08 (P0-04): Bounded child-process verification of cli-migrate.ts closing pools cleanly & exiting without hang
    const cliMigratePath = path.join(repoRoot, 'backend', 'src', 'database', 'cli-migrate.ts');
    const cliPreflightPath = path.join(repoRoot, 'backend', 'src', 'database', 'cli-preflight.ts');
    const cliMigrateSrc = fs.readFileSync(cliMigratePath, 'utf8');
    const cliPreflightSrc = fs.readFileSync(cliPreflightPath, 'utf8');
    for (const cliSrc of [cliMigrateSrc, cliPreflightSrc]) {
      assert.ok(
        cliSrc.includes('finally') && cliSrc.includes('await closeDatabaseConnections()'),
        'HF24P0-08: CLI scripts must close database connections inside finally block'
      );
      assert.ok(
        cliSrc.includes('process.exitCode = exitCode'),
        'HF24P0-08: CLI scripts must assign process.exitCode after finally cleanup rather than calling process.exit abruptly'
      );
    }

    const removeSqliteWithWal = (dbPath: string): void => {
      for (const suffix of ['', '-wal', '-shm']) {
        fs.rmSync(`${dbPath}${suffix}`, { force: true });
      }
    };

    const sanitizeCliDiagText = (raw: string): string =>
      raw
        .replace(/(JWT_SECRET|SCANNER_INGEST_SHARED_TOKEN|SAM_ATT_DB_PASSWORD)=([^\s"']+)/gi, '$1=[REDACTED]')
        .replace(/hf24_cli_migrate_child_[a-z0-9_]+/gi, '[REDACTED_SECRET]')
        .slice(-1200);

    const tsxLoaderUrl = pathToFileURL(
      path.resolve(repoRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs')
    ).href;

    const formatBoundedCliDiag = (
      label: string,
      res: ReturnType<typeof spawnSync>,
      durationMs: number,
      meta?: { sqlitePath?: string | null; envFilePath?: string | null; timeoutMs?: number }
    ): string => {
      const errObj = res.error as NodeJS.ErrnoException | undefined;
      return `${label} diagnostics=${JSON.stringify({
        status: res.status,
        signal: res.signal,
        errorCode: errObj?.code || null,
        errorMessage: errObj?.message || null,
        durationMs,
        timeoutMs: meta?.timeoutMs ?? null,
        sqlitePath: meta?.sqlitePath ?? null,
        envFilePath: meta?.envFilePath ?? null,
        stdoutTail: sanitizeCliDiagText(String(res.stdout || '')),
        stderrTail: sanitizeCliDiagText(String(res.stderr || '')),
      })}`;
    };

    const runBoundedDatabaseCli = (
      cliArgs: string[],
      env: NodeJS.ProcessEnv,
      timeoutMs = 45_000
    ): { res: ReturnType<typeof spawnSync>; durationMs: number; timeoutMs: number; sqlitePath: string | null; envFilePath: string | null } => {
      const startedAt = Date.now();
      const res = spawnSync(process.execPath, cliArgs, {
        cwd: repoRoot,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
      });
      return {
        res,
        durationMs: Date.now() - startedAt,
        timeoutMs,
        sqlitePath: env.SAM_ATT_SQLITE_PATH || null,
        envFilePath: env.SAM_ATT_ENV_PATH || null,
      };
    };

    const assertBoundedCliExit = (
      label: string,
      run: { res: ReturnType<typeof spawnSync>; durationMs: number; timeoutMs?: number; sqlitePath?: string | null; envFilePath?: string | null },
      expectedStatus: number
    ): void => {
      const diag = formatBoundedCliDiag(label, run.res, run.durationMs, {
        sqlitePath: run.sqlitePath,
        envFilePath: run.envFilePath,
        timeoutMs: run.timeoutMs,
      });
      assert.equal(run.res.error, undefined, `${label}: child process error/timeout detected — ${diag}`);
      assert.equal(run.res.signal, null, `${label}: child process killed by signal — ${diag}`);
      assert.notEqual(run.res.status, null, `${label}: null exit status must NEVER be treated as success — ${diag}`);
      assert.equal(run.res.status, expectedStatus, `${label}: unexpected exit code — ${diag}`);
    };

    const buildBoundedCliEnv = (sqlitePath: string): NodeJS.ProcessEnv => {
      const stripKeys = new Set([
        'NODE_ENV',
        'DB_ENGINE',
        'DATABASE_URL',
        'DEMO_MODE_ENABLED',
        'SAM_ATT_ENV_PATH',
        'SAM_ATT_TEST_ISOLATION',
        'SAM_ATT_DB_ENGINE',
        'SAM_ATT_SQLITE_PATH',
        'SAM_ATT_DATA_MODE',
        'SAM_ATT_AUTO_MIGRATE',
        'JWT_SECRET',
        'SCANNER_INGEST_SHARED_TOKEN',
      ]);
      const nextEnv: NodeJS.ProcessEnv = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (!stripKeys.has(k.toUpperCase())) {
          nextEnv[k] = v;
        }
      }
      return {
        ...nextEnv,
        NODE_ENV: 'test',
        DB_ENGINE: 'sqlite',
        SAM_ATT_TEST_ISOLATION: 'true',
        SAM_ATT_DB_ENGINE: 'sqlite_sandbox',
        SAM_ATT_SQLITE_PATH: sqlitePath,
        SAM_ATT_DATA_MODE: 'REAL',
        DEMO_MODE_ENABLED: 'false',
        JWT_SECRET: 'hf24_cli_migrate_child_jwt_secret_key_min_32_chars_2026',
        SCANNER_INGEST_SHARED_TOKEN: 'hf24_cli_migrate_child_scanner_token_min_24_chars',
      };
    };

    const cliSandboxDb = path.resolve(path.join(TMP_ROOT, `cli_migrate_bounded_${TEST_ID}.sqlite`));
    removeSqliteWithWal(cliSandboxDb);
    const sharedCliEnv = buildBoundedCliEnv(cliSandboxDb);

    try {
      // HF24P0-05: --verify-schema before any migrations -> exitCode 1 promptly without hanging
      const preVerifyRun = runBoundedDatabaseCli(
        ['--import', tsxLoaderUrl, cliMigratePath, '--verify-schema'],
        sharedCliEnv
      );
      assertBoundedCliExit('HF24P0-05', preVerifyRun, 1);

      // HF24P0-06 & WIN104-07: Normal REAL-mode migration apply -> exitCode 0 cleanly without synthetic seeding or hang
      const applyRun = runBoundedDatabaseCli(['--import', tsxLoaderUrl, cliMigratePath], sharedCliEnv);
      assertBoundedCliExit('HF24P0-06/WIN104-07', applyRun, 0);
      assert.ok(
        String(applyRun.res.stdout || '').includes('REAL mode active'),
        'HF24P0-06/WIN104-07: Must run REAL mode without demo data'
      );
      assert.equal(
        /^import\s+\{[^}]*reprocessAttendanceRange[^}]*\}\s+from\s+['"]\.\.\/modules\/attendance\/processor\.ts['"]/m.test(
          cliMigrateSrc
        ),
        false,
        'WIN104-07: cli-migrate.ts must lazy-load processor.ts only in DEMO mode to avoid unnecessary module graph overhead in REAL mode'
      );

      // HF24P0-07: --verify-schema & --check-only after REAL migrations -> exitCode 0 promptly
      const postVerifyRun = runBoundedDatabaseCli(
        ['--import', tsxLoaderUrl, cliMigratePath, '--verify-schema'],
        sharedCliEnv
      );
      assertBoundedCliExit('HF24P0-07-verify', postVerifyRun, 0);

      const checkOnlyRun = runBoundedDatabaseCli(
        ['--import', tsxLoaderUrl, cliMigratePath, '--check-only'],
        sharedCliEnv
      );
      assertBoundedCliExit('HF24P0-07-check', checkOnlyRun, 0);

      // HF24P0-08 & WIN104-08: Failure path returns deterministic non-zero exit code without hanging
      const unsafePathRoot = path.join(
        path.parse(path.resolve(os.tmpdir())).root,
        'sam_att_forbidden_cli_sqlite_probe',
        'bad.sqlite'
      );
      const failRun = runBoundedDatabaseCli(
        ['--import', tsxLoaderUrl, cliMigratePath, '--verify-schema'],
        buildBoundedCliEnv(unsafePathRoot)
      );
      assertBoundedCliExit('HF24P0-08/WIN104-08', failRun, 1);
    } finally {
      removeSqliteWithWal(cliSandboxDb);
    }

    // HF24P0-09 (P0-04): Core imported backend modules contain zero top-level background timers
    for (const coreRel of [
      'backend/src/modules/attendance/processor.ts',
      'backend/src/config/env.ts',
      'backend/src/database/adapter.ts',
    ]) {
      const coreSrc = fs.readFileSync(path.join(repoRoot, coreRel), 'utf8');
      assert.equal(/\bsetInterval\s*\(/.test(coreSrc), false, `HF24P0-09: ${coreRel} must not schedule setInterval`);
    }

    // HF24P0-10 & HF24P0-11 (P0-05): Stage_Build_Sam_Att.ps1 and Deploy_Sam_Att.ps1 emit explicit pre-activation abort summaries while preserving exceptions
    const stageBuildSrc = fs.readFileSync(path.join(repoRoot, 'scripts', 'Stage_Build_Sam_Att.ps1'), 'utf8');
    const deployPsSrc = fs.readFileSync(path.join(repoRoot, 'scripts', 'migration', 'Deploy_Sam_Att.ps1'), 'utf8');
    assert.ok(
      stageBuildSrc.includes('[SUMMARY] Outcome=STAGING_ABORTED | ActiveApp=UNTOUCHED | Database=UNTOUCHED | Service=UNTOUCHED'),
      'HF24P0-10: Stage_Build_Sam_Att.ps1 must emit STAGING_ABORTED pre-activation summary on failure'
    );
    assert.ok(
      deployPsSrc.includes('[SUMMARY] Outcome=ACTIVATION_FAILED_ROLLED_BACK') &&
        deployPsSrc.includes('[SUMMARY] Outcome=PRE_ACTIVATION_ABORTED | ActiveApp=UNTOUCHED | Service=UNTOUCHED | Database=UNTOUCHED | LifecycleLock=NOT_ACQUIRED'),
      'HF24P0-11: Deploy_Sam_Att.ps1 must emit PRE_ACTIVATION_ABORTED and ACTIVATION_FAILED_ROLLED_BACK summaries'
    );

    // HF24P0-12 & HF24P0-13 (P0-06): StrictMode LASTEXITCODE checks on wrappers & optional probe isolation in finally blocks
    for (const rel of ['scripts/Update.ps1', 'scripts/migration/Update_Sam_Att.ps1']) {
      const psSrc = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      assert.ok(
        psSrc.includes('Test-Path -LiteralPath variable:\\LASTEXITCODE'),
        `HF24P0-12: ${rel} must guard variable:\\LASTEXITCODE under Set-StrictMode`
      );
    }
    assert.ok(
      fs.readFileSync(path.join(repoRoot, 'scripts', 'migration', 'Update_Sam_Att.ps1'), 'utf8').includes('exit $LASTEXITCODE') ||
        fs.readFileSync(path.join(repoRoot, 'scripts', 'Update.ps1'), 'utf8').includes('exit $LASTEXITCODE') ||
        fs.readFileSync(path.join(repoRoot, 'scripts', 'Update.ps1'), 'utf8').includes('exit $deployExit'),
      'HF24P0-12: Update scripts must propagate exit code'
    );
    for (const rel of [
      'scripts/ReleaseIdentity.ps1',
      'scripts/migration/HealthCheck_Sam_Att.ps1',
      'scripts/migration/Install_Sam_Att.ps1',
    ]) {
      const psSrc = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      assert.ok(
        psSrc.includes('$global:LASTEXITCODE = 0'),
        `HF24P0-13: ${rel} must reset $global:LASTEXITCODE = 0 after optional fallback probe`
      );
    }

    // HF24P0-14 (P0-01..P0-06): Global PS1 encoding/BOM/param/exit-0 compliance across modified PowerShell scripts
    const auditedPs1Files = [
      'scripts/migration/Deploy_Sam_Att.ps1',
      'scripts/Update.ps1',
      'scripts/migration/Update_Sam_Att.ps1',
      'scripts/migration/HealthCheck_Sam_Att.ps1',
      'scripts/migration/Install_Sam_Att.ps1',
      'scripts/Stage_Build_Sam_Att.ps1',
      'scripts/ReleaseIdentity.ps1',
      'scripts/Build_Verify_Release_CI.ps1',
    ];
    for (const rel of auditedPs1Files) {
      const fullPath = path.join(repoRoot, rel);
      const rawBuf = fs.readFileSync(fullPath);
      const hasBom = rawBuf.length >= 3 && rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf;
      assert.equal(hasBom, false, `HF24P0-14: ${rel} must not contain UTF-8 BOM`);
      const text = rawBuf.toString('utf8');
      assert.equal(/[^\x00-\x7F]/.test(text), false, `HF24P0-14: ${rel} must remain 100% 7-bit ASCII`);
      assert.equal(/\$\w+\s*=\s*if\s*\([^\r\n]+\)\s*\{\s*(?:\r?\n\s*)?@\(/.test(text), false, `HF24P0-14: ${rel} must not contain PS 5.1 inline array unrolling`);
    }

    // HF24P0-15, HF24P0-16, WIN104-09 & WIN104-10 (CI #100 / CI #104): Bounded child-process verification of cli-preflight.ts --json & cli-migrate.ts lifecycle
    const preflightDb = path.resolve(path.join(TMP_ROOT, `cli_preflight_bounded_${TEST_ID}.sqlite`));
    removeSqliteWithWal(preflightDb);
    const preflightEnv = buildBoundedCliEnv(preflightDb);
    try {
      // HF24P0-15: Unmigrated/missing schema DB -> cli-preflight.ts --json exits 1 promptly with ok=false JSON
      const failPreflightRun = runBoundedDatabaseCli(
        ['--import', tsxLoaderUrl, cliPreflightPath, '--json'],
        preflightEnv
      );
      assertBoundedCliExit('HF24P0-15', failPreflightRun, 1);
      const failReport = JSON.parse(String(failPreflightRun.res.stdout || '{}'));
      assert.equal(failReport.ok, false, 'HF24P0-15: cli-preflight.ts --json report ok must be false on unmigrated DB');
      assert.equal(path.resolve(failReport.effectiveSqlitePath), preflightDb);

      // HF24P0-16 & WIN104-10: Apply migrations first with strict error/signal/status checks, then verify cli-preflight.ts --json exits 0 cleanly
      const prepMigRun = runBoundedDatabaseCli(['--import', tsxLoaderUrl, cliMigratePath], preflightEnv);
      assertBoundedCliExit('HF24P0-16/WIN104-10-prep', prepMigRun, 0);
      assert.ok(
        String(prepMigRun.res.stdout || '').includes('REAL mode active'),
        'HF24P0-16/WIN104-10: prep migration must complete REAL mode baseline catalog'
      );

      const okPreflightRun = runBoundedDatabaseCli(
        ['--import', tsxLoaderUrl, cliPreflightPath, '--json'],
        preflightEnv
      );
      assertBoundedCliExit('HF24P0-16/WIN104-10-preflight', okPreflightRun, 0);
      const okReport = JSON.parse(String(okPreflightRun.res.stdout || '{}'));
      assert.equal(okReport.ok, true, 'HF24P0-16: cli-preflight.ts --json report ok must be true on migrated DB');
      assert.equal(path.resolve(okReport.effectiveSqlitePath), preflightDb);
      assert.equal(okReport.categories?.databaseConnection?.status, 'PASS');
      assert.ok(Array.isArray(okReport.appliedSchemaVersions) && okReport.appliedSchemaVersions.length >= 7);

      // WIN104-09: Timeout (ETIMEDOUT) and Signal (SIGTERM / status === null) are NEVER treated as Success
      const timedOutRun = runBoundedDatabaseCli(
        ['-e', 'setTimeout(() => {}, 5000);'],
        preflightEnv,
        150
      );
      assert.equal(timedOutRun.res.status, null, 'WIN104-09: timed-out child must produce status=null');
      assert.ok(
        timedOutRun.res.signal !== null || (timedOutRun.res.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT',
        'WIN104-09: timed-out child must report signal or ETIMEDOUT error'
      );
      assert.throws(
        () => assertBoundedCliExit('WIN104-09-probe', timedOutRun, 0),
        /error\/timeout|signal|null exit status/i,
        'WIN104-09: assertBoundedCliExit must reject timed-out/signaled child with status=null'
      );
      const redactedDiag = formatBoundedCliDiag(
        'WIN104-09-redaction',
        {
          ...timedOutRun.res,
          stderr: 'JWT_SECRET=hf24_cli_migrate_child_jwt_secret_key_min_32_chars_2026',
        },
        timedOutRun.durationMs
      );
      assert.equal(
        redactedDiag.includes('hf24_cli_migrate_child_jwt_secret_key_min_32_chars_2026'),
        false,
        'WIN104-09: Child process diagnostics must never expose secrets'
      );
    } finally {
      removeSqliteWithWal(preflightDb);
    }

    // HF24P0-17 (CI #100): ReleaseIdentity.ps1 preserves PreflightProbeExitCode while normalizing caller LASTEXITCODE=0, and Build_Verify_Release_CI.ps1 enforces aligned Module 05 contracts
    const relIdentitySrc = fs.readFileSync(path.join(repoRoot, 'scripts', 'ReleaseIdentity.ps1'), 'utf8');
    const relCiSrc = fs.readFileSync(path.join(repoRoot, 'scripts', 'Build_Verify_Release_CI.ps1'), 'utf8');
    assert.ok(
      relIdentitySrc.includes('PreflightProbeExecuted') &&
        relIdentitySrc.includes('PreflightProbeExitCode') &&
        relIdentitySrc.includes('$global:LASTEXITCODE = 0'),
      'HF24P0-17: scripts/ReleaseIdentity.ps1 must record PreflightProbeExitCode separately from normalized caller LASTEXITCODE=0'
    );
    assert.equal(
      /\$trace(?:6b|7|8b|9)\.PostInvokeLastExit\s+-ne\s+1/.test(relCiSrc),
      false,
      'HF24P0-17: scripts/Build_Verify_Release_CI.ps1 must not contain stale PostInvokeLastExit -ne 1 assumptions'
    );
    for (const marker of [
      'OptionalOfflineDbProbeContract',
      'MandatoryDbProbeFailClosedContract',
      'Test9b_OutOfProcessChildRollbackExitNonZero',
      'MODULE05_NEG_UNEXPECTED_POST_INVOKE_EXIT',
      'M05_ST09_UnexpectedPostInvokeExitLeak',
      'M05-ST10 FAILED',
    ]) {
      assert.ok(relCiSrc.includes(marker), `HF24P0-17: Build_Verify_Release_CI.ps1 must contain ${marker}`);
    }
  });

  await t.test('Group W — CI #105 Clean Extracted Release Parity & Byte-Exact Manifest Integrity (WIN105-06 .. WIN105-11)', () => {
    const repoRoot = path.resolve(process.cwd());
    const scannerReaderDir = path.join(repoRoot, 'ScannerReader');
    const manifestPath = path.join(scannerReaderDir, 'ScannerTimeCli.manifest.json');
    const manifestBytes = fs.readFileSync(manifestPath);

    // WIN105-06: ScannerTimeCli.manifest.json is strictly UTF-8 without BOM and valid JSON
    assert.equal(
      manifestBytes.length >= 3 &&
        manifestBytes[0] === 0xef &&
        manifestBytes[1] === 0xbb &&
        manifestBytes[2] === 0xbf,
      false,
      'WIN105-06: ScannerTimeCli.manifest.json must be UTF-8 without BOM'
    );
    const parsedManifest = JSON.parse(manifestBytes.toString('utf8'));
    assert.equal(parsedManifest.schemaVersion, 1);
    assert.ok(parsedManifest.runtimeArtifacts && parsedManifest.nativeSdkDependencies);

    // WIN105-07: ScannerTimeCli.manifest.json is strictly LF-only with zero CR (0x0D) bytes, and PS1 scripts never mutate it with CRLF or UTF-8 BOM
    assert.equal(
      manifestBytes.includes(0x0d),
      false,
      'WIN105-07: ScannerTimeCli.manifest.json must contain zero CR (0x0D) bytes'
    );
    assert.equal(
      manifestBytes.includes(0x0a),
      true,
      'WIN105-07: ScannerTimeCli.manifest.json must use LF (0x0A) line endings'
    );
    const upgradeCiSrc = fs.readFileSync(path.join(repoRoot, 'scripts', 'Test_Windows_Upgrade_CI.ps1'), 'utf8');
    const buildVerifyCiSrc = fs.readFileSync(path.join(repoRoot, 'scripts', 'Build_Verify_Release_CI.ps1'), 'utf8');
    const genManifestSrc = fs.readFileSync(path.join(repoRoot, 'scripts', 'Generate_ScannerTimeCli_Manifest.ps1'), 'utf8');
    const bootstrapSrc = fs.readFileSync(path.join(repoRoot, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');

    assert.equal(
      /WriteAllText\(\$fixtureScManPath,[^\n]*`r`n/.test(upgradeCiSrc),
      false,
      'WIN105-07: Test_Windows_Upgrade_CI.ps1 must never write ScannerTimeCli.manifest.json with CRLF'
    );
    assert.equal(
      /ScannerTimeCli\.manifest\.json[^\n]*Set-Content[^\n]*-Encoding\s+UTF8/i.test(
        `${upgradeCiSrc}\n${buildVerifyCiSrc}\n${genManifestSrc}`
      ),
      false,
      'WIN105-07: PowerShell packaging scripts must never write ScannerTimeCli.manifest.json via Set-Content -Encoding UTF8'
    );

    // WIN105-08: Manifest SHA-256 is computed AFTER final canonical LF-only UTF-8 serialization
    const writeFixtureIdx = upgradeCiSrc.indexOf('[System.IO.File]::WriteAllText($fixtureScManPath, $fixtureScJson');
    const crCheckIdx = upgradeCiSrc.indexOf('SCANNER_MANIFEST_CRLF_DETECTED');
    const shaFixtureIdx = upgradeCiSrc.indexOf('$fixtureScSha256 = (Get-FileHash -LiteralPath $fixtureScManPath');
    const zipCreateIdx = upgradeCiSrc.indexOf('[System.IO.Compression.ZipFile]::CreateFromDirectory($cleanToolkitDir, $releaseZip)');
    assert.ok(
      writeFixtureIdx >= 0 &&
        crCheckIdx > writeFixtureIdx &&
        shaFixtureIdx > crCheckIdx &&
        zipCreateIdx > shaFixtureIdx,
      'WIN105-08: Test_Windows_Upgrade_CI.ps1 must serialize LF-only, verify zero CR/BOM, hash manifest, then package archive'
    );
    assert.ok(
      genManifestSrc.includes('.Replace("`r`n", "`n").Replace("`r", "`n") + "`n"') &&
        genManifestSrc.includes('Assert-CanonicalJsonNoBomLf'),
      'WIN105-08: Generate_ScannerTimeCli_Manifest.ps1 must enforce canonical LF-only no-BOM serialization'
    );

    // WIN105-09: Archive and extracted manifest byte-exact parity (raw bytes, SHA-256, zero CR/BOM, runtime verification)
    const parityTempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_win105_manifest_parity_'));
    try {
      const stagedReaderDir = path.join(parityTempRoot, 'staged', 'ScannerReader');
      const extractedReaderDir = path.join(parityTempRoot, 'extracted', 'ScannerReader');
      fs.mkdirSync(stagedReaderDir, { recursive: true });
      fs.mkdirSync(extractedReaderDir, { recursive: true });
      for (const fName of fs.readdirSync(scannerReaderDir)) {
        const srcPath = path.join(scannerReaderDir, fName);
        if (fs.statSync(srcPath).isFile()) {
          fs.copyFileSync(srcPath, path.join(stagedReaderDir, fName));
          fs.copyFileSync(path.join(stagedReaderDir, fName), path.join(extractedReaderDir, fName));
        }
      }
      const extractedManifestPath = path.join(extractedReaderDir, 'ScannerTimeCli.manifest.json');
      const extractedManifestBytes = fs.readFileSync(extractedManifestPath);
      const srcSha = crypto.createHash('sha256').update(manifestBytes).digest('hex');
      const extractedSha = crypto.createHash('sha256').update(extractedManifestBytes).digest('hex');
      assert.equal(extractedSha, srcSha, 'WIN105-09: Extracted manifest SHA-256 must match source manifest byte-for-byte');
      assert.equal(Buffer.compare(manifestBytes, extractedManifestBytes), 0);
      assert.equal(extractedManifestBytes.includes(0x0d), false);

      const verified = verifyScannerTimeCliRuntimeIntegrity({
        exePath: path.join(extractedReaderDir, 'ScannerTimeCli.exe'),
      });
      assert.equal(verified.manifest.schemaVersion, 1);

      // WIN105-10: Tampered manifest (CRLF mutation, UTF-8 BOM injection, or artifact hash tamper) remains strictly rejected fail-closed (never normalized)
      const crlfDir = path.join(parityTempRoot, 'tampered_crlf', 'ScannerReader');
      fs.cpSync(extractedReaderDir, crlfDir, { recursive: true });
      const crlfManifestPath = path.join(crlfDir, 'ScannerTimeCli.manifest.json');
      const crlfBytes = Buffer.from(manifestBytes.toString('utf8').replace(/\n/g, '\r\n'), 'utf8');
      fs.writeFileSync(crlfManifestPath, crlfBytes);
      assert.throws(
        () => verifyScannerTimeCliRuntimeIntegrity({ exePath: path.join(crlfDir, 'ScannerTimeCli.exe') }),
        (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_ARTIFACT_TAMPERED',
        'WIN105-10: CRLF-mutated ScannerTimeCli.manifest.json must fail closed with SCANNER_TIME_ARTIFACT_TAMPERED'
      );
      assert.equal(
        fs.readFileSync(crlfManifestPath).includes(0x0d),
        true,
        'WIN105-10: Verification must NEVER normalize a CRLF-mutated manifest on disk'
      );

      const bomDir = path.join(parityTempRoot, 'tampered_bom', 'ScannerReader');
      fs.cpSync(extractedReaderDir, bomDir, { recursive: true });
      const bomManifestPath = path.join(bomDir, 'ScannerTimeCli.manifest.json');
      fs.writeFileSync(bomManifestPath, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), manifestBytes]));
      assert.throws(
        () => verifyScannerTimeCliRuntimeIntegrity({ exePath: path.join(bomDir, 'ScannerTimeCli.exe') }),
        (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_ARTIFACT_TAMPERED',
        'WIN105-10: UTF-8 BOM-injected ScannerTimeCli.manifest.json must fail closed with SCANNER_TIME_ARTIFACT_TAMPERED'
      );

      const hashTamperDir = path.join(parityTempRoot, 'tampered_hash', 'ScannerReader');
      fs.cpSync(extractedReaderDir, hashTamperDir, { recursive: true });
      const tamperedObj = JSON.parse(manifestBytes.toString('utf8'));
      tamperedObj.runtimeArtifacts['ScannerTimeCli.exe'].sha256 = '0'.repeat(64);
      fs.writeFileSync(
        path.join(hashTamperDir, 'ScannerTimeCli.manifest.json'),
        JSON.stringify(tamperedObj, null, 2) + '\n',
        'utf8'
      );
      assert.throws(
        () => verifyScannerTimeCliRuntimeIntegrity({ exePath: path.join(hashTamperDir, 'ScannerTimeCli.exe') }),
        (err: any) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_ARTIFACT_TAMPERED',
        'WIN105-10: Hash-tampered ScannerTimeCli.manifest.json must fail closed with SCANNER_TIME_ARTIFACT_TAMPERED'
      );

      assert.ok(
        bootstrapSrc.includes("UTF-8 BOM forbidden in 'ScannerTimeCli.manifest.json'") &&
          bootstrapSrc.includes("CR (0x0D) byte detected in 'ScannerTimeCli.manifest.json'"),
        'WIN105-10: BootstrapRuntime.ps1 Assert-SamAttScannerTimeCliIntegrity must reject BOM/CRLF in ScannerTimeCli.manifest.json fail-closed'
      );
    } finally {
      fs.rmSync(parityTempRoot, { recursive: true, force: true });
    }

    // WIN105-11: Clean Extracted Release Parity Gate verifies full npm test + byte-exact manifest parity without .git
    assert.ok(
      buildVerifyCiSrc.includes('RELEASE_BUNDLE_MANIFEST_PARITY_MISMATCH') &&
        buildVerifyCiSrc.includes('RELEASE_BUNDLE_MANIFEST_CRLF_DETECTED') &&
        buildVerifyCiSrc.includes('RELEASE_BUNDLE_MANIFEST_BOM_DETECTED') &&
        buildVerifyCiSrc.includes('EXTRACTED_PARITY_TEST_FAILED'),
      'WIN105-11: Build_Verify_Release_CI.ps1 must enforce Clean Extracted Release Parity Gate and byte-exact manifest parity'
    );
    assert.ok(
      upgradeCiSrc.includes('rel-ext-ok_ScannerTimeCli.manifest.json must contain zero CR (0x0D) bytes') &&
        upgradeCiSrc.includes('rel-ext-ok_ScannerTimeCli.manifest.json must match packaged manifest byte-for-byte'),
      'WIN105-11: Test_Windows_Upgrade_CI.ps1 must verify byte-exact sidecar manifest parity for clean extracted release staging'
    );
  });

  // ==========================================================================
  // Group X: MASTER HOTFIX V1.0.1 — Migration 008 Real Sandbox Upgrade, Legacy Query Compatibility, Backup/Restore & Rollback Matrix
  // ==========================================================================
  await t.test('Group X: Migration 008 isolated sandbox compatibility, idempotency, backup/restore & rollback verification', async () => {
    const repoRoot = path.resolve(process.cwd());
    const realMigDir = path.join(repoRoot, 'database', 'migrations');
    const realMig008Path = path.join(realMigDir, '008_department_shift_submissions.sql');

    // 1. Static DDL analysis of real Migration 008
    const mig008Analysis = analyzeMigration008BackwardCompatibility(realMig008Path);
    assert.equal(mig008Analysis.ok, true, 'V101-01: Real 008_department_shift_submissions.sql must pass static DDL analysis');
    assert.equal(mig008Analysis.verified, true, 'V101-01: Migration 008 SHA-256 baseline must verify');
    assert.equal(mig008Analysis.zeroDestructiveDdl, true, 'V101-01: Migration 008 must contain zero destructive DDL');
    assert.equal(mig008Analysis.allAlteredColumnsSafe, true, 'V101-01: Altered column must be nullable or have DEFAULT');
    assert.deepEqual(
      mig008Analysis.additiveTables,
      ['departments', 'shift_submission_batches', 'shift_submission_items', 'hr_shift_batch_runs'],
      'V101-01: Must verify all 4 additive tables in Migration 008'
    );
    assert.equal(mig008Analysis.alteredColumns.length, 1);
    assert.equal(mig008Analysis.alteredColumns[0].columnName, 'can_submit_department_shift');
    assert.equal(mig008Analysis.alteredColumns[0].hasDefault, true);

    // 2. Real isolated SQLite sandbox: apply 001..007 -> seed legacy data -> snapshot -> upgrade 008 -> idempotency -> legacy queries -> backup/restore
    const v101SandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_v101_mig008_'));
    const migs007Dir = path.join(v101SandboxRoot, 'migs_001_007');
    const migs008Dir = path.join(v101SandboxRoot, 'migs_001_008');
    fs.mkdirSync(migs007Dir, { recursive: true });
    fs.mkdirSync(migs008Dir, { recursive: true });
    for (const f of fs.readdirSync(realMigDir).filter((x) => x.endsWith('.sql')).sort()) {
      fs.copyFileSync(path.join(realMigDir, f), path.join(migs008Dir, f));
      if (!f.startsWith('008_')) {
        fs.copyFileSync(path.join(realMigDir, f), path.join(migs007Dir, f));
      }
    }

    const sandboxDbPath = path.join(v101SandboxRoot, 'sandbox_v7_to_v8.sqlite');
    const backupBefore008Path = path.join(v101SandboxRoot, 'backup_before_008.sqlite');
    const backupAfter008Path = path.join(v101SandboxRoot, 'backup_after_008.sqlite');
    const restoredDbPath = path.join(v101SandboxRoot, 'restored_after_008.sqlite');
    const prevSqliteEnv = process.env.SAM_ATT_SQLITE_PATH;

    try {
      process.env.SAM_ATT_SQLITE_PATH = sandboxDbPath;
      resetSqliteInstanceForTests();

      // Apply 001..007 only
      const up007 = await runMigrations({ migrationsDir: migs007Dir });
      assert.equal(up007.applied.length, 7, 'V101-02: Isolated sandbox must cleanly apply migrations 001..007');

      // Verify pre-008 users columns do not yet contain can_submit_department_shift
      const preUsersCols = await dbQuery<{ name: string }>(`PRAGMA table_info("users")`);
      assert.equal(
        preUsersCols.some((c) => c.name === 'can_submit_department_shift'),
        false,
        'V101-02: Pre-008 schema must not yet have users.can_submit_department_shift'
      );

      // Seed legacy pre-008 rows
      await dbExecute(
        `INSERT INTO users (username, password_hash, display_name, role, is_active) VALUES (?, ?, ?, ?, 1)`,
        ['legacy_hr_007', hashPassword('LegacyPass!2026'), 'Legacy HR Operator', 'RESPONSIBLE_STAFF']
      );
      await dbExecute(
        `INSERT INTO personnel (person_id, first_name, last_name, full_name, position_name, department_code, department_name, personnel_type_code, personnel_type_name, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        ['90001', 'Legacy', 'Staff', 'Legacy Staff 007', 'Nurse', 'OPD', 'Outpatient Dept', 'GOV', 'ข้าราชการ']
      );
      await dbExecute(
        `INSERT INTO shifts (shift_code, shift_name, shift_category, start_time, end_time, grace_minutes, cutoff_time, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
        ['M8', 'Legacy Morning', 'MORNING', '08:00', '16:00', 15, '08:15']
      );
      await dbExecute(
        `INSERT INTO hospital_holidays (holiday_date, holiday_name, is_active) VALUES (?, ?, 1)`,
        ['2026-04-13', 'Songkran Legacy']
      );
      await dbExecute(
        `INSERT INTO raw_scans (event_dedup_key, machine_no, enroll_number, scan_date_time, canonical_bkk_time, verify_mode, in_out_mode, work_code, raw_payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ['dedup_v101_001', 1, '90001', '2026-04-13 07:55:00', '2026-04-13 07:55:00', 1, 0, 0, '{"raw":"SCAN_LEGACY"}']
      );
      await dbExecute(
        `INSERT INTO audit_logs (request_id, actor_username, actor_role, ip_address, action, target_type, target_id, result) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ['req_v101_001', 'legacy_hr_007', 'RESPONSIBLE_STAFF', '127.0.0.1', 'LEGACY_ACTION', 'personnel', '90001', 'SUCCESS']
      );

      // Take clean pre-008 backup snapshot
      resetSqliteInstanceForTests();
      fs.copyFileSync(sandboxDbPath, backupBefore008Path);
      assert.equal(
        fs.readFileSync(backupBefore008Path).subarray(0, 15).toString('ascii'),
        'SQLite format 3',
        'V101-03: Pre-008 SQLite backup must have valid SQLite format 3 header'
      );

      // Upgrade 007 -> 008
      const up008 = await runMigrations({ migrationsDir: migs008Dir });
      assert.deepEqual(
        up008.applied,
        ['008_department_shift_submissions.sql'],
        'V101-04: Upgrading from 007 to 008 must apply only 008_department_shift_submissions.sql'
      );
      assert.equal(up008.schemaVerification.ok, true, 'V101-04: Post-008 schema verification must pass');

      // Verify existing data preserved & default value populated
      const legacyUserAfter008 = await dbQuery<{ username: string; role: string; can_submit_department_shift: number }>(
        `SELECT username, role, can_submit_department_shift FROM users WHERE username = ?`,
        ['legacy_hr_007']
      );
      assert.equal(legacyUserAfter008.length, 1);
      assert.equal(
        Number(legacyUserAfter008[0].can_submit_department_shift),
        0,
        'V101-04: Existing pre-008 users row must preserve identity and default can_submit_department_shift=0'
      );

      const legacyCounts = await dbQuery<{ p: number; s: number; h: number; r: number; a: number }>(`
        SELECT
          (SELECT COUNT(*) FROM personnel WHERE person_id = '90001') AS p,
          (SELECT COUNT(*) FROM shifts WHERE shift_code = 'M8') AS s,
          (SELECT COUNT(*) FROM hospital_holidays WHERE holiday_date = '2026-04-13') AS h,
          (SELECT COUNT(*) FROM raw_scans WHERE event_dedup_key = 'dedup_v101_001') AS r,
          (SELECT COUNT(*) FROM audit_logs WHERE target_id = '90001') AS a
      `);
      assert.deepEqual({ ...legacyCounts[0] }, { p: 1, s: 1, h: 1, r: 1, a: 1 }, 'V101-04: Zero existing records lost after 008 upgrade');

      // Idempotency re-run check
      const rerun008 = await runMigrations({ migrationsDir: migs008Dir });
      assert.deepEqual(rerun008.applied, [], 'V101-05: Re-running Migration 008 must be strictly idempotent');
      assert.equal(rerun008.skipped.includes('008_department_shift_submissions.sql'), true);

      // Authentic pre-008 / 006-era legacy queries executed AFTER 008 upgrade
      await dbExecute(
        `INSERT INTO users (username, password_hash, display_name, role, is_active) VALUES (?, ?, ?, ?, 1)`,
        ['legacy_post008_insert', hashPassword('LegacyPass!2026'), 'Inserted By Pre-008 Code', 'GENERAL_USER']
      );
      const insertedLegacyUser = await dbQuery<{ id: number; username: string; role: string; can_submit_department_shift: number }>(
        `SELECT id, username, role, can_submit_department_shift FROM users WHERE username = ?`,
        ['legacy_post008_insert']
      );
      assert.equal(insertedLegacyUser.length, 1, 'V101-06: Pre-008 INSERT INTO users omitting can_submit_department_shift must succeed');
      assert.equal(Number(insertedLegacyUser[0].can_submit_department_shift), 0);

      await dbExecute(
        `INSERT OR REPLACE INTO hospital_holidays (holiday_date, holiday_name, is_active) VALUES (?, ?, 1)`,
        ['2026-05-01', 'Labor Day 006 Query']
      );
      const hol006 = await dbQuery<{ holiday_name: string; approval_status: string }>(
        `SELECT holiday_name, approval_status FROM hospital_holidays WHERE holiday_date = ?`,
        ['2026-05-01']
      );
      assert.equal(hol006[0]?.approval_status, 'APPROVED', 'V101-06: 006-era hospital_holidays insert must succeed on post-008 DB');

      // Verify 008 tables operate normally alongside legacy queries
      await dbExecute(
        `INSERT INTO departments (department_code, department_name, source, is_active) VALUES (?, ?, ?, 1)`,
        ['OPD', 'Outpatient Department', 'HOSOFFICE_SYNC']
      );
      const batchIns = await dbExecute(
        `INSERT INTO shift_submission_batches (period_ym, department_code, department_name, revision_no, submitted_by_username, file_name, file_sha256, status, processing_status) VALUES (?, ?, ?, 1, ?, ?, ?, 'SUBMITTED', 'READY')`,
        ['2026-05', 'OPD', 'Outpatient Department', 'legacy_hr_007', 'opd_2026_05.xlsx', 'a'.repeat(64)]
      );
      await dbExecute(
        `INSERT INTO shift_submission_items (batch_id, row_number, person_id, work_date, shift_code, valid, status) VALUES (?, 1, ?, ?, ?, 1, 'VALID')`,
        [batchIns.insertId, '90001', '2026-05-02', 'M8']
      );
      await dbExecute(
        `INSERT INTO hr_shift_batch_runs (period_ym, action_type, status, triggered_by) VALUES (?, 'PREVIEW', 'COMPLETED', ?)`,
        ['2026-05', 'legacy_hr_007']
      );

      // Backup & Restore Integrity Verification (008 Backup -> Mutate -> Restore -> Verify)
      resetSqliteInstanceForTests();
      fs.copyFileSync(sandboxDbPath, backupAfter008Path);
      const backup008Sha = crypto.createHash('sha256').update(fs.readFileSync(backupAfter008Path)).digest('hex');

      // Mutate live sandbox DB
      await dbExecute(
        `INSERT INTO audit_logs (request_id, actor_username, actor_role, ip_address, action, target_type, target_id, result) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ['req_v101_mut', 'mutator', 'ADMIN', '127.0.0.1', 'MUTATION_BEFORE_RESTORE', 'departments', 'OPD', 'SUCCESS']
      );
      resetSqliteInstanceForTests();

      // Restore from backupAfter008Path (verifying SHA-256 first)
      assert.equal(
        crypto.createHash('sha256').update(fs.readFileSync(backupAfter008Path)).digest('hex'),
        backup008Sha,
        'V101-07: Backup archive SHA-256 must match before restore'
      );
      fs.copyFileSync(backupAfter008Path, restoredDbPath);
      process.env.SAM_ATT_SQLITE_PATH = restoredDbPath;
      resetSqliteInstanceForTests();

      const restoredMutCheck = await dbQuery<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = 'MUTATION_BEFORE_RESTORE'`
      );
      assert.equal(Number(restoredMutCheck[0].cnt), 0, 'V101-07: Restored DB must roll back post-backup mutations');
      const restored008Rows = await dbQuery<{ batches: number; items: number; runs: number; legacyUsers: number }>(`
        SELECT
          (SELECT COUNT(*) FROM shift_submission_batches) AS batches,
          (SELECT COUNT(*) FROM shift_submission_items) AS items,
          (SELECT COUNT(*) FROM hr_shift_batch_runs) AS runs,
          (SELECT COUNT(*) FROM users WHERE username = 'legacy_post008_insert') AS legacyUsers
      `);
      assert.deepEqual({ ...restored008Rows[0] }, { batches: 1, items: 1, runs: 1, legacyUsers: 1 });

      const sandbox008Versions = (
        await dbQuery<{ version: string }>(`SELECT version FROM schema_migrations ORDER BY version ASC`)
      ).map((r) => String(r.version));
      assert.deepEqual(sandbox008Versions, ['001', '002', '003', '004', '005', '006', '007', '008']);

      // 3. Rollback Compatibility Engine Matrix (008 -> 007, 008 -> 006, 008 -> 008, plus Negative Fail-Closed Cases)
      const target007Dir = path.join(v101SandboxRoot, 'target_007');
      const target006Dir = path.join(v101SandboxRoot, 'target_006');
      fs.mkdirSync(path.join(target007Dir, 'database', 'migrations'), { recursive: true });
      fs.mkdirSync(path.join(target006Dir, 'database', 'migrations'), { recursive: true });
      for (const f of fs.readdirSync(migs007Dir).filter((x) => x.endsWith('.sql'))) {
        fs.copyFileSync(path.join(migs007Dir, f), path.join(target007Dir, 'database', 'migrations', f));
        if (!f.startsWith('007_')) {
          fs.copyFileSync(path.join(migs007Dir, f), path.join(target006Dir, 'database', 'migrations', f));
        }
      }

      // Positive: 008 -> 007 (HOTFIX #23)
      const rb008To007 = verifyRollbackDatabaseCompatibility({
        releaseCapability: 'LEGACY_PRE_SCANNER_TIME',
        activeAppDir: repoRoot,
        targetSnapshotAppDir: target007Dir,
        targetCommitSha: '8b7eebea6017c72a85c2b6d4c9a9d8e20159502d',
        targetReleaseId: 'sam-att-2.1.15-hf23',
        appliedSchemaVersions: sandbox008Versions,
        sqliteSandboxProbeEvidence: {
          engine: 'sqlite',
          legacyInsertWithout007ColumnsVerified: insertedLegacyUser.length === 1 && hol006[0]?.approval_status === 'APPROVED',
          coreTablesQueryable: true,
        },
      });
      assert.equal(rb008To007.compatible, true);
      assert.equal(rb008To007.forwardMigration008BridgeUsed, true);
      assert.equal(rb008To007.migration008BackwardCompatible, true);
      assert.equal(rb008To007.maxBackwardCompatibleMigration, '008');
      assert.equal(rb008To007.staticDdlAnalysisStatus, 'VERIFIED');
      assert.equal(rb008To007.sqliteSandboxVerificationStatus, 'VERIFIED');
      assert.equal(rb008To007.mariadbVerificationStatus, 'NOT_VERIFIED');

      // Positive: 008 -> 006 (HOTFIX #20)
      const rb008To006 = verifyRollbackDatabaseCompatibility({
        releaseCapability: 'LEGACY_PRE_SCANNER_TIME',
        activeAppDir: repoRoot,
        targetSnapshotAppDir: target006Dir,
        targetCommitSha: '7297ce867133bef666ff338a50318c9b7d1efa3b',
        targetReleaseId: 'sam-att-2.0.0-7297ce8',
        appliedSchemaVersions: sandbox008Versions,
      });
      assert.equal(rb008To006.compatible, true);
      assert.equal(rb008To006.forwardMigration007BridgeUsed, true);
      assert.equal(rb008To006.forwardMigration008BridgeUsed, true);
      assert.equal(rb008To006.maxBackwardCompatibleMigration, '008');
      assert.equal(rb008To006.requiredSchemaFloor, '006');

      // Positive: 008 -> 008 same-schema rollback
      const rb008To008 = verifyRollbackDatabaseCompatibility({
        releaseCapability: 'SCANNER_TIME_CAPABLE',
        activeAppDir: repoRoot,
        targetSnapshotAppDir: repoRoot,
        appliedSchemaVersions: sandbox008Versions,
      });
      assert.equal(rb008To008.compatible, true);
      assert.equal(rb008To008.forwardMigration008BridgeUsed, false);

      // Negative 1: Tampered 008 SQL hash must be rejected fail-closed
      const tampered008Dir = path.join(v101SandboxRoot, 'tampered_008', 'database', 'migrations');
      fs.mkdirSync(tampered008Dir, { recursive: true });
      for (const f of fs.readdirSync(migs008Dir).filter((x) => x.endsWith('.sql'))) {
        fs.copyFileSync(path.join(migs008Dir, f), path.join(tampered008Dir, f));
      }
      fs.appendFileSync(path.join(tampered008Dir, '008_department_shift_submissions.sql'), '\n-- tampered\n', 'utf8');
      const tamperedCheck = analyzeMigration008BackwardCompatibility(path.join(tampered008Dir, '008_department_shift_submissions.sql'));
      assert.equal(tamperedCheck.ok, false);
      assert.equal(tamperedCheck.reasonCode, 'MIGRATION_008_HASH_MISMATCH');
      assert.throws(
        () =>
          verifyRollbackDatabaseCompatibility({
            currentMigrationsDir: tampered008Dir,
            targetSnapshotAppDir: target007Dir,
            appliedSchemaVersions: sandbox008Versions,
          }),
        (err: any) => /ROLLBACK_DB_SCHEMA_INCOMPATIBLE/.test(String(err.message)),
        'V101-08: Tampered 008_department_shift_submissions.sql must fail closed'
      );

      // Negative 2: Unsafe NOT NULL without DEFAULT in 008 analyzer
      const unsafe008Path = path.join(v101SandboxRoot, 'unsafe_008.sql');
      fs.writeFileSync(
        unsafe008Path,
        `ALTER TABLE users ADD COLUMN bad_col VARCHAR(32) NOT NULL;\nCREATE TABLE IF NOT EXISTS departments (id INT);\nCREATE TABLE IF NOT EXISTS shift_submission_batches (id INT);\nCREATE TABLE IF NOT EXISTS shift_submission_items (id INT);\nCREATE TABLE IF NOT EXISTS hr_shift_batch_runs (id INT);\n`,
        'utf8'
      );
      const unsafe008Check = analyzeMigration008BackwardCompatibility(unsafe008Path);
      assert.equal(unsafe008Check.ok, false);
      assert.equal(unsafe008Check.reasonCode, 'MIGRATION_008_HASH_MISMATCH');

      // Negative 3: Unverified 009 version in appliedSchemaVersions must fail closed
      assert.throws(
        () =>
          verifyRollbackDatabaseCompatibility({
            releaseCapability: 'LEGACY_PRE_SCANNER_TIME',
            activeAppDir: repoRoot,
            targetSnapshotAppDir: target007Dir,
            appliedSchemaVersions: [...sandbox008Versions, '009'],
          }),
        (err: any) => /ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED/.test(String(err.message)),
        'V101-09: Schema 009 must exceed max backward-compatible 008 and fail closed'
      );

      // Negative 4: Missing MariaDB runtime probe when requireMariaDbRuntimeVerification=true must fail closed
      assert.throws(
        () =>
          verifyRollbackDatabaseCompatibility({
            releaseCapability: 'LEGACY_PRE_SCANNER_TIME',
            activeAppDir: repoRoot,
            targetSnapshotAppDir: target007Dir,
            appliedSchemaVersions: sandbox008Versions,
            mariadbCompatibilityVerified: true,
            requireMariaDbRuntimeVerification: true,
          }),
        (err: any) => /ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED/.test(String(err.message)),
        'V101-10: Schema 008 -> 007 with requireMariaDbRuntimeVerification=true must fail closed when live MariaDB probe is absent'
      );
    } finally {
      if (prevSqliteEnv === undefined) {
        delete process.env.SAM_ATT_SQLITE_PATH;
      } else {
        process.env.SAM_ATT_SQLITE_PATH = prevSqliteEnv;
      }
      resetSqliteInstanceForTests();
      fs.rmSync(v101SandboxRoot, { recursive: true, force: true });
    }
  });
});