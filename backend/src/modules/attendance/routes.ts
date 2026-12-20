import { Router } from 'express';
import { dbQuery, dbExecute } from '../../database/adapter.ts';
import { getCurrentBangkokDateParts } from '../../utils/crypto.ts';
import { requireAuth, requireRoles, enforceOwnPersonMapping } from '../../middleware/auth.ts';
import {
  getHalfDayPreCheckinWindowMinutes,
  previewReprocessRange,
  reprocessAttendanceRange,
  chunkedReprocessAttendanceRange,
  getRawScansHistoricalDateBounds,
  inspectHistoricalMappingScope,
  resolveRawScanPersonnelMappings,
  type MappingResolutionStats,
} from './processor.ts';
import { addDaysYmd } from './matchingEngine.ts';
import { evaluateAttendanceLifecycle } from './lifecycle.ts';
import { writeAuditLog } from '../audit/service.ts';
import { verifyActorReauthentication } from '../auth/reauth.ts';
import {
  issueHistoricalConfirmationChallenge,
  verifyAndAcquireHistoricalConfirmation,
  completeHistoricalConfirmation,
  releaseHistoricalConfirmationOnError,
  HistoricalConfirmationError,
} from '../scanners/historicalConfirmation.ts';
import {
  assertRoleAuthorizedForDateRange,
  validateAndNormalizeScannerSyncRange,
  ScannerSyncRangeError,
} from '../scanners/syncRange.ts';
import {
  loadHospitalHolidaysForRange,
  resolveHolidayForPersonDate,
  type HospitalHolidayRow,
} from '../holidays/service.ts';
import {
  applyEffectiveDateRangeGuard,
  getSystemEffectiveDatePolicy,
} from '../settings/effectiveDate.ts';
import { enumerateMonthsInRange, findClosedPeriodsInRange, isPeriodClosed } from '../periods/lock.ts';

export const attendanceRouter = Router();

const ALLOWED_LEAVE_TYPES = new Set(['HALF_DAY_MORNING', 'HALF_DAY_AFTERNOON', 'CUSTOM_PARTIAL']);
const ALLOWED_REVIEW_STATUSES = new Set([
  'PENDING',
  'REVIEWED',
  'VERIFIED_APPROVED',
  'NEEDS_RE_REVIEW',
  'REJECTED',
]);

function applyAttendanceStatusFilter(
  statusFilter: string,
  conditions: string[],
  params: unknown[]
): void {
  const normalized = statusFilter.trim().toUpperCase();
  if (!normalized || normalized === 'ALL') return;

  if (normalized === 'EARLY_CHECKOUT') {
    conditions.push('a.early_checkout_indicator = 1');
  } else if (normalized === 'NEEDS_RE_REVIEW') {
    conditions.push("a.review_status = 'NEEDS_RE_REVIEW'");
  } else if (normalized === 'PENDING_REVIEW') {
    conditions.push(
      "(a.review_status IN ('PENDING', 'PENDING_REVIEW', 'NEEDS_RE_REVIEW') OR a.review_status IS NULL OR a.review_status = '')"
    );
  } else if (normalized === 'COMPLETE') {
    conditions.push("a.attendance_status = 'COMPLETE'");
  } else if (normalized === 'MISSING_CHECKIN') {
    conditions.push("a.status = 'MISSING_CHECKIN'");
  } else if (normalized === 'MISSING_OR_NO_SCAN') {
    conditions.push("a.status IN ('NO_SCAN', 'MISSING_CHECKIN', 'MISSING_CHECKOUT')");
  } else if (normalized === 'LATE_PRIMARY') {
    conditions.push("a.status = 'LATE'");
  } else if (normalized === 'LATE') {
    conditions.push("(a.is_late = 1 OR a.status = 'LATE')");
  } else if (normalized === 'IN_PROGRESS') {
    conditions.push("(a.status = 'IN_PROGRESS' OR a.attendance_status = 'IN_PROGRESS')");
  } else if (normalized === 'LATE_IN_PROGRESS') {
    conditions.push("(a.status = 'LATE_IN_PROGRESS' OR a.attendance_status = 'LATE_IN_PROGRESS')");
  } else if (normalized === 'IN_PROGRESS_OR_PENDING') {
    conditions.push(
      "a.status NOT IN ('NORMAL', 'LATE', 'NO_SCAN', 'MISSING_CHECKIN', 'MISSING_CHECKOUT')"
    );
  } else {
    conditions.push('a.status = ?');
    params.push(normalized);
  }
}

