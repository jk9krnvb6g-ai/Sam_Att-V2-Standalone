/**
 * ============================================================================
 * Smart Shift Scheduling Service & Routes
 * File: backend/src/modules/shifts/smartScheduling.ts
 * ============================================================================
 * 1. GET  /shift-assignments/export.xlsx
 * 2. POST /shift-assignments/copy-month/preview
 * 3. POST /shift-assignments/copy-month/confirm
 * 4. POST /shift-assignments/rotating-pattern/preview
 * 5. POST /shift-assignments/rotating-pattern/confirm
 * ============================================================================
 */

import crypto from 'crypto';
import { Router } from 'express';
import {
  dbQuery,
  dbTransaction,
  type DbTransactionContext,
} from '../../database/adapter.ts';
import { loadConfig } from '../../config/env.ts';
import { requireAuth, requireRoles } from '../../middleware/auth.ts';
import { writeAuditLog } from '../audit/service.ts';
import { findClosedPeriodsInDates } from '../periods/lock.ts';
import { buildWorkbookBuffer } from '../../utils/xlsx.ts';
import {
  isValidGregorianYmd,
  loadActiveWorkSchedulePolicies,
  resolveWorkPolicyHierarchy,
  resolverNormalizeYmd,
  type WorkSchedulePolicyRow,
} from './resolver.ts';

export const smartSchedulingRouter = Router();

interface ShiftTemplateRow {
  id: number;
  shift_code: string;
  shift_name: string;
  shift_category: string;
  start_time: string;
  end_time: string;
  grace_minutes: number;
  cutoff_time: string;
  is_cross_midnight: number;
  is_active: number;
}

interface AssignmentRow {
  id: number;
  person_id: string;
  shift_id: number;
  work_date: string;
  snapshot_shift_code: string;
  snapshot_shift_name: string;
  snapshot_start_time: string;
  snapshot_end_time: string;
  snapshot_grace_minutes?: number;
  snapshot_cutoff_time?: string;
  snapshot_is_cross_midnight: number;
  status: string;
}

interface PersonnelBasicRow {
  person_id: string;
  full_name: string;
  department_name: string;
  work_group_name?: string | null;
  personnel_type_code?: string | null;
  personnel_type_name?: string | null;
}

function parseTimeMin(hhmm: string): number {
  const [hStr, mStr] = String(hhmm || '00:00').split(':');
  return Number(hStr || 0) * 60 + Number(mStr || 0);
}

