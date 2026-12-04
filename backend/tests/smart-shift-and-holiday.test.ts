/**
 * ============================================================================
 * HOTFIX #22 FINAL — SMART SHIFT & HOLIDAY MANAGEMENT Test Suite
 * ไฟล์: backend/tests/smart-shift-and-holiday.test.ts
 * ============================================================================
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const TEST_RUN_ID = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const TEST_DB_PATH = path.join(os.tmpdir(), `sam_att_hf22_smart_${TEST_RUN_ID}.sqlite`);

process.env.NODE_ENV = 'test';
process.env.DB_ENGINE = 'sqlite';
process.env.DEMO_MODE_ENABLED = 'true';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'DEMO';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_PATH;
process.env.JWT_SECRET = 'hf22_smart_shift_holiday_jwt_secret_min_32_chars_2026';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'hf22_smart_shift_scanner_token_min_24_chars';

import {
  resetSqliteInstanceForTests,
  runMigrations,
  ensureBaselineSystemCatalog,
  seedDemoSyntheticData,
  dbQuery,
  dbExecute,
} from '../src/database/adapter.ts';
import { createExpressApp } from '../src/app.ts';
import { reprocessAttendanceRange } from '../src/modules/attendance/processor.ts';
import { evaluateCompletenessSnapshot } from '../src/modules/attendance/completeness.ts';
import {
  loadHospitalHolidaysForRange,
  resolveHolidayForPersonDate,
} from '../src/modules/holidays/service.ts';
import {
  setHolidayDnsLookupForTests,
  setHolidayHttpFetcherForTests,
} from '../src/modules/holidays/syncService.ts';
import {
  loadActiveWorkSchedulePolicies,
  resolveEffectiveDailyScheduleUnified,
  resolveWorkPolicyHierarchy,
} from '../src/modules/shifts/resolver.ts';
import { buildXlsxBufferFromRows } from '../src/utils/xlsx.ts';
import { buildCompactMonthlyCellViewModel } from '../../frontend/src/utils/shiftDisplay.ts';

let serverUrl = '';

async function apiCall(
  endpoint: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: any; headers: Headers; rawBuffer: Buffer }> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const res = await fetch(`${serverUrl}${endpoint}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const ab = await res.arrayBuffer();
  const rawBuffer = Buffer.from(ab);
  const text = rawBuffer.toString('utf8');
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {
    // plain text / binary fallback
  }
  return { status: res.status, data, headers: res.headers, rawBuffer };
}

test('HOTFIX #22 FINAL — Work Schedule Policies, Smart Scheduling, Scoped Holidays & Governance', async (t) => {
  resetSqliteInstanceForTests(TEST_DB_PATH);
  await runMigrations();
  await ensureBaselineSystemCatalog();
  await seedDemoSyntheticData();

  const app = createExpressApp();
  const srv = await new Promise<import('http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = srv.address() as AddressInfo;
  serverUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const adminLogin = await apiCall('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'Admin@SamAtt2026' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken: string = adminLogin.data.token;

    const staffLogin = await apiCall('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'hrstaff', password: 'Staff@SamAtt2026' },
    });
    assert.equal(staffLogin.status, 200);
    const staffToken: string = staffLogin.data.token;

    // Seed isolated personnel + shifts in 2097-04..2097-06 and closed period 2097-03
    await dbExecute(
      `INSERT OR IGNORE INTO shifts (shift_code, shift_name, shift_category, start_time, end_time, grace_minutes, cutoff_time, is_cross_midnight, is_active)
       VALUES
         ('HF22_MOR', 'เวรเช้า HF22', 'MORNING', '08:00', '16:00', 15, '11:00', 0, 1),
         ('HF22_AFT', 'เวรบ่าย HF22', 'AFTERNOON', '16:00', '00:00', 15, '19:00', 1, 1),
         ('HF22_NIG', 'เวรดึก HF22', 'NIGHT', '00:00', '08:00', 15, '03:00', 0, 1),
         ('HF22_N_OVER', 'เวรดึกข้ามคืน HF22', 'NIGHT', '20:00', '08:00', 15, '23:00', 1, 1)`
    );
    const shiftRows = await dbQuery<{ id: number; shift_code: string }>(
      `SELECT id, shift_code FROM shifts WHERE shift_code LIKE 'HF22_%'`
    );
    const shiftIdByCode = new Map(shiftRows.map((r) => [r.shift_code, Number(r.id)]));
    const morShiftId = shiftIdByCode.get('HF22_MOR')!;
    const aftShiftId = shiftIdByCode.get('HF22_AFT')!;
    const nigShiftId = shiftIdByCode.get('HF22_NIG')!;
    const crossNightShiftId = shiftIdByCode.get('HF22_N_OVER')!;

    await dbExecute(
      `INSERT OR IGNORE INTO personnel (
        person_id, fingle_id, first_name, last_name, full_name, department_name, work_group_name,
        personnel_type_code, personnel_type_name, mapping_status, is_active
      ) VALUES
        ('HF22_DOC_FIXED', '92201', 'ประจำ', 'ทดสอบ', 'พญ.ประจำ ทดสอบ', 'กลุ่มงานบริหารHF22', 'กลุ่มบริหารจัดการ', 'CIVIL_SERVANT', 'ข้าราชการ', 'VALID', 1),
        ('HF22_NUR_SHIFT1', '92202', 'พยาบาลหนึ่ง', 'ทดสอบ', 'พว.พยาบาลหนึ่ง ทดสอบ', 'กลุ่มงานพยาบาลHF22', 'กลุ่มการพยาบาล', 'CIVIL_SERVANT', 'ข้าราชการ', 'VALID', 1),
        ('HF22_NUR_SHIFT2', '92203', 'พยาบาลสอง', 'ทดสอบ', 'พว.พยาบาลสอง ทดสอบ', 'กลุ่มงานพยาบาลHF22', 'กลุ่มการพยาบาล', 'PUBLIC_HEALTH_EMP', 'พนักงานกระทรวงสาธารณสุข', 'VALID', 1),
        ('HF22_NUR_HEAD_FIX', '92204', 'หัวหน้าตึก', 'ทดสอบ', 'พว.หัวหน้าตึก ทดสอบ', 'กลุ่มงานพยาบาลHF22', 'กลุ่มการพยาบาล', 'CIVIL_SERVANT', 'ข้าราชการ', 'VALID', 1),
        ('HF22_LEG_WAIT', '92205', 'รอยืนยัน', 'ทดสอบ', 'นายรอยืนยัน ทดสอบ', 'กลุ่มงานคลังHF22', 'กลุ่มสนับสนุน', 'TEMP_EMPLOYEE', 'ลูกจ้างชั่วคราว', 'VALID', 1)`
    );

    await dbExecute(
      `INSERT OR IGNORE INTO fingerprint_mappings (
        person_id, fingle_id, effective_from, source, created_by
      ) VALUES
        ('HF22_DOC_FIXED', '92201', '2097-01-01', 'TEST', 'admin'),
        ('HF22_NUR_SHIFT1', '92202', '2097-01-01', 'TEST', 'admin'),
        ('HF22_NUR_HEAD_FIX', '92204', '2097-01-01', 'TEST', 'admin')`
    );

    // Closed period 2097-03 to test closed-period locks cleanly without touching existing months
    await dbExecute(
      `INSERT OR IGNORE INTO attendance_periods (period_ym, status, closed_by, closed_at)
       VALUES ('2097-03', 'CLOSED', 'admin', CURRENT_TIMESTAMP)`
    );

    await t.test('1. Work Schedule Policies Hierarchy (PERSONNEL > DEPARTMENT > HOSPITAL), Revert & Deactivate', async () => {
      // Initial list
      const initialList = await apiCall('/api/Sam_Att/shifts/work-policies', {
        token: staffToken,
      });
      assert.equal(initialList.status, 200);
      assert.ok(Array.isArray(initialList.data.items));
      assert.ok(Array.isArray(initialList.data.legacyCandidates));
      assert.ok(initialList.data.coverageSummary.totalActivePersonnel >= 5);

      // HOSPITAL FIXED policy (Mon-Fri, respect holidays = true)
      const hospPreview = await apiCall('/api/Sam_Att/shifts/work-policies/preview', {
        method: 'POST',
        token: staffToken,
        body: {
          scopeLevel: 'HOSPITAL',
          scheduleMode: 'FIXED',
          defaultShiftId: morShiftId,
          workdays: '1,2,3,4,5',
          respectHospitalHolidays: true,
          effectiveFrom: '2097-04-01',
        },
      });
      assert.equal(hospPreview.status, 200);
      assert.equal(hospPreview.data.canProceed, true);

      // Saving without confirmPolicyChange must return 400
      const noConfirm = await apiCall('/api/Sam_Att/shifts/work-policies', {
        method: 'POST',
        token: staffToken,
        body: {
          scopeLevel: 'HOSPITAL',
          scheduleMode: 'FIXED',
          defaultShiftId: morShiftId,
          workdays: '1,2,3,4,5',
          respectHospitalHolidays: true,
          effectiveFrom: '2097-04-01',
        },
      });
      assert.equal(noConfirm.status, 400);

      const hospCreate = await apiCall('/api/Sam_Att/shifts/work-policies', {
        method: 'POST',
        token: staffToken,
        body: {
          scopeLevel: 'HOSPITAL',
          scheduleMode: 'FIXED',
          defaultShiftId: morShiftId,
          workdays: '1,2,3,4,5',
          respectHospitalHolidays: true,
          effectiveFrom: '2097-04-01',
          notes: 'นโยบายหลักโรงพยาบาล 08:00-16:00 จ.-ศ.',
          confirmPolicyChange: true,
        },
      });
      assert.equal(hospCreate.status, 201);
      const hospPolicyId = Number(hospCreate.data.id);

      // Overlap check on same scope + date range -> 409
      const hospOverlap = await apiCall('/api/Sam_Att/shifts/work-policies', {
        method: 'POST',
        token: staffToken,
        body: {
          scopeLevel: 'HOSPITAL',
          scheduleMode: 'FIXED',
          defaultShiftId: morShiftId,
          workdays: '1,2,3,4,5',
          respectHospitalHolidays: true,
          effectiveFrom: '2097-04-15',
          confirmPolicyChange: true,
        },
      });
      assert.equal(hospOverlap.status, 409);
      assert.equal(hospOverlap.data.error, 'POLICY_DATE_OVERLAP');

      // DEPARTMENT SHIFT policy for กลุ่มงานพยาบาลHF22
      const deptCreate = await apiCall('/api/Sam_Att/shifts/work-policies', {
        method: 'POST',
        token: staffToken,
        body: {
          scopeLevel: 'DEPARTMENT',
          departmentName: 'กลุ่มงานพยาบาลHF22',
          scheduleMode: 'SHIFT',
          effectiveFrom: '2097-04-01',
          notes: 'พยาบาลขึ้นเวร 3 ผลัด',
          confirmPolicyChange: true,
        },
      });
      assert.equal(deptCreate.status, 201);

      // PERSONNEL FIXED override for HF22_NUR_HEAD_FIX (respects hospital holidays = false)
      const headCreate = await apiCall('/api/Sam_Att/shifts/work-policies', {
        method: 'POST',
        token: staffToken,
        body: {
          scopeLevel: 'PERSONNEL',
          personId: 'HF22_NUR_HEAD_FIX',
          scheduleMode: 'FIXED',
          defaultShiftId: morShiftId,
          workdays: '1,2,3,4,5,6',
          respectHospitalHolidays: false,
          effectiveFrom: '2097-04-01',
          notes: 'หัวหน้าตึกทำงานประจำ จ.-ส.',
          confirmPolicyChange: true,
        },
      });
      assert.equal(headCreate.status, 201);

      // PERSONNEL LEGACY_UNCONFIRMED policy for HF22_LEG_WAIT
      const legCreate = await apiCall('/api/Sam_Att/shifts/work-policies', {
        method: 'POST',
        token: staffToken,
        body: {
          scopeLevel: 'PERSONNEL',
          personId: 'HF22_LEG_WAIT',
          scheduleMode: 'LEGACY_UNCONFIRMED',
          effectiveFrom: '2097-04-01',
          notes: 'รอยืนยันรูปแบบการทำงาน',
          confirmPolicyChange: true,
        },
      });
      assert.equal(legCreate.status, 201);
      const legPolicyId = Number(legCreate.data.id);

      // Verify hierarchical resolution in resolver.ts
      const policies = await loadActiveWorkSchedulePolicies();
      const docPol = resolveWorkPolicyHierarchy({
        personId: 'HF22_DOC_FIXED',
        departmentName: 'กลุ่มงานบริหารHF22',
        workDate: '2097-04-10',
        policies,
      });
      assert.equal(docPol?.scope_level, 'HOSPITAL');
      assert.equal(docPol?.schedule_mode, 'FIXED');

      const nur1Pol = resolveWorkPolicyHierarchy({
        personId: 'HF22_NUR_SHIFT1',
        departmentName: 'กลุ่มงานพยาบาลHF22',
        workDate: '2097-04-10',
        policies,
      });
      assert.equal(nur1Pol?.scope_level, 'DEPARTMENT');
      assert.equal(nur1Pol?.schedule_mode, 'SHIFT');

      const headPol = resolveWorkPolicyHierarchy({
        personId: 'HF22_NUR_HEAD_FIX',
        departmentName: 'กลุ่มงานพยาบาลHF22',
        workDate: '2097-04-10',
        policies,
      });
      assert.equal(headPol?.scope_level, 'PERSONNEL');
      assert.equal(headPol?.schedule_mode, 'FIXED');
      assert.equal(headPol?.respect_hospital_holidays, 0);

      // Verify GET /shift-assignments works cleanly with closed period 2097-03 included
      const saWithClosed = await apiCall(
        '/api/Sam_Att/shift-assignments?dateFrom=2097-03-28&dateTo=2097-04-30',
        { token: staffToken }
      );
      assert.equal(saWithClosed.status, 200);
      assert.ok(Array.isArray(saWithClosed.data.closedPeriods));
      assert.ok(
        saWithClosed.data.closedPeriods.some(
          (cp: any) => cp === '2097-03' || cp?.periodYm === '2097-03'
        ),
        'closedPeriods must contain 2097-03 without crashing on findClosedPeriodsInDates'
      );

      const saActiveApr = await apiCall(
        '/api/Sam_Att/shift-assignments?dateFrom=2097-04-01&dateTo=2097-04-30',
        { token: staffToken }
      );
      assert.equal(saActiveApr.status, 200);
      assert.equal(saActiveApr.data.effectivePolicies['HF22_NUR_SHIFT1']?.scheduleMode, 'SHIFT');
      assert.equal(saActiveApr.data.effectivePolicies['HF22_DOC_FIXED']?.scheduleMode, 'FIXED');
      assert.equal(saActiveApr.data.effectivePolicies['HF22_LEG_WAIT']?.scheduleMode, 'LEGACY_UNCONFIRMED');

      // Revert HF22_NUR_HEAD_FIX back to parent DEPARTMENT SHIFT, then verify inheritance, then recreate for later test
      const revertRes = await apiCall('/api/Sam_Att/shifts/work-policies/revert-to-parent', {
        method: 'POST',
        token: staffToken,
        body: { scopeLevel: 'PERSONNEL', personId: 'HF22_NUR_HEAD_FIX', reason: 'ทดสอบคืนค่าสืบทอด' },
      });
      assert.equal(revertRes.status, 200);
      assert.equal(revertRes.data.deactivatedCount, 1);
      const afterRevertPolicies = await loadActiveWorkSchedulePolicies();
      const headAfterRevert = resolveWorkPolicyHierarchy({
        personId: 'HF22_NUR_HEAD_FIX',
        departmentName: 'กลุ่มงานพยาบาลHF22',
        workDate: '2097-04-10',
        policies: afterRevertPolicies,
      });
      assert.equal(headAfterRevert?.scope_level, 'DEPARTMENT');
      assert.equal(headAfterRevert?.schedule_mode, 'SHIFT');

      // Restore personal policy on HF22_NUR_HEAD_FIX for holiday tests below
      const reHeadCreate = await apiCall('/api/Sam_Att/shifts/work-policies', {
        method: 'POST',
        token: staffToken,
        body: {
          scopeLevel: 'PERSONNEL',
          personId: 'HF22_NUR_HEAD_FIX',
          scheduleMode: 'FIXED',
          defaultShiftId: morShiftId,
          workdays: '1,2,3,4,5,6',
          respectHospitalHolidays: false,
          effectiveFrom: '2097-04-01',
          confirmPolicyChange: true,
        },
      });
      assert.equal(reHeadCreate.status, 201);

      // Deactivate legacy policy then restore via Legacy Transition Wizard preview & confirm
      const deactRes = await apiCall(`/api/Sam_Att/shifts/work-policies/${legPolicyId}/deactivate`, {
        method: 'POST',
        token: staffToken,
        body: { reason: 'ทดสอบปิดนโยบาย' },
      });
      assert.equal(deactRes.status, 200);

      // Legacy Transition Preview + Confirm on TEMP_EMPLOYEE -> assigns to uncovered TEMP_EMPLOYEE only
      const ltPreview = await apiCall('/api/Sam_Att/shifts/work-policies/legacy-transition/preview', {
        method: 'POST',
        token: staffToken,
        body: {
          items: [
            {
              personnelTypeCode: 'TEMP_EMPLOYEE',
              scheduleMode: 'SHIFT',
              effectiveFrom: '2097-04-01',
            },
          ],
        },
      });
      assert.equal(ltPreview.status, 200);
      assert.equal(ltPreview.data.canProceed, true);
      assert.ok(ltPreview.data.plan[0].targetPersonnelIds.includes('HF22_LEG_WAIT'));

      const ltConfirm = await apiCall('/api/Sam_Att/shifts/work-policies/legacy-transition/confirm', {
        method: 'POST',
        token: staffToken,
        body: {
          confirmTransition: true,
          items: [
            {
              personnelTypeCode: 'TEMP_EMPLOYEE',
              scheduleMode: 'SHIFT',
              effectiveFrom: '2097-04-01',
            },
          ],
        },
      });
      assert.equal(ltConfirm.status, 200);
      assert.ok(ltConfirm.data.createdCount >= 1);

      // Keep hospital policy & clean up HF22_LEG_WAIT back to LEGACY_UNCONFIRMED for completeness tests
      await apiCall('/api/Sam_Att/shifts/work-policies/revert-to-parent', {
        method: 'POST',
        token: staffToken,
        body: { scopeLevel: 'PERSONNEL', personId: 'HF22_LEG_WAIT' },
      });
      await apiCall('/api/Sam_Att/shifts/work-policies', {
        method: 'POST',
        token: staffToken,
        body: {
          scopeLevel: 'PERSONNEL',
          personId: 'HF22_LEG_WAIT',
          scheduleMode: 'LEGACY_UNCONFIRMED',
          effectiveFrom: '2097-04-01',
          confirmPolicyChange: true,
        },
      });
      assert.ok(hospPolicyId > 0);
    });

    await t.test('2. SHIFT vs FIXED vs LEGACY_UNCONFIRMED Processing & Completeness Rules + Scoped Holidays', async () => {
      // 2097-04-13 is Tuesday (Songkran national holiday), 2097-04-12 is Monday (working day), 2097-04-17 is Saturday (weekend)
      const holidayNational = await apiCall('/api/Sam_Att/holidays', {
        method: 'POST',
        token: staffToken,
        body: {
          holidayDate: '2097-04-13',
          holidayName: 'วันสงกรานต์ HF22',
          category: 'NATIONAL',
          scopeType: 'ALL',
          overridePolicy: 'EXEMPT',
        },
      });
      assert.equal(holidayNational.status, 201);

      // Scoped DEPARTMENT holiday on 2097-04-12 ONLY for กลุ่มงานบริหารHF22
      const holidayDept = await apiCall('/api/Sam_Att/holidays', {
        method: 'POST',
        token: staffToken,
        body: {
          holidayDate: '2097-04-12',
          holidayName: 'อบรมกลุ่มงานบริหาร HF22',
          category: 'SPECIAL',
          scopeType: 'DEPARTMENT',
          departmentName: 'กลุ่มงานบริหารHF22',
          overridePolicy: 'EXEMPT',
        },
      });
      assert.equal(holidayDept.status, 201);

      // Verify PERSON > DEPARTMENT > ALL priority with a PERSON WORK_WITH_OT override on 2097-04-13
      const holidayPerson = await apiCall('/api/Sam_Att/holidays', {
        method: 'POST',
        token: staffToken,
        body: {
          holidayDate: '2097-04-13',
          holidayName: 'เวรฉุกเฉิน OT สงกรานต์',
          category: 'SPECIAL',
          scopeType: 'PERSON',
          personId: 'HF22_DOC_FIXED',
          overridePolicy: 'WORK_WITH_OT',
        },
      });
      assert.equal(holidayPerson.status, 201);

      const rangeHolidays = await loadHospitalHolidaysForRange('2097-04-12', '2097-04-17');
      const docOnSongkran = resolveHolidayForPersonDate({
        workDate: '2097-04-13',
        personId: 'HF22_DOC_FIXED',
        departmentName: 'กลุ่มงานบริหารHF22',
        holidays: rangeHolidays,
      });
      assert.equal(docOnSongkran?.scope_type, 'PERSON');
      assert.equal(docOnSongkran?.override_policy, 'WORK_WITH_OT');

      // Explicitly schedule HF22_NUR_SHIFT1 on Saturday 2097-04-17 AND on National Holiday 2097-04-13
      // While leaving HF22_NUR_SHIFT2 UNSCHEDULED on 2097-04-12..2097-04-17
      const manualShiftAssign = await apiCall('/api/Sam_Att/shift-assignments/daily-cell-sync', {
        method: 'POST',
        token: staffToken,
        body: {
          personId: 'HF22_NUR_SHIFT1',
          workDate: '2097-04-13',
          selectedTemplateIds: [morShiftId],
          reason: 'ขึ้นเวรวันสงกรานต์',
        },
      });
      assert.equal(manualShiftAssign.status, 200);

      const satShiftAssign = await apiCall('/api/Sam_Att/shift-assignments/daily-cell-sync', {
        method: 'POST',
        token: staffToken,
        body: {
          personId: 'HF22_NUR_SHIFT1',
          workDate: '2097-04-17',
          selectedTemplateIds: [morShiftId],
          reason: 'ขึ้นเวรวันเสาร์',
        },
      });
      assert.equal(satShiftAssign.status, 200);

      // Add raw scans for HF22_NUR_SHIFT1 on 2097-04-13 and 2097-04-17 so they match cleanly
      const scanEvents = [
        { ts: '2097-04-13 07:55:00', inOut: 0, key: `hf22_s1_${TEST_RUN_ID}` },
        { ts: '2097-04-13 16:05:00', inOut: 1, key: `hf22_s2_${TEST_RUN_ID}` },
        { ts: '2097-04-17 07:50:00', inOut: 0, key: `hf22_s3_${TEST_RUN_ID}` },
        { ts: '2097-04-17 16:10:00', inOut: 1, key: `hf22_s4_${TEST_RUN_ID}` },
      ];
      for (const ev of scanEvents) {
        const ins = await dbExecute(
          `INSERT INTO raw_scans (
            event_dedup_key, machine_no, enroll_number, scan_date_time, canonical_bkk_time,
            verify_mode, in_out_mode, work_code, raw_payload_json, matched_person_id, mapping_state
          ) VALUES (?, 99, '92202', ?, ?, 1, ?, 0, '{}', 'HF22_NUR_SHIFT1', 'MATCHED')`,
          [ev.key, ev.ts, ev.ts, ev.inOut]
        );
        await dbExecute(
          `INSERT INTO raw_scan_mappings (
            raw_scan_id, event_dedup_key, enroll_number, matched_person_id, mapping_state
          ) VALUES (?, ?, '92202', 'HF22_NUR_SHIFT1', 'MATCHED')`,
          [Number(ins.insertId), ev.key]
        );
      }

      // Check completeness BEFORE reprocess:
      // - HF22_NUR_SHIFT2 (SHIFT, unscheduled) MUST NOT produce MISSING_ATTENDANCE gaps!
      // - HF22_LEG_WAIT (LEGACY_UNCONFIRMED) MUST NOT produce MISSING_ATTENDANCE gaps!
      // - HF22_DOC_FIXED on 2097-04-12 has DEPT holiday EXEMPT -> NOT expected; on 2097-04-13 has WORK_WITH_OT -> expected!
      const compSnapshot = await evaluateCompletenessSnapshot({
        dateFrom: '2097-04-12',
        dateTo: '2097-04-17',
      });
      const missingForShift2 = compSnapshot.gapItems.filter((g) => g.personId === 'HF22_NUR_SHIFT2');
      assert.equal(missingForShift2.length, 0, 'Unscheduled SHIFT worker must not produce missing attendance gaps');
      const missingForLegWait = compSnapshot.gapItems.filter((g) => g.personId === 'HF22_LEG_WAIT');
      assert.equal(missingForLegWait.length, 0, 'LEGACY_UNCONFIRMED worker must not produce missing attendance gaps');

      // Reprocess attendance 2097-04-12..2097-04-17 with referenceNowBkk past range cutoff
      await reprocessAttendanceRange({
        dateFrom: '2097-04-12',
        dateTo: '2097-04-17',
        referenceNowBkk: '2097-04-20 23:59:59',
        actorUsername: 'admin',
        actorRole: 'ADMIN',
        requestId: `hf22-rep-${TEST_RUN_ID}`,
        ipAddress: '127.0.0.1',
      });

      // Verify HF22_NUR_SHIFT2 and HF22_LEG_WAIT have 0 attendance rows (NOT NO_SCAN / ABSENT!)
      const nur2Att = await dbQuery<{ id: number; status: string }>(
        `SELECT id, status FROM attendance WHERE person_id = 'HF22_NUR_SHIFT2' AND work_date >= '2097-04-12' AND work_date <= '2097-04-17'`
      );
      assert.equal(nur2Att.length, 0, 'SHIFT person with no roster must not get NO_SCAN/ABSENT');

      const legAtt = await dbQuery<{ id: number; status: string }>(
        `SELECT id, status FROM attendance WHERE person_id = 'HF22_LEG_WAIT' AND work_date >= '2097-04-12' AND work_date <= '2097-04-17'`
      );
      assert.equal(legAtt.length, 0, 'LEGACY_UNCONFIRMED person must not get NO_SCAN/ABSENT');

      // Verify HF22_DOC_FIXED has 0 attendance on 2097-04-12 due to scoped DEPARTMENT EXEMPT holiday
      const docDeptHolidayAtt = await dbQuery<{ work_date: string; status: string }>(
        `SELECT work_date, status FROM attendance WHERE person_id = 'HF22_DOC_FIXED' AND work_date = '2097-04-12'`
      );
      assert.equal(docDeptHolidayAtt.length, 0, 'Scoped DEPARTMENT EXEMPT holiday must exempt department FIXED staff');

      // Verify HF22_NUR_SHIFT1 got ON_TIME / NORMAL attendance on both 2097-04-13 (Songkran) & 2097-04-17 (Saturday)
      const nur1Att = await dbQuery<{ work_date: string; status: string; attendance_status: string }>(
        `SELECT work_date, status, attendance_status FROM attendance
         WHERE person_id = 'HF22_NUR_SHIFT1' AND work_date IN ('2097-04-13', '2097-04-17')
         ORDER BY work_date ASC`
      );
      assert.equal(nur1Att.length, 2, 'SHIFT person with explicit roster on holiday & weekend must be processed normally');

      // Verify HF22_NUR_HEAD_FIX (FIXED with respect_hospital_holidays=0) STILL gets expected shift on 2097-04-13 even though it's an ALL EXEMPT holiday!
      const headAttSongkran = await dbQuery<{ work_date: string; status: string }>(
        `SELECT work_date, status FROM attendance WHERE person_id = 'HF22_NUR_HEAD_FIX' AND work_date = '2097-04-13'`
      );
      assert.equal(headAttSongkran.length, 1, 'FIXED policy with respectHospitalHolidays=false ignores ALL EXEMPT holiday');
    });

    await t.test('3. Smart Scheduling: Rotating Pattern (Cross-Midnight + Rest-Gap Warning), Copy-Month & XLSX Export', async () => {
      // Rotating Pattern: Morning -> Afternoon -> Night -> OFF x2 (5-day cycle) across 2 nurses, staggered 1 day, on 2097-05-01..2097-05-10
      const rotPreview = await apiCall('/api/Sam_Att/shift-assignments/rotating-pattern/preview', {
        method: 'POST',
        token: staffToken,
        body: {
          personIds: ['HF22_NUR_SHIFT1', 'HF22_NUR_SHIFT2'],
          startDate: '2097-05-01',
          endDate: '2097-05-10',
          cycleOffsetDays: 0,
          staggerOffsetDaysPerPerson: 1,
          conflictStrategy: 'SKIP_CONFLICTS',
          clearOffDays: true,
          steps: [
            { type: 'SHIFT', shiftId: morShiftId, days: 1 },
            { type: 'SHIFT', shiftId: aftShiftId, days: 1 },
            { type: 'SHIFT', shiftId: nigShiftId, days: 1 },
            { type: 'OFF', days: 2 },
          ],
        },
      });
      assert.equal(rotPreview.status, 200);
      assert.equal(rotPreview.data.summary.totalDates, 10);
      assert.equal(rotPreview.data.summary.personnelCount, 2);
      assert.equal(rotPreview.data.summary.shiftCellsReady, 12); // 6 shift days per nurse x 2
      assert.equal(rotPreview.data.summary.offCellsCount, 8); // 4 off days per nurse x 2
      // Afternoon ends at 24:00 (=00:00 next day) immediately followed by Night 00:00 -> 0h rest gap warning (<11h)!
      assert.ok(
        rotPreview.data.advisoryWarnings.some((w: any) => w.warningType === 'LOW_REST_GAP'),
        'Should produce LOW_REST_GAP advisory warning when consecutive shifts have < 11 hours rest'
      );

      // Cross-midnight overlap detection in rotating pattern:
      // crossNightShiftId (20:00-08:00 +1d) on Day D followed by morShiftId (08:00-16:00) on Day D+1 is [20:00,08:00) vs [08:00,16:00) -> boundary touching = NO OVERLAP
      // Whereas crossNightShiftId (20:00-08:00) followed by crossNightShiftId next day? No overlap.
      // What about crossNightShiftId (20:00-08:00) followed by 00:00-08:00 (nigShiftId)? Overlaps 00:00..08:00!
      const crossOverlapPreview = await apiCall('/api/Sam_Att/shift-assignments/rotating-pattern/preview', {
        method: 'POST',
        token: staffToken,
        body: {
          personIds: ['HF22_NUR_SHIFT1'],
          startDate: '2097-05-01',
          endDate: '2097-05-04',
          conflictStrategy: 'SKIP_CONFLICTS',
          clearOffDays: false,
          steps: [
            { type: 'SHIFT', shiftId: crossNightShiftId, days: 1 },
            { type: 'SHIFT', shiftId: nigShiftId, days: 1 },
          ],
        },
      });
      assert.equal(crossOverlapPreview.status, 200);
      assert.ok(
        crossOverlapPreview.data.items.some((i: any) => i.status === 'CONFLICT_OVERLAP'),
        'Cross-midnight 20:00-08:00 on D must detect CONFLICT_OVERLAP with 00:00-08:00 on D+1'
      );

      // Confirm Rotating Pattern in 2097-05
      const rotConfirm = await apiCall('/api/Sam_Att/shift-assignments/rotating-pattern/confirm', {
        method: 'POST',
        token: staffToken,
        body: {
          personIds: ['HF22_NUR_SHIFT1', 'HF22_NUR_SHIFT2'],
          startDate: '2097-05-01',
          endDate: '2097-05-10',
          cycleOffsetDays: 0,
          staggerOffsetDaysPerPerson: 1,
          conflictStrategy: 'SKIP_CONFLICTS',
          clearOffDays: true,
          steps: [
            { type: 'SHIFT', shiftId: morShiftId, days: 1 },
            { type: 'SHIFT', shiftId: aftShiftId, days: 1 },
            { type: 'SHIFT', shiftId: nigShiftId, days: 1 },
            { type: 'OFF', days: 2 },
          ],
        },
      });
      assert.equal(rotConfirm.status, 200);
      assert.equal(rotConfirm.data.insertedCount, 12);
      assert.equal(rotConfirm.data.offMarkedCount, 8);

      // Rotating Pattern into CLOSED period 2097-03 must return 409 PERIOD_CLOSED
      const rotClosed = await apiCall('/api/Sam_Att/shift-assignments/rotating-pattern/confirm', {
        method: 'POST',
        token: staffToken,
        body: {
          personIds: ['HF22_NUR_SHIFT1'],
          startDate: '2097-03-01',
          endDate: '2097-03-05',
          steps: [{ type: 'SHIFT', shiftId: morShiftId, days: 1 }],
        },
      });
      assert.equal(rotClosed.status, 409);
      assert.equal(rotClosed.data.error, 'PERIOD_CLOSED');

      // Add a May 31 shift to test copying May -> June (June only has 30 days -> SKIPPED_INVALID_DAY)
      const may31Res = await apiCall('/api/Sam_Att/shift-assignments/daily-cell-sync', {
        method: 'POST',
        token: staffToken,
        body: {
          personId: 'HF22_NUR_SHIFT1',
          workDate: '2097-05-31',
          selectedTemplateIds: [morShiftId],
          reason: 'ทดสอบวันที่ 31',
        },
      });
      assert.equal(may31Res.status, 200);

      // Copy-Month Preview (2097-05 -> 2097-06)
      const copyPreview = await apiCall('/api/Sam_Att/shift-assignments/copy-month/preview', {
        method: 'POST',
        token: staffToken,
        body: {
          sourceMonth: '2097-05',
          targetMonth: '2097-06',
          departmentName: 'กลุ่มงานพยาบาลHF22',
          mappingMode: 'DAY_OF_MONTH',
          conflictStrategy: 'SKIP_CONFLICTS',
        },
      });
      assert.equal(copyPreview.status, 200);
      assert.equal(copyPreview.data.summary.readyCount, 12);
      assert.equal(copyPreview.data.summary.skippedInvalidDayCount, 1); // May 31 -> June 31 skipped!

      // Copy-Month Confirm (2097-05 -> 2097-06)
      const copyConfirm = await apiCall('/api/Sam_Att/shift-assignments/copy-month/confirm', {
        method: 'POST',
        token: staffToken,
        body: {
          sourceMonth: '2097-05',
          targetMonth: '2097-06',
          departmentName: 'กลุ่มงานพยาบาลHF22',
          mappingMode: 'DAY_OF_MONTH',
          conflictStrategy: 'SKIP_CONFLICTS',
        },
      });
      assert.equal(copyConfirm.status, 200);
      assert.equal(copyConfirm.data.insertedCount, 12);

      // Copy-Month Confirm into closed 2097-03 -> 409 PERIOD_CLOSED
      const copyClosed = await apiCall('/api/Sam_Att/shift-assignments/copy-month/confirm', {
        method: 'POST',
        token: staffToken,
        body: {
          sourceMonth: '2097-05',
          targetMonth: '2097-03',
          departmentName: 'กลุ่มงานพยาบาลHF22',
          mappingMode: 'DAY_OF_MONTH',
          conflictStrategy: 'SKIP_CONFLICTS',
        },
      });
      assert.equal(copyClosed.status, 409);
      assert.equal(copyClosed.data.error, 'PERIOD_CLOSED');

      // Export Roster XLSX
      const xlsxRes = await apiCall(
        '/api/Sam_Att/shift-assignments/export.xlsx?dateFrom=2097-05-01&dateTo=2097-05-31&department=' +
          encodeURIComponent('กลุ่มงานพยาบาลHF22'),
        { token: staffToken }
      );
      assert.equal(xlsxRes.status, 200);
      assert.ok(
        xlsxRes.headers.get('content-type')?.includes('spreadsheetml.sheet'),
        'Roster export must return XLSX MIME type'
      );
      assert.equal(xlsxRes.rawBuffer.subarray(0, 2).toString('utf8'), 'PK', 'XLSX buffer must start with PK zip signature');
    });

    await t.test('4. Holiday Import Diff Engine (.xlsx/.csv), Approval Workflow, Closed Period Lock & SSRF-Safe Sync', async () => {
      // Download XLSX template & export
      const tplRes = await apiCall('/api/Sam_Att/holidays/import-template.xlsx', { token: staffToken });
      assert.equal(tplRes.status, 200);
      assert.equal(tplRes.rawBuffer.subarray(0, 2).toString('utf8'), 'PK');

      const expRes = await apiCall('/api/Sam_Att/holidays/export.xlsx?year=2097', { token: staffToken });
      assert.equal(expRes.status, 200);
      assert.equal(expRes.rawBuffer.subarray(0, 2).toString('utf8'), 'PK');

      // Build an XLSX import batch containing:
      // 1) NEW holiday on 2097-08-12 (Mother's Day)
      // 2) CHANGED holiday on 2097-04-13 (changed holidayName vs วันสงกรานต์ HF22) + has shift conflict!
      // 3) DUPLICATE within batch on 2097-08-12
      // 4) CONFLICT closed period on 2097-03-03
      // 5) INVALID date on 2097-02-30
      const xlsxBuf = buildXlsxBufferFromRows('Holidays2097', [
        ['holiday_date', 'holiday_name', 'category', 'scope_type', 'department_name', 'person_id', 'override_policy', 'announcement_ref', 'notes'],
        ['2097-08-12', 'วันแม่แห่งชาติ HF22', 'NATIONAL', 'ALL', '', '', 'EXEMPT', 'มติ ครม. 2097', ''],
        ['2097-04-13', 'วันสงกรานต์ (ปรับปรุงชื่อ)', 'NATIONAL', 'ALL', '', '', 'EXEMPT', 'มติ ครม. แก้ไข', ''],
        ['2097-08-12', 'วันแม่แห่งชาติ ซ้ำ', 'NATIONAL', 'ALL', '', '', 'EXEMPT', 'มติ ครม. 2097', ''],
        ['2097-03-03', 'วันมาฆบูชา (งวดปิดรอบ)', 'NATIONAL', 'ALL', '', '', 'EXEMPT', 'มติ ครม.', ''],
        ['2097-02-30', 'วันที่ไม่มีจริง', 'NATIONAL', 'ALL', '', '', 'EXEMPT', '', ''],
      ]);

      const previewRes = await apiCall('/api/Sam_Att/holidays/import/preview', {
        method: 'POST',
        token: staffToken,
        body: {
          mode: 'XLSX',
          targetYearCe: 2097,
          sourceName: 'ประกาศวันหยุดประจำปี 2097',
          announcementRef: 'นร 0505/2097',
          fileBase64: xlsxBuf.toString('base64'),
        },
      });
      assert.equal(previewRes.status, 201);
      const batchId = Number(previewRes.data.batchId);
      assert.equal(previewRes.data.summary.newCount, 1);
      assert.equal(previewRes.data.summary.changedCount, 1);
      assert.equal(previewRes.data.summary.duplicateCount, 1);
      assert.equal(previewRes.data.summary.conflictCount, 1); // closed period 2097-03-03
      assert.equal(previewRes.data.summary.invalidCount, 1); // 2097-02-30

      // Pending holiday MUST NOT appear in active holidays before approval!
      const beforeApproveHolidays = await loadHospitalHolidaysForRange('2097-08-01', '2097-08-31');
      assert.equal(
        beforeApproveHolidays.some((h) => h.holiday_date === '2097-08-12'),
        false,
        'Unapproved staged holiday must NOT affect live calendar before approval'
      );

      // Selective approve: approve only the NEW 2097-08-12 row -> PARTIAL_APPROVED
      const newItem = previewRes.data.items.find((i: any) => i.diffStatus === 'NEW');
      assert.ok(newItem?.id);

      const approveSel = await apiCall(`/api/Sam_Att/holidays/import/${batchId}/approve`, {
        method: 'POST',
        token: staffToken,
        body: { itemIds: [newItem.id] },
      });
      assert.equal(approveSel.status, 200);
      assert.equal(approveSel.data.status, 'PARTIAL_APPROVED');
      assert.equal(approveSel.data.appliedCount, 1);

      const afterApproveHolidays = await loadHospitalHolidaysForRange('2097-08-01', '2097-08-31');
      const approvedMotherDay = afterApproveHolidays.find((h) => h.holiday_date === '2097-08-12');
      assert.ok(approvedMotherDay, 'Approved holiday must now be active');
      assert.equal(approvedMotherDay?.announcement_ref, 'มติ ครม. 2097');
      assert.equal(approvedMotherDay?.approval_status, 'APPROVED');

      // Closed-period item cannot be force-approved
      const closedItem = previewRes.data.items.find((i: any) => i.periodClosed === true);
      assert.ok(closedItem?.id);
      const approveClosed = await apiCall(`/api/Sam_Att/holidays/import/${batchId}/approve`, {
        method: 'POST',
        token: staffToken,
        body: { itemIds: [closedItem.id] },
      });
      assert.equal(approveClosed.status, 409);
      assert.equal(approveClosed.data.error, 'PERIOD_CLOSED');

      // Create & reject a second CSV batch
      const rejectPreview = await apiCall('/api/Sam_Att/holidays/import/preview', {
        method: 'POST',
        token: staffToken,
        body: {
          mode: 'CSV',
          targetYearCe: 2097,
          sourceName: 'ทดสอบปฏิเสธ',
          csvText: 'holiday_date,holiday_name,category,scope_type,override_policy\n2097-10-23,วันปิยมหาราชทดสอบ,NATIONAL,ALL,EXEMPT',
        },
      });
      assert.equal(rejectPreview.status, 201);
      const rejectRes = await apiCall(`/api/Sam_Att/holidays/import/${rejectPreview.data.batchId}/reject`, {
        method: 'POST',
        token: staffToken,
        body: { reason: 'รอตรวจสอบเอกสารเพิ่มเติม' },
      });
      assert.equal(rejectRes.status, 200);
      assert.equal(rejectRes.data.status, 'REJECTED');

      // --- SSRF Protection Tests ---
      setHolidayDnsLookupForTests(async (hostname) => {
        if (hostname === 'internal.data.go.th') {
          return [{ address: '169.254.169.254', family: 4 }];
        }
        return [{ address: '203.151.10.20', family: 4 }];
      });

      // 1. Reject non-HTTPS
      const httpBlock = await apiCall('/api/Sam_Att/holidays/sync-settings', {
        method: 'PUT',
        token: adminToken,
        body: {
          isEnabled: false,
          frequency: 'MANUAL',
          officialSourceUrl: 'http://data.go.th/holidays.json',
        },
      });
      assert.equal(httpBlock.status, 400);
      assert.equal(httpBlock.data.error, 'SSRF_HTTPS_REQUIRED');

      // 2. Reject IP literal
      const ipBlock = await apiCall('/api/Sam_Att/holidays/sync-settings', {
        method: 'PUT',
        token: adminToken,
        body: {
          isEnabled: false,
          frequency: 'MANUAL',
          officialSourceUrl: 'https://127.0.0.1/holidays.json',
        },
      });
      assert.equal(ipBlock.status, 400);
      assert.equal(ipBlock.data.error, 'SSRF_IP_FORBIDDEN');

      // 3. Reject non-allowlisted domain
      const domainBlock = await apiCall('/api/Sam_Att/holidays/sync-settings', {
        method: 'PUT',
        token: adminToken,
        body: {
          isEnabled: false,
          frequency: 'MANUAL',
          officialSourceUrl: 'https://evil.example.com/holidays.json',
        },
      });
      assert.equal(domainBlock.status, 400);
      assert.equal(domainBlock.data.error, 'SSRF_DOMAIN_NOT_ALLOWED');

      // 4. Reject allowlisted subdomain that resolves to cloud metadata/private IP (DNS rebinding guard)
      const rebindBlock = await apiCall('/api/Sam_Att/holidays/sync-now', {
        method: 'POST',
        token: staffToken,
        body: {
          sourceUrl: 'https://internal.data.go.th/metadata',
          targetYearCe: 2097,
        },
      });
      assert.equal(rebindBlock.status, 400);
      assert.equal(rebindBlock.data.error, 'SSRF_PRIVATE_IP_BLOCKED');

      // 5. Honest Upstream Limitation when official gov URL serves HTML webpage instead of structured JSON/CSV
      setHolidayHttpFetcherForTests(async () => ({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        bodyText: '<!doctype html><html><body><h1>เว็บไซต์สำนักเลขาธิการคณะรัฐมนตรี</h1></body></html>',
      }));
      const htmlLimitationRes = await apiCall('/api/Sam_Att/holidays/sync-now', {
        method: 'POST',
        token: staffToken,
        body: {
          sourceUrl: 'https://www.thaigov.go.th/holidays',
          targetYearCe: 2097,
        },
      });
      assert.equal(htmlLimitationRes.status, 422);
      assert.equal(htmlLimitationRes.data.honestLimitation, true);
      assert.equal(htmlLimitationRes.data.error, 'HONEST_UPSTREAM_LIMITATION');

      // 6. Structured JSON from allowlisted gov domain -> stages into holiday_import_batches ONLY (pending HR approval)
      setHolidayHttpFetcherForTests(async () => ({
        status: 200,
        contentType: 'application/json',
        bodyText: JSON.stringify({
          holidays: [
            {
              holiday_date: '2097-12-05',
              holiday_name: 'วันชาติและวันพ่อแห่งชาติ',
              category: 'NATIONAL',
              scope_type: 'ALL',
              override_policy: 'EXEMPT',
              announcement_ref: 'ประกาศราชกิจจาฯ 2097',
            },
          ],
        }),
      }));
      const govSyncRes = await apiCall('/api/Sam_Att/holidays/sync-now', {
        method: 'POST',
        token: staffToken,
        body: {
          sourceUrl: 'https://data.go.th/api/holidays-2097.json',
          sourceName: 'data.go.th',
          targetYearCe: 2097,
        },
      });
      assert.equal(govSyncRes.status, 200);
      assert.equal(govSyncRes.data.status, 'STAGED_PENDING_APPROVAL');
      assert.equal(govSyncRes.data.summary.newCount, 1);

      // Confirm 2097-12-05 is NOT live yet until HR explicitly approves
      const liveDecHolidays = await loadHospitalHolidaysForRange('2097-12-01', '2097-12-31');
      assert.equal(liveDecHolidays.some((h) => h.holiday_date === '2097-12-05'), false);

      // Verify batch history endpoint & details
      const batchesRes = await apiCall('/api/Sam_Att/holidays/import-batches', { token: staffToken });
      assert.equal(batchesRes.status, 200);
      assert.ok(batchesRes.data.batches.some((b: any) => Number(b.id) === Number(govSyncRes.data.batchId)));
      assert.ok(batchesRes.data.syncRuns.some((r: any) => r.status === 'UNAVAILABLE'));
      assert.ok(batchesRes.data.syncRuns.some((r: any) => r.status === 'STAGED_PENDING_APPROVAL'));

      // Closed-period lock on direct CRUD (2097-03)
      const closedHolidayCreate = await apiCall('/api/Sam_Att/holidays', {
        method: 'POST',
        token: staffToken,
        body: {
          holidayDate: '2097-03-10',
          holidayName: 'วันหยุดในงวดปิดรอบ',
          category: 'SPECIAL',
          scopeType: 'ALL',
          overridePolicy: 'EXEMPT',
        },
      });
      assert.equal(closedHolidayCreate.status, 409);
      assert.equal(closedHolidayCreate.data.error, 'PERIOD_CLOSED');
    });

    await t.test('5. Frontend Monthly ViewModel & Unified Resolver State Consistency', async () => {
      const waitSchedVm = buildCompactMonthlyCellViewModel(
        { mode: 'WAITING_SCHEDULE', activeItems: [] },
        '15 เม.ย. 2540'
      );
      assert.equal(waitSchedVm.kind, 'EMPTY_DASH');
      assert.equal(waitSchedVm.statusTag, 'WAITING_SCHEDULE');
      assert.ok(waitSchedVm.tooltipText.includes('รอจัดเวร'));

      const waitPolicyVm = buildCompactMonthlyCellViewModel(
        { mode: 'WAITING_POLICY', activeItems: [] },
        '15 เม.ย. 2540'
      );
      assert.equal(waitPolicyVm.kind, 'EMPTY_DASH');
      assert.equal(waitPolicyVm.statusTag, 'WAITING_POLICY');
      assert.ok(waitPolicyVm.tooltipText.includes('รอตั้งค่านโยบาย'));

      const holidayVm = buildCompactMonthlyCellViewModel(
        { mode: 'PUBLIC_HOLIDAY', holidayLabel: 'วันสงกรานต์', activeItems: [] },
        '13 เม.ย. 2540'
      );
      assert.equal(holidayVm.kind, 'EMPTY_DASH');
      assert.equal(holidayVm.statusTag, 'PUBLIC_HOLIDAY');
      assert.ok(holidayVm.tooltipText.includes('วันสงกรานต์'));

      // Unified resolver direct check on SHIFT person on weekend with NO assignments vs WITH assignments
      const policies = await loadActiveWorkSchedulePolicies();
      const unscheduledShiftRes = resolveEffectiveDailyScheduleUnified({
        person: {
          person_id: 'HF22_NUR_SHIFT2',
          department_name: 'กลุ่มงานพยาบาลHF22',
          personnel_type_code: 'PUBLIC_HEALTH_EMP',
          personnel_type_name: 'พนักงานกระทรวงสาธารณสุข',
        },
        workDate: '2097-04-17', // Saturday
        activeAssignments: [],
        dailyOverride: null,
        rulesByCode: new Map(),
        workPolicies: policies,
        hospitalHolidays: [],
        isPeriodClosed: false,
      });
      assert.equal(unscheduledShiftRes.state, 'WAITING_SCHEDULE');
      assert.equal(unscheduledShiftRes.effectiveShifts.length, 0);
    });
  } finally {
    setHolidayHttpFetcherForTests(null);
    setHolidayDnsLookupForTests(null);
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    try {
      if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    } catch {
      // Ignore cleanup failures
    }
  }
});
