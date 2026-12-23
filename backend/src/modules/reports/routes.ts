import { Router } from 'express';
import { loadConfig } from '../../config/env.ts';
import { dbQuery } from '../../database/adapter.ts';
import { sanitizeCsvCell, getCurrentBangkokDateParts } from '../../utils/crypto.ts';
import { buildWorkbookBuffer, type ExcelWorkbookSheetSpec } from '../../utils/xlsx.ts';
import { requireAuth, requireRoles } from '../../middleware/auth.ts';
import { writeAuditLog } from '../audit/service.ts';
import { loadHospitalHolidaysForRange } from '../holidays/service.ts';
import { evaluateAttendanceLifecycle } from '../attendance/lifecycle.ts';
import {
  applyEffectiveDateRangeGuard,
  getSystemEffectiveDatePolicy,
  type SystemEffectiveDatePolicy,
} from '../settings/effectiveDate.ts';

export const reportsRouter = Router();

interface AttendanceJoinedRow {
  id: number;
  person_id: string;
  work_date: string;
  shift_code: string | null;
  shift_name: string | null;
  check_in_time: string | null;
  check_out_time: string | null;
  status: string;
  attendance_status?: string | null;
  secondary_flags: string | null;
  is_late: number;
  late_minutes: number;
  early_checkout_indicator?: number;
  early_checkout_minutes?: number;
  review_status: string;
  full_name: string;
  department_name: string;
  work_group_name: string | null;
  personnel_type_code: string;
  personnel_type_name: string;
}

async function queryFilteredAttendance(
  query: Record<string, unknown>,
  effectivePolicy?: SystemEffectiveDatePolicy
): Promise<{
  dateFrom: string;
  dateTo: string;
  department: string;
  personnelType: string;
  rows: AttendanceJoinedRow[];
}> {
  const bkk = getCurrentBangkokDateParts();
  const dateFrom = String(query.dateFrom || bkk.monthStartYmd).trim();
  const dateTo = String(query.dateTo || bkk.monthEndYmd).trim();
  const department = String(query.department || '').trim();
  const personnelType = String(query.personnelType || '').trim();
  const policy = effectivePolicy || (await getSystemEffectiveDatePolicy());

  const conditions = ['a.work_date >= ?', 'a.work_date <= ?'];
  const params: unknown[] = [dateFrom, dateTo];
  if (policy.hidePreEffectiveData) {
    conditions.push('a.work_date >= ?');
    params.push(policy.effectiveDate);
  }

  if (department) {
    conditions.push('p.department_name = ?');
    params.push(department);
  }
  if (personnelType) {
    conditions.push('p.personnel_type_code = ?');
    params.push(personnelType);
  }

  const rows = await dbQuery<AttendanceJoinedRow>(
    `SELECT a.*, p.full_name, p.department_name, p.work_group_name,
            p.personnel_type_code, p.personnel_type_name
     FROM attendance a
     INNER JOIN personnel p ON p.person_id = a.person_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY a.work_date DESC, a.person_id ASC`,
    params
  );

  return { dateFrom, dateTo, department, personnelType, rows };
}

function buildReportAttendanceWhere(params: {
  dateFrom: string;
  dateTo: string;
  department?: string;
  personnelType?: string;
  ownPersonId?: string | null;
  search?: string;
  effectiveDate?: string | null;
}): { whereSql: string; sqlParams: unknown[] } {
  const conditions = ['a.work_date >= ?', 'a.work_date <= ?'];
  const sqlParams: unknown[] = [params.dateFrom, params.dateTo];
  if (params.effectiveDate) {
    conditions.push('a.work_date >= ?');
    sqlParams.push(params.effectiveDate);
  }

  if (params.ownPersonId) {
    conditions.push('a.person_id = ?');
    sqlParams.push(params.ownPersonId);
  }
  if (params.department) {
    conditions.push('p.department_name = ?');
    sqlParams.push(params.department);
  }
  if (params.personnelType) {
    conditions.push('(p.personnel_type_code = ? OR p.personnel_type_name = ?)');
    sqlParams.push(params.personnelType, params.personnelType);
  }
  if (params.search && params.search.trim()) {
    const q = `%${params.search.trim()}%`;
    conditions.push('(a.person_id LIKE ? OR p.full_name LIKE ? OR p.department_name LIKE ? OR COALESCE(a.shift_code, \'\') LIKE ?)');
    sqlParams.push(q, q, q, q);
  }
  return { whereSql: conditions.join(' AND '), sqlParams };
}