function toUtcDayIdx(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

function addDaysYmd(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
}

function computeInterval(
  workDate: string,
  startTime: string,
  endTime: string,
  isCrossMidnight: number
): { startAbsMin: number; endAbsMin: number; durationMin: number } {
  const dayIdx = toUtcDayIdx(workDate);
  const s = parseTimeMin(startTime);
  const e = parseTimeMin(endTime);
  const cross = Number(isCrossMidnight) === 1 || e <= s;
  const startAbsMin = dayIdx * 1440 + s;
  const endAbsMin = dayIdx * 1440 + e + (cross ? 1440 : 0);
  return { startAbsMin, endAbsMin, durationMin: endAbsMin - startAbsMin };
}

function intervalsOverlap(
  a: { startAbsMin: number; endAbsMin: number },
  b: { startAbsMin: number; endAbsMin: number }
): boolean {
  return Math.max(a.startAbsMin, b.startAbsMin) < Math.min(a.endAbsMin, b.endAbsMin);
}

function daysInMonth(ym: string): number {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function buildMonthDateList(ym: string): string[] {
  const total = daysInMonth(ym);
  const list: string[] = [];
  for (let d = 1; d <= total; d++) {
    list.push(`${ym}-${String(d).padStart(2, '0')}`);
  }
  return list;
}

function buildDateRangeList(startDate: string, endDate: string): string[] {
  const list: string[] = [];
  let cur = startDate;
  let guard = 0;
  while (cur <= endDate && guard < 120) {
    list.push(cur);
    cur = addDaysYmd(cur, 1);
    guard++;
  }
  return list;
}

function mapSourceDateToTargetMonth(params: {
  sourceDate: string;
  targetMonth: string;
  mappingMode: 'DAY_OF_MONTH' | 'WEEKDAY_ALIGNED';
}): string | null {
  const { sourceDate, targetMonth, mappingMode } = params;
  if (mappingMode === 'DAY_OF_MONTH') {
    const dayStr = sourceDate.slice(8, 10);
    const candidate = `${targetMonth}-${dayStr}`;
    return isValidGregorianYmd(candidate) ? candidate : null;
  }

  // WEEKDAY_ALIGNED: วันในสัปดาห์เดียวกัน และลำดับสัปดาห์เดียวกันของเดือน (0..4)
  const [sy, sm, sd] = sourceDate.split('-').map(Number);
  const srcDateObj = new Date(Date.UTC(sy, sm - 1, sd));
  const targetWeekday = srcDateObj.getUTCDay();
  const occurrenceIndex = Math.floor((sd - 1) / 7); // 0 = สัปดาห์ที่ 1, ...

  const totalTargetDays = daysInMonth(targetMonth);
  const [ty, tm] = targetMonth.split('-').map(Number);
  const matches: string[] = [];
  for (let d = 1; d <= totalTargetDays; d++) {
    const dt = new Date(Date.UTC(ty, tm - 1, d));
    if (dt.getUTCDay() === targetWeekday) {
      matches.push(`${targetMonth}-${String(d).padStart(2, '0')}`);
    }
  }
  return matches[occurrenceIndex] || null;
}

async function upsertOverrideInTx(
  tx: DbTransactionContext,
  params: {
    personId: string;
    workDate: string;
    overrideState: 'CUSTOM_ASSIGNED' | 'CLEARED_ALL_SHIFTS';
    reason: string;
    actorUsername: string;
  }
): Promise<void> {
  const existing = await tx.query<{ id: number }>(
    'SELECT id FROM shift_daily_overrides WHERE person_id = ? AND work_date = ? LIMIT 1',
    [params.personId, params.workDate]
  );
  if (existing.length > 0) {
    await tx.execute(
      `UPDATE shift_daily_overrides
       SET override_state = ?, reason = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [params.overrideState, params.reason, params.actorUsername, existing[0].id]
    );
  } else {
    await tx.execute(
      `INSERT INTO shift_daily_overrides (person_id, work_date, override_state, reason, updated_by)
       VALUES (?, ?, ?, ?, ?)`,
      [params.personId, params.workDate, params.overrideState, params.reason, params.actorUsername]
    );
  }
}

class VerifiedAttendanceProtectedError extends Error {
  personId: string;
  workDate: string;
  constructor(personId: string, workDate: string) {
    super(
      `ไม่สามารถยกเลิกหรือแทนที่กะของ ${personId} วันที่ ${workDate} ได้ เนื่องจากผลการลงเวลาได้รับอนุมัติแล้วหรือถูกล็อกงวด`
    );
    this.personId = personId;
    this.workDate = workDate;
  }
}

async function assertAttendanceAllowsShiftMutationInTx(
  tx: DbTransactionContext,
  personId: string,
  workDate: string
): Promise<void> {
  const rows = await tx.query<{ id: number }>(
    `SELECT id
     FROM attendance
     WHERE person_id = ?
       AND work_date = ?
       AND (review_status = 'VERIFIED_APPROVED' OR COALESCE(is_locked_period, 0) = 1)
     LIMIT 1`,
    [personId, workDate]
  );
  if (rows.length > 0) {
    throw new VerifiedAttendanceProtectedError(personId, workDate);
  }
}

function computeCopyMonthPreviewDigest(
  parsed: {
    sourceMonth: string;
    targetMonth: string;
    departmentName: string | null;
    workGroupName: string | null;
    personIds: string[];
    mappingMode: string;
    conflictStrategy: string;
  },
  evaluation: {
    closedTargetMonth: boolean;
    summary: { conflictCount: number; readyCount: number; replaceCount: number };
    items: Array<{
      personId: string;
      targetDate: string | null;
      shiftId: number;
      status: string;
      willReplace: boolean;
    }>;
  }
): string {
  const canonical = {
    sourceMonth: parsed.sourceMonth,
    targetMonth: parsed.targetMonth,
    departmentName: parsed.departmentName,
    workGroupName: parsed.workGroupName,
    personIds: [...parsed.personIds].sort(),
    mappingMode: parsed.mappingMode,
    conflictStrategy: parsed.conflictStrategy,
    closedTargetMonth: evaluation.closedTargetMonth,
    summary: evaluation.summary,
    readyItems: evaluation.items
      .filter((i) => i.status === 'READY')
      .map((i) => `${i.personId}|${i.targetDate || ''}|${i.shiftId}|${i.willReplace ? 1 : 0}`)
      .sort(),
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

function computeRotatingPreviewDigest(
  parsed: {
    personIds: string[];
    startDate: string;
    endDate: string;
    steps: RotatingPatternStep[];
    cycleOffsetDays: number;
    staggerOffsetDaysPerPerson: number;
    conflictStrategy: string;
    clearOffDays: boolean;
  },
  evaluation: {
    closedPeriods: string[];
    summary: { conflictCount: number; shiftCellsReady: number; offCellsCount: number };
    items: RotatingGeneratedCell[];
  }
): string {
  const canonical = {
    personIds: [...parsed.personIds].sort(),
    startDate: parsed.startDate,
    endDate: parsed.endDate,
    steps: parsed.steps,
    cycleOffsetDays: parsed.cycleOffsetDays,
    staggerOffsetDaysPerPerson: parsed.staggerOffsetDaysPerPerson,
    conflictStrategy: parsed.conflictStrategy,
    clearOffDays: parsed.clearOffDays,
    closedPeriods: evaluation.closedPeriods,
    summary: evaluation.summary,
    items: evaluation.items.map(
      (i) => `${i.personId}|${i.workDate}|${i.stepType}|${i.shiftId || ''}|${i.status}`
    ),
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

// ============================================================================
// 1. GET /shift-assignments/export.xlsx — ส่งออกตารางเวรเป็น Excel .xlsx
// ============================================================================
smartSchedulingRouter.get(
  '/shift-assignments/export.xlsx',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const dateFrom = resolverNormalizeYmd(req.query.dateFrom || '2026-11-01');
      const dateTo = resolverNormalizeYmd(req.query.dateTo || '2026-11-30');
      const department = String(req.query.department || '').trim();
      const workGroupName = String(req.query.workGroupName || '').trim();
      const personnelType = String(req.query.personnelType || '').trim();
      const personId = String(req.query.personId || '').trim();
      const status = String(req.query.status || 'ACTIVE').trim().toUpperCase();
      const shiftId = req.query.shiftId ? Number(req.query.shiftId) : 0;

      if (!isValidGregorianYmd(dateFrom) || !isValidGregorianYmd(dateTo)) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'กรุณาระบุช่วงวันที่ dateFrom และ dateTo ที่ถูกต้อง',
          requestId: req.requestId,
        });
        return;
      }

      const conditions = ['sa.work_date >= ?', 'sa.work_date <= ?'];
      const params: unknown[] = [dateFrom, dateTo];
      if (status && status !== 'ALL') {
        conditions.push('sa.status = ?');
        params.push(status);
      }
      if (department) {
        conditions.push('p.department_name = ?');
        params.push(department);
      }
      if (workGroupName) {
        conditions.push('p.work_group_name = ?');
        params.push(workGroupName);
      }
      if (personnelType) {
        conditions.push('p.personnel_type_code = ?');
        params.push(personnelType);
      }
      if (personId) {
        conditions.push('sa.person_id = ?');
        params.push(personId);
      }
      if (shiftId > 0) {
        conditions.push('sa.shift_id = ?');
        params.push(shiftId);
      }

      const [rows, workPolicies] = await Promise.all([
        dbQuery<{
          person_id: string;
          full_name: string;
          department_name: string;
          work_group_name: string | null;
          personnel_type_name: string | null;
          work_date: string;
          snapshot_shift_code: string;
          snapshot_shift_name: string;
          snapshot_start_time: string;
          snapshot_end_time: string;
          snapshot_is_cross_midnight: number;
          status: string;
          assigned_by: string | null;
        }>(
          `SELECT sa.person_id, p.full_name, p.department_name, p.work_group_name,
                  p.personnel_type_name, sa.work_date,
                  sa.snapshot_shift_code, sa.snapshot_shift_name,
                  sa.snapshot_start_time, sa.snapshot_end_time,
                  sa.snapshot_is_cross_midnight, sa.status, sa.assigned_by
           FROM shift_assignments sa
           INNER JOIN personnel p ON p.person_id = sa.person_id
           WHERE ${conditions.join(' AND ')}
           ORDER BY sa.work_date ASC, p.department_name ASC, p.full_name ASC, sa.snapshot_start_time ASC`,
          params
        ),
        loadActiveWorkSchedulePolicies(),
      ]);

      const formattedRows = rows.map((r) => {
        const ymd = resolverNormalizeYmd(r.work_date);
        const policy = resolveWorkPolicyHierarchy({
          personId: String(r.person_id || '').trim(),
          departmentName: r.department_name,
          workDate: ymd,
          policies: workPolicies,
        });
        const modeLabel =
          policy?.schedule_mode === 'SHIFT'
            ? 'ทำงานเป็นกะ (SHIFT)'
            : policy?.schedule_mode === 'FIXED'
              ? 'เวลาราชการ/คงที่ (FIXED)'
              : policy?.schedule_mode === 'LEGACY_UNCONFIRMED'
                ? 'รอตั้งค่านโยบาย'
                : 'กติกาเดิม';
        return [
          String(r.person_id || '').trim(),
          r.full_name,
          r.department_name,
          r.work_group_name || '-',
          ymd,
          r.snapshot_shift_code,
          r.snapshot_shift_name,
          r.snapshot_start_time,
          r.snapshot_end_time,
          Number(r.snapshot_is_cross_midnight) === 1 ? 'ข้ามวัน' : 'วันเดียว',
          modeLabel,
          r.status,
          r.assigned_by || '-',
        ];
      });

      const xlsxBuffer = buildWorkbookBuffer([
        {
          name: 'ตารางเวรบุคลากร',
          title: `รายงานตารางเวรบุคลากร (${dateFrom} ถึง ${dateTo})`,
          subtitle: `ส่งออกโดย ${req.user!.username} | จำนวน ${formattedRows.length} รายการ`,
          headers: [
            'รหัสบุคลากร',
            'ชื่อ-สกุล',
            'หน่วยงาน',
            'กลุ่มงาน',
            'วันที่ปฏิบัติงาน',
            'รหัสกะ',
            'ชื่อกะ',
            'เวลาเริ่ม',
            'เวลาสิ้นสุด',
            'ข้ามคืน',
            'รูปแบบนโยบาย',
            'สถานะ',
            'ผู้มอบหมาย',
          ],
          rows: formattedRows,
        },
      ]);

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'SHIFT_EXPORT_XLSX',
        targetType: 'SHIFT_ASSIGNMENT',
        targetId: `${dateFrom}..${dateTo}`,
        result: 'SUCCESS',
        detail: { rowCount: formattedRows.length, department: department || null },
      });

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="sam_att_shifts_${dateFrom}_${dateTo}.xlsx"`
      );
      res.send(xlsxBuffer);
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// 2. Copy Month Schedule Preview & Confirm
// ============================================================================

export interface CopyMonthPreviewItem {
  personId: string;
  fullName: string;
  departmentName: string;
  sourceDate: string;
  targetDate: string | null;
  shiftId: number;
  shiftCode: string;
  shiftName: string;
  startTime: string;
  endTime: string;
  isCrossMidnight: number;
  status: 'READY' | 'CONFLICT_DUPLICATE' | 'CONFLICT_OVERLAP' | 'SKIPPED_INVALID_DAY' | 'PERIOD_CLOSED';
  willReplace: boolean;
  reason: string | null;
}

export async function evaluateCopyMonthSchedule(
  queryRunner: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>,
  options: {
    sourceMonth: string;
    targetMonth: string;
    departmentName?: string | null;
    workGroupName?: string | null;
    personIds?: string[];
    mappingMode: 'DAY_OF_MONTH' | 'WEEKDAY_ALIGNED';
    conflictStrategy: 'SKIP_CONFLICTS' | 'REPLACE_EXISTING';
  }
): Promise<{
  items: CopyMonthPreviewItem[];
  closedTargetMonth: boolean;
  summary: {
    sourceAssignmentCount: number;
    readyCount: number;
    replaceCount: number;
    conflictCount: number;
    skippedInvalidDayCount: number;
    affectedPersonnelCount: number;
  };
}> {
  const srcStart = `${options.sourceMonth}-01`;
  const srcEnd = `${options.sourceMonth}-${String(daysInMonth(options.sourceMonth)).padStart(2, '0')}`;
  const tgtDates = buildMonthDateList(options.targetMonth);
  const tgtStart = tgtDates[0];
  const tgtEnd = tgtDates[tgtDates.length - 1];

  const conditions = ['sa.work_date >= ?', 'sa.work_date <= ?', "sa.status = 'ACTIVE'", 'p.is_active = 1'];
  const params: unknown[] = [srcStart, srcEnd];

  if (options.departmentName) {
    conditions.push('p.department_name = ?');
    params.push(options.departmentName);
  }
  if (options.workGroupName) {
    conditions.push('p.work_group_name = ?');
    params.push(options.workGroupName);
  }
  if (options.personIds && options.personIds.length > 0) {
    conditions.push(`sa.person_id IN (${options.personIds.map(() => '?').join(', ')})`);
    params.push(...options.personIds);
  }

  const sourceAssignments = await queryRunner<
    AssignmentRow & { full_name: string; department_name: string }
  >(
    `SELECT sa.*, p.full_name, p.department_name
     FROM shift_assignments sa
     INNER JOIN personnel p ON p.person_id = sa.person_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY sa.work_date ASC, sa.person_id ASC, sa.snapshot_start_time ASC`,
    params
  );

  const closedPeriodsList = await findClosedPeriodsInDates(tgtDates);
  const closedMap = new Set(closedPeriodsList);
  const closedTargetMonth = closedMap.has(options.targetMonth);

  const targetPersonIds = Array.from(
    new Set(sourceAssignments.map((s) => String(s.person_id || '').trim()))
  );

  const existingByPerson = new Map<string, AssignmentRow[]>();
  if (targetPersonIds.length > 0) {
    const extStart = addDaysYmd(tgtStart, -1);
    const extEnd = addDaysYmd(tgtEnd, 1);
    const pPlaceholders = targetPersonIds.map(() => '?').join(', ');
    const dbExisting = await queryRunner<AssignmentRow>(
      `SELECT * FROM shift_assignments
       WHERE person_id IN (${pPlaceholders})
         AND work_date >= ?
         AND work_date <= ?
         AND status = 'ACTIVE'`,
      [...targetPersonIds, extStart, extEnd]
    );
    for (const row of dbExisting) {
      const pid = String(row.person_id || '').trim();
      const arr = existingByPerson.get(pid) || [];
      arr.push({ ...row, person_id: pid, work_date: resolverNormalizeYmd(row.work_date) });
      existingByPerson.set(pid, arr);
    }
  }

  // Track accepted intervals in target month to avoid self-overlap
  const acceptedByPerson = new Map<
    string,
    Array<{ targetDate: string; shiftId: number; startAbsMin: number; endAbsMin: number; shiftName: string }>
  >();

  const items: CopyMonthPreviewItem[] = [];
  let readyCount = 0;
  let replaceCount = 0;
  let conflictCount = 0;
  let skippedInvalidDayCount = 0;
  const affectedSet = new Set<string>();

  for (const src of sourceAssignments) {
    const pid = String(src.person_id || '').trim();
    const sourceDate = resolverNormalizeYmd(src.work_date);
    const targetDate = mapSourceDateToTargetMonth({
      sourceDate,
      targetMonth: options.targetMonth,
      mappingMode: options.mappingMode,
    });

    if (!targetDate) {
      skippedInvalidDayCount++;
      items.push({
        personId: pid,
        fullName: src.full_name,
        departmentName: src.department_name,
        sourceDate,
        targetDate: null,
        shiftId: Number(src.shift_id),
        shiftCode: src.snapshot_shift_code,
        shiftName: src.snapshot_shift_name,
        startTime: src.snapshot_start_time,
        endTime: src.snapshot_end_time,
        isCrossMidnight: Number(src.snapshot_is_cross_midnight),
        status: 'SKIPPED_INVALID_DAY',
        willReplace: false,
        reason: `ไม่มีวันที่ตรงกันในเดือน ${options.targetMonth} (ข้ามวันที่ ${sourceDate})`,
      });
      continue;
    }

    if (closedTargetMonth) {
      conflictCount++;
      items.push({
        personId: pid,
        fullName: src.full_name,
        departmentName: src.department_name,
        sourceDate,
        targetDate,
        shiftId: Number(src.shift_id),
        shiftCode: src.snapshot_shift_code,
        shiftName: src.snapshot_shift_name,
        startTime: src.snapshot_start_time,
        endTime: src.snapshot_end_time,
        isCrossMidnight: Number(src.snapshot_is_cross_midnight),
        status: 'PERIOD_CLOSED',
        willReplace: false,
        reason: `เดือนปลายทาง ${options.targetMonth} ปิดรอบบัญชีแล้ว`,
      });
      continue;
    }

    const candIv = computeInterval(
      targetDate,
      src.snapshot_start_time,
      src.snapshot_end_time,
      Number(src.snapshot_is_cross_midnight)
    );

    const accList = acceptedByPerson.get(pid) || [];
    const selfDupOrOverlap = accList.find(
      (a) =>
        (a.targetDate === targetDate && a.shiftId === Number(src.shift_id)) ||
        intervalsOverlap(candIv, a)
    );
    if (selfDupOrOverlap) {
      conflictCount++;
      items.push({
        personId: pid,
        fullName: src.full_name,
        departmentName: src.department_name,
        sourceDate,
        targetDate,
        shiftId: Number(src.shift_id),
        shiftCode: src.snapshot_shift_code,
        shiftName: src.snapshot_shift_name,
        startTime: src.snapshot_start_time,
        endTime: src.snapshot_end_time,
        isCrossMidnight: Number(src.snapshot_is_cross_midnight),
        status: 'CONFLICT_OVERLAP',
        willReplace: false,
        reason: `เวลาทับซ้อนกับกะอื่นที่คัดลอกมา (${selfDupOrOverlap.shiftName})`,
      });
      continue;
    }

    const dbList = (existingByPerson.get(pid) || []).filter((ex) =>
      options.conflictStrategy === 'REPLACE_EXISTING' ? ex.work_date !== targetDate : true
    );
    const sameDayExisting = dbList.filter((ex) => ex.work_date === targetDate);
    const dbDup = sameDayExisting.find((ex) => Number(ex.shift_id) === Number(src.shift_id));
    if (dbDup) {
      conflictCount++;
      items.push({
        personId: pid,
        fullName: src.full_name,
        departmentName: src.department_name,
        sourceDate,
        targetDate,
        shiftId: Number(src.shift_id),
        shiftCode: src.snapshot_shift_code,
        shiftName: src.snapshot_shift_name,
        startTime: src.snapshot_start_time,
        endTime: src.snapshot_end_time,
        isCrossMidnight: Number(src.snapshot_is_cross_midnight),
        status: 'CONFLICT_DUPLICATE',
        willReplace: false,
        reason: `มีกะ ${dbDup.snapshot_shift_name} อยู่แล้วในวันที่ ${targetDate}`,
      });
      continue;
    }

    const dbOverlap = dbList.find((ex) =>
      intervalsOverlap(
        candIv,
        computeInterval(
          ex.work_date,
          ex.snapshot_start_time,
          ex.snapshot_end_time,
          Number(ex.snapshot_is_cross_midnight)
        )
      )
    );
    if (dbOverlap) {
      conflictCount++;
      items.push({
        personId: pid,
        fullName: src.full_name,
        departmentName: src.department_name,
        sourceDate,
        targetDate,
        shiftId: Number(src.shift_id),
        shiftCode: src.snapshot_shift_code,
        shiftName: src.snapshot_shift_name,
        startTime: src.snapshot_start_time,
        endTime: src.snapshot_end_time,
        isCrossMidnight: Number(src.snapshot_is_cross_midnight),
        status: 'CONFLICT_OVERLAP',
        willReplace: false,
        reason: `เวลาทับซ้อนกับเวรเดิมวันที่ ${dbOverlap.work_date} (${dbOverlap.snapshot_shift_name})`,
      });
      continue;
    }

    const hasExistingSameDateForReplace =
      options.conflictStrategy === 'REPLACE_EXISTING' &&
      (existingByPerson.get(pid) || []).some((ex) => ex.work_date === targetDate);

    accList.push({
      targetDate,
      shiftId: Number(src.shift_id),
      startAbsMin: candIv.startAbsMin,
      endAbsMin: candIv.endAbsMin,
      shiftName: src.snapshot_shift_name,
    });
    acceptedByPerson.set(pid, accList);

    readyCount++;
    if (hasExistingSameDateForReplace) replaceCount++;
    affectedSet.add(pid);

    items.push({
      personId: pid,
      fullName: src.full_name,
      departmentName: src.department_name,
      sourceDate,
      targetDate,
      shiftId: Number(src.shift_id),
      shiftCode: src.snapshot_shift_code,
      shiftName: src.snapshot_shift_name,
      startTime: src.snapshot_start_time,
      endTime: src.snapshot_end_time,
      isCrossMidnight: Number(src.snapshot_is_cross_midnight),
      status: 'READY',
      willReplace: hasExistingSameDateForReplace,
      reason: hasExistingSameDateForReplace ? 'แทนที่เวรเดิมในวันที่เป้าหมาย' : null,
    });
  }

  return {
    items,
    closedTargetMonth,
    summary: {
      sourceAssignmentCount: sourceAssignments.length,
      readyCount,
      replaceCount,
      conflictCount,
      skippedInvalidDayCount,
      affectedPersonnelCount: affectedSet.size,
    },
  };
}

function validateCopyMonthPayload(body: Record<string, unknown>): {
  error?: string;
  sourceMonth: string;
  targetMonth: string;
  departmentName: string | null;
  workGroupName: string | null;
  personIds: string[];
  mappingMode: 'DAY_OF_MONTH' | 'WEEKDAY_ALIGNED';
  conflictStrategy: 'SKIP_CONFLICTS' | 'REPLACE_EXISTING';
} {
  const sourceMonth = String(body?.sourceMonth || '').trim();
  const targetMonth = String(body?.targetMonth || '').trim();
  const departmentName = body?.departmentName ? String(body.departmentName).trim() : null;
  const workGroupName = body?.workGroupName ? String(body.workGroupName).trim() : null;
  const personIds = Array.isArray(body?.personIds)
    ? body.personIds.map((x) => String(x || '').trim()).filter(Boolean)
    : [];
  const mappingMode =
    String(body?.mappingMode || 'DAY_OF_MONTH').trim().toUpperCase() === 'WEEKDAY_ALIGNED'
      ? 'WEEKDAY_ALIGNED'
      : 'DAY_OF_MONTH';
  const conflictStrategy =
    String(body?.conflictStrategy || 'SKIP_CONFLICTS').trim().toUpperCase() === 'REPLACE_EXISTING'
      ? 'REPLACE_EXISTING'
      : 'SKIP_CONFLICTS';

  const base = {
    sourceMonth,
    targetMonth,
    departmentName,
    workGroupName,
    personIds,
    mappingMode: mappingMode as 'DAY_OF_MONTH' | 'WEEKDAY_ALIGNED',
    conflictStrategy: conflictStrategy as 'SKIP_CONFLICTS' | 'REPLACE_EXISTING',
  };

  if (!/^\d{4}-\d{2}$/.test(sourceMonth) || !/^\d{4}-\d{2}$/.test(targetMonth)) {
    return { ...base, error: 'กรุณาระบุเดือนต้นทางและเดือนปลายทางในรูปแบบ YYYY-MM' };
  }
  if (!isValidGregorianYmd(`${sourceMonth}-01`) || !isValidGregorianYmd(`${targetMonth}-01`)) {
    return { ...base, error: 'เดือนต้นทางหรือเดือนปลายทางไม่ถูกต้องตามปฏิทิน' };
  }
  if (sourceMonth === targetMonth) {
    return { ...base, error: 'เดือนปลายทางต้องไม่ซ้ำกับเดือนต้นทาง' };
  }
  return base;
}

smartSchedulingRouter.post(
  '/shift-assignments/copy-month/preview',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const parsed = validateCopyMonthPayload((req.body || {}) as Record<string, unknown>);
      if (parsed.error) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error, requestId: req.requestId });
        return;
      }
      const evaluation = await evaluateCopyMonthSchedule(dbQuery, parsed);
      const previewDigest = computeCopyMonthPreviewDigest(parsed, evaluation);
      res.json({
        status: 'OK',
        sourceMonth: parsed.sourceMonth,
        targetMonth: parsed.targetMonth,
        mappingMode: parsed.mappingMode,
        conflictStrategy: parsed.conflictStrategy,
        closedTargetMonth: evaluation.closedTargetMonth,
        previewDigest,
        summary: evaluation.summary,
        items: evaluation.items.slice(0, 500),
        totalItemsCount: evaluation.items.length,
        note: 'ระบบคัดลอกเฉพาะตารางเวร (shift_assignments) เท่านั้น ไม่คัดลอกเวลาสแกน ผลการประมวลผล การอนุมัติ หรือสถานะปิดงวด',
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

smartSchedulingRouter.post(
  '/shift-assignments/copy-month/confirm',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const parsed = validateCopyMonthPayload((req.body || {}) as Record<string, unknown>);
      if (parsed.error) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error, requestId: req.requestId });
        return;
      }
      const reason = String(
        req.body?.reason || `คัดลอกตารางเวรจากเดือน ${parsed.sourceMonth} ไปยัง ${parsed.targetMonth}`
      ).trim();

      const tgtDates = buildMonthDateList(parsed.targetMonth);
      const closedPeriodsList = await findClosedPeriodsInDates(tgtDates);
      const closedMap = new Set(closedPeriodsList);
      if (closedMap.has(parsed.targetMonth)) {
        res.status(409).json({
          error: 'PERIOD_CLOSED',
          message: `ไม่สามารถคัดลอกตารางเวรเข้าเดือน ${parsed.targetMonth} ได้เนื่องจากปิดรอบบัญชีเวลาแล้ว`,
          periodYm: parsed.targetMonth,
          requestId: req.requestId,
        });
        return;
      }

      const expectedPreviewDigest =
        typeof req.body?.previewDigest === 'string' && req.body.previewDigest.trim()
          ? req.body.previewDigest.trim()
          : null;

      let txOutcome: {
        closed: boolean;
        stalePreview?: boolean;
        insertedCount: number;
        replacedDatesCount: number;
        summary: Awaited<ReturnType<typeof evaluateCopyMonthSchedule>>['summary'];
      };
      try {
        txOutcome = await dbTransaction(async (tx: DbTransactionContext) => {
          const evalResult = await evaluateCopyMonthSchedule(tx.query, parsed);
          if (evalResult.closedTargetMonth) {
            return { closed: true, insertedCount: 0, replacedDatesCount: 0, summary: evalResult.summary };
          }
          if (expectedPreviewDigest) {
            const currentDigest = computeCopyMonthPreviewDigest(parsed, evalResult);
            if (currentDigest !== expectedPreviewDigest) {
              return {
                closed: false,
                stalePreview: true,
                insertedCount: 0,
                replacedDatesCount: 0,
                summary: evalResult.summary,
              };
            }
          }

          const readyItems = evalResult.items.filter((i) => i.status === 'READY' && i.targetDate);
          if (readyItems.length === 0) {
            return { closed: false, insertedCount: 0, replacedDatesCount: 0, summary: evalResult.summary };
          }

          const tplIds = Array.from(new Set(readyItems.map((i) => i.shiftId)));
          const tplRows = await tx.query<ShiftTemplateRow>(
            `SELECT * FROM shifts WHERE id IN (${tplIds.map(() => '?').join(', ')})`,
            tplIds
          );
          const tplById = new Map(tplRows.map((t) => [Number(t.id), t]));

          let replacedDatesCount = 0;
          if (parsed.conflictStrategy === 'REPLACE_EXISTING') {
            const seenReplaceKeys = new Set<string>();
            for (const item of readyItems) {
              const key = `${item.personId}|${item.targetDate}`;
              if (seenReplaceKeys.has(key)) continue;
              seenReplaceKeys.add(key);

              const existingRows = await tx.query<AssignmentRow>(
                "SELECT * FROM shift_assignments WHERE person_id = ? AND work_date = ? AND status = 'ACTIVE'",
                [item.personId, item.targetDate]
              );
              if (existingRows.length > 0) {
                await assertAttendanceAllowsShiftMutationInTx(tx, item.personId, item.targetDate!);
              }
              for (const ex of existingRows) {
                await tx.execute(
                  "UPDATE shift_assignments SET status = 'CANCELLED', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                  [ex.id]
                );
                await tx.execute(
                  `INSERT INTO shift_cancellation_logs (
                    shift_assignment_id, person_id, work_date, shift_code, cancel_reason, cancelled_by
                  ) VALUES (?, ?, ?, ?, ?, ?)`,
                  [ex.id, item.personId, item.targetDate, ex.snapshot_shift_code, reason, req.user!.username]
                );
                replacedDatesCount++;
              }
            }
          }

          let insertedCount = 0;
          const overrideSeen = new Set<string>();
          for (const item of readyItems) {
            const tpl = tplById.get(item.shiftId);
            await tx.execute(
              `INSERT INTO shift_assignments (
                person_id, shift_id, work_date, snapshot_shift_code, snapshot_shift_name,
                snapshot_start_time, snapshot_end_time, snapshot_grace_minutes, snapshot_cutoff_time,
                snapshot_is_cross_midnight, status, assigned_by
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?)`,
              [
                item.personId,
                item.shiftId,
                item.targetDate,
                tpl?.shift_code || item.shiftCode,
                tpl?.shift_name || item.shiftName,
                tpl?.start_time || item.startTime,
                tpl?.end_time || item.endTime,
                Number(tpl?.grace_minutes ?? 15),
                tpl?.cutoff_time || '11:00',
                tpl ? Number(tpl.is_cross_midnight) : item.isCrossMidnight,
                req.user!.username,
              ]
            );
            insertedCount++;

            const ovKey = `${item.personId}|${item.targetDate}`;
            if (!overrideSeen.has(ovKey)) {
              overrideSeen.add(ovKey);
              await upsertOverrideInTx(tx, {
                personId: item.personId,
                workDate: item.targetDate!,
                overrideState: 'CUSTOM_ASSIGNED',
                reason,
                actorUsername: req.user!.username,
              });
            }
          }

          return {
            closed: false,
            insertedCount,
            replacedDatesCount,
            summary: evalResult.summary,
          };
        });
      } catch (err) {
        if (err instanceof VerifiedAttendanceProtectedError) {
          res.status(409).json({
            error: 'VERIFIED_ATTENDANCE_PROTECTED',
            message: err.message,
            personId: err.personId,
            workDate: err.workDate,
            requestId: req.requestId,
          });
          return;
        }
        throw err;
      }

      if (txOutcome.closed) {
        res.status(409).json({
          error: 'PERIOD_CLOSED',
          message: `เดือนปลายทาง ${parsed.targetMonth} ปิดรอบบัญชีเวลาแล้ว`,
          requestId: req.requestId,
        });
        return;
      }
      if (txOutcome.stalePreview) {
        res.status(409).json({
          error: 'STALE_PREVIEW',
          message: 'ข้อมูลตารางเวรมีการเปลี่ยนแปลงหลังจากพรีวิว กรุณาพรีวิวใหม่อีกครั้ง',
          requestId: req.requestId,
        });
        return;
      }

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'SHIFT_COPY_MONTH_CONFIRMED',
        targetType: 'SHIFT_ASSIGNMENT_BATCH',
        targetId: `${parsed.sourceMonth}->${parsed.targetMonth}`,
        result: 'SUCCESS',
        detail: {
          ...parsed,
          insertedCount: txOutcome.insertedCount,
          replacedDatesCount: txOutcome.replacedDatesCount,
          summary: txOutcome.summary,
          reason,
        },
      });

      res.json({
        status: 'COPIED',
        message: `คัดลอกตารางเวรจาก ${parsed.sourceMonth} ไป ${parsed.targetMonth} สำเร็จ (${txOutcome.insertedCount} กะ)`,
        insertedCount: txOutcome.insertedCount,
        replacedDatesCount: txOutcome.replacedDatesCount,
        summary: txOutcome.summary,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// 3. Rotating Shift Pattern Builder Preview & Confirm
// ============================================================================

export interface RotatingPatternStep {
  type: 'SHIFT' | 'OFF';
  shiftId?: number | null;
  days: number;
}

export interface RotatingGeneratedCell {
  personId: string;
  fullName: string;
  departmentName: string;
  workDate: string;
  stepType: 'SHIFT' | 'OFF';
  shiftId: number | null;
  shiftCode: string | null;
  shiftName: string | null;
  startTime: string | null;
  endTime: string | null;
  isCrossMidnight: number;
  status: 'READY' | 'CONFLICT_DUPLICATE' | 'CONFLICT_OVERLAP' | 'PERIOD_CLOSED';
  reason: string | null;
}

export interface RotatingAdvisoryWarning {
  personId: string;
  fullName: string;
  workDate: string;
  warningType: 'LOW_REST_GAP' | 'WEEKLY_HOURS_HIGH';
  message: string;
}

export async function evaluateRotatingPatternSchedule(
  queryRunner: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>,
  options: {
    personIds: string[];
    startDate: string;
    endDate: string;
    steps: RotatingPatternStep[];
    cycleOffsetDays: number;
    staggerOffsetDaysPerPerson: number;
    conflictStrategy: 'SKIP_CONFLICTS' | 'REPLACE_EXISTING';
    clearOffDays: boolean;
  }
): Promise<{
  error?: string;
  items: RotatingGeneratedCell[];
  advisoryWarnings: RotatingAdvisoryWarning[];
  closedPeriods: string[];
  summary: {
    totalDates: number;
    personnelCount: number;
    shiftCellsReady: number;
    offCellsCount: number;
    conflictCount: number;
    advisoryWarningCount: number;
  };
}> {
  const dateList = buildDateRangeList(options.startDate, options.endDate);
  const closedPeriods = await findClosedPeriodsInDates(dateList);
  const closedMap = new Set(closedPeriods);

  // Expand pattern steps into flat day array
  const expandedCycle: Array<{ type: 'SHIFT' | 'OFF'; shiftId: number | null }> = [];
  for (const step of options.steps) {
    for (let k = 0; k < step.days; k++) {
      expandedCycle.push({
        type: step.type,
        shiftId: step.type === 'SHIFT' ? Number(step.shiftId) : null,
      });
    }
  }

  const shiftIds = Array.from(
    new Set(
      expandedCycle
        .filter((e) => e.type === 'SHIFT' && e.shiftId)
        .map((e) => Number(e.shiftId))
    )
  );
  const templates =
    shiftIds.length > 0
      ? await queryRunner<ShiftTemplateRow>(
          `SELECT * FROM shifts WHERE id IN (${shiftIds.map(() => '?').join(', ')}) AND is_active = 1`,
          shiftIds
        )
      : [];
  const tplById = new Map(templates.map((t) => [Number(t.id), t]));
  const missingShiftId = shiftIds.find((id) => !tplById.has(id));
  if (missingShiftId !== undefined) {
    return {
      error: `ไม่พบแม่แบบกะทำงานรหัสอ้างอิง #${missingShiftId} หรือแม่แบบกะถูกปิดใช้งาน`,
      items: [],
      advisoryWarnings: [],
      closedPeriods,
      summary: {
        totalDates: dateList.length,
        personnelCount: 0,
        shiftCellsReady: 0,
        offCellsCount: 0,
        conflictCount: 0,
        advisoryWarningCount: 0,
      },
    };
  }

  const pPlaceholders = options.personIds.map(() => '?').join(', ');
  const personnelRows = await queryRunner<PersonnelBasicRow>(
    `SELECT person_id, full_name, department_name
     FROM personnel
     WHERE person_id IN (${pPlaceholders}) AND is_active = 1`,
    options.personIds
  );
  const personById = new Map(personnelRows.map((p) => [String(p.person_id).trim(), p]));

  const extStart = addDaysYmd(options.startDate, -1);
  const extEnd = addDaysYmd(options.endDate, 1);
  const existingDbRows = await queryRunner<AssignmentRow>(
    `SELECT * FROM shift_assignments
     WHERE person_id IN (${pPlaceholders})
       AND work_date >= ?
       AND work_date <= ?
       AND status = 'ACTIVE'`,
    [...options.personIds, extStart, extEnd]
  );
  const existingByPerson = new Map<string, AssignmentRow[]>();
  for (const r of existingDbRows) {
    const pid = String(r.person_id || '').trim();
    const list = existingByPerson.get(pid) || [];
    list.push({ ...r, person_id: pid, work_date: resolverNormalizeYmd(r.work_date) });
    existingByPerson.set(pid, list);
  }

  const items: RotatingGeneratedCell[] = [];
  const advisoryWarnings: RotatingAdvisoryWarning[] = [];
  let shiftCellsReady = 0;
  let offCellsCount = 0;
  let conflictCount = 0;

  const targetDateSet = new Set(dateList);

  for (let pIdx = 0; pIdx < options.personIds.length; pIdx++) {
    const pid = options.personIds[pIdx];
    const person = personById.get(pid);
    if (!person) continue;

    const personAcceptedIntervals: Array<{
      workDate: string;
      startAbsMin: number;
      endAbsMin: number;
      durationMin: number;
      shiftName: string;
    }> = [];

    const personDbList = existingByPerson.get(pid) || [];

    for (let dIdx = 0; dIdx < dateList.length; dIdx++) {
      const workDate = dateList[dIdx];
      const periodYm = workDate.slice(0, 7);
      const cyclePos =
        (dIdx + options.cycleOffsetDays + pIdx * options.staggerOffsetDaysPerPerson) %
        expandedCycle.length;
      const stepSlot = expandedCycle[cyclePos];

      if (stepSlot.type === 'OFF') {
        offCellsCount++;
        items.push({
          personId: pid,
          fullName: person.full_name,
          departmentName: person.department_name,
          workDate,
          stepType: 'OFF',
          shiftId: null,
          shiftCode: 'OFF',
          shiftName: 'วันหยุดตามรอบเวร',
          startTime: null,
          endTime: null,
          isCrossMidnight: 0,
          status: closedMap.has(periodYm) ? 'PERIOD_CLOSED' : 'READY',
          reason: closedMap.has(periodYm) ? `เดือน ${periodYm} ปิดรอบแล้ว` : null,
        });
        if (closedMap.has(periodYm)) conflictCount++;
        continue;
      }

      const tpl = tplById.get(Number(stepSlot.shiftId))!;
      const candIv = computeInterval(
        workDate,
        tpl.start_time,
        tpl.end_time,
        Number(tpl.is_cross_midnight)
      );

      if (closedMap.has(periodYm)) {
        conflictCount++;
        items.push({
          personId: pid,
          fullName: person.full_name,
          departmentName: person.department_name,
          workDate,
          stepType: 'SHIFT',
          shiftId: Number(tpl.id),
          shiftCode: tpl.shift_code,
          shiftName: tpl.shift_name,
          startTime: tpl.start_time,
          endTime: tpl.end_time,
          isCrossMidnight: Number(tpl.is_cross_midnight),
          status: 'PERIOD_CLOSED',
          reason: `ไม่สามารถจัดเวรในงวดเดือน ${periodYm} ที่ปิดรอบแล้ว`,
        });
        continue;
      }

      // Check self overlap against previously accepted intervals in this rotation (cross-midnight D vs D+1!)
      const selfOverlap = personAcceptedIntervals.find((acc) => intervalsOverlap(candIv, acc));
      if (selfOverlap) {
        conflictCount++;
        items.push({
          personId: pid,
          fullName: person.full_name,
          departmentName: person.department_name,
          workDate,
          stepType: 'SHIFT',
          shiftId: Number(tpl.id),
          shiftCode: tpl.shift_code,
          shiftName: tpl.shift_name,
          startTime: tpl.start_time,
          endTime: tpl.end_time,
          isCrossMidnight: Number(tpl.is_cross_midnight),
          status: 'CONFLICT_OVERLAP',
          reason: `เวลาทับซ้อนกับกะข้ามคืนก่อนหน้า (${selfOverlap.workDate} ${selfOverlap.shiftName})`,
        });
        continue;
      }

      // Check against DB assignments
      const dbRelevant = personDbList.filter((ex) => {
        if (options.conflictStrategy === 'REPLACE_EXISTING' && targetDateSet.has(ex.work_date)) {
          return false;
        }
        return true;
      });
      const dbDup = dbRelevant.find(
        (ex) => ex.work_date === workDate && Number(ex.shift_id) === Number(tpl.id)
      );
      if (dbDup) {
        conflictCount++;
        items.push({
          personId: pid,
          fullName: person.full_name,
          departmentName: person.department_name,
          workDate,
          stepType: 'SHIFT',
          shiftId: Number(tpl.id),
          shiftCode: tpl.shift_code,
          shiftName: tpl.shift_name,
          startTime: tpl.start_time,
          endTime: tpl.end_time,
          isCrossMidnight: Number(tpl.is_cross_midnight),
          status: 'CONFLICT_DUPLICATE',
          reason: `มีเวร ${dbDup.snapshot_shift_name} อยู่แล้วในระบบ`,
        });
        continue;
      }

      const dbOverlap = dbRelevant.find((ex) =>
        intervalsOverlap(
          candIv,
          computeInterval(
            ex.work_date,
            ex.snapshot_start_time,
            ex.snapshot_end_time,
            Number(ex.snapshot_is_cross_midnight)
          )
        )
      );
      if (dbOverlap) {
        conflictCount++;
        items.push({
          personId: pid,
          fullName: person.full_name,
          departmentName: person.department_name,
          workDate,
          stepType: 'SHIFT',
          shiftId: Number(tpl.id),
          shiftCode: tpl.shift_code,
          shiftName: tpl.shift_name,
          startTime: tpl.start_time,
          endTime: tpl.end_time,
          isCrossMidnight: Number(tpl.is_cross_midnight),
          status: 'CONFLICT_OVERLAP',
          reason: `เวลาทับซ้อนกับเวรในระบบวันที่ ${dbOverlap.work_date} (${dbOverlap.snapshot_shift_name})`,
        });
        continue;
      }

      // Check advisory rest gap < 11 hours (660 mins) from previous shift
      const prevShift =
        personAcceptedIntervals.length > 0
          ? personAcceptedIntervals[personAcceptedIntervals.length - 1]
          : null;
      if (prevShift) {
        const restMinutes = candIv.startAbsMin - prevShift.endAbsMin;
        if (restMinutes >= 0 && restMinutes < 660) {
          advisoryWarnings.push({
            personId: pid,
            fullName: person.full_name,
            workDate,
            warningType: 'LOW_REST_GAP',
            message: `คำแนะนำ: ระยะพักระหว่างกะ ${prevShift.shiftName} (${prevShift.workDate}) ถึง ${tpl.shift_name} (${workDate}) มี ${Math.round(
              (restMinutes / 60) * 10
            ) / 10} ชั่วโมง (น้อยกว่า 11 ชม.)`,
          });
        }
      }

      personAcceptedIntervals.push({
        workDate,
        startAbsMin: candIv.startAbsMin,
        endAbsMin: candIv.endAbsMin,
        durationMin: candIv.durationMin,
        shiftName: tpl.shift_name,
      });

      shiftCellsReady++;
      items.push({
        personId: pid,
        fullName: person.full_name,
        departmentName: person.department_name,
        workDate,
        stepType: 'SHIFT',
        shiftId: Number(tpl.id),
        shiftCode: tpl.shift_code,
        shiftName: tpl.shift_name,
        startTime: tpl.start_time,
        endTime: tpl.end_time,
        isCrossMidnight: Number(tpl.is_cross_midnight),
        status: 'READY',
        reason: null,
      });
    }

    // Advisory weekly hours > 48h check
    for (let i = 0; i < dateList.length; i += 7) {
      const weekDates = new Set(dateList.slice(i, i + 7));
      const weekMins = personAcceptedIntervals
        .filter((x) => weekDates.has(x.workDate))
        .reduce((acc, x) => acc + x.durationMin, 0);
      if (weekMins > 48 * 60) {
        advisoryWarnings.push({
          personId: pid,
          fullName: person.full_name,
          workDate: dateList[i],
          warningType: 'WEEKLY_HOURS_HIGH',
          message: `คำแนะนำ: ชั่วโมงเวรสะสมช่วงวันที่ ${dateList[i]} สูงถึง ${Math.round(
            (weekMins / 60) * 10
          ) / 10} ชั่วโมง/สัปดาห์`,
        });
      }
    }
  }

  return {
    items,
    advisoryWarnings,
    closedPeriods,
    summary: {
      totalDates: dateList.length,
      personnelCount: personById.size,
      shiftCellsReady,
      offCellsCount,
      conflictCount,
      advisoryWarningCount: advisoryWarnings.length,
    },
  };
}

async function resolveRotatingPayload(body: Record<string, unknown>): Promise<{
  error?: string;
  personIds: string[];
  startDate: string;
  endDate: string;
  steps: RotatingPatternStep[];
  cycleOffsetDays: number;
  staggerOffsetDaysPerPerson: number;
  conflictStrategy: 'SKIP_CONFLICTS' | 'REPLACE_EXISTING';
  clearOffDays: boolean;
}> {
  let personIds = Array.isArray(body?.personIds)
    ? body.personIds.map((x) => String(x || '').trim()).filter(Boolean)
    : [];
  const departmentName = body?.departmentName ? String(body.departmentName).trim() : null;
  if (personIds.length === 0 && departmentName) {
    const deptRows = await dbQuery<{ person_id: string }>(
      'SELECT person_id FROM personnel WHERE department_name = ? AND is_active = 1 ORDER BY person_id ASC',
      [departmentName]
    );
    personIds = deptRows.map((r) => String(r.person_id).trim());
  }

  const startDate = resolverNormalizeYmd(body?.startDate);
  const endDate = resolverNormalizeYmd(body?.endDate);
  const rawSteps = Array.isArray(body?.steps) ? body.steps : [];
  const cycleOffsetDays = Math.max(0, Math.floor(Number(body?.cycleOffsetDays ?? 0)));
  const staggerOffsetDaysPerPerson = Math.max(
    0,
    Math.floor(Number(body?.staggerOffsetDaysPerPerson ?? 0))
  );
  const conflictStrategy =
    String(body?.conflictStrategy || 'SKIP_CONFLICTS').trim().toUpperCase() === 'REPLACE_EXISTING'
      ? 'REPLACE_EXISTING'
      : 'SKIP_CONFLICTS';
  const clearOffDays = Boolean(body?.clearOffDays);

  const steps: RotatingPatternStep[] = [];
  for (const s of rawSteps) {
    const stType = String((s as Record<string, unknown>)?.type || 'SHIFT').trim().toUpperCase();
    const days = Math.floor(Number((s as Record<string, unknown>)?.days ?? 1));
    const shiftIdRaw = (s as Record<string, unknown>)?.shiftId;
    const shiftId =
      shiftIdRaw !== undefined && shiftIdRaw !== null && shiftIdRaw !== '' ? Number(shiftIdRaw) : null;
    if ((stType !== 'SHIFT' && stType !== 'OFF') || !Number.isInteger(days) || days < 1 || days > 31) {
      return {
        error: 'รูปแบบขั้นตอนเวรหมุนเวียน (steps) ไม่ถูกต้อง: จำนวนวันต่อช่วงต้องอยู่ระหว่าง 1–31 วัน',
        personIds,
        startDate,
        endDate,
        steps: [],
        cycleOffsetDays,
        staggerOffsetDaysPerPerson,
        conflictStrategy,
        clearOffDays,
      };
    }
    if (stType === 'SHIFT' && (!shiftId || !Number.isInteger(shiftId) || shiftId <= 0)) {
      return {
        error: 'ขั้นตอนที่เป็นเวรปฏิบัติงาน (SHIFT) ต้องระบุ shiftId ที่ถูกต้อง',
        personIds,
        startDate,
        endDate,
        steps: [],
        cycleOffsetDays,
        staggerOffsetDaysPerPerson,
        conflictStrategy,
        clearOffDays,
      };
    }
    steps.push({ type: stType as 'SHIFT' | 'OFF', shiftId, days });
  }

  const base = {
    personIds,
    startDate,
    endDate,
    steps,
    cycleOffsetDays,
    staggerOffsetDaysPerPerson,
    conflictStrategy: conflictStrategy as 'SKIP_CONFLICTS' | 'REPLACE_EXISTING',
    clearOffDays,
  };

  if (personIds.length === 0) {
    return { ...base, error: 'กรุณาเลือกบุคลากรหรือหน่วยงานอย่างน้อย 1 รายการ' };
  }
  if (!isValidGregorianYmd(startDate) || !isValidGregorianYmd(endDate) || endDate < startDate) {
    return { ...base, error: 'กรุณาระบุช่วงวันที่ startDate และ endDate ให้ถูกต้อง' };
  }
  const daySpan = toUtcDayIdx(endDate) - toUtcDayIdx(startDate) + 1;
  if (daySpan > 93) {
    return { ...base, error: 'สามารถสร้างเวรหมุนเวียนได้สูงสุดครั้งละไม่เกิน 93 วัน' };
  }
  if (steps.length === 0) {
    return { ...base, error: 'กรุณาระบุลำดับกะในรอบเวรหมุนเวียนอย่างน้อย 1 ขั้นตอน' };
  }
  return base;
}

smartSchedulingRouter.post(
  '/shift-assignments/rotating-pattern/preview',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const parsed = await resolveRotatingPayload((req.body || {}) as Record<string, unknown>);
      if (parsed.error) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error, requestId: req.requestId });
        return;
      }

      const evaluation = await evaluateRotatingPatternSchedule(dbQuery, parsed);
      if (evaluation.error) {
        res.status(404).json({ error: 'SHIFT_NOT_FOUND', message: evaluation.error, requestId: req.requestId });
        return;
      }

      const previewDigest = computeRotatingPreviewDigest(parsed, evaluation);
      res.json({
        status: 'OK',
        startDate: parsed.startDate,
        endDate: parsed.endDate,
        closedPeriods: evaluation.closedPeriods,
        previewDigest,
        summary: evaluation.summary,
        advisoryWarnings: evaluation.advisoryWarnings,
        advisoryNotice:
          'คำเตือนระยะพักและชั่วโมงสะสมเป็นข้อมูลคำแนะนำเท่านั้น ระบบไม่บล็อกการบันทึกและไม่อนุมัติค่าล่วงเวลาอัตโนมัติ',
        items: evaluation.items.slice(0, 600),
        totalItemsCount: evaluation.items.length,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

smartSchedulingRouter.post(
  '/shift-assignments/rotating-pattern/confirm',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const parsed = await resolveRotatingPayload((req.body || {}) as Record<string, unknown>);
      if (parsed.error) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error, requestId: req.requestId });
        return;
      }
      const reason = String(
        req.body?.reason || `จัดตารางเวรหมุนเวียนอัตโนมัติ (${parsed.startDate} ถึง ${parsed.endDate})`
      ).trim();

      const dateList = buildDateRangeList(parsed.startDate, parsed.endDate);
      const closedPeriodList = await findClosedPeriodsInDates(dateList);
      if (closedPeriodList.length > 0) {
        const firstYm = closedPeriodList[0];
        res.status(409).json({
          error: 'PERIOD_CLOSED',
          message: `ไม่สามารถจัดตารางเวรหมุนเวียนได้เนื่องจากเดือน ${firstYm} ปิดรอบบัญชีเวลาแล้ว`,
          periodYm: firstYm,
          requestId: req.requestId,
        });
        return;
      }

      const expectedPreviewDigest =
        typeof req.body?.previewDigest === 'string' && req.body.previewDigest.trim()
          ? req.body.previewDigest.trim()
          : null;

      let txOutcome: {
        error: string | null;
        errorCode?: string;
        status: 200 | 404 | 409;
        insertedCount?: number;
        offMarkedCount?: number;
        summary?: Awaited<ReturnType<typeof evaluateRotatingPatternSchedule>>['summary'];
        advisoryWarnings?: Awaited<ReturnType<typeof evaluateRotatingPatternSchedule>>['advisoryWarnings'];
      };

      try {
        txOutcome = await dbTransaction(async (tx: DbTransactionContext) => {
          const evalResult = await evaluateRotatingPatternSchedule(tx.query, parsed);
          if (evalResult.error) {
            return { error: evalResult.error, errorCode: 'SHIFT_NOT_FOUND', status: 404 as const };
          }
          if (evalResult.closedPeriods.length > 0) {
            return {
              error: `เดือน ${evalResult.closedPeriods[0]} ปิดรอบบัญชีเวลาแล้ว`,
              errorCode: 'PERIOD_CLOSED',
              status: 409 as const,
            };
          }
          if (expectedPreviewDigest) {
            const currentDigest = computeRotatingPreviewDigest(parsed, evalResult);
            if (currentDigest !== expectedPreviewDigest) {
              return {
                error: 'ข้อมูลตารางเวรมีการเปลี่ยนแปลงหลังจากพรีวิว กรุณาพรีวิวใหม่อีกครั้ง',
                errorCode: 'STALE_PREVIEW',
                status: 409 as const,
              };
            }
          }

          if (parsed.conflictStrategy === 'REPLACE_EXISTING') {
            const pPlaceholders = parsed.personIds.map(() => '?').join(', ');
            const toCancelRows = await tx.query<AssignmentRow>(
              `SELECT * FROM shift_assignments
               WHERE person_id IN (${pPlaceholders})
                 AND work_date >= ?
                 AND work_date <= ?
                 AND status = 'ACTIVE'`,
              [...parsed.personIds, parsed.startDate, parsed.endDate]
            );
            const checkedDates = new Set<string>();
            for (const ex of toCancelRows) {
              const normYmd = resolverNormalizeYmd(ex.work_date);
              const ck = `${ex.person_id}|${normYmd}`;
              if (!checkedDates.has(ck)) {
                checkedDates.add(ck);
                await assertAttendanceAllowsShiftMutationInTx(tx, ex.person_id, normYmd);
              }
            }
            for (const ex of toCancelRows) {
              await tx.execute(
                "UPDATE shift_assignments SET status = 'CANCELLED', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                [ex.id]
              );
              await tx.execute(
                `INSERT INTO shift_cancellation_logs (
                  shift_assignment_id, person_id, work_date, shift_code, cancel_reason, cancelled_by
                ) VALUES (?, ?, ?, ?, ?, ?)`,
                [
                  ex.id,
                  ex.person_id,
                  resolverNormalizeYmd(ex.work_date),
                  ex.snapshot_shift_code,
                  reason,
                  req.user!.username,
                ]
              );
            }
          }

          const shiftIds = Array.from(
            new Set(
              evalResult.items
                .filter((i) => i.stepType === 'SHIFT' && i.status === 'READY' && i.shiftId)
                .map((i) => Number(i.shiftId))
            )
          );
          const tplRows =
            shiftIds.length > 0
              ? await tx.query<ShiftTemplateRow>(
                  `SELECT * FROM shifts WHERE id IN (${shiftIds.map(() => '?').join(', ')})`,
                  shiftIds
                )
              : [];
          const tplById = new Map(tplRows.map((t) => [Number(t.id), t]));

          let insertedCount = 0;
          let offMarkedCount = 0;

          for (const item of evalResult.items) {
            if (item.status !== 'READY') continue;
            if (item.stepType === 'SHIFT' && item.shiftId) {
              const tpl = tplById.get(item.shiftId);
              if (!tpl) continue;
              if (loadConfig().dbEngine === 'mysql') {
                // Ensure deterministic ordering
              }
              await tx.execute(
                `INSERT INTO shift_assignments (
                  person_id, shift_id, work_date, snapshot_shift_code, snapshot_shift_name,
                  snapshot_start_time, snapshot_end_time, snapshot_grace_minutes, snapshot_cutoff_time,
                  snapshot_is_cross_midnight, status, assigned_by
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?)`,
                [
                  item.personId,
                  tpl.id,
                  item.workDate,
                  tpl.shift_code,
                  tpl.shift_name,
                  tpl.start_time,
                  tpl.end_time,
                  tpl.grace_minutes,
                  tpl.cutoff_time,
                  tpl.is_cross_midnight,
                  req.user!.username,
                ]
              );
              await upsertOverrideInTx(tx, {
                personId: item.personId,
                workDate: item.workDate,
                overrideState: 'CUSTOM_ASSIGNED',
                reason,
                actorUsername: req.user!.username,
              });
              insertedCount++;
            } else if (item.stepType === 'OFF' && parsed.clearOffDays) {
              await upsertOverrideInTx(tx, {
                personId: item.personId,
                workDate: item.workDate,
                overrideState: 'CLEARED_ALL_SHIFTS',
                reason,
                actorUsername: req.user!.username,
              });
              offMarkedCount++;
            }
          }

          return {
            error: null,
            status: 200 as const,
            insertedCount,
            offMarkedCount,
            summary: evalResult.summary,
            advisoryWarnings: evalResult.advisoryWarnings,
          };
        });
      } catch (err) {
        if (err instanceof VerifiedAttendanceProtectedError) {
          res.status(409).json({
            error: 'VERIFIED_ATTENDANCE_PROTECTED',
            message: err.message,
            personId: err.personId,
            workDate: err.workDate,
            requestId: req.requestId,
          });
          return;
        }
        throw err;
      }

      if (txOutcome.error || !txOutcome.summary) {
        res.status(txOutcome.status).json({
          error: txOutcome.errorCode || (txOutcome.status === 409 ? 'PERIOD_CLOSED' : 'SHIFT_NOT_FOUND'),
          message: txOutcome.error || 'ไม่สามารถประมวลผลตารางเวรหมุนเวียนได้',
          requestId: req.requestId,
        });
        return;
      }

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'SHIFT_ROTATING_PATTERN_CONFIRMED',
        targetType: 'SHIFT_ASSIGNMENT_BATCH',
        targetId: `${parsed.startDate}..${parsed.endDate}`,
        result: 'SUCCESS',
        detail: {
          personnelCount: parsed.personIds.length,
          steps: parsed.steps,
          insertedCount: txOutcome.insertedCount,
          offMarkedCount: txOutcome.offMarkedCount,
          conflictCount: txOutcome.summary.conflictCount,
          advisoryWarningCount: (txOutcome.advisoryWarnings || []).length,
          reason,
        },
      });

      res.json({
        status: 'CREATED',
        message: `สร้างตารางเวรหมุนเวียนสำเร็จ (${txOutcome.insertedCount} กะ)`,
        insertedCount: txOutcome.insertedCount,
        offMarkedCount: txOutcome.offMarkedCount,
        summary: txOutcome.summary,
        advisoryWarnings: txOutcome.advisoryWarnings,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);