function resolveAttendanceSort(sortByRaw: unknown, sortDirRaw: unknown): { col: string; dir: 'ASC' | 'DESC' } {
  const dir = String(sortDirRaw || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
  const map: Record<string, string> = {
    work_date: 'a.work_date',
    person_id: 'a.person_id',
    full_name: 'p.full_name',
    department_name: 'p.department_name',
    late_minutes: 'a.late_minutes',
    early_checkout_minutes: 'a.early_checkout_minutes',
    status: 'a.status',
    review_status: 'a.review_status',
  };
  return {
    col: map[String(sortByRaw || '').trim()] || 'a.work_date',
    dir,
  };
}

interface AttendanceSummaryRow {
  totalCount: number;
  pendingCount: number;
  inProgressCount: number;
  verifiedCount: number;
  normalCount: number;
  latePrimaryCount: number;
  lateOccurrencesCount: number;
  missingOrNoScanCount: number;
  noScanCount: number;
  missingCheckinCount: number;
  missingCheckoutCount: number;
  missingCheckoutAndLateCount: number;
  earlyCheckoutCount: number;
  inProgressOrPendingCount: number;
}

function mapAttendanceSummaryRow(row: Partial<AttendanceSummaryRow> | undefined) {
  const total = Number(row?.totalCount || 0);
  const normal = Number(row?.normalCount || 0);
  const late = Number(row?.latePrimaryCount || 0);
  const missingOrNoScan = Number(row?.missingOrNoScanCount || 0);
  const inProgressOrPending = Number(row?.inProgressOrPendingCount || 0);
  return {
    total,
    normal,
    late,
    lateOrEarly: late,
    lateOccurrences: Number(row?.lateOccurrencesCount || 0),
    missingOrNoScan,
    noScan: Number(row?.noScanCount || 0),
    missingCheckin: Number(row?.missingCheckinCount || 0),
    missingCheckout: Number(row?.missingCheckoutCount || 0),
    missingCheckoutAndLate: Number(row?.missingCheckoutAndLateCount || 0),
    earlyCheckout: Number(row?.earlyCheckoutCount || 0),
    inProgressOrPending,
    pendingReview: Number(row?.pendingCount || 0),
  };
}

async function queryAttendanceFilterMeta(
  dateFrom: string,
  dateTo: string,
  includeMeta: boolean
): Promise<{
  availableDepartments: string[];
  availablePersonnelTypes: Array<{ code: string; name: string }>;
  holidays: HospitalHolidayRow[];
}> {
  if (!includeMeta) {
    return { availableDepartments: [], availablePersonnelTypes: [], holidays: [] };
  }
  const [deptRows, typeRows, holidays] = await Promise.all([
    dbQuery<{ department_name: string }>(
      "SELECT DISTINCT department_name FROM personnel WHERE is_active = 1 AND department_name <> '' ORDER BY department_name ASC"
    ),
    dbQuery<{ personnel_type_code: string; personnel_type_name: string }>(
      `SELECT DISTINCT personnel_type_code, personnel_type_name
       FROM personnel
       WHERE is_active = 1 AND personnel_type_code <> ''
       ORDER BY personnel_type_name ASC`
    ),
    loadHospitalHolidaysForRange(dateFrom, dateTo).catch(() => [] as HospitalHolidayRow[]),
  ]);
  return {
    availableDepartments: deptRows.map((d) => d.department_name),
    availablePersonnelTypes: typeRows.map((t) => ({
      code: t.personnel_type_code,
      name: t.personnel_type_name || t.personnel_type_code,
    })),
    holidays,
  };
}

// B3. My Attendance & My Shifts (Own-Only Enforced)
attendanceRouter.get(
  '/me/attendance',
  requireAuth,
  enforceOwnPersonMapping,
  async (req, res, next) => {
    try {
      const personId = req.user!.approvedPersonId!;
      const bkk = getCurrentBangkokDateParts();
      const rawDateFrom = String(req.query.dateFrom || `${bkk.currentYear}-01-01`).trim();
      const rawDateTo = String(req.query.dateTo || `${bkk.currentYear}-12-31`).trim();
      const effectivePolicy = await getSystemEffectiveDatePolicy();
      const guard = applyEffectiveDateRangeGuard(rawDateFrom, rawDateTo, effectivePolicy, 'HIDE');
      const dateFrom = guard.effectiveFrom;
      const dateTo = guard.effectiveTo;

      const rawItems = guard.fullyExcluded
        ? []
        : await dbQuery<{
            id: number;
            person_id: string;
            work_date: string;
            shift_code: string | null;
            shift_name: string | null;
            scheduled_start: string | null;
            scheduled_end: string | null;
            evaluated_start_time: string | null;
            evaluated_end_time: string | null;
            check_in_time: string | null;
            check_out_time: string | null;
            status: string;
            attendance_status: string | null;
            secondary_flags: string | null;
            is_late: number;
            late_minutes: number;
            early_checkout_indicator: number;
            early_checkout_minutes: number;
            review_status: string;
            review_reason: string | null;
            leave_type: string | null;
            leave_start_time: string | null;
            leave_end_time: string | null;
            cutoff_timestamp?: string | null;
            mapping_status?: string | null;
          }>(
            `SELECT * FROM attendance
             WHERE person_id = ? AND work_date >= ? AND work_date <= ?
             ORDER BY work_date DESC, scheduled_start ASC`,
            [personId, dateFrom, dateTo]
          );

      const personRows = await dbQuery<{ department_name: string }>(
        'SELECT department_name FROM personnel WHERE person_id = ? LIMIT 1',
        [personId]
      );
      const deptName = personRows[0]?.department_name || '';
      const allHolidays = await loadHospitalHolidaysForRange(rawDateFrom, rawDateTo);
      const holidays: HospitalHolidayRow[] = allHolidays.filter(
        (h) =>
          h.scope_type === 'ALL' ||
          (h.scope_type === 'DEPARTMENT' && Boolean(deptName && h.department_name === deptName)) ||
          (h.scope_type === 'PERSON' && h.person_id === personId)
      );

      const items = rawItems.map((row) => {
        const wDate = String(row.work_date).slice(0, 10);
        const h = resolveHolidayForPersonDate({
          workDate: wDate,
          personId,
          departmentName: deptName,
          holidays,
        });
        const lc = evaluateAttendanceLifecycle({
          workDate: String(row.work_date).slice(0, 10),
          scheduledStart: row.scheduled_start,
          scheduledEnd: row.scheduled_end,
          evaluatedStart: row.evaluated_start_time,
          evaluatedEnd: row.evaluated_end_time,
          cutoffTimestamp: row.cutoff_timestamp,
          checkInTime: row.check_in_time,
          checkOutTime: row.check_out_time,
          status: row.status,
          attendanceStatus: row.attendance_status,
          isLate: row.is_late,
          lateMinutes: row.late_minutes,
          earlyCheckoutIndicator: row.early_checkout_indicator,
          earlyCheckoutMinutes: row.early_checkout_minutes,
          mappingStatus: row.mapping_status,
          holidayName: h?.holiday_name || null,
          holidayPolicy: h?.override_policy || null,
          leaveType: row.leave_type,
          referenceNowBkk: bkk.nowDateTimeBkk,
        });
        return {
          ...row,
          lifecycleState: lc.lifecycleState,
          lifecycleLabelThai: lc.thaiLabel,
          isFinalized: lc.isFinalized,
          remainingCheckinWindowMinutes: lc.remainingCheckinWindowMinutes,
          remainingShiftMinutes: lc.remainingShiftMinutes,
          phases: lc.phases,
        };
      });

      // Build todayStatusCard from today's attendance row, today's shift assignment, or holiday
      let todayStatusCard: Record<string, unknown> | null = null;
      const isTodayPreEffective =
        effectivePolicy.hidePreEffectiveData && bkk.todayYmd < effectivePolicy.effectiveDate;
      const todayItem = isTodayPreEffective
        ? undefined
        : items.find((i) => String(i.work_date).slice(0, 10) === bkk.todayYmd);
      const todayHoliday = resolveHolidayForPersonDate({
        workDate: bkk.todayYmd,
        personId,
        departmentName: deptName,
        holidays,
      });
      if (isTodayPreEffective) {
        todayStatusCard = null;
      } else if (todayItem) {
        todayStatusCard = {
          workDate: bkk.todayYmd,
          shiftCode: todayItem.shift_code,
          shiftName: todayItem.shift_name,
          scheduledStart: todayItem.scheduled_start,
          scheduledEnd: todayItem.scheduled_end,
          checkInTime: todayItem.check_in_time,
          checkOutTime: todayItem.check_out_time,
          lateMinutes: todayItem.late_minutes,
          lifecycleState: todayItem.lifecycleState,
          lifecycleLabelThai: todayItem.lifecycleLabelThai,
          isFinalized: todayItem.isFinalized,
          remainingCheckinWindowMinutes: todayItem.remainingCheckinWindowMinutes,
          remainingShiftMinutes: todayItem.remainingShiftMinutes,
          phases: todayItem.phases,
          holiday: todayHoliday,
        };
      } else {
        const todayShifts = await dbQuery<{
          snapshot_shift_code: string;
          snapshot_shift_name: string;
          snapshot_start_time: string;
          snapshot_end_time: string;
          snapshot_cutoff_time: string;
          snapshot_is_cross_midnight: number;
        }>(
          `SELECT snapshot_shift_code, snapshot_shift_name, snapshot_start_time,
                  snapshot_end_time, snapshot_cutoff_time, snapshot_is_cross_midnight
           FROM shift_assignments
           WHERE person_id = ? AND work_date = ? AND status = 'ACTIVE'
           ORDER BY snapshot_start_time ASC LIMIT 1`,
          [personId, bkk.todayYmd]
        );
        if (todayShifts[0]) {
          const ts = todayShifts[0];
          const lc = evaluateAttendanceLifecycle({
            workDate: bkk.todayYmd,
            startTime: ts.snapshot_start_time,
            endTime: ts.snapshot_end_time,
            cutoffTime: ts.snapshot_cutoff_time,
            isCrossMidnight: ts.snapshot_is_cross_midnight,
            holidayName: todayHoliday?.holiday_name || null,
            holidayPolicy: todayHoliday?.override_policy || null,
            referenceNowBkk: bkk.nowDateTimeBkk,
          });
          todayStatusCard = {
            workDate: bkk.todayYmd,
            shiftCode: ts.snapshot_shift_code,
            shiftName: ts.snapshot_shift_name,
            scheduledStart: lc.evaluatedStart,
            scheduledEnd: lc.evaluatedEnd,
            checkInTime: null,
            checkOutTime: null,
            lateMinutes: 0,
            lifecycleState: lc.lifecycleState,
            lifecycleLabelThai: lc.thaiLabel,
            isFinalized: lc.isFinalized,
            remainingCheckinWindowMinutes: lc.remainingCheckinWindowMinutes,
            remainingShiftMinutes: lc.remainingShiftMinutes,
            phases: lc.phases,
            holiday: todayHoliday,
          };
        } else {
          const lc = evaluateAttendanceLifecycle({
            workDate: bkk.todayYmd,
            status: todayHoliday ? 'OFF_DAY' : 'NO_SHIFT',
            holidayName: todayHoliday?.holiday_name || null,
            holidayPolicy: todayHoliday?.override_policy || null,
            referenceNowBkk: bkk.nowDateTimeBkk,
          });
          todayStatusCard = {
            workDate: bkk.todayYmd,
            shiftCode: null,
            shiftName: todayHoliday ? todayHoliday.holiday_name : 'ไม่มีตารางเวรวันนี้',
            scheduledStart: null,
            scheduledEnd: null,
            checkInTime: null,
            checkOutTime: null,
            lateMinutes: 0,
            lifecycleState: lc.lifecycleState,
            lifecycleLabelThai: lc.thaiLabel,
            isFinalized: true,
            remainingCheckinWindowMinutes: null,
            remainingShiftMinutes: null,
            phases: [],
            holiday: todayHoliday,
          };
        }
      }

      const notes = await dbQuery<{
        id: number;
        attendance_id: number;
        reason_type: string;
        note_text: string;
        needs_re_review: number;
        created_by: string;
        created_at: string;
      }>(
        `SELECT id, attendance_id, reason_type, note_text, needs_re_review, created_by, created_at
         FROM attendance_notes
         WHERE person_id = ? AND visible_to_employee = 1
         ORDER BY id DESC`,
        [personId]
      );

      const leaves = guard.fullyExcluded
        ? []
        : await dbQuery(
            `SELECT id, person_id, work_date, shift_assignment_id, leave_type, leave_start_time, leave_end_time, reason, status
             FROM attendance_leaves
             WHERE person_id = ? AND status = 'ACTIVE' AND work_date >= ? AND work_date <= ?
             ORDER BY work_date DESC`,
            [personId, dateFrom, dateTo]
          );

      const totalShifts = items.length;
      const lateOccurrences = items.filter((i) => Number(i.is_late) === 1).length;
      const totalLateMinutes = items.reduce((acc, i) => acc + Number(i.late_minutes || 0), 0);
      const earlyCheckoutCount = items.filter((i) => Number(i.early_checkout_indicator) === 1).length;
      const missingCheckinCount = items.filter(
        (i) => i.status === 'MISSING_CHECKIN' || i.attendance_status === 'MISSING_CHECKIN'
      ).length;
      const completeCount = items.filter(
        (i) => i.attendance_status === 'COMPLETE' || i.status === 'NORMAL' || i.status === 'LATE'
      ).length;
      const needsReReviewCount = items.filter((i) => i.review_status === 'NEEDS_RE_REVIEW').length;

      res.json({
        personId,
        effectiveDatePolicy: effectivePolicy,
        todayStatusCard,
        holidays,
        summary: {
          totalShifts,
          lateOccurrences,
          totalLateMinutes,
          normalCount: items.filter((i) => i.status === 'NORMAL').length,
          lateOnlyCount: items.filter((i) => i.status === 'LATE').length,
          completeCount,
          inProgressCount: items.filter((i) => i.lifecycleState === 'IN_PROGRESS' || i.lifecycleState === 'LATE_IN_PROGRESS').length,
          noScanCount: items.filter((i) => i.status === 'NO_SCAN').length,
          missingCheckinCount,
          missingCheckoutCount: items.filter((i) => i.status === 'MISSING_CHECKOUT').length,
          earlyCheckoutCount,
          needsReReviewCount,
        },
        items,
        notes,
        leaves,
      });
    } catch (err) {
      next(err);
    }
  }
);

attendanceRouter.get(
  '/me/shifts',
  requireAuth,
  enforceOwnPersonMapping,
  async (req, res, next) => {
    try {
      const personId = req.user!.approvedPersonId!;
      const items = await dbQuery(
        `SELECT * FROM shift_assignments
         WHERE person_id = ? AND status = 'ACTIVE'
         ORDER BY work_date DESC, snapshot_start_time ASC`,
        [personId]
      );
      res.json({ personId, items });
    } catch (err) {
      next(err);
    }
  }
);

const ATTENDANCE_SUMMARY_SELECT_SQL = `
  COUNT(*) AS totalCount,
  SUM(CASE WHEN a.review_status IN ('PENDING', 'PENDING_REVIEW', 'NEEDS_RE_REVIEW') OR a.review_status IS NULL OR a.review_status = '' THEN 1 ELSE 0 END) AS pendingCount,
  SUM(CASE WHEN a.status IN ('IN_PROGRESS', 'LATE_IN_PROGRESS') THEN 1 ELSE 0 END) AS inProgressCount,
  SUM(CASE WHEN a.review_status IN ('REVIEWED', 'VERIFIED_APPROVED', 'VERIFIED', 'APPROVED') THEN 1 ELSE 0 END) AS verifiedCount,
  SUM(CASE WHEN a.status = 'NORMAL' THEN 1 ELSE 0 END) AS normalCount,
  SUM(CASE WHEN a.status = 'LATE' THEN 1 ELSE 0 END) AS latePrimaryCount,
  SUM(CASE WHEN a.is_late = 1 OR a.status = 'LATE' THEN 1 ELSE 0 END) AS lateOccurrencesCount,
  SUM(CASE WHEN a.status IN ('NO_SCAN', 'MISSING_CHECKIN', 'MISSING_CHECKOUT') THEN 1 ELSE 0 END) AS missingOrNoScanCount,
  SUM(CASE WHEN a.status = 'NO_SCAN' THEN 1 ELSE 0 END) AS noScanCount,
  SUM(CASE WHEN a.status = 'MISSING_CHECKIN' THEN 1 ELSE 0 END) AS missingCheckinCount,
  SUM(CASE WHEN a.status = 'MISSING_CHECKOUT' THEN 1 ELSE 0 END) AS missingCheckoutCount,
  SUM(CASE WHEN a.status = 'MISSING_CHECKOUT' AND (a.is_late = 1 OR a.late_minutes > 0) THEN 1 ELSE 0 END) AS missingCheckoutAndLateCount,
  SUM(CASE WHEN a.early_checkout_indicator = 1 THEN 1 ELSE 0 END) AS earlyCheckoutCount,
  SUM(CASE WHEN a.status NOT IN ('NORMAL', 'LATE', 'NO_SCAN', 'MISSING_CHECKIN', 'MISSING_CHECKOUT') THEN 1 ELSE 0 END) AS inProgressOrPendingCount`;

// B6. HR Attendance Management (Organization-Wide, server-side filter/sort/pagination + SQL summary)
attendanceRouter.get(
  '/attendance',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const bkk = getCurrentBangkokDateParts();
      const dateFrom = String(req.query.dateFrom || bkk.monthStartYmd).trim();
      const dateTo = String(req.query.dateTo || bkk.monthEndYmd).trim();
      const department = String(req.query.department || '').trim();
      const personnelType = String(req.query.personnelType || '').trim();
      const status = String(req.query.status || '').trim();
      const reviewStatus = String(req.query.reviewStatus || '').trim().toUpperCase();
      const search = String(req.query.search || '').trim();
      const includeMeta = req.query.includeMeta !== '0';
      const rawPageSizeStr = String(req.query.pageSize || '').trim().toUpperCase();
      const isAllMode = rawPageSizeStr === 'ALL';
      const hasPagination = req.query.page !== undefined || req.query.pageSize !== undefined;
      const page = Math.max(1, Number.parseInt(String(req.query.page || '1'), 10) || 1);
      const rawPageSize = Number.parseInt(rawPageSizeStr || '25', 10);
      const pageSize = Number.isFinite(rawPageSize) ? Math.min(500, Math.max(1, rawPageSize)) : 25;
      const effectivePolicy = await getSystemEffectiveDatePolicy();
      const sort = resolveAttendanceSort(req.query.sortBy, req.query.sortDir);

      // Base conditions WITHOUT status/reviewStatus so summary cards & queue tabs remain stable within the same scope
      const scopeConditions = ['a.work_date >= ?', 'a.work_date <= ?'];
      const scopeParams: unknown[] = [dateFrom, dateTo];
      if (effectivePolicy.hidePreEffectiveData) {
        scopeConditions.push('a.work_date >= ?');
        scopeParams.push(effectivePolicy.effectiveDate);
      }

      if (department) {
        scopeConditions.push('p.department_name = ?');
        scopeParams.push(department);
      }
      if (personnelType) {
        scopeConditions.push('(p.personnel_type_code = ? OR p.personnel_type_name = ?)');
        scopeParams.push(personnelType, personnelType);
      }
      if (search) {
        scopeConditions.push('(a.person_id LIKE ? OR p.full_name LIKE ? OR p.department_name LIKE ?)');
        scopeParams.push(`%${search}%`, `%${search}%`, `%${search}%`);
      }

      const conditions = [...scopeConditions];
      const params = [...scopeParams];
      if (status) {
        applyAttendanceStatusFilter(status, conditions, params);
      }
      if (reviewStatus === 'PENDING') {
        conditions.push(
          "(a.review_status IN ('PENDING', 'PENDING_REVIEW', 'NEEDS_RE_REVIEW') OR a.review_status IS NULL OR a.review_status = '')"
        );
      } else if (reviewStatus === 'IN_PROGRESS') {
        conditions.push("a.status IN ('IN_PROGRESS', 'LATE_IN_PROGRESS')");
      } else if (reviewStatus === 'VERIFIED') {
        conditions.push("a.review_status IN ('REVIEWED', 'VERIFIED_APPROVED', 'VERIFIED', 'APPROVED')");
      } else if (reviewStatus && reviewStatus !== 'ALL') {
        conditions.push('a.review_status = ?');
        params.push(reviewStatus);
      }

      const hasSubFilters = Boolean(status || (reviewStatus && reviewStatus !== 'ALL'));

      const [scopeSummaryRows, meta, filteredCountRows] = await Promise.all([
        dbQuery<AttendanceSummaryRow>(
          `SELECT ${ATTENDANCE_SUMMARY_SELECT_SQL}
           FROM attendance a
           INNER JOIN personnel p ON p.person_id = a.person_id
           WHERE ${scopeConditions.join(' AND ')}`,
          scopeParams
        ),
        queryAttendanceFilterMeta(dateFrom, dateTo, includeMeta),
        hasPagination && !isAllMode && hasSubFilters
          ? dbQuery<{ cnt: number }>(
              `SELECT COUNT(*) AS cnt
               FROM attendance a
               INNER JOIN personnel p ON p.person_id = a.person_id
               WHERE ${conditions.join(' AND ')}`,
              params
            )
          : Promise.resolve(null),
      ]);

      const scopeSummaryRow = scopeSummaryRows[0];
      let items: Array<Record<string, unknown>>;
      let totalCount: number;

      if (hasPagination && !isAllMode) {
        totalCount = hasSubFilters
          ? Number(filteredCountRows?.[0]?.cnt || 0)
          : Number(scopeSummaryRow?.totalCount || 0);
        items = await dbQuery(
          `SELECT a.*, p.full_name, p.department_name, p.personnel_type_code, p.personnel_type_name, p.fingle_id
           FROM attendance a
           INNER JOIN personnel p ON p.person_id = a.person_id
           WHERE ${conditions.join(' AND ')}
           ORDER BY ${sort.col} ${sort.dir}, a.person_id ASC, a.scheduled_start ASC
           LIMIT ? OFFSET ?`,
          [...params, pageSize, (page - 1) * pageSize]
        );
      } else {
        items = await dbQuery(
          `SELECT a.*, p.full_name, p.department_name, p.personnel_type_code, p.personnel_type_name, p.fingle_id
           FROM attendance a
           INNER JOIN personnel p ON p.person_id = a.person_id
           WHERE ${conditions.join(' AND ')}
           ORDER BY ${sort.col} ${sort.dir}, a.person_id ASC, a.scheduled_start ASC`,
          params
        );
        totalCount = items.length;
      }

      res.json({
        items,
        totalCount,
        page: hasPagination && !isAllMode ? page : 1,
        pageSize: isAllMode ? 'ALL' : hasPagination ? pageSize : totalCount || 25,
        totalPages: hasPagination && !isAllMode ? Math.max(1, Math.ceil(totalCount / pageSize)) : 1,
        summary: mapAttendanceSummaryRow(scopeSummaryRow),
        tabCounts: {
          all: Number(scopeSummaryRow?.totalCount || 0),
          pending: Number(scopeSummaryRow?.pendingCount || 0),
          inProgress: Number(scopeSummaryRow?.inProgressCount || 0),
          verified: Number(scopeSummaryRow?.verifiedCount || 0),
        },
        effectiveDatePolicy: effectivePolicy,
        ...(includeMeta ? meta : {}),
      });
    } catch (err) {
      next(err);
    }
  }
);