async function queryAggregatedAttendanceSql(params: {
  dateFrom: string;
  dateTo: string;
  department?: string;
  personnelType?: string;
  ownPersonId?: string | null;
  sortOrder?: 'asc' | 'desc';
  effectiveDate?: string | null;
}) {
  const { whereSql, sqlParams } = buildReportAttendanceWhere(params);
  const rankDir = params.sortOrder === 'asc' ? 'ASC' : 'DESC';

  const [kpiRows, deptRows, rankRows] = await Promise.all([
    dbQuery<{
      evaluatedPersonnelCount: number;
      totalShifts: number;
      normalCount: number;
      lateOnlyCount: number;
      completeCount: number;
      inProgressCount: number;
      lateInProgressCount: number;
      latePeople: number;
      lateOccurrences: number;
      totalLateMinutes: number;
      noScanCount: number;
      missingCheckinCount: number;
      missingCheckoutCount: number;
      missingCheckoutLateCount: number;
      earlyCheckoutCount: number;
      pendingMappingCount: number;
      inProgressOrPendingCount: number;
      pendingReviewCount: number;
      needsReReviewCount: number;
    }>(
      `SELECT
        COUNT(DISTINCT a.person_id) AS evaluatedPersonnelCount,
        COUNT(*) AS totalShifts,
        COALESCE(SUM(CASE WHEN a.status = 'NORMAL' THEN 1 ELSE 0 END), 0) AS normalCount,
        COALESCE(SUM(CASE WHEN a.status = 'LATE' THEN 1 ELSE 0 END), 0) AS lateOnlyCount,
        COALESCE(SUM(CASE WHEN a.attendance_status = 'COMPLETE' OR a.status IN ('NORMAL', 'LATE') THEN 1 ELSE 0 END), 0) AS completeCount,
        COALESCE(SUM(CASE WHEN a.status = 'IN_PROGRESS' OR a.attendance_status = 'IN_PROGRESS' THEN 1 ELSE 0 END), 0) AS inProgressCount,
        COALESCE(SUM(CASE WHEN a.status = 'LATE_IN_PROGRESS' OR a.attendance_status = 'LATE_IN_PROGRESS' THEN 1 ELSE 0 END), 0) AS lateInProgressCount,
        COUNT(DISTINCT CASE WHEN a.is_late = 1 OR a.status = 'LATE' THEN a.person_id ELSE NULL END) AS latePeople,
        COALESCE(SUM(CASE WHEN a.is_late = 1 OR a.status = 'LATE' THEN 1 ELSE 0 END), 0) AS lateOccurrences,
        COALESCE(SUM(CASE WHEN a.is_late = 1 OR a.status = 'LATE' THEN COALESCE(a.late_minutes, 0) ELSE 0 END), 0) AS totalLateMinutes,
        COALESCE(SUM(CASE WHEN a.status = 'NO_SCAN' THEN 1 ELSE 0 END), 0) AS noScanCount,
        COALESCE(SUM(CASE WHEN a.status = 'MISSING_CHECKIN' OR a.attendance_status = 'MISSING_CHECKIN' THEN 1 ELSE 0 END), 0) AS missingCheckinCount,
        COALESCE(SUM(CASE WHEN a.status = 'MISSING_CHECKOUT' THEN 1 ELSE 0 END), 0) AS missingCheckoutCount,
        COALESCE(SUM(CASE WHEN a.status = 'MISSING_CHECKOUT' AND (a.is_late = 1 OR COALESCE(a.late_minutes, 0) > 0) THEN 1 ELSE 0 END), 0) AS missingCheckoutLateCount,
        COALESCE(SUM(CASE WHEN COALESCE(a.early_checkout_indicator, 0) = 1 THEN 1 ELSE 0 END), 0) AS earlyCheckoutCount,
        COALESCE(SUM(CASE WHEN a.status = 'PENDING_MAPPING' THEN 1 ELSE 0 END), 0) AS pendingMappingCount,
        COALESCE(SUM(CASE WHEN a.status NOT IN ('NORMAL', 'LATE', 'NO_SCAN', 'MISSING_CHECKIN', 'MISSING_CHECKOUT') THEN 1 ELSE 0 END), 0) AS inProgressOrPendingCount,
        COALESCE(SUM(CASE WHEN (a.review_status = 'PENDING' AND (a.status <> 'NORMAL' OR a.is_late = 1 OR COALESCE(a.early_checkout_indicator, 0) = 1)) OR a.review_status = 'NEEDS_RE_REVIEW' THEN 1 ELSE 0 END), 0) AS pendingReviewCount,
        COALESCE(SUM(CASE WHEN a.review_status = 'NEEDS_RE_REVIEW' THEN 1 ELSE 0 END), 0) AS needsReReviewCount
       FROM attendance a
       INNER JOIN personnel p ON p.person_id = a.person_id
       WHERE ${whereSql}`,
      sqlParams
    ),
    dbQuery<{
      departmentName: string;
      totalShifts: number;
      latePeople: number;
      lateOccurrences: number;
      totalLateMinutes: number;
      noScanCount: number;
    }>(
      `SELECT
        p.department_name AS departmentName,
        COUNT(*) AS totalShifts,
        COUNT(DISTINCT CASE WHEN a.is_late = 1 OR a.status = 'LATE' THEN a.person_id ELSE NULL END) AS latePeople,
        COALESCE(SUM(CASE WHEN a.is_late = 1 OR a.status = 'LATE' THEN 1 ELSE 0 END), 0) AS lateOccurrences,
        COALESCE(SUM(CASE WHEN a.is_late = 1 OR a.status = 'LATE' THEN COALESCE(a.late_minutes, 0) ELSE 0 END), 0) AS totalLateMinutes,
        COALESCE(SUM(CASE WHEN a.status = 'NO_SCAN' THEN 1 ELSE 0 END), 0) AS noScanCount
       FROM attendance a
       INNER JOIN personnel p ON p.person_id = a.person_id
       WHERE ${whereSql}
       GROUP BY p.department_name
       ORDER BY totalLateMinutes DESC, totalShifts DESC, p.department_name ASC`,
      sqlParams
    ),
    dbQuery<{
      personId: string;
      fullName: string;
      departmentName: string;
      personnelTypeName: string;
      totalShifts: number;
      lateOccurrences: number;
      totalLateMinutes: number;
      noScanCount: number;
      missingCheckoutCount: number;
    }>(
      `SELECT
        a.person_id AS personId,
        p.full_name AS fullName,
        p.department_name AS departmentName,
        p.personnel_type_name AS personnelTypeName,
        COUNT(*) AS totalShifts,
        COALESCE(SUM(CASE WHEN a.is_late = 1 OR a.status = 'LATE' THEN 1 ELSE 0 END), 0) AS lateOccurrences,
        COALESCE(SUM(CASE WHEN a.is_late = 1 OR a.status = 'LATE' THEN COALESCE(a.late_minutes, 0) ELSE 0 END), 0) AS totalLateMinutes,
        COALESCE(SUM(CASE WHEN a.status = 'NO_SCAN' THEN 1 ELSE 0 END), 0) AS noScanCount,
        COALESCE(SUM(CASE WHEN a.status = 'MISSING_CHECKOUT' THEN 1 ELSE 0 END), 0) AS missingCheckoutCount
       FROM attendance a
       INNER JOIN personnel p ON p.person_id = a.person_id
       WHERE ${whereSql}
       GROUP BY a.person_id, p.full_name, p.department_name, p.personnel_type_name
       ORDER BY totalLateMinutes ${rankDir}, lateOccurrences ${rankDir}, a.person_id ASC`,
      sqlParams
    ),
  ]);

  const k = kpiRows[0];
  const lateOccurrences = Number(k?.lateOccurrences || 0);
  const latePeople = Number(k?.latePeople || 0);
  const totalLateMinutes = Number(k?.totalLateMinutes || 0);

  const avgLateMinutesPerOccurrence =
    lateOccurrences > 0 ? Number((totalLateMinutes / lateOccurrences).toFixed(2)) : 0;
  const avgLateMinutesPerLatePerson =
    latePeople > 0 ? Number((totalLateMinutes / latePeople).toFixed(2)) : 0;

  const ranking = rankRows.map((p) => {
    const occ = Number(p.lateOccurrences || 0);
    const min = Number(p.totalLateMinutes || 0);
    return {
      personId: p.personId,
      fullName: p.fullName,
      departmentName: p.departmentName,
      personnelTypeName: p.personnelTypeName,
      totalShifts: Number(p.totalShifts || 0),
      lateOccurrences: occ,
      totalLateMinutes: min,
      noScanCount: Number(p.noScanCount || 0),
      missingCheckoutCount: Number(p.missingCheckoutCount || 0),
      avgLateMinutesPerOccurrence: occ > 0 ? Number((min / occ).toFixed(2)) : 0,
    };
  });

  const departmentBreakdown = deptRows.map((d) => ({
    departmentName: d.departmentName,
    totalShifts: Number(d.totalShifts || 0),
    latePeople: Number(d.latePeople || 0),
    lateOccurrences: Number(d.lateOccurrences || 0),
    totalLateMinutes: Number(d.totalLateMinutes || 0),
    noScanCount: Number(d.noScanCount || 0),
  }));

  const normalCount = Number(k?.normalCount || 0);
  const lateOnlyCount = Number(k?.lateOnlyCount || 0);
  const noScanCount = Number(k?.noScanCount || 0);
  const missingCheckinCount = Number(k?.missingCheckinCount || 0);
  const missingCheckoutCount = Number(k?.missingCheckoutCount || 0);
  const totalShifts = Number(k?.totalShifts || 0);

  return {
    kpi: {
      evaluatedPersonnelCount: Number(k?.evaluatedPersonnelCount || 0),
      totalShifts,
      normalCount,
      lateOnlyCount,
      completeCount: Number(k?.completeCount || 0),
      inProgressCount: Number(k?.inProgressCount || 0),
      lateInProgressCount: Number(k?.lateInProgressCount || 0),
      latePeople,
      lateOccurrences,
      totalLateMinutes,
      avgLateMinutesPerOccurrence,
      avgLateMinutesDenominatorLabel: 'นาทีสายรวม ÷ จำนวนครั้งที่สาย (late_occurrences)',
      avgLateMinutesPerLatePerson,
      avgLatePerPersonDenominatorLabel: 'นาทีสายรวม ÷ จำนวนคนที่สายไม่ซ้ำ (late_people)',
      noScanCount,
      missingCheckinCount,
      missingCheckoutCount,
      missingOrNoScanCount: noScanCount + missingCheckinCount + missingCheckoutCount,
      missingCheckoutLateCount: Number(k?.missingCheckoutLateCount || 0),
      earlyCheckoutCount: Number(k?.earlyCheckoutCount || 0),
      pendingMappingCount: Number(k?.pendingMappingCount || 0),
      inProgressOrPendingCount: Number(k?.inProgressOrPendingCount || 0),
      pendingReviewCount: Number(k?.pendingReviewCount || 0),
      needsReReviewCount: Number(k?.needsReReviewCount || 0),
    },
    ranking,
    departmentBreakdown,
  };
}

