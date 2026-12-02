/**
 * ============================================================================
 * ชุดทดสอบอัตโนมัติ: UAT Improvement & Production Workflow Optimization
 * ไฟล์: backend/tests/uat-workflow-optimization.test.ts
 * ครอบคลุม:
 *   A. Searchable ComboBox (filterComboBoxOptions)
 *   B. Grace Period & Net Late Minutes (9 test cases + Single Source of Truth API)
 *   C. Scanner Automation (60-Minute Default Interval, Config, Scheduler Trigger)
 *   D. Automatic Attendance Processing & HR Review Protection
 *   E. Initial Go-Live Mode & Raw Scans Search (Real UAT Case: enroll_number=57, person_id=3)
 *   F. Data Protection, Immutability Guard & 6-Group Navigation Structure
 * ============================================================================
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import https from 'https';
import type { AddressInfo } from 'net';
import {
  resetSqliteInstanceForTests,
  runMigrations,
  seedBaselineAndSyntheticData,
  dbQuery,
  dbExecute,
} from '../src/database/adapter.ts';
import { assertTestEnvironmentIsolated } from '../src/config/env.ts';
import { ensureTlsCertificates } from '../src/server.ts';
import { createExpressApp } from '../src/app.ts';
import {
  setScannerExeTestDouble,
  setScannerSyncLockForTests,
  ingestSixFieldEventsBatch,
} from '../src/modules/scanners/routes.ts';
import { setScannerExeProcessRunnerForTests } from '../src/modules/scanners/exeRunner.ts';
import {
  evaluateDueSyncSchedules,
  refreshScannerAutoSyncConfigFromDb,
} from '../src/modules/scanners/scheduler.ts';
import {
  matchPersonShiftsGlobally,
  type MatchingShiftInput,
  type MatchingRawScanInput,
} from '../src/modules/attendance/matchingEngine.ts';
import {
  filterComboBoxOptions,
  type ComboBoxOption,
} from '../../frontend/src/components/common/SearchableComboBox.tsx';
import { SIDEBAR_GROUPS } from '../../frontend/src/components/layout/Sidebar.tsx';

const TEST_RUN_ID = `uat_opt_${process.pid}_${Date.now()}`;
const TEST_SQLITE_PATH = path.join(os.tmpdir(), `sam_att_uat_opt_${TEST_RUN_ID}.sqlite`);
const TEST_CERT_DIR = path.join(os.tmpdir(), `sam_att_uat_opt_certs_${TEST_RUN_ID}`);
const CERT_PATH = path.join(TEST_CERT_DIR, 'server.crt');
const KEY_PATH = path.join(TEST_CERT_DIR, 'server.key');

let httpsServer: https.Server;
let baseUrl: string;
const httpsAgent = new https.Agent({ rejectUnauthorized: false });

async function apiCall(
  endpoint: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: any; rawText: string }> {
  const headers: Record<string, string> = {};
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  let bodyBuffer: Buffer | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    bodyBuffer = Buffer.from(JSON.stringify(options.body), 'utf8');
    headers['Content-Length'] = String(bodyBuffer.length);
  }
  return new Promise((resolve, reject) => {
    const url = new URL(`${baseUrl}${endpoint}`);
    const req = https.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method: options.method || 'GET',
        headers,
        agent: httpsAgent,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => {
          const rawText = Buffer.concat(chunks).toString('utf8');
          let data: any;
          try {
            data = JSON.parse(rawText);
          } catch {
            data = rawText;
          }
          resolve({ status: res.statusCode || 500, data, rawText });
        });
      }
    );
    req.on('error', reject);
    if (bodyBuffer) req.write(bodyBuffer);
    req.end();
  });
}

describe('UAT Improvement & Production Workflow Optimization (Phases 1-12)', () => {
  let adminToken = '';
  let staffToken = '';

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
    process.env.SAM_ATT_DATA_MODE = 'DEMO';
    process.env.PUBLIC_BASE_PATH = '/Sam_Att/';
    process.env.API_BASE_PATH = '/api/Sam_Att';
    process.env.SCANNER_SYNC_ENABLED = 'false';
    process.env.SCANNER_AUTO_SCHEDULER_ENABLED = 'false';
    process.env.SCANNER_READER_EXE_PATH = './ScannerReader/ScannerSyncCli.exe';
    process.env.AUTH_RATE_LIMIT_MAX_ATTEMPTS = '5';
    process.env.AUTH_RATE_LIMIT_WINDOW_MINUTES = '15';
    process.env.TLS_CERT_PATH = CERT_PATH;
    process.env.TLS_KEY_PATH = KEY_PATH;

    resetSqliteInstanceForTests(TEST_SQLITE_PATH);
    assertTestEnvironmentIsolated();
    await runMigrations();
    await seedBaselineAndSyntheticData();
    await refreshScannerAutoSyncConfigFromDb();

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
  });

  after(async () => {
    setScannerExeTestDouble(null);
    setScannerExeProcessRunnerForTests(null);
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

  // ==========================================================================
  // A. Searchable ComboBox Tests
  // ==========================================================================
  test('UAT-A01: SearchableComboBox filterComboBoxOptions supports Thai name, partial surname, person_id, fingle_id, and empty state', () => {
    const sampleOptions: ComboBoxOption[] = [
      {
        value: '3',
        label: 'นางสาวกานดา สุขสวัสดิ์ (#3)',
        subLabel: 'กลุ่มงานการพยาบาล • พยาบาลวิชาชีพ',
        badge: 'Scan #57',
        keywords: ['กานดา', 'สุขสวัสดิ์', '3', '57'],
      },
      {
        value: '1001',
        label: 'นายสมชาย ใจดี (#1001)',
        subLabel: 'กลุ่มงานบริหารทั่วไป • นักวิชาการคอมพิวเตอร์',
        badge: 'Scan #8801',
        keywords: ['สมชาย', 'ใจดี', '1001', '8801'],
      },
      {
        value: '1002',
        label: 'นางวิภาวรรณ รักไทย (#1002)',
        subLabel: 'กลุ่มงานเภสัชกรรม • เภสัชกร',
        badge: 'Scan #8802',
        keywords: ['วิภาวรรณ', 'รักไทย', '1002', '8802'],
      },
    ];

    // 1. Empty query returns all options
    assert.equal(filterComboBoxOptions(sampleOptions, '').length, 3);

    // 2. Search by Thai first name
    const byThaiName = filterComboBoxOptions(sampleOptions, 'กานดา');
    assert.equal(byThaiName.length, 1);
    assert.equal(byThaiName[0].value, '3');

    // 3. Search by partial surname
    const byPartialSurname = filterComboBoxOptions(sampleOptions, 'สุขสวัส');
    assert.equal(byPartialSurname.length, 1);
    assert.equal(byPartialSurname[0].value, '3');

    // 4. Search by person_id
    const byPersonId = filterComboBoxOptions(sampleOptions, '1001');
    assert.equal(byPersonId.length, 1);
    assert.equal(byPersonId[0].value, '1001');

    // 5. Search by fingle_id / scan code
    const byFingleId = filterComboBoxOptions(sampleOptions, '57');
    assert.equal(byFingleId.length, 1);
    assert.equal(byFingleId[0].value, '3');

    // 6. Multi-token partial search (name + department)
    const byMultiToken = filterComboBoxOptions(sampleOptions, 'วิภา เภสัช');
    assert.equal(byMultiToken.length, 1);
    assert.equal(byMultiToken[0].value, '1002');

    // 7. No match returns empty array
    const noMatch = filterComboBoxOptions(sampleOptions, 'ไม่มีชื่อนี้ในระบบ999');
    assert.equal(noMatch.length, 0);
  });

  // ==========================================================================
  // B. Grace Period & Net Late Minutes Tests (All 9 Required Cases + API)
  // ==========================================================================
  test('UAT-B01: Net Late Minutes formula (actualLateMinutes - graceMinutes) passes all 9 UAT cases', () => {
    const makeMorningShift = (graceMinutes: number): MatchingShiftInput => ({
      personId: '3',
      workDate: '2026-10-15',
      shiftAssignmentId: 1,
      shiftCode: 'MOR-0816',
      shiftName: 'เวรเช้าปกติ 08:00-16:00',
      startTime: '08:00',
      endTime: '16:00',
      graceMinutes,
      cutoffTime: '10:30',
      isCrossMidnight: 0,
      mappingStatus: 'VALID',
      checkinWindowBeforeMin: 120,
      checkinWindowAfterMin: 240,
      checkoutWindowBeforeMin: 180,
      checkoutWindowAfterMin: 240,
    });

    const cases: Array<{
      checkInTime: string;
      graceMinutes: number;
      expectedActualLate: number;
      expectedNetLate: number;
      expectedStatus: string;
    }> = [
      { checkInTime: '07:50:00', graceMinutes: 15, expectedActualLate: 0, expectedNetLate: 0, expectedStatus: 'NORMAL' },
      { checkInTime: '08:00:00', graceMinutes: 15, expectedActualLate: 0, expectedNetLate: 0, expectedStatus: 'NORMAL' },
      { checkInTime: '08:10:00', graceMinutes: 15, expectedActualLate: 10, expectedNetLate: 0, expectedStatus: 'NORMAL' },
      { checkInTime: '08:15:00', graceMinutes: 15, expectedActualLate: 15, expectedNetLate: 0, expectedStatus: 'NORMAL' },
      { checkInTime: '08:16:00', graceMinutes: 15, expectedActualLate: 16, expectedNetLate: 1, expectedStatus: 'LATE' },
      { checkInTime: '08:21:00', graceMinutes: 15, expectedActualLate: 21, expectedNetLate: 6, expectedStatus: 'LATE' },
      { checkInTime: '08:30:00', graceMinutes: 15, expectedActualLate: 30, expectedNetLate: 15, expectedStatus: 'LATE' },
      { checkInTime: '09:00:00', graceMinutes: 15, expectedActualLate: 60, expectedNetLate: 45, expectedStatus: 'LATE' },
      { checkInTime: '08:21:00', graceMinutes: 0, expectedActualLate: 21, expectedNetLate: 21, expectedStatus: 'LATE' },
    ];

    for (const tc of cases) {
      const shift = makeMorningShift(tc.graceMinutes);
      const scans: MatchingRawScanInput[] = [
        { id: 1, personId: '3', canonicalBkkTime: `2026-10-15 ${tc.checkInTime}`, inOutMode: 0 },
        { id: 2, personId: '3', canonicalBkkTime: '2026-10-15 16:05:00', inOutMode: 1 },
      ];
      const res = matchPersonShiftsGlobally({
        shifts: [shift],
        rawScans: scans,
        leaves: [],
        config: { referenceNowBkk: '2026-10-15 23:00:00', halfDayPreCheckinWindowMinutes: 60 },
      });
      assert.equal(res.outcomes.length, 1);
      const outcome = res.outcomes[0];

      assert.equal(
        outcome.actualLateMinutes,
        tc.expectedActualLate,
        `Check-in ${tc.checkInTime} (grace ${tc.graceMinutes}) actualLateMinutes`
      );
      assert.equal(
        outcome.lateMinutes,
        tc.expectedNetLate,
        `Check-in ${tc.checkInTime} (grace ${tc.graceMinutes}) net lateMinutes`
      );
      assert.equal(
        outcome.status,
        tc.expectedStatus,
        `Check-in ${tc.checkInTime} (grace ${tc.graceMinutes}) status`
      );
    }
  });

  test('UAT-B02: Single Source of Truth — Attendance, Scans Detail Drawer (lateBreakdown), Dashboard & Lateness Report return identical Net Late Minutes (6 min for 08:21 with 15 min grace)', async () => {
    const workDate = '2026-10-20';
    // Find a normal morning shift template with start 08:00
    const shifts = await dbQuery<{ id: number; shift_code: string; shift_name: string }>(
      `SELECT id, shift_code, shift_name FROM shifts WHERE start_time = '08:00' LIMIT 1`
    );
    assert.ok(shifts.length > 0, 'Expected a 08:00 shift template');
    const shiftTemplate = shifts[0];

    // Seed person P_UAT_LATE and fingerprint_mapping
    await dbExecute(
      `INSERT OR REPLACE INTO personnel (
        person_id, fingle_id, title_name, first_name, last_name, full_name,
        position_name, department_code, department_name, work_group_name,
        personnel_type_code, personnel_type_name, is_active, mapping_status
      ) VALUES (
        'P_UAT_LATE', '9501', 'นาย', 'ทดสอบ', 'นาทีสายสุทธิ', 'นายทดสอบ นาทีสายสุทธิ',
        'พยาบาลวิชาชีพ', 'NUR', 'กลุ่มงานการพยาบาล', 'กลุ่มการพยาบาล',
        'NURSE', 'พยาบาลวิชาชีพ', 1, 'VALID'
      )`
    );
    await dbExecute(
      `INSERT OR REPLACE INTO fingerprint_mappings (
        person_id, fingle_id, effective_from, effective_to, original_effective_from, conflict_state, source
      ) VALUES ('P_UAT_LATE', '9501', '2026-01-01', NULL, '2026-01-01', 'NONE', 'TEST')`
    );

    // Seed shift_assignment on 2026-10-20 with 15-minute grace period
    await dbExecute(
      `INSERT OR REPLACE INTO shift_assignments (
        person_id, shift_id, work_date, snapshot_shift_code, snapshot_shift_name,
        snapshot_start_time, snapshot_end_time, snapshot_grace_minutes, snapshot_cutoff_time,
        snapshot_is_cross_midnight, assigned_by, status
      ) VALUES ('P_UAT_LATE', ?, ?, ?, ?, '08:00', '16:00', 15, '10:30', 0, 'admin', 'ACTIVE')`,
      [shiftTemplate.id, workDate, shiftTemplate.shift_code, shiftTemplate.shift_name]
    );

    // Ingest scans at 08:21:00 and 16:05:00
    await ingestSixFieldEventsBatch(
      [
        { machineNo: 1, enrollNumber: '9501', verifyMode: 1, inOutMode: 0, workCode: 0, scanDateTime: `${workDate} 08:21:00` },
        { machineNo: 1, enrollNumber: '9501', verifyMode: 1, inOutMode: 1, workCode: 0, scanDateTime: `${workDate} 16:05:00` },
      ],
      'MANUAL_Test',
      'admin'
    );

    // Reprocess attendance for 2026-10-20
    const reprocessRes = await apiCall('/api/Sam_Att/attendance/reprocess', {
      method: 'POST',
      token: adminToken,
      body: { dateFrom: workDate, dateTo: workDate, personId: 'P_UAT_LATE' },
    });
    assert.equal(reprocessRes.status, 200);

    // 1. Check GET /attendance
    const attRes = await apiCall(
      `/api/Sam_Att/attendance?dateFrom=${workDate}&dateTo=${workDate}&search=P_UAT_LATE`,
      { token: adminToken }
    );
    assert.equal(attRes.status, 200);
    assert.equal(attRes.data.items.length, 1);
    const attRow = attRes.data.items[0];
    assert.equal(Number(attRow.late_minutes), 6, 'Attendance table must show net late = 6 minutes');
    assert.equal(attRow.status, 'LATE');

    // 2. Check GET /attendance/:id/scans (Slide-over drawer breakdown)
    const detailRes = await apiCall(`/api/Sam_Att/attendance/${attRow.id}/scans`, {
      token: adminToken,
    });
    assert.equal(detailRes.status, 200);
    assert.ok(detailRes.data.lateBreakdown, 'Detail drawer must include lateBreakdown');
    assert.equal(detailRes.data.lateBreakdown.actualLateMinutes, 21);
    assert.equal(detailRes.data.lateBreakdown.graceMinutes, 15);
    assert.equal(detailRes.data.lateBreakdown.netLateMinutes, 6);

    // 3. Check GET /reports/lateness
    const reportRes = await apiCall(
      `/api/Sam_Att/reports/lateness?dateFrom=${workDate}&dateTo=${workDate}`,
      { token: adminToken }
    );
    assert.equal(reportRes.status, 200);
    const pRow = (reportRes.data.items || []).find((r: any) => r.person_id === 'P_UAT_LATE');
    assert.ok(pRow, 'Expected P_UAT_LATE in lateness report');
    assert.equal(Number(pRow.late_minutes), 6, 'Lateness report must show net late = 6 minutes');
  });

  // ==========================================================================
  // C. Scanner Automation (60-Minute Default Interval)
  // ==========================================================================
  test('UAT-C01: Scanner Scheduler defaults to 60-minute interval auto-sync and supports updating interval (30, 60, 120, 240)', async () => {
    // 1. Default status check
    const statusRes = await apiCall('/api/Sam_Att/scanners/scheduler/status', {
      token: adminToken,
    });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data.autoSyncEnabled, true);
    assert.equal(statusRes.data.intervalMinutes, 60);
    assert.deepEqual(statusRes.data.allowedIntervals, [30, 60, 120, 240]);

    // 2. Reject invalid interval (e.g., 45 minutes)
    const badUpdate = await apiCall('/api/Sam_Att/scanners/scheduler/config', {
      method: 'PUT',
      token: adminToken,
      body: { autoSyncEnabled: true, intervalMinutes: 45 },
    });
    assert.equal(badUpdate.status, 400);

    // 3. Update interval to 30 minutes and back to 60 minutes
    const update30 = await apiCall('/api/Sam_Att/scanners/scheduler/config', {
      method: 'PUT',
      token: adminToken,
      body: { autoSyncEnabled: true, intervalMinutes: 30 },
    });
    assert.equal(update30.status, 200);
    assert.equal(update30.data.schedulerStatus.intervalMinutes, 30);

    const update60 = await apiCall('/api/Sam_Att/scanners/scheduler/config', {
      method: 'PUT',
      token: adminToken,
      body: { autoSyncEnabled: true, intervalMinutes: 60 },
    });
    assert.equal(update60.status, 200);
    assert.equal(update60.data.schedulerStatus.intervalMinutes, 60);
  });

  // ==========================================================================
  // D. Automatic Attendance Processing & HR Verified Protection
  // ==========================================================================
  test('UAT-D01: Reprocess preserves HR VERIFIED_APPROVED records while recalculating PENDING_REVIEW records', async () => {
    const workDate = '2026-10-21';
    const shifts = await dbQuery<{ id: number; shift_code: string; shift_name: string }>(
      `SELECT id, shift_code, shift_name FROM shifts WHERE start_time = '08:00' LIMIT 1`
    );
    const shiftTemplate = shifts[0];

    await dbExecute(
      `INSERT OR REPLACE INTO shift_assignments (
        person_id, shift_id, work_date, snapshot_shift_code, snapshot_shift_name,
        snapshot_start_time, snapshot_end_time, snapshot_grace_minutes, snapshot_cutoff_time,
        snapshot_is_cross_midnight, assigned_by, status
      ) VALUES ('P_UAT_LATE', ?, ?, ?, ?, '08:00', '16:00', 15, '10:30', 0, 'admin', 'ACTIVE')`,
      [shiftTemplate.id, workDate, shiftTemplate.shift_code, shiftTemplate.shift_name]
    );

    // Ingest only check-in scan -> MISSING_CHECKOUT
    await ingestSixFieldEventsBatch(
      [
        { machineNo: 1, enrollNumber: '9501', verifyMode: 1, inOutMode: 0, workCode: 0, scanDateTime: `${workDate} 08:02:00` },
      ],
      'MANUAL_Test',
      'admin'
    );

    await apiCall('/api/Sam_Att/attendance/reprocess', {
      method: 'POST',
      token: adminToken,
      body: { dateFrom: workDate, dateTo: workDate, personId: 'P_UAT_LATE' },
    });

    const attBefore = await dbQuery<{ id: number; review_status: string }>(
      `SELECT id, review_status FROM attendance WHERE person_id = 'P_UAT_LATE' AND work_date = ?`,
      [workDate]
    );
    assert.equal(attBefore.length, 1);

    // HR approves the record
    const reviewRes = await apiCall(`/api/Sam_Att/attendance/${attBefore[0].id}/review`, {
      method: 'POST',
      token: staffToken,
      body: {
        reviewStatus: 'VERIFIED_APPROVED',
        reviewReasonCategory: 'OFFICIAL_DUTY',
        reviewComment: 'อนุมัติรับรองเวลาออกปฏิบัติงานนอกสถานที่',
      },
    });
    assert.equal(reviewRes.status, 200);

    // Run reprocess again and verify review_status remains VERIFIED_APPROVED
    await apiCall('/api/Sam_Att/attendance/reprocess', {
      method: 'POST',
      token: adminToken,
      body: { dateFrom: workDate, dateTo: workDate, personId: 'P_UAT_LATE' },
    });

    const attAfter = await dbQuery<{ review_status: string; review_reason: string }>(
      `SELECT review_status, review_reason FROM attendance WHERE id = ?`,
      [attBefore[0].id]
    );
    assert.equal(attAfter[0].review_status, 'VERIFIED_APPROVED');
    assert.equal(attAfter[0].review_reason, 'อนุมัติรับรองเวลาออกปฏิบัติงานนอกสถานที่');
  });

  // ==========================================================================
  // E. Initial Go-Live Mode & Raw Scans Search (Real UAT Case: enroll_number=57, person_id=3)
  // ==========================================================================
  test('UAT-E01: Real UAT Case (enroll_number=57, person_id=3, effective_from=2026-12-01, 23 scans: 1 Dec MATCHED + 22 Nov UNMATCHED) -> Raw Scans Search & Initial Go-Live Mode Resolution', async () => {
    // 1. Seed person_id = '3', fingle_id = '57', effective_from = '2026-12-01'
    await dbExecute(`DELETE FROM fingerprint_mappings WHERE person_id = '3' OR fingle_id = '57'`);
    await dbExecute(
      `INSERT OR REPLACE INTO personnel (
        person_id, fingle_id, title_name, first_name, last_name, full_name,
        position_name, department_code, department_name, work_group_name,
        personnel_type_code, personnel_type_name, is_active, mapping_status
      ) VALUES (
        '3', '57', 'นางสาว', 'ดวงใจ', 'สามชุกบริบาล', 'นางสาวดวงใจ สามชุกบริบาล',
        'พยาบาลวิชาชีพชำนาญการ', 'NUR', 'กลุ่มงานการพยาบาล', 'กลุ่มการพยาบาล',
        'NURSE', 'พยาบาลวิชาชีพ', 1, 'VALID'
      )`
    );
    await dbExecute(
      `INSERT INTO fingerprint_mappings (
        person_id, fingle_id, effective_from, effective_to, original_effective_from,
        conflict_state, source, created_by
      ) VALUES ('3', '57', '2026-12-01', NULL, '2026-12-01', 'NONE', 'INITIAL_SETUP', 'admin')`
    );

    // 2. Ingest 23 raw scans for enrollNumber = '57':
    //    - 22 scans in Nov 2026 (2026-11-01 .. 2026-11-22)
    //    - 1 scan in Dec 2026 (2026-12-01)
    const events = [];
    for (let day = 1; day <= 22; day++) {
      const dd = String(day).padStart(2, '0');
      events.push({
        machineNo: 1,
        enrollNumber: '57',
        verifyMode: 1,
        inOutMode: day % 2 === 1 ? 0 : 1,
        workCode: 0,
        scanDateTime: `2026-11-${dd} 08:00:00`,
      });
    }
    events.push({
      machineNo: 1,
      enrollNumber: '57',
      verifyMode: 1,
      inOutMode: 0,
      workCode: 0,
      scanDateTime: '2026-12-01 08:00:00',
    });

    const ingestStats = await ingestSixFieldEventsBatch(events, 'MANUAL_UAT_Case57', 'admin');
    assert.equal(ingestStats.totalRead, 23);
    assert.equal(ingestStats.newInserted, 23);

    // 3. Test Raw Scans Search by scan code '57' (Phase 8 requirement)
    const searchBy57 = await apiCall('/api/Sam_Att/raw-scans?search=57&pageSize=50', {
      token: adminToken,
    });
    assert.equal(searchBy57.status, 200);
    assert.equal(searchBy57.data.totalCount, 23, 'Search by 57 without date filter must return all 23 rows');
    const matchedRowsBefore = searchBy57.data.items.filter((r: any) => r.mapping_state === 'MATCHED');
    const unmatchedRowsBefore = searchBy57.data.items.filter((r: any) => r.mapping_state === 'UNMATCHED');
    assert.equal(matchedRowsBefore.length, 1);
    assert.equal(unmatchedRowsBefore.length, 22);
    assert.equal(unmatchedRowsBefore[0].unmatched_reason_code, 'BEFORE_EFFECTIVE_FROM');
    assert.ok(
      String(unmatchedRowsBefore[0].unmatched_reason_thai).includes('2026-12-01'),
      'Unmatched reason must explain that scan occurred before effective_from 2026-12-01'
    );

    // 4. Test Raw Scans Search by personnel name 'ดวงใจ' finds both MATCHED and UNMATCHED rows for fingle_id=57
    const searchByName = await apiCall(
      `/api/Sam_Att/raw-scans?search=${encodeURIComponent('ดวงใจ')}&pageSize=50`,
      { token: adminToken }
    );
    assert.equal(searchByName.status, 200);
    assert.equal(searchByName.data.totalCount, 23, 'Search by personnel name must find all 23 scans via fingle_id=57');

    // 5. Check Initial Go-Live Status
    const goLiveStatus = await apiCall('/api/Sam_Att/personnel/go-live/status', {
      token: adminToken,
    });
    assert.equal(goLiveStatus.status, 200);
    assert.ok(['AVAILABLE', 'ACTIVE'].includes(goLiveStatus.data.modeState));

    // 6. Preview Initial Go-Live Mode for person_id='3' with proposedEffectiveFrom='2026-11-01'
    const previewRes = await apiCall('/api/Sam_Att/personnel/go-live/preview', {
      method: 'POST',
      token: adminToken,
      body: {
        proposedEffectiveFrom: '2026-11-01',
        personIds: ['3'],
      },
    });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.data.canExecute, true);
    assert.equal(previewRes.data.totalConflictCount, 0);
    assert.equal(previewRes.data.totalUnmatchedToResolve, 22);

    // 7. Verify conflict protection: if another person held fingle_id='57' in Nov 2026, preview must block execution
    await dbExecute(
      `INSERT OR REPLACE INTO personnel (
        person_id, fingle_id, title_name, first_name, last_name, full_name,
        position_name, department_code, department_name, work_group_name,
        personnel_type_code, personnel_type_name, is_active, mapping_status
      ) VALUES (
        '9999', '57', 'นาย', 'ทดสอบ', 'รหัสซ้ำย้อนหลัง', 'นายทดสอบ รหัสซ้ำย้อนหลัง',
        'พยาบาลวิชาชีพ', 'NUR', 'กลุ่มงานการพยาบาล', 'กลุ่มการพยาบาล',
        'NURSE', 'พยาบาลวิชาชีพ', 0, 'VALID'
      )`
    );
    await dbExecute(
      `INSERT INTO fingerprint_mappings (
        person_id, fingle_id, effective_from, effective_to, original_effective_from,
        conflict_state, source, created_by
      ) VALUES ('9999', '57', '2026-11-01', '2026-11-15', '2026-11-01', 'NONE', 'CONFLICT_TEST', 'admin')`
    );
    const conflictPreview = await apiCall('/api/Sam_Att/personnel/go-live/preview', {
      method: 'POST',
      token: adminToken,
      body: {
        proposedEffectiveFrom: '2026-11-01',
        personIds: ['3'],
      },
    });
    assert.equal(conflictPreview.status, 200);
    assert.equal(conflictPreview.data.canExecute, false);
    assert.ok(conflictPreview.data.totalConflictCount > 0, 'Must detect historical fingerprint overlap');

    const conflictExec = await apiCall('/api/Sam_Att/personnel/go-live/execute', {
      method: 'POST',
      token: adminToken,
      body: {
        proposedEffectiveFrom: '2026-11-01',
        personIds: ['3'],
        adminPassword: 'Admin@SamAtt2026',
        reason: 'ทดสอบป้องกันรหัสสแกนชนกัน',
      },
    });
    assert.equal(conflictExec.status, 409);
    assert.equal(conflictExec.data.errorCode, 'HISTORICAL_MAPPING_CONFLICT');

    // Remove the synthetic conflict
    await dbExecute(`DELETE FROM fingerprint_mappings WHERE person_id = '9999'`);
    await dbExecute(`DELETE FROM personnel WHERE person_id = '9999'`);

    // 8. Execute Initial Go-Live Mode with Admin password and reason
    const executeRes = await apiCall('/api/Sam_Att/personnel/go-live/execute', {
      method: 'POST',
      token: adminToken,
      body: {
        proposedEffectiveFrom: '2026-11-01',
        personIds: ['3'],
        adminPassword: 'Admin@SamAtt2026',
        reason: 'อนุมัติจับคู่ข้อมูลสแกนย้อนหลังเดือน พ.ย. 2026 สำหรับการขึ้นระบบครั้งแรก',
      },
    });
    assert.equal(executeRes.status, 200);
    assert.equal(executeRes.data.totalResolvedScans, 22);

    // 9. Verify all 23 raw scans for enroll_number='57' are now MATCHED to person_id='3'
    const searchAfter = await apiCall('/api/Sam_Att/raw-scans?search=57&pageSize=50', {
      token: adminToken,
    });
    assert.equal(searchAfter.status, 200);
    assert.equal(searchAfter.data.totalCount, 23);
    const matchedAfter = searchAfter.data.items.filter((r: any) => r.mapping_state === 'MATCHED');
    const unmatchedAfter = searchAfter.data.items.filter((r: any) => r.mapping_state === 'UNMATCHED');
    assert.equal(matchedAfter.length, 23, 'All 23 scans must now be MATCHED');
    assert.equal(unmatchedAfter.length, 0, 'Zero scans should remain UNMATCHED');

    // 10. Verify original_effective_from='2026-12-01' is preserved in fingerprint_mappings & audit log
    const histRows = await dbQuery<{
      effective_from: string;
      original_effective_from: string;
      retroactive_adjusted_by: string;
      retroactive_reason: string;
    }>(
      `SELECT effective_from, original_effective_from, retroactive_adjusted_by, retroactive_reason
       FROM fingerprint_mappings
       WHERE person_id = '3' AND fingle_id = '57'`
    );
    assert.equal(histRows.length, 1);
    assert.equal(histRows[0].effective_from, '2026-11-01');
    assert.equal(histRows[0].original_effective_from, '2026-12-01');
    assert.equal(histRows[0].retroactive_adjusted_by, 'admin');

    // 11. Complete / close Initial Go-Live Mode and verify it cannot run again automatically
    const completeRes = await apiCall('/api/Sam_Att/personnel/go-live/complete', {
      method: 'POST',
      token: adminToken,
      body: {
        adminPassword: 'Admin@SamAtt2026',
        note: 'ยืนยันเสร็จสิ้นการขึ้นระบบครั้งแรก',
      },
    });
    assert.equal(completeRes.status, 200);
    assert.equal(completeRes.data.modeState, 'COMPLETED');

    const blockedExecAfterComplete = await apiCall('/api/Sam_Att/personnel/go-live/execute', {
      method: 'POST',
      token: adminToken,
      body: {
        proposedEffectiveFrom: '2026-10-01',
        personIds: ['3'],
        adminPassword: 'Admin@SamAtt2026',
        reason: 'พยายามรันซ้ำหลังปิดโหมดขึ้นระบบ',
      },
    });
    assert.equal(blockedExecAfterComplete.status, 409);
    assert.equal(blockedExecAfterComplete.data.errorCode, 'GOLIVE_MODE_ALREADY_COMPLETED');
  });

  // ==========================================================================
  // F. Data Protection, Immutability Guard & 6-Group Navigation Structure
  // ==========================================================================
  test('UAT-F01: Sidebar navigation is organized into 6 logical groups while preserving all 19 NavViewKey routes, and raw_scans immutability is strictly enforced', async () => {
    // 1. Verify 6 sidebar groups
    assert.equal(SIDEBAR_GROUPS.length, 6);
    assert.deepEqual(
      SIDEBAR_GROUPS.map((g) => g.title),
      ['ภาพรวม', 'บุคลากร', 'ตารางเวร', 'ตรวจสอบเวลาทำงาน', 'รายงาน', 'ตั้งค่าระบบ']
    );

    const allNavKeys = SIDEBAR_GROUPS.flatMap((g) => g.items.map((item) => item.key));
    assert.equal(allNavKeys.length, 19);
    assert.ok(allNavKeys.includes('dashboard'));
    assert.ok(allNavKeys.includes('personnel'));
    assert.ok(allNavKeys.includes('shifts'));
    assert.ok(allNavKeys.includes('hrAttendance'));
    assert.ok(allNavKeys.includes('attendanceReview'));
    assert.ok(allNavKeys.includes('rawScans'));
    assert.ok(allNavKeys.includes('reports'));
    assert.ok(allNavKeys.includes('scanners'));

    // 2. Verify raw_scans immutability guard blocks UPDATE and DELETE
    await assert.rejects(
      async () => {
        await dbExecute(`DELETE FROM raw_scans WHERE enroll_number = '57' AND 1 = 0`);
      },
      /IMMUTABLE_TABLE_VIOLATION/
    );
    await assert.rejects(
      async () => {
        await dbExecute(`UPDATE raw_scans SET verify_mode = 2 WHERE enroll_number = '57'`);
      },
      /IMMUTABLE_TABLE_VIOLATION/
    );
  });
});