// B7. Attendance Review Queue & Notes / Review / Reprocess (Server-Side Filter/Sort/Pagination + Scoped Notes)
attendanceRouter.get(
  '/attendance-review',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const bkk = getCurrentBangkokDateParts();
      const dateFrom = String(req.query.dateFrom || bkk.monthStartYmd).trim();
      const dateTo = String(req.query.dateTo || bkk.monthEndYmd).trim();
      const department = String(req.query.department || '').trim();
      const personnelType = String(req.query.personnelType || '').trim();
      const statusFilter = String(req.query.status || '').trim();
      const reviewStatus = String(req.query.reviewStatus || '').trim().toUpperCase();
      const search = String(req.query.search || '').trim();
      const includeMeta = req.query.includeMeta !== '0';
      const rawPageSizeStr = String(req.query.pageSize || '').trim().toUpperCase();
      const isAllMode = rawPageSizeStr === 'ALL';
      const hasPagination = req.query.page !== undefined || req.query.pageSize !== undefined;
      const page = Math.max(1, Number.parseInt(String(req.query.page || '1'), 10) || 1);
      const rawPageSize = Number.parseInt(rawPageSizeStr || '25', 10);
      const pageSize = Number.isFinite(rawPageSize) ? Math.min(500, Math.max(1, rawPageSize)) : 25;
      const effectivePolicy = await getSystemEffectiveDatePolicy();
      const sort = resolveAttendanceSort(req.query.sortBy, req.query.sortDir);

      const scopeConditions = [
        'a.work_date >= ?',
        'a.work_date <= ?',
        "(a.status IN ('NO_SCAN', 'MISSING_CHECKIN', 'MISSING_CHECKOUT', 'LATE', 'PENDING_MAPPING') OR a.is_late = 1 OR a.early_checkout_indicator = 1 OR a.review_status = 'NEEDS_RE_REVIEW')",
      ];
      const scopeParams: unknown[] = [dateFrom, dateTo];
      if (effectivePolicy.hidePreEffectiveData) {
        scopeConditions.push('a.work_date >= ?');
        scopeParams.push(effectivePolicy.effectiveDate);
      }

      if (department) {
        scopeConditions.push('p.department_name = ?');
        scopeParams.push(department);
      }
      if (personnelType) {
        scopeConditions.push('(p.personnel_type_code = ? OR p.personnel_type_name = ?)');
        scopeParams.push(personnelType, personnelType);
      }
      if (search) {
        scopeConditions.push('(a.person_id LIKE ? OR p.full_name LIKE ? OR p.department_name LIKE ?)');
        scopeParams.push(`%${search}%`, `%${search}%`, `%${search}%`);
      }

      const conditions = [...scopeConditions];
      const params = [...scopeParams];
      if (statusFilter) {
        applyAttendanceStatusFilter(statusFilter, conditions, params);
      }
      if (reviewStatus === 'PENDING') {
        conditions.push(
          "(a.review_status IN ('PENDING', 'PENDING_REVIEW', 'NEEDS_RE_REVIEW') OR a.review_status IS NULL OR a.review_status = '')"
        );
      } else if (reviewStatus === 'IN_PROGRESS') {
        conditions.push("a.status IN ('IN_PROGRESS', 'LATE_IN_PROGRESS')");
      } else if (reviewStatus === 'VERIFIED') {
        conditions.push("a.review_status IN ('REVIEWED', 'VERIFIED_APPROVED', 'VERIFIED', 'APPROVED')");
      } else if (reviewStatus && reviewStatus !== 'ALL') {
        conditions.push('a.review_status = ?');
        params.push(reviewStatus);
      }

      const hasSubFilters = Boolean(statusFilter || (reviewStatus && reviewStatus !== 'ALL'));

      const [scopeSummaryRows, meta, filteredCountRows] = await Promise.all([
        dbQuery<AttendanceSummaryRow>(
          `SELECT ${ATTENDANCE_SUMMARY_SELECT_SQL}
           FROM attendance a
           INNER JOIN personnel p ON p.person_id = a.person_id
           WHERE ${scopeConditions.join(' AND ')}`,
          scopeParams
        ),
        queryAttendanceFilterMeta(dateFrom, dateTo, includeMeta),
        hasPagination && !isAllMode && hasSubFilters
          ? dbQuery<{ cnt: number }>(
              `SELECT COUNT(*) AS cnt
               FROM attendance a
               INNER JOIN personnel p ON p.person_id = a.person_id
               WHERE ${conditions.join(' AND ')}`,
              params
            )
          : Promise.resolve(null),
      ]);

      const scopeSummaryRow = scopeSummaryRows[0];
      let items: Array<Record<string, unknown>>;
      let totalCount: number;
      if (hasPagination && !isAllMode) {
        totalCount = hasSubFilters
          ? Number(filteredCountRows?.[0]?.cnt || 0)
          : Number(scopeSummaryRow?.totalCount || 0);
        items = await dbQuery(
          `SELECT a.*, p.full_name, p.department_name, p.personnel_type_code, p.personnel_type_name, p.fingle_id
           FROM attendance a
           INNER JOIN personnel p ON p.person_id = a.person_id
           WHERE ${conditions.join(' AND ')}
           ORDER BY ${sort.col} ${sort.dir}, a.person_id ASC, a.scheduled_start ASC
           LIMIT ? OFFSET ?`,
          [...params, pageSize, (page - 1) * pageSize]
        );
      } else {
        items = await dbQuery(
          `SELECT a.*, p.full_name, p.department_name, p.personnel_type_code, p.personnel_type_name, p.fingle_id
           FROM attendance a
           INNER JOIN personnel p ON p.person_id = a.person_id
           WHERE ${conditions.join(' AND ')}
           ORDER BY ${sort.col} ${sort.dir}, a.person_id ASC, a.scheduled_start ASC`,
          params
        );
        totalCount = items.length;
      }

      // Scope notes, review history, and leaves to the current page rows to avoid scanning/returning unrelated data
      const itemIds = items.map((it) => Number(it.id)).filter((id) => Number.isFinite(id) && id > 0);
      const itemPersonIds = Array.from(
        new Set(items.map((it) => String(it.person_id || '').trim()).filter(Boolean))
      );

      let notes: Array<Record<string, unknown>> = [];
      let reviewHistory: Array<Record<string, unknown>> = [];
      let matchingHistory: Array<Record<string, unknown>> = [];
      let leaves: Array<Record<string, unknown>> = [];

      if (itemIds.length > 0 && itemIds.length <= 500) {
        const idPlaceholders = itemIds.map(() => '?').join(', ');
        const personPlaceholders = itemPersonIds.map(() => '?').join(', ');
        [notes, reviewHistory, matchingHistory, leaves] = await Promise.all([
          dbQuery(
            `SELECT * FROM attendance_notes WHERE attendance_id IN (${idPlaceholders}) ORDER BY id DESC`,
            itemIds
          ),
          dbQuery(
            `SELECT * FROM hr_review_history WHERE attendance_id IN (${idPlaceholders}) ORDER BY id DESC LIMIT 100`,
            itemIds
          ),
          dbQuery(
            `SELECT * FROM attendance_matching_history WHERE attendance_id IN (${idPlaceholders}) ORDER BY id DESC LIMIT 100`,
            itemIds
          ),
          itemPersonIds.length > 0
            ? dbQuery(
                `SELECT * FROM attendance_leaves
                 WHERE status = 'ACTIVE' AND work_date >= ? AND work_date <= ?
                   AND person_id IN (${personPlaceholders})
                 ORDER BY work_date DESC, id DESC`,
                [dateFrom, dateTo, ...itemPersonIds]
              )
            : Promise.resolve([]),
        ]);
      } else if (itemIds.length > 500) {
        [notes, reviewHistory, matchingHistory, leaves] = await Promise.all([
          dbQuery(
            'SELECT * FROM attendance_notes WHERE work_date >= ? AND work_date <= ? ORDER BY id DESC LIMIT 500',
            [dateFrom, dateTo]
          ),
          dbQuery(
            'SELECT * FROM hr_review_history WHERE work_date >= ? AND work_date <= ? ORDER BY id DESC LIMIT 100',
            [dateFrom, dateTo]
          ),
          dbQuery(
            'SELECT * FROM attendance_matching_history WHERE work_date >= ? AND work_date <= ? ORDER BY id DESC LIMIT 100',
            [dateFrom, dateTo]
          ),
          dbQuery(
            `SELECT * FROM attendance_leaves
             WHERE status = 'ACTIVE' AND work_date >= ? AND work_date <= ?
             ORDER BY work_date DESC, id DESC LIMIT 500`,
            [dateFrom, dateTo]
          ),
        ]);
      }

      res.json({
        items,
        totalCount,
        page: hasPagination && !isAllMode ? page : 1,
        pageSize: isAllMode ? 'ALL' : hasPagination ? pageSize : totalCount || 25,
        totalPages: hasPagination && !isAllMode ? Math.max(1, Math.ceil(totalCount / pageSize)) : 1,
        summary: mapAttendanceSummaryRow(scopeSummaryRow),
        tabCounts: {
          all: Number(scopeSummaryRow?.totalCount || 0),
          pending: Number(scopeSummaryRow?.pendingCount || 0),
          inProgress: Number(scopeSummaryRow?.inProgressCount || 0),
          verified: Number(scopeSummaryRow?.verifiedCount || 0),
        },
        effectiveDatePolicy: effectivePolicy,
        ...(includeMeta ? meta : {}),
        notes,
        reviewHistory,
        matchingHistory,
        leaves,
      });
    } catch (err) {
      next(err);
    }
  }
);

// ATT-15: Half-Day / Partial Leave Endpoints (Never modifies shift templates)
attendanceRouter.get(
  '/attendance/leaves',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const bkk = getCurrentBangkokDateParts();
      const rawDateFrom = String(req.query.dateFrom || bkk.monthStartYmd).trim();
      const rawDateTo = String(req.query.dateTo || bkk.monthEndYmd).trim();
      const personId = String(req.query.personId || '').trim();
      const effectivePolicy = await getSystemEffectiveDatePolicy();
      const guard = applyEffectiveDateRangeGuard(rawDateFrom, rawDateTo, effectivePolicy, 'HIDE');
      if (guard.fullyExcluded) {
        res.json({ items: [], effectiveDatePolicy: effectivePolicy });
        return;
      }

      const conditions = ["l.status = 'ACTIVE'", 'l.work_date >= ?', 'l.work_date <= ?'];
      const params: unknown[] = [guard.effectiveFrom, guard.effectiveTo];
      if (personId) {
        conditions.push('l.person_id = ?');
        params.push(personId);
      }

      const items = await dbQuery(
        `SELECT l.*, p.full_name, p.department_name
         FROM attendance_leaves l
         INNER JOIN personnel p ON p.person_id = l.person_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY l.work_date DESC, l.id DESC`,
        params
      );
      res.json({ items, effectiveDatePolicy: effectivePolicy });
    } catch (err) {
      next(err);
    }
  }
);

attendanceRouter.post(
  '/attendance/leaves',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const personId = String(req.body?.personId || '').trim();
      const workDate = String(req.body?.workDate || '').trim();
      const shiftAssignmentIdRaw = req.body?.shiftAssignmentId;
      const shiftAssignmentId =
        shiftAssignmentIdRaw !== undefined &&
        shiftAssignmentIdRaw !== null &&
        String(shiftAssignmentIdRaw).trim() !== ''
          ? Number(shiftAssignmentIdRaw)
          : null;
      const leaveType = String(req.body?.leaveType || 'HALF_DAY_MORNING').trim().toUpperCase();
      const leaveStartTime = String(req.body?.leaveStartTime || '').trim();
      const leaveEndTime = String(req.body?.leaveEndTime || '').trim();
      const reason = req.body?.reason ? String(req.body.reason).trim() : null;
      const autoReprocess = req.body?.autoReprocess !== false;
      const referenceNowBkk = req.body?.referenceNowBkk
        ? String(req.body.referenceNowBkk).trim()
        : undefined;

      if (!personId || !/^\d{4}-\d{2}-\d{2}$/.test(workDate)) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'กรุณาระบุรหัสบุคลากร (personId) และวันที่ลาในรูปแบบ YYYY-MM-DD',
          requestId: req.requestId,
        });
        return;
      }
      if (!ALLOWED_LEAVE_TYPES.has(leaveType)) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'ประเภทการลาต้องเป็น HALF_DAY_MORNING, HALF_DAY_AFTERNOON หรือ CUSTOM_PARTIAL',
          requestId: req.requestId,
        });
        return;
      }
      if (!/^\d{2}:\d{2}$/.test(leaveStartTime) || !/^\d{2}:\d{2}$/.test(leaveEndTime)) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'กรุณาระบุเวลาเริ่มลาและเวลาสิ้นสุดการลาในรูปแบบ HH:mm',
          requestId: req.requestId,
        });
        return;
      }
      if (leaveStartTime >= leaveEndTime) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'เวลาเริ่มลาต้องน้อยกว่าเวลาสิ้นสุดการลา',
          requestId: req.requestId,
        });
        return;
      }

      const periodLock = await isPeriodClosed(workDate);
      if (periodLock.closed) {
        res.status(409).json({
          error: 'PERIOD_CLOSED',
          message: `ไม่สามารถบันทึกการลาในงวดเดือน ${periodLock.periodYm} ได้เนื่องจากปิดรอบบัญชีเวลาแล้ว`,
          periodYm: periodLock.periodYm,
          requestId: req.requestId,
        });
        return;
      }

      const personRows = await dbQuery<{ person_id: string }>(
        'SELECT person_id FROM personnel WHERE person_id = ? LIMIT 1',
        [personId]
      );
      if (personRows.length === 0) {
        res.status(404).json({
          error: 'PERSONNEL_NOT_FOUND',
          message: 'ไม่พบข้อมูลบุคลากรที่ต้องการบันทึกการลา',
          requestId: req.requestId,
        });
        return;
      }

      const ins = await dbExecute(
        `INSERT INTO attendance_leaves (
          person_id, work_date, shift_assignment_id, leave_type, leave_start_time, leave_end_time,
          reason, status, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?)`,
        [
          personId,
          workDate,
          shiftAssignmentId,
          leaveType,
          leaveStartTime,
          leaveEndTime,
          reason,
          req.user!.username,
        ]
      );

      let reprocessResult: unknown = null;
      if (autoReprocess) {
        reprocessResult = await reprocessAttendanceRange({
          dateFrom: workDate,
          dateTo: workDate,
          personId,
          referenceNowBkk,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          requestId: req.requestId,
          ipAddress: req.ip || '127.0.0.1',
        });
      }

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'ATTENDANCE_LEAVE_CREATED',
        targetType: 'ATTENDANCE_LEAVE',
        targetId: String(ins.insertId),
        result: 'SUCCESS',
        detail: {
          personId,
          workDate,
          shiftAssignmentId,
          leaveType,
          leaveStartTime,
          leaveEndTime,
          reason,
        },
      });

      res.status(201).json({
        id: ins.insertId,
        personId,
        workDate,
        shiftAssignmentId,
        leaveType,
        leaveStartTime,
        leaveEndTime,
        reason,
        status: 'ACTIVE',
        reprocessResult,
      });
    } catch (err) {
      next(err);
    }
  }
);