// B2. Dashboard Summary
reportsRouter.get(
  '/dashboard/summary',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const cfg = loadConfig();
      const bkk = getCurrentBangkokDateParts();
      const dateFrom = String(req.query.dateFrom || bkk.monthStartYmd).trim();
      const dateTo = String(req.query.dateTo || bkk.monthEndYmd).trim();
      const department = String(req.query.department || '').trim();
      const personnelType = String(req.query.personnelType || '').trim();
      const effectivePolicy = await getSystemEffectiveDatePolicy();
      const minWorkDate = effectivePolicy.hidePreEffectiveData ? effectivePolicy.effectiveDate : null;
      const isTodayPreEffective = Boolean(minWorkDate && bkk.todayYmd < minWorkDate);

      const [
        aggregated,
        totalPersonnelDb,
        distinctDeptRows,
        distinctTypeRows,
        lastSyncRuns,
        lastSuccessRun,
        failedRunCount,
        todayRows,
        todayScheduledRows,
      ] = await Promise.all([
        queryAggregatedAttendanceSql({ dateFrom, dateTo, department, personnelType, effectiveDate: minWorkDate }),
        dbQuery<{ cnt: number }>('SELECT COUNT(*) as cnt FROM personnel WHERE is_active = 1'),
        dbQuery<{ department_name: string }>(
          "SELECT DISTINCT department_name FROM personnel WHERE is_active = 1 AND department_name <> '' ORDER BY department_name ASC"
        ),
        dbQuery<{ personnel_type_code: string; personnel_type_name: string }>(
          `SELECT DISTINCT personnel_type_code, personnel_type_name
           FROM personnel
           WHERE is_active = 1 AND personnel_type_code <> ''
           UNION
           SELECT personnel_type_code, personnel_type_name FROM personnel_type_rules
           ORDER BY personnel_type_code ASC`
        ),
        dbQuery<{
          id: number;
          started_at: string;
          finished_at: string | null;
          status: string;
          new_scans_inserted: number;
          error_code: string | null;
        }>('SELECT id, started_at, finished_at, status, new_scans_inserted, error_code FROM sync_runs ORDER BY id DESC LIMIT 5'),
        dbQuery<{ finished_at: string }>(
          "SELECT finished_at FROM sync_runs WHERE status = 'SUCCESS' ORDER BY id DESC LIMIT 1"
        ),
        dbQuery<{ cnt: number }>("SELECT COUNT(*) as cnt FROM sync_runs WHERE status = 'FAILED'"),
        isTodayPreEffective
          ? Promise.resolve([])
          : dbQuery<{
              status: string;
              attendance_status: string | null;
              is_late: number;
              check_in_time: string | null;
              check_out_time: string | null;
            }>(
              `SELECT a.status, a.attendance_status, a.is_late, a.check_in_time, a.check_out_time
               FROM attendance a
               INNER JOIN personnel p ON p.person_id = a.person_id
               WHERE a.work_date = ?
                 ${department ? 'AND p.department_name = ?' : ''}
                 ${personnelType ? 'AND (p.personnel_type_code = ? OR p.personnel_type_name = ?)' : ''}`,
              [
                bkk.todayYmd,
                ...(department ? [department] : []),
                ...(personnelType ? [personnelType, personnelType] : []),
              ]
            ),
        isTodayPreEffective
          ? Promise.resolve([{ cnt: 0 }])
          : dbQuery<{ cnt: number }>(
              `SELECT COUNT(*) AS cnt
               FROM shift_assignments sa
               INNER JOIN personnel p ON p.person_id = sa.person_id
               WHERE sa.work_date = ? AND sa.status = 'ACTIVE'
                 ${department ? 'AND p.department_name = ?' : ''}
                 ${personnelType ? 'AND (p.personnel_type_code = ? OR p.personnel_type_name = ?)' : ''}`,
              [
                bkk.todayYmd,
                ...(department ? [department] : []),
                ...(personnelType ? [personnelType, personnelType] : []),
              ]
            ),
      ]);

      const todayScheduled = isTodayPreEffective
        ? 0
        : Math.max(Number(todayScheduledRows[0]?.cnt || 0), todayRows.length);
      const todayCheckedIn = todayRows.filter((r) => Boolean(r.check_in_time)).length;
      const todayInProgress = todayRows.filter(
        (r) => r.status === 'IN_PROGRESS' || r.attendance_status === 'IN_PROGRESS'
      ).length;
      const todayLateInProgress = todayRows.filter(
        (r) => r.status === 'LATE_IN_PROGRESS' || r.attendance_status === 'LATE_IN_PROGRESS'
      ).length;
      const todayCompleted = todayRows.filter(
        (r) =>
          (Boolean(r.check_in_time) && Boolean(r.check_out_time)) ||
          r.attendance_status === 'COMPLETE' ||
          r.status === 'NORMAL' ||
          r.status === 'LATE'
      ).length;
      const todayAlert = todayRows.filter(
        (r) => r.status === 'NO_SCAN' || r.status === 'MISSING_CHECKIN' || r.status === 'MISSING_CHECKOUT'
      ).length;

      res.json({
        dataMode: cfg.dataMode,
        effectiveDatePolicy: effectivePolicy,
        isEmptyPeriod: aggregated.kpi.totalShifts === 0,
        filters: { dateFrom, dateTo, department, personnelType },
        availableDepartments: distinctDeptRows.map((d) => d.department_name),
        availablePersonnelTypes: distinctTypeRows.map((t) => ({
          code: t.personnel_type_code,
          name: t.personnel_type_name,
        })),
        activePersonnelTotal: Number(totalPersonnelDb[0]?.cnt || 0),
        ...aggregated,
        todaySummary: {
          workDate: bkk.todayYmd,
          scheduled: todayScheduled,
          checkedIn: todayCheckedIn,
          inProgress: todayInProgress,
          lateInProgress: todayLateInProgress,
          completed: todayCompleted,
          awaitingCheckin: Math.max(0, todayScheduled - todayCheckedIn - todayAlert),
          missingOrAlert: todayAlert,
        },
        scannerTelemetry: {
          lastSyncRun: lastSyncRuns[0] || null,
          lastSuccessTimestamp: lastSuccessRun[0]?.finished_at || null,
          totalFailedSyncs: Number(failedRunCount[0]?.cnt || 0),
          recentSyncRuns: lastSyncRuns,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// B10. Lateness Report & Ranking
reportsRouter.get(
  '/reports/lateness',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const bkk = getCurrentBangkokDateParts();
      const dateFrom = String(req.query.dateFrom || bkk.monthStartYmd).trim();
      const dateTo = String(req.query.dateTo || bkk.monthEndYmd).trim();
      const department = String(req.query.department || '').trim();
      const personnelType = String(req.query.personnelType || '').trim();
      const sortOrder = String(req.query.sortOrder || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
      const includeItems = req.query.includeItems !== '0';
      const effectivePolicy = await getSystemEffectiveDatePolicy();
      const minWorkDate = effectivePolicy.hidePreEffectiveData ? effectivePolicy.effectiveDate : null;

      const [aggregated, distinctTypeRows, items] = await Promise.all([
        queryAggregatedAttendanceSql({ dateFrom, dateTo, department, personnelType, sortOrder, effectiveDate: minWorkDate }),
        dbQuery<{ personnel_type_code: string; personnel_type_name: string }>(
          `SELECT DISTINCT personnel_type_code, personnel_type_name
           FROM personnel
           WHERE is_active = 1 AND personnel_type_code <> ''
           UNION
           SELECT personnel_type_code, personnel_type_name FROM personnel_type_rules
           ORDER BY personnel_type_code ASC`
        ),
        includeItems
          ? queryFilteredAttendance(req.query as Record<string, unknown>, effectivePolicy).then((r) => r.rows)
          : Promise.resolve([]),
      ]);

      res.json({
        effectiveDatePolicy: effectivePolicy,
        filters: { dateFrom, dateTo, department, personnelType, sortOrder },
        availablePersonnelTypes: distinctTypeRows.map((t) => ({
          code: t.personnel_type_code,
          name: t.personnel_type_name,
        })),
        kpi: aggregated.kpi,
        ranking: aggregated.ranking,
        departmentBreakdown: aggregated.departmentBreakdown,
        items,
      });
    } catch (err) {
      next(err);
    }
  }
);

// B10. CSV Export with Formula Injection Protection
reportsRouter.get(
  '/reports/lateness/export.csv',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const bkk = getCurrentBangkokDateParts();
      const dateFrom = String(req.query.dateFrom || bkk.monthStartYmd).trim();
      const dateTo = String(req.query.dateTo || bkk.monthEndYmd).trim();
      const department = String(req.query.department || '').trim();
      const personnelType = String(req.query.personnelType || '').trim();
      const effectivePolicy = await getSystemEffectiveDatePolicy();
      const minWorkDate = effectivePolicy.hidePreEffectiveData ? effectivePolicy.effectiveDate : null;
      const aggregated = await queryAggregatedAttendanceSql({ dateFrom, dateTo, department, personnelType, effectiveDate: minWorkDate });

      const headers = [
        'PERSON_ID',
        'ชื่อ-สกุล',
        'กลุ่มงาน/หน่วยงาน',
        'ประเภทบุคลากร',
        'จำนวนเวรทั้งหมด',
        'จำนวนครั้งที่มาสาย',
        'มาสาย (นาที)',
        'นาทีสายเฉลี่ยต่อครั้ง',
        'จำนวนครั้ง NO_SCAN',
        'จำนวนครั้ง MISSING_CHECKOUT',
      ];

      const csvLines = [headers.map(sanitizeCsvCell).join(',')];
      for (const r of aggregated.ranking) {
        csvLines.push(
          [
            r.personId,
            r.fullName,
            r.departmentName,
            r.personnelTypeName,
            r.totalShifts,
            r.lateOccurrences,
            r.totalLateMinutes,
            r.avgLateMinutesPerOccurrence,
            r.noScanCount,
            r.missingCheckoutCount,
          ]
            .map(sanitizeCsvCell)
            .join(',')
        );
      }

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'REPORT_LATENESS_EXPORT_CSV',
        targetType: 'REPORT',
        targetId: `${dateFrom}..${dateTo}`,
        result: 'SUCCESS',
        detail: { dateFrom, dateTo, department, personnelType, rowCount: aggregated.ranking.length },
      });

      const csvContent = '\uFEFF' + csvLines.join('\r\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="sam_att_lateness_${dateFrom}_${dateTo}.csv"`
      );
      res.send(csvContent);
    } catch (err) {
      next(err);
    }
  }
);

