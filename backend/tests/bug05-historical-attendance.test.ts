/**
 * ============================================================================
 * HOTFIX #24.4 FINAL (CONSOLIDATED COMPLETION GATE)
 * BUG-05: Historical Attendance Processing & Unbounded Chunked Execution
 * File: backend/tests/bug05-historical-attendance.test.ts
 * ============================================================================
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEST_RUN_ID = `bug05_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const TEST_DB_PATH = path.join(os.tmpdir(), `sam_att_${TEST_RUN_ID}.sqlite`);

process.env.NODE_ENV = 'test';
process.env.DB_ENGINE = 'sqlite';
process.env.DEMO_MODE_ENABLED = 'true';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'DEMO';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_PATH;
process.env.JWT_SECRET = 'bug05_historical_attendance_jwt_secret_min_32_chars_2026';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'bug05_scanner_ingest_token_min_24_chars';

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
  ingestSixFieldEventsBatch,
  setScannerExeTestDouble,
} from '../src/modules/scanners/routes.ts';
import {
  chunkedReprocessAttendanceRange,
  getRawScansHistoricalDateBounds,
} from '../src/modules/attendance/processor.ts';
import { validateAndNormalizeScannerSyncRange } from '../src/modules/scanners/syncRange.ts';
import { getCurrentBangkokDateParts } from '../src/utils/crypto.ts';

async function apiCall(
  baseUrl: string,
  endpoint: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {
    // keep raw text
  }
  return { status: res.status, data };
}

function addDays(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

test('BUG-05: Historical Attendance Processing, 6 Date Modes, Chunking & Isolation', async (t) => {
  resetSqliteInstanceForTests(TEST_DB_PATH);
  await runMigrations();
  await ensureBaselineSystemCatalog();
  await seedDemoSyntheticData();
  await dbExecute(
    `INSERT OR REPLACE INTO attendance_settings (setting_key, setting_value, description, updated_by)
     VALUES ('system_effective_date', '2020-01-01', 'Legacy test isolated fixture date range', 'test_setup')`
  );

  // Seed dedicated historical personnel + >450-day scans + closed payroll period test fixture
  const bkk = getCurrentBangkokDateParts();
  const [curYear, curMonth] = bkk.currentYearMonth.split('-').map(Number);
  const prevYear = curMonth === 1 ? curYear - 1 : curYear;
  const prevMonthNum = curMonth === 1 ? 12 : curMonth - 1;
  const prevYm = `${prevYear}-${String(prevMonthNum).padStart(2, '0')}`;
  const prevWorkDate = `${prevYm}-15`;
  const oldWorkDate = '2024-06-10';
  const closedWorkDate = '2024-01-10';
  const closedYm = '2024-01';
  const recentWorkDate = addDays(bkk.todayYmd, -1);

  const testPersonId = 'P_HIST_001';
  const testFingleId = '990501';

  await dbExecute(
    `INSERT INTO personnel (person_id, title_name, first_name, last_name, full_name, position_name, department_name, personnel_type_code, personnel_type_name, fingle_id, is_active, mapping_status)
     VALUES (?, 'นาย', 'ทดสอบ', 'ประมวลผลย้อนหลัง', 'นายทดสอบ ประมวลผลย้อนหลัง', 'นักวิชาการคอมพิวเตอร์', 'ผู้ป่วยใน', 'MONTHLY', 'ข้าราชการ', ?, 1, 'VALID')`,
    [testPersonId, testFingleId]
  );

  await dbExecute(
    `INSERT INTO fingerprint_mappings (person_id, fingle_id, effective_from, effective_to, conflict_state, source)
     VALUES (?, ?, '2024-01-01', NULL, 'NONE', 'TEST')`,
    [testPersonId, testFingleId]
  );

  // Assign shifts on oldWorkDate (2024-06-10), prevWorkDate, recentWorkDate, and closedWorkDate
  const shiftRows = await dbQuery<{
    id: number;
    shift_code: string;
    shift_name: string;
    start_time: string;
    end_time: string;
    grace_minutes: number;
    cutoff_time: string;
    is_cross_midnight: number;
  }>(
    `SELECT id, shift_code, shift_name, start_time, end_time, grace_minutes, cutoff_time, is_cross_midnight
     FROM shifts WHERE shift_code = 'MOR-0816' LIMIT 1`
  );
  const sh = shiftRows[0] || (await dbQuery<any>(`SELECT * FROM shifts LIMIT 1`))[0];
  assert.ok(sh, 'Seeded shift must exist');

  for (const wDate of [closedWorkDate, oldWorkDate, prevWorkDate, recentWorkDate, bkk.todayYmd]) {
    await dbExecute(
      `INSERT INTO shift_assignments (
         person_id, shift_id, work_date, snapshot_shift_code, snapshot_shift_name,
         snapshot_start_time, snapshot_end_time, snapshot_grace_minutes, snapshot_cutoff_time,
         snapshot_is_cross_midnight, status, assigned_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 'test')`,
      [
        testPersonId,
        sh.id,
        wDate,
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

  // Insert immutable raw_scans + derived raw_scan_mappings directly in DB across 600+ days (no hardware pull!)
  const seedScans: Array<{ time: string; mode: number }> = [
    { time: `${closedWorkDate} 07:55:00`, mode: 0 },
    { time: `${closedWorkDate} 16:05:00`, mode: 1 },
    { time: `${oldWorkDate} 07:52:00`, mode: 0 },
    { time: `${oldWorkDate} 16:04:00`, mode: 1 },
    { time: `${prevWorkDate} 08:25:00`, mode: 0 }, // Late 25 min in PREVIOUS_MONTH
    { time: `${prevWorkDate} 16:01:00`, mode: 1 },
    { time: `${recentWorkDate} 07:50:00`, mode: 0 },
    { time: `${recentWorkDate} 16:03:00`, mode: 1 },
    { time: `${bkk.todayYmd} 07:58:00`, mode: 0 },
  ];

  for (let i = 0; i < seedScans.length; i++) {
    const s = seedScans[i];
    const dedupKey = `hist_seed_${TEST_RUN_ID}_${i}`;
    await dbExecute(
      `INSERT INTO raw_scans (
         event_dedup_key, machine_no, enroll_number, scan_date_time, canonical_bkk_time,
         verify_mode, in_out_mode, work_code, raw_payload_json, matched_person_id, mapping_state
       ) VALUES (?, 99, ?, ?, ?, 1, ?, 0, ?, ?, 'MATCHED')`,
      [dedupKey, testFingleId, s.time, s.time, s.mode, JSON.stringify(s), testPersonId]
    );
    const rsRow = await dbQuery<{ id: number }>(
      `SELECT id FROM raw_scans WHERE event_dedup_key = ? LIMIT 1`,
      [dedupKey]
    );
    await dbExecute(
      `INSERT INTO raw_scan_mappings (
         raw_scan_id, event_dedup_key, enroll_number, matched_person_id, mapping_state, mapping_rule_note
       ) VALUES (?, ?, ?, ?, 'MATCHED', 'TEST_SEED')`,
      [rsRow[0].id, dedupKey, testFingleId, testPersonId]
    );
  }

  // Mark 2024-01 as CLOSED payroll period
  await dbExecute(
    `INSERT INTO attendance_periods (period_ym, status, closed_by)
     VALUES (?, 'CLOSED', 'admin')`,
    [closedYm]
  );

  const app = createExpressApp();
  const { server, baseUrl } = await startIsolatedTestServer(app);

  setScannerExeTestDouble(new Error('HARDWARE_PULL_FORBIDDEN_IN_HISTORICAL_REPROCESS'));

  try {
    const adminLogin = await apiCall(baseUrl, '/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'Admin@SamAtt2026' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken: string = adminLogin.data.token;

    const staffLogin = await apiCall(baseUrl, '/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'hrstaff', password: 'Staff@SamAtt2026' },
    });
    assert.equal(staffLogin.status, 200);
    const staffToken: string = staffLogin.data.token;

    const userLogin = await apiCall(baseUrl, '/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'user1003', password: 'User@SamAtt2026' },
    });
    assert.equal(userLogin.status, 200);
    const userToken: string = userLogin.data.token;

    await t.test('1. Supports all 6 date modes cleanly in syncRange normalization', () => {
      for (const mode of ['TODAY', 'THIS_MONTH', 'PREVIOUS_MONTH', 'MONTHLY', 'CUSTOM_RANGE', 'FULL_HISTORICAL'] as const) {
        const res = validateAndNormalizeScannerSyncRange(
          {
            syncMode: mode,
            yearMonth: mode === 'MONTHLY' ? prevYm : undefined,
            dateFrom: mode === 'CUSTOM_RANGE' ? '2024-05-01' : undefined,
            dateTo: mode === 'CUSTOM_RANGE' ? '2025-11-30' : undefined,
          },
          { maxRangeDays: 3660, defaultExeSyncDays: 3, isScannerSyncCli: false }
        );
        assert.ok(res.syncMode);
        if (mode === 'CUSTOM_RANGE') {
          assert.ok((res.spanDays || 0) > 420, 'DB historical CUSTOM_RANGE must exceed old 420-day limit');
        }
      }
    });

    await t.test('2. Standalone POST /attendance/process-historical works WITHOUT calling scanner hardware EXE (TODAY / THIS_MONTH / PREVIOUS_MONTH / MONTHLY)', async () => {
      const prevRes = await apiCall(baseUrl, '/api/Sam_Att/attendance/process-historical', {
        method: 'POST',
        token: staffToken,
        body: { dateMode: 'PREVIOUS_MONTH', personId: testPersonId },
      });
      assert.equal(prevRes.status, 200);
      assert.equal(prevRes.data.hardwarePullExecuted, false);
      assert.ok(prevRes.data.insertedCount >= 1 || prevRes.data.totalProcessed >= 1);

      const attPrev = await dbQuery<{ status: string; late_minutes: number; check_in_time: string; check_out_time: string }>(
        `SELECT status, late_minutes, check_in_time, check_out_time FROM attendance WHERE person_id = ? AND work_date = ?`,
        [testPersonId, prevWorkDate]
      );
      assert.equal(attPrev.length, 1);
      assert.equal(attPrev[0].status, 'LATE');
      assert.equal(Number(attPrev[0].late_minutes), 10);

      const monthlyRes = await apiCall(baseUrl, '/api/Sam_Att/attendance/process-historical', {
        method: 'POST',
        token: staffToken,
        body: { dateMode: 'MONTHLY', yearMonth: bkk.currentYearMonth, personId: testPersonId },
      });
      assert.equal(monthlyRes.status, 200);

      const thisMonthRes = await apiCall(baseUrl, '/api/Sam_Att/attendance/process-historical', {
        method: 'POST',
        token: staffToken,
        body: { dateMode: 'THIS_MONTH', personId: testPersonId },
      });
      assert.equal(thisMonthRes.status, 200);

      const todayRes = await apiCall(baseUrl, '/api/Sam_Att/attendance/process-historical', {
        method: 'POST',
        token: staffToken,
        body: { dateMode: 'TODAY', personId: testPersonId },
      });
      assert.equal(todayRes.status, 200);
    });

    await t.test('3. Unbounded >500-day CUSTOM_RANGE & mixed open+closed periods process open dates and skip closed periods', async () => {
      const customRes = await apiCall(baseUrl, '/api/Sam_Att/attendance/process-historical', {
        method: 'POST',
        token: adminToken,
        body: {
          dateMode: 'CUSTOM_RANGE',
          dateFrom: '2024-01-01',
          dateTo: '2025-12-31',
          personId: testPersonId,
          chunkDays: 60,
          impactAcknowledged: true,
          confirmPassword: 'Admin@SamAtt2026',
        },
      });
      assert.equal(customRes.status, 200);
      assert.equal(customRes.data.hardwarePullExecuted, false);
      assert.ok(customRes.data.batchesTotal >= 5, 'Should split >700 days into multiple chunks');
      assert.ok(Array.isArray(customRes.data.closedPeriodsSkipped));
      assert.ok(customRes.data.closedPeriodsSkipped.includes(closedYm), 'Must report closed period skipped');

      // Open historical date (2024-06-10) must be materialized into attendance!
      const openAtt = await dbQuery<{ status: string; check_in_time: string; check_out_time: string }>(
        `SELECT status, check_in_time, check_out_time FROM attendance WHERE person_id = ? AND work_date = ?`,
        [testPersonId, oldWorkDate]
      );
      assert.equal(openAtt.length, 1);
      assert.equal(openAtt[0].status, 'NORMAL');
      assert.ok(String(openAtt[0].check_in_time).includes('07:52:00'));

      // Closed period date (2024-01-10) must remain unmutated (not inserted/overwritten)
      const closedAtt = await dbQuery<{ id: number }>(
        `SELECT id FROM attendance WHERE person_id = ? AND work_date = ?`,
        [testPersonId, closedWorkDate]
      );
      assert.equal(closedAtt.length, 0);
    });

    await t.test('4. FULL_HISTORICAL resolves DB bounds and blocks unpermitted roles cleanly', async () => {
      const bounds = await getRawScansHistoricalDateBounds();
      assert.ok(bounds.minDate && bounds.minDate <= closedWorkDate);
      assert.ok(bounds.maxDate && bounds.maxDate >= bkk.todayYmd);

      // GENERAL_USER -> 403
      const userBlocked = await apiCall(baseUrl, '/api/Sam_Att/attendance/process-historical', {
        method: 'POST',
        token: userToken,
        body: { dateMode: 'TODAY' },
      });
      assert.equal(userBlocked.status, 403);

      // RESPONSIBLE_STAFF -> 403 FULL_HISTORICAL_ADMIN_ONLY
      const staffBlocked = await apiCall(baseUrl, '/api/Sam_Att/attendance/process-historical', {
        method: 'POST',
        token: staffToken,
        body: { dateMode: 'FULL_HISTORICAL' },
      });
      assert.equal(staffBlocked.status, 403);
      assert.equal(staffBlocked.data.error, 'FULL_HISTORICAL_ADMIN_ONLY');

      // ADMIN -> 200 FULL_HISTORICAL
      const adminFull = await apiCall(baseUrl, '/api/Sam_Att/attendance/process-historical', {
        method: 'POST',
        token: adminToken,
        body: {
          dateMode: 'FULL_HISTORICAL',
          personId: testPersonId,
          chunkDays: 90,
          impactAcknowledged: true,
          confirmPassword: 'Admin@SamAtt2026',
        },
      });
      assert.equal(adminFull.status, 200);
      assert.equal(adminFull.data.dateMode, 'FULL_HISTORICAL');
      assert.ok(adminFull.data.batchesCompleted >= 1);
    });

    await t.test('5. Chunked batch failure yields PARTIAL_SUCCESS & retryBatches recovers cleanly with immutable raw_scans', async () => {
      const scanBeforeCount = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM raw_scans');
      let failOnce = true;
      const partialRes = await chunkedReprocessAttendanceRange({
        dateFrom: '2024-06-01',
        dateTo: '2024-07-15',
        personId: testPersonId,
        chunkDays: 15,
        actorUsername: 'admin',
        actorRole: 'ADMIN',
        simulateBatchFailureForTests: (batch) => {
          if (failOnce && batch.batchIndex === 2) {
            failOnce = false;
            throw new Error('SIMULATED_TIMEOUT_BATCH_2');
          }
        },
      });
      assert.equal(partialRes.status, 'PARTIAL_SUCCESS');
      assert.equal(partialRes.batchesFailed, 1);
      assert.equal(partialRes.failedBatches.length, 1);
      assert.equal(partialRes.failedBatches[0].batchIndex, 2);

      // Retry only failedBatches via HTTP endpoint
      const retryRes = await apiCall(baseUrl, '/api/Sam_Att/attendance/process-historical', {
        method: 'POST',
        token: adminToken,
        body: {
          dateMode: 'CUSTOM_RANGE',
          dateFrom: '2024-06-01',
          dateTo: '2024-07-15',
          personId: testPersonId,
          impactAcknowledged: true,
          confirmPassword: 'Admin@SamAtt2026',
          retryBatches: partialRes.failedBatches.map((b) => ({
            dateFrom: b.dateFrom,
            dateTo: b.dateTo,
          })),
        },
      });
      assert.equal(retryRes.status, 200);
      assert.equal(retryRes.data.status, 'SUCCESS');
      assert.equal(retryRes.data.batchesFailed, 0);

      const scanAfterCount = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM raw_scans');
      assert.equal(scanAfterCount[0].cnt, scanBeforeCount[0].cnt, 'raw_scans table must remain strictly immutable during reprocess');
    });

    await t.test('6. ingestSixFieldEventsBatch separates scannerImportSummary from attendanceProcessingSummary', async () => {
      const ingestDate = addDays(bkk.todayYmd, -3);
      const result = await ingestSixFieldEventsBatch(
        [
          {
            machineNo: 99,
            enrollNumber: testFingleId,
            scanDateTime: `${ingestDate} 08:02:00`,
            verifyMode: 1,
            inOutMode: 0,
            workCode: 0,
          },
          {
            machineNo: 99,
            enrollNumber: testFingleId,
            scanDateTime: `${ingestDate} 16:05:00`,
            verifyMode: 1,
            inOutMode: 1,
            workCode: 0,
          },
        ],
        'MANUAL',
        'admin',
        null,
        {
          rangeFilter: {
            syncMode: 'CUSTOM_RANGE',
            canonicalImportType: 'CUSTOM_RANGE',
            yearMonth: null,
            timezone: 'Asia/Bangkok',
            filterFromBkk: `${ingestDate} 00:00:00`,
            filterToBkk: `${ingestDate} 23:59:59`,
            dateFrom: ingestDate,
            timeFrom: '00:00:00',
            dateTo: ingestDate,
            timeTo: '23:59:59',
            spanDays: 1,
            exeDaysArg: 5,
            filterStrategy: 'BACKEND_POST_READ_FILTER',
            exeSupportsNativeDateTimeRange: false,
            filterModeNotice: 'Test ingest split summary',
            exeLimitationWarning: null,
          },
        }
      );

      assert.ok(result.scannerImportSummary, 'scannerImportSummary must be returned');
      assert.ok(result.attendanceProcessingSummary, 'attendanceProcessingSummary must be returned');
      assert.equal(result.scannerImportSummary.newInserted, 2);
      assert.equal(result.attendanceProcessingSummary.status, 'SUCCESS');
      assert.ok(result.attendanceProcessingSummary.dateFrom);
      assert.ok(result.attendanceProcessingSummary.dateTo);
      assert.ok(
        result.attendanceProcessingSummary.dateFrom <= ingestDate &&
          result.attendanceProcessingSummary.dateTo >= ingestDate
      );
    });
  } finally {
    setScannerExeTestDouble(null);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetSqliteInstanceForTests();
    fs.rmSync(TEST_DB_PATH, { force: true });
  }
});
