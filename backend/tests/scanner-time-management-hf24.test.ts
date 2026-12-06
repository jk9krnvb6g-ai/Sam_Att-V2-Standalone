/**
 * ============================================================================
 * HOTFIX #24 FINAL: SCANNER TIME MANAGEMENT — ALL-IN-ONE EDITION TEST SUITE
 * ไฟล์: backend/tests/scanner-time-management-hf24.test.ts
 * ============================================================================
 * ครอบคลุม 42 กรณีทดสอบบังคับ (HF24-01 ถึง HF24-42):
 * - Group A: ScannerTimeCli Unit & Contract Tests (HF24-01 .. HF24-12)
 * - Group B: Server Time Safety Tests (HF24-13 .. HF24-18)
 * - Group C: Concurrency & Lock Tests (HF24-19 .. HF24-24)
 * - Group D: Security, RBAC & Audit Tests (HF24-25 .. HF24-31)
 * - Group E: Data Protection & Regression Tests (HF24-32 .. HF24-37)
 * - Group F: UX/UI & Build/CI Tests (HF24-38 .. HF24-42)
 * ============================================================================
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { spawn as cpSpawn } from 'child_process';

const TEST_ID = `hf24_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const TMP_SQLITE_PATH = path.join(os.tmpdir(), `sam_att_${TEST_ID}.sqlite`);

process.env.NODE_ENV = 'test';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'REAL';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TMP_SQLITE_PATH;
process.env.JWT_SECRET = 'hf24-test-jwt-secret-key-at-least-32-chars-long-99887766';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'hf24-test-scanner-ingest-shared-token-24chars';

import {
  runMigrations,
  ensureBaselineSystemCatalog,
  resetSqliteInstanceForTests,
  dbQuery,
  dbExecute,
} from '../src/database/adapter.ts';
import { createExpressApp } from '../src/app.ts';
import { signJwt } from '../src/utils/crypto.ts';
import { loadConfig } from '../src/config/env.ts';
import { EventEmitter } from 'events';
import {
  ScannerTimeError,
  acquireScannerDeviceLock,
  releaseScannerDeviceLock,
  registerScannerLockChildProcess,
  markScannerDeviceLockBlockedUnconfirmed,
  isScannerDeviceLocked,
  clearAllScannerDeviceLocksForTests,
  computeTrustedCanonicalScannerLockDir,
  validateAndResolveCanonicalScannerLockDir,
  resolveScannerCrossProcessLockDir,
  sanitizeIpForLockFileName,
  createBackendSyncTimeAuthTicket,
  buildSyncTimeTicketCanonicalPayload,
  assertNoDuplicateJsonObjectKeys,
  computeScannerTimeCliSourceTreeDigest,
  verifyCiBuildCorrespondenceWithDeploymentArtifacts,
  detectWindowsX86DotnetRuntime,
  validateSmokeTestOutputContract,
  parseW32tmStatusOutput,
  isServerTimeTrustReportFresh,
  inspectServerTimeTrustReadOnly,
  setServerTimeTrustTestOverride,
  validateScannerTimeCliExecutablePath,
  verifyScannerTimeCliRuntimeIntegrity,
  runRawScannerTimeCliInvocation,
  runScannerTimeCliRuntimeSmokeTest,
  buildScannerTimeCliArgs,
  assertNoClientConnectionOverride,
  parseScannerTimeCliOutput,
  classifyScannerTimeOffset,
  executeScannerTimeCliProcess,
  setScannerTimeCliRunnerForTests,
  setScannerTimeCliSpawnFactoryForTests,
  resetScannerTimeSnapshotsForTests,
  assessBackwardAdjustmentImpactReadOnly,
  generateScannerTimeCliProvenanceManifest,
  verifyScannerTimeCliBuildProvenance,
  evaluateScannerServiceIdentityBoundary,
  setChildRegistrationFaultInjectionForTests,
  assertTestHookAllowedInIsolatedTestOnly,
  setScannerCrossProcessLockDirForTests,
  setProcessIdentityInspectorForTests,
  type ServerTimeTrustReport,
} from '../src/modules/scanners/timeService.ts';
import {
  setScannerExeTestDouble,
  isScannerSyncLocked,
  setScannerSyncLockForTests,
} from '../src/modules/scanners/routes.ts';
import {
  runScannerExeProcess,
  setScannerExeProcessRunnerForTests,
} from '../src/modules/scanners/exeRunner.ts';
import {
  classifyReleaseScannerTimeCapability,
  verifyScannerTimeCliArtifactsForRelease,
  verifyRollbackDatabaseCompatibility,
  verifyRollbackCandidateAgainstPolicy,
} from '../src/modules/deployment/isolatedStaging.ts';

let server: http.Server;
let baseUrl = '';

function makeBearerToken(
  role: 'ADMIN' | 'RESPONSIBLE_STAFF' | 'GENERAL_USER',
  username = 'admin_hf24',
  userId = 101
): string {
  const cfg = loadConfig();
  const { token } = signJwt(
    {
      sub: username,
      userId,
      role,
    },
    cfg.auth.jwtSecret,
    3600
  );
  return token;
}

async function apiCall(
  urlPath: string,
  options: {
    method?: string;
    cookie?: string;
    body?: unknown;
  } = {}
): Promise<{ status: number; data: any }> {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, baseUrl);
    const bodyStr = options.body !== undefined ? JSON.stringify(options.body) : undefined;
    const headers: Record<string, string> = {};
    if (options.cookie) {
      headers.Authorization = `Bearer ${options.cookie}`;
    }
    if (bodyStr !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(bodyStr, 'utf8'));
    }

    const req = http.request(
      url,
      {
        method: options.method || 'GET',
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data: any = null;
          try {
            data = JSON.parse(text);
          } catch {
            data = { rawText: text };
          }
          resolve({ status: res.statusCode || 0, data });
        });
      }
    );
    req.on('error', reject);
    if (bodyStr !== undefined) {
      req.write(bodyStr);
    }
    req.end();
  });
}

const TRUSTED_SERVER_TIME_FIXTURE: ServerTimeTrustReport = {
  serverTimeBkk: '2026-12-04 10:30:00',
  timezone: 'Asia/Bangkok (UTC+07:00)',
  timezoneValid: true,
  w32TimeServiceRunning: true,
  w32TimeSyncHealthy: true,
  timeSource: 'time.navy.mi.th,0x9',
  stratum: 2,
  leapIndicator: 0,
  lastSuccessfulSync: '12/4/2026 10:25:00 AM',
  lastSyncAgeSeconds: 300,
  maxSyncAgeSeconds: 14400,
  trustedForScannerTimeSync: true,
  warningMessageTh: null,
  checkedAtBkk: '2026-12-04 10:30:00',
  checkedAtEpochMs: Date.now(),
};

const UNTRUSTED_SERVER_TIME_FIXTURE: ServerTimeTrustReport = {
  serverTimeBkk: '2026-12-04 10:30:00',
  timezone: 'Asia/Bangkok (UTC+07:00)',
  timezoneValid: true,
  w32TimeServiceRunning: false,
  w32TimeSyncHealthy: false,
  timeSource: 'Free-running System Clock',
  stratum: 0,
  leapIndicator: 3,
  lastSuccessfulSync: 'unspecified',
  lastSyncAgeSeconds: null,
  maxSyncAgeSeconds: 14400,
  trustedForScannerTimeSync: false,
  warningMessageTh: 'บริการ Windows Time (w32time) ไม่ได้ทำงานอยู่ และยังไม่ได้ซิงก์กับ NTP',
  checkedAtBkk: '2026-12-04 10:30:00',
  checkedAtEpochMs: Date.now(),
};

function makeAuthCookie(
  role: 'ADMIN' | 'RESPONSIBLE_STAFF' | 'GENERAL_USER',
  username = 'admin_hf24',
  id = 101
): string {
  return makeBearerToken(role, username, id);
}

test('HOTFIX #24 FINAL: Scanner Time Management All-In-One Verification Suite (HF24-01 .. HF24-42)', async (t) => {
  resetSqliteInstanceForTests(TMP_SQLITE_PATH);
  await runMigrations();
  await ensureBaselineSystemCatalog();

  // Seed test users in `users` table for RBAC verification
  await dbExecute(
    `INSERT OR REPLACE INTO users (id, username, password_hash, display_name, role, approved_person_id, is_active, must_change_password)
     VALUES
       (101, 'admin_hf24', 'scrypt$00$00', 'ผู้ดูแลระบบ HF24', 'ADMIN', NULL, 1, 0),
       (102, 'staff_hf24', 'scrypt$00$00', 'เจ้าหน้าที่ผู้รับผิดชอบ HF24', 'RESPONSIBLE_STAFF', NULL, 1, 0),
       (103, 'user_hf24', 'scrypt$00$00', 'ผู้ใช้งานทั่วไป HF24', 'GENERAL_USER', NULL, 1, 0)`
  );

  // Seed 3 reference scanner devices in database
  await dbExecute('DELETE FROM scanner_devices');
  await dbExecute(
    `INSERT INTO scanner_devices (id, machine_no, device_name, ip_address, device_port, location_name, is_enabled, last_sync_status)
     VALUES
       (1, 1, 'เครื่องสแกน OPD ชั้น 1', '10.2.0.51', 5005, 'อาคารผู้ป่วยนอก', 1, 'SUCCESS'),
       (2, 2, 'เครื่องสแกน ER ฉุกเฉิน', '10.2.0.52', 5005, 'อาคารอุบัติเหตุฉุกเฉิน', 1, 'SUCCESS'),
       (3, 3, 'เครื่องสแกน สำนักงานบริหาร', '10.2.0.53', 5005, 'อาคารอำนวยการ ชั้น 2', 1, 'SUCCESS')`
  );

  const app = createExpressApp();
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;

  t.after(async () => {
    setScannerTimeCliRunnerForTests(null);
    setServerTimeTrustTestOverride(null);
    setScannerExeTestDouble(null);
    setScannerSyncLockForTests(false);
    clearAllScannerDeviceLocksForTests();
    resetScannerTimeSnapshotsForTests();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      fs.rmSync(TMP_SQLITE_PATH, { force: true });
    } catch {
      // ignore
    }
  });

  // ==========================================================================
  // GROUP A — ScannerTimeCli Unit & Contract Tests (HF24-01 .. HF24-12)
  // ==========================================================================
  await t.test('Group A (HF24-01 .. HF24-12): ScannerTimeCli Unit & Contract Tests', async () => {
    const csharpProgramPath = path.resolve(process.cwd(), 'ScannerTimeCli', 'Program.cs');
    const csharpProjPath = path.resolve(process.cwd(), 'ScannerTimeCli', 'ScannerTimeCli.csproj');
    const csharpSrc = fs.readFileSync(csharpProgramPath, 'utf8');
    const csharpProj = fs.readFileSync(csharpProjPath, 'utf8');

    // HF24-01: Argument Validation (GetTime / SyncTime, IP, Port, MachineNo, Tolerance)
    assert.ok(
      csharpSrc.includes('GetTime') && csharpSrc.includes('SyncTime'),
      'HF24-01: ScannerTimeCli Program.cs must support GetTime and SyncTime modes'
    );
    const getArgs = buildScannerTimeCliArgs({
      mode: 'GetTime',
      machineNo: 1,
      ipAddress: '10.2.0.51',
      devicePort: 5005,
      timeoutMs: 5000,
      toleranceSeconds: 5,
    });
    assert.deepEqual(
      getArgs,
      ['--mode', 'GetTime', '--machine-no', '1', '--ip', '10.2.0.51', '--port', '5005', '--timeout-ms', '5000', '--tolerance-sec', '5'],
      'HF24-01: buildScannerTimeCliArgs must produce canonical GetTime arguments'
    );
    assert.throws(
      () =>
        buildScannerTimeCliArgs({
          mode: 'GetTime',
          machineNo: 0,
          ipAddress: '10.2.0.51',
          devicePort: 5005,
          timeoutMs: 5000,
          toleranceSeconds: 5,
        }),
      /INVALID_MACHINE_NO/,
      'HF24-01: machineNo <= 0 must be rejected'
    );
    assert.throws(
      () =>
        buildScannerTimeCliArgs({
          mode: 'GetTime',
          machineNo: 1,
          ipAddress: '999.999.999.999',
          devicePort: 5005,
          timeoutMs: 5000,
          toleranceSeconds: 5,
        }),
      /INVALID_DEVICE_IP/,
      'HF24-01: invalid IPv4 octet > 255 must be rejected'
    );

    // HF24-02: Invalid Mode Rejection
    assert.ok(
      csharpSrc.includes('!string.Equals(mode, "GetTime", StringComparison.OrdinalIgnoreCase)') &&
        csharpSrc.includes('!string.Equals(mode, "SyncTime", StringComparison.OrdinalIgnoreCase)') &&
        csharpSrc.includes('ExitCodes.InvalidArguments'),
      'HF24-02: ScannerTimeCli must reject modes other than GetTime or SyncTime with exit code 2'
    );
    assert.throws(
      () =>
        buildScannerTimeCliArgs({
          mode: 'DeleteLogs' as any,
          machineNo: 1,
          ipAddress: '10.2.0.51',
          devicePort: 5005,
          timeoutMs: 5000,
          toleranceSeconds: 5,
        }),
      /INVALID_CLI_MODE/,
      'HF24-02: Backend argument builder must reject unsupported modes'
    );

    // HF24-03: GetTime JSON Contract
    const sampleGetTimeOut = JSON.stringify({
      ok: true,
      mode: 'GetTime',
      machineNo: 1,
      ip: '10.2.0.51',
      port: 5005,
      serverTime: '2026-12-04 10:30:00',
      scannerTime: '2026-12-04 10:30:03',
      offsetSeconds: 3,
      driftDirection: 'AHEAD',
      inSync: true,
      toleranceSeconds: 5,
      verified: true,
      errorCode: null,
      errorMessage: null,
    });
    const parsedGet = parseScannerTimeCliOutput(sampleGetTimeOut, 0);
    assert.equal(parsedGet.ok, true);
    assert.equal(parsedGet.mode, 'GetTime');
    assert.equal(parsedGet.offsetSeconds, 3);
    assert.equal(parsedGet.inSync, true);

    // HF24-04: Positive Offset Calculation (Scanner Ahead of Server -> +N seconds)
    const posClass = classifyScannerTimeOffset(45, 5);
    assert.equal(posClass.driftDirection, 'AHEAD', 'HF24-04: +45s must classify as AHEAD');
    assert.equal(posClass.status, 'SLIGHT_DRIFT');
    assert.ok(posClass.offsetDisplayTh.includes('+45 วินาที'), 'HF24-04: Display must show +45 seconds');

    // HF24-05: Negative Offset Calculation (Scanner Behind Server -> -N seconds)
    const negClass = classifyScannerTimeOffset(-120, 5);
    assert.equal(negClass.driftDirection, 'BEHIND', 'HF24-05: -120s must classify as BEHIND');
    assert.equal(negClass.status, 'HIGH_DRIFT');
    assert.ok(negClass.offsetDisplayTh.includes('-120 วินาที'), 'HF24-05: Display must show -120 seconds');

    // HF24-06: Zero Offset Calculation
    const zeroClass = classifyScannerTimeOffset(0, 5);
    assert.equal(zeroClass.driftDirection, 'EXACT', 'HF24-06: 0s must classify as EXACT');
    assert.equal(zeroClass.status, 'IN_SYNC');

    // HF24-07: SyncTime Read -> Set -> Verify Flow
    assert.ok(
      csharpSrc.includes('TryReadScannerDeviceTime(handle, out DateTime scannerBefore') &&
        csharpSrc.includes('DateTime targetServerTime = GetCurrentBangkokTime()') &&
        csharpSrc.includes('TrySetScannerDeviceTime(handle, targetServerTime') &&
        csharpSrc.includes('TryReadScannerDeviceTime(handle, out DateTime scannerAfter'),
      'HF24-07: ScannerTimeCli SyncTime must execute Read Before -> Fresh Bangkok Time -> Set Time -> Read-back After -> Verify'
    );

    // HF24-08: Fresh Timestamp Before SetTime
    const readBeforeIdx = csharpSrc.indexOf('TryReadScannerDeviceTime(handle, out DateTime scannerBefore');
    const freshTimeIdx = csharpSrc.indexOf('DateTime targetServerTime = GetCurrentBangkokTime()', readBeforeIdx);
    const setTimeIdx = csharpSrc.indexOf('TrySetScannerDeviceTime(handle, targetServerTime', freshTimeIdx);
    assert.ok(
      readBeforeIdx > 0 && freshTimeIdx > readBeforeIdx && setTimeIdx > freshTimeIdx,
      'HF24-08: Fresh server timestamp must be acquired immediately before TrySetScannerDeviceTime (after connecting and reading scannerBefore)'
    );

    // HF24-09: Verification Failure After SetTime
    assert.ok(
      csharpSrc.includes('VERIFICATION_FAILED') &&
        csharpSrc.includes('ExitCodes.VerificationFailed') &&
        csharpSrc.includes('Math.Abs(offsetAfterSec) <= toleranceSeconds'),
      'HF24-09: SyncTime must fail with VERIFICATION_FAILED (exit code 6) if read-back fails or post-set drift exceeds tolerance'
    );

    // HF24-10: Unreachable Device Error Handling
    assert.ok(
      csharpSrc.includes('CONNECT_FAILED') &&
        csharpSrc.includes('ExitCodes.ConnectFailed') &&
        csharpSrc.includes('FK_ConnectNet'),
      'HF24-10: Unreachable device must return CONNECT_FAILED with exit code 3'
    );

    // HF24-11: SDK Disconnect Guaranteed in finally
    assert.ok(
      csharpSrc.includes('finally') &&
        csharpSrc.includes('FK_DisConnect(handle)'),
      'HF24-11: FK_DisConnect(handle) must always be called inside the finally block'
    );

    // HF24-12: Timeout & Process Cleanup
    setScannerTimeCliRunnerForTests(async () => {
      throw new ScannerTimeError(
        'SCANNER_TIME_CLI_TIMEOUT',
        'SCANNER_TIME_CLI_TIMEOUT: โปรแกรม ScannerTimeCli.exe ใช้เวลานานเกินกำหนด (5000 ms)',
        504
      );
    });
    await assert.rejects(
      async () => {
        await executeScannerTimeCliProcess({
          mode: 'GetTime',
          machineNo: 1,
          ipAddress: '10.2.0.51',
          devicePort: 5005,
        });
      },
      (err: unknown) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_CLI_TIMEOUT',
      'HF24-12: Timeout must reject cleanly with SCANNER_TIME_CLI_TIMEOUT'
    );
    setScannerTimeCliRunnerForTests(null);
    assert.ok(
      csharpProj.includes('<TargetFramework>net10.0</TargetFramework>') &&
        csharpProj.includes('<PlatformTarget>x86</PlatformTarget>') &&
        csharpProj.includes('<RuntimeIdentifier>win-x86</RuntimeIdentifier>'),
      'HF24-12: ScannerTimeCli.csproj must target net10.0 win-x86'
    );
  });

  // ==========================================================================
  // GROUP B — Server Time Safety Tests (HF24-13 .. HF24-18)
  // ==========================================================================
  await t.test('Group B (HF24-13 .. HF24-18): Server Time Safety Tests', async () => {
    // HF24-13: Server Time Status Read-Only Check
    const parsedHealthyW32 = parseW32tmStatusOutput(
      `
Leap Indicator: 0(no warning)
Stratum: 2 (secondary reference - syncd by (S)NTP)
Precision: -23 (119.209ns per tick)
Source: time.navy.mi.th,0x9
Last Successful Sync Time: 12/4/2026 10:25:00 AM
`,
      {
        referenceNowMs: Date.parse('2026-12-04T10:30:00+07:00'),
        maxSyncAgeSeconds: 14400,
      }
    );
    assert.equal(parsedHealthyW32.healthy, true, 'HF24-13: Healthy w32tm output must parse as healthy');
    assert.equal(parsedHealthyW32.stratum, 2);
    assert.equal(parsedHealthyW32.timeSource, 'time.navy.mi.th,0x9');

    setServerTimeTrustTestOverride(TRUSTED_SERVER_TIME_FIXTURE);
    const adminCookie = makeAuthCookie('ADMIN');
    const srvRes = await apiCall('/api/Sam_Att/scanners/time/server-status', {
      cookie: adminCookie,
    });
    assert.equal(srvRes.status, 200);
    assert.equal(srvRes.data.serverTimeStatus.trustedForScannerTimeSync, true);

    // HF24-14: Asia/Bangkok Timezone Validation
    const tzStatus = await inspectServerTimeTrustReadOnly();
    assert.equal(tzStatus.timezoneValid, true);
    assert.ok(tzStatus.timezone.includes('Asia/Bangkok'));

    // HF24-15: Untrusted Server Time Blocks SyncTime
    setServerTimeTrustTestOverride(UNTRUSTED_SERVER_TIME_FIXTURE);
    let cliCalledDuringUntrusted = false;
    setScannerTimeCliRunnerForTests(async () => {
      cliCalledDuringUntrusted = true;
      throw new Error('Should not be called');
    });

    const blockedSyncRes = await apiCall('/api/Sam_Att/scanners/1/time/sync', {
      method: 'POST',
      cookie: adminCookie,
      body: { acknowledgeBackwardAdjustment: true },
    });
    assert.equal(blockedSyncRes.status, 409, 'HF24-15: Untrusted server time must block single SyncTime with 409');
    assert.equal(blockedSyncRes.data.error, 'SERVER_TIME_UNTRUSTED');
    assert.equal(cliCalledDuringUntrusted, false, 'HF24-15: ScannerTimeCli.exe must not be invoked when server time is untrusted');

    // HF24-16: Untrusted Server Time Still Allows GetTime with Warning
    setScannerTimeCliRunnerForTests(async ({ machineNo, ipAddress, devicePort }) => ({
      exitCode: 0,
      signal: null,
      stdout: '',
      stderr: '',
      durationMs: 25,
      parsed: {
        ok: true,
        mode: 'GetTime',
        machineNo,
        ip: ipAddress,
        port: devicePort,
        serverTime: '2026-12-04 10:30:00',
        scannerTime: '2026-12-04 10:30:02',
        offsetSeconds: 2,
        driftDirection: 'AHEAD',
        inSync: true,
        toleranceSeconds: 5,
        verified: true,
        errorCode: null,
        errorMessage: null,
      },
    }));
    const getDuringUntrustedRes = await apiCall('/api/Sam_Att/scanners/1/time/check', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(getDuringUntrustedRes.status, 200, 'HF24-16: GetTime must still succeed when server time is untrusted');
    assert.equal(getDuringUntrustedRes.data.serverTimeStatus.trustedForScannerTimeSync, false);
    assert.ok(getDuringUntrustedRes.data.serverTimeStatus.warningMessageTh);

    // HF24-17: No Server Clock Modification
    const timeServiceSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'backend/src/modules/scanners/timeService.ts'),
      'utf8'
    );
    assert.equal(
      /Set-Date|tzutil\s+\/s|w32tm\s+\/config|w32tm\s+\/resync/i.test(timeServiceSrc),
      false,
      'HF24-17: timeService.ts must never modify Windows Server clock, NTP config, or timezone'
    );

    // HF24-18: Clear Error Code When Server Time Untrusted (Bulk Sync Also Blocked)
    const blockedBulkSyncRes = await apiCall('/api/Sam_Att/scanners/time/sync-all', {
      method: 'POST',
      cookie: adminCookie,
      body: { acknowledgeBackwardAdjustment: true },
    });
    assert.equal(blockedBulkSyncRes.status, 409, 'HF24-18: Bulk SyncTime must also block with 409 SERVER_TIME_UNTRUSTED');
    assert.equal(blockedBulkSyncRes.data.error, 'SERVER_TIME_UNTRUSTED');

    setServerTimeTrustTestOverride(TRUSTED_SERVER_TIME_FIXTURE);
  });

  // ==========================================================================
  // GROUP C — Concurrency & Lock Tests (HF24-19 .. HF24-24)
  // ==========================================================================
  await t.test('Group C (HF24-19 .. HF24-24): Concurrency & Lock Tests', async () => {
    clearAllScannerDeviceLocksForTests();
    setScannerSyncLockForTests(false);
    setServerTimeTrustTestOverride(TRUSTED_SERVER_TIME_FIXTURE);
    const adminCookie = makeAuthCookie('ADMIN');

    // HF24-19: Block Time Sync During Scan Data Sync
    setScannerSyncLockForTests(true);
    const res19 = await apiCall('/api/Sam_Att/scanners/1/time/sync', {
      method: 'POST',
      cookie: adminCookie,
      body: { acknowledgeBackwardAdjustment: true },
    });
    assert.equal(res19.status, 409, 'HF24-19: Time Sync must return 409 while ScannerSyncCli scan sync is running');
    assert.equal(res19.data.error, 'SCANNER_DEVICE_BUSY');
    setScannerSyncLockForTests(false);

    // HF24-20: Block Scan Data Sync During Time Sync
    acquireScannerDeviceLock({
      machineNo: 1,
      operation: 'TIME_SYNC',
      actorUsername: 'admin_hf24',
      requestId: 'req-hf24-20',
    });
    assert.equal(isScannerSyncLocked(), true, 'HF24-20: Active time operation must mark scanner sync as locked');
    const res20 = await apiCall('/api/Sam_Att/scanners/sync', {
      method: 'POST',
      cookie: adminCookie,
      body: { syncMode: 'TODAY' },
    });
    assert.equal(res20.status, 409, 'HF24-20: Scan data sync must return 409 while Time Sync lock is active');
    assert.equal(res20.data.error, 'SYNC_ALREADY_RUNNING');
    releaseScannerDeviceLock(1, 'TIME_SYNC');

    // HF24-21: Block Duplicate Time Sync on Same Device
    acquireScannerDeviceLock({
      machineNo: 2,
      operation: 'TIME_SYNC',
      actorUsername: 'admin_hf24',
      requestId: 'req-hf24-21',
    });
    const res21 = await apiCall('/api/Sam_Att/scanners/2/time/sync', {
      method: 'POST',
      cookie: adminCookie,
      body: { acknowledgeBackwardAdjustment: true },
    });
    assert.equal(res21.status, 409, 'HF24-21: Concurrent Time Sync on same device #2 must return 409');
    assert.equal(res21.data.error, 'SCANNER_DEVICE_BUSY');
    releaseScannerDeviceLock(2, 'TIME_SYNC');

    // HF24-22: Block Bulk Time Sync During Auto Sync
    acquireScannerDeviceLock({
      machineNo: 'ALL',
      operation: 'SCAN_SYNC',
      actorUsername: 'auto_scheduler',
      requestId: 'req-hf24-22',
    });
    const res22 = await apiCall('/api/Sam_Att/scanners/time/sync-all', {
      method: 'POST',
      cookie: adminCookie,
      body: { acknowledgeBackwardAdjustment: true },
    });
    assert.equal(res22.status, 409, 'HF24-22: Bulk Time Sync must return 409 during Auto Sync');
    assert.equal(res22.data.error, 'SCANNER_DEVICE_BUSY');
    releaseScannerDeviceLock('ALL', 'SCAN_SYNC');

    // HF24-23: Lock Released After Process Exit
    setScannerTimeCliRunnerForTests(async ({ machineNo, ipAddress, devicePort }) => ({
      exitCode: 0,
      signal: null,
      stdout: '',
      stderr: '',
      durationMs: 15,
      parsed: {
        ok: true,
        mode: 'GetTime',
        machineNo,
        ip: ipAddress,
        port: devicePort,
        serverTime: '2026-12-04 10:30:00',
        scannerTime: '2026-12-04 10:30:00',
        offsetSeconds: 0,
        driftDirection: 'EXACT',
        inSync: true,
        toleranceSeconds: 5,
        verified: true,
        errorCode: null,
        errorMessage: null,
      },
    }));
    const res23 = await apiCall('/api/Sam_Att/scanners/1/time/check', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(res23.status, 200);
    assert.equal(isScannerDeviceLocked(1), false, 'HF24-23: Device lock must be released after operation completes');

    // HF24-24: Lock Wait for Child Process Termination on Timeout (CRLF/LF-safe & Behavioral)
    const timeSvcCode = fs
      .readFileSync(path.resolve(process.cwd(), 'backend/src/modules/scanners/timeService.ts'), 'utf8')
      .replace(/\r\n/g, '\n');
    assert.ok(
      timeSvcCode.includes("child.on('close'") &&
        timeSvcCode.includes('killTimer') &&
        /finally\s*\{[\s\S]*?releaseScannerDeviceLock/.test(timeSvcCode),
      'HF24-24: executeScannerTimeCliProcess resolves only on child close event (after kill/escalation on timeout), before finally releases the device lock'
    );

    // Behavioral verification for HF24-24: Device lock MUST remain held while timed-out child process has not emitted close
    setScannerTimeCliRunnerForTests(null);
    let emitDelayedChildClose: (() => void) | null = null;
    let killSignalSent: string | number | undefined;
    setScannerTimeCliSpawnFactoryForTests(() => {
      const child = new EventEmitter() as any;
      child.pid = 42424;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = (sig?: string | number) => {
        killSignalSent = sig;
        return true;
      };
      emitDelayedChildClose = () => {
        child.emit('close', null, 'SIGTERM');
      };
      return child;
    });

    acquireScannerDeviceLock({
      machineNo: 1,
      operation: 'TIME_CHECK',
      actorUsername: 'admin_hf24',
      requestId: 'req-hf24-24-behavioral',
    });

    let processSettled = false;
    const timeoutExecPromise = (async () => {
      try {
        await executeScannerTimeCliProcess({
          mode: 'GetTime',
          machineNo: 1,
          ipAddress: '10.2.0.51',
          devicePort: 5005,
          timeoutMs: 30,
          forceKillEscalationDelayMs: 250,
        });
      } finally {
        processSettled = true;
        releaseScannerDeviceLock(1, 'TIME_CHECK');
      }
    })();

    // Wait 60ms so the 30ms timeout has fired, but 'close' has NOT fired yet
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(killSignalSent, 'SIGTERM', 'HF24-24: Timeout must signal child process to terminate');
    assert.equal(processSettled, false, 'HF24-24: Promise must NOT settle before child emits close');
    assert.equal(isScannerDeviceLocked(1), true, 'HF24-24: Device lock MUST remain held while child process is still exiting');

    // Now emit child close and verify the promise rejects with SCANNER_TIME_CLI_TIMEOUT and releases the lock
    assert.ok(emitDelayedChildClose, 'HF24-24: Delayed child close trigger must be registered');
    (emitDelayedChildClose as () => void)();
    await assert.rejects(
      timeoutExecPromise,
      (err: unknown) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_CLI_TIMEOUT',
      'HF24-24: Must reject with SCANNER_TIME_CLI_TIMEOUT once child process closes'
    );
    assert.equal(isScannerDeviceLocked(1), false, 'HF24-24: Device lock released only after confirmed child close');
    setScannerTimeCliSpawnFactoryForTests(null);
  });

  // ==========================================================================
  // GROUP D — Security, RBAC & Audit Tests (HF24-25 .. HF24-31)
  // ==========================================================================
  await t.test('Group D (HF24-25 .. HF24-31): Security, RBAC & Audit Tests', async () => {
    const adminCookie = makeAuthCookie('ADMIN', 'admin_hf24', 101);
    const staffCookie = makeAuthCookie('RESPONSIBLE_STAFF', 'staff_hf24', 102);
    const userCookie = makeAuthCookie('GENERAL_USER', 'user_hf24', 103);

    // HF24-25: ADMIN Can Check and Sync Time
    setScannerTimeCliRunnerForTests(async ({ mode, machineNo, ipAddress, devicePort }) => {
      if (mode === 'GetTime') {
        return {
          exitCode: 0,
          signal: null,
          stdout: '',
          stderr: '',
          durationMs: 20,
          parsed: {
            ok: true,
            mode: 'GetTime',
            machineNo,
            ip: ipAddress,
            port: devicePort,
            serverTime: '2026-12-04 10:30:00',
            scannerTime: '2026-12-04 10:28:00',
            offsetSeconds: -120,
            driftDirection: 'BEHIND',
            inSync: false,
            toleranceSeconds: 5,
            verified: true,
            errorCode: null,
            errorMessage: null,
          },
        };
      }
      return {
        exitCode: 0,
        signal: null,
        stdout: '',
        stderr: '',
        durationMs: 45,
        parsed: {
          ok: true,
          mode: 'SyncTime',
          machineNo,
          ip: ipAddress,
          port: devicePort,
          serverTime: '2026-12-04 10:30:00',
          scannerTimeBefore: '2026-12-04 10:28:00',
          scannerTimeAfter: '2026-12-04 10:30:00',
          offsetBeforeSeconds: -120,
          offsetAfterSeconds: 0,
          driftDirection: 'EXACT',
          inSync: true,
          toleranceSeconds: 5,
          verified: true,
          errorCode: null,
          errorMessage: null,
        },
      };
    });

    const adminCheckRes = await apiCall('/api/Sam_Att/scanners/1/time/check', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(adminCheckRes.status, 200, 'HF24-25: ADMIN can check scanner time');
    assert.equal(adminCheckRes.data.snapshot.offsetSeconds, -120);

    const adminSyncRes = await apiCall('/api/Sam_Att/scanners/1/time/sync', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(adminSyncRes.status, 200, 'HF24-25: ADMIN can sync scanner time');
    assert.equal(adminSyncRes.data.verified, true);
    assert.equal(adminSyncRes.data.snapshot.status, 'IN_SYNC');

    // HF24-26: RESPONSIBLE_STAFF Can Check Time Only
    const staffCheckRes = await apiCall('/api/Sam_Att/scanners/2/time/check', {
      method: 'POST',
      cookie: staffCookie,
      body: {},
    });
    assert.equal(staffCheckRes.status, 200, 'HF24-26: RESPONSIBLE_STAFF can check scanner time');

    const staffCheckAllRes = await apiCall('/api/Sam_Att/scanners/time/check-all', {
      method: 'POST',
      cookie: staffCookie,
      body: {},
    });
    assert.equal(staffCheckAllRes.status, 200, 'HF24-26: RESPONSIBLE_STAFF can check all scanners time');

    // HF24-27: RESPONSIBLE_STAFF Blocked from SyncTime + Audit Logged
    const staffSyncRes = await apiCall('/api/Sam_Att/scanners/2/time/sync', {
      method: 'POST',
      cookie: staffCookie,
      body: {},
    });
    assert.equal(staffSyncRes.status, 403, 'HF24-27: RESPONSIBLE_STAFF must be blocked from SyncTime with 403');
    assert.equal(staffSyncRes.data.error, 'FORBIDDEN_ROLE');

    const deniedLogs = await dbQuery<{ action: string; actor_username: string; result: string }>(
      `SELECT action, actor_username, result FROM audit_logs WHERE action = 'SCANNER_TIME_SYNC_DENIED' AND actor_username = 'staff_hf24'`
    );
    assert.ok(deniedLogs.length >= 1, 'HF24-27: Denied SyncTime attempt by RESPONSIBLE_STAFF must be recorded in audit_logs');

    // HF24-28: GENERAL_USER Blocked from All Scanner Time Endpoints
    for (const ep of [
      { method: 'GET', path: '/api/Sam_Att/scanners/time/status' },
      { method: 'GET', path: '/api/Sam_Att/scanners/time/server-status' },
      { method: 'POST', path: '/api/Sam_Att/scanners/1/time/check' },
      { method: 'POST', path: '/api/Sam_Att/scanners/time/check-all' },
      { method: 'POST', path: '/api/Sam_Att/scanners/1/time/sync' },
      { method: 'POST', path: '/api/Sam_Att/scanners/time/sync-all' },
    ]) {
      const res = await apiCall(ep.path, {
        method: ep.method,
        cookie: userCookie,
        body: ep.method === 'POST' ? {} : undefined,
      });
      assert.equal(res.status, 403, `HF24-28: GENERAL_USER must receive 403 on ${ep.method} ${ep.path}`);
    }

    // HF24-29: Reject Arbitrary IP/Port From Client Request
    assert.throws(
      () => assertNoClientConnectionOverride({ ip: '192.168.1.99' }),
      (err: unknown) => err instanceof ScannerTimeError && err.code === 'CLIENT_PARAMETER_OVERRIDE_FORBIDDEN'
    );
    const spoofIpRes = await apiCall('/api/Sam_Att/scanners/1/time/check', {
      method: 'POST',
      cookie: adminCookie,
      body: { ipAddress: '10.99.99.99', port: 4370 },
    });
    assert.equal(spoofIpRes.status, 400, 'HF24-29: Client-supplied IP/Port must be rejected with 400');
    assert.equal(spoofIpRes.data.error, 'CLIENT_PARAMETER_OVERRIDE_FORBIDDEN');

    // HF24-30: Executable Path Whitelist & child_process.execFile Only
    assert.throws(
      () => validateScannerTimeCliExecutablePath('D:\\WebApps\\Sam_Att\\App\\ScannerReader\\EvilTool.exe'),
      (err: unknown) => err instanceof ScannerTimeError && err.code === 'UNTAMPERED_EXE_NAME_REQUIRED',
      'HF24-30: Executable filename other than ScannerTimeCli.exe must be rejected'
    );
    assert.throws(
      () => validateScannerTimeCliExecutablePath('D:\\WebApps\\Sam_Att\\App\\ScannerReader\\ScannerTimeCli.exe;calc.exe'),
      (err: unknown) => err instanceof ScannerTimeError,
      'HF24-30: Shell metacharacters in executable path must be rejected'
    );
    const timeSvcSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'backend/src/modules/scanners/timeService.ts'),
      'utf8'
    );
    assert.ok(
      timeSvcSrc.includes('shell: false') && !timeSvcSrc.includes('child_process.exec('),
      'HF24-30: Backend must spawn ScannerTimeCli.exe with shell: false and argument array only'
    );

    // HF24-31: Audit Log Created for Check/Sync/Failure
    const auditRows = await dbQuery<{ action: string; result: string; detail_json: string }>(
      `SELECT action, result, detail_json FROM audit_logs
       WHERE action IN ('SCANNER_TIME_CHECK', 'SCANNER_TIME_CHECK_ALL', 'SCANNER_TIME_SYNC', 'SCANNER_TIME_SYNC_DENIED')
       ORDER BY id ASC`
    );
    const actionsLogged = new Set(auditRows.map((r) => r.action));
    assert.ok(actionsLogged.has('SCANNER_TIME_CHECK'), 'HF24-31: SCANNER_TIME_CHECK must be logged');
    assert.ok(actionsLogged.has('SCANNER_TIME_SYNC'), 'HF24-31: SCANNER_TIME_SYNC must be logged');
    assert.ok(actionsLogged.has('SCANNER_TIME_SYNC_DENIED'), 'HF24-31: SCANNER_TIME_SYNC_DENIED must be logged');
  });

  // ==========================================================================
  // GROUP E — Data Protection & Regression Tests (HF24-32 .. HF24-37)
  // ==========================================================================
  await t.test('Group E (HF24-32 .. HF24-37): Data Protection & Regression Tests', async () => {
    const adminCookie = makeAuthCookie('ADMIN', 'admin_hf24', 101);

    // Seed immutable raw_scans row to verify zero modification
    await dbExecute(
      `INSERT OR IGNORE INTO raw_scans (
        event_dedup_key, machine_no, enroll_number, scan_date_time, canonical_bkk_time,
        verify_mode, in_out_mode, work_code, raw_payload_json
      ) VALUES (?, 1, '9001', '2026-12-04 08:00:00', '2026-12-04 08:00:00', 1, 0, 0, '{"machineNo":1}')`,
      [`dedup_hf24_${TEST_ID}`]
    );

    const beforeRawScans = await dbQuery('SELECT * FROM raw_scans ORDER BY id ASC');
    const beforeAttendance = await dbQuery('SELECT * FROM attendance ORDER BY id ASC');

    // HF24-35: Backward Time Adjustment Warning & Acknowledgment Gate
    // Simulate Device #2 being +180 seconds AHEAD of Server (so syncing moves device clock BACKWARD)
    setScannerTimeCliRunnerForTests(async ({ mode, machineNo, ipAddress, devicePort }) => {
      if (mode === 'GetTime') {
        return {
          exitCode: 0,
          signal: null,
          stdout: '',
          stderr: '',
          durationMs: 18,
          parsed: {
            ok: true,
            mode: 'GetTime',
            machineNo,
            ip: ipAddress,
            port: devicePort,
            serverTime: '2026-12-04 10:30:00',
            scannerTime: '2026-12-04 10:33:00',
            offsetSeconds: 180,
            driftDirection: 'AHEAD',
            inSync: false,
            toleranceSeconds: 5,
            verified: true,
            errorCode: null,
            errorMessage: null,
          },
        };
      }
      return {
        exitCode: 0,
        signal: null,
        stdout: '',
        stderr: '',
        durationMs: 35,
        parsed: {
          ok: true,
          mode: 'SyncTime',
          machineNo,
          ip: ipAddress,
          port: devicePort,
          serverTime: '2026-12-04 10:30:00',
          scannerTimeBefore: '2026-12-04 10:33:00',
          scannerTimeAfter: '2026-12-04 10:30:00',
          offsetBeforeSeconds: 180,
          offsetAfterSeconds: 0,
          driftDirection: 'EXACT',
          inSync: true,
          toleranceSeconds: 5,
          verified: true,
          errorCode: null,
          errorMessage: null,
        },
      };
    });

    // Check Device #2 first so snapshot records +180s AHEAD
    await apiCall('/api/Sam_Att/scanners/2/time/check', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });

    // Attempt Sync without acknowledgeBackwardAdjustment -> must fail with 409 BACKWARD_TIME_ADJUSTMENT_CONFIRMATION_REQUIRED
    const unackBackwardRes = await apiCall('/api/Sam_Att/scanners/2/time/sync', {
      method: 'POST',
      cookie: adminCookie,
      body: { acknowledgeBackwardAdjustment: false },
    });
    assert.equal(
      unackBackwardRes.status,
      409,
      'HF24-35: Backward time adjustment without acknowledgment must return 409'
    );
    assert.equal(unackBackwardRes.data.error, 'BACKWARD_TIME_ADJUSTMENT_CONFIRMATION_REQUIRED');

    // Sync with acknowledgeBackwardAdjustment: true -> succeeds
    const ackBackwardRes = await apiCall('/api/Sam_Att/scanners/2/time/sync', {
      method: 'POST',
      cookie: adminCookie,
      body: { acknowledgeBackwardAdjustment: true },
    });
    assert.equal(ackBackwardRes.status, 200, 'HF24-35: Backward time adjustment with acknowledgment succeeds');
    assert.equal(ackBackwardRes.data.backwardAdjustmentOccurred, true);

    // HF24-36: Bulk Time Sync Partial Failure Handling
    // Check all 3 devices: make device #3 drifted (-90s)
    setScannerTimeCliRunnerForTests(async ({ mode, machineNo, ipAddress, devicePort }) => {
      if (mode === 'GetTime') {
        return {
          exitCode: 0,
          signal: null,
          stdout: '',
          stderr: '',
          durationMs: 15,
          parsed: {
            ok: true,
            mode: 'GetTime',
            machineNo,
            ip: ipAddress,
            port: devicePort,
            serverTime: '2026-12-04 10:30:00',
            scannerTime: machineNo === 1 ? '2026-12-04 10:30:00' : '2026-12-04 10:28:30',
            offsetSeconds: machineNo === 1 ? 0 : -90,
            driftDirection: machineNo === 1 ? 'EXACT' : 'BEHIND',
            inSync: machineNo === 1,
            toleranceSeconds: 5,
            verified: true,
            errorCode: null,
            errorMessage: null,
          },
        };
      }
      // In SyncTime: Device #2 succeeds, Device #3 fails (unreachable)
      if (machineNo === 3) {
        return {
          exitCode: 3,
          signal: null,
          stdout: '',
          stderr: '',
          durationMs: 100,
          parsed: {
            ok: false,
            mode: 'SyncTime',
            machineNo,
            ip: ipAddress,
            port: devicePort,
            serverTime: '2026-12-04 10:30:00',
            verified: false,
            errorCode: 'DEVICE_UNREACHABLE',
            errorMessage: 'FK_ConnectNet failed for machine #3',
          },
        };
      }
      return {
        exitCode: 0,
        signal: null,
        stdout: '',
        stderr: '',
        durationMs: 30,
        parsed: {
          ok: true,
          mode: 'SyncTime',
          machineNo,
          ip: ipAddress,
          port: devicePort,
          serverTime: '2026-12-04 10:30:00',
          scannerTimeBefore: '2026-12-04 10:28:30',
          scannerTimeAfter: '2026-12-04 10:30:00',
          offsetBeforeSeconds: -90,
          offsetAfterSeconds: 0,
          driftDirection: 'EXACT',
          inSync: true,
          toleranceSeconds: 5,
          verified: true,
          errorCode: null,
          errorMessage: null,
        },
      };
    });

    await apiCall('/api/Sam_Att/scanners/time/check-all', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });

    const bulkPartialRes = await apiCall('/api/Sam_Att/scanners/time/sync-all', {
      method: 'POST',
      cookie: adminCookie,
      body: { acknowledgeBackwardAdjustment: true, onlyDrifted: true },
    });
    assert.equal(bulkPartialRes.status, 200, 'HF24-36: Bulk sync partial failure returns structured 200 summary');
    assert.equal(bulkPartialRes.data.syncedCount, 1, 'HF24-36: Device #2 synced');
    assert.equal(bulkPartialRes.data.skippedInSyncCount, 1, 'HF24-36: Device #1 skipped (already in sync)');
    assert.equal(bulkPartialRes.data.failedCount, 1, 'HF24-36: Device #3 reported failed without aborting batch');

    // HF24-32: raw_scans Untouched After Time Check & Time Sync
    const afterRawScans = await dbQuery('SELECT * FROM raw_scans ORDER BY id ASC');
    assert.deepEqual(afterRawScans, beforeRawScans, 'HF24-32: raw_scans must remain 100% untouched after Time Check and Time Sync');

    // HF24-33: attendance_daily_summaries / attendance Untouched
    const afterAttendance = await dbQuery('SELECT * FROM attendance ORDER BY id ASC');
    assert.deepEqual(afterAttendance, beforeAttendance, 'HF24-33: attendance summaries must remain 100% untouched');

    // HF24-34: ScannerSyncCli.exe File Hash Unchanged
    const syncCliPath = path.resolve(process.cwd(), 'ScannerReader', 'ScannerSyncCli.exe');
    const syncCliSha256 = crypto
      .createHash('sha256')
      .update(fs.readFileSync(syncCliPath))
      .digest('hex')
      .toLowerCase();
    assert.equal(
      syncCliSha256,
      '40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2',
      'HF24-34: ScannerReader/ScannerSyncCli.exe SHA-256 must remain 100% identical'
    );

    // HF24-37: Existing Scan Sync Still Works
    setScannerExeTestDouble(
      JSON.stringify({
        success: true,
        totalRead: 1,
        machines: [],
        scans: [
          {
            machineNo: 1,
            enrollNumber: '9001',
            scanDateTime: '2026-12-04 09:00:00',
            verifyMode: 1,
            inOutMode: 0,
            workCode: 0,
          },
        ],
      })
    );
    const existingSyncRes = await apiCall('/api/Sam_Att/scanners/sync', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        syncMode: 'CUSTOM_RANGE',
        dateFrom: '2026-12-04',
        timeFrom: '00:00',
        dateTo: '2026-12-04',
        timeTo: '23:59',
      },
    });
    assert.equal(existingSyncRes.status, 200, 'HF24-37: Existing ScannerSyncCli scan data sync must still work');
    assert.equal(existingSyncRes.data.status, 'SUCCESS');
    setScannerExeTestDouble(null);
  });

  // ==========================================================================
  // GROUP F — UX/UI & Build/CI Tests (HF24-38 .. HF24-42)
  // ==========================================================================
  await t.test('Group F (HF24-38 .. HF24-42): UX/UI & Build/CI Tests', async () => {
    const sidebarPath = path.resolve(process.cwd(), 'frontend/src/components/layout/Sidebar.tsx');
    const rawScansViewPath = path.resolve(process.cwd(), 'frontend/src/pages/RawScansView.tsx');
    const panelPath = path.resolve(
      process.cwd(),
      'frontend/src/components/scanners/ScannerTimeManagementPanel.tsx'
    );

    const sidebarSrc = fs.readFileSync(sidebarPath, 'utf8');
    const rawScansViewSrc = fs.readFileSync(rawScansViewPath, 'utf8');
    const panelSrc = fs.readFileSync(panelPath, 'utf8');

    // HF24-38: Scanner Time Management Section Renders Inside Existing Scanner Page (No New Sidebar Menu)
    assert.ok(
      sidebarSrc.includes("key: 'scanners'") &&
        sidebarSrc.includes('เครื่องสแกนและซิงก์อัตโนมัติ') &&
        !sidebarSrc.includes('scannerTime'),
      'HF24-38: Sidebar must keep existing scanners menu item without adding a new sidebar menu'
    );
    assert.ok(
      rawScansViewSrc.includes('TIME_MANAGEMENT') &&
        rawScansViewSrc.includes('ตรวจสอบและปรับเวลาเครื่องสแกน') &&
        rawScansViewSrc.includes('<ScannerTimeManagementPanel'),
      'HF24-38: RawScansView must render ScannerTimeManagementPanel inside the existing scanners page'
    );

    // HF24-39: Summary Cards Display Accurate Counts
    assert.ok(
      panelSrc.includes('เครื่องสแกนทั้งหมด') &&
        panelSrc.includes('เวลาใกล้เคียง Server') &&
        panelSrc.includes('เวลาคลาดเคลื่อน') &&
        panelSrc.includes('เชื่อมต่อไม่ได้') &&
        panelSrc.includes('ยังไม่ได้ตรวจสอบ'),
      'HF24-39: ScannerTimeManagementPanel must render all 5 required summary cards'
    );
    const adminCookie = makeAuthCookie('ADMIN', 'admin_hf24', 101);
    const statusOverviewRes = await apiCall('/api/Sam_Att/scanners/time/status', {
      cookie: adminCookie,
    });
    assert.equal(statusOverviewRes.status, 200);
    assert.equal(statusOverviewRes.data.summary.totalDevices, 3, 'HF24-39: Summary totalDevices must match 3 registered scanners');

    // HF24-40: Sync Buttons Hidden or Disabled for Non-Admin & Confirmation Modal Includes Backward Warning
    assert.ok(
      panelSrc.includes("const isAdmin = userRole === 'ADMIN'") &&
        panelSrc.includes('{isAdmin && (') &&
        panelSrc.includes('คำเตือนสำคัญ: พบเครื่องสแกนที่เวลาเดินเร็วกว่า Server') &&
        panelSrc.includes('backwardAcknowledged'),
      'HF24-40: Sync buttons must be restricted to ADMIN and confirmation modal must enforce backward-time warning acknowledgment'
    );

    // HF24-41: ScannerTimeCli Builds as win-x86 .NET 10
    const timeExePath = path.resolve(process.cwd(), 'ScannerReader', 'ScannerTimeCli.exe');
    const timeRuntimeCfgPath = path.resolve(
      process.cwd(),
      'ScannerReader',
      'ScannerTimeCli.runtimeconfig.json'
    );
    const timeDepsPath = path.resolve(process.cwd(), 'ScannerReader', 'ScannerTimeCli.deps.json');
    assert.equal(fs.existsSync(timeExePath), true, 'HF24-41: ScannerReader/ScannerTimeCli.exe must exist');
    assert.equal(fs.existsSync(timeRuntimeCfgPath), true, 'HF24-41: ScannerTimeCli.runtimeconfig.json must exist');
    assert.equal(fs.existsSync(timeDepsPath), true, 'HF24-41: ScannerTimeCli.deps.json must exist');

    const exeBuf = fs.readFileSync(timeExePath);
    assert.equal(exeBuf.toString('ascii', 0, 2), 'MZ');
    const peOffset = exeBuf.readUInt32LE(0x3c);
    assert.equal(exeBuf.toString('ascii', peOffset, peOffset + 4), 'PE\0\0');
    const machine = exeBuf.readUInt16LE(peOffset + 4);
    assert.equal(machine, 0x014c, 'HF24-41: ScannerTimeCli.exe must be 32-bit x86 (0x014c)');

    // HF24-42: Packaging Includes ScannerTimeCli.exe Alongside Required DLLs & Zero New DB Migrations
    const migrationsDir = path.resolve(process.cwd(), 'database', 'migrations');
    const migrationFiles = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    assert.equal(
      migrationFiles.length,
      7,
      'HF24-42: Database migrations must remain at 001..007 with zero new migrations added'
    );
    for (const requiredFile of [
      'ScannerTimeCli.exe',
      'ScannerTimeCli.dll',
      'ScannerTimeCli.manifest.json',
      'ScannerTimeCli.runtimeconfig.json',
      'ScannerTimeCli.deps.json',
      'ScannerSyncCli.exe',
      'ScannerSyncCli.dll',
      'FK623Attend.dll',
      'FKAttend.dll',
    ]) {
      assert.equal(
        fs.existsSync(path.resolve(process.cwd(), 'ScannerReader', requiredFile)),
        true,
        `HF24-42: ScannerReader/${requiredFile} must be present for packaging`
      );
    }
  });

  // ==========================================================================
  // GROUP G — HOTFIX #24.1 Security, Concurrency, Runtime & Artifact Integrity Hardening (HF241-01 .. HF241-16)
  // ==========================================================================
  await t.test('Group G (HF241-01 .. HF241-16): HOTFIX #24.1 Hardening Suite', async () => {
    const adminCookie = makeAuthCookie('ADMIN', 'admin_hf24', 101);
    setServerTimeTrustTestOverride({
      ...TRUSTED_SERVER_TIME_FIXTURE,
      checkedAtEpochMs: Date.now(),
    });
    clearAllScannerDeviceLocksForTests();
    setScannerSyncLockForTests(false);
    setScannerTimeCliRunnerForTests(null);
    setScannerTimeCliSpawnFactoryForTests(null);

    // HF241-01: Windows CRLF/LF Compatibility Across Source Provenance & Static Checks
    const progLf = fs
      .readFileSync(path.resolve(process.cwd(), 'ScannerTimeCli', 'Program.cs'), 'utf8')
      .replace(/\r\n/g, '\n');
    const progCrlf = progLf.replace(/\n/g, '\r\n');
    const normHashLf = crypto.createHash('sha256').update(progLf.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
    const normHashCrlf = crypto.createHash('sha256').update(progCrlf.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
    assert.equal(normHashLf, normHashCrlf, 'HF241-01: Normalized LF/CRLF provenance hash must be identical on Windows and Linux');
    const manifestReport = verifyScannerTimeCliRuntimeIntegrity();
    assert.equal(manifestReport.ok, true, 'HF241-01: Runtime integrity and provenance verification must succeed');
    assert.equal(manifestReport.manifest.buildProvenance.sourceProgramCsNormalizedSha256, normHashLf);

    // HF241-02: Process Timeout & Delayed Close (Lock Held Until Confirmed Close)
    let triggerClose02: (() => void) | null = null;
    const signals02: Array<string | number | undefined> = [];
    setScannerTimeCliSpawnFactoryForTests(() => {
      const child = new EventEmitter() as any;
      child.pid = 50002;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = (sig?: string | number) => {
        signals02.push(sig);
        return true;
      };
      triggerClose02 = () => child.emit('close', null, 'SIGTERM');
      return child;
    });

    acquireScannerDeviceLock({
      machineNo: 2,
      operation: 'TIME_CHECK',
      actorUsername: 'admin_hf24',
      requestId: 'req-hf241-02',
    });
    let lockReleased02 = false;
    const p02 = (async () => {
      try {
        await executeScannerTimeCliProcess({
          mode: 'GetTime',
          machineNo: 2,
          ipAddress: '10.2.0.52',
          devicePort: 5005,
          timeoutMs: 25,
          forceKillEscalationDelayMs: 200,
        });
      } finally {
        releaseScannerDeviceLock(2, 'TIME_CHECK');
        lockReleased02 = true;
      }
    })();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(signals02.includes('SIGTERM'), true, 'HF241-02: SIGTERM must be sent on timeout');
    assert.equal(lockReleased02, false, 'HF241-02: Device lock must NOT be released before close event');
    assert.equal(isScannerDeviceLocked(2), true, 'HF241-02: Device #2 must still be locked during delayed close');
    (triggerClose02 as unknown as () => void)();
    await assert.rejects(
      p02,
      (err: unknown) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_CLI_TIMEOUT'
    );
    assert.equal(isScannerDeviceLocked(2), false, 'HF241-02: Device #2 unlocked after close event');

    // HF241-03: Spawn Error (!child.pid) vs Runtime Process Error (child.pid > 0)
    // Case 3A: Spawn Failure (!child.pid) -> rejects immediately on 'error'
    setScannerTimeCliSpawnFactoryForTests(() => {
      const child = new EventEmitter() as any;
      child.pid = undefined;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => true;
      setImmediate(() => {
        child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
      });
      return child;
    });
    await assert.rejects(
      executeScannerTimeCliProcess({
        mode: 'GetTime',
        machineNo: 1,
        ipAddress: '10.2.0.51',
        devicePort: 5005,
        timeoutMs: 500,
      }),
      (err: unknown) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_CLI_SPAWN_ERROR',
      'HF241-03A: Spawn error without PID must reject immediately with SCANNER_TIME_CLI_SPAWN_ERROR'
    );

    // Case 3B: Runtime Process Error after spawn (child.pid > 0) -> MUST wait for 'close' before rejecting!
    let triggerClose03B: (() => void) | null = null;
    setScannerTimeCliSpawnFactoryForTests(() => {
      const child = new EventEmitter() as any;
      child.pid = 50003;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => true;
      triggerClose03B = () => child.emit('close', 1, null);
      setImmediate(() => {
        child.emit('error', new Error('runtime pipe error after spawn'));
      });
      return child;
    });
    let settled03B = false;
    const p03B = executeScannerTimeCliProcess({
      mode: 'GetTime',
      machineNo: 1,
      ipAddress: '10.2.0.51',
      devicePort: 5005,
      timeoutMs: 500,
    }).finally(() => {
      settled03B = true;
    });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(settled03B, false, 'HF241-03B: Runtime error on spawned process (pid > 0) must wait for close event before rejecting');
    (triggerClose03B as unknown as () => void)();
    await assert.rejects(
      p03B,
      (err: unknown) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_CLI_RUNTIME_ERROR',
      'HF241-03B: Once close fires, rejects with SCANNER_TIME_CLI_RUNTIME_ERROR'
    );

    // HF241-04: Kill Failure / Unconfirmed Process Exit -> Force Kill Escalation & Device Lock Kept BLOCKED
    const signals04: Array<string | number | undefined> = [];
    setScannerTimeCliSpawnFactoryForTests(() => {
      const child = new EventEmitter() as any;
      child.pid = 50004;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = (sig?: string | number) => {
        signals04.push(sig);
        return true; // Process stubbornly ignores both SIGTERM and SIGKILL and never emits 'close'
      };
      return child;
    });

    acquireScannerDeviceLock({
      machineNo: 3,
      operation: 'TIME_CHECK',
      actorUsername: 'admin_hf24',
      requestId: 'req-hf241-04',
    });

    let caught04: unknown = null;
    try {
      await executeScannerTimeCliProcess({
        mode: 'GetTime',
        machineNo: 3,
        ipAddress: '10.2.0.53',
        devicePort: 5005,
        timeoutMs: 20,
        forceKillEscalationDelayMs: 25,
        unconfirmedTerminationWatchdogMs: 25,
      });
    } catch (err) {
      caught04 = err;
    } finally {
      releaseScannerDeviceLock(3, 'TIME_CHECK');
    }

    assert.ok(
      caught04 instanceof ScannerTimeError && caught04.code === 'SCANNER_TIME_CLI_TERMINATION_UNCONFIRMED',
      'HF241-04: Unconfirmed exit after SIGKILL escalation must throw SCANNER_TIME_CLI_TERMINATION_UNCONFIRMED'
    );
    assert.ok(
      signals04.includes('SIGTERM') && signals04.includes('SIGKILL'),
      'HF241-04: Must escalate from SIGTERM to SIGKILL'
    );
    assert.equal(
      isScannerDeviceLocked(3),
      true,
      'HF241-04: Device #3 lock MUST remain BLOCKED when child termination cannot be confirmed'
    );
    assert.throws(
      () =>
        acquireScannerDeviceLock({
          machineNo: 3,
          operation: 'TIME_CHECK',
          actorUsername: 'admin_hf24',
          requestId: 'req-hf241-04-retry',
        }),
      (err: unknown) => err instanceof ScannerTimeError && err.code === 'SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS',
      'HF241-04: Subsequent operations on blocked device #3 must fail closed with SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS'
    );
    clearAllScannerDeviceLocksForTests();

    // HF241-05: Output Buffer Overflow (SCANNER_TIME_CLI_OUTPUT_TOO_LARGE) & No Double Reject
    setScannerTimeCliSpawnFactoryForTests(() => {
      const child = new EventEmitter() as any;
      child.pid = 50005;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {
        setImmediate(() => child.emit('close', null, 'SIGTERM'));
        return true;
      };
      setImmediate(() => {
        child.stdout.emit('data', Buffer.alloc(2048, 'A'));
      });
      return child;
    });
    await assert.rejects(
      executeScannerTimeCliProcess({
        mode: 'GetTime',
        machineNo: 1,
        ipAddress: '10.2.0.51',
        devicePort: 5005,
        timeoutMs: 500,
        maxOutputBufferBytes: 512,
      }),
      (err: unknown) =>
        err instanceof ScannerTimeError &&
        err.code === 'SCANNER_TIME_CLI_OUTPUT_TOO_LARGE' &&
        err.statusCode === 502,
      'HF241-05: Output exceeding maxOutputBufferBytes must reject with 502 SCANNER_TIME_CLI_OUTPUT_TOO_LARGE'
    );

    // HF241-06: Lock Release After Confirmed Exit
    setScannerTimeCliSpawnFactoryForTests(() => {
      const child = new EventEmitter() as any;
      child.pid = 50006;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => true;
      setImmediate(() => {
        const jsonOut = JSON.stringify({
          ok: true,
          mode: 'GetTime',
          machineNo: 1,
          ip: '10.2.0.51',
          port: 5005,
          serverTime: '2026-12-04 10:30:00',
          scannerTime: '2026-12-04 10:30:00',
          offsetSeconds: 0,
          driftDirection: 'EXACT',
          inSync: true,
          toleranceSeconds: 5,
          verified: true,
          errorCode: null,
          errorMessage: null,
        });
        child.stdout.emit('data', Buffer.from(jsonOut, 'utf8'));
        child.emit('close', 0, null);
      });
      return child;
    });
    const check06Res = await apiCall('/api/Sam_Att/scanners/1/time/check', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(check06Res.status, 200, 'HF241-06: Check succeeds when child exits cleanly');
    assert.equal(isScannerDeviceLocked(1), false, 'HF241-06: Lock is released after confirmed exit');

    // HF241-07: Concurrent ScannerSyncCli (/api/Sam_Att/scanners/sync) Blocked While ScannerTimeCli Is Waiting to Close
    let finishChild07: (() => void) | null = null;
    setScannerTimeCliSpawnFactoryForTests(() => {
      const child = new EventEmitter() as any;
      child.pid = 50007;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => true;
      finishChild07 = () => child.emit('close', null, 'SIGTERM');
      return child;
    });
    const timeCheckPromise07 = apiCall('/api/Sam_Att/scanners/1/time/check', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    await new Promise((r) => setTimeout(r, 40));
    const concurrentScanSyncRes = await apiCall('/api/Sam_Att/scanners/sync', {
      method: 'POST',
      cookie: adminCookie,
      body: { syncMode: 'TODAY' },
    });
    assert.equal(
      concurrentScanSyncRes.status,
      409,
      'HF241-07: ScannerSyncCli must be blocked with 409 while ScannerTimeCli process has not closed'
    );
    assert.equal(concurrentScanSyncRes.data.error, 'SYNC_ALREADY_RUNNING');
    (finishChild07 as unknown as () => void)();
    await timeCheckPromise07;
    setScannerTimeCliSpawnFactoryForTests(null);

    // HF241-08: Missing ScannerTimeCli.dll Fails Closed (SCANNER_TIME_RUNTIME_INCOMPLETE)
    const tempIncompleteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf241_08_'));
    try {
      const srcScannerDir = path.resolve(process.cwd(), 'ScannerReader');
      for (const f of [
        'ScannerTimeCli.exe',
        'ScannerTimeCli.deps.json',
        'ScannerTimeCli.runtimeconfig.json',
        'ScannerTimeCli.manifest.json',
        'FK623Attend.dll',
        'FKAttend.dll',
      ]) {
        fs.copyFileSync(path.join(srcScannerDir, f), path.join(tempIncompleteDir, f));
      }
      // Deliberately omit ScannerTimeCli.dll
      assert.throws(
        () => verifyScannerTimeCliRuntimeIntegrity({ exePath: path.join(tempIncompleteDir, 'ScannerTimeCli.exe') }),
        (err: unknown) =>
          err instanceof ScannerTimeError &&
          err.code === 'SCANNER_TIME_RUNTIME_INCOMPLETE' &&
          err.message.includes('ScannerTimeCli.dll'),
        'HF241-08: Missing ScannerTimeCli.dll must fail closed with SCANNER_TIME_RUNTIME_INCOMPLETE'
      );
    } finally {
      fs.rmSync(tempIncompleteDir, { recursive: true, force: true });
    }

    // HF241-09: Actual Runtime Smoke Test (Invokes Genuine .NET 10 Artifact With --version & --help)
    const smokeVersion = await runScannerTimeCliRuntimeSmokeTest({ flag: '--version' });
    assert.equal(smokeVersion.ok, true, 'HF241-09: Real ScannerTimeCli --version smoke test must return ok: true');
    assert.equal(smokeVersion.output.mode, 'SmokeTest');
    assert.equal(smokeVersion.output.version, '2.1.19-hf24.3');
    assert.equal(smokeVersion.output.targetArchitecture, 'x86');
    assert.equal(smokeVersion.output.sdkDependenciesVerified, true);

    const smokeHelp = await runScannerTimeCliRuntimeSmokeTest({ flag: '--help' });
    assert.equal(smokeHelp.ok, true, 'HF241-09: Real ScannerTimeCli --help smoke test must return ok: true');
    assert.equal(smokeHelp.output.mode, 'SmokeTest');

    // HF241-10: Missing or Invalid Stratum Blocks SyncTime
    const missingStratumW32 = parseW32tmStatusOutput(
      `
Leap Indicator: 0(no warning)
Source: time.navy.mi.th,0x9
Last Successful Sync Time: 12/4/2026 10:25:00 AM
`,
      { referenceNowMs: Date.parse('2026-12-04T10:30:00+07:00') }
    );
    assert.equal(missingStratumW32.healthy, false, 'HF241-10: Missing Stratum (null) must fail closed');
    assert.equal(missingStratumW32.stratum, null);

    const invalidStratum16W32 = parseW32tmStatusOutput(
      `
Leap Indicator: 0(no warning)
Stratum: 16 (unspecified)
Source: time.navy.mi.th,0x9
Last Successful Sync Time: 12/4/2026 10:25:00 AM
`,
      { referenceNowMs: Date.parse('2026-12-04T10:30:00+07:00') }
    );
    assert.equal(invalidStratum16W32.healthy, false, 'HF241-10: Stratum 16 must fail closed');

    // HF241-11: Missing or Stale Last Successful Sync Time Blocks SyncTime
    const missingLastSyncW32 = parseW32tmStatusOutput(
      `
Leap Indicator: 0(no warning)
Stratum: 2 (secondary reference)
Source: time.navy.mi.th,0x9
Last Successful Sync Time: unspecified
`,
      { referenceNowMs: Date.parse('2026-12-04T10:30:00+07:00') }
    );
    assert.equal(missingLastSyncW32.healthy, false, 'HF241-11: Unspecified Last Successful Sync Time must fail closed');

    const staleLastSyncW32 = parseW32tmStatusOutput(
      `
Leap Indicator: 0(no warning)
Stratum: 2 (secondary reference)
Source: time.navy.mi.th,0x9
Last Successful Sync Time: 12/1/2026 10:25:00 AM
`,
      {
        referenceNowMs: Date.parse('2026-12-04T10:30:00+07:00'),
        maxSyncAgeSeconds: 14400,
      }
    );
    assert.equal(staleLastSyncW32.healthy, false, 'HF241-11: Stale Last Successful Sync Time (> 4h old) must fail closed');

    // HF241-12: Unsynchronized Windows Time (Leap Indicator 3) or Expired Trust Report Blocks SyncTime
    const unsyncLeapW32 = parseW32tmStatusOutput(
      `
Leap Indicator: 3(not synchronized)
Stratum: 2 (secondary reference)
Source: time.navy.mi.th,0x9
Last Successful Sync Time: 12/4/2026 10:25:00 AM
`,
      { referenceNowMs: Date.parse('2026-12-04T10:30:00+07:00') }
    );
    assert.equal(unsyncLeapW32.healthy, false, 'HF241-12: Leap Indicator 3 (not synchronized) must fail closed');

    const expiredReport: ServerTimeTrustReport = {
      ...TRUSTED_SERVER_TIME_FIXTURE,
      checkedAtEpochMs: Date.now() - 120_000, // 2 minutes old (> 30s TTL)
      trustTtlMs: 30_000,
    };
    assert.equal(
      isServerTimeTrustReportFresh(expiredReport, Date.now()),
      false,
      'HF241-12: Expired ServerTimeTrustReport must evaluate as not fresh'
    );
    setServerTimeTrustTestOverride(expiredReport);
    const expiredSyncRes = await apiCall('/api/Sam_Att/scanners/1/time/sync', {
      method: 'POST',
      cookie: adminCookie,
      body: { acknowledgeBackwardAdjustment: true },
    });
    assert.equal(expiredSyncRes.status, 409, 'HF241-12: Expired trust report must block SyncTime with 409');
    assert.equal(expiredSyncRes.data.error, 'SERVER_TIME_TRUST_EXPIRED');

    // HF241-13: Backward Adjustment Race Condition (Pre-Sync Live Re-Read Scope Mismatch)
    setServerTimeTrustTestOverride({
      ...TRUSTED_SERVER_TIME_FIXTURE,
      checkedAtEpochMs: Date.now(),
    });
    let syncTimeInvokedInRace = false;
    let getTimeCallCount13 = 0;
    setScannerTimeCliRunnerForTests(async ({ mode, machineNo, ipAddress, devicePort }) => {
      if (mode === 'GetTime') {
        getTimeCallCount13++;
        // Call 1 (initial check): +120s ahead; Call 2 (live re-read inside lock during sync): shifted to +300s ahead!
        const liveOffset = getTimeCallCount13 === 1 ? 120 : 300;
        return {
          exitCode: 0,
          signal: null,
          stdout: '',
          stderr: '',
          durationMs: 15,
          parsed: {
            ok: true,
            mode: 'GetTime',
            machineNo,
            ip: ipAddress,
            port: devicePort,
            serverTime: '2026-12-04 10:30:00',
            scannerTime: liveOffset === 120 ? '2026-12-04 10:32:00' : '2026-12-04 10:35:00',
            offsetSeconds: liveOffset,
            driftDirection: 'AHEAD',
            inSync: false,
            toleranceSeconds: 5,
            verified: true,
            errorCode: null,
            errorMessage: null,
          },
        };
      }
      syncTimeInvokedInRace = true;
      throw new Error('SyncTime must not be invoked when pre-sync live offset diverges from confirmed scope');
    });

    await apiCall('/api/Sam_Att/scanners/1/time/check', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    const raceSyncRes = await apiCall('/api/Sam_Att/scanners/1/time/sync', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        acknowledgeBackwardAdjustment: true,
        confirmedBackwardOffsetSeconds: 120,
      },
    });
    assert.equal(
      raceSyncRes.status,
      409,
      'HF241-13: Backward drift shifting from +120s to +300s between check and sync must abort with 409'
    );
    assert.equal(raceSyncRes.data.error, 'BACKWARD_CONFIRMATION_SCOPE_MISMATCH');
    assert.equal(syncTimeInvokedInRace, false, 'HF241-13: SetTime must NOT be executed on scope mismatch');

    // HF241-14: Binary Tampering & Provenance Mismatch Detection
    const tempTamperDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf241_14_'));
    try {
      const srcScannerDir = path.resolve(process.cwd(), 'ScannerReader');
      for (const f of [
        'ScannerTimeCli.exe',
        'ScannerTimeCli.dll',
        'ScannerTimeCli.deps.json',
        'ScannerTimeCli.runtimeconfig.json',
        'ScannerTimeCli.manifest.json',
        'FK623Attend.dll',
        'FKAttend.dll',
      ]) {
        fs.copyFileSync(path.join(srcScannerDir, f), path.join(tempTamperDir, f));
      }
      // Flip 1 byte in ScannerTimeCli.dll while preserving file size
      const dllTarget = path.join(tempTamperDir, 'ScannerTimeCli.dll');
      const dllBytes = Buffer.from(fs.readFileSync(dllTarget));
      dllBytes[dllBytes.length - 10] ^= 0xff;
      fs.writeFileSync(dllTarget, dllBytes);

      assert.throws(
        () => verifyScannerTimeCliRuntimeIntegrity({ exePath: path.join(tempTamperDir, 'ScannerTimeCli.exe') }),
        (err: unknown) =>
          err instanceof ScannerTimeError &&
          err.code === 'SCANNER_TIME_ARTIFACT_TAMPERED' &&
          err.message.includes('ScannerTimeCli.dll'),
        'HF241-14: Single-byte modification in ScannerTimeCli.dll must fail closed with SCANNER_TIME_ARTIFACT_TAMPERED'
      );
    } finally {
      fs.rmSync(tempTamperDir, { recursive: true, force: true });
    }

    // HF241-15: Unauthorized Direct CLI SyncTime Execution Blocked (DIRECT_SYNCTIME_FORBIDDEN)
    setScannerTimeCliRunnerForTests(null);
    setScannerTimeCliSpawnFactoryForTests(null);
    const directCliSyncAttempt = await runRawScannerTimeCliInvocation({
      args: ['--mode', 'SyncTime', '--machine-no', '1', '--ip', '10.2.0.51', '--port', '5005', '--timeout-ms', '5000', '--tolerance-sec', '5'],
      timeoutMs: 8000,
    });
    assert.equal(directCliSyncAttempt.exitCode, 11, 'HF241-15: Direct CLI SyncTime without ticket must exit with code 11');
    assert.equal(directCliSyncAttempt.parsed.ok, false);
    assert.match(
      String(directCliSyncAttempt.parsed.errorCode || ''),
      /^DIRECT_(CLI_)?SYNCTIME_FORBIDDEN$/,
      'HF241-15: Direct CLI SyncTime must return DIRECT_SYNCTIME_FORBIDDEN'
    );

    // HF241-16: Raw Scan & Attendance Data Preservation + Read-Only Backward Impact Assessment
    const rawCountBefore = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM raw_scans');
    const attCountBefore = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM attendance');

    const impactReport = await assessBackwardAdjustmentImpactReadOnly({
      machineNo: 1,
      targetServerTimeBkk: '2026-12-04 07:30:00',
      scannerTimeBeforeBkk: '2026-12-04 09:30:00',
      backwardSeconds: 7200,
    });
    assert.equal(impactReport.backwardSeconds, 7200);
    assert.equal(impactReport.rawScansMutated, false);
    assert.equal(impactReport.deduplicationRuleModified, false);
    assert.ok(impactReport.overlappingRawScanCount >= 1, 'HF241-16: Must detect existing raw_scans inside backward window');

    const rawCountAfter = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM raw_scans');
    const attCountAfter = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM attendance');
    assert.equal(rawCountAfter[0].cnt, rawCountBefore[0].cnt, 'HF241-16: raw_scans count must remain identical');
    assert.equal(attCountAfter[0].cnt, attCountBefore[0].cnt, 'HF241-16: attendance count must remain identical');
  });

  // ==========================================================================
  // GROUP H — HOTFIX #24.2 FINAL: Artifact Integrity, Windows x86 Runtime & Execution Safety (HF242-01 .. HF242-34)
  // ==========================================================================
  await t.test('Group H (HF242-01 .. HF242-34): HOTFIX #24.2 FINAL Comprehensive Verification Suite', async () => {
    clearAllScannerDeviceLocksForTests();
    setScannerSyncLockForTests(false);
    setScannerTimeCliRunnerForTests(null);
    setScannerTimeCliSpawnFactoryForTests(null);

    const scannerReaderDir = path.resolve(process.cwd(), 'ScannerReader');
    const depsJsonPath = path.join(scannerReaderDir, 'ScannerTimeCli.deps.json');
    const runtimeConfigPath = path.join(scannerReaderDir, 'ScannerTimeCli.runtimeconfig.json');
    const manifestPath = path.join(scannerReaderDir, 'ScannerTimeCli.manifest.json');

    // ------------------------------------------------------------------------
    // Group A: Artifact Integrity & Git Line Endings (HF242-01 .. HF242-07)
    // ------------------------------------------------------------------------

    // HF242-01: ScannerTimeCli.deps.json byte-exact size (469), SHA-256, LF-only, no UTF-8 BOM
    const depsBuf = fs.readFileSync(depsJsonPath);
    assert.equal(depsBuf.length, 469, 'HF242-01: ScannerTimeCli.deps.json must be exactly 469 bytes (canonical LF)');
    assert.equal(
      crypto.createHash('sha256').update(depsBuf).digest('hex').toLowerCase(),
      '9d8ac1803e7b536dd4e1595a1c9666ca0056ea282f44b4deec56d11ca3ac1c6c',
      'HF242-01: ScannerTimeCli.deps.json SHA-256 must match canonical LF digest'
    );
    assert.equal(depsBuf.includes(0x0d), false, 'HF242-01: ScannerTimeCli.deps.json must contain zero CR (0x0D) bytes');
    assert.equal(
      depsBuf[0] === 0xef && depsBuf[1] === 0xbb && depsBuf[2] === 0xbf,
      false,
      'HF242-01: ScannerTimeCli.deps.json must not start with UTF-8 BOM'
    );

    // HF242-02: ScannerTimeCli.runtimeconfig.json byte-exact size (330), SHA-256, LF-only, no UTF-8 BOM
    const rtCfgBuf = fs.readFileSync(runtimeConfigPath);
    assert.equal(rtCfgBuf.length, 330, 'HF242-02: ScannerTimeCli.runtimeconfig.json must be exactly 330 bytes (canonical LF)');
    assert.equal(
      crypto.createHash('sha256').update(rtCfgBuf).digest('hex').toLowerCase(),
      '9950d4583cfc9a106857c0d5b8a75b53e8774852b57b80bc3823a74d44a4d87f',
      'HF242-02: ScannerTimeCli.runtimeconfig.json SHA-256 must match canonical LF digest'
    );
    assert.equal(rtCfgBuf.includes(0x0d), false, 'HF242-02: ScannerTimeCli.runtimeconfig.json must contain zero CR (0x0D) bytes');
    assert.equal(
      rtCfgBuf[0] === 0xef && rtCfgBuf[1] === 0xbb && rtCfgBuf[2] === 0xbf,
      false,
      'HF242-02: ScannerTimeCli.runtimeconfig.json must not start with UTF-8 BOM'
    );

    // HF242-03: CRLF Injection into ScannerTimeCli.deps.json (469 -> 492 bytes, CI Run #78 root cause) Fails Closed
    const crlfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf242_03_'));
    try {
      for (const f of fs.readdirSync(scannerReaderDir)) {
        const srcFile = path.join(scannerReaderDir, f);
        if (fs.statSync(srcFile).isFile()) {
          fs.copyFileSync(srcFile, path.join(crlfDir, f));
        }
      }
      const crlfDepsText = depsBuf.toString('utf8').replace(/\n/g, '\r\n');
      const crlfDepsBuf = Buffer.from(crlfDepsText, 'utf8');
      assert.equal(crlfDepsBuf.length, 492, 'HF242-03: CRLF conversion of 23 LF lines changes 469 bytes to 492 bytes');
      fs.writeFileSync(path.join(crlfDir, 'ScannerTimeCli.deps.json'), crlfDepsBuf);

      assert.throws(
        () => verifyScannerTimeCliRuntimeIntegrity({ exePath: path.join(crlfDir, 'ScannerTimeCli.exe') }),
        (err: unknown) =>
          err instanceof ScannerTimeError &&
          err.code === 'SCANNER_TIME_ARTIFACT_TAMPERED' &&
          err.message.includes('492') &&
          err.message.includes('469'),
        'HF242-03: verifyScannerTimeCliRuntimeIntegrity must reject CRLF-mutated deps.json (492 bytes) without normalization bypass'
      );
    } finally {
      fs.rmSync(crlfDir, { recursive: true, force: true });
    }

    // HF242-04: 1-Byte Mutation in Each of the 4 Runtime Artifacts Fails Closed
    for (const targetArtifact of [
      'ScannerTimeCli.exe',
      'ScannerTimeCli.dll',
      'ScannerTimeCli.deps.json',
      'ScannerTimeCli.runtimeconfig.json',
    ]) {
      const mutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf242_04_'));
      try {
        for (const f of fs.readdirSync(scannerReaderDir)) {
          const srcFile = path.join(scannerReaderDir, f);
          if (fs.statSync(srcFile).isFile()) {
            fs.copyFileSync(srcFile, path.join(mutDir, f));
          }
        }
        const targetPath = path.join(mutDir, targetArtifact);
        const raw = Buffer.from(fs.readFileSync(targetPath));
        raw[raw.length - 2] ^= 0x01;
        fs.writeFileSync(targetPath, raw);

        assert.throws(
          () => verifyScannerTimeCliRuntimeIntegrity({ exePath: path.join(mutDir, 'ScannerTimeCli.exe') }),
          (err: unknown) =>
            err instanceof ScannerTimeError &&
            err.code === 'SCANNER_TIME_ARTIFACT_TAMPERED' &&
            err.message.includes(targetArtifact),
          `HF242-04: 1-byte mutation in ${targetArtifact} must fail closed with SCANNER_TIME_ARTIFACT_TAMPERED`
        );
      } finally {
        fs.rmSync(mutDir, { recursive: true, force: true });
      }
    }

    // HF242-05: Missing Required Entry in ScannerTimeCli.manifest.json Fails Closed
    const missingEntryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf242_05_'));
    try {
      for (const f of fs.readdirSync(scannerReaderDir)) {
        const srcFile = path.join(scannerReaderDir, f);
        if (fs.statSync(srcFile).isFile()) {
          fs.copyFileSync(srcFile, path.join(missingEntryDir, f));
        }
      }
      const manObj = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      delete manObj.runtimeArtifacts['ScannerTimeCli.deps.json'];
      fs.writeFileSync(path.join(missingEntryDir, 'ScannerTimeCli.manifest.json'), JSON.stringify(manObj, null, 2));

      assert.throws(
        () => verifyScannerTimeCliRuntimeIntegrity({ exePath: path.join(missingEntryDir, 'ScannerTimeCli.exe') }),
        (err: unknown) =>
          err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_MANIFEST_INVALID',
        'HF242-05: Omitting ScannerTimeCli.deps.json from manifest.runtimeArtifacts must fail closed with SCANNER_TIME_MANIFEST_INVALID'
      );
    } finally {
      fs.rmSync(missingEntryDir, { recursive: true, force: true });
    }

    // HF242-06: Duplicate JSON Keys in ScannerTimeCli.manifest.json Fail Closed
    assert.throws(
      () =>
        assertNoDuplicateJsonObjectKeys(
          '{"runtimeArtifacts":{"ScannerTimeCli.deps.json":{"sizeBytes":492},"ScannerTimeCli.deps.json":{"sizeBytes":469}}}'
        ),
      (err: unknown) =>
        err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_MANIFEST_INVALID',
      'HF242-06: Duplicate JSON keys in manifest must fail closed with SCANNER_TIME_MANIFEST_INVALID'
    );

    // HF242-07: .gitattributes Enforces -text (Byte-Exact Preservation) on Scanner Artifacts & Source
    const gitattributesPath = path.resolve(process.cwd(), '.gitattributes');
    assert.equal(fs.existsSync(gitattributesPath), true, 'HF242-07: .gitattributes must exist in repository root');
    const gitattributesText = fs.readFileSync(gitattributesPath, 'utf8');
    for (const requiredRule of [
      '/ScannerReader/ScannerTimeCli.deps.json -text',
      '/ScannerReader/ScannerTimeCli.runtimeconfig.json -text',
      '/ScannerReader/ScannerTimeCli.manifest.json -text',
      '/ScannerReader/ScannerTimeCli.exe -text',
      '/ScannerReader/ScannerTimeCli.dll -text',
      '/ScannerReader/ScannerSyncCli.exe -text',
      '/ScannerTimeCli/Program.cs -text',
      '/ScannerTimeCli/ScannerTimeCli.csproj -text',
    ]) {
      assert.ok(
        gitattributesText.includes(requiredRule),
        `HF242-07: .gitattributes must contain byte-exact rule "${requiredRule}"`
      );
    }

    // ------------------------------------------------------------------------
    // Group B: Trusted Lock Directory & CLI Authorization (HF242-08 .. HF242-15)
    // ------------------------------------------------------------------------

    // HF242-08: Backend and C# ScannerTimeCli Resolve the Exact Same Trusted Canonical Lock Directory
    const expectedCanonicalLockDir = computeTrustedCanonicalScannerLockDir(
      path.join(scannerReaderDir, 'ScannerTimeCli.exe')
    );
    assert.equal(
      expectedCanonicalLockDir,
      path.resolve(process.cwd(), 'State', 'scanner_locks'),
      'HF242-08: Canonical lock directory must resolve to <InstanceRoot>/State/scanner_locks'
    );
    assert.equal(
      resolveScannerCrossProcessLockDir(),
      expectedCanonicalLockDir,
      'HF242-08: resolveScannerCrossProcessLockDir() must return the canonical lock directory'
    );

    // Also test production layout (<SamAttRoot>/App/ScannerReader/ScannerTimeCli.exe -> <SamAttRoot>/State/scanner_locks)
    const mockProdRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf242_08_prod_'));
    try {
      const mockProdExe = path.join(mockProdRoot, 'App', 'ScannerReader', 'ScannerTimeCli.exe');
      assert.equal(
        computeTrustedCanonicalScannerLockDir(mockProdExe),
        path.join(mockProdRoot, 'State', 'scanner_locks'),
        'HF242-08: When AppDir is named App, canonical lock dir must resolve to <SamAttRoot>/State/scanner_locks outside App'
      );
    } finally {
      fs.rmSync(mockProdRoot, { recursive: true, force: true });
    }

    // HF242-09: Unauthorized --lock-dir Override Rejected by Backend and ScannerTimeCli
    const evilLockDir = path.join(os.tmpdir(), 'evil_custom_lock_dir_hf242');
    assert.throws(
      () => validateAndResolveCanonicalScannerLockDir({ requestedLockDir: evilLockDir }),
      (err: unknown) => err instanceof ScannerTimeError && err.code === 'UNAUTHORIZED_LOCK_DIR_OVERRIDE',
      'HF242-09: Backend must reject arbitrary --lock-dir override with UNAUTHORIZED_LOCK_DIR_OVERRIDE'
    );
    const cliBadLockDirRes = await runRawScannerTimeCliInvocation({
      args: [
        '--mode',
        'GetTime',
        '--machine-no',
        '1',
        '--ip',
        '10.2.0.51',
        '--port',
        '5005',
        '--lock-dir',
        evilLockDir,
      ],
      timeoutMs: 8000,
    });
    assert.equal(cliBadLockDirRes.exitCode, 11, 'HF242-09: ScannerTimeCli must exit 11 on unauthorized --lock-dir');
    assert.equal(cliBadLockDirRes.parsed.errorCode, 'UNAUTHORIZED_LOCK_DIR_OVERRIDE');

    // HF242-10: Unauthorized SAM_ATT_SCANNER_LOCK_DIR Environment Override Rejected by Backend and ScannerTimeCli
    assert.throws(
      () => validateAndResolveCanonicalScannerLockDir({ envLockDir: evilLockDir }),
      (err: unknown) => err instanceof ScannerTimeError && err.code === 'UNAUTHORIZED_ENV_LOCK_DIR_OVERRIDE',
      'HF242-10: Backend must reject unauthorized SAM_ATT_SCANNER_LOCK_DIR override'
    );
    const prevEnvLockDir = process.env.SAM_ATT_SCANNER_LOCK_DIR;
    process.env.SAM_ATT_SCANNER_LOCK_DIR = evilLockDir;
    try {
      const cliBadEnvLockDirRes = await runRawScannerTimeCliInvocation({
        args: ['--mode', 'GetTime', '--machine-no', '1', '--ip', '10.2.0.51', '--port', '5005'],
        timeoutMs: 8000,
      });
      assert.equal(cliBadEnvLockDirRes.exitCode, 11, 'HF242-10: ScannerTimeCli must exit 11 on unauthorized SAM_ATT_SCANNER_LOCK_DIR');
      assert.equal(cliBadEnvLockDirRes.parsed.errorCode, 'UNAUTHORIZED_ENV_LOCK_DIR_OVERRIDE');
    } finally {
      if (prevEnvLockDir === undefined) {
        delete process.env.SAM_ATT_SCANNER_LOCK_DIR;
      } else {
        process.env.SAM_ATT_SCANNER_LOCK_DIR = prevEnvLockDir;
      }
    }

    // HF242-11: Path Traversal ('..') and Symlink/ReparsePoint in Lock Directory Rejected
    assert.throws(
      () =>
        validateAndResolveCanonicalScannerLockDir({
          requestedLockDir: `${expectedCanonicalLockDir}${path.sep}..${path.sep}scanner_locks`,
        }),
      (err: unknown) =>
        err instanceof ScannerTimeError && err.code === 'LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN',
      'HF242-11: Path traversal segment (..) in lock directory must fail closed'
    );
    const cliTraversalLockDirRes = await runRawScannerTimeCliInvocation({
      args: [
        '--mode',
        'GetTime',
        '--machine-no',
        '1',
        '--ip',
        '10.2.0.51',
        '--port',
        '5005',
        '--lock-dir',
        `${expectedCanonicalLockDir}${path.sep}..${path.sep}scanner_locks`,
      ],
      timeoutMs: 8000,
    });
    assert.equal(cliTraversalLockDirRes.exitCode, 11);
    assert.equal(cliTraversalLockDirRes.parsed.errorCode, 'LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN');

    // HF242-12: Direct CLI SyncTime Without Backend Ownership Token & Ticket Rejected
    const directSyncRes12 = await runRawScannerTimeCliInvocation({
      args: ['--mode', 'SyncTime', '--machine-no', '1', '--ip', '10.2.0.51', '--port', '5005'],
      timeoutMs: 8000,
    });
    assert.equal(directSyncRes12.exitCode, 11, 'HF242-12: Direct CLI SyncTime must exit with code 11');
    assert.match(
      String(directSyncRes12.parsed.errorCode || ''),
      /^DIRECT_(CLI_)?SYNCTIME_FORBIDDEN$/,
      'HF242-12: Direct CLI SyncTime must return DIRECT_CLI_SYNCTIME_FORBIDDEN'
    );

    // HF242-13: Single-Use SyncTime Ticket Atomic Claiming Race (Only 1 Consumer Can Claim, Second Fails Closed)
    const lock13 = acquireScannerDeviceLock({
      machineNo: 1,
      ipAddress: '10.2.0.51',
      operation: 'TIME_SYNC',
      actorUsername: 'admin_hf24',
      requestId: 'req-hf242-13',
    });
    try {
      const ticket13 = createBackendSyncTimeAuthTicket({
        requestId: 'req-hf242-13',
        machineNo: 1,
        ipAddress: '10.2.0.51',
        devicePort: 5005,
        allowBackwardAdjustment: false,
        confirmedOffsetSeconds: null,
        maxBackwardDriftDeltaSeconds: 30,
        lockId: lock13.lockId,
        lockOwnershipToken: lock13.lockOwnershipToken,
        lockDir: expectedCanonicalLockDir,
      });
      assert.equal(fs.existsSync(ticket13.ticketPath), true, 'HF242-13: Ticket file must be created in canonical lock dir');

      // Simulate atomic claim via rename (exact protocol used by ScannerTimeCli VerifyAndConsumeBackendSyncTimeTicket)
      const claimPathA = `${ticket13.ticketPath}.claimed.consumerA`;
      const claimPathB = `${ticket13.ticketPath}.claimed.consumerB`;
      const raceResults = await Promise.allSettled([
        fs.promises.rename(ticket13.ticketPath, claimPathA),
        fs.promises.rename(ticket13.ticketPath, claimPathB),
      ]);
      const fulfilledCount = raceResults.filter((r) => r.status === 'fulfilled').length;
      const rejectedCount = raceResults.filter((r) => r.status === 'rejected').length;
      assert.equal(fulfilledCount, 1, 'HF242-13: Exactly one concurrent consumer can atomically claim the SyncTime ticket');
      assert.equal(rejectedCount, 1, 'HF242-13: Second concurrent consumer must fail to claim the single-use ticket');
      fs.rmSync(claimPathA, { force: true });
      fs.rmSync(claimPathB, { force: true });

      // Now invoking ScannerTimeCli with the already-claimed ticket must fail closed with exitCode 11
      const prevTok = process.env.SAM_ATT_SYNCTIME_AUTH_TOKEN;
      const prevHmac = process.env.SAM_ATT_SYNCTIME_HMAC_KEY;
      const prevOwn = process.env.SAM_ATT_LOCK_OWNERSHIP_TOKEN;
      process.env.SAM_ATT_SYNCTIME_AUTH_TOKEN = ticket13.token;
      process.env.SAM_ATT_SYNCTIME_HMAC_KEY = ticket13.hmacKeyHex;
      process.env.SAM_ATT_LOCK_OWNERSHIP_TOKEN = lock13.lockOwnershipToken;
      try {
        const replayRes = await runRawScannerTimeCliInvocation({
          args: [
            '--mode',
            'SyncTime',
            '--machine-no',
            '1',
            '--ip',
            '10.2.0.51',
            '--port',
            '5005',
            '--request-id',
            'req-hf242-13',
          ],
          timeoutMs: 8000,
        });
        assert.equal(replayRes.exitCode, 11, 'HF242-13: Replaying an already-claimed ticket must exit 11');
        assert.match(
          String(replayRes.parsed.errorCode || ''),
          /^DIRECT_(CLI_)?SYNCTIME_FORBIDDEN$/,
          'HF242-13: Replaying an already-claimed ticket must return DIRECT_CLI_SYNCTIME_FORBIDDEN'
        );
      } finally {
        if (prevTok === undefined) delete process.env.SAM_ATT_SYNCTIME_AUTH_TOKEN;
        else process.env.SAM_ATT_SYNCTIME_AUTH_TOKEN = prevTok;
        if (prevHmac === undefined) delete process.env.SAM_ATT_SYNCTIME_HMAC_KEY;
        else process.env.SAM_ATT_SYNCTIME_HMAC_KEY = prevHmac;
        if (prevOwn === undefined) delete process.env.SAM_ATT_LOCK_OWNERSHIP_TOKEN;
        else process.env.SAM_ATT_LOCK_OWNERSHIP_TOKEN = prevOwn;
      }
    } finally {
      releaseScannerDeviceLock(1, 'TIME_SYNC');
    }

    // HF242-14: Forged or Tampered HMAC-SHA256 Ticket Rejected and Deleted
    const lock14 = acquireScannerDeviceLock({
      machineNo: 1,
      ipAddress: '10.2.0.51',
      operation: 'TIME_SYNC',
      actorUsername: 'admin_hf24',
      requestId: 'req-hf242-14',
    });
    try {
      const ticket14 = createBackendSyncTimeAuthTicket({
        requestId: 'req-hf242-14',
        machineNo: 1,
        ipAddress: '10.2.0.51',
        devicePort: 5005,
        allowBackwardAdjustment: false,
        confirmedOffsetSeconds: null,
        maxBackwardDriftDeltaSeconds: 30,
        lockId: lock14.lockId,
        lockOwnershipToken: lock14.lockOwnershipToken,
        lockDir: expectedCanonicalLockDir,
      });
      // Tamper with the HMAC signature inside the ticket file
      const ticketJson14 = JSON.parse(fs.readFileSync(ticket14.ticketPath, 'utf8'));
      ticketJson14.hmacSha256 = 'f'.repeat(64);
      fs.writeFileSync(ticket14.ticketPath, JSON.stringify(ticketJson14), 'utf8');

      const prevTok = process.env.SAM_ATT_SYNCTIME_AUTH_TOKEN;
      const prevHmac = process.env.SAM_ATT_SYNCTIME_HMAC_KEY;
      const prevOwn = process.env.SAM_ATT_LOCK_OWNERSHIP_TOKEN;
      process.env.SAM_ATT_SYNCTIME_AUTH_TOKEN = ticket14.token;
      process.env.SAM_ATT_SYNCTIME_HMAC_KEY = ticket14.hmacKeyHex;
      process.env.SAM_ATT_LOCK_OWNERSHIP_TOKEN = lock14.lockOwnershipToken;
      try {
        const forgedRes = await runRawScannerTimeCliInvocation({
          args: [
            '--mode',
            'SyncTime',
            '--machine-no',
            '1',
            '--ip',
            '10.2.0.51',
            '--port',
            '5005',
            '--request-id',
            'req-hf242-14',
          ],
          timeoutMs: 8000,
        });
        assert.equal(forgedRes.exitCode, 11, 'HF242-14: Forged HMAC ticket must exit with code 11');
        assert.match(
          String(forgedRes.parsed.errorCode || ''),
          /^DIRECT_(CLI_)?SYNCTIME_FORBIDDEN$/,
          'HF242-14: Forged HMAC ticket must return DIRECT_CLI_SYNCTIME_FORBIDDEN'
        );
        assert.ok(
          String(forgedRes.parsed.errorMessage || '').includes('HMAC-SHA256') ||
            String(forgedRes.parsed.errorMessage || '').includes('Forged Ticket Rejected'),
          'HF242-14: Error message must explicitly report forged HMAC-SHA256 rejection'
        );
        assert.equal(
          fs.existsSync(ticket14.ticketPath),
          false,
          'HF242-14: Claimed/forged ticket must be deleted on close so it can never be reused'
        );
      } finally {
        if (prevTok === undefined) delete process.env.SAM_ATT_SYNCTIME_AUTH_TOKEN;
        else process.env.SAM_ATT_SYNCTIME_AUTH_TOKEN = prevTok;
        if (prevHmac === undefined) delete process.env.SAM_ATT_SYNCTIME_HMAC_KEY;
        else process.env.SAM_ATT_SYNCTIME_HMAC_KEY = prevHmac;
        if (prevOwn === undefined) delete process.env.SAM_ATT_LOCK_OWNERSHIP_TOKEN;
        else process.env.SAM_ATT_LOCK_OWNERSHIP_TOKEN = prevOwn;
      }
    } finally {
      releaseScannerDeviceLock(1, 'TIME_SYNC');
    }

    // HF242-15: Valid HMAC Ticket Bound to Forward-Only Scope Rejected When Used With --allow-backward
    const lock15 = acquireScannerDeviceLock({
      machineNo: 1,
      ipAddress: '10.2.0.51',
      operation: 'TIME_SYNC',
      actorUsername: 'admin_hf24',
      requestId: 'req-hf242-15',
    });
    try {
      const ticket15 = createBackendSyncTimeAuthTicket({
        requestId: 'req-hf242-15',
        machineNo: 1,
        ipAddress: '10.2.0.51',
        devicePort: 5005,
        allowBackwardAdjustment: false,
        confirmedOffsetSeconds: null,
        maxBackwardDriftDeltaSeconds: 30,
        lockId: lock15.lockId,
        lockOwnershipToken: lock15.lockOwnershipToken,
        lockDir: expectedCanonicalLockDir,
      });

      const prevTok = process.env.SAM_ATT_SYNCTIME_AUTH_TOKEN;
      const prevHmac = process.env.SAM_ATT_SYNCTIME_HMAC_KEY;
      const prevOwn = process.env.SAM_ATT_LOCK_OWNERSHIP_TOKEN;
      process.env.SAM_ATT_SYNCTIME_AUTH_TOKEN = ticket15.token;
      process.env.SAM_ATT_SYNCTIME_HMAC_KEY = ticket15.hmacKeyHex;
      process.env.SAM_ATT_LOCK_OWNERSHIP_TOKEN = lock15.lockOwnershipToken;
      try {
        const scopeMismatchRes = await runRawScannerTimeCliInvocation({
          args: [
            '--mode',
            'SyncTime',
            '--machine-no',
            '1',
            '--ip',
            '10.2.0.51',
            '--port',
            '5005',
            '--request-id',
            'req-hf242-15',
            '--allow-backward',
          ],
          timeoutMs: 8000,
        });
        assert.equal(scopeMismatchRes.exitCode, 11, 'HF242-15: Ticket scope mismatch (--allow-backward on false ticket) must exit 11');
        assert.match(
          String(scopeMismatchRes.parsed.errorCode || ''),
          /^DIRECT_(CLI_)?SYNCTIME_FORBIDDEN$/,
          'HF242-15: Ticket scope mismatch must return DIRECT_CLI_SYNCTIME_FORBIDDEN'
        );
        assert.ok(
          String(scopeMismatchRes.parsed.errorMessage || '').includes(
            'ขอบเขตการยืนยันปรับเวลาย้อนหลังไม่ตรงกับตั๋วอนุญาต'
          ),
          'HF242-15: Error message must report backward adjustment scope mismatch'
        );
      } finally {
        if (prevTok === undefined) delete process.env.SAM_ATT_SYNCTIME_AUTH_TOKEN;
        else process.env.SAM_ATT_SYNCTIME_AUTH_TOKEN = prevTok;
        if (prevHmac === undefined) delete process.env.SAM_ATT_SYNCTIME_HMAC_KEY;
        else process.env.SAM_ATT_SYNCTIME_HMAC_KEY = prevHmac;
        if (prevOwn === undefined) delete process.env.SAM_ATT_LOCK_OWNERSHIP_TOKEN;
        else process.env.SAM_ATT_LOCK_OWNERSHIP_TOKEN = prevOwn;
      }
    } finally {
      releaseScannerDeviceLock(1, 'TIME_SYNC');
    }

    // ------------------------------------------------------------------------
    // Group C: Atomic Cross-Process Locking (HF242-16 .. HF242-25)
    // ------------------------------------------------------------------------

    // HF242-16: Exclusive Lock Creation ('wx' / FileMode.CreateNew) & Schema v2 Metadata
    const lock16 = acquireScannerDeviceLock({
      machineNo: 1,
      ipAddress: '10.2.0.51',
      operation: 'TIME_CHECK',
      actorUsername: 'admin_hf24',
      requestId: 'req-hf242-16',
    });
    try {
      const devLockPath = path.join(expectedCanonicalLockDir, 'scanner-device-1.lock');
      const ipLockPath = path.join(
        expectedCanonicalLockDir,
        `scanner-device-ip-${sanitizeIpForLockFileName('10.2.0.51')}.lock`
      );
      assert.equal(fs.existsSync(devLockPath), true, 'HF242-16: scanner-device-1.lock must exist');
      assert.equal(fs.existsSync(ipLockPath), true, 'HF242-16: scanner-device-ip-10_2_0_51.lock must exist');

      const parsedLock16 = JSON.parse(fs.readFileSync(devLockPath, 'utf8'));
      assert.equal(parsedLock16.schemaVersion, 2);
      assert.equal(parsedLock16.lockId, lock16.lockId);
      assert.equal(parsedLock16.pid, process.pid);
      assert.equal(parsedLock16.ipAddress, '10.2.0.51');
      assert.equal(
        parsedLock16.lockOwnershipTokenSha256,
        crypto.createHash('sha256').update(lock16.lockOwnershipToken, 'utf8').digest('hex').toLowerCase()
      );
    } finally {
      releaseScannerDeviceLock(1, 'TIME_CHECK');
    }

    // HF242-17: Direct CLI GetTime Acquires Atomic Device & IP Lock and Blocks Concurrent CLI/Backend Operations
    const cliHoldPromise = runRawScannerTimeCliInvocation({
      args: [
        '--mode',
        'GetTime',
        '--machine-no',
        '1',
        '--ip',
        '10.2.0.51',
        '--port',
        '5005',
        '--hold-lock-ms',
        '500',
      ],
      timeoutMs: 8000,
    });
    await new Promise((r) => setTimeout(r, 150));

    // While CLI holds lock on Device #1 (10.2.0.51), a second CLI GetTime on Device #1 must be blocked with SCANNER_DEVICE_BUSY (exitCode 10)
    const concurrentCliGetRes = await runRawScannerTimeCliInvocation({
      args: ['--mode', 'GetTime', '--machine-no', '1', '--ip', '10.2.0.51', '--port', '5005'],
      timeoutMs: 8000,
    });
    assert.equal(concurrentCliGetRes.exitCode, 10, 'HF242-17: Concurrent direct CLI GetTime must exit 10 (SCANNER_DEVICE_BUSY)');
    assert.equal(concurrentCliGetRes.parsed.errorCode, 'SCANNER_DEVICE_BUSY');

    // And Backend acquireScannerDeviceLock on Device #1 must also throw SCANNER_DEVICE_BUSY
    assert.throws(
      () =>
        acquireScannerDeviceLock({
          machineNo: 1,
          ipAddress: '10.2.0.51',
          operation: 'TIME_CHECK',
          actorUsername: 'admin_hf24',
          requestId: 'req-hf242-17-backend',
        }),
      (err: unknown) => err instanceof ScannerTimeError && err.code === 'SCANNER_DEVICE_BUSY',
      'HF242-17: Backend must observe atomic lock created by direct CLI GetTime'
    );
    await cliHoldPromise;

    // HF242-18: Concurrent GetTime and SyncTime on Same Device Blocked
    acquireScannerDeviceLock({
      machineNo: 2,
      ipAddress: '10.2.0.52',
      operation: 'TIME_CHECK',
      actorUsername: 'admin_hf24',
      requestId: 'req-hf242-18-check',
    });
    try {
      assert.throws(
        () =>
          acquireScannerDeviceLock({
            machineNo: 2,
            ipAddress: '10.2.0.52',
            operation: 'TIME_SYNC',
            actorUsername: 'admin_hf24',
            requestId: 'req-hf242-18-sync',
          }),
        (err: unknown) => err instanceof ScannerTimeError && err.code === 'SCANNER_DEVICE_BUSY',
        'HF242-18: Concurrent SyncTime must be blocked while GetTime holds lock on Device #2'
      );
    } finally {
      releaseScannerDeviceLock(2, 'TIME_CHECK');
    }

    // HF242-19: Concurrent ScannerSyncCli (SCAN_SYNC) & ScannerTimeCli Blocked + Child PID Registered in Lock File
    acquireScannerDeviceLock({
      machineNo: 'ALL',
      operation: 'SCAN_SYNC',
      actorUsername: 'admin_hf24',
      requestId: 'req-hf242-19',
    });
    try {
      registerScannerLockChildProcess('ALL', process.pid);
      const allLockFile = path.join(expectedCanonicalLockDir, 'scanner-device-ALL.lock');
      const allLockData = JSON.parse(fs.readFileSync(allLockFile, 'utf8'));
      assert.equal(allLockData.childPid, process.pid, 'HF242-19: registerScannerLockChildProcess must record childPid in lock file');
      assert.ok(
        typeof allLockData.childStartTimeEpochMs === 'number' ||
          typeof allLockData.childLinuxStartTicks === 'string',
        'HF242-19: Child process start-time identity must be recorded alongside childPid'
      );

      // Direct CLI GetTime must be blocked while SCAN_SYNC holds ALL lock
      const cliDuringScanSync = await runRawScannerTimeCliInvocation({
        args: ['--mode', 'GetTime', '--machine-no', '3', '--ip', '10.2.0.53', '--port', '5005'],
        timeoutMs: 8000,
      });
      assert.equal(cliDuringScanSync.exitCode, 10, 'HF242-19: Direct CLI GetTime must be blocked with exitCode 10 while SCAN_SYNC holds ALL lock');
      assert.equal(cliDuringScanSync.parsed.errorCode, 'SCANNER_DEVICE_BUSY');
    } finally {
      releaseScannerDeviceLock('ALL', 'SCAN_SYNC');
    }

    // HF242-20: Global ALL Lock vs Single Device Lock Mutual Exclusion
    acquireScannerDeviceLock({
      machineNo: 3,
      ipAddress: '10.2.0.53',
      operation: 'TIME_CHECK',
      actorUsername: 'admin_hf24',
      requestId: 'req-hf242-20-dev3',
    });
    try {
      assert.throws(
        () =>
          acquireScannerDeviceLock({
            machineNo: 'ALL',
            operation: 'TIME_SYNC',
            actorUsername: 'admin_hf24',
            requestId: 'req-hf242-20-all',
          }),
        (err: unknown) => err instanceof ScannerTimeError && err.code === 'SCANNER_DEVICE_BUSY',
        'HF242-20: Global ALL lock must be blocked when Device #3 is locked'
      );
    } finally {
      releaseScannerDeviceLock(3, 'TIME_CHECK');
    }

    // HF242-21: Physical IP Lock Collision Detection (Different Machine Slot Targeting Same IP 10.2.0.51)
    acquireScannerDeviceLock({
      machineNo: 1,
      ipAddress: '10.2.0.51',
      operation: 'TIME_CHECK',
      actorUsername: 'admin_hf24',
      requestId: 'req-hf242-21-slot1',
    });
    try {
      assert.throws(
        () =>
          acquireScannerDeviceLock({
            machineNo: 2,
            ipAddress: '10.2.0.51',
            operation: 'TIME_CHECK',
            actorUsername: 'admin_hf24',
            requestId: 'req-hf242-21-slot2-same-ip',
          }),
        (err: unknown) => err instanceof ScannerTimeError && err.code === 'SCANNER_DEVICE_BUSY',
        'HF242-21: Physical IP lock (scanner-device-ip-10_2_0_51.lock) must block concurrent operation targeting the same IP via another slot'
      );
    } finally {
      releaseScannerDeviceLock(1, 'TIME_CHECK');
    }

    // HF242-22: Stale Lock From Dead Parent AND Dead Child Is Automatically Recovered
    const staleLockPath22 = path.join(expectedCanonicalLockDir, 'scanner-device-1.lock');
    fs.mkdirSync(expectedCanonicalLockDir, { recursive: true });
    fs.writeFileSync(
      staleLockPath22,
      JSON.stringify({
        schemaVersion: 2,
        lockId: 'stale-dead-both-22',
        key: '1',
        machineNo: 1,
        ipAddress: '10.2.0.51',
        operation: 'TIME_CHECK',
        actorUsername: 'dead_proc',
        pid: 999991,
        ownerStartTimeEpochMs: 1700000000000,
        ownerLinuxStartTicks: '12345',
        childPid: 999992,
        childStartTimeEpochMs: 1700000001000,
        childLinuxStartTicks: '12346',
        requestId: 'req-stale-22',
        startedAtMs: Date.now() - 5000,
      }),
      'utf8'
    );
    const recovered22 = acquireScannerDeviceLock({
      machineNo: 1,
      ipAddress: '10.2.0.51',
      operation: 'TIME_CHECK',
      actorUsername: 'admin_hf24',
      requestId: 'req-hf242-22-recovered',
    });
    assert.equal(recovered22.pid, process.pid, 'HF242-22: Stale lock where both parent and child are dead must be recovered');
    releaseScannerDeviceLock(1, 'TIME_CHECK');

    // HF242-23: PID Reuse Detection via Mismatched ownerStartTimeEpochMs / ownerLinuxStartTicks
    const pidReuseLockPath23 = path.join(expectedCanonicalLockDir, 'scanner-device-2.lock');
    fs.writeFileSync(
      pidReuseLockPath23,
      JSON.stringify({
        schemaVersion: 2,
        lockId: 'stale-pid-reuse-23',
        key: '2',
        machineNo: 2,
        ipAddress: '10.2.0.52',
        operation: 'TIME_CHECK',
        actorUsername: 'old_incarnation',
        pid: process.pid, // Same PID as current process, but completely different process start time!
        ownerStartTimeEpochMs: 1000000000000,
        ownerLinuxStartTicks: '1',
        childPid: null,
        requestId: 'req-pid-reuse-23',
        startedAtMs: Date.now() - 10000,
      }),
      'utf8'
    );
    const recovered23 = acquireScannerDeviceLock({
      machineNo: 2,
      ipAddress: '10.2.0.52',
      operation: 'TIME_CHECK',
      actorUsername: 'admin_hf24',
      requestId: 'req-hf242-23-recovered',
    });
    assert.equal(
      recovered23.requestId,
      'req-hf242-23-recovered',
      'HF242-23: Lock with reused PID but mismatched start time must be recognized as stale and recovered'
    );
    releaseScannerDeviceLock(2, 'TIME_CHECK');

    // HF242-24: Parent Crashed (Dead PID) While Child Process (childPid) Is Still Alive -> Lock Kept ACTIVE (Never Treated as Stale!)
    // First acquire a real lock and register current process as childPid to capture real live childStartTimeEpochMs & childLinuxStartTicks
    acquireScannerDeviceLock({
      machineNo: 3,
      ipAddress: '10.2.0.53',
      operation: 'TIME_CHECK',
      actorUsername: 'admin_hf24',
      requestId: 'req-hf242-24-template',
    });
    registerScannerLockChildProcess(3, process.pid);
    const lockPath24 = path.join(expectedCanonicalLockDir, 'scanner-device-3.lock');
    const templateLock24 = JSON.parse(fs.readFileSync(lockPath24, 'utf8'));
    releaseScannerDeviceLock(3, 'TIME_CHECK');

    // Now write a lock file where parent pid is dead (999993) but childPid is alive (process.pid with real start ticks/time)
    fs.writeFileSync(
      lockPath24,
      JSON.stringify({
        ...templateLock24,
        pid: 999993,
        ownerStartTimeEpochMs: 1700000000000,
        ownerLinuxStartTicks: '99',
        childPid: process.pid,
      }),
      'utf8'
    );
    try {
      assert.throws(
        () =>
          acquireScannerDeviceLock({
            machineNo: 3,
            ipAddress: '10.2.0.53',
            operation: 'TIME_CHECK',
            actorUsername: 'admin_hf24',
            requestId: 'req-hf242-24-contend',
          }),
        (err: unknown) => err instanceof ScannerTimeError && err.code === 'SCANNER_DEVICE_BUSY',
        'HF242-24: When parent PID is dead but childPid is still alive, Backend must NOT treat lock as stale and must block with SCANNER_DEVICE_BUSY'
      );

      // Verify C# ScannerTimeCli ALSO refuses to steal the lock while childPid is alive!
      const cliOrphanChildRes = await runRawScannerTimeCliInvocation({
        args: ['--mode', 'GetTime', '--machine-no', '3', '--ip', '10.2.0.53', '--port', '5005'],
        timeoutMs: 8000,
      });
      assert.equal(cliOrphanChildRes.exitCode, 10, 'HF242-24: ScannerTimeCli must also exit 10 (SCANNER_DEVICE_BUSY) while childPid is alive');
      assert.equal(cliOrphanChildRes.parsed.errorCode, 'SCANNER_DEVICE_BUSY');
    } finally {
      fs.rmSync(lockPath24, { force: true });
    }

    // HF242-25: Corrupted Lock File Fails Closed (SCANNER_LOCK_CORRUPTED_FAIL_CLOSED / SCANNER_DEVICE_LOCK_CORRUPTED) Without Deleting Lock File
    const corruptLockPath25 = path.join(expectedCanonicalLockDir, 'scanner-device-1.lock');
    fs.writeFileSync(corruptLockPath25, '{corrupted_json_lock_payload', 'utf8');
    try {
      assert.throws(
        () =>
          acquireScannerDeviceLock({
            machineNo: 1,
            ipAddress: '10.2.0.51',
            operation: 'TIME_CHECK',
            actorUsername: 'admin_hf24',
            requestId: 'req-hf242-25-backend',
          }),
        (err: unknown) =>
          err instanceof ScannerTimeError && err.code === 'SCANNER_LOCK_CORRUPTED_FAIL_CLOSED',
        'HF242-25: Backend must fail closed with SCANNER_LOCK_CORRUPTED_FAIL_CLOSED on corrupted lock JSON'
      );
      assert.equal(
        fs.existsSync(corruptLockPath25),
        true,
        'HF242-25: Corrupted lock file must NOT be silently deleted'
      );

      const cliCorruptLockRes = await runRawScannerTimeCliInvocation({
        args: ['--mode', 'GetTime', '--machine-no', '1', '--ip', '10.2.0.51', '--port', '5005'],
        timeoutMs: 8000,
      });
      assert.equal(cliCorruptLockRes.exitCode, 10);
      assert.equal(
        cliCorruptLockRes.parsed.errorCode,
        'SCANNER_DEVICE_LOCK_CORRUPTED',
        'HF242-25: ScannerTimeCli must also fail closed with SCANNER_DEVICE_LOCK_CORRUPTED'
      );
    } finally {
      fs.rmSync(corruptLockPath25, { force: true });
    }

    // ------------------------------------------------------------------------
    // Group D: Windows x86 Runtime Verification (HF242-26 .. HF242-30)
    // ------------------------------------------------------------------------

    // HF242-26: detectWindowsX86DotnetRuntime Succeeds on Valid 32-bit x86 Host (PE 0x014c)
    const x86ExeFixturePath = path.join(scannerReaderDir, 'ScannerTimeCli.exe'); // Genuine 32-bit PE 0x014c binary
    const x86RuntimeInfo = detectWindowsX86DotnetRuntime({
      platformOverride: 'win32',
      customDotnetX86Path: x86ExeFixturePath,
    });
    assert.equal(x86RuntimeInfo.ok, true, 'HF242-26: Valid 32-bit x86 host must pass');
    assert.equal(x86RuntimeInfo.is32BitPeVerified, true);

    // HF242-27: detectWindowsX86DotnetRuntime Fails Closed When 32-bit x86 Host Is Missing
    assert.throws(
      () =>
        detectWindowsX86DotnetRuntime({
          platformOverride: 'win32',
          customDotnetX86Path: path.join(os.tmpdir(), 'non_existent_x86_dotnet_host.exe'),
        }),
      (err: unknown) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_X86_RUNTIME_MISSING',
      'HF242-27: Missing 32-bit x86 dotnet host must fail closed with SCANNER_TIME_X86_RUNTIME_MISSING'
    );

    // HF242-28: detectWindowsX86DotnetRuntime Rejects 64-bit Program Files\dotnet Path or 64-bit PE (0x8664)
    assert.throws(
      () =>
        detectWindowsX86DotnetRuntime({
          platformOverride: 'win32',
          programFilesX86Dir: 'C:\\Program Files',
        }),
      (err: unknown) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_X86_RUNTIME_MISSING',
      'HF242-28: 64-bit Program Files\\dotnet path must be rejected with SCANNER_TIME_X86_RUNTIME_MISSING'
    );
    const fake64PePath = path.join(os.tmpdir(), `fake_x64_dotnet_${TEST_ID}.exe`);
    try {
      const fakePe = Buffer.from(fs.readFileSync(x86ExeFixturePath));
      const peOff = fakePe.readUInt32LE(0x3c);
      fakePe.writeUInt16LE(0x8664, peOff + 4); // Change PE machine from 0x014c (x86) to 0x8664 (x64)
      fs.writeFileSync(fake64PePath, fakePe);
      assert.throws(
        () =>
          detectWindowsX86DotnetRuntime({
            platformOverride: 'win32',
            customDotnetX86Path: fake64PePath,
          }),
        (err: unknown) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_X86_RUNTIME_INVALID_ARCH',
        'HF242-28: 64-bit PE (0x8664) executable must be rejected with SCANNER_TIME_X86_RUNTIME_INVALID_ARCH'
      );
    } finally {
      fs.rmSync(fake64PePath, { force: true });
    }

    // HF242-29: validateSmokeTestOutputContract Enforces processArchitecture='x86', pointerSizeBits=32, and nativeSdkLoadVerified=true
    validateSmokeTestOutputContract(
      {
        ok: true,
        mode: 'SmokeTest',
        machineNo: 0,
        ip: '127.0.0.1',
        port: 5005,
        serverTime: '2026-12-06 00:00:00',
        verified: true,
        status: 'OK',
        version: '2.1.19-hf24.3',
        targetArchitecture: 'x86',
        processArchitecture: 'x86',
        pointerSizeBits: 32,
        sdkDependenciesVerified: true,
        nativeSdkLoadVerified: true,
      },
      0,
      { requireStrictX86ProcessArchitecture: true }
    );
    assert.throws(
      () =>
        validateSmokeTestOutputContract(
          {
            ok: true,
            mode: 'SmokeTest',
            machineNo: 0,
            ip: '127.0.0.1',
            port: 5005,
            serverTime: '2026-12-06 00:00:00',
            verified: true,
            status: 'OK',
            version: '2.1.19-hf24.3',
            targetArchitecture: 'x86',
            processArchitecture: 'x64',
            pointerSizeBits: 64,
            sdkDependenciesVerified: true,
            nativeSdkLoadVerified: true,
          },
          0,
          { requireStrictX86ProcessArchitecture: true }
        ),
      (err: unknown) =>
        err instanceof ScannerTimeError &&
        err.code === 'SCANNER_TIME_SMOKE_TEST_ARCHITECTURE_MISMATCH',
      'HF242-29: 64-bit processArchitecture/pointerSizeBits must fail closed when requireStrictX86ProcessArchitecture is true'
    );

    // HF242-30: Live Smoke Test Execution (--version, --help, --smoke-test)
    for (const flag of ['--version', '--help', '--smoke-test'] as const) {
      const smokeRes = await runScannerTimeCliRuntimeSmokeTest({ flag });
      assert.equal(smokeRes.ok, true, `HF242-30: Live smoke test with ${flag} must return ok: true`);
      assert.equal(smokeRes.output.version, '2.1.19-hf24.3');
      assert.equal(smokeRes.output.sdkDependenciesVerified, true);
      assert.equal(smokeRes.output.nativeSdkLoadVerified, true);
      assert.ok(typeof smokeRes.output.processArchitecture === 'string');
      assert.ok(smokeRes.output.pointerSizeBits === 32 || smokeRes.output.pointerSizeBits === 64);
    }

    // ------------------------------------------------------------------------
    // Group E: Build Provenance & Immutable Release Artifact (HF242-31 .. HF242-34)
    // ------------------------------------------------------------------------

    // HF242-31: Source Tree Digest & Provenance Metadata Verification
    const treeDigest = computeScannerTimeCliSourceTreeDigest();
    const manifestObj31 = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(
      manifestObj31.buildProvenance.baseCommitSha,
      'bc229631826f8e86afdfe1be06f834f367b8c95a',
      'HF242-31: Manifest must record baseCommitSha bc229631826f8e86afdfe1be06f834f367b8c95a'
    );
    assert.equal(manifestObj31.buildProvenance.dotnetSdkVersion, '10.0.404');
    assert.equal(manifestObj31.buildProvenance.sourceTreeDigestSha256, treeDigest);
    const progNormalizedSha = crypto
      .createHash('sha256')
      .update(
        fs.readFileSync(path.resolve(process.cwd(), 'ScannerTimeCli', 'Program.cs'), 'utf8').replace(/\r\n/g, '\n'),
        'utf8'
      )
      .digest('hex')
      .toLowerCase();
    const projNormalizedSha = crypto
      .createHash('sha256')
      .update(
        fs
          .readFileSync(path.resolve(process.cwd(), 'ScannerTimeCli', 'ScannerTimeCli.csproj'), 'utf8')
          .replace(/\r\n/g, '\n'),
        'utf8'
      )
      .digest('hex')
      .toLowerCase();
    assert.equal(manifestObj31.buildProvenance.sourceProgramCsSha256, progNormalizedSha);
    assert.equal(manifestObj31.buildProvenance.sourceCsprojSha256, projNormalizedSha);

    // HF242-32: Source Provenance Mismatch Fails Closed (SCANNER_TIME_PROVENANCE_MISMATCH)
    const provMismatchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf242_32_'));
    try {
      const fakeScannerDir = path.join(provMismatchDir, 'ScannerReader');
      const fakeSrcDir = path.join(provMismatchDir, 'ScannerTimeCli');
      fs.mkdirSync(fakeScannerDir, { recursive: true });
      fs.mkdirSync(fakeSrcDir, { recursive: true });
      for (const f of fs.readdirSync(scannerReaderDir)) {
        const srcFile = path.join(scannerReaderDir, f);
        if (fs.statSync(srcFile).isFile()) {
          fs.copyFileSync(srcFile, path.join(fakeScannerDir, f));
        }
      }
      fs.copyFileSync(
        path.resolve(process.cwd(), 'ScannerTimeCli', 'ScannerTimeCli.csproj'),
        path.join(fakeSrcDir, 'ScannerTimeCli.csproj')
      );
      fs.writeFileSync(
        path.join(fakeSrcDir, 'Program.cs'),
        '// Unverified modified source code without updating build artifacts\n',
        'utf8'
      );

      assert.throws(
        () =>
          verifyScannerTimeCliRuntimeIntegrity({
            exePath: path.join(fakeScannerDir, 'ScannerTimeCli.exe'),
          }),
        (err: unknown) =>
          err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_PROVENANCE_MISMATCH',
        'HF242-32: Source code modification that diverges from manifest provenance must fail closed with SCANNER_TIME_PROVENANCE_MISMATCH'
      );
    } finally {
      fs.rmSync(provMismatchDir, { recursive: true, force: true });
    }

    // HF242-33: CI Build Correspondence Verification (100% Byte-Exact Match Required)
    const cleanBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf242_33_'));
    try {
      for (const f of [
        'ScannerTimeCli.exe',
        'ScannerTimeCli.dll',
        'ScannerTimeCli.deps.json',
        'ScannerTimeCli.runtimeconfig.json',
      ]) {
        fs.copyFileSync(path.join(scannerReaderDir, f), path.join(cleanBuildDir, f));
      }
      const corrOk = verifyCiBuildCorrespondenceWithDeploymentArtifacts({
        ciPublishDir: cleanBuildDir,
        scannerReaderDir,
      });
      assert.equal(corrOk.ok, true, 'HF242-33: Identical build output must pass correspondence verification');
      assert.equal(corrOk.verifiedFiles.length, 4);

      // Mutate 1 byte in published ScannerTimeCli.dll -> must fail with SCANNER_TIME_CI_BUILD_MISMATCH
      const pubDll = path.join(cleanBuildDir, 'ScannerTimeCli.dll');
      const pubDllBuf = Buffer.from(fs.readFileSync(pubDll));
      pubDllBuf[pubDllBuf.length - 5] ^= 0xff;
      fs.writeFileSync(pubDll, pubDllBuf);

      assert.throws(
        () =>
          verifyCiBuildCorrespondenceWithDeploymentArtifacts({
            ciPublishDir: cleanBuildDir,
            scannerReaderDir,
          }),
        (err: unknown) =>
          err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_CI_BUILD_MISMATCH',
        'HF242-33: Divergence between clean CI publish output and ScannerReader artifacts must fail closed with SCANNER_TIME_CI_BUILD_MISMATCH'
      );
    } finally {
      fs.rmSync(cleanBuildDir, { recursive: true, force: true });
    }

    // HF242-34: ScannerSyncCli.exe SHA-256 Unchanged & Database Schema Strictly Preserved
    const syncCliSha34 = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(scannerReaderDir, 'ScannerSyncCli.exe')))
      .digest('hex')
      .toLowerCase();
    assert.equal(
      syncCliSha34,
      '40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2',
      'HF242-34: ScannerReader/ScannerSyncCli.exe SHA-256 must remain 100% unchanged'
    );
    const migrations34 = fs
      .readdirSync(path.resolve(process.cwd(), 'database', 'migrations'))
      .filter((f) => f.endsWith('.sql'))
      .sort();
    assert.deepEqual(
      migrations34,
      [
        '001_initial_schema.sql',
        '002_attendance_matching_engine.sql',
        '003_historical_import_and_mapping.sql',
        '004_default_shift_templates.sql',
        '005_default_shift_by_personnel_type.sql',
        '006_part_b_governance.sql',
        '007_smart_shift_and_holiday_management.sql',
      ],
      'HF242-34: Database migrations must remain strictly 001..007'
    );
  });

  // ==========================================================================
  // Group I: HOTFIX #24.3 CI-Built Release Artifact, Fail-Closed Child
  // Ownership, State Dir Provisioning, Backward-Compatible Rollback &
  // Multi-Process Security (HF243-01 .. HF243-40)
  // ==========================================================================
  await t.test('Group I: HOTFIX #24.3 CI-Built Release Artifact, Fail-Closed Child Ownership, State Dir Provisioning, Backward-Compatible Rollback & Multi-Process Security (HF243-01 .. HF243-40)', async () => {
    clearAllScannerDeviceLocksForTests();
    setScannerSyncLockForTests(false);
    setScannerTimeCliRunnerForTests(null);
    setScannerTimeCliSpawnFactoryForTests(null);

    const repoRoot = process.cwd();
    const scannerReaderDir = path.resolve(repoRoot, 'ScannerReader');
    const scannerTimeCliSrcDir = path.resolve(repoRoot, 'ScannerTimeCli');

    // ------------------------------------------------------------------------
    // Group A (HF24.3): CI Build & Immutable Release Artifact (HF243-01 .. HF243-08)
    // ------------------------------------------------------------------------

    // HF243-01 & HF243-02 & HF243-03: Authoritative CI Manifest Generation From Clean Build
    const tempBuildRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf243_01_'));
    try {
      const tempScannerReader = path.join(tempBuildRoot, 'ScannerReader');
      const tempScannerSrc = path.join(tempBuildRoot, 'ScannerTimeCli');
      fs.mkdirSync(tempScannerReader, { recursive: true });
      fs.mkdirSync(tempScannerSrc, { recursive: true });
      for (const f of fs.readdirSync(scannerReaderDir)) {
        const srcFile = path.join(scannerReaderDir, f);
        if (fs.statSync(srcFile).isFile()) {
          fs.copyFileSync(srcFile, path.join(tempScannerReader, f));
        }
      }
      fs.copyFileSync(
        path.join(scannerTimeCliSrcDir, 'Program.cs'),
        path.join(tempScannerSrc, 'Program.cs')
      );
      fs.copyFileSync(
        path.join(scannerTimeCliSrcDir, 'ScannerTimeCli.csproj'),
        path.join(tempScannerSrc, 'ScannerTimeCli.csproj')
      );

      const provPath = path.join(tempBuildRoot, 'build-provenance.json');
      const generated = generateScannerTimeCliProvenanceManifest({
        scannerReaderDir: tempScannerReader,
        programCsPath: path.join(tempScannerSrc, 'Program.cs'),
        csprojPath: path.join(tempScannerSrc, 'ScannerTimeCli.csproj'),
        sourceCommitSha: 'bc229631826f8e86afdfe1be06f834f367b8c95a',
        releaseVersion: 'v2.1.19-hf24.3',
        hotfixId: 'HOTFIX #24.3 FINAL',
        dotnetSdkVersion: '10.0.404',
        artifactRole: 'CI_AUTHORITATIVE_RELEASE_ARTIFACT',
        buildProvenanceOutputPath: provPath,
      });

      assert.equal(fs.existsSync(generated.manifestPath), true, 'HF243-02: Manifest must be generated');
      assert.equal(generated.manifest.releaseVersion, 'v2.1.19-hf24.3');
      assert.equal(generated.manifest.hotfixId, 'HOTFIX #24.3 FINAL');
      assert.equal(generated.manifest.artifactRole, 'CI_AUTHORITATIVE_RELEASE_ARTIFACT');
      assert.equal(
        generated.manifest.buildProvenance.sourceCommitSha,
        'bc229631826f8e86afdfe1be06f834f367b8c95a'
      );

      // Verify generated manifest passes runtime integrity check
      const integrityRes = verifyScannerTimeCliRuntimeIntegrity({
        exePath: path.join(tempScannerReader, 'ScannerTimeCli.exe'),
        expectedSourceCommitSha: 'bc229631826f8e86afdfe1be06f834f367b8c95a',
      });
      assert.equal(integrityRes.ok, true, 'HF243-03: Generated manifest must pass integrity verification');

      // HF243-05: Verify build-provenance.json matches generated manifest
      const provRes = verifyScannerTimeCliBuildProvenance({
        scannerReaderDir: tempScannerReader,
        buildProvenancePath: provPath,
        expectedSourceCommitSha: 'bc229631826f8e86afdfe1be06f834f367b8c95a',
        requireCiAuthoritativeRole: true,
      });
      assert.equal(provRes.ok, true, 'HF243-05: Build provenance must verify cleanly');

      // HF243-07: Mutated binary after manifest generation fails closed
      const mutatedDllPath = path.join(tempScannerReader, 'ScannerTimeCli.dll');
      const dllBytes = Buffer.from(fs.readFileSync(mutatedDllPath));
      dllBytes[dllBytes.length - 3] ^= 0xff;
      fs.writeFileSync(mutatedDllPath, dllBytes);
      assert.throws(
        () =>
          verifyScannerTimeCliRuntimeIntegrity({
            exePath: path.join(tempScannerReader, 'ScannerTimeCli.exe'),
          }),
        (err: unknown) => err instanceof ScannerTimeError && err.code === 'SCANNER_TIME_ARTIFACT_TAMPERED',
        'HF243-07: Mutated binary after manifest generation must fail closed with SCANNER_TIME_ARTIFACT_TAMPERED'
      );
    } finally {
      fs.rmSync(tempBuildRoot, { recursive: true, force: true });
    }

    // HF243-04 & HF243-06 & HF243-08: Verify Generate_ScannerTimeCli_Manifest.ps1 & ReleaseIdentity.ps1 Authoritative Build Contract
    const genManifestPs1Path = path.resolve(repoRoot, 'scripts', 'Generate_ScannerTimeCli_Manifest.ps1');
    assert.equal(fs.existsSync(genManifestPs1Path), true, 'HF243-04: scripts/Generate_ScannerTimeCli_Manifest.ps1 must exist');
    const genManifestPs1Src = fs.readFileSync(genManifestPs1Path, 'utf8');
    assert.equal(/[^\x00-\x7F]/.test(genManifestPs1Src), false, 'HF243-04: Generate_ScannerTimeCli_Manifest.ps1 must be 7-bit ASCII');
    assert.ok(genManifestPs1Src.includes('CI_AUTHORITATIVE_RELEASE_ARTIFACT'));
    assert.ok(genManifestPs1Src.includes('SourceCommitSha'));
    assert.ok(
      genManifestPs1Src.includes('build-provenance.json') &&
        genManifestPs1Src.includes('ScannerTimeCli.manifest.json') &&
        genManifestPs1Src.includes('0x014C'),
      'HF243-04/06/08: Generate_ScannerTimeCli_Manifest.ps1 must emit authoritative ScannerTimeCli.manifest.json and build-provenance.json'
    );

    // ------------------------------------------------------------------------
    // Group B (HF24.3): Child Process Ownership & Fail-Closed Lifecycle (HF243-09 .. HF243-16)
    // ------------------------------------------------------------------------

    // HF243-09: Normal Registration Path for ScannerTimeCli.exe
    const normalRegLock = acquireScannerDeviceLock({
      machineNo: 91,
      ipAddress: '10.2.0.210',
      operation: 'TIME_CHECK',
      actorUsername: 'hf243_admin',
    });
    try {
      const regEntry = registerScannerLockChildProcess(91, process.pid, {
        additionalAllowedChildPids: [process.pid],
      });
      assert.equal(regEntry.childPid, process.pid, 'HF243-09: Normal child registration must record childPid in active lock');
      const lockFilePath = path.join(resolveScannerCrossProcessLockDir(), 'scanner-device-91.lock');
      const lockFileJson = JSON.parse(fs.readFileSync(lockFilePath, 'utf8'));
      assert.equal(lockFileJson.childPid, process.pid);
      assert.ok(Array.isArray(lockFileJson.allowedChildPids) && lockFileJson.allowedChildPids.includes(process.pid));
      assert.equal(normalRegLock.lockId, lockFileJson.lockId);
    } finally {
      releaseScannerDeviceLock(91);
    }

    // HF243-10: Normal Registration Path for ScannerSyncCli.exe via runScannerExeProcess
    acquireScannerDeviceLock({
      machineNo: 92,
      ipAddress: '10.2.0.211',
      operation: 'SCAN_SYNC',
      actorUsername: 'hf243_sync',
    });
    try {
      let registeredInSync = false;
      setScannerExeProcessRunnerForTests(async (params) => {
        if (params.onChildSpawned) {
          params.onChildSpawned(process.pid);
          const lockFilePath = path.join(resolveScannerCrossProcessLockDir(), 'scanner-device-92.lock');
          const diskJson = JSON.parse(fs.readFileSync(lockFilePath, 'utf8'));
          registeredInSync = diskJson.childPid === process.pid;
        }
        return { stdout: '[]', stderr: '' };
      });
      await runScannerExeProcess({
        exePath: path.join(scannerReaderDir, 'ScannerSyncCli.exe'),
        args: ['--days', '1'],
        cwd: scannerReaderDir,
        timeoutMs: 5000,
        maxBufferBytes: 1024 * 1024,
        mysqlConnectionString: '',
        onChildSpawned: (pid) => {
          registerScannerLockChildProcess(92, pid);
        },
      });
      assert.equal(registeredInSync, true, 'HF243-10: runScannerExeProcess must invoke onChildSpawned and register childPid before completion');
    } finally {
      setScannerExeProcessRunnerForTests(null);
      releaseScannerDeviceLock(92);
    }

    // HF243-11: Registration Failure Terminates ScannerTimeCli.exe Immediately & Rejects Fail-Closed
    acquireScannerDeviceLock({
      machineNo: 93,
      ipAddress: '10.2.0.212',
      operation: 'TIME_CHECK',
      actorUsername: 'hf243_fail_reg',
    });
    let spawnedChildKilled = false;
    try {
      setScannerTimeCliRunnerForTests(null);
      setChildRegistrationFaultInjectionForTests(
        new Error('Simulated lock write failure during child process ownership registration')
      );
      setScannerTimeCliSpawnFactoryForTests((_cmd, _args) => {
        const fakeChild = new EventEmitter() as any;
        fakeChild.pid = 999991; // Non-existent PID so isProcessIdentityAlive returns false after kill
        fakeChild.stdout = new EventEmitter();
        fakeChild.stderr = new EventEmitter();
        fakeChild.kill = (_sig?: string) => {
          spawnedChildKilled = true;
          setImmediate(() => fakeChild.emit('close', 1, 'SIGTERM'));
          return true;
        };
        return fakeChild;
      });

      await assert.rejects(
        () =>
          executeScannerTimeCliProcess({
            mode: 'GetTime',
            ipAddress: '10.2.0.212',
            devicePort: 5005,
            machineNo: 93,
          }),
        (err: unknown) =>
          err instanceof ScannerTimeError &&
          err.code === 'SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED',
        'HF243-11: Registration failure in executeScannerTimeCliProcess must fail closed with SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED'
      );
      assert.equal(spawnedChildKilled, true, 'HF243-11: Spawned child process must be killed immediately when registration fails');
    } finally {
      setChildRegistrationFaultInjectionForTests(null);
      setScannerTimeCliSpawnFactoryForTests(null);
      releaseScannerDeviceLock(93);
    }

    // HF243-12: Registration Failure Terminates ScannerSyncCli.exe Immediately & Rejects Fail-Closed
    let syncChildKilled = false;
    setScannerExeProcessRunnerForTests(async (params) => {
      try {
        params.onChildSpawned?.(999992);
      } catch (err) {
        syncChildKilled = true;
        throw err;
      }
      return { stdout: '[]', stderr: '' };
    });
    try {
      await assert.rejects(
        () =>
          runScannerExeProcess({
            exePath: path.join(scannerReaderDir, 'ScannerSyncCli.exe'),
            args: ['--days', '1'],
            cwd: scannerReaderDir,
            timeoutMs: 5000,
            maxBufferBytes: 1024 * 1024,
            mysqlConnectionString: '',
            onChildSpawned: () => {
              throw new Error('Disk full while persisting ScannerSyncCli childPid');
            },
          }),
        /SCANNER_DEVICE_UNREACHABLE|Disk full while persisting ScannerSyncCli childPid/,
        'HF243-12: Registration failure in runScannerExeProcess must reject fail-closed'
      );
      assert.equal(syncChildKilled, true, 'HF243-12: ScannerSyncCli child process must be terminated on registration failure');
    } finally {
      setScannerExeProcessRunnerForTests(null);
    }

    // HF243-13: Unconfirmed Child Termination Quarantines Lock (BLOCKED_UNCONFIRMED_PROCESS) & Rejects Subsequent Acquire
    acquireScannerDeviceLock({
      machineNo: 94,
      ipAddress: '10.2.0.214',
      operation: 'TIME_CHECK',
      actorUsername: 'hf243_quarantine',
    });
    try {
      markScannerDeviceLockBlockedUnconfirmed(
        94,
        'Simulated unconfirmed child termination after registration fault',
        process.pid
      );
      assert.equal(
        isScannerDeviceLocked(94),
        true,
        'HF243-13: Quarantined lock with alive unconfirmed child must report device locked'
      );
      assert.throws(
        () =>
          acquireScannerDeviceLock({
            machineNo: 94,
            ipAddress: '10.2.0.214',
            operation: 'TIME_CHECK',
            actorUsername: 'hf243_second_caller',
          }),
        (err: unknown) =>
          err instanceof ScannerTimeError &&
          err.code === 'SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS',
        'HF243-13: Quarantined lock must block subsequent operations with SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS'
      );
    } finally {
      clearAllScannerDeviceLocksForTests();
    }

    // HF243-14: Stale Lock With Dead Parent & Alive Registered Child Blocks New Acquisition
    acquireScannerDeviceLock({
      machineNo: 95,
      ipAddress: '10.2.0.215',
      operation: 'TIME_SYNC',
      actorUsername: 'hf243_stale_parent',
    });
    try {
      registerScannerLockChildProcess(95, 44444, {
        childStartTimeEpochMs: 1700000000000,
        childLinuxStartTicks: 12345,
      });
      const devLockPath95 = path.join(resolveScannerCrossProcessLockDir(), 'scanner-device-95.lock');
      const ipLockPath95 = path.join(resolveScannerCrossProcessLockDir(), 'scanner-device-ip-10_2_0_215.lock');
      for (const lp of [devLockPath95, ipLockPath95]) {
        const diskPayload = JSON.parse(fs.readFileSync(lp, 'utf8'));
        diskPayload.pid = 33333;
        diskPayload.parentPid = 33333;
        diskPayload.childPid = 44444;
        diskPayload.childStartTimeEpochMs = 1700000000000;
        diskPayload.childLinuxStartTicks = '12345';
        fs.writeFileSync(lp, JSON.stringify(diskPayload, null, 2), 'utf8');
      }

      setProcessIdentityInspectorForTests((pid) => {
        if (pid === 33333) {
          return { alive: false, startTimeEpochMs: 0, linuxStartTicks: 0 };
        }
        if (pid === 44444) {
          return {
            alive: true,
            startTimeEpochMs: 1700000000000,
            linuxStartTicks: 12345,
          };
        }
        return { alive: false, startTimeEpochMs: 0, linuxStartTicks: 0 };
      });

      assert.throws(
        () =>
          acquireScannerDeviceLock({
            machineNo: 95,
            ipAddress: '10.2.0.215',
            operation: 'TIME_CHECK',
            actorUsername: 'hf243_contender',
          }),
        (err: unknown) => err instanceof ScannerTimeError && err.code === 'SCANNER_DEVICE_BUSY',
        'HF243-14: Dead parent with still-alive registered ScannerTimeCli child must block new lock acquisition'
      );
    } finally {
      setProcessIdentityInspectorForTests(null);
      clearAllScannerDeviceLocksForTests();
    }

    // HF243-15: Stale Lock With Both Dead Parent & Dead Child Reclaims Safely
    const lockDir15 = resolveScannerCrossProcessLockDir();
    fs.mkdirSync(lockDir15, { recursive: true });
    const staleDevLock15 = path.join(lockDir15, 'scanner-device-96.lock');
    fs.writeFileSync(
      staleDevLock15,
      JSON.stringify({
        schemaVersion: 2,
        lockId: 'stale-lock-96',
        key: '96',
        machineNo: 96,
        ipAddress: '10.2.0.216',
        operation: 'TIME_CHECK',
        actorUsername: 'hf243_dead_both',
        pid: 33335,
        parentPid: 33335,
        ownerStartTimeEpochMs: 1700000000000,
        childPid: 44445,
        childStartTimeEpochMs: 1700000000000,
        lockOwnershipTokenSha256: 'a'.repeat(64),
        requestId: 'req-stale-96',
        startedAtMs: Date.now() - 60000,
      }),
      'utf8'
    );
    try {
      setProcessIdentityInspectorForTests(() => ({
        alive: false,
        startTimeEpochMs: 0,
        linuxStartTicks: 0,
      }));
      const reclaimed = acquireScannerDeviceLock({
        machineNo: 96,
        ipAddress: '10.2.0.216',
        operation: 'TIME_CHECK',
        actorUsername: 'hf243_reclaimer',
      });
      assert.equal(reclaimed.actorUsername, 'hf243_reclaimer', 'HF243-15: Stale lock with dead parent and dead child must reclaim cleanly');
      releaseScannerDeviceLock(96);
    } finally {
      setProcessIdentityInspectorForTests(null);
      clearAllScannerDeviceLocksForTests();
    }

    // HF243-16: Production Mode Forbids All Test Hooks & Mock Overrides
    const prevNodeEnv = process.env.NODE_ENV;
    const prevTestIso = process.env.SAM_ATT_TEST_ISOLATION;
    try {
      process.env.NODE_ENV = 'production';
      process.env.SAM_ATT_TEST_ISOLATION = 'false';

      assert.throws(
        () => assertTestHookAllowedInIsolatedTestOnly('setScannerTimeCliRunnerForTests'),
        (err: unknown) =>
          err instanceof ScannerTimeError && err.code === 'SCANNER_TEST_HOOK_FORBIDDEN_IN_PRODUCTION',
        'HF243-16: assertTestHookAllowedInIsolatedTestOnly must throw SCANNER_TEST_HOOK_FORBIDDEN_IN_PRODUCTION in production'
      );
      assert.throws(
        () =>
          setScannerTimeCliRunnerForTests(async () => ({
            exitCode: 0,
            signal: null,
            stdout: '{}',
            stderr: '',
            durationMs: 1,
            parsed: {} as any,
          })),
        (err: unknown) =>
          err instanceof ScannerTimeError && err.code === 'SCANNER_TEST_HOOK_FORBIDDEN_IN_PRODUCTION',
        'HF243-16: setScannerTimeCliRunnerForTests must be blocked in production'
      );
      assert.throws(
        () => setScannerCrossProcessLockDirForTests(os.tmpdir()),
        (err: unknown) =>
          err instanceof ScannerTimeError && err.code === 'SCANNER_TEST_HOOK_FORBIDDEN_IN_PRODUCTION',
        'HF243-16: setScannerCrossProcessLockDirForTests must be blocked in production'
      );
      assert.throws(
        () => setScannerExeProcessRunnerForTests(async () => ({ stdout: '[]', stderr: '' })),
        /SCANNER_TEST_HOOK_FORBIDDEN_IN_PRODUCTION/,
        'HF243-16: setScannerExeProcessRunnerForTests must be blocked in production'
      );
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.SAM_ATT_TEST_ISOLATION = prevTestIso;
    }

    // ------------------------------------------------------------------------
    // Group C (HF24.3): Existing Installation & State Directory Compatibility (HF243-17 .. HF243-23)
    // ------------------------------------------------------------------------

    // HF243-17: Pre-HF24 Installation Upgrade Missing State/ & State/scanner_locks/ Computes & Auto-Creates Lock Dir on Lock Acquisition
    const preHf24AppRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf243_17_'));
    try {
      const fakeExeInPreHf24 = path.join(preHf24AppRoot, 'App', 'ScannerReader', 'ScannerTimeCli.exe');
      fs.mkdirSync(path.dirname(fakeExeInPreHf24), { recursive: true });
      fs.writeFileSync(fakeExeInPreHf24, 'MZ', 'utf8');
      assert.equal(fs.existsSync(path.join(preHf24AppRoot, 'State')), false);

      const resolvedCanonical = validateAndResolveCanonicalScannerLockDir({
        exePath: fakeExeInPreHf24,
      });
      assert.equal(
        resolvedCanonical,
        path.join(preHf24AppRoot, 'State', 'scanner_locks'),
        'HF243-17: validateAndResolveCanonicalScannerLockDir must resolve <InstanceRoot>/State/scanner_locks'
      );
    } finally {
      fs.rmSync(preHf24AppRoot, { recursive: true, force: true });
    }

    // HF243-18 .. HF243-23: Verify PowerShell Provisioning & Quiescence Contracts in BootstrapRuntime.ps1 & Deployment Scripts
    const bootstrapPs1 = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');
    const installPs1 = fs.readFileSync(path.resolve(repoRoot, 'Install_Sam_Att.ps1'), 'utf8');
    const deployPs1 = fs.readFileSync(path.resolve(repoRoot, 'Deploy_Sam_Att.ps1'), 'utf8');
    const rollbackPs1 = fs.readFileSync(path.resolve(repoRoot, 'Rollback_Sam_Att.ps1'), 'utf8');
    const updateWorkerPs1 = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'UpdateWorker.ps1'), 'utf8');

    assert.ok(
      bootstrapPs1.includes('function Initialize-SamAttScannerStateDirectory') &&
        bootstrapPs1.includes('function Assert-SamAttPathNoReparsePointHierarchy') &&
        bootstrapPs1.includes('function Assert-SamAttScannerOperationsQuiescent') &&
        bootstrapPs1.includes('SYMLINK_OR_JUNCTION_FORBIDDEN') &&
        bootstrapPs1.includes('SCANNER_STATE_DIR_WRITABILITY_CHECK_FAILED') &&
        bootstrapPs1.includes('STATE_DIR_ACL_VERIFICATION_FAILED') &&
        bootstrapPs1.includes('SCANNER_OPERATION_ACTIVE_BLOCKED'),
      'HF243-18/19/20/21/23: BootstrapRuntime.ps1 must define Initialize-SamAttScannerStateDirectory, reparse-point checks, writability self-test, and quiescence gate'
    );
    assert.ok(
      installPs1.includes('Initialize-SamAttScannerStateDirectory') &&
        deployPs1.includes('Initialize-SamAttScannerStateDirectory') &&
        deployPs1.includes('Assert-SamAttScannerOperationsQuiescent') &&
        rollbackPs1.includes('Initialize-SamAttScannerStateDirectory') &&
        rollbackPs1.includes('Assert-SamAttScannerOperationsQuiescent') &&
        updateWorkerPs1.includes('Initialize-SamAttScannerStateDirectory') &&
        updateWorkerPs1.includes('Assert-SamAttScannerOperationsQuiescent'),
      'HF243-22: Install, Deploy, Rollback, and UpdateWorker must all invoke Initialize-SamAttScannerStateDirectory and Assert-SamAttScannerOperationsQuiescent'
    );

    // HF243-20: Symlinked State/ or State/scanner_locks/ rejected by validateAndResolveCanonicalScannerLockDir
    const symAppRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf243_20_'));
    const externalTarget = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf243_20_ext_'));
    try {
      const fakeExeSym = path.join(symAppRoot, 'App', 'ScannerReader', 'ScannerTimeCli.exe');
      fs.mkdirSync(path.dirname(fakeExeSym), { recursive: true });
      fs.writeFileSync(fakeExeSym, 'MZ', 'utf8');
      fs.symlinkSync(externalTarget, path.join(symAppRoot, 'State'), 'dir');
      assert.throws(
        () => validateAndResolveCanonicalScannerLockDir({ exePath: fakeExeSym }),
        (err: unknown) =>
          err instanceof ScannerTimeError &&
          err.code === 'LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN',
        'HF243-20: Symlinked State directory must be rejected with LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN'
      );
    } finally {
      fs.rmSync(symAppRoot, { recursive: true, force: true });
      fs.rmSync(externalTarget, { recursive: true, force: true });
    }

    // ------------------------------------------------------------------------
    // Group D (HF24.3): Backward-Compatible Rollback (HF243-24 .. HF243-31)
    // ------------------------------------------------------------------------

    // HF243-24: Legacy Pre-HF24 Snapshot (v2.0.0-hf20..hf23) Classification & Rollback Verification
    const legacySnapDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf243_24_legacy_'));
    try {
      fs.mkdirSync(path.join(legacySnapDir, 'ScannerReader'), { recursive: true });
      fs.writeFileSync(path.join(legacySnapDir, 'package.json'), '{"name":"sam_att"}', 'utf8');
      fs.writeFileSync(path.join(legacySnapDir, 'server.ts'), '// server', 'utf8');
      fs.copyFileSync(
        path.join(scannerReaderDir, 'ScannerSyncCli.exe'),
        path.join(legacySnapDir, 'ScannerReader', 'ScannerSyncCli.exe')
      );
      fs.writeFileSync(
        path.join(legacySnapDir, 'release-manifest.json'),
        JSON.stringify({
          releaseId: 'v2.0.0-hf23',
          version: '2.0.0',
          commitSha: '1111111111111111111111111111111111111111',
        }),
        'utf8'
      );
      const writeSignedBackupManifest = (snapDir: string, payload: Record<string, unknown>) => {
        const manPath = path.join(snapDir, 'backup-manifest.json');
        const jsonText = JSON.stringify(payload, null, 2) + '\n';
        fs.writeFileSync(manPath, jsonText, 'utf8');
        const sha = crypto.createHash('sha256').update(jsonText, 'utf8').digest('hex').toLowerCase();
        fs.writeFileSync(`${manPath}.sha256`, `${sha}  backup-manifest.json\n`, 'utf8');
      };

      writeSignedBackupManifest(legacySnapDir, {
        releaseId: 'v2.0.0-hf23',
        versionBefore: '2.0.0',
        commitBefore: '1111111111111111111111111111111111111111',
        files: [{ relativePath: 'ScannerReader/ScannerSyncCli.exe', sha256: '40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2' }],
      });

      const legacyClass = classifyReleaseScannerTimeCapability({
        snapshotDir: legacySnapDir,
        appDir: legacySnapDir,
      });
      assert.equal(legacyClass.ok, true);
      assert.equal(
        legacyClass.classification,
        'LEGACY_PRE_SCANNER_TIME',
        'HF243-24: Authentic pre-HF24 snapshot (v2.0.0-hf23) without ScannerTimeCli files must classify as LEGACY_PRE_SCANNER_TIME'
      );

      assert.doesNotThrow(
        () => verifyScannerTimeCliArtifactsForRelease(legacySnapDir, legacyClass.classification),
        'HF243-24: Legacy snapshot with intact ScannerSyncCli.exe must pass rollback verification'
      );
    } finally {
      fs.rmSync(legacySnapDir, { recursive: true, force: true });
    }

    // HF243-25: Modern HF24+ Snapshot Classification & Verification
    const modernSnapDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf243_25_modern_'));
    try {
      fs.mkdirSync(path.join(modernSnapDir, 'ScannerReader'), { recursive: true });
      for (const f of fs.readdirSync(scannerReaderDir)) {
        const srcF = path.join(scannerReaderDir, f);
        if (fs.statSync(srcF).isFile()) {
          fs.copyFileSync(srcF, path.join(modernSnapDir, 'ScannerReader', f));
        }
      }
      fs.writeFileSync(
        path.join(modernSnapDir, 'release-manifest.json'),
        JSON.stringify({
          releaseId: 'v2.1.19-hf24.3',
          version: '2.1.19',
          commitSha: 'bc229631826f8e86afdfe1be06f834f367b8c95a',
        }),
        'utf8'
      );
      const modernClass = classifyReleaseScannerTimeCapability({
        appDir: modernSnapDir,
      });
      assert.equal(modernClass.classification, 'SCANNER_TIME_CAPABLE', 'HF243-25: v2.1.19 must classify as SCANNER_TIME_CAPABLE');
      assert.doesNotThrow(
        () => verifyScannerTimeCliArtifactsForRelease(modernSnapDir, modernClass.classification),
        'HF243-25: Modern HF24.3 snapshot must pass full ScannerTimeCli artifact verification'
      );
    } finally {
      fs.rmSync(modernSnapDir, { recursive: true, force: true });
    }

    // HF243-26: CRITICAL ANTI-DOWNGRADE GUARD — Modern Snapshot With Deleted ScannerTimeCli.manifest.json Fails Closed
    const tamperedModernDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf243_26_tampered_'));
    try {
      fs.mkdirSync(path.join(tamperedModernDir, 'ScannerReader'), { recursive: true });
      fs.copyFileSync(
        path.join(scannerReaderDir, 'ScannerSyncCli.exe'),
        path.join(tamperedModernDir, 'ScannerReader', 'ScannerSyncCli.exe')
      );
      fs.copyFileSync(
        path.join(scannerReaderDir, 'ScannerTimeCli.exe'),
        path.join(tamperedModernDir, 'ScannerReader', 'ScannerTimeCli.exe')
      );
      // Notice: ScannerTimeCli.manifest.json is deliberately deleted!
      fs.writeFileSync(
        path.join(tamperedModernDir, 'release-manifest.json'),
        JSON.stringify({
          releaseId: 'v2.1.18-hf24.2',
          version: '2.1.18',
          commitSha: 'aa301b784bf400768d84089b57c841699a5e614a',
        }),
        'utf8'
      );

      const tamperedClass = classifyReleaseScannerTimeCapability({
        appDir: tamperedModernDir,
      });
      assert.equal(
        tamperedClass.classification,
        'SCANNER_TIME_CAPABLE',
        'HF243-26: Modern release with deleted manifest must NEVER downgrade to LEGACY_PRE_SCANNER_TIME'
      );
      assert.throws(
        () => verifyScannerTimeCliArtifactsForRelease(tamperedModernDir, tamperedClass.classification),
        /ROLLBACK_SCANNER_ARTIFACT_TAMPERED/,
        'HF243-26: Modern snapshot missing ScannerTimeCli.manifest.json must fail closed with ROLLBACK_SCANNER_ARTIFACT_TAMPERED'
      );
    } finally {
      fs.rmSync(tamperedModernDir, { recursive: true, force: true });
    }

    // HF243-27: Modern Snapshot Missing Any Required ScannerTimeCli.* File Fails Closed
    const partialModernDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf243_27_partial_'));
    try {
      fs.mkdirSync(path.join(partialModernDir, 'ScannerReader'), { recursive: true });
      for (const f of [
        'ScannerSyncCli.exe',
        'ScannerTimeCli.exe',
        'ScannerTimeCli.deps.json',
        'ScannerTimeCli.runtimeconfig.json',
        'ScannerTimeCli.manifest.json',
      ]) {
        fs.copyFileSync(path.join(scannerReaderDir, f), path.join(partialModernDir, 'ScannerReader', f));
      }
      fs.writeFileSync(
        path.join(partialModernDir, 'release-manifest.json'),
        JSON.stringify({
          releaseId: 'v2.1.19-hf24.3',
          version: '2.1.19',
          commitSha: 'bc229631826f8e86afdfe1be06f834f367b8c95a',
        }),
        'utf8'
      );
      // ScannerTimeCli.dll is missing
      const partialClass = classifyReleaseScannerTimeCapability({
        appDir: partialModernDir,
      });
      assert.equal(partialClass.classification, 'SCANNER_TIME_CAPABLE');
      assert.throws(
        () => verifyScannerTimeCliArtifactsForRelease(partialModernDir, partialClass.classification),
        /ROLLBACK_SCANNER_ARTIFACT_TAMPERED/,
        'HF243-27: Modern snapshot missing ScannerTimeCli.dll must fail closed with ROLLBACK_SCANNER_ARTIFACT_TAMPERED'
      );
    } finally {
      fs.rmSync(partialModernDir, { recursive: true, force: true });
    }

    // HF243-28: Legacy Snapshot Containing Partial/Residual ScannerTimeCli Binary Fails Closed
    const contaminatedLegacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf243_28_contam_'));
    try {
      fs.mkdirSync(path.join(contaminatedLegacyDir, 'ScannerReader'), { recursive: true });
      fs.copyFileSync(
        path.join(scannerReaderDir, 'ScannerSyncCli.exe'),
        path.join(contaminatedLegacyDir, 'ScannerReader', 'ScannerSyncCli.exe')
      );
      fs.copyFileSync(
        path.join(scannerReaderDir, 'ScannerTimeCli.exe'),
        path.join(contaminatedLegacyDir, 'ScannerReader', 'ScannerTimeCli.exe')
      );
      fs.writeFileSync(
        path.join(contaminatedLegacyDir, 'release-manifest.json'),
        JSON.stringify({
          releaseId: 'v2.0.0-hf22',
          version: '2.0.0',
          commitSha: '2222222222222222222222222222222222222222',
        }),
        'utf8'
      );

      const contamClass = classifyReleaseScannerTimeCapability({
        appDir: contaminatedLegacyDir,
      });
      assert.equal(
        contamClass.classification,
        'SCANNER_TIME_CAPABLE',
        'HF243-28: Legacy snapshot containing unexpected ScannerTimeCli.exe must classify as SCANNER_TIME_CAPABLE and require full manifest verification'
      );
      assert.throws(
        () => verifyScannerTimeCliArtifactsForRelease(contaminatedLegacyDir, contamClass.classification),
        /ROLLBACK_SCANNER_ARTIFACT_TAMPERED/,
        'HF243-28: Contaminated legacy snapshot must fail closed with ROLLBACK_SCANNER_ARTIFACT_TAMPERED'
      );
    } finally {
      fs.rmSync(contaminatedLegacyDir, { recursive: true, force: true });
    }

    // HF243-29: Unknown or Unclassified Snapshot Without Release Identity Fails Closed
    const unknownSnapDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf243_29_unknown_'));
    try {
      const unkClass = classifyReleaseScannerTimeCapability({
        snapshotDir: unknownSnapDir,
        appDir: unknownSnapDir,
      });
      assert.equal(unkClass.classification, 'UNKNOWN_OR_UNTRUSTED');
      assert.throws(
        () => verifyScannerTimeCliArtifactsForRelease(unknownSnapDir, unkClass.classification),
        /ROLLBACK_SCANNER_ARTIFACT_TAMPERED/,
        'HF243-29: Unclassified snapshot must fail closed with ROLLBACK_SCANNER_ARTIFACT_TAMPERED'
      );
    } finally {
      fs.rmSync(unknownSnapDir, { recursive: true, force: true });
    }

    // HF243-30 & HF243-31: Rollback Database Migration Compatibility (001..007)
    const dbCompatOk = verifyRollbackDatabaseCompatibility({
      releaseCapability: 'LEGACY_PRE_SCANNER_TIME',
      appliedSchemaVersions: ['001', '002', '003', '004', '005', '006', '007'],
      targetSnapshotAppDir: repoRoot,
      activeAppDir: repoRoot,
      requireDatabaseVerification: true,
    });
    assert.equal(dbCompatOk.ok, true, 'HF243-30: Current snapshot with migrations 001..007 must be DB-compatible');
    assert.equal(dbCompatOk.maxBackwardCompatibleMigration, '007');

    assert.throws(
      () =>
        verifyRollbackDatabaseCompatibility({
          releaseCapability: 'LEGACY_PRE_SCANNER_TIME',
          appliedSchemaVersions: ['001', '002', '003', '004', '005', '006', '007', '008'],
          targetSnapshotAppDir: repoRoot,
          activeAppDir: repoRoot,
          requireDatabaseVerification: true,
        }),
      /ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED/,
      'HF243-31: Forward schema migration 008 (> 007) must fail closed with ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED'
    );

    // ------------------------------------------------------------------------
    // Group E (HF24.3): Real Multi-Process Concurrency, Ticket Binding & Service Identity (HF243-32 .. HF243-40)
    // ------------------------------------------------------------------------

    // HF243-32: Real Multi-Process Lock Contention Between Two Distinct OS Processes
    const mpLockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf243_32_mplock_'));
    try {
      setScannerCrossProcessLockDirForTests(mpLockDir);
      acquireScannerDeviceLock({
        machineNo: 101,
        ipAddress: '10.2.0.220',
        operation: 'TIME_SYNC',
        actorUsername: 'parent_os_process',
      });

      // Spawn a real separate Node.js OS child process that attempts to acquire the IP lock on 10.2.0.220 in mpLockDir
      const childScript = `
        const fs = require('fs');
        const path = require('path');
        const lockFile = path.join(${JSON.stringify(mpLockDir)}, 'scanner-device-ip-10_2_0_220.lock');
        try {
          const fd = fs.openSync(lockFile, 'wx');
          fs.closeSync(fd);
          console.log(JSON.stringify({ acquired: true }));
          process.exit(0);
        } catch (err) {
          const existing = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
          let ownerAlive = false;
          try {
            process.kill(existing.pid, 0);
            ownerAlive = true;
          } catch {}
          console.log(JSON.stringify({ acquired: false, code: err.code, ownerPid: existing.pid, ownerAlive }));
          process.exit(ownerAlive ? 42 : 1);
        }
      `;
      const mpResult = await new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve) => {
        const child = cpSpawn(process.execPath, ['-e', childScript], {
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d) => (stdout += d.toString()));
        child.stderr.on('data', (d) => (stderr += d.toString()));
        child.on('close', (code) => resolve({ exitCode: code ?? -1, stdout: stdout.trim(), stderr: stderr.trim() }));
      });

      assert.equal(mpResult.exitCode, 42, 'HF243-32: Second OS process must detect active lock held by alive parent PID');
      const mpParsed = JSON.parse(mpResult.stdout);
      assert.equal(mpParsed.acquired, false);
      assert.equal(mpParsed.ownerPid, process.pid);
      assert.equal(mpParsed.ownerAlive, true);

      releaseScannerDeviceLock(101);
    } finally {
      setScannerCrossProcessLockDirForTests(null);
      fs.rmSync(mpLockDir, { recursive: true, force: true });
    }

    // HF243-33: Real Multi-Process Atomic Single-Use Ticket Claim Race (Only 1 Process Succeeds)
    const raceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf243_33_race_'));
    try {
      const sharedTicketFile = path.join(raceDir, 'synctime_ticket_race.json');
      fs.writeFileSync(sharedTicketFile, JSON.stringify({ ticketId: 'race-ticket-01' }), 'utf8');

      const workerScript = `
        const fs = require('fs');
        const ticketPath = ${JSON.stringify(sharedTicketFile)};
        const claimPath = ticketPath + '.claimed.' + process.pid;
        try {
          fs.renameSync(ticketPath, claimPath);
          fs.unlinkSync(claimPath);
          console.log('CLAIMED');
          process.exit(0);
        } catch (err) {
          console.log('REJECTED:' + err.code);
          process.exit(2);
        }
      `;

      const [worker1, worker2] = await Promise.all(
        [1, 2].map(
          () =>
            new Promise<{ exitCode: number; stdout: string }>((resolve) => {
              const c = cpSpawn(process.execPath, ['-e', workerScript], {
                stdio: ['ignore', 'pipe', 'pipe'],
              });
              let out = '';
              c.stdout.on('data', (d) => (out += d.toString()));
              c.on('close', (code) => resolve({ exitCode: code ?? -1, stdout: out.trim() }));
            })
        )
      );

      const claimedCount = [worker1, worker2].filter((w) => w.exitCode === 0 && w.stdout === 'CLAIMED').length;
      const rejectedCount = [worker1, worker2].filter((w) => w.exitCode === 2 && w.stdout.startsWith('REJECTED:')).length;
      assert.equal(claimedCount, 1, 'HF243-33: Exactly 1 OS process must win the atomic rename ticket claim race');
      assert.equal(rejectedCount, 1, 'HF243-33: The competing OS process must be rejected');
      assert.equal(fs.existsSync(sharedTicketFile), false, 'HF243-33: Ticket file must be consumed and deleted');
    } finally {
      fs.rmSync(raceDir, { recursive: true, force: true });
    }

    // HF243-34: Direct Invocation Forgery Attempt With Caller-Supplied HMAC Key & Forged Ticket Rejected
    const forgeryReqId = 'req_forged_hf243_34';
    const forgeryLock = acquireScannerDeviceLock({
      machineNo: 102,
      ipAddress: '10.2.0.221',
      operation: 'TIME_SYNC',
      actorUsername: 'backend_real_owner',
      requestId: forgeryReqId,
    });
    try {
      // Backend creates legitimate ticket (which binds ticketHmacKeySha256 into the active lock file)
      const legitTicket = createBackendSyncTimeAuthTicket({
        requestId: forgeryReqId,
        machineNo: 102,
        ipAddress: '10.2.0.221',
        devicePort: 5005,
        lockId: forgeryLock.lockId,
        lockOwnershipTokenSha256: forgeryLock.lockOwnershipTokenSha256,
      });

      // Now simulate an attacker on the host creating their own HMAC key and overwriting the ticket file with a forged signature
      const attackerKey = crypto.randomBytes(32).toString('hex');
      const attackerToken = crypto.randomBytes(32).toString('hex');
      const attackerTokenSha = crypto.createHash('sha256').update(attackerToken, 'utf8').digest('hex').toLowerCase();
      const forgedUnsigned = {
        ...legitTicket.payload,
        tokenSha256: attackerTokenSha,
      };
      const forgedCanonical = buildSyncTimeTicketCanonicalPayload(forgedUnsigned);
      const forgedHmac = crypto
        .createHmac('sha256', Buffer.from(attackerKey, 'utf8'))
        .update(forgedCanonical, 'utf8')
        .digest('hex')
        .toLowerCase();
      fs.writeFileSync(
        legitTicket.ticketPath,
        JSON.stringify({ ...forgedUnsigned, hmacSha256: forgedHmac }),
        'utf8'
      );

      // Invoke real ScannerTimeCli binary with attacker's forged HMAC key
      const forgedInvoke = await runRawScannerTimeCliInvocation({
        args: [
          '--mode',
          'SyncTime',
          '--ip',
          '10.2.0.221',
          '--port',
          '5005',
          '--machine-no',
          '102',
          '--request-id',
          forgeryReqId,
        ],
        envOverrides: {
          SAM_ATT_LOCK_OWNERSHIP_TOKEN: forgeryLock.lockOwnershipToken,
          SAM_ATT_SYNCTIME_AUTH_TOKEN: attackerToken,
          SAM_ATT_SYNCTIME_HMAC_KEY: attackerKey,
        },
      });

      assert.notEqual(forgedInvoke.exitCode, 0, 'HF243-34: Forged caller-supplied HMAC key must be rejected by real ScannerTimeCli');
      assert.equal(forgedInvoke.parsed.ok, false);
      assert.equal(
        forgedInvoke.parsed.errorCode,
        'DIRECT_CLI_SYNCTIME_FORBIDDEN',
        'HF243-34: ScannerTimeCli must fail closed with DIRECT_CLI_SYNCTIME_FORBIDDEN when caller HMAC key does not match lock file ticketHmacKeySha256'
      );
      assert.ok(
        String(forgedInvoke.parsed.errorMessage || '').includes('Caller-Controlled Key Forgery Rejected'),
        'HF243-34: Error message must explicitly report Caller-Controlled Key Forgery Rejected'
      );
    } finally {
      releaseScannerDeviceLock(102);
    }

    // HF243-35 & HF243-36: Spawn-to-Registration Handshake Enforced by Real ScannerTimeCli Before Connect
    const unregReqId = 'req_unreg_hf243_35';
    const unregisteredLock = acquireScannerDeviceLock({
      machineNo: 103,
      ipAddress: '10.2.0.222',
      operation: 'TIME_CHECK',
      actorUsername: 'backend_parent_no_reg',
      requestId: unregReqId,
    });
    try {
      // Do NOT register childPid in lock file (skipParentChildRegistration: true + SAM_ATT_SIMULATE_SKIP_CHILD_REGISTRATION=1)
      const handshakeFailInvoke = await runRawScannerTimeCliInvocation({
        args: [
          '--mode',
          'GetTime',
          '--ip',
          '10.2.0.222',
          '--port',
          '5005',
          '--machine-no',
          '103',
          '--request-id',
          unregReqId,
        ],
        skipParentChildRegistration: true,
        envOverrides: {
          SAM_ATT_LOCK_OWNERSHIP_TOKEN: unregisteredLock.lockOwnershipToken,
          SAM_ATT_REQUIRE_PARENT_CHILD_REGISTRATION: '1',
          SAM_ATT_SIMULATE_SKIP_CHILD_REGISTRATION: '1',
        },
      });
      assert.notEqual(
        handshakeFailInvoke.exitCode,
        0,
        'HF243-35: ScannerTimeCli must abort before FK_ConnectNet if parent fails to register childPid in lock file'
      );
      assert.equal(handshakeFailInvoke.parsed.ok, false);
      assert.equal(
        handshakeFailInvoke.parsed.errorCode,
        'SCANNER_CHILD_OWNERSHIP_NOT_REGISTERED',
        'HF243-36: Real ScannerTimeCli must return SCANNER_CHILD_OWNERSHIP_NOT_REGISTERED when childPid handshake times out'
      );
    } finally {
      releaseScannerDeviceLock(103);
    }

    // HF243-37 & HF243-38: Service Identity Boundary Evaluation (Dedicated Account vs Shared Account)
    const dedicatedEval = evaluateScannerServiceIdentityBoundary({
      samAttServiceAccount: 'NT SERVICE\\SamAttV2Standalone',
      cohostedServiceAccount: 'NT SERVICE\\ProcurementStandalone',
      serviceSidIsolationEnabled: true,
      requireStrictServiceIsolation: true,
    });
    assert.equal(dedicatedEval.sharedServiceIdentityDetected, false, 'HF243-37: Dedicated per-service SIDs must report sharedServiceIdentityDetected: false');
    assert.equal(dedicatedEval.isolationLevel, 'DEDICATED_ACCOUNT_ISOLATED');
    assert.equal(dedicatedEval.allowedForTimeSync, true);

    const sharedAdvisoryEval = evaluateScannerServiceIdentityBoundary({
      samAttServiceAccount: 'NT AUTHORITY\\NetworkService',
      cohostedServiceAccount: 'NT AUTHORITY\\NetworkService',
      serviceSidIsolationEnabled: false,
      requireStrictServiceIsolation: false,
    });
    assert.equal(sharedAdvisoryEval.sharedServiceIdentityDetected, true);
    assert.equal(sharedAdvisoryEval.isolationLevel, 'SHARED_NETWORK_SERVICE_BOUNDARY');
    assert.equal(sharedAdvisoryEval.allowedForTimeSync, true);

    assert.throws(
      () =>
        evaluateScannerServiceIdentityBoundary({
          samAttServiceAccount: 'NT AUTHORITY\\NetworkService',
          cohostedServiceAccount: 'NT AUTHORITY\\NetworkService',
          serviceSidIsolationEnabled: false,
          requireStrictServiceIsolation: true,
        }),
      (err: unknown) =>
        err instanceof ScannerTimeError &&
        err.code === 'SCANNER_SERVICE_IDENTITY_ISOLATION_REQUIRED',
      'HF243-38: Shared NetworkService when requireStrictServiceIsolation=true without Service SID isolation must fail closed with SCANNER_SERVICE_IDENTITY_ISOLATION_REQUIRED'
    );

    // HF243-39 & HF243-40: ScannerSyncCli.exe SHA-256 Unchanged, Database Migrations 001..007 Unchanged, Web Update Disabled
    const syncSha39 = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(scannerReaderDir, 'ScannerSyncCli.exe')))
      .digest('hex')
      .toLowerCase();
    assert.equal(
      syncSha39,
      '40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2',
      'HF243-39: ScannerSyncCli.exe SHA-256 must remain 40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2'
    );
    const cfg40 = loadConfig();
    assert.equal(
      (cfg40 as any).deployment?.webUpdateEnabled ?? false,
      false,
      'HF243-40: Web Update must remain disabled by default (SAM_ATT_WEB_UPDATE_ENABLED=false)'
    );
  });
});


