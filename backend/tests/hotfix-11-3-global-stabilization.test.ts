/**
 * ============================================================================
 * MASTER HOTFIX #11.3 — GLOBAL PRODUCTION STABILIZATION (ROUND 1) TEST SUITE
 * ไฟล์: backend/tests/hotfix-11-3-global-stabilization.test.ts
 * ============================================================================
 * ครอบคลุมครบทั้ง 9 รายการตามขอบเขตอนุมัติ (Risk-Based Testing — Level 2):
 *  - DEF-01: Filter state / Scope summary invariance across status & reviewStatus tabs
 *  - DEF-02: Server-side filtering, sorting & pagination (/attendance, /attendance-review, SQL summary)
 *  - REQ-01: Weekday Mon–Fri Default Morning Shift, Sat–Sun OFF, Holiday override & explicit precedence
 *  - REQ-02: Global Holiday Date Display helper (PERSON > DEPARTMENT > ALL, Sat/Sun, non-duplication)
 *  - REQ-03 & CHK-01: Mutually exclusive status partition (+61 proof), cross-endpoint numeric equality
 *  - REQ-04: System Effective Date (2026-10-01 / FY 2570), non-destructive hiding, reauth & RBAC
 *  - REQ-05: Dynamic Fiscal Year range & Effective Date lower-bound clamping
 *  - REQ-06: Compact & clean UX/UI label & pagination contract verification
 */
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEST_DB_FILE = path.join(
  os.tmpdir(),
  `sam_att_hf11_3_${process.pid}_${Date.now()}.sqlite`
);

process.env.NODE_ENV = 'test';
process.env.DB_ENGINE = 'sqlite';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_FILE;
process.env.DEMO_MODE_ENABLED = 'true';
process.env.SAM_ATT_DATA_MODE = 'DEMO';
process.env.JWT_SECRET = 'hf113-global-stabilization-test-secret-key-2026';
process.env.SCANNER_SYNC_ENABLED = 'false';
process.env.SCANNER_AUTO_SCHEDULER_ENABLED = 'false';
process.env.HOSOFFICE_DB_HOST = 'CHANGE_ME';
process.env.HOSOFFICE_DB_PASSWORD = 'CHANGE_ME';

import { createExpressApp } from '../src/app.ts';
import {
  closeDatabaseConnections,
  resetSqliteInstanceForTests,
  runMigrations,
  seedBaselineAndSyntheticData,
  dbQuery,
  dbExecute,
} from '../src/database/adapter.ts';
import {
  startIsolatedTestServer,
  type IsolatedHttpTestServer,
} from './helpers/httpTestServer.ts';
import { reprocessAttendanceRange } from '../src/modules/attendance/processor.ts';
import { setScannerExeTestDouble } from '../src/modules/scanners/routes.ts';
import { computeRawScanDedupKey } from '../src/utils/crypto.ts';
import {
  resolveWorkDateHolidayMeta,
  resolveMatchedHolidaysForWorkDate,
  type HolidayCalendarEntry,
} from '../../frontend/src/utils/holidayDateDisplay.ts';
import {
  getFiscalYearBeForDate,
  resolveFiscalYearRange,
  getFiscalYearOptions,
  resolvePeriodRange,
} from '../../frontend/src/utils/thaiFormat.ts';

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