attendanceRouter.delete(
  '/attendance/leaves/:id',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const leaveId = Number(req.params.id);
      if (!Number.isInteger(leaveId) || leaveId <= 0) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'รหัสรายการลาไม่ถูกต้อง',
          requestId: req.requestId,
        });
        return;
      }

      const rows = await dbQuery<{ id: number; person_id: string; work_date: string }>(
        "SELECT id, person_id, work_date FROM attendance_leaves WHERE id = ? AND status = 'ACTIVE' LIMIT 1",
        [leaveId]
      );
      if (rows.length === 0) {
        res.status(404).json({
          error: 'LEAVE_NOT_FOUND',
          message: 'ไม่พบรายการลาที่ต้องการยกเลิก',
          requestId: req.requestId,
        });
        return;
      }

      const lv = rows[0];
      const periodLock = await isPeriodClosed(lv.work_date);
      if (periodLock.closed) {
        res.status(409).json({
          error: 'PERIOD_CLOSED',
          message: `ไม่สามารถยกเลิกการลาในงวดเดือน ${periodLock.periodYm} ได้เนื่องจากปิดรอบบัญชีเวลาแล้ว`,
          periodYm: periodLock.periodYm,
          requestId: req.requestId,
        });
        return;
      }

      await dbExecute(
        "UPDATE attendance_leaves SET status = 'CANCELLED', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        [leaveId]
      );

      let reprocessResult: unknown = null;
      if (String(req.query.autoReprocess || 'true').toLowerCase() !== 'false') {
        reprocessResult = await reprocessAttendanceRange({
          dateFrom: String(lv.work_date).slice(0, 10),
          dateTo: String(lv.work_date).slice(0, 10),
          personId: lv.person_id,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          requestId: req.requestId,
          ipAddress: req.ip || '127.0.0.1',
        });
      }

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'ATTENDANCE_LEAVE_CANCELLED',
        targetType: 'ATTENDANCE_LEAVE',
        targetId: String(leaveId),
        result: 'SUCCESS',
        detail: { personId: lv.person_id, workDate: lv.work_date },
      });

      res.json({
        status: 'CANCELLED',
        id: leaveId,
        reprocessResult,
      });
    } catch (err) {
      next(err);
    }
  }
);

// ATT-15: Attendance Matching Central Settings (half_day_pre_checkin_window_minutes: 30/60/120)
attendanceRouter.get(
  '/attendance/settings',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (_req, res, next) => {
    try {
      const halfDayPreCheckinWindowMinutes = await getHalfDayPreCheckinWindowMinutes();
      const rows = await dbQuery('SELECT * FROM attendance_settings ORDER BY setting_key ASC');
      res.json({
        halfDayPreCheckinWindowMinutes,
        settings: rows,
      });
    } catch (err) {
      next(err);
    }
  }
);

attendanceRouter.put(
  '/attendance/settings',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const minutes = Number(req.body?.halfDayPreCheckinWindowMinutes);
      if (!Number.isInteger(minutes) || minutes < 0 || minutes > 240) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message:
            'ค่าช่วงเวลารับสแกนเข้าก่อนเริ่มงานหลังลาครึ่งวันต้องเป็นจำนวนเต็มระหว่าง 0 ถึง 240 นาที (เช่น 30, 60, 120)',
          requestId: req.requestId,
        });
        return;
      }

      const existing = await dbQuery<{ setting_key: string }>(
        "SELECT setting_key FROM attendance_settings WHERE setting_key = 'half_day_pre_checkin_window_minutes' LIMIT 1"
      );
      if (existing.length === 0) {
        await dbExecute(
          `INSERT INTO attendance_settings (setting_key, setting_value, description, updated_by)
           VALUES ('half_day_pre_checkin_window_minutes', ?, 'ช่วงเวลารับสแกนเข้าก่อนเวลาเริ่มปฏิบัติงานหลังลาครึ่งวันเช้า (นาที)', ?)`,
          [String(minutes), req.user!.username]
        );
      } else {
        await dbExecute(
          `UPDATE attendance_settings
           SET setting_value = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
           WHERE setting_key = 'half_day_pre_checkin_window_minutes'`,
          [String(minutes), req.user!.username]
        );
      }

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'ATTENDANCE_SETTINGS_UPDATED',
        targetType: 'ATTENDANCE_SETTINGS',
        targetId: 'half_day_pre_checkin_window_minutes',
        result: 'SUCCESS',
        detail: { halfDayPreCheckinWindowMinutes: minutes },
      });

      res.json({
        status: 'UPDATED',
        halfDayPreCheckinWindowMinutes: minutes,
      });
    } catch (err) {
      next(err);
    }
  }
);

// Reprocess Preview & Execute (defined before :id routes)
attendanceRouter.post(
  '/attendance/reprocess/preview',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const bkk = getCurrentBangkokDateParts();
      const dateFrom = String(req.body?.dateFrom || bkk.yesterdayYmd).trim();
      const dateTo = String(req.body?.dateTo || bkk.todayYmd).trim();
      const personId = req.body?.personId ? String(req.body.personId).trim() : undefined;
      const referenceNowBkk = req.body?.referenceNowBkk
        ? String(req.body.referenceNowBkk).trim()
        : undefined;

      try {
        assertRoleAuthorizedForDateRange({
          role: req.user!.role,
          syncMode: 'CUSTOM_RANGE',
          dateFrom,
          dateTo,
        });
      } catch (authErr: unknown) {
        if (authErr instanceof ScannerSyncRangeError) {
          res.status(authErr.statusCode).json({
            error: authErr.code,
            message: authErr.message,
            requestId: req.requestId,
          });
          return;
        }
        throw authErr;
      }

      const effectivePolicy = await getSystemEffectiveDatePolicy();
      const guard = applyEffectiveDateRangeGuard(dateFrom, dateTo, effectivePolicy, 'PROCESS');
      if (guard.fullyExcluded) {
        res.status(409).json({
          error: 'BEFORE_SYSTEM_EFFECTIVE_DATE',
          message: `ไม่สามารถประมวลผลเวลาปฏิบัติงานก่อนวันเริ่มใช้งานระบบจริง (${effectivePolicy.effectiveDateThaiLabel}) ได้`,
          effectiveDate: effectivePolicy.effectiveDate,
          requestId: req.requestId,
        });
        return;
      }

      const preview = await previewReprocessRange({
        dateFrom: guard.effectiveFrom,
        dateTo: guard.effectiveTo,
        personId,
        referenceNowBkk,
        actorUsername: req.user!.username,
      });

      res.json({
        ...preview,
        clampedFromEffectiveDate: guard.clamped,
        effectiveDate: effectivePolicy.effectiveDate,
      });
    } catch (err) {
      next(err);
    }
  }
);

attendanceRouter.post(
  '/attendance/reprocess',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const bkk = getCurrentBangkokDateParts();
      const dateFrom = String(req.body?.dateFrom || bkk.yesterdayYmd).trim();
      const dateTo = String(req.body?.dateTo || bkk.todayYmd).trim();
      const personId = req.body?.personId ? String(req.body.personId).trim() : undefined;
      const referenceNowBkk = req.body?.referenceNowBkk
        ? String(req.body.referenceNowBkk).trim()
        : undefined;
      const retryBatches = Array.isArray(req.body?.retryBatches) ? req.body.retryBatches : undefined;
      const chunkDays = req.body?.chunkDays ? Number(req.body.chunkDays) : undefined;
      const strictClosedPeriodBlock = Boolean(req.body?.strictClosedPeriodBlock);

      try {
        assertRoleAuthorizedForDateRange({
          role: req.user!.role,
          syncMode: 'CUSTOM_RANGE',
          dateFrom,
          dateTo,
        });
      } catch (authErr: unknown) {
        if (authErr instanceof ScannerSyncRangeError) {
          res.status(authErr.statusCode).json({
            error: authErr.code,
            message: authErr.message,
            requestId: req.requestId,
          });
          return;
        }
        throw authErr;
      }

      const effectivePolicy = await getSystemEffectiveDatePolicy();
      const guard = applyEffectiveDateRangeGuard(dateFrom, dateTo, effectivePolicy, 'PROCESS');
      if (guard.fullyExcluded) {
        res.status(409).json({
          error: 'BEFORE_SYSTEM_EFFECTIVE_DATE',
          message: `ไม่สามารถประมวลผลเวลาปฏิบัติงานก่อนวันเริ่มใช้งานระบบจริง (${effectivePolicy.effectiveDateThaiLabel}) ได้`,
          effectiveDate: effectivePolicy.effectiveDate,
          requestId: req.requestId,
        });
        return;
      }

      const effectiveFrom = guard.effectiveFrom;
      const effectiveTo = guard.effectiveTo;
      const monthsInRange = enumerateMonthsInRange(effectiveFrom, effectiveTo);
      const closedMonths = await findClosedPeriodsInRange(effectiveFrom, effectiveTo);
      if (
        closedMonths.length > 0 &&
        (strictClosedPeriodBlock || closedMonths.length >= Math.max(1, monthsInRange.length))
      ) {
        res.status(409).json({
          error: 'PERIOD_CLOSED',
          message: `ไม่สามารถสั่งประมวลผลเวลาซ้ำในช่วงที่มีเดือนที่ปิดรอบบัญชีแล้ว (${closedMonths.join(', ')})`,
          closedPeriods: closedMonths,
          requestId: req.requestId,
        });
        return;
      }

      const result = await chunkedReprocessAttendanceRange({
        dateFrom: effectiveFrom,
        dateTo: effectiveTo,
        personId,
        referenceNowBkk,
        chunkDays,
        retryBatches,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        requestId: req.requestId,
        ipAddress: req.ip || '127.0.0.1',
      });

      const httpStatus = result.status === 'FAILED' ? 500 : 200;
      res.status(httpStatus).json({
        ...result,
        clampedFromEffectiveDate: guard.clamped,
        effectiveDate: effectivePolicy.effectiveDate,
        status: result.status === 'PARTIAL_SUCCESS' ? 'PARTIAL_SUCCESS' : result.status === 'FAILED' ? 'FAILED' : 'REPROCESSED',
        attendanceProcessingSummary: result,
      });
    } catch (err) {
      next(err);
    }
  }
);

async function resolveExistingRawScope(params: {
  role: string;
  username: string;
  ipAddress: string;
  requestId: string;
  body: Record<string, unknown>;
}): Promise<
  | {
      ok: true;
      rawDateMode: string;
      dateFrom: string;
      dateTo: string;
      yearMonth: string | null;
      machineNo: number | null;
      personId?: string;
      isHistoricalScope: boolean;
      requiresPasswordReauth: boolean;
    }
  | {
      ok: false;
      statusCode: number;
      error: string;
      message: string;
    }
