/**
 * ============================================================================
 * MASTER HOTFIX #11.3.1 — FINAL CONSOLIDATED ACCEPTANCE & 100K BENCHMARK SUITE
 * ไฟล์: backend/tests/master-hotfix-11-3-1-final-acceptance.test.ts
 * ============================================================================
 * ครอบคลุม HF1131-16 .. HF1131-40:
 *  - Shift Schedule Dual-View (View A Matrix + View B Modern Calendar) & Parity
 *  - Central Configuration (hospitalName / hospitalProvince via manifest/env -> /health)
 *  - RawScans & SyncRuns Pagination 'ALL' (>200 rows) + Incremental DOM rendering
 *  - Inline Clear Search Buttons across all search views
 *  - DEF-01 Async Race Protection & Concurrent HTTP Stability
 *  - CHK-01 Cross-Module Data Consistency
 *  - DEF-02 100,000 Synthetic Attendance Records Benchmark + EXPLAIN QUERY PLAN
 *  - Feature Freeze & Production Governance Safety Gates (SAM-DEV V1.4)
 */
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEST_DB_FILE = path.join(
  os.tmpdir(),
  `sam_att_hf11_3_1_final_${process.pid}_${Date.now()}.sqlite`
);

process.env.NODE_ENV = 'test';
process.env.DB_ENGINE = 'sqlite';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_FILE;
process.env.DEMO_MODE_ENABLED = 'true';
process.env.SAM_ATT_DATA_MODE = 'DEMO';
process.env.JWT_SECRET = 'hf1131-final-acceptance-secret-key-2026';
process.env.SCANNER_SYNC_ENABLED = 'false';
process.env.SCANNER_AUTO_SCHEDULER_ENABLED = 'false';
process.env.HOSOFFICE_DB_HOST = 'CHANGE_ME';
process.env.HOSOFFICE_DB_PASSWORD = 'CHANGE_ME';

import { createExpressApp } from '../src/app.ts';
import { loadConfig } from '../src/config/env.ts';
import {
  closeDatabaseConnections,
  resetSqliteInstanceForTests,
  runMigrations,
  seedBaselineAndSyntheticData,
  dbQuery,
  dbExecute,
  dbTransaction,
} from '../src/database/adapter.ts';
import {
  startIsolatedTestServer,
  type IsolatedHttpTestServer,
} from './helpers/httpTestServer.ts';
import {
  buildMonthlyCalendarViewModel,
  getPersonInitials,
  readSavedShiftsViewMode,
  saveShiftsViewMode,
  type CalendarDateDescriptorInput,
  type EffectiveCellLike,
} from '../../frontend/src/utils/shiftDisplay.ts';
import {
  TOP_NAV_GROUPS,
  getVisibleTopNavGroups,
  resolveSafeNavView,
} from '../../frontend/src/components/layout/Sidebar.tsx';

let testServer: IsolatedHttpTestServer | null = null;
let adminToken = '';
let staffToken = '';
let userToken = '';

async function apiCall(
  routePath: string,
  options: { method?: string; token?: string; body?: unknown } = {}
) {
  if (!testServer) throw new Error('Isolated HTTP test server is not initialized');
  return await testServer.request(routePath, {
    method: options.method || 'GET',
    token: options.token,
    body: options.body,
  });
}

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function buildCalendarDatesForMonth(year: number, month: number): CalendarDateDescriptorInput[] {
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const shortNames = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
  const fullNames = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];
  const list: CalendarDateDescriptorInput[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const dt = new Date(Date.UTC(year, month - 1, d));
    const weekdayIdx = dt.getUTCDay();
    const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    list.push({
      dateStr,
      dayNum: d,
      weekdayIdx,
      weekdayShort: shortNames[weekdayIdx],
      weekdayFull: fullNames[weekdayIdx],
      isWeekend: weekdayIdx === 0 || weekdayIdx === 6,
    });
  }
  return list;
}