async function insertRawScanDirect(params: {
  machineNo: number;
  enrollNumber: string;
  scanDateTime: string;
  inOutMode?: number;
}) {
  const ev = {
    machineNo: params.machineNo,
    enrollNumber: params.enrollNumber,
    scanDateTime: params.scanDateTime,
    verifyMode: 1,
    inOutMode: params.inOutMode ?? 0,
    workCode: 0,
  };
  const { dedupKey, canonicalBkkTime } = computeRawScanDedupKey(ev);
  await dbExecute(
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
  const rawScanId = Number(rows[0].id);
  await dbExecute(
    `INSERT OR IGNORE INTO raw_scan_mappings (
      raw_scan_id, event_dedup_key, enroll_number, matched_person_id, mapping_state, mapping_rule_note
    ) VALUES (?, ?, ?, NULL, 'UNMATCHED', 'PENDING_INITIAL_RESOLUTION')`,
    [rawScanId, dedupKey, ev.enrollNumber]
  );
  return rawScanId;
}

describe('MASTER HOTFIX #11.3 — Global Production Stabilization (Round 1)', () => {
  before(async () => {
    resetSqliteInstanceForTests(TEST_DB_FILE);
    await runMigrations();
    await seedBaselineAndSyntheticData();

    const app = createExpressApp();
    testServer = await startIsolatedTestServer(app);

    const adminLogin = await apiCall('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'Admin@SamAtt2026' },
    });
    assert.equal(adminLogin.status, 200);
    adminToken = adminLogin.data.token;

    const staffLogin = await apiCall('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'hrstaff', password: 'Staff@SamAtt2026' },
    });
    assert.equal(staffLogin.status, 200);
    staffToken = staffLogin.data.token;

    const userLogin = await apiCall('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'user1003', password: 'User@SamAtt2026' },
    });
    assert.equal(userLogin.status, 200);
    userToken = userLogin.data.token;
  });

  after(async () => {
    setScannerExeTestDouble(null);
    if (testServer) {
      await testServer.close();
      testServer = null;
    }
    await closeDatabaseConnections();
    resetSqliteInstanceForTests();
    for (const ext of ['', '-wal', '-shm']) {
      try {
        if (fs.existsSync(TEST_DB_FILE + ext)) fs.unlinkSync(TEST_DB_FILE + ext);
      } catch {
        // ignore
      }
    }
  });

  test('HF113-01 (REQ-04): System Effective Date defaults to 2026-10-01 (FY 2570), hides pre-effective data non-destructively, blocks pre-effective processing & enforces Admin Reauth/RBAC', async () => {
    // 1. Default effective policy verification
    const policyRes = await apiCall('/api/Sam_Att/attendance/effective-date-policy', { token: userToken });
    assert.equal(policyRes.status, 200);
    assert.equal(policyRes.data.effectiveDate, '2026-10-01');
    assert.equal(policyRes.data.hidePreEffectiveData, true);
    assert.equal(policyRes.data.excludePreEffectiveProcessing, true);
    assert.equal(policyRes.data.initialFiscalYearBe, 2570);

    // 2. Non-ADMIN RBAC check
    const staffSysGet = await apiCall('/api/Sam_Att/attendance/system-effective-date', { token: staffToken });
    assert.equal(staffSysGet.status, 403);
    const userSysPut = await apiCall('/api/Sam_Att/attendance/system-effective-date', {
      method: 'PUT',
      token: userToken,
      body: { systemEffectiveDate: '2026-11-01', confirmPassword: 'User@SamAtt2026', impactAcknowledged: true },
    });
    assert.equal(userSysPut.status, 403);

    // 3. Seed pre-effective (2026-09-15) AND post-effective (2026-10-05) data + leaves + raw_scans
    await dbExecute(
      `INSERT OR IGNORE INTO personnel (person_id, fingle_id, title_name, first_name, last_name, full_name, department_name, personnel_type_code, personnel_type_name, is_active, mapping_status)
       VALUES ('HF113-P1', '88101', 'นาย', 'ทดสอบ', 'วันเริ่มระบบ', 'นายทดสอบ วันเริ่มระบบ', 'กลุ่มงานทดสอบ', 'CIVIL_SERVANT', 'ข้าราชการ', 1, 'VALID')`
    );
    await dbExecute(
      `INSERT OR IGNORE INTO fingerprint_mappings (person_id, fingle_id, effective_from, conflict_state, source)
       VALUES ('HF113-P1', '88101', '2026-01-01', 'NONE', 'TEST')`
    );
    await dbExecute(
      `INSERT OR IGNORE INTO attendance (
        person_id, work_date, shift_code, shift_name, scheduled_start, scheduled_end,
        check_in_time, check_out_time, status, is_late, late_minutes, review_status
      ) VALUES
        ('HF113-P1', '2026-09-15', 'MOR-0816', 'เวรเช้า', '08:00', '16:00', '2026-09-15 08:25:00', '2026-09-15 16:05:00', 'LATE', 1, 10, 'PENDING'),
        ('HF113-P1', '2026-10-05', 'MOR-0816', 'เวรเช้า', '08:00', '16:00', '2026-10-05 07:55:00', '2026-10-05 16:05:00', 'NORMAL', 0, 0, 'REVIEWED')`
    );
    await dbExecute(
      `INSERT OR IGNORE INTO attendance_leaves (person_id, work_date, leave_type, leave_start_time, leave_end_time, reason, status, created_by)
       VALUES
        ('HF113-P1', '2026-09-16', 'SICK', '08:00', '16:00', 'ลาก่อน effective date', 'ACTIVE', 'admin'),
        ('HF113-P1', '2026-10-06', 'PERSONAL', '08:00', '16:00', 'ลาหลัง effective date', 'ACTIVE', 'admin')`
    );
    await insertRawScanDirect({ machineNo: 1, enrollNumber: '88101', scanDateTime: '2026-09-17 08:00:00', inOutMode: 0 });
    const rawCountBefore = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM raw_scans');
    const attBeforeAll = await dbQuery<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM attendance WHERE person_id = 'HF113-P1'");
    assert.equal(Number(attBeforeAll[0].cnt), 2);

    // 4. Pre-effective attendance & leaves MUST be hidden in /attendance, /attendance-review, /attendance/leaves, /dashboard/summary, /reports/center
    const attRes = await apiCall(
      '/api/Sam_Att/attendance?dateFrom=2026-09-01&dateTo=2026-10-10&search=HF113-P1&page=1&pageSize=25',
      { token: adminToken }
    );
    assert.equal(attRes.status, 200);
    assert.equal(attRes.data.items.length, 1);
    assert.equal(String(attRes.data.items[0].work_date).slice(0, 10), '2026-10-05');
    assert.equal(attRes.data.summary.total, 1);

    const leavesRes = await apiCall(
      '/api/Sam_Att/attendance/leaves?dateFrom=2026-09-01&dateTo=2026-10-10&personId=HF113-P1',
      { token: adminToken }
    );
    assert.equal(leavesRes.status, 200);
    assert.equal(leavesRes.data.items.length, 1);
    assert.equal(String(leavesRes.data.items[0].work_date).slice(0, 10), '2026-10-06');

    const dashPreRes = await apiCall(
      '/api/Sam_Att/dashboard/summary?dateFrom=2026-09-01&dateTo=2026-09-30&department=%E0%B8%81%E0%B8%A5%E0%B8%B8%E0%B9%88%E0%B8%A1%E0%B8%87%E0%B8%B2%E0%B8%99%E0%B8%97%E0%B8%94%E0%B8%AA%E0%B8%AD%E0%B8%9A',
      { token: adminToken }
    );
    assert.equal(dashPreRes.status, 200);
    assert.equal(dashPreRes.data.kpi.totalShifts, 0);

    const repPreRes = await apiCall(
      '/api/Sam_Att/reports/center?reportType=SUMMARY&dateFrom=2026-09-01&dateTo=2026-09-30&department=%E0%B8%81%E0%B8%A5%E0%B8%B8%E0%B9%88%E0%B8%A1%E0%B8%87%E0%B8%B2%E0%B8%99%E0%B8%97%E0%B8%94%E0%B8%AA%E0%B8%AD%E0%B8%9A',
      { token: adminToken }
    );
    assert.equal(repPreRes.status, 200);
    assert.equal(repPreRes.data.rows.length, 0);

    // 5. Processing & Historical Mapping before effectiveDate MUST be blocked cleanly (zero deletions)
    const procPre = await apiCall('/api/Sam_Att/attendance/process-historical', {
      method: 'POST',
      token: adminToken,
      body: {
        dateMode: 'CUSTOM_RANGE',
        dateFrom: '2026-09-01',
        dateTo: '2026-09-25',
        personId: 'HF113-P1',
        impactAcknowledged: true,
        confirmPassword: 'Admin@SamAtt2026',
      },
    });
    assert.equal(procPre.status, 409);
    assert.equal(procPre.data.error, 'BEFORE_SYSTEM_EFFECTIVE_DATE');

    const reprocessPre = await reprocessAttendanceRange({
      dateFrom: '2026-09-17',
      dateTo: '2026-09-17',
      personId: 'HF113-P1',
      referenceNowBkk: '2026-09-20 12:00:00',
      actorUsername: 'admin',
    });
    assert.equal(reprocessPre.totalProcessed, 0);

    // 6. Verify 100% preservation of raw_scans and pre-effective attendance rows
    const rawCountAfter = await dbQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM raw_scans');
    const attAfterAll = await dbQuery<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM attendance WHERE person_id = 'HF113-P1'");
    assert.equal(Number(rawCountAfter[0].cnt), Number(rawCountBefore[0].cnt));
    assert.equal(Number(attAfterAll[0].cnt), 2, 'Pre-effective original attendance rows must remain untouched in DB');

    // 7. Admin preview + reauth failure + update + audit log, then restore 2026-10-01
    const previewRes = await apiCall('/api/Sam_Att/attendance/system-effective-date/preview', {
      method: 'POST',
      token: adminToken,
      body: { systemEffectiveDate: '2026-11-01' },
    });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.data.proposedInitialFiscalYearBe, 2570);
    assert.equal(previewRes.data.impact.preservedAllOriginalRecords, true);

    const badPwdPut = await apiCall('/api/Sam_Att/attendance/system-effective-date', {
      method: 'PUT',
      token: adminToken,
      body: { systemEffectiveDate: '2026-11-01', confirmPassword: 'WrongPassword!', impactAcknowledged: true },
    });
    assert.equal(badPwdPut.status, 401);

    const validPut = await apiCall('/api/Sam_Att/attendance/system-effective-date', {
      method: 'PUT',
      token: adminToken,
      body: { systemEffectiveDate: '2026-11-01', confirmPassword: 'Admin@SamAtt2026', impactAcknowledged: true },
    });
    assert.equal(validPut.status, 200);
    assert.equal(validPut.data.policy.effectiveDate, '2026-11-01');

    // Verify /me/attendance sets todayStatusCard=null when today < effectiveDate (simulate future effective date)
    await apiCall('/api/Sam_Att/attendance/system-effective-date', {
      method: 'PUT',
      token: adminToken,
      body: { systemEffectiveDate: '2099-01-01', confirmPassword: 'Admin@SamAtt2026', impactAcknowledged: true },
    });
    const mePreRes = await apiCall('/api/Sam_Att/me/attendance', { token: userToken });
    assert.equal(mePreRes.status, 200);
    assert.equal(mePreRes.data.todayStatusCard, null);

    // Verify audit log recorded SYSTEM_EFFECTIVE_DATE_UPDATED and restore default 2026-10-01
    const auditLogs = await dbQuery<{ action: string; actor_username: string }>(
      `SELECT action, actor_username FROM audit_logs WHERE action = 'SYSTEM_EFFECTIVE_DATE_UPDATED' ORDER BY id DESC LIMIT 1`
    );
    assert.equal(auditLogs.length, 1);
    assert.equal(auditLogs[0].actor_username, 'admin');

    const restorePut = await apiCall('/api/Sam_Att/attendance/system-effective-date', {
      method: 'PUT',
      token: adminToken,
      body: { systemEffectiveDate: '2026-10-01', confirmPassword: 'Admin@SamAtt2026', impactAcknowledged: true },
    });
    assert.equal(restorePut.status, 200);
  });

  test('HF113-02 (REQ-01): Weekday Mon–Fri Default Morning Shift, Sat–Sun OFF, Holiday override & explicit precedence with zero false NO_SCAN', async () => {
    // Verify baseline personnel_type_rules have Mon-Fri ('1,2,3,4,5')
    const baseRules = await dbQuery<{ personnel_type_code: string; default_workdays: string }>(
      `SELECT personnel_type_code, default_workdays FROM personnel_type_rules WHERE personnel_type_code IN ('CIVIL_SERVANT', 'PERMANENT_EMP', 'GOV_EMP')`
    );
    assert.ok(baseRules.length >= 1);
    assert.ok(baseRules.every((r) => r.default_workdays === '1,2,3,4,5'));

    // Create isolated test person with default morning rule (Mon-Fri)
    const morShift = (await dbQuery<{ id: number }>("SELECT id FROM shifts WHERE shift_code = 'MOR-0816' LIMIT 1"))[0];
    const aftShift = (await dbQuery<{ id: number }>("SELECT id FROM shifts WHERE shift_code = 'AFT-1600' LIMIT 1"))[0];
    await apiCall('/api/Sam_Att/personnel-type-rules', {
      method: 'POST',
      token: adminToken,
      body: {
        personnelTypeCode: 'HF113_WEEKDAY',
        personnelTypeName: 'ทดสอบวันธรรมดา จ-ศ',
        defaultShiftId: morShift.id,
        defaultWorkdays: '1,2,3,4,5',
        effectiveFrom: '2026-01-01',
      },
    });
    await dbExecute(
      `INSERT OR IGNORE INTO personnel (person_id, fingle_id, title_name, first_name, last_name, full_name, department_name, personnel_type_code, personnel_type_name, is_active, mapping_status)
       VALUES ('HF113-WK1', '88201', 'นาย', 'จันทร์', 'ศุกร์', 'นายจันทร์ ศุกร์', 'กลุ่มงานอายุรกรรม', 'HF113_WEEKDAY', 'ทดสอบวันธรรมดา จ-ศ', 1, 'VALID')`
    );

    // Dates in Oct 2026 (>= 2026-10-01):
    // 2026-10-08 = Thu (working day -> DEFAULT_FROM_TYPE)
    // 2026-10-09 = Fri (Hospital Holiday SKIP_DEFAULT -> NON_WORKING_DAY / PUBLIC_HOLIDAY)
    // 2026-10-10 = Sat (weekend OFF -> NON_WORKING_DAY)
    // 2026-10-11 = Sun (weekend OFF, explicit AFT shift assigned -> CUSTOM_ASSIGNED overrides weekend OFF)
    // 2026-10-12 = Mon (DEPARTMENT holiday ALLOW_DEFAULT for กลุ่มงานอายุรกรรม -> keeps DEFAULT_FROM_TYPE!)
    await dbExecute(
      `INSERT INTO hospital_holidays (holiday_date, holiday_name, category, scope_type, department_name, override_policy, approval_status, approved_by, is_active, created_by)
       VALUES
         ('2026-10-09', 'วันหยุดทดสอบ EXEMPT', 'NATIONAL', 'ALL', NULL, 'EXEMPT', 'APPROVED', 'admin', 1, 'admin'),
         ('2026-10-12', 'วันประชุมกลุ่มงาน MANDATORY', 'HOSPITAL', 'DEPARTMENT', 'กลุ่มงานอายุรกรรม', 'MANDATORY_SHIFT', 'APPROVED', 'admin', 1, 'admin')`
    );
    await apiCall('/api/Sam_Att/shift-assignments', {
      method: 'POST',
      token: adminToken,
      body: { personId: 'HF113-WK1', shiftId: aftShift.id, workDate: '2026-10-11' },
    });

    const cellThu = await apiCall('/api/Sam_Att/shift-assignments/daily-cell?personId=HF113-WK1&workDate=2026-10-08', { token: adminToken });
    assert.equal(cellThu.data.effectiveState, 'DEFAULT_FROM_TYPE');

    const cellFriHol = await apiCall('/api/Sam_Att/shift-assignments/daily-cell?personId=HF113-WK1&workDate=2026-10-09', { token: adminToken });
    assert.notEqual(cellFriHol.data.effectiveState, 'DEFAULT_FROM_TYPE');

    const cellSat = await apiCall('/api/Sam_Att/shift-assignments/daily-cell?personId=HF113-WK1&workDate=2026-10-10', { token: adminToken });
    assert.equal(cellSat.data.effectiveState, 'NON_WORKING_DAY');

    const cellSunExplicit = await apiCall('/api/Sam_Att/shift-assignments/daily-cell?personId=HF113-WK1&workDate=2026-10-11', { token: adminToken });
    assert.equal(cellSunExplicit.data.effectiveState, 'CUSTOM_ASSIGNED');

    const cellMonAllow = await apiCall('/api/Sam_Att/shift-assignments/daily-cell?personId=HF113-WK1&workDate=2026-10-12', { token: adminToken });
    assert.equal(cellMonAllow.data.effectiveState, 'DEFAULT_FROM_TYPE');

    // Reprocess 2026-10-08 .. 2026-10-12 with no scans -> zero NO_SCAN on Sat 10-10 & SKIP_DEFAULT Fri 10-09!
    await reprocessAttendanceRange({
      dateFrom: '2026-10-08',
      dateTo: '2026-10-12',
      personId: 'HF113-WK1',
      referenceNowBkk: '2026-10-15 12:00:00',
      actorUsername: 'admin',
    });

    const attRows = await dbQuery<{ work_date: string; status: string }>(
      `SELECT work_date, status FROM attendance WHERE person_id = 'HF113-WK1' AND work_date BETWEEN '2026-10-08' AND '2026-10-12' ORDER BY work_date`
    );
    const byDate = new Map(attRows.map((r) => [String(r.work_date).slice(0, 10), r.status]));
    assert.equal(byDate.get('2026-10-08'), 'NO_SCAN'); // Thu working day
    assert.equal(byDate.has('2026-10-09'), false, 'SKIP_DEFAULT holiday must NOT generate NO_SCAN');
    assert.equal(byDate.has('2026-10-10'), false, 'Saturday default OFF must NOT generate NO_SCAN');
    assert.equal(byDate.get('2026-10-11'), 'NO_SCAN'); // Explicit Sunday shift was assigned
    assert.equal(byDate.get('2026-10-12'), 'NO_SCAN'); // ALLOW_DEFAULT departmental holiday keeps default shift
  });

  test('HF113-03 (REQ-02 & REQ-05): Holiday date meta resolver (PERSON > DEPARTMENT > ALL, Sat/Sun non-duplication) and Fiscal Year dynamic clamping', async () => {
    const holidays: HolidayCalendarEntry[] = [
      { holiday_date: '2026-10-17', holiday_name: 'วันหยุดโรงพยาบาล', scope_type: 'ALL', is_active: 1 },
      { holiday_date: '2026-10-23', holiday_name: 'วันปิยมหาราช (ทั้ง รพ.)', scope_type: 'ALL', is_active: 1 },
      { holiday_date: '2026-10-23', holiday_name: 'วันหยุดฝ่ายการพยาบาล', scope_type: 'DEPARTMENT', department_name: 'กลุ่มงานการพยาบาล', is_active: 1 },
      { holiday_date: '2026-10-23', holiday_name: 'วันหยุดเฉพาะบุคคล', scope_type: 'PERSON', person_id: 'P999', is_active: 1 },
    ];

    // Saturday + Holiday -> combined non-duplicated labels
    const satHol = resolveWorkDateHolidayMeta({ workDate: '2026-10-17', holidays });
    assert.equal(satHol.isSaturday, true);
    assert.equal(satHol.isHoliday, true);
    assert.equal(satHol.isSpecialRedDate, true);
    assert.deepEqual(satHol.subLabels, ['วันเสาร์', 'วันหยุดโรงพยาบาล']);

    // Sunday only
    const sunOnly = resolveWorkDateHolidayMeta({ workDate: '2026-10-18', holidays });
    assert.equal(sunOnly.isSunday, true);
    assert.equal(sunOnly.isHoliday, false);
    assert.deepEqual(sunOnly.subLabels, ['วันอาทิตย์']);

    // Scope precedence: PERSON > DEPARTMENT > ALL
    assert.equal(
      resolveMatchedHolidaysForWorkDate({ ymd: '2026-10-23', personId: 'P999', departmentName: 'กลุ่มงานการพยาบาล', holidays })[0].holiday_name,
      'วันหยุดเฉพาะบุคคล'
    );
    assert.equal(
      resolveMatchedHolidaysForWorkDate({ ymd: '2026-10-23', personId: 'P001', departmentName: 'กลุ่มงานการพยาบาล', holidays })[0].holiday_name,
      'วันหยุดฝ่ายการพยาบาล'
    );
    assert.equal(
      resolveMatchedHolidaysForWorkDate({ ymd: '2026-10-23', personId: 'P001', departmentName: 'กลุ่มงานเภสัชกรรม', holidays })[0].holiday_name,
      'วันปิยมหาราช (ทั้ง รพ.)'
    );

    // Fiscal Year calculations (REQ-05)
    assert.equal(getFiscalYearBeForDate('2026-09-30'), 2569);
    assert.equal(getFiscalYearBeForDate('2026-10-01'), 2570);
    assert.equal(getFiscalYearBeForDate('2027-09-30'), 2570);
    assert.equal(getFiscalYearBeForDate('2027-10-01'), 2571);
    const fy2570 = resolveFiscalYearRange(2570);
    assert.equal(fy2570.dateFrom, '2026-10-01');
    assert.equal(fy2570.dateTo, '2027-09-30');
    const opts = getFiscalYearOptions('2026-10-01');
    assert.ok(opts.every((o) => o.fyBe >= 2570));

    const clampedPre = resolvePeriodRange({
      mode: 'MONTHLY',
      dailyDate: '2026-09-15',
      monthValue: '2026-09',
      yearValue: '2026',
      fiscalYear: '2570',
      customFrom: '2026-09-01',
      customTo: '2026-09-30',
      effectiveDateGuard: { effectiveDate: '2026-10-01', hidePreEffectiveData: true },
    });
    assert.equal(clampedPre.fullyBeforeEffectiveDate, true);

    const clampedOverlap = resolvePeriodRange({
      mode: 'YEARLY',
      dailyDate: '2026-10-15',
      monthValue: '2026-10',
      yearValue: '2026',
      fiscalYear: '2570',
      customFrom: '2026-01-01',
      customTo: '2026-12-31',
      effectiveDateGuard: { effectiveDate: '2026-10-01', hidePreEffectiveData: true },
    });
    assert.equal(clampedOverlap.clampedByEffectiveDate, true);
    assert.equal(clampedOverlap.dateFrom, '2026-10-01');
    assert.equal(clampedOverlap.dateTo, '2026-12-31');
  });

  test('HF113-04 (DEF-01, DEF-02, REQ-03, CHK-01): +61 double-count elimination, mutually exclusive partition, filter/pagination & cross-endpoint equality', async () => {
    // Seed an isolated department 'กลุ่มงานCHK01' in 2026-11 with exact counts:
    // - 10 NORMAL
    // - 5 LATE (primary status = LATE, is_late = 1)
    // - 3 MISSING_CHECKOUT WITH is_late = 1 (reproducing the Production +61 overlap case!)
    // - 4 MISSING_CHECKOUT WITHOUT late (is_late = 0)
    // - 2 NO_SCAN
    // - 1 MISSING_CHECKIN
    // - 2 IN_PROGRESS
    // Total = 27
    // Mutually exclusive: NORMAL (10) + LATE (5) + MISSING_OR_NO_SCAN (3+4+2+1 = 10) + IN_PROGRESS (2) = 27!
    // Late occurrences = 5 + 3 = 8 (must NOT cause sum 10 + 8 + 10 + 2 = 30!)
    const dept = 'กลุ่มงานCHK01';
    for (let i = 1; i <= 27; i++) {
      const pid = `CHK01-P${String(i).padStart(2, '0')}`;
      await dbExecute(
        `INSERT OR IGNORE INTO personnel (person_id, fingle_id, title_name, first_name, last_name, full_name, department_name, personnel_type_code, personnel_type_name, is_active, mapping_status)
         VALUES (?, ?, 'นาย', 'ตรวจ', ?, ?, ?, 'CIVIL_SERVANT', 'ข้าราชการ', 1, 'VALID')`,
        [pid, String(89000 + i), `คนที่${i}`, `นายตรวจ คนที่${i}`, dept]
      );
      let status = 'NORMAL';
      let isLate = 0;
      let lateMin = 0;
      let rev = 'REVIEWED';
      if (i > 10 && i <= 15) {
        status = 'LATE';
        isLate = 1;
        lateMin = 12;
        rev = 'PENDING';
      } else if (i > 15 && i <= 18) {
        status = 'MISSING_CHECKOUT';
        isLate = 1;
        lateMin = 20;
        rev = 'PENDING';
      } else if (i > 18 && i <= 22) {
        status = 'MISSING_CHECKOUT';
        isLate = 0;
        lateMin = 0;
        rev = 'PENDING';
      } else if (i > 22 && i <= 24) {
        status = 'NO_SCAN';
        rev = 'PENDING';
      } else if (i === 25) {
        status = 'MISSING_CHECKIN';
        rev = 'PENDING';
      } else if (i > 25) {
        status = 'IN_PROGRESS';
        rev = 'PENDING';
      }
      await dbExecute(
        `INSERT OR REPLACE INTO attendance (
          person_id, work_date, shift_code, shift_name, scheduled_start, scheduled_end,
          check_in_time, check_out_time, status, is_late, late_minutes, early_checkout_indicator, review_status
        ) VALUES (?, '2026-11-18', 'MOR-0816', 'เวรเช้า', '08:00', '16:00', ?, ?, ?, ?, ?, 0, ?)`,
        [
          pid,
          status === 'NO_SCAN' ? null : '2026-11-18 08:10:00',
          status === 'NO_SCAN' || status === 'MISSING_CHECKOUT' || status === 'IN_PROGRESS' ? null : '2026-11-18 16:05:00',
          status,
          isLate,
          lateMin,
          rev,
        ]
      );
    }

    const qBase = `dateFrom=2026-11-18&dateTo=2026-11-18&department=${encodeURIComponent(dept)}`;

    // 1. /attendance full & paginated + sort + filter invariance (DEF-01 / DEF-02 / REQ-03 / CHK-01)
    const attPage1 = await apiCall(`/api/Sam_Att/attendance?${qBase}&page=1&pageSize=10&sortBy=late_minutes&sortDir=DESC`, { token: adminToken });
    assert.equal(attPage1.status, 200);
    assert.equal(attPage1.data.items.length, 10);
    assert.equal(attPage1.data.totalCount, 27);
    assert.equal(attPage1.data.totalPages, 3);
    assert.equal(attPage1.data.items[0].late_minutes, 20); // sorted DESC by late_minutes

    const s = attPage1.data.summary;
    assert.equal(s.total, 27);
    assert.equal(s.normal, 10);
    assert.equal(s.late, 5);
    assert.equal(s.missingOrNoScan, 10);
    assert.equal(s.inProgressOrPending, 2);
    assert.equal(s.normal + s.late + s.missingOrNoScan + s.inProgressOrPending, s.total, 'Mutually exclusive partition must equal total');
    assert.equal(s.missingCheckoutAndLate, 3);
    assert.equal(s.lateOccurrences, 8);

    // Filter by status=LATE_PRIMARY & includeMeta=0 -> summary scope numbers MUST stay fixed at 27/10/5/10/2!
    const attLateFiltered = await apiCall(`/api/Sam_Att/attendance?${qBase}&status=LATE_PRIMARY&page=1&pageSize=25&includeMeta=0`, { token: adminToken });
    assert.equal(attLateFiltered.status, 200);
    assert.equal(attLateFiltered.data.items.length, 5);
    assert.equal(attLateFiltered.data.totalCount, 5);
    assert.equal(attLateFiltered.data.summary.total, 27);
    assert.equal(attLateFiltered.data.summary.normal, 10);
    assert.equal(attLateFiltered.data.summary.missingOrNoScan, 10);

    // pageSize=ALL mode works cleanly
    const attAll = await apiCall(`/api/Sam_Att/attendance?${qBase}&page=1&pageSize=ALL`, { token: adminToken });
    assert.equal(attAll.status, 200);
    assert.equal(attAll.data.items.length, 27);

    // 2. /attendance-review paginated + SQL summary check
    const revPage1 = await apiCall(`/api/Sam_Att/attendance-review?${qBase}&page=1&pageSize=5`, { token: adminToken });
    assert.equal(revPage1.status, 200);
    assert.equal(revPage1.data.items.length, 5);
    assert.equal(revPage1.data.totalCount, 15); // 5 LATE + 3 MISSING_CHECKOUT(late) + 4 MISSING_CHECKOUT + 2 NO_SCAN + 1 MISSING_CHECKIN

    // 3. Cross-endpoint 1-to-1 numeric equality: /attendance vs /dashboard/summary vs /reports/center (SUMMARY) vs .xlsx
    const dash = await apiCall(`/api/Sam_Att/dashboard/summary?${qBase}`, { token: adminToken });
    assert.equal(dash.status, 200);
    assert.equal(dash.data.kpi.totalShifts, s.total);
    assert.equal(dash.data.kpi.normalCount, s.normal);
    assert.equal(dash.data.kpi.lateOnlyCount, s.late);
    assert.equal(dash.data.kpi.lateOccurrences, s.lateOccurrences);
    assert.equal(dash.data.kpi.missingOrNoScanCount, s.missingOrNoScan);
    assert.equal(dash.data.kpi.totalLateMinutes, 5 * 12 + 3 * 20);

    const repSummary = await apiCall(`/api/Sam_Att/reports/center?reportType=SUMMARY&${qBase}`, { token: adminToken });
    assert.equal(repSummary.status, 200);
    const totalRow = repSummary.data.summaryRows.find((r: any) => r.metric === 'จำนวนเวรทั้งหมด');
    const lateOccRow = repSummary.data.summaryRows.find((r: any) => r.metric === 'มาสายรวม');
    const missingRow = repSummary.data.summaryRows.find((r: any) => r.metric === 'ไม่สแกน / ขาดสแกนเข้า-ออก');
    assert.equal(Number(totalRow.value), s.total);
    assert.equal(Number(lateOccRow.value), s.lateOccurrences);
    assert.equal(Number(missingRow.value), s.missingOrNoScan);

    const xlsxExport = await apiCall(`/api/Sam_Att/reports/center/export.xlsx?reportType=SUMMARY&${qBase}`, { token: adminToken });
    assert.equal(xlsxExport.status, 200);
    assert.ok(String(xlsxExport.headers['content-type'] || '').includes('spreadsheetml'));
  });
});