> {
  const bkk = getCurrentBangkokDateParts();
  const rawDateMode = String(params.body?.dateMode || params.body?.syncMode || 'CUSTOM_RANGE')
    .trim()
    .toUpperCase();
  const personId = params.body?.personId ? String(params.body.personId).trim() : undefined;

  const rawMachineNo = params.body?.machineNo;
  const machineNo =
    rawMachineNo !== undefined && rawMachineNo !== null && String(rawMachineNo).trim() !== ''
      ? Number(rawMachineNo)
      : null;

  if (machineNo !== null && (!Number.isInteger(machineNo) || machineNo <= 0)) {
    return {
      ok: false,
      statusCode: 400,
      error: 'INVALID_MACHINE_NO',
      message: 'หมายเลขเครื่องสแกน (machineNo) ต้องเป็นจำนวนเต็มบวก',
    };
  }

  let dateFrom = String(params.body?.dateFrom || '').trim();
  let dateTo = String(params.body?.dateTo || '').trim();
  let yearMonth = params.body?.yearMonth ? String(params.body.yearMonth).trim() : null;

  if (rawDateMode === 'FULL_HISTORICAL' || rawDateMode === 'ALL' || rawDateMode === 'ALL_RECORDS') {
    try {
      assertRoleAuthorizedForDateRange({
        role: params.role,
        syncMode: rawDateMode === 'ALL_RECORDS' ? 'ALL_RECORDS' : 'FULL_HISTORICAL',
        context: 'EXISTING_RAW_REPROCESS',
      });
    } catch (authErr: unknown) {
      if (authErr instanceof ScannerSyncRangeError) {
        await writeAuditLog({
          requestId: params.requestId,
          actorUsername: params.username,
          actorRole: params.role,
          ipAddress: params.ipAddress,
          action: 'EXISTING_RAW_REPROCESS_FORBIDDEN_POLICY',
          targetType: 'RAW_SCANS',
          targetId: machineNo ? String(machineNo) : 'ALL',
          result: 'DENIED',
          errorCode: authErr.code,
          detail: { rawDateMode, machineNo: machineNo ?? 'ALL' },
        });
        return {
          ok: false,
          statusCode: authErr.statusCode,
          error: authErr.code,
          message: authErr.message,
        };
      }
      throw authErr;
    }

    if (!dateFrom || !dateTo) {
      const bounds = await getRawScansHistoricalDateBounds();
      const assignRows = await dbQuery<{ minDate: unknown; maxDate: unknown }>(
        `SELECT MIN(work_date) AS minDate, MAX(work_date) AS maxDate FROM shift_assignments WHERE status = 'ACTIVE'`
      );
      const aMin = assignRows[0]?.minDate ? String(assignRows[0].minDate).slice(0, 10) : null;
      const aMax = assignRows[0]?.maxDate ? String(assignRows[0].maxDate).slice(0, 10) : null;
      const minCandidates = [bounds.minDate, aMin, dateFrom].filter(
        (v): v is string => Boolean(v && /^\d{4}-\d{2}-\d{2}$/.test(v))
      );
      const maxCandidates = [bounds.maxDate, aMax, dateTo].filter(
        (v): v is string => Boolean(v && /^\d{4}-\d{2}-\d{2}$/.test(v))
      );
      dateFrom = minCandidates.length > 0 ? minCandidates.sort()[0] : bkk.monthStartYmd;
      dateTo = maxCandidates.length > 0 ? maxCandidates.sort()[maxCandidates.length - 1] : bkk.todayYmd;
    }

    return {
      ok: true,
      rawDateMode,
      dateFrom,
      dateTo,
      yearMonth,
      machineNo,
      personId,
      isHistoricalScope: true,
      requiresPasswordReauth: true,
    };
  }

  let resolved;
  try {
    resolved = validateAndNormalizeScannerSyncRange(
      {
        syncMode: rawDateMode,
        yearMonth: yearMonth || undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
      },
      {
        maxRangeDays: 3660,
        defaultExeSyncDays: 3,
        isScannerSyncCli: false,
      }
    );
  } catch (rangeErr: unknown) {
    if (rangeErr instanceof ScannerSyncRangeError) {
      return {
        ok: false,
        statusCode: rangeErr.statusCode,
        error: rangeErr.code,
        message: rangeErr.message,
      };
    }
    throw rangeErr;
  }

  try {
    assertRoleAuthorizedForDateRange({
      role: params.role,
      syncMode: resolved.syncMode,
      yearMonth: resolved.yearMonth,
      dateFrom: resolved.dateFrom,
      dateTo: resolved.dateTo,
      context: 'EXISTING_RAW_REPROCESS',
    });
  } catch (authErr: unknown) {
    if (authErr instanceof ScannerSyncRangeError) {
      await writeAuditLog({
        requestId: params.requestId,
        actorUsername: params.username,
        actorRole: params.role,
        ipAddress: params.ipAddress,
        action: 'EXISTING_RAW_REPROCESS_FORBIDDEN_POLICY',
        targetType: 'RAW_SCANS',
        targetId: machineNo ? String(machineNo) : 'ALL',
        result: 'DENIED',
        errorCode: authErr.code,
        detail: {
          rawDateMode,
          dateFrom: resolved.dateFrom,
          dateTo: resolved.dateTo,
          machineNo: machineNo ?? 'ALL',
        },
      });
      return {
        ok: false,
        statusCode: authErr.statusCode,
        error: authErr.code,
        message: authErr.message,
      };
    }
    throw authErr;
  }

  const isRangeScope = rawDateMode === 'DATE_RANGE' || rawDateMode === 'CUSTOM_RANGE';

  return {
    ok: true,
    rawDateMode,
    dateFrom: resolved.dateFrom || bkk.todayYmd,
    dateTo: resolved.dateTo || bkk.todayYmd,
    yearMonth: resolved.yearMonth,
    machineNo,
    personId,
    isHistoricalScope: isRangeScope,
    requiresPasswordReauth: isRangeScope,
  };
}

// Read-only Historical Mapping & Existing RAW Inspection Preview (NO mutation, NO hardware pull)
attendanceRouter.post(
  '/attendance/process-historical/preview',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const scope = await resolveExistingRawScope({
        role: req.user!.role,
        username: req.user!.username,
        ipAddress: req.ip || '127.0.0.1',
        requestId: req.requestId,
        body: (req.body || {}) as Record<string, unknown>,
      });

      if (!scope.ok) {
        res.status(scope.statusCode).json({
          error: scope.error,
          message: scope.message,
          requestId: req.requestId,
        });
        return;
      }

      const effectivePolicy = await getSystemEffectiveDatePolicy();
      const effectiveGuard = applyEffectiveDateRangeGuard(
        scope.dateFrom,
        scope.dateTo,
        effectivePolicy,
        'PROCESS'
      );
      if (effectiveGuard.fullyExcluded) {
        res.status(409).json({
          error: 'BEFORE_SYSTEM_EFFECTIVE_DATE',
          message: `ไม่สามารถประมวลผลหรือจับคู่ข้อมูลย้อนหลังก่อนวันเริ่มใช้งานระบบจริง (${effectivePolicy.effectiveDateThaiLabel}) ได้`,
          effectiveDate: effectivePolicy.effectiveDate,
          requestId: req.requestId,
        });
        return;
      }

      const inspection = await inspectHistoricalMappingScope({
        dateFrom: effectiveGuard.effectiveFrom,
        dateTo: effectiveGuard.effectiveTo,
        machineNo: scope.machineNo,
        personId: scope.personId,
      });

      res.json({
        ...inspection,
        dateMode: scope.rawDateMode,
        yearMonth: scope.yearMonth,
        personId: scope.personId ?? null,
        clampedFromEffectiveDate: effectiveGuard.clamped,
        effectiveDate: effectivePolicy.effectiveDate,
        hardwarePullExecuted: false,
        requiresPasswordConfirmation: scope.requiresPasswordReauth,
        willRequireHistoricalConfirmation:
          req.user!.role === 'RESPONSIBLE_STAFF' &&
          scope.isHistoricalScope &&
          inspection.historicalEligibleCount > 0,
      });
    } catch (err) {
      next(err);
    }
  }
);

