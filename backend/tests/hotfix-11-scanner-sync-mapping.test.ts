/**
 * ============================================================================
 * MASTER HOTFIX #11 — SCANNER SYNC & ATTENDANCE MAPPING REGRESSION SUITE
 * ไฟล์: backend/tests/hotfix-11-scanner-sync-mapping.test.ts
 * ============================================================================
 * ครอบคลุมทุกกรณีทดสอบตาม Section 9 (18 สถานการณ์) บน SQLite Sandbox + Test Doubles:
 *  1. TODAY sync (Admin & Staff, ไม่ต้องใส่รหัสผ่าน)
 *  2. DATE_RANGE sync (Admin + password reauth)
 *  3. ALL_RECORDS sync (Admin + password reauth, --days 3650)
 *  4. Historical range > 90 days (ไม่ติด DATE_RANGE_EXCEEDED)
 *  5. Existing unmapped RAW in DB ถูกนำมา mapping และสร้าง attendance ระหว่าง sync
 *  6. 0 new RAW from scanner + existing unmapped RAW ในช่วงยังประมวลผล mapping & attendance
 *  7. Duplicate RAW reprocessing idempotency (ไม่มี RAW ซ้ำ)
 *  8. Prevent duplicate Attendance rows
 *  9. Unmapped unknown personnel แยกออกชัดเจนพร้อมเหตุผล (ไม่เดาบุคลากร)
 * 10. Preserve manual HR edits/approvals & รายงาน manualEditsPreservedCount
 * 11. Cross-month & cross-year DATE_RANGE sync
 * 12. Cross-midnight night shift (20:00 -> 08:00 next day)
 * 13. Admin authorization (Non-Admin ถูกปฏิเสธ 403 บน DATE_RANGE / CUSTOM_RANGE / ALL_RECORDS)
 * 14. Password reauthentication (missing/wrong fails, valid succeeds, ไม่ log รหัสผ่าน)
 * 15. Batch processing (> 500 scans across multiple mapping batches & attendance chunks)
 * 16. Scanner connection failure (503, zero partial writes, lock released)
 * 17. Mapping / Attendance partial & total failure NEVER reports SUCCESS
 * 18. Scanner lock concurrency (409 SYNC_ALREADY_RUNNING) & Simplified 3-Mode UI contract
 */
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import type { AddressInfo } from 'node:net';

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

import { createExpressApp } from '../src/app.ts';
import {
  resetSqliteInstanceForTests,
  runMigrations,
  seedBaselineAndSyntheticData,
  dbQuery,
  dbExecute,
} from '../src/database/adapter.ts';
import { assertTestEnvironmentIsolated } from '../src/config/env.ts';
import { ensureTlsCertificates } from '../src/server.ts';
import { getCurrentBangkokDateParts, computeRawScanDedupKey } from '../src/utils/crypto.ts';
import {
  setScannerExeTestDouble,
  setScannerSyncLockForTests,
  setScannerProcessingFailureHookForTests,
  isScannerSyncLocked,
} from '../src/modules/scanners/routes.ts';
import { setScannerExeProcessRunnerForTests } from '../src/modules/scanners/exeRunner.ts';
import {
  validateAndNormalizeScannerSyncRange,
  SCANNER_ALL_RECORDS_EXE_DAYS,
} from '../src/modules/scanners/syncRange.ts';

const TEST_SQLITE_PATH = path.join(os.tmpdir(), `sam-att-hf11-${Date.now()}.sqlite`);
const TEST_CERT_DIR = path.join(os.tmpdir(), `sam-att-hf11-certs-${Date.now()}`);
const CERT_PATH = path.join(TEST_CERT_DIR, 'server.crt');
const KEY_PATH = path.join(TEST_CERT_DIR, 'server.key');

let httpsServer: https.Server;
let baseUrl = '';
let adminToken = '';
let staffToken = '';
let userToken = '';

function shiftYmd(baseYmd: string, deltaDays: number): string {
  const [y, m, d] = baseYmd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
}

async function apiCall(
  routePath: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: any; rawText: string }> {
  const headers: Record<string, string> = {};
  if (options.token) headers['Authorization'] = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${routePath}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const rawText = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(rawText);
  } catch {
    data = rawText;
  }
  return { status: res.status, data, rawText };
}

async function insertUnmappedRawScanDirect(params: {
  machineNo: number;
  enrollNumber: string;
  scanDateTime: string;
  inOutMode?: number;
}): Promise<number> {
  const ev = {
    machineNo: params.machineNo,
    enrollNumber: params.enrollNumber,
    scanDateTime: params.scanDateTime,
    verifyMode: 1,
    inOutMode: params.inOutMode ?? 0,
    workCode: 0,
  };
  const { dedupKey, canonicalBkkTime } = computeRawScanDedupKey(ev);
  const ins = await dbExecute(
    `INSERT OR IGNORE INTO raw_scans (
      event_dedup_key, machine_no, enroll_number, scan_date_time, canonical_bkk_time,
      verify_mode, in_out_mode, work_code, raw_payload_json, matched_person_id, mapping_state
    ) VALUES (?, ?, ?, ?, ?, 1, ?, 0, ?, NULL, 'IMMUTABLE_RAW')`,
    [dedupKey, ev.machineNo, ev.enrollNumber, ev.scanDateTime, canonicalBkkTime, ev.inOutMode, JSON.stringify(ev)]
  );
  const rows = await dbQuery<{ id: number }>(
    'SELECT id FROM raw_scans WHERE event_dedup_key = ? LIMIT 1',
    [dedupKey]
  );
  const rawScanId = Number(rows[0]?.id || ins.insertId || 0);
  await dbExecute(
    `INSERT OR IGNORE INTO raw_scan_mappings (
      raw_scan_id, event_dedup_key, enroll_number, matched_person_id, mapping_state, mapping_rule_note
    ) VALUES (?, ?, ?, NULL, 'UNMATCHED', 'PENDING_INITIAL_RESOLUTION')`,
    [rawScanId, dedupKey, ev.enrollNumber]
  );
  return rawScanId;
}

