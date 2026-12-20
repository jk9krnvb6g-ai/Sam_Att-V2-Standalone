import { Router } from 'express';
import { loadConfig } from '../../config/env.ts';
import { dbQuery } from '../../database/adapter.ts';
import { requireAuth, requireRoles } from '../../middleware/auth.ts';
import { getCurrentBangkokDateParts } from '../../utils/crypto.ts';
import { evaluateCompletenessSnapshot } from '../attendance/completeness.ts';
import { isPeriodClosed } from '../periods/lock.ts';
import { normalizeWorkDateString } from '../shifts/routes.ts';
import { getSystemEffectiveDatePolicy } from '../settings/effectiveDate.ts';

export const hrWorkCenterRouter = Router();

export type WorkQueueBucket = 'URGENT' | 'TODAY' | 'PENDING' | 'COMPLETED';
export type WorkQueueTab = WorkQueueBucket | 'ALL';

export interface WorkCenterBucketCounts {
  URGENT: number;
  TODAY: number;
  PENDING: number;
  COMPLETED: number;
  ALL: number;
}

export interface WorkCenterQueueRowInput {
  id: number;
  person_id: string;
  full_name: string | null;
  department_name: string | null;
  work_date: string | Date;
  shift_code: string | null;
  shift_name: string | null;
  status: string;
  attendance_status: string | null;
  is_late: number;
  late_minutes: number;
  early_checkout_indicator: number;
  review_status: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  late_scan_review_required: number | null;
}

export interface WorkQueueItem {
  attendanceId: number | null;
  personId: string | null;
  fullName: string;
  departmentName: string;
  workDate: string;
  shiftCode: string | null;
  status: string;
  reviewStatus: string;
  lateMinutes: number;
  priorityBucket: WorkQueueBucket;
  reasonThai: string;
  targetView: string;
}

/**
 * Single Source of Truth สำหรับการจำแนกรายการคิวงาน HR ตามกฎธุรกิจ
 * (ใช้ร่วมกันทั้งการนับจำนวนบนแท็บและการแสดงผลในตาราง)
 */
export function classifyWorkCenterQueueItem(
  r: WorkCenterQueueRowInput,
  targetDate: string
): WorkQueueItem {
  const workDate = normalizeWorkDateString(r.work_date);
  const st = String(r.status || '').toUpperCase();
  const rev = String(r.review_status || 'PENDING').toUpperCase();
  const isResolved = rev === 'REVIEWED' || rev === 'VERIFIED_APPROVED';
  const isAbnormal =
    ['NO_SCAN', 'MISSING_CHECKIN', 'MISSING_CHECKOUT', 'PENDING_MAPPING'].includes(st) ||
    Number(r.late_scan_review_required || 0) === 1 ||
    rev === 'NEEDS_RE_REVIEW';
  const isLateOrEarly =
    Number(r.is_late) === 1 || st === 'LATE' || Number(r.early_checkout_indicator) === 1;

  let bucket: WorkQueueBucket;
  let reasonThai = 'บันทึกเวลาปฏิบัติงานครบถ้วน';
  let targetView = 'hrAttendance';

  if (isResolved) {
    bucket = 'COMPLETED';
    reasonThai = `HR ตรวจสอบแล้ว (${rev})`;
  } else if (isAbnormal) {
    bucket = 'URGENT';
    targetView = 'attendanceReview';
    if (Number(r.late_scan_review_required || 0) === 1) {
      reasonThai = 'พบสแกนเข้ามาภายหลังในงวดที่ปิดรอบแล้ว รอ HR พิจารณา';
    } else if (rev === 'NEEDS_RE_REVIEW') {
      reasonThai = 'ผลจับคู่เวลาเปลี่ยนแปลงหลังเคยตรวจสอบ รอตรวจซ้ำ';
    } else if (st === 'NO_SCAN') {
      reasonThai = 'ไม่มีข้อมูลสแกนเข้า-ออกงาน';
    } else if (st === 'MISSING_CHECKIN') {
      reasonThai = 'ขาดสแกนเข้างาน';
    } else if (st === 'MISSING_CHECKOUT') {
      reasonThai = 'ขาดสแกนออกงาน';
    } else {
      reasonThai = 'รอผูกรหัสบุคลากรกับข้อมูลสแกน';
    }
  } else if (workDate === targetDate) {
    bucket = 'TODAY';
    reasonThai =
      Number(r.is_late) === 1
        ? `มาสาย ${Number(r.late_minutes || 0)} นาที (วันนี้)`
        : `สถานะวันนี้: ${st}`;
    targetView = isLateOrEarly ? 'attendanceReview' : 'hrAttendance';
  } else if (isLateOrEarly || rev === 'PENDING' || rev === 'PENDING_REVIEW') {
    bucket = 'PENDING';
    reasonThai =
      Number(r.is_late) === 1
        ? `มาสาย ${Number(r.late_minutes || 0)} นาที รอ HR ยืนยัน`
        : Number(r.early_checkout_indicator) === 1
          ? 'ออกก่อนเวลากะ รอ HR ตรวจสอบ'
          : 'รอ HR ตรวจสอบรายการ';
    targetView = 'attendanceReview';
  } else {
    bucket = 'COMPLETED';
  }

  return {
    attendanceId: Number(r.id),
    personId: r.person_id,
    fullName: String(r.full_name || r.person_id || '-'),
    departmentName: String(r.department_name || 'ไม่ระบุหน่วยงาน'),
    workDate,
    shiftCode: r.shift_code,
    status: st,
    reviewStatus: rev,
    lateMinutes: Number(r.late_minutes || 0),
    priorityBucket: bucket,
    reasonThai,
    targetView,
  };
}