// Standalone Historical Attendance Processing from existing DB raw_scans (NO hardware pull)
attendanceRouter.post(
  '/attendance/process-historical',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const scope = await resolveExistingRawScope({
        role: req.user!.role,
        username: req.user!.username,
        ipAddress: req.ip || '127.0.0.1',
        requestId: req.requestId,
        body: (req.body || {}) as Record<string, unknown>,
      });

      if (!scope.ok) {
        res.status(scope.statusCode).json({
          error: scope.error,
          message: scope.message,
          requestId: req.requestId,
        });
        return;
      }

      const effectivePolicy = await getSystemEffectiveDatePolicy();
      const effectiveGuard = applyEffectiveDateRangeGuard(
        scope.dateFrom,
        scope.dateTo,
        effectivePolicy,
        'PROCESS'
      );
      if (effectiveGuard.fullyExcluded) {
        res.status(409).json({
          error: 'BEFORE_SYSTEM_EFFECTIVE_DATE',
          message: `ไม่สามารถประมวลผลหรือจับคู่ข้อมูลย้อนหลังก่อนวันเริ่มใช้งานระบบจริง (${effectivePolicy.effectiveDateThaiLabel}) ได้`,
          effectiveDate: effectivePolicy.effectiveDate,
          requestId: req.requestId,
        });
        return;
      }

      const { rawDateMode, yearMonth, machineNo, personId, isHistoricalScope, requiresPasswordReauth } = scope;
      const dateFrom = effectiveGuard.effectiveFrom;
      const dateTo = effectiveGuard.effectiveTo;
      const referenceNowBkk = req.body?.referenceNowBkk
        ? String(req.body.referenceNowBkk).trim()
        : undefined;
      const retryBatches = Array.isArray(req.body?.retryBatches) ? req.body.retryBatches : undefined;
      const chunkDays = req.body?.chunkDays ? Number(req.body.chunkDays) : 14;

      if (requiresPasswordReauth) {
        const reauth = await verifyActorReauthentication({
          userId: req.user!.id,
          username: req.user!.username,
          role: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          requestId: req.requestId,
          operationName:
            rawDateMode === 'ALL_RECORDS' || rawDateMode === 'FULL_HISTORICAL' || rawDateMode === 'ALL'
              ? 'EXISTING_RAW_ALL_RECORDS_REPROCESS'
              : 'EXISTING_RAW_DATE_RANGE_REPROCESS',
          targetType: 'RAW_SCANS',
          targetId: machineNo ? String(machineNo) : 'ALL',
          confirmPassword: req.body?.confirmPassword,
          impactAcknowledged: req.body?.impactAcknowledged,
        });

        if (!reauth.ok) {
          res.status(reauth.statusCode || 401).json({
            error: reauth.errorCode,
            message: reauth.message,
            lockedUntil: reauth.lockedUntil ?? undefined,
            requestId: req.requestId,
          });
          return;
        }
      }

      const monthsInRange = enumerateMonthsInRange(dateFrom, dateTo);
      const closedMonths = await findClosedPeriodsInRange(dateFrom, dateTo);
      if (
        closedMonths.length > 0 &&
        closedMonths.length >= Math.max(1, monthsInRange.length)
      ) {
        res.status(409).json({
          error: 'PERIOD_CLOSED',
          message: `ไม่สามารถประมวลผลเวลาปฏิบัติงานได้ เนื่องจากทุกเดือนในช่วงที่เลือกปิดรอบบัญชีแล้ว (${closedMonths.join(', ')})`,
          closedPeriods: closedMonths,
          requestId: req.requestId,
        });
        return;
      }

      const isAdmin = req.user!.role === 'ADMIN';
      const isHr = req.user!.role === 'RESPONSIBLE_STAFF';

      const scopeCntRows = await dbQuery<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt
         FROM raw_scans
         WHERE canonical_bkk_time >= ? AND canonical_bkk_time <= ?${machineNo ? ' AND machine_no = ?' : ''}`,
        machineNo
          ? [`${dateFrom} 00:00:00`, `${dateTo} 23:59:59`, machineNo]
          : [`${dateFrom} 00:00:00`, `${dateTo} 23:59:59`]
      );
      const totalRawInScope = Number(scopeCntRows[0]?.cnt ?? 0);

      let mapStats: MappingResolutionStats | null = null;
      if (!retryBatches) {
        mapStats = await resolveRawScanPersonnelMappings(dateFrom, dateTo, {
          machineNo,
          batchSize: 500,
          scopeDateFrom: dateFrom,
          scopeDateTo: dateTo,
          historicalMappingMode: isAdmin && isHistoricalScope ? 'AUTHORIZED_SCOPE' : 'NONE',
          historicalScopeDateFrom: dateFrom,
          historicalScopeDateTo: dateTo,
          historicalMachineNo: machineNo,
          historicalActor: req.user!.username,
        });

        if (isHr && isHistoricalScope && mapStats.historicalEligibleRemainingCount > 0) {
          const inspection = await inspectHistoricalMappingScope({
            dateFrom,
            dateTo,
            machineNo,
            personId,
          });
          const eligibleIds =
            inspection.historicalEligibleRawScanIds.length > 0
              ? inspection.historicalEligibleRawScanIds
              : mapStats.historicalEligibleRawScanIds;

          const challenge = issueHistoricalConfirmationChallenge({
            operation: 'EXISTING_RAW_HISTORICAL',
            userId: req.user!.id,
            username: req.user!.username,
            role: req.user!.role,
            machineNo,
            dateFrom,
            dateTo,
            effectiveProcessFrom: dateFrom,
            processTo: dateTo,
            syncRunId: null,
            syncMode: rawDateMode,
            canonicalImportType: rawDateMode,
            yearMonth,
            existingRawInScopeCount: inspection.existingRawInScopeCount,
            normalMappedCount: mapStats.normalMappedCount,
            unmatchedRemainingCount: mapStats.unmatchedCount,
            conflictCount: mapStats.conflictCount,
            protectedAttendanceCount: inspection.protectedAttendanceCount,
            personId,
            eligibleRawScanIds: eligibleIds,
          });

          await writeAuditLog({
            requestId: req.requestId,
            actorUsername: req.user!.username,
            actorRole: req.user!.role,
            ipAddress: req.ip || '127.0.0.1',
            action: 'EXISTING_RAW_REPROCESS_AWAITING_HISTORICAL_CONFIRMATION',
            targetType: 'RAW_SCANS',
            targetId: machineNo ? String(machineNo) : 'ALL',
            result: 'AWAITING_CONFIRMATION',
            detail: {
              actorUserId: req.user!.id,
              actorRole: req.user!.role,
              actionType: 'EXISTING_RAW_REPROCESS',
              syncMode: rawDateMode,
              machineNo: machineNo ?? 'ALL',
              dateFrom,
              dateTo,
              passwordReauthVerified: requiresPasswordReauth,
              historicalMappingConfirmed: false,
              totalRawInScope: inspection.totalRawInScope,
              newRawInserted: 0,
              existingRawReprocessed: inspection.existingRawInScopeCount,
              normalMappedCount: mapStats.normalMappedCount,
              historicalMappedCount: mapStats.historicalMappedCount,
              unmatchedCount: mapStats.unmatchedCount,
              conflictCount: mapStats.conflictCount,
              attendanceProcessedCount: 0,
              manualEditsPreservedCount: 0,
              resultStatus: 'AWAITING_CONFIRMATION',
              timestamp: new Date().toISOString(),
            },
          });

          res.json({
            status: 'AWAITING_CONFIRMATION',
            requiresHistoricalConfirmation: true,
            historicalMappingConfirmed: false,
            hardwarePullExecuted: false,
            dateMode: rawDateMode,
            yearMonth,
            machineNo,
            dateFrom,
            dateTo,
            confirmationToken: challenge.confirmationToken,
            confirmationSummary: {
              challengeId: challenge.challengeId,
              expiresAtIso: challenge.expiresAtIso,
              machineNo,
              dateFrom,
              dateTo,
              totalRawInScope: inspection.totalRawInScope,
              newInserted: 0,
              existingRawInScopeCount: inspection.existingRawInScopeCount,
              duplicatesSkipped: 0,
              normalMappedCount: mapStats.normalMappedCount,
              historicalEligibleCount: eligibleIds.length,
              unmatchedCount: mapStats.unmatchedCount,
              conflictCount: mapStats.conflictCount,
              protectedAttendanceCount: inspection.protectedAttendanceCount,
              closedPeriods: inspection.closedPeriods,
              samples: inspection.historicalEligibleSamples,
            },
            totalRawInScope: inspection.totalRawInScope,
            newInserted: 0,
            duplicatesSkipped: 0,
            existingRawInScopeCount: inspection.existingRawInScopeCount,
            normalMappedCount: mapStats.normalMappedCount,
            historicalMappedCount: mapStats.historicalMappedCount,
            historicalNewlyMatchedCount: mapStats.historicalNewlyMatchedCount,
            historicalEligibleRemainingCount: eligibleIds.length,
            matchedScansCount: mapStats.matchedCount,
            unmatchedCount: mapStats.unmatchedCount,
            conflictScansCount: mapStats.conflictCount,
            attendanceCreatedCount: 0,
            attendanceUpdatedCount: 0,
            manualEditsPreservedCount: 0,
            mappingSummary: {
              status: 'AWAITING_CONFIRMATION',
              totalEvaluated: mapStats.totalEvaluated,
              matchedCount: mapStats.matchedCount,
              normalMappedCount: mapStats.normalMappedCount,
              historicalMappedCount: mapStats.historicalMappedCount,
              historicalEligibleRemainingCount: eligibleIds.length,
              existingRawInScopeCount: inspection.existingRawInScopeCount,
              unmatchedCount: mapStats.unmatchedCount,
              conflictCount: mapStats.conflictCount,
              unmatchedReasons: mapStats.unmatchedReasons,
              unmatchedSamples: mapStats.unmatchedSamples,
            },
          });
          return;
        }
      }

      const summary = await chunkedReprocessAttendanceRange({
        dateFrom,
        dateTo,
        personId,
        machineNo,
        referenceNowBkk,
        chunkDays,
        retryBatches,
        skipMappingResolution: Boolean(mapStats),
        historicalMappingMode: isAdmin && isHistoricalScope ? 'AUTHORIZED_SCOPE' : 'NONE',
        historicalScopeDateFrom: dateFrom,
        historicalScopeDateTo: dateTo,
        historicalMachineNo: machineNo,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        requestId: req.requestId,
        ipAddress: req.ip || '127.0.0.1',
      });

      const resolvedNormalMapped = mapStats?.normalMappedCount ?? summary.mappingStats.matchedCount;
      const resolvedHistoricalMapped = mapStats?.historicalMappedCount ?? 0;
      const resolvedMatched = mapStats?.matchedCount ?? summary.mappingStats.matchedCount;
      const resolvedUnmatched = mapStats?.unmatchedCount ?? summary.mappingStats.unmatchedCount;
      const resolvedConflict = mapStats?.conflictCount ?? summary.mappingStats.conflictCount;

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'EXISTING_RAW_REPROCESS',
        targetType: 'RAW_SCANS',
        targetId: machineNo ? String(machineNo) : 'ALL',
        result: summary.status === 'FAILED' ? 'FAILURE' : summary.status,
        detail: {
          actorUserId: req.user!.id,
          actorRole: req.user!.role,
          actionType: 'EXISTING_RAW_REPROCESS',
          syncMode: rawDateMode,
          machineNo: machineNo ?? 'ALL',
          dateFrom,
          dateTo,
          passwordReauthVerified: requiresPasswordReauth,
          historicalMappingConfirmed: isAdmin && isHistoricalScope,
          totalRawInScope,
          newRawInserted: 0,
          existingRawReprocessed: totalRawInScope,
          normalMappedCount: resolvedNormalMapped,
          historicalMappedCount: resolvedHistoricalMapped,
          unmatchedCount: resolvedUnmatched,
          conflictCount: resolvedConflict,
          attendanceProcessedCount: summary.totalProcessed,
          manualEditsPreservedCount: summary.manualEditsPreservedCount,
          resultStatus: summary.status,
          timestamp: new Date().toISOString(),
        },
      });

      res.status(summary.status === 'FAILED' ? 500 : 200).json({
        ...summary,
        dateMode: rawDateMode,
        yearMonth,
        machineNo,
        hardwarePullExecuted: false,
        requiresHistoricalConfirmation: false,
        historicalMappingConfirmed: isAdmin && isHistoricalScope,
        totalRawInScope,
        newInserted: 0,
        duplicatesSkipped: 0,
        existingRawInScopeCount: totalRawInScope,
        normalMappedCount: resolvedNormalMapped,
        historicalMappedCount: resolvedHistoricalMapped,
        matchedScansCount: resolvedMatched,
        unmatchedCount: resolvedUnmatched,
        conflictScansCount: resolvedConflict,
        attendanceCreatedCount: summary.insertedCount,
        attendanceUpdatedCount: summary.updatedCount,
        errorCount: summary.batchesFailed,
        mappingSummary: mapStats
          ? {
              status: 'SUCCESS',
              totalEvaluated: mapStats.totalEvaluated,
              matchedCount: mapStats.matchedCount,
              newlyMatchedCount: mapStats.newlyMatched,
              normalMappedCount: mapStats.normalMappedCount,
              historicalMappedCount: mapStats.historicalMappedCount,
              historicalNewlyMatchedCount: mapStats.historicalNewlyMatchedCount,
              historicalEligibleRemainingCount: mapStats.historicalEligibleRemainingCount,
              existingRawInScopeCount: totalRawInScope,
              unmatchedCount: mapStats.unmatchedCount,
              conflictCount: mapStats.conflictCount,
              unmatchedReasons: mapStats.unmatchedReasons,
              unmatchedSamples: mapStats.unmatchedSamples,
            }
          : summary.mappingStats,
        attendanceProcessingSummary: summary,
      });
    } catch (err) {
      next(err);
    }
  }
);

attendanceRouter.post(
  '/attendance/process-historical/historical-confirm',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    const actionRaw = String(req.body?.action || '').trim().toUpperCase();
    if (actionRaw !== 'CONFIRM' && actionRaw !== 'DECLINE') {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'กรุณาระบุ action เป็น CONFIRM หรือ DECLINE',
        requestId: req.requestId,
      });
      return;
    }

    const rawMachineNo = req.body?.machineNo;
    const reqMachineNo =
      rawMachineNo !== undefined && rawMachineNo !== null && String(rawMachineNo).trim() !== ''
        ? Number(rawMachineNo)
        : rawMachineNo === null
          ? null
          : undefined;
    const reqDateFrom = req.body?.dateFrom ? String(req.body.dateFrom).trim() : undefined;
    const reqDateTo = req.body?.dateTo ? String(req.body.dateTo).trim() : undefined;

    let rec;
    try {
      rec = verifyAndAcquireHistoricalConfirmation({
        confirmationToken: req.body?.confirmationToken,
        operation: 'EXISTING_RAW_HISTORICAL',
        userId: req.user!.id,
        username: req.user!.username,
        role: req.user!.role,
        action: actionRaw,
        confirmedCheckbox: req.body?.confirmedCheckbox,
        dateFrom: reqDateFrom,
        dateTo: reqDateTo,
        machineNo: reqMachineNo,
      });
    } catch (confErr: unknown) {
      if (confErr instanceof HistoricalConfirmationError) {
        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'EXISTING_RAW_HISTORICAL_CONFIRM_DENIED',
          targetType: 'RAW_SCANS',
          targetId: reqMachineNo ? String(reqMachineNo) : 'ALL',
          result: 'DENIED',
          errorCode: confErr.code,
          detail: {
            actorUserId: req.user!.id,
            actorRole: req.user!.role,
            actionType: 'EXISTING_RAW_HISTORICAL_CONFIRM',
            requestedAction: actionRaw,
            errorCode: confErr.code,
            timestamp: new Date().toISOString(),
          },
        });
        res.status(confErr.statusCode).json({
          error: confErr.code,
          message: confErr.message,
          requestId: req.requestId,
        });
        return;
      }
      next(confErr);
      return;
    }

    try {
      const effectivePolicy = await getSystemEffectiveDatePolicy();
      const effectiveGuard = applyEffectiveDateRangeGuard(
        rec.dateFrom,
        rec.dateTo,
        effectivePolicy,
        'PROCESS'
      );
      if (effectiveGuard.fullyExcluded) {
        completeHistoricalConfirmation(rec.challengeId);
        res.status(409).json({
          error: 'BEFORE_SYSTEM_EFFECTIVE_DATE',
          message: `ไม่สามารถประมวลผลหรือจับคู่ข้อมูลย้อนหลังก่อนวันเริ่มใช้งานระบบจริง (${effectivePolicy.effectiveDateThaiLabel}) ได้`,
          effectiveDate: effectivePolicy.effectiveDate,
          requestId: req.requestId,
        });
        return;
      }

      const effectiveProcessFrom = effectiveGuard.effectiveFrom;
      const effectiveProcessTo = effectiveGuard.effectiveTo;
      const confirmAction = actionRaw === 'CONFIRM';
      const mapStats = await resolveRawScanPersonnelMappings(effectiveProcessFrom, effectiveProcessTo, {
        machineNo: rec.machineNo,
        batchSize: 500,
        scopeDateFrom: effectiveProcessFrom,
        scopeDateTo: effectiveProcessTo,
        historicalMappingMode: confirmAction ? 'AUTHORIZED_SCOPE' : 'NONE',
        historicalScopeDateFrom: effectiveProcessFrom,
        historicalScopeDateTo: effectiveProcessTo,
        historicalMachineNo: rec.machineNo,
        historicalAllowedRawScanIds: confirmAction ? new Set(rec.eligibleRawScanIds) : undefined,
        historicalActor: req.user!.username,
      });

      const summary = await chunkedReprocessAttendanceRange({
        dateFrom: effectiveProcessFrom,
        dateTo: effectiveProcessTo,
        personId: rec.personId,
        machineNo: rec.machineNo,
        chunkDays: 14,
        skipMappingResolution: true,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        requestId: req.requestId,
        ipAddress: req.ip || '127.0.0.1',
      });

      const scopeCntRows = await dbQuery<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt
         FROM raw_scans
         WHERE canonical_bkk_time >= ? AND canonical_bkk_time <= ?${rec.machineNo ? ' AND machine_no = ?' : ''}`,
        rec.machineNo
          ? [`${rec.dateFrom} 00:00:00`, `${rec.dateTo} 23:59:59`, rec.machineNo]
          : [`${rec.dateFrom} 00:00:00`, `${rec.dateTo} 23:59:59`]
      );
      const totalRawInScope = Number(scopeCntRows[0]?.cnt ?? rec.existingRawInScopeCount);

      completeHistoricalConfirmation(rec.challengeId);

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: confirmAction
          ? 'EXISTING_RAW_HISTORICAL_CONFIRMED'
          : 'EXISTING_RAW_HISTORICAL_DECLINED',
        targetType: 'RAW_SCANS',
        targetId: rec.machineNo ? String(rec.machineNo) : 'ALL',
        result: summary.status === 'FAILED' ? 'FAILURE' : summary.status,
        detail: {
          actorUserId: req.user!.id,
          actorRole: req.user!.role,
          actionType: 'EXISTING_RAW_HISTORICAL_CONFIRM',
          syncMode: rec.syncMode,
          machineNo: rec.machineNo ?? 'ALL',
          dateFrom: rec.dateFrom,
          dateTo: rec.dateTo,
          passwordReauthVerified: true,
          historicalMappingConfirmed: confirmAction,
          totalRawInScope,
          newRawInserted: 0,
          existingRawReprocessed: totalRawInScope,
          normalMappedCount: mapStats.normalMappedCount,
          historicalMappedCount: mapStats.historicalMappedCount,
          unmatchedCount: mapStats.unmatchedCount,
          conflictCount: mapStats.conflictCount,
          attendanceProcessedCount: summary.totalProcessed,
          manualEditsPreservedCount: summary.manualEditsPreservedCount,
          resultStatus: summary.status,
          timestamp: new Date().toISOString(),
        },
      });

      res.status(summary.status === 'FAILED' ? 500 : 200).json({
        ...summary,
        dateMode: rec.syncMode,
        yearMonth: rec.yearMonth,
        machineNo: rec.machineNo,
        hardwarePullExecuted: false,
        requiresHistoricalConfirmation: false,
        historicalMappingConfirmed: confirmAction,
        totalRawInScope,
        newInserted: 0,
        duplicatesSkipped: 0,
        existingRawInScopeCount: totalRawInScope,
        normalMappedCount: mapStats.normalMappedCount,
        historicalMappedCount: mapStats.historicalMappedCount,
        historicalNewlyMatchedCount: mapStats.historicalNewlyMatchedCount,
        historicalEligibleRemainingCount: mapStats.historicalEligibleRemainingCount,
        matchedScansCount: mapStats.matchedCount,
        unmatchedCount: mapStats.unmatchedCount,
        conflictScansCount: mapStats.conflictCount,
        attendanceCreatedCount: summary.insertedCount,
        attendanceUpdatedCount: summary.updatedCount,
        errorCount: summary.batchesFailed,
        mappingSummary: {
          status: 'SUCCESS',
          totalEvaluated: mapStats.totalEvaluated,
          matchedCount: mapStats.matchedCount,
          newlyMatchedCount: mapStats.newlyMatched,
          normalMappedCount: mapStats.normalMappedCount,
          historicalMappedCount: mapStats.historicalMappedCount,
          historicalNewlyMatchedCount: mapStats.historicalNewlyMatchedCount,
          historicalEligibleRemainingCount: mapStats.historicalEligibleRemainingCount,
          existingRawInScopeCount: totalRawInScope,
          unmatchedCount: mapStats.unmatchedCount,
          conflictCount: mapStats.conflictCount,
          unmatchedReasons: mapStats.unmatchedReasons,
          unmatchedSamples: mapStats.unmatchedSamples,
        },
        attendanceProcessingSummary: summary,
      });
    } catch (err) {
      releaseHistoricalConfirmationOnError(rec.challengeId);
      next(err);
    }
  }
);