// B6. Native Multi-Sheet Excel Export for Lateness Report
reportsRouter.get(
  '/reports/lateness/export.xlsx',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const bkk = getCurrentBangkokDateParts();
      const dateFrom = String(req.query.dateFrom || bkk.monthStartYmd).trim();
      const dateTo = String(req.query.dateTo || bkk.monthEndYmd).trim();
      const department = String(req.query.department || '').trim();
      const personnelType = String(req.query.personnelType || '').trim();
      const effectivePolicy = await getSystemEffectiveDatePolicy();
      const minWorkDate = effectivePolicy.hidePreEffectiveData ? effectivePolicy.effectiveDate : null;
      const aggregated = await queryAggregatedAttendanceSql({ dateFrom, dateTo, department, personnelType, effectiveDate: minWorkDate });

      const sheets: ExcelWorkbookSheetSpec[] = [
        {
          name: 'สรุปภาพรวม',
          title: 'รายงานสถิติการมาสาย — โรงพยาบาลสามชุก',
          subtitle: `ช่วงวันที่ ${dateFrom} ถึง ${dateTo}${department ? ` | หน่วยงาน: ${department}` : ''}`,
          headers: ['ตัวชี้วัด', 'จำนวน / ค่า', 'หน่วย'],
          rows: [
            ['จำนวนบุคลากรที่ประมวลผล', aggregated.kpi.evaluatedPersonnelCount, 'คน'],
            ['จำนวนเวรทั้งหมด', aggregated.kpi.totalShifts, 'เวร'],
            ['ปกติ (NORMAL)', aggregated.kpi.normalCount, 'รายการ'],
            ['มาสายเป็นสถานะหลัก (LATE)', aggregated.kpi.lateOnlyCount, 'รายการ'],
            ['จำนวนบุคลากรที่มาสาย (ไม่ซ้ำ)', aggregated.kpi.latePeople, 'คน'],
            ['จำนวนครั้งที่มาสายรวม (รวมขาดสแกนออกที่สาย)', aggregated.kpi.lateOccurrences, 'ครั้ง'],
            ['ขาดสแกนออกแต่มาสาย (ซ้อนกับขาดสแกน)', aggregated.kpi.missingCheckoutLateCount, 'รายการ'],
            ['นาทีสายรวมทั้งหมด', aggregated.kpi.totalLateMinutes, 'นาที'],
            ['นาทีสายเฉลี่ยต่อครั้ง', aggregated.kpi.avgLateMinutesPerOccurrence, 'นาที/ครั้ง'],
            ['ไม่สแกน (NO_SCAN)', aggregated.kpi.noScanCount, 'รายการ'],
            ['ขาดสแกนเข้า (MISSING_CHECKIN)', aggregated.kpi.missingCheckinCount, 'รายการ'],
            ['ขาดสแกนออก (MISSING_CHECKOUT)', aggregated.kpi.missingCheckoutCount, 'รายการ'],
          ],
          autoFilter: false,
        },
        {
          name: 'อันดับการมาสายรายบุคคล',
          title: 'อันดับการมาสายรายบุคคล',
          subtitle: `ช่วงวันที่ ${dateFrom} ถึง ${dateTo}`,
          headers: [
            'รหัสบุคลากร',
            'ชื่อ-สกุล',
            'กลุ่มงาน/หน่วยงาน',
            'ประเภทบุคลากร',
            'เวรทั้งหมด',
            'จำนวนครั้งที่มาสาย',
            'มาสาย (นาที)',
            'นาทีสายเฉลี่ยต่อครั้ง',
            'NO_SCAN',
            'ขาดสแกนออก',
          ],
          rows: aggregated.ranking.map((r) => [
            r.personId,
            r.fullName,
            r.departmentName,
            r.personnelTypeName,
            r.totalShifts,
            r.lateOccurrences,
            r.totalLateMinutes,
            r.avgLateMinutesPerOccurrence,
            r.noScanCount,
            r.missingCheckoutCount,
          ]),
        },
      ];

      const xlsxBuffer = buildWorkbookBuffer(sheets);
      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'REPORT_LATENESS_EXPORT_XLSX',
        targetType: 'REPORT',
        targetId: `${dateFrom}..${dateTo}`,
        result: 'SUCCESS',
        detail: { dateFrom, dateTo, department, personnelType, rowCount: aggregated.ranking.length },
      });

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="sam_att_lateness_${dateFrom}_${dateTo}.xlsx"`
      );
      res.send(xlsxBuffer);
    } catch (err) {
      next(err);
    }
  }
);

export const REPORT_CENTER_TYPES = [
  { key: 'SUMMARY', labelThai: '1. รายงานสรุปภาพรวมการปฏิบัติงาน', adminOnlyOrg: true },
  { key: 'DAILY_ATTENDANCE', labelThai: '2. รายงานลงเวลารายวันแบบละเอียด', adminOnlyOrg: true },
  { key: 'LATENESS', labelThai: '3. รายงานสถิติและอันดับการมาสาย', adminOnlyOrg: true },
  { key: 'EARLY_CHECKOUT', labelThai: '4. รายงานออกก่อนเวลากะ (Early Checkout)', adminOnlyOrg: true },
  { key: 'MISSING_SCANS', labelThai: '5. รายงานไม่สแกน / ขาดสแกนเข้า-ออก', adminOnlyOrg: true },
  { key: 'IN_PROGRESS_TODAY', labelThai: '6. รายงานผู้ปฏิบัติงานระหว่างกะวันนี้', adminOnlyOrg: true },
  { key: 'HOLIDAY_WORK', labelThai: '7. รายงานการปฏิบัติงานในวันหยุด', adminOnlyOrg: true },
  { key: 'HALF_DAY_LEAVE', labelThai: '8. รายงานการลาครึ่งวัน / ลาบางส่วน', adminOnlyOrg: true },
  { key: 'DEPARTMENT_SUMMARY', labelThai: '9. รายงานสรุปแยกตามกลุ่มงาน/หน่วยงาน', adminOnlyOrg: true },
  { key: 'HR_REVIEW_AUDIT', labelThai: '10. รายงานผลการตรวจสอบโดย HR', adminOnlyOrg: true },
  { key: 'OWN_ATTENDANCE', labelThai: '11. รายงานเวลาปฏิบัติงานส่วนบุคคล', adminOnlyOrg: false },
] as const;

const ALLOWED_REPORT_CENTER_KEYS = new Set<string>(REPORT_CENTER_TYPES.map((t) => t.key));

async function queryDetailAttendanceForReport(params: {
  dateFrom: string;
  dateTo: string;
  department: string;
  personnelType: string;
  ownPersonId?: string | null;
  search?: string;
  extraWhereSql?: string;
  extraParams?: unknown[];
  limit?: number;
  offset?: number;
  effectiveDate?: string | null;
}) {
  const { whereSql, sqlParams } = buildReportAttendanceWhere(params);
  const fullWhere = params.extraWhereSql ? `${whereSql} AND (${params.extraWhereSql})` : whereSql;
  const fullParams = [...sqlParams, ...(params.extraParams || [])];
  const limitClause =
    typeof params.limit === 'number' && params.limit > 0
      ? `LIMIT ? OFFSET ?`
      : '';
  const rowParams =
    typeof params.limit === 'number' && params.limit > 0
      ? [...fullParams, params.limit, Math.max(0, params.offset || 0)]
      : fullParams;

  const [countRows, rows] = await Promise.all([
    typeof params.limit === 'number' && params.limit > 0
      ? dbQuery<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt
           FROM attendance a
           INNER JOIN personnel p ON p.person_id = a.person_id
           WHERE ${fullWhere}`,
          fullParams
        )
      : Promise.resolve(null),
    dbQuery<
      AttendanceJoinedRow & {
        scheduled_start?: string | null;
        scheduled_end?: string | null;
        early_checkout_minutes?: number;
      }
    >(
      `SELECT a.id, a.person_id, a.work_date, a.shift_code, a.shift_name,
              a.scheduled_start, a.scheduled_end,
              a.check_in_time, a.check_out_time, a.status, a.attendance_status,
              a.secondary_flags, a.is_late, a.late_minutes,
              a.early_checkout_indicator, a.early_checkout_minutes, a.review_status,
              p.full_name, p.department_name, p.work_group_name,
              p.personnel_type_code, p.personnel_type_name
       FROM attendance a
       INNER JOIN personnel p ON p.person_id = a.person_id
       WHERE ${fullWhere}
       ORDER BY a.work_date DESC, p.department_name ASC, a.person_id ASC
       ${limitClause}`,
      rowParams
    ),
  ]);

  return {
    totalRows: countRows ? Number(countRows[0]?.cnt || 0) : rows.length,
    rows,
  };
}