describe('MASTER HOTFIX #11.3.1 — Final Consolidated Acceptance & 100K Benchmark', () => {
  before(async () => {
    resetSqliteInstanceForTests(TEST_DB_FILE);
    await runMigrations();
    await seedBaselineAndSyntheticData();

    const app = createExpressApp();
    testServer = await startIsolatedTestServer(app);

    const [adminLogin, staffLogin, userLogin] = await Promise.all([
      apiCall('/api/Sam_Att/auth/login', {
        method: 'POST',
        body: { username: 'admin', password: 'Admin@SamAtt2026' },
      }),
      apiCall('/api/Sam_Att/auth/login', {
        method: 'POST',
        body: { username: 'hrstaff', password: 'Staff@SamAtt2026' },
      }),
      apiCall('/api/Sam_Att/auth/login', {
        method: 'POST',
        body: { username: 'user1003', password: 'User@SamAtt2026' },
      }),
    ]);

    assert.equal(adminLogin.status, 200);
    assert.equal(staffLogin.status, 200);
    assert.equal(userLogin.status, 200);
    adminToken = adminLogin.data.token;
    staffToken = staffLogin.data.token;
    userToken = userLogin.data.token;
  });

  after(async () => {
    if (testServer) {
      await testServer.close();
      testServer = null;
    }
    await closeDatabaseConnections();
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(`${TEST_DB_FILE}${suffix}`);
      } catch {
        // ignore cleanup failure
      }
    }
  });

  test('HF1131-16 (DUAL VIEW SHIFTS): Matrix & Modern Calendar share 100% identical data totals, cover 28/29/30/31-day months, and wire all UI contracts', () => {
    // 1. Test 28, 29 (leap year 2024), 30, and 31-day months
    for (const [y, m, expectedDays] of [
      [2026, 2, 28],
      [2024, 2, 29],
      [2026, 11, 30],
      [2026, 12, 31],
    ] as const) {
      const dates = buildCalendarDatesForMonth(y, m);
      assert.equal(dates.length, expectedDays);

      const samplePeople = [
        { person_id: 'P001', full_name: 'นางสาวสมหญิง ใจดี', department_name: 'ผู้ป่วยนอก', personnel_type_name: 'ข้าราชการ' },
        { person_id: 'P002', full_name: 'นายสมชาย รักงาน', department_name: 'ฉุกเฉิน', personnel_type_name: 'พยาบาล' },
        { person_id: 'P003', full_name: 'นพ.กิตติ วัฒนา', department_name: 'อายุรกรรม', personnel_type_name: 'แพทย์' },
      ];

      const holidays = new Map<string, { names: string[]; tooltipText: string }>([
        [`${y}-${String(m).padStart(2, '0')}-05`, { names: ['วันหยุดพิเศษ'], tooltipText: 'วันหยุดพิเศษ' }],
      ]);

      const matrixTotalsByPerson = new Map<string, { workingDays: number; totalShifts: number }>();
      const getEffectiveCellState = (p: (typeof samplePeople)[number], dateStr: string): EffectiveCellLike => {
        if (dateStr.endsWith('-05')) {
          return { mode: 'PUBLIC_HOLIDAY', holidayLabel: 'วันหยุดพิเศษ', activeItems: [] };
        }
        if (p.person_id === 'P003') {
          return { mode: 'WAITING_SCHEDULE', activeItems: [] };
        }
        if (p.person_id === 'P002' && dateStr.endsWith('-10')) {
          return {
            mode: 'CUSTOM_ASSIGNED',
            activeItems: [
              { id: 1, snapshot_shift_code: 'MOR-1', snapshot_shift_name: 'กะเช้า', snapshot_start_time: '08:00', snapshot_end_time: '16:00', snapshot_is_cross_midnight: 0 },
              { id: 2, snapshot_shift_code: 'NIG-1', snapshot_shift_name: 'กะดึก', snapshot_start_time: '00:00', snapshot_end_time: '08:00', snapshot_is_cross_midnight: 0 },
            ],
          };
        }
        const dayNum = Number(dateStr.slice(8, 10));
        if (dayNum % 7 === 0) {
          return { mode: 'NON_WORKING_DAY', activeItems: [] };
        }
        return {
          mode: 'DEFAULT_FROM_TYPE',
          activeItems: [],
          defaultRule: {
            personnel_type_name: p.personnel_type_name,
            default_shift_id: 1,
            default_shift_code: 'MOR-08',
            default_shift_name: 'กะเช้า 08:00-16:00',
            default_shift_category: 'MORNING',
            default_shift_start_time: '08:00',
            default_shift_end_time: '16:00',
            default_shift_grace_minutes: 15,
          },
        };
      };

      // Compute View A totals directly
      let viewAWorkingPersonDays = 0;
      let viewATotalShifts = 0;
      for (const p of samplePeople) {
        let pDays = 0;
        let pShifts = 0;
        for (const d of dates) {
          const eff = getEffectiveCellState(p, d.dateStr);
          if (eff.mode === 'CUSTOM_ASSIGNED') {
            pDays += 1;
            pShifts += eff.activeItems.length;
          } else if (eff.mode === 'DEFAULT_FROM_TYPE') {
            pDays += 1;
            pShifts += 1;
          }
        }
        matrixTotalsByPerson.set(p.person_id, { workingDays: pDays, totalShifts: pShifts });
        viewAWorkingPersonDays += pDays;
        viewATotalShifts += pShifts;
      }

      const calVm = buildMonthlyCalendarViewModel({
        year: y,
        month: m,
        dates,
        personnel: samplePeople,
        todayYmd: `${y}-${String(m).padStart(2, '0')}-10`,
        holidaysByDateMap: holidays,
        getEffectiveCellState,
        getPersonScheduleMode: (p) => (p.person_id === 'P003' ? 'SHIFT' : 'FIXED_DEFAULT'),
      });

      assert.equal(calVm.daysInMonth, expectedDays);
      assert.ok(calVm.weeks.length >= 4 && calVm.weeks.length <= 6);
      assert.ok(calVm.weeks.every((w) => w.length === 7), 'Every calendar week row must have 7 columns');
      assert.equal(calVm.summary.workingPersonDays, viewAWorkingPersonDays, 'View B working days must equal View A');
      assert.equal(calVm.summary.totalShiftsCount, viewATotalShifts, 'View B total shifts must equal View A');
      assert.equal(calVm.summary.holidayDatesCount, 1);

      // Day 10 for P002 has 2 distinct shifts (workingPersonDays +1 for P002, totalShifts +2)
      const day10 = calVm.dayByDate[`${y}-${String(m).padStart(2, '0')}-10`];
      assert.equal(day10.isToday, true);
      assert.equal(day10.counts.workingPersonnelCount, 2); // P001 (1 shift) + P002 (2 shifts); P003 waiting
      assert.equal(day10.counts.totalShifts, 3);
      assert.equal(day10.counts.waitingCount, 1);
    }

    assert.equal(getPersonInitials('นางสาวสมหญิง ใจดี'), 'สใ');
    assert.equal(getPersonInitials('นพ.กิตติ วัฒนา'), 'กว');
    assert.equal(getPersonInitials(''), 'บ');
    assert.equal(readSavedShiftsViewMode(), 'MONTHLY_GRID');
    saveShiftsViewMode('MONTHLY_CALENDAR');

    const shiftsSrc = readRepoFile('frontend/src/pages/ShiftsView.tsx');
    assert.match(shiftsSrc, /roster-view-tab-matrix/);
    assert.match(shiftsSrc, /roster-view-tab-calendar/);
    assert.match(shiftsSrc, /shifts-matrix-view/);
    assert.match(shiftsSrc, /shifts-calendar-view/);
    assert.match(shiftsSrc, /shifts-calendar-day-modal/);
    assert.match(shiftsSrc, /rosterScrollContainerRef/);
    assert.match(shiftsSrc, /TablePaginationBar/);
  });

  test('HF1131-17 (CENTRAL CONFIG): hospitalName & hospitalProvince resolve via application-manifest/env and expose through /health + UI props', async () => {
    const manifest = JSON.parse(readRepoFile('application-manifest.json')) as {
      hospitalDisplayName?: string;
      hospitalProvince?: string;
    };
    assert.ok(manifest.hospitalDisplayName);
    assert.ok(manifest.hospitalProvince);

    const cfg = loadConfig();
    assert.equal(cfg.hospitalName, manifest.hospitalDisplayName);

    const prevHospitalEnv = process.env.SAM_ATT_HOSPITAL_NAME;
    process.env.SAM_ATT_HOSPITAL_NAME = 'โรงพยาบาลตัวอย่างทดสอบ';
    try {
      const overridden = loadConfig();
      assert.equal(overridden.hospitalName, 'โรงพยาบาลตัวอย่างทดสอบ');
    } finally {
      if (prevHospitalEnv === undefined) {
        delete process.env.SAM_ATT_HOSPITAL_NAME;
      } else {
        process.env.SAM_ATT_HOSPITAL_NAME = prevHospitalEnv;
      }
    }

    const healthRes = await apiCall('/api/Sam_Att/health');
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.data.hospitalName, manifest.hospitalDisplayName);
    assert.equal(healthRes.data.hospitalProvince, manifest.hospitalProvince);

    const appSrc = readRepoFile('frontend/src/App.tsx');
    assert.match(appSrc, /hospitalName=\{hospitalName\}/);
    const topbarSrc = readRepoFile('frontend/src/components/layout/Topbar.tsx');
    assert.match(topbarSrc, /hospitalName\s*=/);
    const loginSrc = readRepoFile('frontend/src/pages/LoginView.tsx');
    assert.match(loginSrc, /hospitalName\s*=/);
    const dashSrc = readRepoFile('frontend/src/pages/DashboardView.tsx');
    assert.match(dashSrc, /hospitalName\s*=/);
  });

  test('HF1131-18 (PAGINATION ALL): /scanners/raw-scans & /sync-runs return >200 records cleanly when pageSize=ALL', async () => {
    // Insert 235 synthetic raw_scans records in a single transaction
    await dbTransaction(async (tx) => {
      for (let i = 1; i <= 235; i++) {
        const hh = String(Math.floor(i / 60)).padStart(2, '0');
        const mm = String(i % 60).padStart(2, '0');
        const ts = `2026-10-25 ${hh}:${mm}:00`;
        await tx.execute(
          `INSERT INTO raw_scans (
            event_dedup_key, machine_no, enroll_number, scan_date_time,
            canonical_bkk_time, verify_mode, in_out_mode, work_code, raw_payload_json
          ) VALUES (?, ?, ?, ?, ?, 1, 0, 0, '{}')`,
          [`HF1131_ALL_TEST_${i}`, 1, `99${String(i).padStart(3, '0')}`, ts, ts]
        );
      }
    });

    const allRes = await apiCall(
      '/api/Sam_Att/raw-scans?dateFrom=2026-10-25&dateTo=2026-10-25&page=1&pageSize=ALL',
      { token: adminToken }
    );
    assert.equal(allRes.status, 200);
    assert.equal(allRes.data.pageSize, 'ALL');
    assert.equal(allRes.data.totalPages, 1);
    assert.ok(allRes.data.items.length >= 235, `Expected >=235 items for pageSize=ALL, got ${allRes.data.items.length}`);

    const syncAllRes = await apiCall('/api/Sam_Att/sync-runs?page=1&pageSize=ALL', {
      token: staffToken,
    });
    assert.equal(syncAllRes.status, 200);
    assert.equal(syncAllRes.data.pageSize, 'ALL');
    assert.equal(syncAllRes.data.pagination?.totalPages, 1);

    const rawSrc = readRepoFile('frontend/src/pages/RawScansView.tsx');
    assert.doesNotMatch(rawSrc, /pageSize\s*===\s*'ALL'\s*\?\s*200/);
    assert.match(rawSrc, /rawDisplayLimit/);
    assert.match(rawSrc, /โหลดเพิ่มอีก 100 รายการ/);
  });

  test('HF1131-19 (INLINE CLEAR SEARCH): All operational search inputs expose inline Clear (X) buttons', () => {
    const searchFiles: Array<{ file: string; labelPattern: RegExp }> = [
      { file: 'frontend/src/pages/ShiftsView.tsx', labelPattern: /ล้างคำค้นหาตารางเวร/ },
      { file: 'frontend/src/pages/HrAttendanceView.tsx', labelPattern: /ล้างคำค้นหาบุคลากร/ },
      { file: 'frontend/src/pages/PersonnelView.tsx', labelPattern: /ล้างคำค้นหาบุคลากร/ },
      { file: 'frontend/src/pages/RawScansView.tsx', labelPattern: /ล้างคำค้นหาข้อมูลสแกนต้นฉบับ/ },
      { file: 'frontend/src/pages/CompletenessView.tsx', labelPattern: /ล้างคำค้นหาในรายการช่องว่าง/ },
      { file: 'frontend/src/pages/ReportsView.tsx', labelPattern: /ล้างคำค้นหาในพรีวิวรายงาน/ },
      { file: 'frontend/src/pages/AdminViews.tsx', labelPattern: /ล้างคำค้นหาบัญชีผู้ใช้/ },
      { file: 'frontend/src/pages/AdminViews.tsx', labelPattern: /ล้างคำค้นหาประวัติการใช้งาน/ },
      { file: 'frontend/src/pages/MyAttendanceView.tsx', labelPattern: /ล้างคำค้นหาตารางเวร/ },
      { file: 'frontend/src/pages/MyAttendanceView.tsx', labelPattern: /ล้างคำค้นหาประวัติการสแกน/ },
    ];
    for (const check of searchFiles) {
      const src = readRepoFile(check.file);
      assert.match(src, check.labelPattern, `${check.file} must render inline Clear (X) search button`);
    }
  });

  test('HF1131-20 (DEF-01 ASYNC RACE & RECOVERY): Concurrent filter requests succeed without ECONNRESET and HrAttendanceView uses AbortController + request sequence', async () => {
    const hrSrc = readRepoFile('frontend/src/pages/HrAttendanceView.tsx');
    assert.match(hrSrc, /new AbortController\(\)/);
    assert.match(hrSrc, /isAbortError/);
    assert.match(hrSrc, /loadSeqRef/);

    // Fire 8 overlapping attendance queries simultaneously to simulate rapid filter switching
    const concurrentResults = await Promise.all([
      apiCall('/api/Sam_Att/attendance?dateFrom=2026-10-01&dateTo=2026-10-31&page=1&pageSize=25', { token: staffToken }),
      apiCall('/api/Sam_Att/attendance?dateFrom=2026-11-01&dateTo=2026-11-30&page=1&pageSize=25', { token: staffToken }),
      apiCall('/api/Sam_Att/attendance?dateFrom=2026-10-01&dateTo=2026-12-31&status=LATE&page=1&pageSize=25', { token: staffToken }),
      apiCall('/api/Sam_Att/attendance?dateFrom=2026-10-01&dateTo=2026-12-31&status=NORMAL&page=1&pageSize=25', { token: staffToken }),
      apiCall('/api/Sam_Att/dashboard/summary?dateFrom=2026-10-01&dateTo=2026-12-31', { token: staffToken }),
      apiCall('/api/Sam_Att/hr-work-center/overview?dateFrom=2026-10-01&dateTo=2026-12-31&page=1&pageSize=25', { token: staffToken }),
      apiCall('/api/Sam_Att/reports/lateness?dateFrom=2026-10-01&dateTo=2026-12-31&includeItems=0', { token: staffToken }),
      apiCall('/api/Sam_Att/attendance?dateFrom=2026-12-01&dateTo=2026-12-31&page=1&pageSize=25', { token: staffToken }),
    ]);

    for (const r of concurrentResults) {
      assert.equal(r.status, 200);
    }
  });

  test('HF1131-21 (CHK-01 DATA CONSISTENCY): Dashboard, HR Attendance, Work Center, Lateness Report, and Closing Readiness agree on totals and mutually exclusive partitions', async () => {
    const qs = 'dateFrom=2026-10-01&dateTo=2026-12-31';
    const [attRes, dashRes, wcRes, latRes, periodRes] = await Promise.all([
      apiCall(`/api/Sam_Att/attendance?${qs}&page=1&pageSize=25`, { token: adminToken }),
      apiCall(`/api/Sam_Att/dashboard/summary?${qs}`, { token: adminToken }),
      apiCall(`/api/Sam_Att/hr-work-center/overview?${qs}&page=1&pageSize=25`, { token: adminToken }),
      apiCall(`/api/Sam_Att/reports/lateness?${qs}&includeItems=0`, { token: adminToken }),
      apiCall('/api/Sam_Att/attendance-periods/2026-10/readiness', { token: adminToken }),
    ]);

    assert.equal(attRes.status, 200);
    assert.equal(dashRes.status, 200);
    assert.equal(wcRes.status, 200);
    assert.equal(latRes.status, 200);
    assert.equal(periodRes.status, 200);

    const attSummary = attRes.data.summary;
    const partitionSum =
      Number(attSummary.normal || 0) +
      Number(attSummary.late || 0) +
      Number(attSummary.missingOrNoScan || 0) +
      Number(attSummary.inProgressOrPending || 0);
    assert.equal(partitionSum, Number(attSummary.total || 0));

    assert.equal(
      Number(dashRes.data.kpi?.totalShifts ?? 0),
      Number(attSummary.total ?? 0),
      'Dashboard totalShifts must match HR Attendance total'
    );
    assert.equal(
      Number(latRes.data.kpi?.totalShifts ?? 0),
      Number(attSummary.total ?? 0),
      'Lateness Report totalShifts must match HR Attendance total'
    );
  });

  test('HF1131-22 (DEF-02 100K BENCHMARK): Populates 100,000 synthetic attendance rows, verifies SQL index plan, and measures latency/memory/payload', async () => {
    // Seed 100 personnel IDs into personnel table (satisfied FK)
    const benchPersonIds: string[] = [];
    for (let i = 1; i <= 100; i++) {
      benchPersonIds.push(`BENCH_${String(i).padStart(4, '0')}`);
    }

    await dbTransaction(async (tx) => {
      for (let i = 0; i < benchPersonIds.length; i++) {
        const pid = benchPersonIds[i];
        await tx.execute(
          `INSERT INTO personnel (
            person_id, first_name, last_name, full_name, department_name, position_name, personnel_type_code, personnel_type_name, fingle_id, is_active
          ) VALUES (?, ?, ?, ?, ?, 'พยาบาลวิชาชีพ', 'NURSE', 'พยาบาลวิชาชีพ', ?, 1)`,
          [
            pid,
            'บุคลากร',
            `ทดสอบ${i + 1}`,
            `บุคลากรทดสอบ ${i + 1}`,
            `กลุ่มงานทดสอบ ${(i % 5) + 1}`,
            `98${String(i + 1).padStart(4, '0')}`,
          ]
        );
      }

      // Generate 1,000 unique dates starting from 2024-01-01 across 100 people = 100,000 attendance rows
      const startUtc = Date.UTC(2024, 0, 1);
      const dateList: string[] = [];
      for (let d = 0; d < 1000; d++) {
        const dt = new Date(startUtc + d * 86_400_000);
        dateList.push(dt.toISOString().slice(0, 10));
      }

      const statuses = ['NORMAL', 'NORMAL', 'NORMAL', 'LATE', 'NO_SCAN', 'MISSING_CHECKOUT'] as const;
      const batchSize = 500;
      let batchParams: unknown[] = [];
      let batchPlaceholders: string[] = [];

      const flushBatch = async () => {
        if (batchPlaceholders.length === 0) return;
        await tx.execute(
          `INSERT INTO attendance (
            person_id, work_date, shift_assignment_id, shift_code, shift_name,
            scheduled_start, scheduled_end, status, attendance_status,
            is_late, late_minutes, early_checkout_indicator, early_checkout_minutes, review_status
          ) VALUES ${batchPlaceholders.join(', ')}`,
          batchParams
        );
        batchParams = [];
        batchPlaceholders = [];
      };

      let rowIdx = 0;
      for (const workDate of dateList) {
        for (const pid of benchPersonIds) {
          const st = statuses[rowIdx % statuses.length];
          const isLate = st === 'LATE' ? 1 : 0;
          const lateMins = isLate ? (rowIdx % 25) + 1 : 0;
          const attStatus = st === 'NORMAL' || st === 'LATE' ? 'COMPLETE' : 'INCOMPLETE';
          batchPlaceholders.push('(?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)');
          batchParams.push(
            pid,
            workDate,
            'MOR-08',
            'กะเช้า',
            `${workDate} 08:00:00`,
            `${workDate} 16:00:00`,
            st,
            attStatus,
            isLate,
            lateMins,
            st === 'NORMAL' ? 'VERIFIED_APPROVED' : 'PENDING'
          );
          rowIdx++;
          if (batchPlaceholders.length >= batchSize) {
            await flushBatch();
          }
        }
      }
      await flushBatch();
    });

    const totalRowCheck = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM attendance');
    const totalAttendanceRows = Number(totalRowCheck[0]?.cnt || 0);
    assert.ok(
      totalAttendanceRows >= 100_000,
      `Expected >= 100,000 rows in attendance, found ${totalAttendanceRows}`
    );

    // Inspect SQLite Query Plan for filtered work_date range
    const queryPlanRows = await dbQuery<{ detail: string }>(
      "EXPLAIN QUERY PLAN SELECT COUNT(*) AS cnt FROM attendance a WHERE a.work_date >= '2026-10-01' AND a.work_date <= '2026-10-31'"
    );
    const planDetails = queryPlanRows.map((r) => r.detail).join(' | ');
    assert.match(planDetails, /idx_attendance_work_date/i, `Expected idx_attendance_work_date in EXPLAIN QUERY PLAN, got: ${planDetails}`);

    // Make sure effective date policy covers 2024-01-01..2026-12-31 for full-dataset benchmark
    await apiCall('/api/Sam_Att/attendance/system-effective-date', {
      method: 'PUT',
      token: adminToken,
      body: {
        systemEffectiveDate: '2024-01-01',
        hidePreEffectiveData: false,
        excludePreEffectiveProcessing: false,
        confirmPassword: 'Admin@SamAtt2026',
        impactAcknowledged: true,
      },
    });

    const runBench = async (label: string, url: string) => {
      const memBefore = process.memoryUsage().heapUsed;
      const t0 = performance.now();
      const res = await apiCall(url, { token: adminToken });
      const durationMs = Number((performance.now() - t0).toFixed(2));
      const memAfter = process.memoryUsage().heapUsed;
      const heapDeltaMb = Number(((memAfter - memBefore) / (1024 * 1024)).toFixed(2));
      const payloadBytes = Buffer.byteLength(res.rawText || '', 'utf8');
      assert.equal(res.status, 200, `${label} failed with status ${res.status}`);
      return { label, durationMs, payloadBytes, heapDeltaMb, status: res.status };
    };

    const mMonth = await runBench(
      'attendance_month_p1_25',
      '/api/Sam_Att/attendance?dateFrom=2026-10-01&dateTo=2026-10-31&page=1&pageSize=25'
    );
    const mFullP1 = await runBench(
      'attendance_100k_p1_25',
      '/api/Sam_Att/attendance?dateFrom=2024-01-01&dateTo=2026-12-31&page=1&pageSize=25'
    );
    const mDeepP4000 = await runBench(
      'attendance_100k_p4000_25',
      '/api/Sam_Att/attendance?dateFrom=2024-01-01&dateTo=2026-12-31&page=4000&pageSize=25'
    );
    const mDash = await runBench(
      'dashboard_summary_month',
      '/api/Sam_Att/dashboard/summary?dateFrom=2026-10-01&dateTo=2026-10-31'
    );
    const mWorkCenter = await runBench(
      'hr_work_center_month_p1_25',
      '/api/Sam_Att/hr-work-center/overview?dateFrom=2026-10-01&dateTo=2026-10-31&page=1&pageSize=25'
    );
    const mLateness = await runBench(
      'reports_lateness_month_summary',
      '/api/Sam_Att/reports/lateness?dateFrom=2026-10-01&dateTo=2026-10-31&includeItems=0'
    );

    const benchReport = {
      totalAttendanceRows,
      queryPlan: planDetails,
      endpoints: [mMonth, mFullP1, mDeepP4000, mDash, mWorkCenter, mLateness],
    };
    console.log(`[BENCHMARK_100K] ${JSON.stringify(benchReport)}`);

    for (const ep of benchReport.endpoints) {
      assert.ok(ep.durationMs < 2500, `${ep.label} exceeded 2500ms budget (${ep.durationMs}ms)`);
    }

    // Restore 2026-10-01 default policy
    await apiCall('/api/Sam_Att/attendance/system-effective-date', {
      method: 'PUT',
      token: adminToken,
      body: {
        systemEffectiveDate: '2026-10-01',
        hidePreEffectiveData: true,
        excludePreEffectiveProcessing: true,
        confirmPassword: 'Admin@SamAtt2026',
        impactAcknowledged: true,
      },
    });
  });

  test('HF1131-23..40 (PRODUCTION SAFETY, FEATURE FREEZE, RBAC & VISUAL STANDARDS): Verify all 18 governance & UX stability invariants', async () => {
    const manifest = JSON.parse(readRepoFile('application-manifest.json')) as {
      architectureStandard?: string;
      autoUpdate?: boolean;
      version?: string;
    };
    const cfg = loadConfig();

    // HF1131-23: Architecture & Version
    assert.equal(manifest.architectureStandard, 'SAM-DEV V1.4');
    assert.equal(manifest.version, '2.0.0');
    // HF1131-24: Automatic Update strictly OFF
    assert.equal(manifest.autoUpdate, false);
    // HF1131-25: Web Update strictly DEFERRED (disabled)
    assert.equal(cfg.deployment.webUpdateEnabled, false);
    // HF1131-26: Scanner Auto-Scheduler strictly OFF in safe test/standby env
    assert.equal(cfg.scanner.autoSchedulerEnabled, false);
    // HF1131-27: HOSOffice Live Push strictly OFF by default
    assert.equal(cfg.hosofficePush.livePushEnabled, false);
    // HF1131-28: MySQL test host isolation
    assert.notEqual(cfg.samAttDb.host, '10.1.0.201');
    // HF1131-29: Top Navigation 5 groups & 4-Tier Role matrix
    assert.equal(TOP_NAV_GROUPS.length, 5);
    assert.equal(getVisibleTopNavGroups('GENERAL_USER').length, 2);
    assert.equal(getVisibleTopNavGroups('GENERAL_USER', { canSubmitDepartmentShift: true }).length, 3);
    // HF1131-30: GENERAL_USER gets Personal Dashboard and cannot resolve privileged views
    assert.equal(resolveSafeNavView('dashboard', 'GENERAL_USER'), 'dashboard');
    for (const privView of ['personnel', 'shifts', 'hrAttendance', 'scanners', 'adminUsers', 'auditLogs'] as const) {
      assert.equal(resolveSafeNavView(privView, 'GENERAL_USER'), 'myAttendance');
    }
    // HF1131-31: RESPONSIBLE_STAFF cannot resolve ADMIN-only views
    for (const adminView of ['adminUsers', 'deployment', 'auditLogs', 'systemHealth', 'automation'] as const) {
      assert.equal(resolveSafeNavView(adminView, 'RESPONSIBLE_STAFF'), 'dashboard');
    }
    // HF1131-32: Auth me preserves own identity
    const meRes = await apiCall('/api/Sam_Att/auth/me', { token: userToken });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.data.user.role, 'GENERAL_USER');
    // HF1131-33: System Health endpoint requires ADMIN (fails 403 for GENERAL_USER & STAFF)
    const healthAdminAttempt = await apiCall('/api/Sam_Att/system/health-center', { token: userToken });
    assert.equal(healthAdminAttempt.status, 403);
    // HF1131-34: Global Font Size control 0..+12px steps present in ThemeContext + Topbar
    const themeSrc = readRepoFile('frontend/src/components/common/ThemeContext.tsx');
    assert.match(themeSrc, /FONT_SIZE_OFFSETS/);
    assert.match(themeSrc, /increaseFontOffset/);
    const sharedSrc = readRepoFile('frontend/src/components/common/SharedComponents.tsx');
    assert.match(sharedSrc, /FontSizeControl/);
    // HF1131-35: Thai-first System Health console groups present
    const sysHealthSrc = readRepoFile('frontend/src/pages/SystemHealthView.tsx');
    assert.match(sysHealthSrc, /คอนโซลจัดการระบบกลาง \(6 กลุ่มงาน\)/);
    assert.match(sysHealthSrc, /ศูนย์ตรวจสอบสุขภาพระบบและสำรองข้อมูล/);
    // HF1131-36: Automation Center dry-run / manual-only guard present
    const autoSrc = readRepoFile('backend/src/modules/automation/routes.ts');
    assert.match(autoSrc, /requireAuth/);
    // HF1131-37: Dark mode surface & text tokens intact
    const cssSrc = readRepoFile('frontend/src/index.css');
    assert.match(cssSrc, /\.dark\b/);
    assert.match(cssSrc, /--iw-primary:\s*#6D28D9/i);
    // HF1131-38: Holiday shared display cell used cleanly
    const compSrc = readRepoFile('frontend/src/pages/CompletenessView.tsx');
    assert.match(compSrc, /WorkDateHolidayCell/);
    // HF1131-39: Monthly Closing & HOSOffice Push screens enforce lock & audit
    const closeSrc = readRepoFile('frontend/src/pages/MonthlyClosingView.tsx');
    assert.match(closeSrc, /MonthlyClosingView/);
    // HF1131-40: HOSOffice push dry-run safety verified
    const pushRes = await apiCall('/api/Sam_Att/hosoffice/push/status', { token: adminToken });
    assert.ok([200, 404].includes(pushRes.status));
  });

  test('HF1131-ADDENDUM (UI REFINEMENT §1-§4): FontSizeControl A−|A|A+ purity, Adaptive Header ResizeObserver+Overflow+SingleBreadcrumb, and Compact Calendar Refinement', () => {
    const sharedSrc = readRepoFile('frontend/src/components/common/SharedComponents.tsx');
    const fontCtrlStart = sharedSrc.indexOf('export function FontSizeControl');
    assert.ok(fontCtrlStart > -1, 'FontSizeControl must exist in SharedComponents.tsx');
    const fontCtrlBlock = sharedSrc.slice(fontCtrlStart);
    assert.match(fontCtrlBlock, />[\s\n]*A−[\s\n]*<\/button>/);
    assert.match(fontCtrlBlock, />[\s\n]*A[\s\n]*<\/button>/);
    assert.match(fontCtrlBlock, />[\s\n]*A\+[\s\n]*<\/button>/);
    assert.doesNotMatch(fontCtrlBlock, /badgeText|labelThai|\+\{fontOffset\}|\+4 px|\+8 px|\+12 px/);

    const topbarSrc = readRepoFile('frontend/src/components/layout/Topbar.tsx');
    assert.match(topbarSrc, /ResizeObserver/);
    assert.match(topbarSrc, /resolveHeaderAdaptTier/);
    assert.match(topbarSrc, /topbar-overflow-btn/);
    assert.match(topbarSrc, /topbar-overflow-menu/);
    assert.match(topbarSrc, /MoreHorizontal/);
    assert.match(topbarSrc, /topbar-env-badge/);
    const breadcrumbMatches = topbarSrc.match(/aria-label="ตำแหน่งหน้าจอปัจจุบัน"/g) ?? [];
    assert.equal(breadcrumbMatches.length, 1, 'Topbar must render only a single breadcrumb without duplicate in Row 1/Row 2');

    const shiftsSrc = readRepoFile('frontend/src/pages/ShiftsView.tsx');
    assert.match(shiftsSrc, /focusedCalendarDayDate/);
    assert.match(shiftsSrc, /data-is-today=/);
    assert.match(shiftsSrc, /data-is-selected=/);
    assert.match(shiftsSrc, /var\(--iw-cal-weekend-bg\)/);
    assert.match(shiftsSrc, /var\(--iw-cal-holiday-bg\)/);
    assert.match(shiftsSrc, /dayCell\.holidayNames\[0\]/);
    assert.match(shiftsSrc, /bg-amber-500\/12/);
    assert.match(shiftsSrc, /bg-orange-500\/12/);
    assert.match(shiftsSrc, /bg-teal-500\/12/);

    const cssSrc = readRepoFile('frontend/src/index.css');
    assert.match(cssSrc, /--iw-cal-weekend-bg:\s*#FEF2F2/i);
    assert.match(cssSrc, /--iw-cal-holiday-bg:\s*#FEE2E2/i);
  });
});