export function computeWorkCenterBucketCounts(
  items: readonly WorkQueueItem[]
): WorkCenterBucketCounts {
  const counts: WorkCenterBucketCounts = {
    URGENT: 0,
    TODAY: 0,
    PENDING: 0,
    COMPLETED: 0,
    ALL: items.length,
  };
  for (const item of items) {
    counts[item.priorityBucket] += 1;
  }
  return counts;
}

export function matchesWorkCenterSearch(item: WorkQueueItem, search: string): boolean {
  const q = String(search || '').trim().toLowerCase();
  if (!q) return true;
  return (
    String(item.fullName || '').toLowerCase().includes(q) ||
    String(item.personId || '').toLowerCase().includes(q) ||
    String(item.departmentName || '').toLowerCase().includes(q) ||
    String(item.reasonThai || '').toLowerCase().includes(q) ||
    String(item.shiftCode || '').toLowerCase().includes(q) ||
    String(item.status || '').toLowerCase().includes(q) ||
    String(item.reviewStatus || '').toLowerCase().includes(q)
  );
}

export function resolveWorkCenterTab(raw: unknown): WorkQueueTab {
  const normalized = String(raw || 'ALL').trim().toUpperCase();
  if (
    normalized === 'URGENT' ||
    normalized === 'TODAY' ||
    normalized === 'PENDING' ||
    normalized === 'COMPLETED' ||
    normalized === 'ALL'
  ) {
    return normalized;
  }
  return 'ALL';
}