async function buildReportCenterDataset(params: {
  reportType: string;
  dateFrom: string;
  dateTo: string;
  department: string;
  personnelType: string;
  ownPersonId?: string | null;
  search?: string;
  page?: number;
  pageSize?: number | 'ALL';
}): Promise<{
  reportType: string;
  titleThai: string;
  subtitleThai: string;
  summaryRows: Array<{ metric: string; value: number | string; unit: string }>;
  headers: string[];
  rows: Array<Array<string | number>>;
  totalRows: number;
}> {
  const bkk = getCurrentBangkokDateParts();
  const reportType = params.reportType.toUpperCase();
  const catalogMeta = REPORT_CENTER_TYPES.find((t) => t.key === reportType)!;
  const effectivePolicy = await getSystemEffectiveDatePolicy();
  const minWorkDate = effectivePolicy.hidePreEffectiveData ? effectivePolicy.effectiveDate : null;
  const guard = applyEffectiveDateRangeGuard(params.dateFrom, params.dateTo, effectivePolicy, 'HIDE');
  const dateFrom = params.dateFrom;
  const dateTo = params.dateTo;
  const department = params.department;
  const personnelType = params.personnelType;
  const search = params.search ? params.search.trim() : '';
  const subtitleThai = `ช่วงวันที่ ${dateFrom} ถึง ${dateTo}${guard.clamped ? ` (แสดงผลตั้งแต่ ${effectivePolicy.effectiveDateThaiLabel})` : ''}${department ? ` | หน่วยงาน: ${department}` : ''}${personnelType ? ` | ประเภท: ${personnelType}` : ''}`;

  const ymd = (v: unknown) => String(v || '').slice(0, 10);
  const hhmm = (v: unknown) => (v ? String(v).slice(11, 16) : '-');

  const buildBaseSummary = (agg: Awaited<ReturnType<typeof queryAggregatedAttendanceSql>>) => [
    { metric: 'จำนวนบุคลากรในรายงาน', value: agg.kpi.evaluatedPersonnelCount, unit: 'คน' },
    { metric: 'จำนวนเวรทั้งหมด', value: agg.kpi.totalShifts, unit: 'เวร' },
    { metric: 'ปกติ (NORMAL)', value: agg.kpi.normalCount, unit: 'รายการ' },
    { metric: 'มาสายเป็นสถานะหลัก (LATE)', value: agg.kpi.lateOnlyCount, unit: 'รายการ' },
    { metric: 'ไม่สแกน / ขาดสแกนเข้า-ออก', value: agg.kpi.missingOrNoScanCount, unit: 'รายการ' },
    { metric: 'อยู่ระหว่างปฏิบัติงาน / รอจับคู่', value: agg.kpi.inProgressOrPendingCount, unit: 'รายการ' },
    { metric: 'มาสายรวม', value: agg.kpi.lateOccurrences, unit: 'ครั้ง' },
    { metric: 'บุคลากรที่มาสาย', value: agg.kpi.latePeople, unit: 'คน' },
    { metric: 'ขาดสแกนออกแต่มาสาย (ทับซ้อน)', value: agg.kpi.missingCheckoutLateCount, unit: 'รายการ' },
    { metric: 'นาทีสายรวม', value: agg.kpi.totalLateMinutes, unit: 'นาที' },
    { metric: 'ครบถ้วน (COMPLETE)', value: agg.kpi.completeCount, unit: 'รายการ' },
    { metric: 'ออกก่อนเวลากะ', value: agg.kpi.earlyCheckoutCount, unit: 'รายการ' },
    { metric: 'รอ HR ตรวจสอบ', value: agg.kpi.pendingReviewCount, unit: 'รายการ' },
  ];

  const isPaged = typeof params.pageSize === 'number' && params.pageSize > 0;
  const limit = isPaged ? (params.pageSize as number) : undefined;
  const offset = isPaged ? (Math.max(1, params.page || 1) - 1) * (params.pageSize as number) : undefined;

  switch (reportType) {
    case 'SUMMARY': {
      const agg = await queryAggregatedAttendanceSql({
        dateFrom,
        dateTo,
        department,
        personnelType,
        ownPersonId: params.ownPersonId,
        effectiveDate: minWorkDate,
      });
      const rows = agg.departmentBreakdown.map((d) => [
        d.departmentName,
        d.totalShifts,
        d.latePeople,
        d.lateOccurrences,
        d.totalLateMinutes,
        d.noScanCount,
      ]);
      return {
        reportType,
        titleThai: catalogMeta.labelThai,
        subtitleThai,
        summaryRows: buildBaseSummary(agg),
        headers: ['หน่วยงาน', 'จำนวนเวร', 'จำนวนคนสาย', 'ครั้งที่สาย', 'นาทีสายรวม', 'ไม่สแกน (NO_SCAN)'],
        rows,
        totalRows: rows.length,
      };
    }

    case 'LATENESS': {
      const agg = await queryAggregatedAttendanceSql({
        dateFrom,
        dateTo,
        department,
        personnelType,
        ownPersonId: params.ownPersonId,
        effectiveDate: minWorkDate,
      });
      const rows = agg.ranking
        .filter((r) => r.lateOccurrences > 0 || r.totalLateMinutes > 0)
        .map((r) => [
          r.personId,
          r.fullName,
          r.departmentName,
          r.personnelTypeName,
          r.totalShifts,
          r.lateOccurrences,
          r.totalLateMinutes,
          r.avgLateMinutesPerOccurrence,
        ]);
      return {
        reportType,
        titleThai: catalogMeta.labelThai,
        subtitleThai,
        summaryRows: buildBaseSummary(agg),
        headers: [
          'รหัสบุคลากร',
          'ชื่อ-สกุล',
          'หน่วยงาน',
          'ประเภทบุคลากร',
          'เวรทั้งหมด',
          'จำนวนครั้งที่มาสาย',
          'มาสาย (นาที)',
          'นาทีสายเฉลี่ย/ครั้ง',
        ],
        rows,
        totalRows: rows.length,
      };
    }

    case 'DEPARTMENT_SUMMARY': {
      const agg = await queryAggregatedAttendanceSql({
        dateFrom,
        dateTo,
        department,
        personnelType,
        ownPersonId: params.ownPersonId,
        effectiveDate: minWorkDate,
      });
      const rows = agg.departmentBreakdown.map((d) => [
        d.departmentName,
        d.totalShifts,
        d.latePeople,
        d.lateOccurrences,
        d.totalLateMinutes,
        d.noScanCount,
      ]);
      return {
        reportType,
        titleThai: catalogMeta.labelThai,
        subtitleThai,
        summaryRows: [
          { metric: 'จำนวนกลุ่มงาน/หน่วยงาน', value: agg.departmentBreakdown.length, unit: 'หน่วยงาน' },
          ...buildBaseSummary(agg),
        ],
        headers: ['กลุ่มงาน/หน่วยงาน', 'จำนวนเวรทั้งหมด', 'จำนวนคนที่สาย', 'ครั้งที่สายรวม', 'นาทีสายรวม', 'จำนวน NO_SCAN'],
        rows,
        totalRows: rows.length,
      };
    }

    case 'EARLY_CHECKOUT': {
      const { whereSql, sqlParams } = buildReportAttendanceWhere({
        dateFrom,
        dateTo,
        department,
        personnelType,
        ownPersonId: params.ownPersonId,
        effectiveDate: minWorkDate,
      });
      const [statRows, detail] = await Promise.all([
        dbQuery<{ cnt: number; sumMin: number }>(
          `SELECT COUNT(*) AS cnt, COALESCE(SUM(COALESCE(a.early_checkout_minutes, 0)), 0) AS sumMin
           FROM attendance a INNER JOIN personnel p ON p.person_id = a.person_id
           WHERE ${whereSql} AND COALESCE(a.early_checkout_indicator, 0) = 1`,
          sqlParams
        ),
        queryDetailAttendanceForReport({
          dateFrom,
          dateTo,
          department,
          personnelType,
          ownPersonId: params.ownPersonId,
          search,
          effectiveDate: minWorkDate,
          extraWhereSql: 'COALESCE(a.early_checkout_indicator, 0) = 1',
          limit,
          offset,
        }),
      ]);
      return {
        reportType,
        titleThai: catalogMeta.labelThai,
        subtitleThai,
        summaryRows: [
          { metric: 'จำนวนรายการออกก่อนเวลากะ', value: Number(statRows[0]?.cnt || 0), unit: 'รายการ' },
          { metric: 'นาทีออกก่อนเวลารวม', value: Number(statRows[0]?.sumMin || 0), unit: 'นาที' },
        ],
        headers: [
          'วันที่',
          'รหัสบุคลากร',
          'ชื่อ-สกุล',
          'หน่วยงาน',
          'รหัสกะ',
          'เวลาเข้า',
          'เวลาออก',
          'ออกก่อน (นาที)',
          'สถานะตรวจ HR',
        ],
        rows: detail.rows.map((r) => [
          ymd(r.work_date),
          r.person_id,
          r.full_name,
          r.department_name,
          r.shift_code || '-',
          hhmm(r.check_in_time),
          hhmm(r.check_out_time),
          Number(r.early_checkout_minutes || 0),
          r.review_status,
        ]),
        totalRows: detail.totalRows,
      };
    }

    case 'MISSING_SCANS': {
      const { whereSql, sqlParams } = buildReportAttendanceWhere({
        dateFrom,
        dateTo,
        department,
        personnelType,
        ownPersonId: params.ownPersonId,
        effectiveDate: minWorkDate,
      });
      const [statRows, detail] = await Promise.all([
        dbQuery<{ total: number; noScan: number; missingIn: number; missingOut: number }>(
          `SELECT COUNT(*) AS total,
                  COALESCE(SUM(CASE WHEN a.status = 'NO_SCAN' THEN 1 ELSE 0 END), 0) AS noScan,
                  COALESCE(SUM(CASE WHEN a.status = 'MISSING_CHECKIN' THEN 1 ELSE 0 END), 0) AS missingIn,
                  COALESCE(SUM(CASE WHEN a.status = 'MISSING_CHECKOUT' THEN 1 ELSE 0 END), 0) AS missingOut
           FROM attendance a INNER JOIN personnel p ON p.person_id = a.person_id
           WHERE ${whereSql} AND a.status IN ('NO_SCAN', 'MISSING_CHECKIN', 'MISSING_CHECKOUT', 'PENDING_MAPPING')`,
          sqlParams
        ),
        queryDetailAttendanceForReport({
          dateFrom,
          dateTo,
          department,
          personnelType,
          ownPersonId: params.ownPersonId,
          search,
          effectiveDate: minWorkDate,
          extraWhereSql: "a.status IN ('NO_SCAN', 'MISSING_CHECKIN', 'MISSING_CHECKOUT', 'PENDING_MAPPING')",
          limit,
          offset,
        }),
      ]);
      const st = statRows[0];
      return {
        reportType,
        titleThai: catalogMeta.labelThai,
        subtitleThai,
        summaryRows: [
          { metric: 'ไม่สแกน / ขาดสแกนรวม', value: Number(st?.total || 0), unit: 'รายการ' },
          { metric: 'NO_SCAN', value: Number(st?.noScan || 0), unit: 'รายการ' },
          { metric: 'MISSING_CHECKIN', value: Number(st?.missingIn || 0), unit: 'รายการ' },
          { metric: 'MISSING_CHECKOUT', value: Number(st?.missingOut || 0), unit: 'รายการ' },
        ],
        headers: [
          'วันที่',
          'รหัสบุคลากร',
          'ชื่อ-สกุล',
          'หน่วยงาน',
          'รหัสกะ',
          'สถานะ',
          'เวลาเข้า',
          'เวลาออก',
          'สถานะตรวจ HR',
        ],
        rows: detail.rows.map((r) => [
          ymd(r.work_date),
          r.person_id,
          r.full_name,
          r.department_name,
          r.shift_code || '-',
          r.status,
          hhmm(r.check_in_time),
          hhmm(r.check_out_time),
          r.review_status,
        ]),
        totalRows: detail.totalRows,
      };
    }

    case 'IN_PROGRESS_TODAY': {
      const detail =
        minWorkDate && bkk.todayYmd < minWorkDate
          ? { totalRows: 0, rows: [] }
          : await queryDetailAttendanceForReport({
              dateFrom: bkk.todayYmd,
              dateTo: bkk.todayYmd,
              department,
              personnelType,
              ownPersonId: params.ownPersonId,
              effectiveDate: minWorkDate,
            });
      const todayRows = detail.rows.filter((r) => {
        const lc = evaluateAttendanceLifecycle({
          workDate: bkk.todayYmd,
          scheduledStart: r.scheduled_start,
          scheduledEnd: r.scheduled_end,
          checkInTime: r.check_in_time,
          checkOutTime: r.check_out_time,
          status: r.status,
          attendanceStatus: r.attendance_status,
          isLate: r.is_late,
          lateMinutes: r.late_minutes,
          referenceNowBkk: bkk.nowDateTimeBkk,
        });
        return !lc.isFinalized;
      });
      return {
        reportType,
        titleThai: catalogMeta.labelThai,
        subtitleThai: `วันที่ ${bkk.todayYmd} (${bkk.nowDateTimeBkk.slice(11, 16)} น.)`,
        summaryRows: [{ metric: 'อยู่ระหว่างปฏิบัติงาน / รอสแกนวันนี้', value: todayRows.length, unit: 'รายการ' }],
        headers: [
          'วันที่',
          'รหัสบุคลากร',
          'ชื่อ-สกุล',
          'หน่วยงาน',
          'กะ',
          'สถานะ',
          'สแกนเข้า',
          'สาย (นาที)',
        ],
        rows: todayRows.map((r) => [
          ymd(r.work_date),
          r.person_id,
          r.full_name,
          r.department_name,
          r.shift_code || '-',
          r.status,
          hhmm(r.check_in_time),
          Number(r.late_minutes || 0),
        ]),
        totalRows: todayRows.length,
      };
    }

    case 'HOLIDAY_WORK': {
      const holidayFrom = guard.fullyExcluded ? dateFrom : guard.effectiveFrom;
      const holidays = guard.fullyExcluded ? [] : await loadHospitalHolidaysForRange(holidayFrom, dateTo);
      const holidayByDate = new Map<string, string[]>();
      for (const h of holidays) {
        const list = holidayByDate.get(h.holiday_date) || [];
        list.push(`${h.holiday_name} (${h.override_policy})`);
        holidayByDate.set(h.holiday_date, list);
      }
      const holidayDates = Array.from(holidayByDate.keys());
      let holidayAttendance: Array<AttendanceJoinedRow> = [];
      let totalRows = 0;
      if (holidayDates.length > 0) {
        const ph = holidayDates.map(() => '?').join(', ');
        const detail = await queryDetailAttendanceForReport({
          dateFrom,
          dateTo,
          department,
          personnelType,
          ownPersonId: params.ownPersonId,
          search,
          effectiveDate: minWorkDate,
          extraWhereSql: `a.work_date IN (${ph})`,
          extraParams: holidayDates,
          limit,
          offset,
        });
        holidayAttendance = detail.rows;
        totalRows = detail.totalRows;
      }
      return {
        reportType,
        titleThai: catalogMeta.labelThai,
        subtitleThai,
        summaryRows: [
          { metric: 'จำนวนวันหยุดในช่วง', value: holidays.length, unit: 'วัน' },
          { metric: 'การปฏิบัติงานในวันหยุด', value: totalRows, unit: 'เวร' },
        ],
        headers: [
          'วันที่',
          'ชื่อวันหยุด/นโยบาย',
          'รหัสบุคลากร',
          'ชื่อ-สกุล',
          'หน่วยงาน',
          'รหัสกะ',
          'สแกนเข้า',
          'สแกนออก',
          'สถานะ',
        ],
        rows: holidayAttendance.map((r) => [
          ymd(r.work_date),
          (holidayByDate.get(ymd(r.work_date)) || []).join(', '),
          r.person_id,
          r.full_name,
          r.department_name,
          r.shift_code || '-',
          hhmm(r.check_in_time),
          hhmm(r.check_out_time),
          r.status,
        ]),
        totalRows,
      };
    }

    case 'HALF_DAY_LEAVE': {
      const leaveConds = ["l.status = 'ACTIVE'", 'l.work_date >= ?', 'l.work_date <= ?'];
      const leaveParams: unknown[] = [dateFrom, dateTo];
      if (minWorkDate) {
        leaveConds.push('l.work_date >= ?');
        leaveParams.push(minWorkDate);
      }
      if (department) {
        leaveConds.push('p.department_name = ?');
        leaveParams.push(department);
      }
      if (personnelType) {
        leaveConds.push('(p.personnel_type_code = ? OR p.personnel_type_name = ?)');
        leaveParams.push(personnelType, personnelType);
      }
      const leaves = await dbQuery<{
        work_date: string;
        person_id: string;
        full_name: string;
        department_name: string;
        leave_type: string;
        leave_start_time: string;
        leave_end_time: string;
        reason: string | null;
        created_by: string;
      }>(
        `SELECT l.work_date, l.person_id, p.full_name, p.department_name,
                l.leave_type, l.leave_start_time, l.leave_end_time, l.reason, l.created_by
         FROM attendance_leaves l
         INNER JOIN personnel p ON p.person_id = l.person_id
         WHERE ${leaveConds.join(' AND ')}
         ORDER BY l.work_date DESC, p.full_name ASC`,
        leaveParams
      );
      return {
        reportType,
        titleThai: catalogMeta.labelThai,
        subtitleThai,
        summaryRows: [{ metric: 'จำนวนการลาครึ่งวัน/บางส่วนทั้งหมด', value: leaves.length, unit: 'รายการ' }],
        headers: ['วันที่', 'รหัสบุคลากร', 'ชื่อ-สกุล', 'หน่วยงาน', 'ประเภทการลา', 'ช่วงเวลา', 'เหตุผล', 'ผู้บันทึก'],
        rows: leaves.map((l) => [
          ymd(l.work_date),
          l.person_id,
          l.full_name,
          l.department_name,
          l.leave_type,
          `${l.leave_start_time}-${l.leave_end_time}`,
          l.reason || '-',
          l.created_by,
        ]),
        totalRows: leaves.length,
      };
    }

    case 'HR_REVIEW_AUDIT': {
      const reviewConds = ['h.work_date >= ?', 'h.work_date <= ?'];
      const reviewParams: unknown[] = [dateFrom, dateTo];
      if (minWorkDate) {
        reviewConds.push('h.work_date >= ?');
        reviewParams.push(minWorkDate);
      }
      if (department) {
        reviewConds.push('p.department_name = ?');
        reviewParams.push(department);
      }
      if (personnelType) {
        reviewConds.push('(p.personnel_type_code = ? OR p.personnel_type_name = ?)');
        reviewParams.push(personnelType, personnelType);
      }
      const historyRows = await dbQuery<{
        work_date: string;
        person_id: string;
        full_name: string;
        department_name: string;
        previous_review_status: string;
        new_review_status: string;
        review_reason_category: string;
        review_comment: string;
        reviewed_by: string;
        reviewed_at: string;
      }>(
        `SELECT h.work_date, h.person_id, p.full_name, p.department_name,
                h.previous_review_status, h.new_review_status,
                h.review_reason_category, h.review_comment, h.reviewed_by, h.reviewed_at
         FROM hr_review_history h
         INNER JOIN personnel p ON p.person_id = h.person_id
         WHERE ${reviewConds.join(' AND ')}
         ORDER BY h.id DESC LIMIT 1000`,
        reviewParams
      );
      return {
        reportType,
        titleThai: catalogMeta.labelThai,
        subtitleThai,
        summaryRows: [{ metric: 'จำนวนประวัติการตรวจสอบ HR', value: historyRows.length, unit: 'รายการ' }],
        headers: [
          'วันที่เวร',
          'รหัสบุคลากร',
          'ชื่อ-สกุล',
          'หน่วยงาน',
          'สถานะเดิม',
          'สถานะใหม่',
          'หมวดเหตุผล',
          'ความเห็น HR',
          'ผู้ตรวจสอบ',
        ],
        rows: historyRows.map((h) => [
          ymd(h.work_date),
          h.person_id,
          h.full_name,
          h.department_name,
          h.previous_review_status,
          h.new_review_status,
          h.review_reason_category,
          h.review_comment,
          h.reviewed_by,
        ]),
        totalRows: historyRows.length,
      };
    }

    case 'OWN_ATTENDANCE':
    case 'DAILY_ATTENDANCE':
    default: {
      const [agg, detail] = await Promise.all([
        queryAggregatedAttendanceSql({
          dateFrom,
          dateTo,
          department,
          personnelType,
          ownPersonId: params.ownPersonId,
          effectiveDate: minWorkDate,
        }),
        queryDetailAttendanceForReport({
          dateFrom,
          dateTo,
          department,
          personnelType,
          ownPersonId: params.ownPersonId,
          search,
          effectiveDate: minWorkDate,
          limit,
          offset,
        }),
      ]);
      return {
        reportType,
        titleThai: catalogMeta.labelThai,
        subtitleThai,
        summaryRows: buildBaseSummary(agg),
        headers: [
          'วันที่',
          'รหัสบุคลากร',
          'ชื่อ-สกุล',
          'หน่วยงาน',
          'กะ',
          'สแกนเข้า',
          'สแกนออก',
          'สถานะ',
          'สาย (นาที)',
          'ออกก่อน (นาที)',
          'ผลตรวจ HR',
        ],
        rows: detail.rows.map((r) => [
          ymd(r.work_date),
          r.person_id,
          r.full_name,
          r.department_name,
          r.shift_code || '-',
          hhmm(r.check_in_time),
          hhmm(r.check_out_time),
          r.status,
          Number(r.late_minutes || 0),
          Number(r.early_checkout_minutes || 0),
          r.review_status,
        ]),
        totalRows: detail.totalRows,
      };
    }
  }
}