// ATT-09 & TC-25: Inspect all raw scans around a shift (used vs extra unused) with strict Own-Only enforcement for GENERAL_USER
attendanceRouter.get('/attendance/:id/scans', requireAuth, async (req, res, next) => {
  try {
    const attendanceId = Number(req.params.id);
    if (!Number.isInteger(attendanceId) || attendanceId <= 0) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'รหัสรายการลงเวลาไม่ถูกต้อง',
        requestId: req.requestId,
      });
      return;
    }

    const attRows = await dbQuery<{
      id: number;
      person_id: string;
      work_date: string;
      shift_code: string | null;
      shift_name: string | null;
      scheduled_start: string | null;
      scheduled_end: string | null;
      evaluated_start_time: string | null;
      evaluated_end_time: string | null;
      check_in_raw_scan_id: number | null;
      check_out_raw_scan_id: number | null;
      status: string;
      attendance_status: string | null;
      early_checkout_indicator: number;
      early_checkout_minutes: number;
      review_status: string;
      matching_rule: string | null;
    }>('SELECT * FROM attendance WHERE id = ? LIMIT 1', [attendanceId]);

    if (attRows.length === 0) {
      res.status(404).json({
        error: 'ATTENDANCE_NOT_FOUND',
        message: 'ไม่พบรายการลงเวลาที่ต้องการตรวจสอบ',
        requestId: req.requestId,
      });
      return;
    }

    const att = attRows[0];
    // Strict Own-Only authorization check for GENERAL_USER (TC-25)
    if (req.user!.role === 'GENERAL_USER') {
      if (
        !req.user!.approvedPersonId ||
        String(att.person_id).trim() !== String(req.user!.approvedPersonId).trim()
      ) {
        res.status(403).json({
          error: 'FORBIDDEN_OWN_DATA_ONLY',
          message: 'ไม่อนุญาตให้ดูข้อมูลหลักฐานการสแกนของบุคลากรท่านอื่น',
          requestId: req.requestId,
        });
        return;
      }
    }

    const workDateStr = String(att.work_date).slice(0, 10);
    const windowStart = `${addDaysYmd(workDateStr, -1)} 00:00:00`;
    const windowEnd = `${addDaysYmd(workDateStr, 1)} 23:59:59`;

    const rawScanRows = await dbQuery<{
      id: number;
      machine_no: number;
      enroll_number: string;
      scan_date_time: string;
      canonical_bkk_time: string;
      verify_mode: number;
      in_out_mode: number;
      work_code: number;
      usage_attendance_id: number | null;
      usage_role: string | null;
      usage_work_date: string | null;
      usage_shift_code: string | null;
    }>(
      `SELECT rs.id, rs.machine_no, rs.enroll_number, rs.scan_date_time, rs.canonical_bkk_time,
              rs.verify_mode, rs.in_out_mode, rs.work_code,
              u.attendance_id AS usage_attendance_id,
              u.usage_role AS usage_role,
              u.work_date AS usage_work_date,
              u.shift_code AS usage_shift_code
       FROM raw_scans rs
       INNER JOIN raw_scan_mappings rsm ON rsm.raw_scan_id = rs.id
       LEFT JOIN attendance_raw_scan_usage u ON u.raw_scan_id = rs.id
       WHERE rsm.matched_person_id = ?
         AND rsm.mapping_state = 'MATCHED'
         AND rs.canonical_bkk_time >= ? AND rs.canonical_bkk_time <= ?
       ORDER BY rs.canonical_bkk_time ASC, rs.id ASC`,
      [att.person_id, windowStart, windowEnd]
    );

    const scans = rawScanRows.map((s) => {
      let relationToShift:
        | 'USED_AS_IN_THIS_SHIFT'
        | 'USED_AS_OUT_THIS_SHIFT'
        | 'USED_BY_OTHER_SHIFT'
        | 'EXTRA_UNUSED';

      if (s.usage_attendance_id !== null && Number(s.usage_attendance_id) === Number(att.id)) {
        relationToShift =
          s.usage_role === 'CHECK_IN' ? 'USED_AS_IN_THIS_SHIFT' : 'USED_AS_OUT_THIS_SHIFT';
      } else if (s.usage_attendance_id !== null) {
        relationToShift = 'USED_BY_OTHER_SHIFT';
      } else {
        relationToShift = 'EXTRA_UNUSED';
      }

      return {
        ...s,
        relationToShift,
      };
    });

    const matchingHistory = await dbQuery(
      `SELECT * FROM attendance_matching_history
       WHERE attendance_id = ?
       ORDER BY id DESC LIMIT 20`,
      [attendanceId]
    );

    const notes =
      req.user!.role === 'GENERAL_USER'
        ? await dbQuery(
            `SELECT id, attendance_id, reason_type, note_text, needs_re_review, created_by, created_at
             FROM attendance_notes
             WHERE attendance_id = ? AND visible_to_employee = 1
             ORDER BY id DESC`,
            [attendanceId]
          )
        : await dbQuery(
            `SELECT id, attendance_id, reason_type, note_text, needs_re_review, visible_to_employee, created_by, created_at
             FROM attendance_notes
             WHERE attendance_id = ?
             ORDER BY id DESC`,
            [attendanceId]
          );

    // Compute lateness breakdown for detail inspection (actualLateMinutes vs graceMinutes vs netLateMinutes)
    const evalStartStr = att.evaluated_start_time || att.scheduled_start || null;
    const checkInStr = (att as Record<string, unknown>).check_in_time as string | null;
    const netLateMin = Number((att as Record<string, unknown>).late_minutes || 0);
    let actualLateMin = netLateMin;
    if (evalStartStr && checkInStr) {
      try {
        const sMs = Date.parse(`${String(evalStartStr).replace(' ', 'T')}+07:00`);
        const cMs = Date.parse(`${String(checkInStr).replace(' ', 'T')}+07:00`);
        if (!Number.isNaN(sMs) && !Number.isNaN(cMs)) {
          actualLateMin = Math.max(0, Math.floor(cMs / 60000) - Math.floor(sMs / 60000));
        }
      } catch {
        // fallback to netLateMin
      }
    }
    let resolvedGraceMin = Math.max(0, actualLateMin - netLateMin);
    const shiftAssignId = (att as Record<string, unknown>).shift_assignment_id as number | null;
    if (shiftAssignId) {
      const saRows = await dbQuery<{ snapshot_grace_minutes: number }>(
        'SELECT snapshot_grace_minutes FROM shift_assignments WHERE id = ? LIMIT 1',
        [shiftAssignId]
      );
      if (saRows.length > 0 && saRows[0].snapshot_grace_minutes !== undefined) {
        resolvedGraceMin = Math.max(0, Number(saRows[0].snapshot_grace_minutes || 0));
      }
    } else if (att.shift_code) {
      const shRows = await dbQuery<{ grace_minutes: number }>(
        'SELECT grace_minutes FROM shifts WHERE shift_code = ? LIMIT 1',
        [att.shift_code]
      );
      if (shRows.length > 0 && shRows[0].grace_minutes !== undefined) {
        resolvedGraceMin = Math.max(0, Number(shRows[0].grace_minutes || 0));
      } else {
        const ptRows = await dbQuery<{ default_grace_minutes: number }>(
          `SELECT r.default_grace_minutes
           FROM personnel p
           INNER JOIN personnel_type_rules r ON r.personnel_type_code = p.personnel_type_code
           WHERE p.person_id = ? LIMIT 1`,
          [att.person_id]
        );
        if (ptRows.length > 0 && ptRows[0].default_grace_minutes !== undefined) {
          resolvedGraceMin = Math.max(0, Number(ptRows[0].default_grace_minutes || 0));
        }
      }
    }

    res.json({
      attendance: {
        ...att,
        actual_late_minutes: actualLateMin,
        grace_minutes: resolvedGraceMin,
        net_late_minutes: netLateMin,
      },
      lateBreakdown: {
        evaluatedStartTime: evalStartStr,
        checkInTime: checkInStr || null,
        actualLateMinutes: actualLateMin,
        graceMinutes: resolvedGraceMin,
        netLateMinutes: netLateMin,
      },
      scans,
      usedScansCount: scans.filter(
        (s) =>
          s.relationToShift === 'USED_AS_IN_THIS_SHIFT' ||
          s.relationToShift === 'USED_AS_OUT_THIS_SHIFT'
      ).length,
      extraScansCount: scans.filter((s) => s.relationToShift === 'EXTRA_UNUSED').length,
      matchingHistory,
      notes,
    });
  } catch (err) {
    next(err);
  }
});

attendanceRouter.post(
  '/attendance/:id/notes',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const attendanceId = Number(req.params.id);
      const reasonType = String(req.body?.reasonType || 'LEAVE_OR_OFFICIAL').trim();
      const noteText = String(req.body?.noteText || '').trim();
      const visibleToEmployee = req.body?.visibleToEmployee !== false ? 1 : 0;

      if (!noteText) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'กรุณาระบุรายละเอียดหมายเหตุหรือเหตุผล',
          requestId: req.requestId,
        });
        return;
      }

      const attRows = await dbQuery<{ id: number; person_id: string; work_date: string }>(
        'SELECT id, person_id, work_date FROM attendance WHERE id = ? LIMIT 1',
        [attendanceId]
      );
      if (attRows.length === 0) {
        res.status(404).json({
          error: 'ATTENDANCE_NOT_FOUND',
          message: 'ไม่พบรายการลงเวลาที่ต้องการบันทึกหมายเหตุ',
          requestId: req.requestId,
        });
        return;
      }

      const att = attRows[0];
      const periodLock = await isPeriodClosed(att.work_date);
      if (periodLock.closed) {
        res.status(409).json({
          error: 'PERIOD_CLOSED',
          message: `ไม่สามารถเพิ่มหมายเหตุในงวดเดือน ${periodLock.periodYm} ได้เนื่องจากปิดรอบบัญชีเวลาแล้ว`,
          periodYm: periodLock.periodYm,
          requestId: req.requestId,
        });
        return;
      }

      const result = await dbExecute(
        `INSERT INTO attendance_notes (
          attendance_id, person_id, work_date, reason_type, note_text, visible_to_employee, needs_re_review, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
        [attendanceId, att.person_id, att.work_date, reasonType, noteText, visibleToEmployee, req.user!.username]
      );

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'ATTENDANCE_NOTE_ADDED',
        targetType: 'ATTENDANCE',
        targetId: String(attendanceId),
        result: 'SUCCESS',
        detail: { personId: att.person_id, workDate: att.work_date, reasonType, noteText },
      });

      res.status(201).json({
        id: result.insertId,
        attendanceId,
        personId: att.person_id,
        workDate: att.work_date,
        reasonType,
        noteText,
      });
    } catch (err) {
      next(err);
    }
  }
);

attendanceRouter.post(
  '/attendance/:id/review',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const attendanceId = Number(req.params.id);
      const newReviewStatus = String(req.body?.reviewStatus || 'REVIEWED').trim().toUpperCase();
      const reviewReasonCategory = String(req.body?.reviewReasonCategory || 'VERIFIED_BY_HR').trim();
      const reviewComment = String(req.body?.reviewComment || '').trim();

      if (!ALLOWED_REVIEW_STATUSES.has(newReviewStatus)) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'สถานะการตรวจสอบ HR ไม่ถูกต้อง',
          requestId: req.requestId,
        });
        return;
      }

      if (!reviewComment) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'กรุณาระบุความเห็นหรือผลการตรวจสอบ',
          requestId: req.requestId,
        });
        return;
      }

      const attRows = await dbQuery<{
        id: number;
        person_id: string;
        work_date: string;
        status: string;
        attendance_status: string | null;
        early_checkout_indicator: number;
        early_checkout_minutes: number;
        review_status: string;
        record_version: number | null;
      }>(
        `SELECT id, person_id, work_date, status, attendance_status,
                early_checkout_indicator, early_checkout_minutes, review_status,
                COALESCE(record_version, 1) AS record_version
         FROM attendance WHERE id = ? LIMIT 1`,
        [attendanceId]
      );

      if (attRows.length === 0) {
        res.status(404).json({
          error: 'ATTENDANCE_NOT_FOUND',
          message: 'ไม่พบรายการลงเวลาที่ต้องการตรวจสอบ',
          requestId: req.requestId,
        });
        return;
      }

      const att = attRows[0];
      const periodLock = await isPeriodClosed(att.work_date);
      if (periodLock.closed) {
        res.status(409).json({
          error: 'PERIOD_CLOSED',
          message: `ไม่สามารถแก้ไขผลการตรวจสอบในงวดเดือน ${periodLock.periodYm} ได้เนื่องจากปิดรอบบัญชีเวลาแล้ว`,
          periodYm: periodLock.periodYm,
          requestId: req.requestId,
        });
        return;
      }

      const currentVersion = Number(att.record_version || 1);
      if (
        req.body?.recordVersion !== undefined &&
        Number(req.body.recordVersion) !== currentVersion
      ) {
        res.status(409).json({
          error: 'OPTIMISTIC_LOCK_CONFLICT',
          message: 'ข้อมูลรายการลงเวลานี้ถูกแก้ไขโดยผู้ใช้อื่นแล้ว กรุณาโหลดหน้าใหม่ก่อนบันทึก',
          currentVersion,
          requestId: req.requestId,
        });
        return;
      }

      // ATT-11 / ATT-12: Update ONLY review metadata — preserve derived attendance status, early_checkout, check_in/out times, and never touch raw_scans
      const updateRes = await dbExecute(
        `UPDATE attendance
         SET review_status = ?, review_reason = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP,
             record_version = COALESCE(record_version, 1) + 1
         WHERE id = ? AND COALESCE(record_version, 1) = ?`,
        [newReviewStatus, reviewComment, req.user!.username, attendanceId, currentVersion]
      );
      if (updateRes.affectedRows === 0) {
        res.status(409).json({
          error: 'OPTIMISTIC_LOCK_CONFLICT',
          message: 'ข้อมูลรายการลงเวลานี้ถูกเปลี่ยนแปลงพร้อมกัน กรุณาโหลดหน้าใหม่แล้วลองอีกครั้ง',
          requestId: req.requestId,
        });
        return;
      }

      // Clear needs_re_review flag on notes once HR has re-reviewed
      if (newReviewStatus === 'REVIEWED' || newReviewStatus === 'VERIFIED_APPROVED') {
        await dbExecute(
          'UPDATE attendance_notes SET needs_re_review = 0 WHERE attendance_id = ?',
          [attendanceId]
        );
      }

      const result = await dbExecute(
        `INSERT INTO hr_review_history (
          attendance_id, person_id, work_date, previous_review_status,
          new_review_status, review_reason_category, review_comment, reviewed_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          attendanceId,
          att.person_id,
          att.work_date,
          att.review_status,
          newReviewStatus,
          reviewReasonCategory,
          reviewComment,
          req.user!.username,
        ]
      );

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'ATTENDANCE_REVIEWED',
        targetType: 'ATTENDANCE',
        targetId: String(attendanceId),
        result: 'SUCCESS',
        detail: {
          personId: att.person_id,
          workDate: att.work_date,
          preservedAttendanceStatus: att.status,
          preservedCompletenessStatus: att.attendance_status,
          preservedEarlyCheckoutIndicator: att.early_checkout_indicator,
          preservedEarlyCheckoutMinutes: att.early_checkout_minutes,
          newReviewStatus,
          reviewReasonCategory,
          newRecordVersion: currentVersion + 1,
        },
      });

      res.json({
        id: result.insertId,
        attendanceId,
        recordVersion: currentVersion + 1,
        preservedAttendanceStatus: att.status,
        preservedCompletenessStatus: att.attendance_status,
        preservedEarlyCheckoutIndicator: att.early_checkout_indicator,
        preservedEarlyCheckoutMinutes: att.early_checkout_minutes,
        reviewStatus: newReviewStatus,
        reviewReason: reviewComment,
        reviewedBy: req.user!.username,
      });
    } catch (err) {
      next(err);
    }
  }
);