async function ensureShiftAssignment(personId: string, workDate: string, shiftCode: string): Promise<void> {
  const mappedCode =
    shiftCode === 'DAY_REG'
      ? 'MOR-0816'
      : shiftCode === 'NIGHT_2008' || shiftCode === 'NIGHT_SHIFT' || shiftCode === 'NIGHT_STD'
        ? 'EXT-2008'
        : shiftCode;
  const shifts = await dbQuery<{
    id: number;
    shift_code: string;
    shift_name: string;
    start_time: string;
    end_time: string;
    grace_minutes: number;
    cutoff_time: string;
    is_cross_midnight: number;
  }>('SELECT * FROM shifts WHERE shift_code = ? LIMIT 1', [mappedCode]);
  assert.ok(shifts.length > 0, `Shift template ${mappedCode} must exist`);
  const sh = shifts[0];
  const existing = await dbQuery<{ id: number }>(
    `SELECT id FROM shift_assignments WHERE person_id = ? AND work_date = ? AND shift_id = ? LIMIT 1`,
    [personId, workDate, sh.id]
  );
  if (existing.length > 0) return;
  await dbExecute(
    `INSERT INTO shift_assignments (
      person_id, shift_id, work_date, snapshot_shift_code, snapshot_shift_name,
      snapshot_start_time, snapshot_end_time, snapshot_grace_minutes, snapshot_cutoff_time,
      snapshot_is_cross_midnight, status, assigned_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 'hf11_test')`,
    [
      personId,
      sh.id,
      workDate,
      sh.shift_code,
      sh.shift_name,
      sh.start_time,
      sh.end_time,
      sh.grace_minutes,
      sh.cutoff_time,
      sh.is_cross_midnight,
    ]
  );
}