function resolveValidatedReportCenterParams(req: {
  query: Record<string, unknown>;
  user?: { role: string; approvedPersonId?: string | null };
}):
  | {
      errorStatus: number;
      errorCode: string;
      message: string;
    }
  | {
      reportType: string;
      dateFrom: string;
      dateTo: string;
      department: string;
      personnelType: string;
      ownPersonId: string | null;
      search?: string;
      page?: number;
      pageSize?: number | 'ALL';
    } {
  const bkk = getCurrentBangkokDateParts();
  const reportType = String(req.query.reportType || 'SUMMARY').trim().toUpperCase();
  if (!ALLOWED_REPORT_CENTER_KEYS.has(reportType)) {
    return {
      errorStatus: 400,
      errorCode: 'INVALID_REPORT_TYPE',
      message: `ไม่พบประเภทรายงาน ${reportType}`,
    };
  }

  const role = req.user?.role || 'GENERAL_USER';
  if (role === 'GENERAL_USER') {
    if (reportType !== 'OWN_ATTENDANCE') {
      return {
        errorStatus: 403,
        errorCode: 'FORBIDDEN',
        message: 'ผู้ใช้งานทั่วไปสามารถเรียกดูได้เฉพาะรายงานเวลาปฏิบัติงานส่วนบุคคล (OWN_ATTENDANCE) เท่านั้น',
      };
    }
    if (!req.user?.approvedPersonId) {
      return {
        errorStatus: 403,
        errorCode: 'PERSONNEL_MAPPING_REQUIRED',
        message: 'บัญชีของคุณยังไม่ได้ผูกรหัสบุคลากรจึงยังไม่สามารถดูรายงานส่วนบุคคลได้',
      };
    }
  }

  const hasPaging = req.query.page !== undefined || req.query.pageSize !== undefined;
  const rawPageSize = String(req.query.pageSize || '').trim().toUpperCase();
  const page = Math.max(1, Number.parseInt(String(req.query.page || '1'), 10) || 1);
  const parsedPageSize = Number.parseInt(rawPageSize || '25', 10);
  const pageSize: number | 'ALL' | undefined = hasPaging
    ? rawPageSize === 'ALL'
      ? 'ALL'
      : Number.isFinite(parsedPageSize)
        ? Math.min(500, Math.max(1, parsedPageSize))
        : 25
    : undefined;

  return {
    reportType,
    dateFrom: String(req.query.dateFrom || bkk.monthStartYmd).trim(),
    dateTo: String(req.query.dateTo || bkk.monthEndYmd).trim(),
    department: role === 'GENERAL_USER' ? '' : String(req.query.department || '').trim(),
    personnelType: role === 'GENERAL_USER' ? '' : String(req.query.personnelType || '').trim(),
    ownPersonId: role === 'GENERAL_USER' ? String(req.user!.approvedPersonId) : null,
    search: String(req.query.search || '').trim(),
    page,
    pageSize,
  };
}

