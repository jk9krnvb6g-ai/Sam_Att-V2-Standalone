/**
 * ============================================================================
 * HOTFIX #21 — HR Work Center Count, Filter, Pagination & Refresh Consistency
 * ไฟล์: backend/tests/hr-work-center-consistency.test.ts
 * ============================================================================
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const TEST_RUN_ID = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const TEST_DB_PATH = path.join(os.tmpdir(), `sam_att_hf21_wc_${TEST_RUN_ID}.sqlite`);

process.env.NODE_ENV = 'test';
process.env.DB_ENGINE = 'sqlite';
process.env.DEMO_MODE_ENABLED = 'true';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'DEMO';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_PATH;
process.env.JWT_SECRET = 'hf21_work_center_test_jwt_secret_key_min_32_chars_2026';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'hf21_work_center_scanner_token_min_24_chars';

import {
  resetSqliteInstanceForTests,
  runMigrations,
  ensureBaselineSystemCatalog,
  seedDemoSyntheticData,
  dbQuery,
  dbExecute,
} from '../src/database/adapter.ts';
import { createExpressApp } from '../src/app.ts';
import { buildWorkCenterTabItems } from '../../frontend/src/pages/HrWorkCenterView.tsx';

let serverUrl = '';

async function apiCall(
  endpoint: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const res = await fetch(`${serverUrl}${endpoint}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {
    // plain text fallback
  }
  return { status: res.status, data };
}

test('HOTFIX #21: HR Work Center Count, Filter, Pagination (>300 records), Search, Cross-Day & HR Review Refresh Consistency', async (t) => {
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
    const staffLogin = await apiCall('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'hrstaff', password: 'Staff@SamAtt2026' },
    });
    assert.equal(staffLogin.status, 200);
    const staffToken: string = staffLogin.data.token;

    // -----------------------------------------------------------------------
    // 1. Seed synthetic isolated dataset in 2099-05 (far isolated range) with 340 records:
    //    - 165 URGENT (newer dates: 2099-05-19..2099-05-20)
    //    - 100 TODAY (targetDate = 2099-05-20)
    //    - 35 PENDING (older dates: 2099-05-05..2099-05-10, simulating the exact ordering that previously got sliced off!)
    //    - 40 COMPLETED (2099-05-12..2099-05-15)
    //    - Includes cross-midnight shift & multiple departments
    // -----------------------------------------------------------------------
    await dbExecute(
      `INSERT OR IGNORE INTO shifts (shift_code, shift_name, shift_category, start_time, end_time, grace_minutes, cutoff_time, is_cross_midnight, is_active)
       VALUES
         ('HF21_D', 'เวรเช้า HF21', 'MORNING', '08:00', '16:00', 15, '11:00', 0, 1),
         ('HF21_N', 'เวรดึกข้ามคืน HF21', 'NIGHT', '23:00', '07:00', 15, '02:00', 1, 1)`
    );
    const dShiftRows = await dbQuery<{ id: number }>(
      `SELECT id FROM shifts WHERE shift_code = 'HF21_D' LIMIT 1`
    );
    const nShiftRows = await dbQuery<{ id: number }>(
      `SELECT id FROM shifts WHERE shift_code = 'HF21_N' LIMIT 1`
    );
    const dShiftId = Number(dShiftRows[0].id);
    const nShiftId = Number(nShiftRows[0].id);

    // Seed 20 distinct personnel across 2 departments
    for (let pIdx = 1; pIdx <= 20; pIdx++) {
      const pid = `HF21P${String(pIdx).padStart(3, '0')}`;
      const fid = `921${String(pIdx).padStart(3, '0')}`;
      const dept = pIdx <= 12 ? 'กลุ่มงานการพยาบาล' : 'กลุ่มงานเภสัชกรรม';
      await dbExecute(
        `INSERT OR IGNORE INTO personnel (
          person_id, fingle_id, first_name, last_name, full_name, department_name, personnel_type_code, personnel_type_name, is_active
        ) VALUES (?, ?, ?, 'ทดสอบ', ?, ?, 'CIVIL_SERVANT', 'ข้าราชการ', 1)`,
        [pid, fid, `บุคลากร${pIdx}`, `นางสาวบุคลากร${pIdx} ทดสอบ`, dept]
      );
    }

    let assignSeq = 0;
    async function insertShiftAndAttendance(opts: {
      personId: string;
      workDate: string;
      shiftId: number;
      shiftCode: string;
      shiftName: string;
      startTime: string;
      endTime: string;
      isCrossMidnight: number;
      status: string;
      attendanceStatus: string;
      isLate: number;
      lateMinutes: number;
      earlyCheckout: number;
      reviewStatus: string;
      checkInTime: string | null;
      checkOutTime: string | null;
      lateScanReviewRequired?: number;
    }): Promise<number> {
      assignSeq += 1;
      const saRes = await dbExecute(
        `INSERT INTO shift_assignments (
          person_id, shift_id, work_date, snapshot_shift_code, snapshot_shift_name,
          snapshot_start_time, snapshot_end_time, snapshot_grace_minutes, snapshot_cutoff_time,
          snapshot_is_cross_midnight, status, assigned_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 15, '11:00', ?, 'ACTIVE', 'hf21test')`,
        [
          opts.personId,
          opts.shiftId,
          opts.workDate,
          opts.shiftCode,
          opts.shiftName,
          opts.startTime,
          opts.endTime,
          opts.isCrossMidnight,
        ]
      );
      const attRes = await dbExecute(
        `INSERT INTO attendance (
          person_id, work_date, shift_assignment_id, shift_code, shift_name,
          scheduled_start, scheduled_end, check_in_time, check_out_time,
          status, attendance_status, is_late, late_minutes, early_checkout_indicator,
          review_status, late_scan_review_required
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          opts.personId,
          opts.workDate,
          Number(saRes.insertId),
          opts.shiftCode,
          opts.shiftName,
          opts.startTime,
          opts.endTime,
          opts.checkInTime,
          opts.checkOutTime,
          opts.status,
          opts.attendanceStatus,
          opts.isLate,
          opts.lateMinutes,
          opts.earlyCheckout,
          opts.reviewStatus,
          opts.lateScanReviewRequired ?? 0,
        ]
      );
      return Number(attRes.insertId);
    }

    const targetDate = '2099-05-20';
    const dateFrom = '2099-05-01';
    const dateTo = '2099-05-20';

    // 35 PENDING rows on earlier dates (2099-05-02..2099-05-05)
    // Includes cross-midnight LATE shift on 2099-05-04 -> checkOut on 2099-05-05 07:05:00
    const pendingIds: number[] = [];
    for (let i = 0; i < 35; i++) {
      const pid = `HF21P${String((i % 20) + 1).padStart(3, '0')}`;
      const day = 2 + Math.floor(i / 10);
      const workDate = `2099-05-${String(day).padStart(2, '0')}`;
      const isNightCross = i === 0;
      const attId = await insertShiftAndAttendance({
        personId: pid,
        workDate,
        shiftId: isNightCross ? nShiftId : dShiftId,
        shiftCode: isNightCross ? 'HF21_N' : 'HF21_D',
        shiftName: isNightCross ? 'เวรดึกข้ามคืน HF21' : 'เวรเช้า HF21',
        startTime: isNightCross ? '23:00' : '08:00',
        endTime: isNightCross ? '07:00' : '16:00',
        isCrossMidnight: isNightCross ? 1 : 0,
        status: 'LATE',
        attendanceStatus: 'COMPLETE',
        isLate: 1,
        lateMinutes: 22,
        earlyCheckout: 0,
        reviewStatus: 'PENDING',
        checkInTime: isNightCross ? `${workDate} 23:22:00` : `${workDate} 08:22:00`,
        checkOutTime: isNightCross ? '2099-05-03 07:05:00' : `${workDate} 16:05:00`,
      });
      pendingIds.push(attId);
    }

    // 40 COMPLETED rows on 2099-05-11..2099-05-14
    for (let i = 0; i < 40; i++) {
      const pid = `HF21P${String((i % 20) + 1).padStart(3, '0')}`;
      const day = 11 + Math.floor(i / 10);
      const workDate = `2099-05-${String(day).padStart(2, '0')}`;
      await insertShiftAndAttendance({
        personId: pid,
        workDate,
        shiftId: dShiftId,
        shiftCode: 'HF21_D',
        shiftName: 'เวรเช้า HF21',
        startTime: '08:00',
        endTime: '16:00',
        isCrossMidnight: 0,
        status: 'NORMAL',
        attendanceStatus: 'COMPLETE',
        isLate: 0,
        lateMinutes: 0,
        earlyCheckout: 0,
        reviewStatus: 'VERIFIED_APPROVED',
        checkInTime: `${workDate} 07:55:00`,
        checkOutTime: `${workDate} 16:05:00`,
      });
    }

    // 100 TODAY rows on 2099-05-20 (not abnormal, not resolved)
    for (let i = 0; i < 100; i++) {
      const pid = `HF21P${String((i % 20) + 1).padStart(3, '0')}`;
      await insertShiftAndAttendance({
        personId: pid,
        workDate: targetDate,
        shiftId: dShiftId,
        shiftCode: 'HF21_D',
        shiftName: 'เวรเช้า HF21',
        startTime: '08:00',
        endTime: '16:00',
        isCrossMidnight: 0,
        status: i % 3 === 0 ? 'LATE' : 'NORMAL',
        attendanceStatus: 'COMPLETE',
        isLate: i % 3 === 0 ? 1 : 0,
        lateMinutes: i % 3 === 0 ? 18 : 0,
        earlyCheckout: 0,
        reviewStatus: 'PENDING',
        checkInTime: `${targetDate} 08:18:00`,
        checkOutTime: `${targetDate} 16:02:00`,
      });
    }

    // 165 URGENT rows on 2099-05-18..2099-05-20 (newest dates, which previously pushed PENDING off!)
    const urgentIds: number[] = [];
    for (let i = 0; i < 165; i++) {
      const pid = `HF21P${String((i % 20) + 1).padStart(3, '0')}`;
      const day = 18 + (i % 3);
      const workDate = `2099-05-${String(day).padStart(2, '0')}`;
      const attId = await insertShiftAndAttendance({
        personId: pid,
        workDate,
        shiftId: dShiftId,
        shiftCode: 'HF21_D',
        shiftName: 'เวรเช้า HF21',
        startTime: '08:00',
        endTime: '16:00',
        isCrossMidnight: 0,
        status: i % 2 === 0 ? 'NO_SCAN' : 'MISSING_CHECKOUT',
        attendanceStatus: i % 2 === 0 ? 'NO_SCAN' : 'MISSING_CHECKOUT',
        isLate: 0,
        lateMinutes: 0,
        earlyCheckout: 0,
        reviewStatus: 'PENDING',
        checkInTime: i % 2 === 0 ? null : `${workDate} 07:58:00`,
        checkOutTime: null,
      });
      urgentIds.push(attId);
    }

    // Total = 165 + 100 + 35 + 40 = 340 records (> 200 and > 300!)
    const baseQuery = `date=${targetDate}&dateFrom=${dateFrom}&dateTo=${dateTo}`;

    await t.test('1. Exact Badge Count === Table Total across ALL 5 tabs even with 340 records (>300)', async () => {
      const expected = {
        URGENT: 165,
        TODAY: 100,
        PENDING: 35,
        COMPLETED: 40,
        ALL: 340,
      } as const;

      for (const tab of ['URGENT', 'TODAY', 'PENDING', 'COMPLETED', 'ALL'] as const) {
        const res = await apiCall(
          `/api/Sam_Att/hr-work-center/overview?${baseQuery}&tab=${tab}&pageSize=ALL`,
          { token: staffToken }
        );
        assert.equal(res.status, 200);
        assert.deepEqual(res.data.bucketCounts, expected);
        assert.equal(
          res.data.totalItems,
          expected[tab],
          `Tab ${tab}: totalItems (${res.data.totalItems}) must equal bucketCounts.${tab} (${expected[tab]})`
        );
        assert.equal(
          res.data.queueItems.length,
          expected[tab],
          `Tab ${tab}: pageSize=ALL queueItems.length (${res.data.queueItems.length}) must equal ${expected[tab]}`
        );
        if (tab !== 'ALL') {
          for (const item of res.data.queueItems) {
            assert.equal(item.priorityBucket, tab);
          }
        }
      }

      // Specifically verify PENDING ("รอ HR ตรวจ") returns ALL 35 rows including cross-midnight shift
      const pendingRes = await apiCall(
        `/api/Sam_Att/hr-work-center/overview?${baseQuery}&tab=PENDING&pageSize=ALL`,
        { token: staffToken }
      );
      assert.equal(pendingRes.data.bucketCounts.PENDING, 35);
      assert.equal(pendingRes.data.totalItems, 35);
      assert.equal(pendingRes.data.queueItems.length, 35);
      assert.equal(
        pendingRes.data.queueItems.some((item: any) => item.shiftCode === 'HF21_N'),
        true,
        'Cross-midnight shift in PENDING queue must not be lost'
      );

      // Verify Frontend tab builder uses bucketCounts.ALL (340), never paged length
      const uiTabs = buildWorkCenterTabItems(pendingRes.data.bucketCounts);
      assert.deepEqual(
        uiTabs.map((x) => [x.key, x.count]),
        [
          ['URGENT', 165],
          ['TODAY', 100],
          ['PENDING', 35],
          ['COMPLETED', 40],
          ['ALL', 340],
        ]
      );
    });

    await t.test('2. Pagination Sizes (10, 50, 100, ALL) calculate Total Records BEFORE slicing', async () => {
      for (const size of [10, 50, 100] as const) {
        const resP1 = await apiCall(
          `/api/Sam_Att/hr-work-center/overview?${baseQuery}&tab=URGENT&page=1&pageSize=${size}`,
          { token: staffToken }
        );
        assert.equal(resP1.status, 200);
        assert.equal(resP1.data.totalItems, 165);
        assert.equal(resP1.data.bucketCounts.URGENT, 165);
        assert.equal(resP1.data.bucketCounts.ALL, 340);
        assert.equal(resP1.data.queueItems.length, size);
        assert.equal(resP1.data.totalPages, Math.ceil(165 / size));

        // Last page check
        const lastPage = Math.ceil(165 / size);
        const resLast = await apiCall(
          `/api/Sam_Att/hr-work-center/overview?${baseQuery}&tab=URGENT&page=${lastPage}&pageSize=${size}`,
          { token: staffToken }
        );
        assert.equal(resLast.status, 200);
        assert.equal(resLast.data.totalItems, 165);
        assert.equal(resLast.data.queueItems.length, 165 - (lastPage - 1) * size);
      }

      // Out-of-bounds page clamps safely instead of returning empty
      const resClamp = await apiCall(
        `/api/Sam_Att/hr-work-center/overview?${baseQuery}&tab=PENDING&page=99&pageSize=10`,
        { token: staffToken }
      );
      assert.equal(resClamp.status, 200);
      assert.equal(resClamp.data.totalItems, 35);
      assert.equal(resClamp.data.page, 4);
      assert.equal(resClamp.data.totalPages, 4);
      assert.equal(resClamp.data.queueItems.length, 5);
    });

    await t.test('3. Department Filter & Search Clarity preserve consistent counts across tabs', async () => {
      // Department filter ('กลุ่มงานเภสัชกรรม' has 8 of 20 personnel: pIdx 13..20)
      const deptUrl = `${baseQuery}&department=${encodeURIComponent('กลุ่มงานเภสัชกรรม')}`;
      const deptAll = await apiCall(`/api/Sam_Att/hr-work-center/overview?${deptUrl}&tab=ALL&pageSize=ALL`, {
        token: staffToken,
      });
      assert.equal(deptAll.status, 200);
      const sumDeptBuckets =
        deptAll.data.bucketCounts.URGENT +
        deptAll.data.bucketCounts.TODAY +
        deptAll.data.bucketCounts.PENDING +
        deptAll.data.bucketCounts.COMPLETED;
      assert.equal(deptAll.data.bucketCounts.ALL, sumDeptBuckets);
      assert.equal(deptAll.data.totalItems, deptAll.data.bucketCounts.ALL);
      assert.equal(deptAll.data.queueItems.length, deptAll.data.totalItems);

      for (const tab of ['URGENT', 'TODAY', 'PENDING', 'COMPLETED'] as const) {
        const tabRes = await apiCall(`/api/Sam_Att/hr-work-center/overview?${deptUrl}&tab=${tab}&pageSize=10`, {
          token: staffToken,
        });
        assert.equal(tabRes.data.totalItems, deptAll.data.bucketCounts[tab]);
      }

      // Search filter for a specific person HF21P001
      const searchRes = await apiCall(
        `/api/Sam_Att/hr-work-center/overview?${baseQuery}&tab=PENDING&search=${encodeURIComponent('HF21P001')}&pageSize=50`,
        { token: staffToken }
      );
      assert.equal(searchRes.status, 200);
      // Tab badges preserve full tab baseline
      assert.equal(searchRes.data.bucketCounts.PENDING, 35);
      // Filtered counts match search-restricted table total
      assert.equal(searchRes.data.totalItems, searchRes.data.filteredBucketCounts.PENDING);
      assert.equal(searchRes.data.queueItems.length, searchRes.data.totalItems);
      assert.ok(searchRes.data.totalItems > 0 && searchRes.data.totalItems < 35);
      for (const row of searchRes.data.queueItems) {
        assert.equal(row.personId, 'HF21P001');
        assert.equal(row.priorityBucket, 'PENDING');
      }
    });

    await t.test('4. Empty State (empty date range & zero-match search)', async () => {
      const emptyRangeRes = await apiCall(
        `/api/Sam_Att/hr-work-center/overview?date=2099-06-15&dateFrom=2099-06-01&dateTo=2099-06-15&tab=PENDING&pageSize=10`,
        { token: staffToken }
      );
      assert.equal(emptyRangeRes.status, 200);
      assert.deepEqual(emptyRangeRes.data.bucketCounts, {
        URGENT: 0,
        TODAY: 0,
        PENDING: 0,
        COMPLETED: 0,
        ALL: 0,
      });
      assert.equal(emptyRangeRes.data.totalItems, 0);
      assert.equal(emptyRangeRes.data.totalPages, 1);
      assert.deepEqual(emptyRangeRes.data.queueItems, []);

      const emptySearchRes = await apiCall(
        `/api/Sam_Att/hr-work-center/overview?${baseQuery}&tab=PENDING&search=${encodeURIComponent('NO_SUCH_PERSON_XYZ_999')}&pageSize=10`,
        { token: staffToken }
      );
      assert.equal(emptySearchRes.status, 200);
      assert.equal(emptySearchRes.data.bucketCounts.PENDING, 35);
      assert.equal(emptySearchRes.data.filteredBucketCounts.ALL, 0);
      assert.equal(emptySearchRes.data.totalItems, 0);
      assert.deepEqual(emptySearchRes.data.queueItems, []);
    });

    await t.test('5. HR Review Action Updates Both Tab Badge Counts & Queue Tables Immediately', async () => {
      const targetPendingId = pendingIds[0];
      const targetUrgentId = urgentIds[0];

      const rev1 = await apiCall(`/api/Sam_Att/attendance/${targetPendingId}/review`, {
        method: 'POST',
        token: staffToken,
        body: {
          reviewStatus: 'VERIFIED_APPROVED',
          reviewReasonCategory: 'OFFICIAL_DUTY',
          reviewComment: 'ยืนยันไปราชการตามบันทึกข้อความ',
        },
      });
      assert.equal(rev1.status, 200);

      const rev2 = await apiCall(`/api/Sam_Att/attendance/${targetUrgentId}/review`, {
        method: 'POST',
        token: staffToken,
        body: {
          reviewStatus: 'VERIFIED_APPROVED',
          reviewReasonCategory: 'OFFICIAL_DUTY',
          reviewComment: 'ยืนยันใบลาถูกต้อง',
        },
      });
      assert.equal(rev2.status, 200);

      const afterPending = await apiCall(
        `/api/Sam_Att/hr-work-center/overview?${baseQuery}&tab=PENDING&pageSize=ALL`,
        { token: staffToken }
      );
      assert.equal(afterPending.status, 200);
      assert.deepEqual(afterPending.data.bucketCounts, {
        URGENT: 164,
        TODAY: 100,
        PENDING: 34,
        COMPLETED: 42,
        ALL: 340,
      });
      assert.equal(afterPending.data.overview.pendingReview, 164 + 34);
      assert.equal(afterPending.data.totalItems, 34);
      assert.equal(afterPending.data.queueItems.length, 34);
      assert.equal(
        afterPending.data.queueItems.some((item: any) => item.attendanceId === targetPendingId),
        false
      );

      const afterCompleted = await apiCall(
        `/api/Sam_Att/hr-work-center/overview?${baseQuery}&tab=COMPLETED&pageSize=ALL`,
        { token: staffToken }
      );
      assert.equal(afterCompleted.data.totalItems, 42);
      assert.equal(
        afterCompleted.data.queueItems.some((item: any) => item.attendanceId === targetPendingId),
        true
      );
      assert.equal(
        afterCompleted.data.queueItems.some((item: any) => item.attendanceId === targetUrgentId),
        true
      );
    });

    await t.test('6. Architecture Guard: No LIMIT 300 / slice(0, 200) truncation & Frontend binds totalItems before pagination', () => {
      const workCenterSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'backend', 'src', 'modules', 'hr', 'workCenter.ts'),
        'utf8'
      );
      const viewSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'frontend', 'src', 'pages', 'HrWorkCenterView.tsx'),
        'utf8'
      );

      assert.equal(/LIMIT\s+300/i.test(workCenterSrc), false, 'workCenter.ts must NOT truncate SQL with LIMIT 300');
      assert.equal(/slice\(\s*0\s*,\s*200\s*\)/.test(workCenterSrc), false, 'workCenter.ts must NOT slice queueItems to 200');
      assert.ok(viewSrc.includes('totalItems={totalItems}'), 'HrWorkCenterView must bind totalItems before pagination');
      assert.ok(viewSrc.includes("tab: activeTab"), 'HrWorkCenterView must query backend by activeTab');
      assert.ok(viewSrc.includes("sam-att:attendance-updated"), 'HrWorkCenterView must auto-refresh on HR actions');
      // Must NOT hardcode UAT numbers (165 / 108 / 92 / 35)
      assert.equal(/\b165\b|\b108\b|\b92\b|\b35\b/.test(workCenterSrc), false);
      assert.equal(/\b165\b|\b108\b|\b92\b|\b35\b/.test(viewSrc), false);
    });
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    resetSqliteInstanceForTests();
    for (const f of [TEST_DB_PATH, `${TEST_DB_PATH}-wal`, `${TEST_DB_PATH}-shm`]) {
      try {
        fs.unlinkSync(f);
      } catch {
        // ignore cleanup
      }
    }
  }
});