describe('MASTER HOTFIX #11 — Scanner Sync, Mapping & Attendance Pipeline', () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
    process.env.DB_CLIENT = 'sqlite';
    process.env.SQLITE_FILE_PATH = TEST_SQLITE_PATH;
    process.env.SAM_ATT_DATA_MODE = 'DEMO';
    process.env.PUBLIC_BASE_PATH = '/Sam_Att/';
    process.env.API_BASE_PATH = '/api/Sam_Att';
    process.env.SCANNER_SYNC_ENABLED = 'false';
    process.env.SCANNER_AUTO_SCHEDULER_ENABLED = 'false';
    process.env.SCANNER_READER_EXE_PATH = './ScannerReader/ScannerSyncCli.exe';
    process.env.TLS_CERT_PATH = CERT_PATH;
    process.env.TLS_KEY_PATH = KEY_PATH;

    resetSqliteInstanceForTests(TEST_SQLITE_PATH);
    assertTestEnvironmentIsolated();

    await runMigrations();
    await seedBaselineAndSyntheticData();
    await dbExecute(
      `INSERT OR REPLACE INTO attendance_settings (setting_key, setting_value, description, updated_by)
       VALUES ('system_effective_date', '2020-01-01', 'Legacy test isolated fixture date range', 'test_setup')`
    );

    // Ensure SAM-P001 (enroll 1001) & SAM-P002 (enroll 1002) have historical effective_from for historical tests
    await dbExecute(
      `UPDATE fingerprint_mappings SET effective_from = '2025-01-01' WHERE person_id IN ('SAM-P001', 'SAM-P002')`
    );

    ensureTlsCertificates(CERT_PATH, KEY_PATH, 'test');
    const app = createExpressApp({ serveStaticBuild: false });
    httpsServer = https.createServer(
      { key: fs.readFileSync(KEY_PATH), cert: fs.readFileSync(CERT_PATH) },
      app
    );
    await new Promise<void>((resolve) => httpsServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpsServer.address() as AddressInfo;
    baseUrl = `https://127.0.0.1:${addr.port}`;

    const loginAdmin = await apiCall('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'Admin@SamAtt2026' },
    });
    assert.equal(loginAdmin.status, 200);
    adminToken = loginAdmin.data.token;

    const loginStaff = await apiCall('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'hrstaff', password: 'Staff@SamAtt2026' },
    });
    assert.equal(loginStaff.status, 200);
    staffToken = loginStaff.data.token;

    const loginUser = await apiCall('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'user1003', password: 'User@SamAtt2026' },
    });
    assert.equal(loginUser.status, 200);
    userToken = loginUser.data.token;
  });

  after(async () => {
    setScannerExeTestDouble(null);
    setScannerExeProcessRunnerForTests(null);
    setScannerProcessingFailureHookForTests(null);
    setScannerSyncLockForTests(false);
    if (httpsServer) {
      await new Promise<void>((resolve) => httpsServer.close(() => resolve()));
    }
    try {
      if (fs.existsSync(TEST_SQLITE_PATH)) fs.unlinkSync(TEST_SQLITE_PATH);
      if (fs.existsSync(TEST_CERT_DIR)) fs.rmSync(TEST_CERT_DIR, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  test('HF11-01: TODAY sync succeeds for STAFF & ADMIN without password and processes mapping + attendance', async () => {
    const today = getCurrentBangkokDateParts().todayYmd;
    const yesterday = shiftYmd(today, -1);
    await ensureShiftAssignment('SAM-P001', today, 'DAY_REG');

    try {
      setScannerExeTestDouble(
        JSON.stringify({
          success: true,
          scans: [
            { machineNo: 1, enrollNumber: '1001', scanDateTime: `${yesterday} 16:00:00`, verifyMode: 1, inOutMode: 1, workCode: 0 },
            { machineNo: 1, enrollNumber: '1001', scanDateTime: `${today} 07:45:00`, verifyMode: 1, inOutMode: 0, workCode: 0 },
            { machineNo: 1, enrollNumber: '1001', scanDateTime: `${today} 16:10:00`, verifyMode: 1, inOutMode: 1, workCode: 0 },
          ],
        })
      );

      // RESPONSIBLE_STAFF calls TODAY without confirmPassword -> 200 SUCCESS
      const res = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: staffToken,
        body: { syncMode: 'TODAY' },
      });
      assert.equal(res.status, 200);
      assert.equal(res.data.status, 'SUCCESS');
      assert.equal(res.data.syncMode, 'TODAY');
      assert.equal(res.data.totalReadFromDevice, 3);
      assert.equal(res.data.matchedInRange, 2);
      assert.equal(res.data.filteredOutCount, 1);
      assert.equal(res.data.newInserted, 2);
      assert.ok(res.data.matchedScansCount >= 2);
      assert.ok(typeof res.data.durationMs === 'number');

      const attRows = await dbQuery<{ check_in_time: string; check_out_time: string }>(
        `SELECT check_in_time, check_out_time FROM attendance WHERE person_id = 'SAM-P001' AND work_date = ?`,
        [today]
      );
      assert.equal(attRows.length, 1);
      assert.equal(attRows[0].check_in_time, `${today} 07:45:00`);
      assert.equal(attRows[0].check_out_time, `${today} 16:10:00`);

      // ADMIN also runs TODAY without password
      const adminToday = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: adminToken,
        body: { syncMode: 'TODAY' },
      });
      assert.equal(adminToday.status, 200);
      assert.equal(adminToday.data.status, 'SUCCESS');
      assert.equal(adminToday.data.duplicatesSkipped, 2);
    } finally {
      setScannerExeTestDouble(null);
    }
  });

  test('HF11-02 & HF11-04: DATE_RANGE sync (Admin + Reauth) supports >90 days without DATE_RANGE_EXCEEDED', async () => {
    // Unit verification: 243-day range is allowed
    const unitRange = validateAndNormalizeScannerSyncRange(
      { syncMode: 'DATE_RANGE', dateFrom: '2026-01-01', dateTo: '2026-08-31' },
      { maxRangeDays: 3650, defaultExeSyncDays: 3, isScannerSyncCli: true }
    );
    assert.equal(unitRange.syncMode, 'DATE_RANGE');
    assert.equal(unitRange.spanDays, 243);
    assert.ok(unitRange.exeDaysArg && unitRange.exeDaysArg >= 243);

    await ensureShiftAssignment('SAM-P001', '2026-01-15', 'DAY_REG');
    await ensureShiftAssignment('SAM-P001', '2026-07-15', 'DAY_REG');

    try {
      setScannerExeTestDouble(
        JSON.stringify({
          success: true,
          scans: [
            { machineNo: 1, enrollNumber: '1001', scanDateTime: '2026-01-15 07:50:00', verifyMode: 1, inOutMode: 0, workCode: 0 },
            { machineNo: 1, enrollNumber: '1001', scanDateTime: '2026-01-15 16:05:00', verifyMode: 1, inOutMode: 1, workCode: 0 },
            { machineNo: 1, enrollNumber: '1001', scanDateTime: '2026-07-15 07:55:00', verifyMode: 1, inOutMode: 0, workCode: 0 },
            { machineNo: 1, enrollNumber: '1001', scanDateTime: '2026-07-15 16:12:00', verifyMode: 1, inOutMode: 1, workCode: 0 },
          ],
        })
      );

      const res = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: adminToken,
        body: {
          syncMode: 'DATE_RANGE',
          dateFrom: '2026-01-01',
          dateTo: '2026-08-31',
          impactAcknowledged: true,
          confirmPassword: 'Admin@SamAtt2026',
        },
      });
      assert.equal(res.status, 200);
      assert.equal(res.data.status, 'SUCCESS');
      assert.equal(res.data.syncMode, 'DATE_RANGE');
      assert.equal(res.data.newInserted, 4);
      assert.ok(res.data.matchedScansCount >= 4);

      const attJan = await dbQuery<{ check_in_time: string }>(
        `SELECT check_in_time FROM attendance WHERE person_id = 'SAM-P001' AND work_date = '2026-01-15'`
      );
      const attJul = await dbQuery<{ check_in_time: string }>(
        `SELECT check_in_time FROM attendance WHERE person_id = 'SAM-P001' AND work_date = '2026-07-15'`
      );
      assert.equal(attJan[0]?.check_in_time, '2026-01-15 07:50:00');
      assert.equal(attJul[0]?.check_in_time, '2026-07-15 07:55:00');
    } finally {
      setScannerExeTestDouble(null);
    }
  });

  test('HF11-03: ALL_RECORDS sync (Admin + Reauth) sends --days 3650 and processes all records', async () => {
    const capturedArgs: string[][] = [];
    await ensureShiftAssignment('SAM-P002', '2025-11-10', 'DAY_REG');

    try {
      setScannerExeProcessRunnerForTests(async (params) => {
        capturedArgs.push([...params.args]);
        return {
          stdout: JSON.stringify({
            success: true,
            scans: [
              { machineNo: 1, enrollNumber: '1002', scanDateTime: '2025-11-10 07:40:00', verifyMode: 1, inOutMode: 0, workCode: 0 },
              { machineNo: 1, enrollNumber: '1002', scanDateTime: '2025-11-10 16:20:00', verifyMode: 1, inOutMode: 1, workCode: 0 },
            ],
          }),
          stderr: '',
        };
      });

      const res = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: adminToken,
        body: {
          syncMode: 'ALL_RECORDS',
          impactAcknowledged: true,
          confirmPassword: 'Admin@SamAtt2026',
        },
      });
      assert.equal(res.status, 200);
      assert.equal(res.data.status, 'SUCCESS');
      assert.equal(res.data.syncMode, 'ALL_RECORDS');
      assert.equal(res.data.exeDaysArgUsed, SCANNER_ALL_RECORDS_EXE_DAYS);
      assert.deepEqual(capturedArgs.at(-1), ['--days', String(SCANNER_ALL_RECORDS_EXE_DAYS), '--preview']);
      assert.ok(res.data.exeLimitationWarning, 'ALL_RECORDS must disclose honest EXE limitation warning');

      const attNov = await dbQuery<{ check_in_time: string; check_out_time: string }>(
        `SELECT check_in_time, check_out_time FROM attendance WHERE person_id = 'SAM-P002' AND work_date = '2025-11-10'`
      );
      assert.equal(attNov[0]?.check_in_time, '2025-11-10 07:40:00');
      assert.equal(attNov[0]?.check_out_time, '2025-11-10 16:20:00');
    } finally {
      setScannerExeProcessRunnerForTests(null);
    }
  });

  test('HF11-05 & HF11-06: Existing unmapped RAW in DB is mapped & processed even when 0 new RAW arrive from scanner', async () => {
    const histDate = '2025-10-08';
    await ensureShiftAssignment('SAM-P001', histDate, 'DAY_REG');

    // Insert 2 existing unmapped RAW rows directly into DB (simulating old pull before mapping existed)
    const rawIdIn = await insertUnmappedRawScanDirect({
      machineNo: 2,
      enrollNumber: '1001',
      scanDateTime: `${histDate} 07:52:00`,
      inOutMode: 0,
    });
    const rawIdOut = await insertUnmappedRawScanDirect({
      machineNo: 2,
      enrollNumber: '1001',
      scanDateTime: `${histDate} 16:08:00`,
      inOutMode: 1,
    });

    try {
      // Scanner returns 0 scans (0 new RAW!)
      setScannerExeTestDouble(JSON.stringify({ success: true, scans: [] }));

      const res = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: adminToken,
        body: {
          syncMode: 'DATE_RANGE',
          dateFrom: '2025-10-01',
          dateTo: '2025-10-15',
          impactAcknowledged: true,
          confirmPassword: 'Admin@SamAtt2026',
        },
      });
      assert.equal(res.status, 200);
      assert.equal(res.data.status, 'SUCCESS');
      assert.equal(res.data.newInserted, 0);
      assert.ok(
        res.data.existingRawReprocessedCount >= 2,
        `Expected >=2 existing unmapped RAW reprocessed, got ${res.data.existingRawReprocessedCount}`
      );
      assert.ok(res.data.newlyMatchedScansCount >= 2);

      // Verify mappings updated in raw_scan_mappings
      const mappedRows = await dbQuery<{ raw_scan_id: number; matched_person_id: string; mapping_state: string }>(
        `SELECT raw_scan_id, matched_person_id, mapping_state FROM raw_scan_mappings WHERE raw_scan_id IN (?, ?)`,
        [rawIdIn, rawIdOut]
      );
      assert.equal(mappedRows.length, 2);
      assert.ok(mappedRows.every((r) => r.mapping_state === 'MATCHED' && r.matched_person_id === 'SAM-P001'));

      // Verify attendance record created despite 0 new RAW from scanner
      const attRows = await dbQuery<{ check_in_time: string; check_out_time: string }>(
        `SELECT check_in_time, check_out_time FROM attendance WHERE person_id = 'SAM-P001' AND work_date = ?`,
        [histDate]
      );
      assert.equal(attRows.length, 1);
      assert.equal(attRows[0].check_in_time, `${histDate} 07:52:00`);
      assert.equal(attRows[0].check_out_time, `${histDate} 16:08:00`);
    } finally {
      setScannerExeTestDouble(null);
    }
  });

  test('HF11-07 & HF11-08: Duplicate RAW reprocessing is idempotent with zero duplicate RAW or Attendance rows', async () => {
    const d = '2026-02-12';
    await ensureShiftAssignment('SAM-P002', d, 'DAY_REG');
    const payload = JSON.stringify({
      success: true,
      scans: [
        { machineNo: 1, enrollNumber: '1002', scanDateTime: `${d} 07:49:00`, verifyMode: 1, inOutMode: 0, workCode: 0 },
        { machineNo: 1, enrollNumber: '1002', scanDateTime: `${d} 16:01:00`, verifyMode: 1, inOutMode: 1, workCode: 0 },
      ],
    });

    try {
      setScannerExeTestDouble(payload);
      const run1 = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: adminToken,
        body: {
          syncMode: 'DATE_RANGE',
          dateFrom: d,
          dateTo: d,
          impactAcknowledged: true,
          confirmPassword: 'Admin@SamAtt2026',
        },
      });
      assert.equal(run1.status, 200);
      assert.equal(run1.data.newInserted, 2);

      const rawCount1 = (
        await dbQuery<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM raw_scans WHERE enroll_number = '1002' AND canonical_bkk_time LIKE ?`,
          [`${d}%`]
        )
      )[0].cnt;
      const attCount1 = (
        await dbQuery<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM attendance WHERE person_id = 'SAM-P002' AND work_date = ?`,
          [d]
        )
      )[0].cnt;
      assert.equal(rawCount1, 2);
      assert.equal(attCount1, 1);

      // Re-run identical sync
      const run2 = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: adminToken,
        body: {
          syncMode: 'DATE_RANGE',
          dateFrom: d,
          dateTo: d,
          impactAcknowledged: true,
          confirmPassword: 'Admin@SamAtt2026',
        },
      });
      assert.equal(run2.status, 200);
      assert.equal(run2.data.newInserted, 0);
      assert.equal(run2.data.duplicatesSkipped, 2);

      const rawCount2 = (
        await dbQuery<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM raw_scans WHERE enroll_number = '1002' AND canonical_bkk_time LIKE ?`,
          [`${d}%`]
        )
      )[0].cnt;
      const attCount2 = (
        await dbQuery<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM attendance WHERE person_id = 'SAM-P002' AND work_date = ?`,
          [d]
        )
      )[0].cnt;
      assert.equal(rawCount2, 2, 'No duplicate raw_scans allowed');
      assert.equal(attCount2, 1, 'No duplicate attendance_records allowed');
    } finally {
      setScannerExeTestDouble(null);
    }
  });

  test('HF11-09: Unmapped unknown personnel & pre-effective-from scans are separated with explicit reasons (never guessed)', async () => {
    const d = '2024-06-15'; // Before SAM-P001 effective_from (2025-01-01)
    try {
      setScannerExeTestDouble(
        JSON.stringify({
          success: true,
          scans: [
            // Unknown enroll number not in fingerprint_mappings
            { machineNo: 1, enrollNumber: '998877', scanDateTime: `${d} 08:00:00`, verifyMode: 1, inOutMode: 0, workCode: 0 },
            // Known enroll number 1001, but scanDate (2024-06-15) < effective_from (2025-01-01)
            { machineNo: 1, enrollNumber: '1001', scanDateTime: `${d} 08:05:00`, verifyMode: 1, inOutMode: 0, workCode: 0 },
          ],
        })
      );

      // Without historical authorization (HR DATE_RANGE before confirmation), both remain UNMATCHED with explicit reasons
      const hrRes = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: staffToken,
        body: {
          syncMode: 'DATE_RANGE',
          dateFrom: d,
          dateTo: d,
          impactAcknowledged: true,
          confirmPassword: 'Staff@SamAtt2026',
        },
      });
      assert.equal(hrRes.status, 200);
      assert.equal(hrRes.data.status, 'AWAITING_CONFIRMATION');
      assert.equal(hrRes.data.unmatchedCount, 2);
      assert.equal(hrRes.data.unmatchedReasons.NO_FINGERPRINT_MAPPING, 1);
      assert.equal(hrRes.data.unmatchedReasons.BEFORE_EFFECTIVE_FROM, 1);
      assert.ok(Array.isArray(hrRes.data.unmatchedSamples) && hrRes.data.unmatchedSamples.length === 2);

      // Verify neither was guessed to a person_id while awaiting confirmation
      const rsmRows = await dbQuery<{ enroll_number: string; matched_person_id: string | null; mapping_state: string; mapping_rule_note: string }>(
        `SELECT rsm.enroll_number, rsm.matched_person_id, rsm.mapping_state, rsm.mapping_rule_note
         FROM raw_scan_mappings rsm
         JOIN raw_scans rs ON rs.id = rsm.raw_scan_id
         WHERE rs.canonical_bkk_time LIKE ?`,
        [`${d}%`]
      );
      assert.equal(rsmRows.length, 2);
      assert.ok(rsmRows.every((r) => r.matched_person_id === null && r.mapping_state === 'UNMATCHED'));
      assert.ok(rsmRows.some((r) => r.enroll_number === '998877' && r.mapping_rule_note.includes('NO_FINGERPRINT_MAPPING')));
      assert.ok(rsmRows.some((r) => r.enroll_number === '1001' && r.mapping_rule_note.includes('BEFORE_EFFECTIVE_FROM')));

      // Clean up pending confirmation by declining so unknown 998877 & unconfirmed 1001 remain UNMATCHED
      const decRes = await apiCall('/api/Sam_Att/scanners/sync/historical-confirm', {
        method: 'POST',
        token: staffToken,
        body: { confirmationToken: hrRes.data.confirmationToken, action: 'DECLINE' },
      });
      assert.equal(decRes.status, 200);
      assert.equal(decRes.data.unmatchedCount, 2);
    } finally {
      setScannerExeTestDouble(null);
    }
  });

  test('HF11-10: Manual HR edits, notes, and VERIFIED_APPROVED status are preserved during sync reprocessing', async () => {
    const d = '2026-03-10';
    await ensureShiftAssignment('SAM-P001', d, 'DAY_REG');

    // First sync creates attendance record
    try {
      setScannerExeTestDouble(
        JSON.stringify({
          success: true,
          scans: [
            { machineNo: 1, enrollNumber: '1001', scanDateTime: `${d} 07:50:00`, verifyMode: 1, inOutMode: 0, workCode: 0 },
            { machineNo: 1, enrollNumber: '1001', scanDateTime: `${d} 16:05:00`, verifyMode: 1, inOutMode: 1, workCode: 0 },
          ],
        })
      );
      const first = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: adminToken,
        body: {
          syncMode: 'DATE_RANGE',
          dateFrom: d,
          dateTo: d,
          impactAcknowledged: true,
          confirmPassword: 'Admin@SamAtt2026',
        },
      });
      assert.equal(first.status, 200);

      // HR manually approves and adds a note via attendance + attendance_notes
      const attRows = await dbQuery<{ id: number }>(
        `SELECT id FROM attendance WHERE person_id = 'SAM-P001' AND work_date = ?`,
        [d]
      );
      assert.equal(attRows.length, 1);
      await dbExecute(
        `UPDATE attendance
         SET review_status = 'VERIFIED_APPROVED',
             reviewed_by = 'hrstaff'
         WHERE id = ?`,
        [attRows[0].id]
      );
      await dbExecute(
        `INSERT INTO attendance_notes (
          attendance_id, person_id, work_date, reason_type, note_text, visible_to_employee, needs_re_review, created_by
        ) VALUES (?, 'SAM-P001', ?, 'HR_EXPLANATION', 'HR_MANUAL_APPROVAL_PRESERVE_TEST', 1, 0, 'hrstaff')`,
        [attRows[0].id, d]
      );

      // Re-sync with an extra mid-shift scan on the same day -> manual approval & note MUST remain intact
      setScannerExeTestDouble(
        JSON.stringify({
          success: true,
          scans: [
            { machineNo: 1, enrollNumber: '1001', scanDateTime: `${d} 08:35:00`, verifyMode: 1, inOutMode: 0, workCode: 0 },
          ],
        })
      );
      const second = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: adminToken,
        body: {
          syncMode: 'DATE_RANGE',
          dateFrom: d,
          dateTo: d,
          impactAcknowledged: true,
          confirmPassword: 'Admin@SamAtt2026',
        },
      });
      assert.equal(second.status, 200);
      assert.ok(
        second.data.manualEditsPreservedCount >= 1,
        `Expected manualEditsPreservedCount >= 1, got ${second.data.manualEditsPreservedCount}`
      );

      const afterAtt = await dbQuery<{ review_status: string; check_in_time: string }>(
        `SELECT review_status, check_in_time FROM attendance WHERE id = ?`,
        [attRows[0].id]
      );
      const afterNotes = await dbQuery<{ note_text: string }>(
        `SELECT note_text FROM attendance_notes WHERE attendance_id = ?`,
        [attRows[0].id]
      );
      assert.equal(afterAtt[0].review_status, 'VERIFIED_APPROVED');
      assert.equal(afterNotes[0]?.note_text, 'HR_MANUAL_APPROVAL_PRESERVE_TEST');
      assert.equal(afterAtt[0].check_in_time, `${d} 07:50:00`);
    } finally {
      setScannerExeTestDouble(null);
    }
  });

  test('HF11-11 & HF11-12: Cross-month/cross-year DATE_RANGE & cross-midnight night shift (20:00 -> 08:00 next day)', async () => {
    await ensureShiftAssignment('SAM-P002', '2025-12-31', 'NIGHT_STD');
    await dbExecute(
      `INSERT OR IGNORE INTO shift_daily_overrides (person_id, work_date, override_state, reason, updated_by)
       VALUES ('SAM-P002', '2026-01-01', 'CLEARED_ALL_SHIFTS', 'วันหยุดพักเวรหลังลงกะข้ามเที่ยงคืน/วันขึ้นปีใหม่', 'hf11_test')`
    );
    await ensureShiftAssignment('SAM-P001', '2026-01-05', 'DAY_REG');

    try {
      setScannerExeTestDouble(
        JSON.stringify({
          success: true,
          scans: [
            // Cross-midnight night shift crossing Dec 31, 2025 -> Jan 1, 2026
            { machineNo: 1, enrollNumber: '1002', scanDateTime: '2025-12-31 19:55:00', verifyMode: 1, inOutMode: 0, workCode: 0 },
            { machineNo: 1, enrollNumber: '1002', scanDateTime: '2026-01-01 08:04:00', verifyMode: 1, inOutMode: 1, workCode: 0 },
            // Regular day shift in new year
            { machineNo: 1, enrollNumber: '1001', scanDateTime: '2026-01-05 07:50:00', verifyMode: 1, inOutMode: 0, workCode: 0 },
            { machineNo: 1, enrollNumber: '1001', scanDateTime: '2026-01-05 16:02:00', verifyMode: 1, inOutMode: 1, workCode: 0 },
          ],
        })
      );

      const res = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: adminToken,
        body: {
          syncMode: 'DATE_RANGE',
          dateFrom: '2025-12-20',
          dateTo: '2026-01-10',
          impactAcknowledged: true,
          confirmPassword: 'Admin@SamAtt2026',
        },
      });
      assert.equal(res.status, 200);
      assert.equal(res.data.status, 'SUCCESS');
      assert.equal(res.data.newInserted, 4);

      const nightRec = await dbQuery<{
        check_in_time: string;
        check_out_time: string;
        status: string;
        attendance_status: string;
      }>(
        `SELECT check_in_time, check_out_time, status, attendance_status FROM attendance WHERE person_id = 'SAM-P002' AND work_date = '2025-12-31'`
      );
      assert.equal(nightRec.length, 1);
      assert.equal(nightRec[0].check_in_time, '2025-12-31 19:55:00');
      assert.equal(nightRec[0].check_out_time, '2026-01-01 08:04:00');
      assert.equal(nightRec[0].status, 'NORMAL');
      assert.equal(nightRec[0].attendance_status, 'COMPLETE');

      const janRec = await dbQuery<{ check_in_time: string; check_out_time: string }>(
        `SELECT check_in_time, check_out_time FROM attendance WHERE person_id = 'SAM-P001' AND work_date = '2026-01-05'`
      );
      assert.equal(janRec.length, 1);
      assert.equal(janRec[0].check_in_time, '2026-01-05 07:50:00');
      assert.equal(janRec[0].check_out_time, '2026-01-05 16:02:00');
    } finally {
      setScannerExeTestDouble(null);
    }
  });

  test('HF11-13 & HF11-14: Server-side RBAC & Password Reauth (UI bypass blocked, password never logged)', async () => {
    const today = getCurrentBangkokDateParts().todayYmd;

    // Non-admin (RESPONSIBLE_STAFF) is blocked from ALL_RECORDS, while DATE_RANGE / CUSTOM_RANGE require HR password reauth
    const staffAllRes = await apiCall('/api/Sam_Att/scanners/sync', {
      method: 'POST',
      token: staffToken,
      body: { syncMode: 'ALL_RECORDS', impactAcknowledged: true, confirmPassword: 'Staff@SamAtt2026' },
    });
    assert.equal(staffAllRes.status, 403, 'Expected 403 for staff on ALL_RECORDS');
    assert.equal(staffAllRes.data.error, 'FULL_HISTORICAL_ADMIN_ONLY');

    for (const mode of ['DATE_RANGE', 'CUSTOM_RANGE']) {
      const noPwdRes = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: staffToken,
        body: { syncMode: mode, dateFrom: today, dateTo: today, impactAcknowledged: true },
      });
      assert.equal(noPwdRes.status, 400, `Expected 400 password required for staff on ${mode}`);
      assert.equal(noPwdRes.data.error, 'PASSWORD_CONFIRMATION_REQUIRED');
    }

    // GENERAL_USER blocked on all scanner sync modes
    for (const mode of ['TODAY', 'DATE_RANGE', 'ALL_RECORDS']) {
      const r = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: userToken,
        body: { syncMode: mode, dateFrom: today, dateTo: today },
      });
      assert.equal(r.status, 403, `Expected 403 for general user on ${mode}`);
    }

    // Admin DATE_RANGE without impactAcknowledged -> 400
    const noAck = await apiCall('/api/Sam_Att/scanners/sync', {
      method: 'POST',
      token: adminToken,
      body: { syncMode: 'DATE_RANGE', dateFrom: today, dateTo: today, confirmPassword: 'Admin@SamAtt2026' },
    });
    assert.equal(noAck.status, 400);
    assert.equal(noAck.data.error, 'IMPACT_CONFIRMATION_REQUIRED');

    // Admin DATE_RANGE without confirmPassword -> 400
    const noPwd = await apiCall('/api/Sam_Att/scanners/sync', {
      method: 'POST',
      token: adminToken,
      body: { syncMode: 'DATE_RANGE', dateFrom: today, dateTo: today, impactAcknowledged: true },
    });
    assert.equal(noPwd.status, 400);
    assert.equal(noPwd.data.error, 'PASSWORD_CONFIRMATION_REQUIRED');

    // Admin ALL_RECORDS with wrong password -> 401
    const wrongSecret = 'WRONG_SECRET_PWD_9999!';
    const wrongPwd = await apiCall('/api/Sam_Att/scanners/sync', {
      method: 'POST',
      token: adminToken,
      body: { syncMode: 'ALL_RECORDS', impactAcknowledged: true, confirmPassword: wrongSecret },
    });
    assert.equal(wrongPwd.status, 401);
    assert.equal(wrongPwd.data.error, 'INVALID_CONFIRM_PASSWORD');
    assert.equal(wrongPwd.rawText.includes(wrongSecret), false, 'Password must never appear in response');

    // Verify neither real nor wrong password ever appears in audit_logs
    const leakLogs = await dbQuery<{ id: number }>(
      `SELECT id FROM audit_logs WHERE detail_json LIKE ? OR detail_json LIKE ?`,
      [`%${wrongSecret}%`, '%Admin@SamAtt2026%']
    );
    assert.equal(leakLogs.length, 0, 'Passwords must NEVER be logged in audit_logs');

    // Verify denied policy audit log exists
    const deniedLogs = await dbQuery<{ id: number }>(
      `SELECT id FROM audit_logs WHERE action = 'SCANNER_SYNC_FORBIDDEN_POLICY' AND actor_username = 'hrstaff'`
    );
    assert.ok(deniedLogs.length >= 1, 'Policy denial must be recorded in audit_logs');
  });

  test('HF11-15: Bounded batch processing for large volume (>500 scans across multiple mapping batches & attendance chunks)', async () => {
    // Generate 540 scans across 40 days (2025-05-01 .. 2025-06-09) -> >1 mapping batch (500/batch) & >=3 attendance chunks (14d/chunk)
    const scans: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 540; i++) {
      const dayOffset = Math.floor(i / 14) % 40;
      const slotInDay = i % 14;
      const ymd = shiftYmd('2025-05-01', dayOffset);
      const hh = String(7 + Math.floor(slotInDay)).padStart(2, '0');
      const mm = String((Math.floor(i / 40) * 3 + slotInDay) % 60).padStart(2, '0');
      const ss = String(i % 60).padStart(2, '0');
      scans.push({
        machineNo: 1,
        enrollNumber: i % 2 === 0 ? '1001' : '1002',
        scanDateTime: `${ymd} ${hh}:${mm}:${ss}`,
        verifyMode: 1,
        inOutMode: i % 2,
        workCode: 0,
      });
    }

    try {
      setScannerExeTestDouble(JSON.stringify({ success: true, scans }));
      const res = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: adminToken,
        body: {
          syncMode: 'DATE_RANGE',
          dateFrom: '2025-05-01',
          dateTo: '2025-06-09',
          impactAcknowledged: true,
          confirmPassword: 'Admin@SamAtt2026',
        },
      });
      assert.equal(res.status, 200);
      assert.equal(res.data.status, 'SUCCESS');
      assert.equal(res.data.newInserted, 540);
      assert.ok(
        res.data.mappingSummary.batchesProcessed >= 2,
        `Expected >= 2 mapping batches for 540 scans, got ${res.data.mappingSummary.batchesProcessed}`
      );
      assert.ok(
        res.data.attendanceProcessingSummary.batchesTotal >= 3,
        `Expected >= 3 attendance chunks for 40 days, got ${res.data.attendanceProcessingSummary.batchesTotal}`
      );
      assert.equal(res.data.attendanceProcessingSummary.batchesFailed, 0);
    } finally {
      setScannerExeTestDouble(null);
    }
  });

  test('HF11-16: Scanner connection failure returns 503, writes zero partial RAW, records FAILED run, and releases lock', async () => {
    const beforeRaw = (await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM raw_scans'))[0].cnt;
    const err = new Error('SCANNER_DEVICE_UNREACHABLE: Device TCP 5005 unreachable') as Error & { code?: string };
    err.code = 'SCANNER_DEVICE_UNREACHABLE';

    try {
      setScannerExeTestDouble(err);
      const res = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: staffToken,
        body: { syncMode: 'TODAY' },
      });
      assert.equal(res.status, 503);
      assert.equal(res.data.error, 'SCANNER_DEVICE_UNREACHABLE');
      assert.equal(isScannerSyncLocked(), false, 'Lock must be released after failure');

      const afterRaw = (await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM raw_scans'))[0].cnt;
      assert.equal(afterRaw, beforeRaw, 'Zero partial RAW rows may be persisted on scanner connection failure');

      const latestRun = await dbQuery<{ status: string; error_code: string }>(
        'SELECT status, error_code FROM sync_runs ORDER BY id DESC LIMIT 1'
      );
      assert.equal(latestRun[0].status, 'FAILED');
      assert.equal(latestRun[0].error_code, 'SCANNER_DEVICE_UNREACHABLE');
    } finally {
      setScannerExeTestDouble(null);
    }
  });

  test('HF11-17: Mapping or Attendance processing failure NEVER reports SUCCESS (honest FAILED / PARTIAL_SUCCESS)', async () => {
    try {
      // 17a. Mapping failure -> MUST return FAILED (never SUCCESS), RAW still safely persisted
      setScannerExeTestDouble(
        JSON.stringify({
          success: true,
          scans: [
            { machineNo: 1, enrollNumber: '1001', scanDateTime: '2026-04-02 07:55:00', verifyMode: 1, inOutMode: 0, workCode: 0 },
          ],
        })
      );
      setScannerProcessingFailureHookForTests({
        mode: 'MAPPING_FAILURE',
        errorMessage: 'Simulated DB failure during mapping stage',
      });
      const mapFailRes = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: adminToken,
        body: {
          syncMode: 'DATE_RANGE',
          dateFrom: '2026-04-01',
          dateTo: '2026-04-05',
          impactAcknowledged: true,
          confirmPassword: 'Admin@SamAtt2026',
        },
      });
      assert.equal(mapFailRes.status, 200);
      assert.equal(mapFailRes.data.status, 'FAILED', 'Mapping failure must NEVER report SUCCESS');
      assert.equal(mapFailRes.data.mappingSummary.status, 'FAILED');
      assert.equal(mapFailRes.data.newInserted, 1, 'RAW must remain safely persisted');
      assert.ok(mapFailRes.data.errorCount >= 1);

      const mapFailRun = await dbQuery<{ status: string }>('SELECT status FROM sync_runs WHERE id = ?', [
        mapFailRes.data.syncRunId,
      ]);
      assert.equal(mapFailRun[0].status, 'FAILED');

      // 17b. Partial attendance batch failure (multi-chunk range) -> MUST return PARTIAL_SUCCESS (never SUCCESS)
      setScannerExeTestDouble(JSON.stringify({ success: true, scans: [] }));
      setScannerProcessingFailureHookForTests({
        mode: 'ATTENDANCE_PARTIAL_FAILURE',
        errorMessage: 'Simulated failure on attendance batch 2',
      });
      const partialRes = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: adminToken,
        body: {
          syncMode: 'DATE_RANGE',
          dateFrom: '2026-04-01',
          dateTo: '2026-04-30',
          impactAcknowledged: true,
          confirmPassword: 'Admin@SamAtt2026',
        },
      });
      assert.equal(partialRes.status, 200);
      assert.equal(partialRes.data.status, 'PARTIAL_SUCCESS');
      assert.equal(partialRes.data.attendanceProcessingSummary.status, 'PARTIAL_SUCCESS');
      assert.ok(partialRes.data.attendanceProcessingSummary.batchesFailed >= 1);

      // 17c. Total attendance failure -> MUST return FAILED (never SUCCESS)
      setScannerProcessingFailureHookForTests({
        mode: 'ATTENDANCE_TOTAL_FAILURE',
        errorMessage: 'Simulated total failure in attendance stage',
      });
      const totalFailRes = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: adminToken,
        body: {
          syncMode: 'DATE_RANGE',
          dateFrom: '2026-04-01',
          dateTo: '2026-04-05',
          impactAcknowledged: true,
          confirmPassword: 'Admin@SamAtt2026',
        },
      });
      assert.equal(totalFailRes.status, 200);
      assert.equal(totalFailRes.data.status, 'FAILED', 'Total attendance failure must NEVER report SUCCESS');
      assert.equal(totalFailRes.data.attendanceProcessingSummary.status, 'FAILED');
    } finally {
      setScannerProcessingFailureHookForTests(null);
      setScannerExeTestDouble(null);
    }
  });

  test('HF11-18: Scanner lock concurrency (409 SYNC_ALREADY_RUNNING) & Simplified 3-Mode UI contract', async () => {
    try {
      setScannerSyncLockForTests(true);
      const conflictRes = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: staffToken,
        body: { syncMode: 'TODAY' },
      });
      assert.equal(conflictRes.status, 409);
      assert.equal(conflictRes.data.error, 'SYNC_ALREADY_RUNNING');
    } finally {
      setScannerSyncLockForTests(false);
    }

    // Verify GET /scanners policy advertises 3 UI modes and no 90-day limit
    const scAdmin = await apiCall('/api/Sam_Att/scanners', { token: adminToken });
    assert.equal(scAdmin.status, 200);
    assert.deepEqual(scAdmin.data.syncRangeCapabilities.supportedUiModes, [
      'TODAY',
      'DATE_RANGE',
      'ALL_RECORDS',
    ]);
    assert.equal(scAdmin.data.syncRangeCapabilities.has90DayLimit, false);
    assert.equal(scAdmin.data.roleSyncPolicy.canDateRangeImport, true);
    assert.equal(scAdmin.data.roleSyncPolicy.canAllRecordsImport, true);

    const scStaff = await apiCall('/api/Sam_Att/scanners', { token: staffToken });
    assert.equal(scStaff.status, 200);
    assert.equal(scStaff.data.roleSyncPolicy.canDateRangeImport, true);
    assert.equal(scStaff.data.roleSyncPolicy.canAllRecordsImport, false);
    assert.equal(scStaff.data.roleSyncPolicy.requiresHistoricalConfirmationForHr, true);

    // Verify RawScansView.tsx strictly exposes ONLY the 3 simplified modes (TODAY, DATE_RANGE, ALL_RECORDS)
    const rawScansViewSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'frontend/src/pages/RawScansView.tsx'),
      'utf8'
    );
    assert.match(rawScansViewSrc, /type ScannerSyncMode = 'TODAY' \| 'DATE_RANGE' \| 'ALL_RECORDS'/);
    assert.equal(rawScansViewSrc.includes("key: 'THIS_MONTH'"), false);
    assert.equal(rawScansViewSrc.includes("key: 'PREVIOUS_MONTH'"), false);
    assert.equal(rawScansViewSrc.includes("key: 'MONTHLY'"), false);
    assert.equal(rawScansViewSrc.includes("key: 'FULL_HISTORICAL'"), false);
    assert.equal(rawScansViewSrc.includes('spanDays > maxSyncRangeDays'), false);
  });
});