// B6. Unified 11-Report Center Preview
reportsRouter.get('/reports/center', requireAuth, async (req, res, next) => {
  try {
    const resolved = resolveValidatedReportCenterParams({
      query: req.query as Record<string, unknown>,
      user: req.user,
    });
    if ('errorStatus' in resolved) {
      res.status(resolved.errorStatus).json({
        error: resolved.errorCode,
        message: resolved.message,
        requestId: req.requestId,
      });
      return;
    }

    const role = req.user!.role;
    const [dataset, effectivePolicy, deptRows, typeRows, holidays] = await Promise.all([
      buildReportCenterDataset(resolved),
      getSystemEffectiveDatePolicy(),
      role !== 'GENERAL_USER'
        ? dbQuery<{ department_name: string }>(
            "SELECT DISTINCT department_name FROM personnel WHERE is_active = 1 AND department_name <> '' ORDER BY department_name ASC"
          )
        : Promise.resolve([]),
      role !== 'GENERAL_USER'
        ? dbQuery<{ personnel_type_code: string; personnel_type_name: string }>(
            `SELECT DISTINCT personnel_type_code, personnel_type_name
             FROM personnel
             WHERE is_active = 1 AND personnel_type_code <> ''
             ORDER BY personnel_type_name ASC`
          )
        : Promise.resolve([]),
      loadHospitalHolidaysForRange(resolved.dateFrom, resolved.dateTo).catch(() => []),
    ]);

    const availableTypes = REPORT_CENTER_TYPES.filter((t) =>
      role === 'GENERAL_USER' ? !t.adminOnlyOrg : true
    );

    res.json({
      effectiveDatePolicy: effectivePolicy,
      availableReportTypes: availableTypes,
      availableDepartments: deptRows.map((d) => d.department_name),
      availablePersonnelTypes: typeRows.map((t) => ({
        code: t.personnel_type_code,
        name: t.personnel_type_name || t.personnel_type_code,
      })),
      holidays,
      filters: {
        reportType: resolved.reportType,
        dateFrom: resolved.dateFrom,
        dateTo: resolved.dateTo,
        department: resolved.department,
        personnelType: resolved.personnelType,
      },
      ...dataset,
      page: resolved.page || 1,
      pageSize: resolved.pageSize || dataset.rows.length || 25,
      requestId: req.requestId,
    });
  } catch (err) {
    next(err);
  }
});