// B7: Bulk HR Review Preview & Execute (Partial-Success + Optimistic Locking + Period Guard)
attendanceRouter.post(
  '/attendance/bulk-review/preview',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const rawIds: unknown[] = Array.isArray(req.body?.attendanceIds) ? req.body.attendanceIds : [];
      const attendanceIds = Array.from(
        new Set<number>(
          rawIds.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0)
        )
      );
      const targetReviewStatus = String(req.body?.targetReviewStatus || 'VERIFIED_APPROVED')
        .trim()
        .toUpperCase();
      const reviewComment = String(req.body?.reviewComment || '').trim();

      if (attendanceIds.length === 0) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'กรุณาเลือกรายการลงเวลาอย่างน้อย 1 รายการ',
          requestId: req.requestId,
        });
        return;
      }

      if (!ALLOWED_REVIEW_STATUSES.has(targetReviewStatus)) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'สถานะการตรวจสอบ HR ปลายทางไม่ถูกต้อง',
          requestId: req.requestId,
        });
        return;
      }

      const placeholders = attendanceIds.map(() => '?').join(', ');
      const foundRows = await dbQuery<{
        id: number;
        person_id: string;
        full_name: string;
        department_name: string;
        work_date: string;
        shift_code: string | null;
        status: string;
        attendance_status: string | null;
        review_status: string;
        record_version: number | null;
      }>(
        `SELECT a.id, a.person_id, p.full_name, p.department_name, a.work_date, a.shift_code,
                a.status, a.attendance_status, a.review_status,
                COALESCE(a.record_version, 1) AS record_version
         FROM attendance a
         LEFT JOIN personnel p ON p.person_id = a.person_id
         WHERE a.id IN (${placeholders})`,
        attendanceIds
      );
      const byId = new Map(foundRows.map((r) => [Number(r.id), r]));

      const eligibleItems: Array<Record<string, unknown>> = [];
      const ineligibleItems: Array<Record<string, unknown>> = [];

      for (const id of attendanceIds) {
        const row = byId.get(id);
        if (!row) {
          ineligibleItems.push({
            id,
            reasonCode: 'NOT_FOUND',
            reasonThai: 'ไม่พบรายการลงเวลาในฐานข้อมูล',
          });
          continue;
        }
        const periodLock = await isPeriodClosed(row.work_date);
        if (periodLock.closed) {
          ineligibleItems.push({
            id,
            personId: row.person_id,
            fullName: row.full_name,
            workDate: String(row.work_date).slice(0, 10),
            reasonCode: 'PERIOD_CLOSED',
            periodYm: periodLock.periodYm,
            reasonThai: `งวดเดือน ${periodLock.periodYm} ปิดรอบบัญชีเวลาแล้ว ไม่สามารถแก้ไขผลตรวจสอบได้`,
          });
          continue;
        }
        const requiresComment =
          targetReviewStatus === 'REJECTED' ||
          ['NO_SCAN', 'MISSING_CHECKIN', 'MISSING_CHECKOUT', 'LATE', 'PENDING_MAPPING'].includes(
            String(row.status || '').toUpperCase()
          );
        if (requiresComment && !reviewComment) {
          ineligibleItems.push({
            id,
            personId: row.person_id,
            fullName: row.full_name,
            workDate: String(row.work_date).slice(0, 10),
            status: row.status,
            reasonCode: 'COMMENT_REQUIRED',
            reasonThai: 'รายการสแกนไม่ครบ/สาย หรือการปฏิเสธผล ต้องระบุเหตุผลประกอบการตรวจสอบ',
          });
          continue;
        }
        eligibleItems.push({
          id: Number(row.id),
          personId: row.person_id,
          fullName: row.full_name,
          departmentName: row.department_name,
          workDate: String(row.work_date).slice(0, 10),
          shiftCode: row.shift_code,
          status: row.status,
          attendanceStatus: row.attendance_status,
          currentReviewStatus: row.review_status,
          recordVersion: Number(row.record_version || 1),
        });
      }

      res.json({
        targetReviewStatus,
        totalRequested: attendanceIds.length,
        eligibleCount: eligibleItems.length,
        ineligibleCount: ineligibleItems.length,
        eligibleItems,
        ineligibleItems,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

attendanceRouter.post(
  '/attendance/bulk-review',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const targetReviewStatus = String(req.body?.targetReviewStatus || 'VERIFIED_APPROVED')
        .trim()
        .toUpperCase();
      const reviewReasonCategory = String(req.body?.reviewReasonCategory || 'VERIFIED_BY_HR').trim();
      const reviewComment = String(req.body?.reviewComment || '').trim();

      if (!ALLOWED_REVIEW_STATUSES.has(targetReviewStatus)) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'สถานะการตรวจสอบ HR ปลายทางไม่ถูกต้อง',
          requestId: req.requestId,
        });
        return;
      }

      const rawItems: Array<{ id: number; recordVersion?: number }> = Array.isArray(req.body?.items)
        ? req.body.items
            .map((item: { id?: unknown; recordVersion?: unknown }) => ({
              id: Number(item?.id),
              recordVersion:
                item?.recordVersion !== undefined ? Number(item.recordVersion) : undefined,
            }))
            .filter((item: { id: number }) => Number.isInteger(item.id) && item.id > 0)
        : Array.isArray(req.body?.attendanceIds)
          ? req.body.attendanceIds
              .map((id: unknown) => ({ id: Number(id) }))
              .filter((item: { id: number }) => Number.isInteger(item.id) && item.id > 0)
          : [];

      const uniqueItems = Array.from(new Map(rawItems.map((i) => [i.id, i])).values());
      if (uniqueItems.length === 0) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'กรุณาเลือกรายการลงเวลาที่ต้องการตรวจสอบอย่างน้อย 1 รายการ',
          requestId: req.requestId,
        });
        return;
      }

      const succeeded: Array<{
        id: number;
        personId: string;
        workDate: string;
        newReviewStatus: string;
        newRecordVersion: number;
      }> = [];
      const failed: Array<{
        id: number;
        reasonCode: string;
        message: string;
      }> = [];

      for (const reqItem of uniqueItems) {
        const rows = await dbQuery<{
          id: number;
          person_id: string;
          work_date: string;
          status: string;
          review_status: string;
          record_version: number | null;
        }>(
          `SELECT id, person_id, work_date, status, review_status,
                  COALESCE(record_version, 1) AS record_version
           FROM attendance WHERE id = ? LIMIT 1`,
          [reqItem.id]
        );
        if (rows.length === 0) {
          failed.push({
            id: reqItem.id,
            reasonCode: 'NOT_FOUND',
            message: 'ไม่พบรายการลงเวลาในระบบ',
          });
          continue;
        }
        const att = rows[0];
        const periodLock = await isPeriodClosed(att.work_date);
        if (periodLock.closed) {
          failed.push({
            id: reqItem.id,
            reasonCode: 'PERIOD_CLOSED',
            message: `งวดเดือน ${periodLock.periodYm} ปิดรอบบัญชีเวลาแล้ว`,
          });
          continue;
        }

        const requiresComment =
          targetReviewStatus === 'REJECTED' ||
          ['NO_SCAN', 'MISSING_CHECKIN', 'MISSING_CHECKOUT', 'LATE', 'PENDING_MAPPING'].includes(
            String(att.status || '').toUpperCase()
          );
        if (requiresComment && !reviewComment) {
          failed.push({
            id: reqItem.id,
            reasonCode: 'COMMENT_REQUIRED',
            message: 'กรุณาระบุเหตุผลประกอบการตรวจสอบสำหรับรายการผิดปกติ/ปฏิเสธผล',
          });
          continue;
        }

        const currentVersion = Number(att.record_version || 1);
        if (reqItem.recordVersion !== undefined && reqItem.recordVersion !== currentVersion) {
          failed.push({
            id: reqItem.id,
            reasonCode: 'OPTIMISTIC_LOCK_CONFLICT',
            message: `รายการถูกแก้ไขโดยผู้อื่นแล้ว (เวอร์ชันปัจจุบัน ${currentVersion})`,
          });
          continue;
        }

        const finalComment = reviewComment || `ตรวจสอบแบบกลุ่ม (${targetReviewStatus})`;
        const updateRes = await dbExecute(
          `UPDATE attendance
           SET review_status = ?, review_reason = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP,
               record_version = COALESCE(record_version, 1) + 1
           WHERE id = ? AND COALESCE(record_version, 1) = ?`,
          [targetReviewStatus, finalComment, req.user!.username, reqItem.id, currentVersion]
        );
        if (updateRes.affectedRows === 0) {
          failed.push({
            id: reqItem.id,
            reasonCode: 'OPTIMISTIC_LOCK_CONFLICT',
            message: 'ข้อมูลถูกแก้ไขพร้อมกันระหว่างบันทึก กรุณาโหลดข้อมูลใหม่',
          });
          continue;
        }

        if (targetReviewStatus === 'REVIEWED' || targetReviewStatus === 'VERIFIED_APPROVED') {
          await dbExecute(
            'UPDATE attendance_notes SET needs_re_review = 0 WHERE attendance_id = ?',
            [reqItem.id]
          );
        }

        await dbExecute(
          `INSERT INTO hr_review_history (
            attendance_id, person_id, work_date, previous_review_status,
            new_review_status, review_reason_category, review_comment, reviewed_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            reqItem.id,
            att.person_id,
            att.work_date,
            att.review_status,
            targetReviewStatus,
            reviewReasonCategory,
            finalComment,
            req.user!.username,
          ]
        );

        succeeded.push({
          id: reqItem.id,
          personId: att.person_id,
          workDate: String(att.work_date).slice(0, 10),
          newReviewStatus: targetReviewStatus,
          newRecordVersion: currentVersion + 1,
        });
      }

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'ATTENDANCE_BULK_REVIEWED',
        targetType: 'ATTENDANCE_BATCH',
        targetId: `${succeeded.length}/${uniqueItems.length}`,
        result:
          failed.length === uniqueItems.length
            ? 'FAILURE'
            : failed.length > 0
              ? 'PARTIAL_SUCCESS'
              : 'SUCCESS',
        detail: {
          targetReviewStatus,
          reviewReasonCategory,
          totalRequested: uniqueItems.length,
          succeededCount: succeeded.length,
          failedCount: failed.length,
          failedReasons: failed.slice(0, 10),
        },
      });

      res.json({
        targetReviewStatus,
        totalRequested: uniqueItems.length,
        succeededCount: succeeded.length,
        failedCount: failed.length,
        partialSuccess: succeeded.length > 0 && failed.length > 0,
        succeeded,
        failed,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);