export function resolveWorkCenterPageSize(raw: unknown): number | 'ALL' {
  const str = String(raw ?? '').trim().toUpperCase();
  if (!str || str === 'ALL') return 'ALL';
  const parsed = Number.parseInt(str, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 'ALL';
  return Math.min(1000, Math.max(1, parsed));
}

export function filterAndPaginateWorkCenterQueue(params: {
  allItems: readonly WorkQueueItem[];
  tab: WorkQueueTab;
  search?: string;
  page?: number;
  pageSize?: number | 'ALL';
}): {
  bucketCounts: WorkCenterBucketCounts;
  filteredBucketCounts: WorkCenterBucketCounts;
  totalItems: number;
  page: number;
  pageSize: number | 'ALL';
  totalPages: number;
  items: WorkQueueItem[];
} {
  const bucketCounts = computeWorkCenterBucketCounts(params.allItems);
  const trimmedSearch = String(params.search || '').trim();
  const searchMatched = trimmedSearch
    ? params.allItems.filter((item) => matchesWorkCenterSearch(item, trimmedSearch))
    : [...params.allItems];
  const filteredBucketCounts = computeWorkCenterBucketCounts(searchMatched);
  const tabFiltered =
    params.tab === 'ALL'
      ? searchMatched
      : searchMatched.filter((item) => item.priorityBucket === params.tab);

  const totalItems = tabFiltered.length;
  const pageSize = params.pageSize ?? 'ALL';

  if (pageSize === 'ALL') {
    return {
      bucketCounts,
      filteredBucketCounts,
      totalItems,
      page: 1,
      pageSize: 'ALL',
      totalPages: 1,
      items: [...tabFiltered],
    };
  }

  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const requestedPage = Number.isFinite(params.page) && (params.page ?? 0) > 0 ? Math.floor(params.page!) : 1;
  const safePage = Math.min(Math.max(1, requestedPage), totalPages);
  const start = (safePage - 1) * pageSize;

  return {
    bucketCounts,
    filteredBucketCounts,
    totalItems,
    page: safePage,
    pageSize,
    totalPages,
    items: tabFiltered.slice(start, start + pageSize),
  };
}

// GET /hr-work-center/overview — ศูนย์ปฏิบัติการ HR รายวัน (รวมสรุปวันนี้ + คิวงานจัดลำดับความสำคัญ)
hrWorkCenterRouter.get(
  '/hr-work-center/overview',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const cfg = loadConfig();
      const bkk = getCurrentBangkokDateParts();
      const rawDate = String(req.query.date || '').trim();
      const rawFrom = String(req.query.dateFrom || '').trim();
      const rawTo = String(req.query.dateTo || '').trim();
      const targetDate = rawDate ? normalizeWorkDateString(rawDate) : bkk.todayYmd;
      const dateFrom = rawFrom ? normalizeWorkDateString(rawFrom) : bkk.monthStartYmd;
      const dateTo = rawTo ? normalizeWorkDateString(rawTo) : bkk.todayYmd;
      const department = req.query.department ? String(req.query.department).trim() : '';
      const activeTab = resolveWorkCenterTab(req.query.tab ?? req.query.bucket);
      const search = String(req.query.search || '').trim();
      const requestedPage = Number.parseInt(String(req.query.page || '1'), 10);
      const pageSize = resolveWorkCenterPageSize(req.query.pageSize);

      const effectivePolicy = await getSystemEffectiveDatePolicy();
      const hidePreEffective = effectivePolicy.hidePreEffectiveData;
      const isTargetPreEffective = hidePreEffective && targetDate < effectivePolicy.effectiveDate;
      const deptWhere = department ? ' AND p.department_name = ?' : '';
      const todayParams: unknown[] = department ? [targetDate, department] : [targetDate];
      const effectiveWhere = hidePreEffective ? ' AND a.work_date >= ?' : '';
      const rangeParams: unknown[] = [dateFrom, dateTo];
      if (hidePreEffective) rangeParams.push(effectivePolicy.effectiveDate);
      if (department) rangeParams.push(department);

      const [
        todayRows,
        rangeQueueRows,
        unmatchedRows,
        conflictRows,
        periodStatus,
        completenessSnapshot,
        lastSyncRows,
      ] = await Promise.all([
        isTargetPreEffective
          ? Promise.resolve([])
          : dbQuery<{
          id: number;
          person_id: string;
          full_name: string | null;
          department_name: string | null;
          work_date: string | Date;
          shift_code: string | null;
          shift_name: string | null;
          scheduled_start: string | null;
          scheduled_end: string | null;
          check_in_time: string | null;
          check_out_time: string | null;
          status: string;
          attendance_status: string | null;
          is_late: number;
          late_minutes: number;
          early_checkout_indicator: number;
          review_status: string | null;
          late_scan_review_required: number | null;
        }>(
          `SELECT a.id, a.person_id,
                  COALESCE(p.full_name, a.person_id) AS full_name,
                  COALESCE(p.department_name, 'ไม่ระบุหน่วยงาน') AS department_name,
                  a.work_date,
                  a.shift_code, a.shift_name, a.scheduled_start, a.scheduled_end,
                  a.check_in_time, a.check_out_time, a.status, a.attendance_status,
                  a.is_late, a.late_minutes, a.early_checkout_indicator, a.review_status,
                  COALESCE(a.late_scan_review_required, 0) AS late_scan_review_required
           FROM attendance a
           LEFT JOIN personnel p ON p.person_id = a.person_id
           WHERE a.work_date = ?${deptWhere}
           ORDER BY a.scheduled_start ASC, COALESCE(p.full_name, a.person_id) ASC`,
          todayParams
        ),
        dbQuery<WorkCenterQueueRowInput>(
          `SELECT a.id, a.person_id,
                  COALESCE(p.full_name, a.person_id) AS full_name,
                  COALESCE(p.department_name, 'ไม่ระบุหน่วยงาน') AS department_name,
                  a.work_date,
                  a.shift_code, a.shift_name, a.status, a.attendance_status,
                  a.is_late, a.late_minutes, a.early_checkout_indicator,
                  a.review_status, a.reviewed_by, a.reviewed_at,
                  COALESCE(a.late_scan_review_required, 0) AS late_scan_review_required
           FROM attendance a
           LEFT JOIN personnel p ON p.person_id = a.person_id
           WHERE a.work_date >= ? AND a.work_date <= ?${effectiveWhere}${deptWhere}
           ORDER BY a.work_date DESC, a.id DESC`,
          rangeParams
        ),
        dbQuery<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM raw_scan_mappings WHERE mapping_state = 'UNMATCHED'`
        ),
        dbQuery<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM raw_scan_mappings WHERE mapping_state = 'CONFLICT'`
        ),
        isPeriodClosed(bkk.currentYearMonth),
        evaluateCompletenessSnapshot({
          dateFrom: targetDate,
          dateTo: targetDate,
          department: department || undefined,
        }),
        dbQuery<{ id: number; status: string; completed_at: string | null }>(
          'SELECT id, status, finished_at AS completed_at FROM sync_runs ORDER BY id DESC LIMIT 1'
        ),
      ]);

      const scheduledToday = Math.max(
        todayRows.length,
        completenessSnapshot.metrics.expectedShiftCount
      );
      const inProgressCount = todayRows.filter((r) =>
        ['IN_PROGRESS', 'LATE_IN_PROGRESS', 'NOT_STARTED', 'AWAITING_CHECKIN'].includes(
          String(r.status || '').toUpperCase()
        )
      ).length;
      const completedTodayCount = todayRows.filter(
        (r) =>
          String(r.attendance_status || '').toUpperCase() === 'COMPLETE' ||
          ['NORMAL', 'LATE'].includes(String(r.status || '').toUpperCase())
      ).length;
      const lateTodayCount = todayRows.filter(
        (r) => Number(r.is_late) === 1 || String(r.status || '').toUpperCase() === 'LATE'
      ).length;
      const missingScanTodayCount = todayRows.filter((r) =>
        ['NO_SCAN', 'MISSING_CHECKIN', 'MISSING_CHECKOUT'].includes(
          String(r.status || '').toUpperCase()
        )
      ).length;

      const allQueueItems = rangeQueueRows.map((row) =>
        classifyWorkCenterQueueItem(row, targetDate)
      );

      const {
        bucketCounts,
        filteredBucketCounts,
        totalItems,
        page,
        pageSize: resolvedPageSize,
        totalPages,
        items: pagedQueueItems,
      } = filterAndPaginateWorkCenterQueue({
        allItems: allQueueItems,
        tab: activeTab,
        search,
        page: Number.isFinite(requestedPage) ? requestedPage : 1,
        pageSize,
      });

      const pendingReviewCount = bucketCounts.URGENT + bucketCounts.PENDING;

      res.json({
        effectiveDatePolicy: effectivePolicy,
        targetDate,
        dateFrom,
        dateTo,
        department: department || null,
        activeTab,
        search,
        overview: {
          scheduledToday,
          inProgress: inProgressCount,
          completed: completedTodayCount,
          late: lateTodayCount,
          missingScan: missingScanTodayCount,
          pendingReview: pendingReviewCount,
          incompleteData:
            completenessSnapshot.metrics.missingAttendanceCount +
            completenessSnapshot.metrics.unprocessedScanCount,
          unmatchedRawScans: Number(unmatchedRows[0]?.cnt || 0),
          conflictRawScans: Number(conflictRows[0]?.cnt || 0),
          lateScanReviewRequiredCount: todayRows.filter(
            (r) => Number(r.late_scan_review_required || 0) === 1
          ).length,
        },
        periodStatus,
        lastScannerSync: lastSyncRows[0] || null,
        hosofficePreviewReadiness: {
          livePushEnabled: cfg.hosofficePush.livePushEnabled,
          modeLabelThai: cfg.hosofficePush.livePushEnabled
            ? 'เปิดส่งข้อมูลจริง'
            : 'โหมดตรวจสอบพรีวิวก่อนส่ง (ไม่เขียนทับ HOSOffice)',
          approvedRecordsInRange: bucketCounts.COMPLETED,
        },
        bucketCounts,
        filteredBucketCounts,
        totalItems,
        page,
        pageSize: resolvedPageSize,
        totalPages,
        queueItems: pagedQueueItems,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);
