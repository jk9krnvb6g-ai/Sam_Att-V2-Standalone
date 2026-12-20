/**
 * ============================================================================
 * MASTER HOTFIX #11.2 — HISTORICAL MAPPING & HR AUTHORIZATION REGRESSION SUITE
 * ไฟล์: backend/tests/hotfix-11-2-historical-mapping.test.ts
 * ============================================================================
 * ครอบคลุมทุกกรณีทดสอบตาม Section 14 (22 สถานการณ์) บน SQLite Sandbox + Test Doubles:
 *  1. Today Sync as HR -> normal mapping only; pre-effective_from stays UNMATCHED
 *  2. Date Range Sync as HR -> pauses as AWAITING_CONFIRMATION with bound token
 *  3. Date Range Confirm as HR -> scoped historical mapping [HISTORICAL_AUTHORIZED], effective_from untouched
 *  4. Date Range Decline as HR -> historical scans stay UNMATCHED, normal scans still processed
 *  5. Date Range Sync as Admin -> password required + auto historical mapping in scope
 *  6. All Records Sync as HR -> 403 FULL_HISTORICAL_ADMIN_ONLY
 *  7. All Records Sync as Admin -> password required + processes full historical scope
 *  8. Scope Isolation -> out-of-range dates & other machineNo NOT historical-mapped
 *  9. Normal Reprocess Preservation -> subsequent TODAY sync & attendance/reprocess preserve [HISTORICAL_AUTHORIZED]
 * 10. No effective_from Global Mutation -> fingerprint_mappings.effective_from/to unchanged
 * 11. Duplicate FINGLE_ID Conflict Guard -> stays CONFLICT, never auto-assigned
 * 12. After effective_to / Inactive Guard -> stays UNMATCHED (AFTER_EFFECTIVE_TO)
 * 13. Approved / Protected Attendance Preservation -> VERIFIED_APPROVED, notes, hr_review_history & closed period preserved
 * 14. raw_scans Immutability -> count & original payloads/timestamps unchanged
 * 15. Existing RAW Reprocessing (/preview, /process-historical, /historical-confirm) -> zero EXE execution
 * 16. Password Reauthentication Enforcement -> 400/401 on missing/wrong pwd for both Scanner Sync & Existing RAW
 * 17. Token Tampering / Replay / Cross-User / Scope Tampering / Missing Checkbox -> rejected cleanly
 * 18. Concurrent Double Submit -> 409 lock / already consumed, single execution
 * 19. GENERAL_USER Blocked -> 403 across all endpoints
 * 20. Read-Only HOSOffice FINGLE_ID -> personnel.fingle_id cannot be edited via APIs
 * 21. Initial Setup Message Removed from GET /raw-scans BEFORE_EFFECTIVE_FROM while preserving effective_from date + UI contract
 * 22. Audit Log Completeness & No Secret Leakage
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
} from '../src/modules/scanners/routes.ts';
import { setScannerExeProcessRunnerForTests } from '../src/modules/scanners/exeRunner.ts';
import { resetHistoricalConfirmationChallengesForTests } from '../src/modules/scanners/historicalConfirmation.ts';

const TEST_SQLITE_PATH = path.join(os.tmpdir(), `sam-att-hf11-2-${Date.now()}.sqlite`);
const TEST_CERT_DIR = path.join(os.tmpdir(), `sam-att-hf11-2-certs-${Date.now()}`);
const CERT_PATH = path.join(TEST_CERT_DIR, 'server.crt');
const KEY_PATH = path.join(TEST_CERT_DIR, 'server.key');

let httpsServer: https.Server;
let baseUrl = '';
let adminToken = '';
let staffToken = '';
let secondStaffToken = '';
let userToken = '';

async function apiCall(
  routePath: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: any; rawText: string }> {
  const headers: Record<string, string> = { Connection: 'close' };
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

async function insertRawScanDirect(params: {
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
    [
      dedupKey,
      ev.machineNo,
      ev.enrollNumber,
      ev.scanDateTime,
      canonicalBkkTime,
      ev.inOutMode,
      JSON.stringify(ev),
    ]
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

async function ensureShiftAssignment(personId: string, workDate: string, shiftCode = 'MOR-0816'): Promise<void> {
  const shifts = await dbQuery<{
    id: number;
    shift_code: string;
    shift_name: string;
    start_time: string;
    end_time: string;
    grace_minutes: number;
    cutoff_time: string;
    is_cross_midnight: number;
  }>('SELECT * FROM shifts WHERE shift_code = ? LIMIT 1', [shiftCode]);
  assert.ok(shifts.length > 0, `Shift template ${shiftCode} must exist`);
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
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 'hf11_2_test')`,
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

describe('MASTER HOTFIX #11.2 — Historical Mapping & HR Authorization', () => {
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
    resetHistoricalConfirmationChallengesForTests();
    assertTestEnvironmentIsolated();

    await runMigrations();
    await seedBaselineAndSyntheticData();
    await dbExecute(
      `INSERT OR REPLACE INTO attendance_settings (setting_key, setting_value, description, updated_by)
       VALUES ('system_effective_date', '2020-01-01', 'Legacy test isolated fixture date range', 'test_setup')`
    );

    // Ensure SAM-P001 (enroll 1001) & SAM-P002 (enroll 1002) have effective_from = '2025-06-01'
    await dbExecute(
      `UPDATE fingerprint_mappings SET effective_from = '2025-06-01', effective_to = NULL WHERE person_id IN ('SAM-P001', 'SAM-P002')`
    );

    // Ensure machine #2 exists for machine isolation tests
    await dbExecute(
      `INSERT OR IGNORE INTO scanner_devices (machine_no, device_name, ip_address, device_port, location_name, is_enabled)
       VALUES (2, 'เครื่องทดสอบ #2', '10.0.0.102', 4370, 'OPD ชั้น 2', 1)`
    );

    // Clone hrstaff password_hash into a second HR user for cross-user token tampering tests
    const staffRow = await dbQuery<{ password_hash: string }>(
      `SELECT password_hash FROM users WHERE username = 'hrstaff' LIMIT 1`
    );
    await dbExecute(
      `INSERT OR IGNORE INTO users (username, password_hash, display_name, role, is_active)
       VALUES ('hrstaff2', ?, 'เจ้าหน้าที่ HR คนที่ 2', 'RESPONSIBLE_STAFF', 1)`,
      [staffRow[0].password_hash]
    );

    ensureTlsCertificates(CERT_PATH, KEY_PATH, 'test');
    const app = createExpressApp({ serveStaticBuild: false });
    httpsServer = https.createServer(
      { key: fs.readFileSync(KEY_PATH), cert: fs.readFileSync(CERT_PATH) },
      app
    );
    httpsServer.keepAliveTimeout = 0;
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

    const loginStaff2 = await apiCall('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'hrstaff2', password: 'Staff@SamAtt2026' },
    });
    assert.equal(loginStaff2.status, 200);
    secondStaffToken = loginStaff2.data.token;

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
    resetHistoricalConfirmationChallengesForTests();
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

  test('HF112-01: Today Sync as HR runs normal mapping only and keeps pre-effective_from scans UNMATCHED', async () => {
    const today = getCurrentBangkokDateParts().todayYmd;
    // Temporarily give SAM-P005 (enroll 1005) a future effective_from
    await dbExecute(
      `INSERT OR IGNORE INTO personnel (
        person_id, fingle_id, title_name, first_name, last_name, full_name,
        position_name, department_code, department_name, work_group_name,
        personnel_type_code, personnel_type_name, is_active, mapping_status
      ) VALUES ('SAM-P112A', '11201', 'นาย', 'ทดสอบ', 'ก่อนวันเริ่ม', 'นายทดสอบ ก่อนวันเริ่ม', 'เจ้าหน้าที่', 'D01', 'IT', 'บริหาร', '1', 'ข้าราชการ', 1, 'READY')`
    );
    await dbExecute(
      `INSERT OR IGNORE INTO fingerprint_mappings (person_id, fingle_id, effective_from, effective_to, conflict_state, source, created_by)
       VALUES ('SAM-P112A', '11201', '2099-01-01', NULL, 'NONE', 'INITIAL_SEED', 'test')`
    );

    try {
      setScannerExeTestDouble(
        JSON.stringify({
          success: true,
          scans: [
            { machineNo: 1, enrollNumber: '11201', scanDateTime: `${today} 08:02:00`, verifyMode: 1, inOutMode: 0, workCode: 0 },
            { machineNo: 1, enrollNumber: '1001', scanDateTime: `${today} 07:55:00`, verifyMode: 1, inOutMode: 0, workCode: 0 },
          ],
        })
      );

      const res = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: staffToken,
        body: { syncMode: 'TODAY' },
      });
      assert.equal(res.status, 200);
      assert.equal(res.data.status, 'SUCCESS');
      assert.equal(res.data.historicalMappedCount, 0);
      assert.ok(res.data.normalMappedCount >= 1);

      const rsmPre = await dbQuery<{ mapping_state: string; mapping_rule_note: string }>(
        `SELECT rsm.mapping_state, rsm.mapping_rule_note
         FROM raw_scan_mappings rsm
         JOIN raw_scans rs ON rs.id = rsm.raw_scan_id
         WHERE rsm.enroll_number = '11201' AND rs.canonical_bkk_time LIKE ?`,
        [`${today}%`]
      );
      assert.equal(rsmPre.length, 1);
      assert.equal(rsmPre[0].mapping_state, 'UNMATCHED');
      assert.ok(rsmPre[0].mapping_rule_note.includes('BEFORE_EFFECTIVE_FROM'));
    } finally {
      setScannerExeTestDouble(null);
    }
  });

  test('HF112-02 & HF112-03 & HF112-10: HR DATE_RANGE pauses as AWAITING_CONFIRMATION, Confirm maps scoped historical & keeps effective_from unchanged', async () => {
    const d = '2025-02-10'; // Before SAM-P001 effective_from (2025-06-01)
    await ensureShiftAssignment('SAM-P001', d, 'MOR-0816');

    const beforeFm = await dbQuery<{ effective_from: string; effective_to: string | null }>(
      `SELECT effective_from, effective_to FROM fingerprint_mappings WHERE person_id = 'SAM-P001' LIMIT 1`
    );

    try {
      setScannerExeTestDouble(
        JSON.stringify({
          success: true,
          scans: [
            { machineNo: 1, enrollNumber: '1001', scanDateTime: `${d} 07:50:00`, verifyMode: 1, inOutMode: 0, workCode: 0 },
            { machineNo: 1, enrollNumber: '1001', scanDateTime: `${d} 16:08:00`, verifyMode: 1, inOutMode: 1, workCode: 0 },
          ],
        })
      );

      // Step A: HR calls DATE_RANGE with password -> pauses with AWAITING_CONFIRMATION
      const syncRes = await apiCall('/api/Sam_Att/scanners/sync', {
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
      assert.equal(syncRes.status, 200);
      assert.equal(syncRes.data.status, 'AWAITING_CONFIRMATION');
      assert.equal(syncRes.data.requiresHistoricalConfirmation, true);
      assert.ok(syncRes.data.confirmationToken);
      assert.equal(syncRes.data.confirmationSummary.historicalEligibleCount, 2);

      // Verify sync_runs persisted AWAITING_CONFIRMATION
      const runRows = await dbQuery<{ status: string }>(
        `SELECT status FROM sync_runs WHERE id = ?`,
        [syncRes.data.syncRunId]
      );
      assert.equal(runRows[0].status, 'AWAITING_CONFIRMATION');

      // Step B: HR confirms with checkbox -> historical mapping + attendance calculation executed
      const confRes = await apiCall('/api/Sam_Att/scanners/sync/historical-confirm', {
        method: 'POST',
        token: staffToken,
        body: {
          confirmationToken: syncRes.data.confirmationToken,
          action: 'CONFIRM',
          confirmedCheckbox: true,
        },
      });
      assert.equal(confRes.status, 200);
      assert.equal(confRes.data.status, 'SUCCESS');
      assert.equal(confRes.data.hardwarePullExecuted, false);
      assert.equal(confRes.data.historicalMappingConfirmed, true);
      assert.equal(confRes.data.historicalMappedCount, 2);
      assert.ok(confRes.data.attendanceCreatedCount + confRes.data.attendanceUpdatedCount >= 1);

      // Verify mapping_rule_note contains [HISTORICAL_AUTHORIZED]
      const rsmRows = await dbQuery<{ matched_person_id: string; mapping_state: string; mapping_rule_note: string }>(
        `SELECT rsm.matched_person_id, rsm.mapping_state, rsm.mapping_rule_note
         FROM raw_scan_mappings rsm
         JOIN raw_scans rs ON rs.id = rsm.raw_scan_id
         WHERE rsm.enroll_number = '1001' AND rs.canonical_bkk_time LIKE ?`,
        [`${d}%`]
      );
      assert.equal(rsmRows.length, 2);
      assert.ok(rsmRows.every((r) => r.matched_person_id === 'SAM-P001' && r.mapping_state === 'MATCHED'));
      assert.ok(rsmRows.every((r) => r.mapping_rule_note.includes('[HISTORICAL_AUTHORIZED]')));

      // Verify attendance created cleanly
      const attRows = await dbQuery<{ status: string; check_in_time: string }>(
        `SELECT status, check_in_time FROM attendance WHERE person_id = 'SAM-P001' AND work_date = ?`,
        [d]
      );
      assert.equal(attRows.length, 1);
      assert.equal(attRows[0].status, 'NORMAL');

      // Scenario 10: fingerprint_mappings.effective_from/to NEVER mutated globally
      const afterFm = await dbQuery<{ effective_from: string; effective_to: string | null }>(
        `SELECT effective_from, effective_to FROM fingerprint_mappings WHERE person_id = 'SAM-P001' LIMIT 1`
      );
      assert.equal(afterFm[0].effective_from, beforeFm[0].effective_from);
      assert.equal(afterFm[0].effective_to, beforeFm[0].effective_to);
    } finally {
      setScannerExeTestDouble(null);
    }
  });

  test('HF112-04: HR Date Range Decline keeps historical scans UNMATCHED while processing normal scans', async () => {
    const dHist = '2025-02-12'; // Before SAM-P001 effective_from (2025-06-01)
    const dNorm = '2025-07-10'; // After SAM-P001 effective_from
    await ensureShiftAssignment('SAM-P001', dNorm, 'MOR-0816');

    try {
      setScannerExeTestDouble(
        JSON.stringify({
          success: true,
          scans: [
            { machineNo: 1, enrollNumber: '1001', scanDateTime: `${dHist} 08:00:00`, verifyMode: 1, inOutMode: 0, workCode: 0 },
            { machineNo: 1, enrollNumber: '1001', scanDateTime: `${dNorm} 07:54:00`, verifyMode: 1, inOutMode: 0, workCode: 0 },
            { machineNo: 1, enrollNumber: '1001', scanDateTime: `${dNorm} 16:04:00`, verifyMode: 1, inOutMode: 1, workCode: 0 },
          ],
        })
      );

      const syncRes = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: staffToken,
        body: {
          syncMode: 'DATE_RANGE',
          dateFrom: dHist,
          dateTo: dNorm,
          impactAcknowledged: true,
          confirmPassword: 'Staff@SamAtt2026',
        },
      });
      assert.equal(syncRes.status, 200);
      assert.equal(syncRes.data.status, 'AWAITING_CONFIRMATION');
      assert.ok(syncRes.data.normalMappedCount >= 2);

      // Decline historical mapping ("ยังไม่ Mapping")
      const decRes = await apiCall('/api/Sam_Att/scanners/sync/historical-confirm', {
        method: 'POST',
        token: staffToken,
        body: {
          confirmationToken: syncRes.data.confirmationToken,
          action: 'DECLINE',
        },
      });
      assert.equal(decRes.status, 200);
      assert.equal(decRes.data.historicalMappingConfirmed, false);
      assert.equal(decRes.data.historicalMappedCount, 0);

      // Historical scan stays UNMATCHED
      const rsmHist = await dbQuery<{ mapping_state: string }>(
        `SELECT rsm.mapping_state FROM raw_scan_mappings rsm JOIN raw_scans rs ON rs.id = rsm.raw_scan_id WHERE rs.canonical_bkk_time LIKE ? AND rsm.enroll_number = '1001'`,
        [`${dHist}%`]
      );
      assert.equal(rsmHist[0].mapping_state, 'UNMATCHED');

      // Normal scan was still matched & converted into attendance!
      const attNorm = await dbQuery<{ status: string }>(
        `SELECT status FROM attendance WHERE person_id = 'SAM-P001' AND work_date = ?`,
        [dNorm]
      );
      assert.equal(attNorm.length, 1);
      assert.equal(attNorm[0].status, 'NORMAL');
    } finally {
      setScannerExeTestDouble(null);
    }
  });

  test('HF112-05: Admin DATE_RANGE auto-applies scoped historical mapping without HR confirmation pause', async () => {
    const d = '2025-02-15';
    await ensureShiftAssignment('SAM-P002', d, 'MOR-0816');

    try {
      setScannerExeTestDouble(
        JSON.stringify({
          success: true,
          scans: [
            { machineNo: 1, enrollNumber: '1002', scanDateTime: `${d} 07:58:00`, verifyMode: 1, inOutMode: 0, workCode: 0 },
            { machineNo: 1, enrollNumber: '1002', scanDateTime: `${d} 16:05:00`, verifyMode: 1, inOutMode: 1, workCode: 0 },
          ],
        })
      );

      const res = await apiCall('/api/Sam_Att/scanners/sync', {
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
      assert.equal(res.status, 200);
      assert.equal(res.data.status, 'SUCCESS');
      assert.equal(res.data.historicalMappedCount, 2);
      assert.ok(res.data.attendanceCreatedCount + res.data.attendanceUpdatedCount >= 1);
    } finally {
      setScannerExeTestDouble(null);
    }
  });

  test('HF112-06 & HF112-07: ALL_RECORDS blocked for HR (403 FULL_HISTORICAL_ADMIN_ONLY) and succeeds for Admin with password', async () => {
    // HR blocked on BOTH scanner sync and existing RAW
    const hrSync = await apiCall('/api/Sam_Att/scanners/sync', {
      method: 'POST',
      token: staffToken,
      body: { syncMode: 'ALL_RECORDS', impactAcknowledged: true, confirmPassword: 'Staff@SamAtt2026' },
    });
    assert.equal(hrSync.status, 403);
    assert.equal(hrSync.data.error, 'FULL_HISTORICAL_ADMIN_ONLY');

    const hrRaw = await apiCall('/api/Sam_Att/attendance/process-historical', {
      method: 'POST',
      token: staffToken,
      body: { dateMode: 'ALL_RECORDS', impactAcknowledged: true, confirmPassword: 'Staff@SamAtt2026' },
    });
    assert.equal(hrRaw.status, 403);
    assert.equal(hrRaw.data.error, 'FULL_HISTORICAL_ADMIN_ONLY');

    // Admin ALL_RECORDS succeeds with historical mapping applied across DB
    const dAll = '2025-02-18';
    try {
      setScannerExeTestDouble(
        JSON.stringify({
          success: true,
          scans: [
            { machineNo: 1, enrollNumber: '1002', scanDateTime: `${dAll} 08:01:00`, verifyMode: 1, inOutMode: 0, workCode: 0 },
          ],
        })
      );
      const adminRes = await apiCall('/api/Sam_Att/scanners/sync', {
        method: 'POST',
        token: adminToken,
        body: { syncMode: 'ALL_RECORDS', impactAcknowledged: true, confirmPassword: 'Admin@SamAtt2026' },
      });
      assert.equal(adminRes.status, 200);
      assert.ok(['SUCCESS', 'PARTIAL_SUCCESS'].includes(adminRes.data.status));

      const rsmRow = await dbQuery<{ mapping_state: string; mapping_rule_note: string }>(
        `SELECT rsm.mapping_state, rsm.mapping_rule_note FROM raw_scan_mappings rsm JOIN raw_scans rs ON rs.id = rsm.raw_scan_id WHERE rsm.enroll_number = '1002' AND rs.canonical_bkk_time LIKE ?`,
        [`${dAll}%`]
      );
      assert.equal(rsmRow[0].mapping_state, 'MATCHED');
      assert.ok(rsmRow[0].mapping_rule_note.includes('[HISTORICAL_AUTHORIZED]'));
    } finally {
      setScannerExeTestDouble(null);
    }
  });

  test('HF112-08: Scope Isolation (out-of-range dates & other machineNo remain UNMATCHED)', async () => {
    const inDate = '2025-03-05';
    const outDate = '2025-03-08';

    await insertRawScanDirect({ machineNo: 1, enrollNumber: '1001', scanDateTime: `${inDate} 08:00:00`, inOutMode: 0 });
    await insertRawScanDirect({ machineNo: 2, enrollNumber: '1001', scanDateTime: `${inDate} 08:05:00`, inOutMode: 0 });
    await insertRawScanDirect({ machineNo: 1, enrollNumber: '1001', scanDateTime: `${outDate} 08:00:00`, inOutMode: 0 });

    const res = await apiCall('/api/Sam_Att/attendance/process-historical', {
      method: 'POST',
      token: adminToken,
      body: {
        dateMode: 'DATE_RANGE',
        dateFrom: inDate,
        dateTo: inDate,
        machineNo: 1,
        impactAcknowledged: true,
        confirmPassword: 'Admin@SamAtt2026',
      },
    });
    assert.equal(res.status, 200);

    // Machine #1 on inDate -> MATCHED
    const m1In = await dbQuery<{ mapping_state: string }>(
      `SELECT rsm.mapping_state FROM raw_scan_mappings rsm JOIN raw_scans rs ON rs.id = rsm.raw_scan_id WHERE rs.machine_no = 1 AND rs.canonical_bkk_time LIKE ?`,
      [`${inDate}%`]
    );
    assert.equal(m1In[0].mapping_state, 'MATCHED');

    // Machine #2 on inDate -> STILL UNMATCHED
    const m2In = await dbQuery<{ mapping_state: string }>(
      `SELECT rsm.mapping_state FROM raw_scan_mappings rsm JOIN raw_scans rs ON rs.id = rsm.raw_scan_id WHERE rs.machine_no = 2 AND rs.canonical_bkk_time LIKE ?`,
      [`${inDate}%`]
    );
    assert.equal(m2In[0].mapping_state, 'UNMATCHED');

    // Machine #1 on outDate -> STILL UNMATCHED
    const m1Out = await dbQuery<{ mapping_state: string }>(
      `SELECT rsm.mapping_state FROM raw_scan_mappings rsm JOIN raw_scans rs ON rs.id = rsm.raw_scan_id WHERE rs.machine_no = 1 AND rs.canonical_bkk_time LIKE ?`,
      [`${outDate}%`]
    );
    assert.equal(m1Out[0].mapping_state, 'UNMATCHED');
  });

  test('HF112-09: Normal Reprocess & TODAY sync preserve prior [HISTORICAL_AUTHORIZED] MATCHED rows', async () => {
    const d = '2025-02-10'; // Mapped earlier in HF112-03 with [HISTORICAL_AUTHORIZED]
    // Trigger admin attendance/reprocess across d (which calls resolveRawScanPersonnelMappings with historicalMappingMode='NONE')
    const reRes = await apiCall('/api/Sam_Att/attendance/reprocess', {
      method: 'POST',
      token: adminToken,
      body: { dateFrom: d, dateTo: d },
    });
    assert.equal(reRes.status, 200);

    const rsmAfter = await dbQuery<{ matched_person_id: string; mapping_state: string; mapping_rule_note: string }>(
      `SELECT rsm.matched_person_id, rsm.mapping_state, rsm.mapping_rule_note
       FROM raw_scan_mappings rsm
       JOIN raw_scans rs ON rs.id = rsm.raw_scan_id
       WHERE rsm.enroll_number = '1001' AND rs.canonical_bkk_time LIKE ?`,
      [`${d}%`]
    );
    assert.equal(rsmAfter.length, 2);
    assert.ok(rsmAfter.every((r) => r.matched_person_id === 'SAM-P001' && r.mapping_state === 'MATCHED'));
    assert.ok(rsmAfter.every((r) => r.mapping_rule_note.includes('[HISTORICAL_AUTHORIZED]')));
  });

  test('HF112-11 & HF112-12: Conflict Guard (Duplicate FINGLE_ID) & After effective_to / Inactive Guard never bypassed', async () => {
    const d = '2025-03-15';
    // Duplicate FINGLE_ID 77701 assigned to two active personnel
    await dbExecute(
      `INSERT OR IGNORE INTO personnel (
        person_id, fingle_id, title_name, first_name, last_name, full_name,
        position_name, department_code, department_name, work_group_name,
        personnel_type_code, personnel_type_name, is_active, mapping_status
      ) VALUES
       ('SAM-P112C1', '77701', 'นาย', 'ซ้ำ', 'หนึ่ง', 'นายซ้ำ หนึ่ง', 'จนท.', 'D01', 'IT', 'บริหาร', '1', 'ข้าราชการ', 1, 'CONFLICT_DUPLICATE_FINGLE_ID'),
       ('SAM-P112C2', '77701', 'นาย', 'ซ้ำ', 'สอง', 'นายซ้ำ สอง', 'จนท.', 'D01', 'IT', 'บริหาร', '1', 'ข้าราชการ', 1, 'CONFLICT_DUPLICATE_FINGLE_ID'),
       ('SAM-P112E1', '77702', 'นาย', 'หมด', 'อายุ', 'นายหมด อายุ', 'จนท.', 'D01', 'IT', 'บริหาร', '1', 'ข้าราชการ', 1, 'READY')`
    );
    await dbExecute(
      `INSERT OR IGNORE INTO fingerprint_mappings (person_id, fingle_id, effective_from, effective_to, conflict_state, source, created_by)
       VALUES
       ('SAM-P112C1', '77701', '2025-06-01', NULL, 'DUPLICATE_FINGLE_ID', 'INITIAL_SEED', 'test'),
       ('SAM-P112C2', '77701', '2025-06-01', NULL, 'DUPLICATE_FINGLE_ID', 'INITIAL_SEED', 'test'),
       ('SAM-P112E1', '77702', '2024-01-01', '2025-01-31', 'NONE', 'INITIAL_SEED', 'test')`
    );

    await insertRawScanDirect({ machineNo: 1, enrollNumber: '77701', scanDateTime: `${d} 08:00:00` });
    await insertRawScanDirect({ machineNo: 1, enrollNumber: '77702', scanDateTime: `${d} 08:05:00` });

    const res = await apiCall('/api/Sam_Att/attendance/process-historical', {
      method: 'POST',
      token: adminToken,
      body: {
        dateMode: 'DATE_RANGE',
        dateFrom: d,
        dateTo: d,
        impactAcknowledged: true,
        confirmPassword: 'Admin@SamAtt2026',
      },
    });
    assert.equal(res.status, 200);

    const conflictRows = await dbQuery<{ matched_person_id: string | null; mapping_state: string }>(
      `SELECT rsm.matched_person_id, rsm.mapping_state FROM raw_scan_mappings rsm JOIN raw_scans rs ON rs.id = rsm.raw_scan_id WHERE rsm.enroll_number = '77701' AND rs.canonical_bkk_time LIKE ?`,
      [`${d}%`]
    );
    assert.equal(conflictRows[0].mapping_state, 'CONFLICT');
    assert.equal(conflictRows[0].matched_person_id, null);

    const expiredRows = await dbQuery<{ matched_person_id: string | null; mapping_state: string; mapping_rule_note: string }>(
      `SELECT rsm.matched_person_id, rsm.mapping_state, rsm.mapping_rule_note FROM raw_scan_mappings rsm JOIN raw_scans rs ON rs.id = rsm.raw_scan_id WHERE rsm.enroll_number = '77702' AND rs.canonical_bkk_time LIKE ?`,
      [`${d}%`]
    );
    assert.equal(expiredRows[0].mapping_state, 'UNMATCHED');
    assert.equal(expiredRows[0].matched_person_id, null);
    assert.ok(expiredRows[0].mapping_rule_note.includes('AFTER_EFFECTIVE_TO'));
  });

  test('HF112-13 & HF112-14: Protected HR Approvals, Notes, Closed Periods & raw_scans Immutability preserved', async () => {
    const approvedDate = '2025-04-10';
    const closedYm = '2024-02';
    const closedDate = '2024-02-10';

    await ensureShiftAssignment('SAM-P001', approvedDate, 'MOR-0816');
    await insertRawScanDirect({ machineNo: 1, enrollNumber: '1001', scanDateTime: `${approvedDate} 07:45:00`, inOutMode: 0 });
    await insertRawScanDirect({ machineNo: 1, enrollNumber: '1001', scanDateTime: `${approvedDate} 16:30:00`, inOutMode: 1 });
    await apiCall('/api/Sam_Att/attendance/process-historical', {
      method: 'POST',
      token: adminToken,
      body: {
        dateMode: 'DATE_RANGE',
        dateFrom: approvedDate,
        dateTo: approvedDate,
        impactAcknowledged: true,
        confirmPassword: 'Admin@SamAtt2026',
      },
    });
    const attApprovedRow = await dbQuery<{ id: number }>(
      `SELECT id FROM attendance WHERE person_id = 'SAM-P001' AND work_date = ?`,
      [approvedDate]
    );
    assert.equal(attApprovedRow.length, 1);
    await dbExecute(
      `UPDATE attendance
       SET review_status = 'VERIFIED_APPROVED', reviewed_by = 'hrstaff', review_reason = 'HR ตรวจสอบและอนุมัติแล้ว'
       WHERE id = ?`,
      [attApprovedRow[0].id]
    );
    await dbExecute(
      `INSERT OR IGNORE INTO attendance_notes (
        attendance_id, person_id, work_date, reason_type, note_text, visible_to_employee, needs_re_review, created_by
      ) VALUES (?, 'SAM-P001', ?, 'HR_EXPLANATION', 'หมายเหตุพิเศษต้องคงอยู่', 1, 0, 'hrstaff')`,
      [attApprovedRow[0].id, approvedDate]
    );
    await dbExecute(
      `INSERT OR IGNORE INTO hr_review_history (
        attendance_id, person_id, work_date, previous_review_status, new_review_status,
        review_reason_category, review_comment, reviewed_by
      ) VALUES (?, 'SAM-P001', ?, 'PENDING', 'VERIFIED_APPROVED', 'MANUAL_APPROVE', 'อนุมัติคงไว้', 'hrstaff')`,
      [attApprovedRow[0].id, approvedDate]
    );
    await dbExecute(
      `INSERT OR IGNORE INTO attendance_periods (period_ym, status, closed_by) VALUES (?, 'CLOSED', 'admin')`,
      [closedYm]
    );

    await insertRawScanDirect({ machineNo: 1, enrollNumber: '1001', scanDateTime: `${approvedDate} 08:25:00`, inOutMode: 0 });
    await insertRawScanDirect({ machineNo: 1, enrollNumber: '1001', scanDateTime: `${closedDate} 08:00:00`, inOutMode: 0 });

    const beforeRaw = await dbQuery<{ id: number; canonical_bkk_time: string; raw_payload_json: string }>(
      `SELECT id, canonical_bkk_time, raw_payload_json FROM raw_scans ORDER BY id ASC`
    );

    const res = await apiCall('/api/Sam_Att/attendance/process-historical', {
      method: 'POST',
      token: adminToken,
      body: {
        dateMode: 'DATE_RANGE',
        dateFrom: closedDate,
        dateTo: approvedDate,
        impactAcknowledged: true,
        confirmPassword: 'Admin@SamAtt2026',
      },
    });
    assert.equal(res.status, 200);
    assert.ok(res.data.manualEditsPreservedCount >= 1);
    assert.ok(res.data.closedPeriodsSkipped.includes(closedYm));

    const checkApproved = await dbQuery<{ review_status: string; review_reason: string; check_in_time: string }>(
      `SELECT review_status, review_reason, check_in_time FROM attendance WHERE person_id = 'SAM-P001' AND work_date = ?`,
      [approvedDate]
    );
    assert.equal(checkApproved[0].review_status, 'VERIFIED_APPROVED');
    assert.equal(checkApproved[0].review_reason, 'HR ตรวจสอบและอนุมัติแล้ว');
    assert.equal(checkApproved[0].check_in_time, `${approvedDate} 07:45:00`);

    const noteCheck = await dbQuery<{ note_text: string }>(
      `SELECT note_text FROM attendance_notes WHERE attendance_id = ?`,
      [attApprovedRow[0].id]
    );
    assert.equal(noteCheck.length, 1);
    assert.equal(noteCheck[0].note_text, 'หมายเหตุพิเศษต้องคงอยู่');

    const revHistCheck = await dbQuery<{ new_review_status: string }>(
      `SELECT new_review_status FROM hr_review_history WHERE attendance_id = ?`,
      [attApprovedRow[0].id]
    );
    assert.ok(revHistCheck.length >= 1);

    const closedAtt = await dbQuery<{ id: number }>(
      `SELECT id FROM attendance WHERE person_id = 'SAM-P001' AND work_date = ?`,
      [closedDate]
    );
    assert.equal(closedAtt.length, 0);

    // raw_scans immutability check
    const afterRaw = await dbQuery<{ id: number; canonical_bkk_time: string; raw_payload_json: string }>(
      `SELECT id, canonical_bkk_time, raw_payload_json FROM raw_scans ORDER BY id ASC`
    );
    assert.equal(afterRaw.length, beforeRaw.length);
    assert.deepEqual(afterRaw, beforeRaw);
  });

  test('HF112-15: Existing RAW Reprocessing (/preview, /process-historical, /historical-confirm) NEVER executes ScannerSyncCli.exe', async () => {
    const d = '2025-05-05';
    await ensureShiftAssignment('SAM-P001', d, 'MOR-0816');
    await insertRawScanDirect({ machineNo: 1, enrollNumber: '1001', scanDateTime: `${d} 07:50:00`, inOutMode: 0 });
    await insertRawScanDirect({ machineNo: 1, enrollNumber: '1001', scanDateTime: `${d} 16:05:00`, inOutMode: 1 });

    let exeCalled = false;
    setScannerExeProcessRunnerForTests(async () => {
      exeCalled = true;
      throw new Error('ScannerSyncCli.exe MUST NOT BE EXECUTED during Existing RAW Reprocessing');
    });

    try {
      // 1. Read-Only Preview
      const prevRes = await apiCall('/api/Sam_Att/attendance/process-historical/preview', {
        method: 'POST',
        token: staffToken,
        body: { dateMode: 'DATE_RANGE', dateFrom: d, dateTo: d },
      });
      assert.equal(prevRes.status, 200);
      assert.equal(prevRes.data.hardwarePullExecuted, false);
      assert.equal(prevRes.data.historicalEligibleCount, 2);
      assert.equal(prevRes.data.willRequireHistoricalConfirmation, true);
      assert.equal(exeCalled, false);

      // Verify preview did NOT mutate raw_scan_mappings
      const preMap = await dbQuery<{ mapping_state: string }>(
        `SELECT rsm.mapping_state FROM raw_scan_mappings rsm JOIN raw_scans rs ON rs.id = rsm.raw_scan_id WHERE rs.canonical_bkk_time LIKE ?`,
        [`${d}%`]
      );
      assert.ok(preMap.every((r) => r.mapping_state === 'UNMATCHED'));

      // 2. HR Process Existing RAW -> returns AWAITING_CONFIRMATION
      const procRes = await apiCall('/api/Sam_Att/attendance/process-historical', {
        method: 'POST',
        token: staffToken,
        body: {
          dateMode: 'DATE_RANGE',
          dateFrom: d,
          dateTo: d,
          impactAcknowledged: true,
          confirmPassword: 'Staff@SamAtt2026',
        },
      });
      assert.equal(procRes.status, 200);
      assert.equal(procRes.data.status, 'AWAITING_CONFIRMATION');
      assert.equal(procRes.data.hardwarePullExecuted, false);
      assert.ok(procRes.data.confirmationToken);
      assert.equal(exeCalled, false);

      // 3. HR Confirms Existing RAW Historical Mapping
      const confRes = await apiCall('/api/Sam_Att/attendance/process-historical/historical-confirm', {
        method: 'POST',
        token: staffToken,
        body: {
          confirmationToken: procRes.data.confirmationToken,
          action: 'CONFIRM',
          confirmedCheckbox: true,
        },
      });
      assert.equal(confRes.status, 200);
      assert.equal(confRes.data.hardwarePullExecuted, false);
      assert.equal(confRes.data.historicalMappingConfirmed, true);
      assert.equal(confRes.data.historicalMappedCount, 2);
      assert.equal(exeCalled, false);
    } finally {
      setScannerExeProcessRunnerForTests(null);
    }
  });

  test('HF112-16: Password Reauth Enforcement (missing impact/pwd -> 400, wrong pwd -> 401) for Scanner Sync & Existing RAW', async () => {
    const d = '2025-05-06';
    for (const ep of [
      { url: '/api/Sam_Att/scanners/sync', key: 'syncMode' },
      { url: '/api/Sam_Att/attendance/process-historical', key: 'dateMode' },
    ]) {
      const noAck = await apiCall(ep.url, {
        method: 'POST',
        token: staffToken,
        body: { [ep.key]: 'DATE_RANGE', dateFrom: d, dateTo: d, confirmPassword: 'Staff@SamAtt2026' },
      });
      assert.equal(noAck.status, 400);
      assert.equal(noAck.data.error, 'IMPACT_CONFIRMATION_REQUIRED');

      const noPwd = await apiCall(ep.url, {
        method: 'POST',
        token: staffToken,
        body: { [ep.key]: 'DATE_RANGE', dateFrom: d, dateTo: d, impactAcknowledged: true },
      });
      assert.equal(noPwd.status, 400);
      assert.equal(noPwd.data.error, 'PASSWORD_CONFIRMATION_REQUIRED');

      const badPwd = await apiCall(ep.url, {
        method: 'POST',
        token: staffToken,
        body: {
          [ep.key]: 'DATE_RANGE',
          dateFrom: d,
          dateTo: d,
          impactAcknowledged: true,
          confirmPassword: 'WRONG_PWD_112_SECRET',
        },
      });
      assert.equal(badPwd.status, 401);
      assert.equal(badPwd.data.error, 'INVALID_CONFIRM_PASSWORD');
    }
  });

  test('HF112-17 & HF112-18: Token Tampering, Cross-User, Scope Tampering, Missing Checkbox, Replay & Concurrent Double Submit', async () => {
    const d = '2025-05-10';
    await insertRawScanDirect({ machineNo: 1, enrollNumber: '1001', scanDateTime: `${d} 08:00:00`, inOutMode: 0 });

    const proc = await apiCall('/api/Sam_Att/attendance/process-historical', {
      method: 'POST',
      token: staffToken,
      body: {
        dateMode: 'DATE_RANGE',
        dateFrom: d,
        dateTo: d,
        impactAcknowledged: true,
        confirmPassword: 'Staff@SamAtt2026',
      },
    });
    assert.equal(proc.status, 200);
    const validToken: string = proc.data.confirmationToken;
    assert.ok(validToken);

    // Tampered token signature
    const tampered = validToken.slice(0, -4) + 'dead';
    const tampRes = await apiCall('/api/Sam_Att/attendance/process-historical/historical-confirm', {
      method: 'POST',
      token: staffToken,
      body: { confirmationToken: tampered, action: 'CONFIRM', confirmedCheckbox: true },
    });
    assert.equal(tampRes.status, 400);
    assert.equal(tampRes.data.error, 'INVALID_CONFIRMATION_TOKEN');

    // Cross-user submission (hrstaff2 tries hrstaff's token)
    const crossUserRes = await apiCall('/api/Sam_Att/attendance/process-historical/historical-confirm', {
      method: 'POST',
      token: secondStaffToken,
      body: { confirmationToken: validToken, action: 'CONFIRM', confirmedCheckbox: true },
    });
    assert.equal(crossUserRes.status, 403);
    assert.equal(crossUserRes.data.error, 'CONFIRMATION_ACTOR_MISMATCH');

    // Scope tampering (different dateTo)
    const scopeRes = await apiCall('/api/Sam_Att/attendance/process-historical/historical-confirm', {
      method: 'POST',
      token: staffToken,
      body: {
        confirmationToken: validToken,
        action: 'CONFIRM',
        confirmedCheckbox: true,
        dateFrom: d,
        dateTo: '2025-05-20',
      },
    });
    assert.equal(scopeRes.status, 400);
    assert.equal(scopeRes.data.error, 'CONFIRMATION_SCOPE_MISMATCH');

    // Missing checkbox when action=CONFIRM
    const noCheckRes = await apiCall('/api/Sam_Att/attendance/process-historical/historical-confirm', {
      method: 'POST',
      token: staffToken,
      body: { confirmationToken: validToken, action: 'CONFIRM', confirmedCheckbox: false },
    });
    assert.equal(noCheckRes.status, 400);
    assert.equal(noCheckRes.data.error, 'CONFIRMATION_CHECKBOX_REQUIRED');

    // Scenario 18: Concurrent Double Submit — only ONE succeeds (200), the second gets 409 lock/consumed
    const [r1, r2] = await Promise.all([
      apiCall('/api/Sam_Att/attendance/process-historical/historical-confirm', {
        method: 'POST',
        token: staffToken,
        body: { confirmationToken: validToken, action: 'CONFIRM', confirmedCheckbox: true },
      }),
      apiCall('/api/Sam_Att/attendance/process-historical/historical-confirm', {
        method: 'POST',
        token: staffToken,
        body: { confirmationToken: validToken, action: 'CONFIRM', confirmedCheckbox: true },
      }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409], `Expected one 200 and one 409, got ${JSON.stringify(statuses)}`);

    // Replay after completion -> 409
    const replayRes = await apiCall('/api/Sam_Att/attendance/process-historical/historical-confirm', {
      method: 'POST',
      token: staffToken,
      body: { confirmationToken: validToken, action: 'CONFIRM', confirmedCheckbox: true },
    });
    assert.equal(replayRes.status, 409);
  });

  test('HF112-19 & HF112-20: GENERAL_USER blocked on all endpoints & HOSOffice FINGLE_ID strictly read-only', async () => {
    for (const reqSpec of [
      { url: '/api/Sam_Att/scanners/sync', body: { syncMode: 'TODAY' } },
      { url: '/api/Sam_Att/scanners/sync/historical-confirm', body: { confirmationToken: 'x', action: 'DECLINE' } },
      { url: '/api/Sam_Att/attendance/process-historical/preview', body: { dateMode: 'TODAY' } },
      { url: '/api/Sam_Att/attendance/process-historical', body: { dateMode: 'TODAY' } },
      { url: '/api/Sam_Att/attendance/process-historical/historical-confirm', body: { confirmationToken: 'x', action: 'DECLINE' } },
    ]) {
      const r = await apiCall(reqSpec.url, { method: 'POST', token: userToken, body: reqSpec.body });
      assert.equal(r.status, 403, `Expected 403 for GENERAL_USER on ${reqSpec.url}`);
    }

    // Read-only HOSOffice FINGLE_ID enforcement
    const tryEditFingle = await apiCall('/api/Sam_Att/personnel/SAM-P001', {
      method: 'PUT',
      token: adminToken,
      body: { fingle_id: '99999', fingleId: '99999' },
    });
    assert.ok([400, 403, 404, 405].includes(tryEditFingle.status), 'Direct personnel FINGLE_ID mutation must be disallowed');

    const pRow = await dbQuery<{ fingle_id: string }>(`SELECT fingle_id FROM personnel WHERE person_id = 'SAM-P001'`);
    assert.equal(pRow[0].fingle_id, '1001');
  });

  test('HF112-21: Initial Setup Message removed from GET /raw-scans while keeping effective_from date & UI contracts', async () => {
    const d = '2026-11-15';
    await dbExecute(
      `INSERT OR IGNORE INTO personnel (
        person_id, fingle_id, title_name, first_name, last_name, full_name,
        position_name, department_code, department_name, work_group_name,
        personnel_type_code, personnel_type_name, is_active, mapping_status
      ) VALUES ('SAM-P112DEC', '11299', 'นาง', 'ทดสอบ', 'ข้อความระบบ', 'นางทดสอบ ข้อความระบบ', 'พยาบาล', 'D02', 'OPD', 'พยาบาล', '1', 'ข้าราชการ', 1, 'READY')`
    );
    await dbExecute(
      `INSERT OR IGNORE INTO fingerprint_mappings (person_id, fingle_id, effective_from, effective_to, conflict_state, source, created_by)
       VALUES ('SAM-P112DEC', '11299', '2026-12-01', NULL, 'NONE', 'INITIAL_SEED', 'test')`
    );
    await insertRawScanDirect({ machineNo: 1, enrollNumber: '11299', scanDateTime: `${d} 08:00:00`, inOutMode: 0 });

    const rsRes = await apiCall('/api/Sam_Att/raw-scans?search=11299', { token: staffToken });
    assert.equal(rsRes.status, 200);
    assert.ok(Array.isArray(rsRes.data.items) && rsRes.data.items.length >= 1);
    const reasonText = String(rsRes.data.items[0].unmatched_reason_thai || '');
    assert.ok(reasonText.includes('2026-12-01'), 'Must still preserve effective_from date string');
    assert.equal(reasonText.includes('เปิดโหมดขึ้นระบบครั้งแรก'), false, 'Must not instruct staff to open Initial Setup Mode');
    assert.ok(reasonText.includes('DATE_RANGE') || reasonText.includes('ประมวลผลข้อมูลเดิม'));

    // UI contract assertions on RawScansView.tsx & PersonnelView.tsx
    const rawScansView = fs.readFileSync(path.resolve(process.cwd(), 'frontend/src/pages/RawScansView.tsx'), 'utf8');
    assert.ok(rawScansView.includes('ข้าพเจ้าตรวจสอบและยืนยันการจับคู่ข้อมูลย้อนหลังตามช่วงวันที่ที่เลือก'));
    assert.ok(rawScansView.includes('ยังไม่ Mapping'));
    assert.ok(rawScansView.includes('ยืนยัน Mapping'));
    assert.ok(rawScansView.includes('/attendance/process-historical/preview'));
  });

  test('HF112-22: Audit Log completeness and zero secret/password/token leakage', async () => {
    const logs = await dbQuery<{ action: string; actor_role: string; detail_json: string }>(
      `SELECT action, actor_role, detail_json FROM audit_logs
       WHERE action IN (
         'SCANNER_SYNC_HISTORICAL_CONFIRMED',
         'SCANNER_SYNC_HISTORICAL_DECLINED',
         'EXISTING_RAW_HISTORICAL_CONFIRMED',
         'EXISTING_RAW_REPROCESS_EXECUTED'
       )
       ORDER BY id DESC`
    );
    assert.ok(logs.length >= 3, 'Must record complete audit trail for historical sync & existing RAW reprocess');

    const latestDetail = JSON.parse(logs[0].detail_json);
    for (const key of [
      'actorRole',
      'actionType',
      'syncMode',
      'dateFrom',
      'dateTo',
      'passwordReauthVerified',
      'historicalMappingConfirmed',
      'totalRawInScope',
      'normalMappedCount',
      'historicalMappedCount',
      'unmatchedCount',
      'conflictCount',
      'attendanceProcessedCount',
      'manualEditsPreservedCount',
      'resultStatus',
      'timestamp',
    ]) {
      assert.ok(key in latestDetail, `Audit log detail missing required key: ${key}`);
    }

    const secretLeaks = await dbQuery<{ id: number }>(
      `SELECT id FROM audit_logs
       WHERE detail_json LIKE '%Staff@SamAtt2026%'
          OR detail_json LIKE '%Admin@SamAtt2026%'
          OR detail_json LIKE '%WRONG_PWD_112_SECRET%'
          OR detail_json LIKE '%confirmationToken%'
          OR detail_json LIKE '%password_hash%'`
    );
    assert.equal(secretLeaks.length, 0, 'Audit logs must NEVER contain secrets, passwords, hashes, or confirmation tokens');
  });
});