// B6. Native Multi-Sheet Excel (.xlsx) Export for All 11 Report Types
reportsRouter.get('/reports/center/export.xlsx', requireAuth, async (req, res, next) => {
  try {
    const resolved = resolveValidatedReportCenterParams({
      query: req.query as Record<string, unknown>,
      user: req.user,
    });
    if ('errorStatus' in resolved) {
      res.status(resolved.errorStatus).json({
        error: resolved.errorCode,
        message: resolved.message,
        requestId: req.requestId,
      });
      return;
    }

    const dataset = await buildReportCenterDataset(resolved);
    const sheets: ExcelWorkbookSheetSpec[] = [
      {
        name: 'สรุปภาพรวม',
        title: `${dataset.titleThai} — โรงพยาบาลสามชุก`,
        subtitle: dataset.subtitleThai,
        headers: ['ตัวชี้วัดสรุป', 'ค่า / จำนวน', 'หน่วย'],
        rows: dataset.summaryRows.map((s) => [s.metric, s.value, s.unit]),
        autoFilter: false,
      },
      {
        name: 'รายละเอียดรายงาน',
        title: dataset.titleThai,
        subtitle: dataset.subtitleThai,
        headers: dataset.headers,
        rows: dataset.rows,
      },
    ];

    const xlsxBuffer = buildWorkbookBuffer(sheets);

    await writeAuditLog({
      requestId: req.requestId,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      ipAddress: req.ip || '127.0.0.1',
      action: 'REPORT_CENTER_EXPORT_XLSX',
      targetType: 'REPORT',
      targetId: `${resolved.reportType}:${resolved.dateFrom}..${resolved.dateTo}`,
      result: 'SUCCESS',
      detail: {
        reportType: resolved.reportType,
        dateFrom: resolved.dateFrom,
        dateTo: resolved.dateTo,
        department: resolved.department,
        rowCount: dataset.rows.length,
      },
    });

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="sam_att_${resolved.reportType.toLowerCase()}_${resolved.dateFrom}_${resolved.dateTo}.xlsx"`
    );
    res.send(xlsxBuffer);
  } catch (err) {
    next(err);
  }
});

// B6. CSV Export for All 11 Report Types (UTF-8 BOM + Formula Injection Protection)
reportsRouter.get('/reports/center/export.csv', requireAuth, async (req, res, next) => {
  try {
    const resolved = resolveValidatedReportCenterParams({
      query: req.query as Record<string, unknown>,
      user: req.user,
    });
    if ('errorStatus' in resolved) {
      res.status(resolved.errorStatus).json({
        error: resolved.errorCode,
        message: resolved.message,
        requestId: req.requestId,
      });
      return;
    }

    const dataset = await buildReportCenterDataset(resolved);
    const lines = [
      dataset.headers.map(sanitizeCsvCell).join(','),
      ...dataset.rows.map((r) => r.map(sanitizeCsvCell).join(',')),
    ];

    await writeAuditLog({
      requestId: req.requestId,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      ipAddress: req.ip || '127.0.0.1',
      action: 'REPORT_CENTER_EXPORT_CSV',
      targetType: 'REPORT',
      targetId: `${resolved.reportType}:${resolved.dateFrom}..${resolved.dateTo}`,
      result: 'SUCCESS',
      detail: {
        reportType: resolved.reportType,
        dateFrom: resolved.dateFrom,
        dateTo: resolved.dateTo,
        rowCount: dataset.rows.length,
      },
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="sam_att_${resolved.reportType.toLowerCase()}_${resolved.dateFrom}_${resolved.dateTo}.csv"`
    );
    res.send('\uFEFF' + lines.join('\r\n'));
  } catch (err) {
    next(err);
  }
});
