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
  markScannerDeviceLockBlockedUnconfirmed,
  isScannerDeviceLocked,
  clearAllScannerDeviceLocksForTests,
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
  type ServerTimeTrustReport,
} from '../src/modules/scanners/timeService.ts';
import {
  setScannerExeTestDouble,
  isScannerSyncLocked,
  setScannerSyncLockForTests,
} from '../src/modules/scanners/routes.ts';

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
    assert.equal(smokeVersion.output.version, '2.1.17-hf24.1');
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

    // HF241-15: Unauthorized Direct CLI SyncTime Execution Blocked (DIRECT_CLI_SYNCTIME_FORBIDDEN)
    setScannerTimeCliRunnerForTests(null);
    setScannerTimeCliSpawnFactoryForTests(null);
    const directCliSyncAttempt = await runRawScannerTimeCliInvocation({
      args: ['--mode', 'SyncTime', '--machine-no', '1', '--ip', '10.2.0.51', '--port', '5005', '--timeout-ms', '5000', '--tolerance-sec', '5'],
      timeoutMs: 8000,
    });
    assert.equal(directCliSyncAttempt.exitCode, 11, 'HF241-15: Direct CLI SyncTime without ticket must exit with code 11');
    assert.equal(directCliSyncAttempt.parsed.ok, false);
    assert.equal(
      directCliSyncAttempt.parsed.errorCode,
      'DIRECT_CLI_SYNCTIME_FORBIDDEN',
      'HF241-15: Direct CLI SyncTime must return DIRECT_CLI_SYNCTIME_FORBIDDEN'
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
});
