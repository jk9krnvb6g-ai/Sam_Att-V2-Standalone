/**
 * ============================================================================
 * โมดูลส่งและประมวลผลข้อมูลตารางเวรประจำเดือนระดับหน่วยงาน (Department Shift Workflow V1.2)
 * ไฟล์: backend/src/modules/shifts/submissions.ts
 * ============================================================================
 * แนวทาง: OPTION C — SCOPED DEPARTMENT SHIFT WORKFLOW SIMPLIFICATION
 * 1. Page 01 (Department Submitter — can_submit_department_shift = true):
 *    - ดึง Template (.xlsx) เฉพาะบุคลากรในหน่วยงานตนเอง
 *    - อัปโหลดและประมวลผลเป็น DRAFT (Draft Isolation: ห้ามทับรายการที่ส่งแล้วจนกว่าจะกดยืนยันส่ง)
 *    - ยืนยันส่งข้อมูลให้ HR (พร้อม Idempotency, Duplicate File Guard, Revision Superseding, Atomic Slot Lock)
 * 2. Page 02 (HR / ADMIN Tracking & Batch Confirmation):
 *    - ภาพรวมสถานะทุกหน่วยงานแยกชัดเจนระหว่าง สถานะการส่ง vs ผลการประมวลผล
 *    - ประมวลผลทุกหน่วยงานพร้อม Snapshot-Locked DB Fingerprints & Conflict Impact Summary (REPLACE_DATE)
 *    - ยืนยันบางส่วนได้ (Partial Confirmation): ยืนยันเฉพาะหน่วยงานที่ HR_PROCESSED โดยไม่บังคับปิดงวดเวลา
 *    - ป้องกันข้อมูลเวลาที่อนุมัติแล้ว (VERIFIED_APPROVED / is_locked_period) และห้ามปิดงวดอัตโนมัติ
 * ============================================================================
 */
import crypto from 'crypto';
import { Router, type Request, type Response } from 'express';
import {
  dbQuery,
  dbTransaction,
  type DbTransactionContext,
} from '../../database/adapter.ts';
import { requireAuth, requireRoles } from '../../middleware/auth.ts';
import { repairThaiMojibakeIfCorrupted } from '../../utils/crypto.ts';
import {
  buildDepartmentTemplateXlsxBuffer,
  extractScheduleRecordsFromXlsxBuffer,
  normalizeExcelWorkDate,
  type ParsedScheduleExcelRow,
} from '../../utils/xlsx.ts';
import { writeAuditLog } from '../audit/service.ts';
import { isPeriodClosed } from '../periods/lock.ts';
import { isValidGregorianYmd } from './resolver.ts';
import {
  addDaysToDateString,
  computeAbsoluteIntervalMinutes,
  EXCEL_CLEAR_DAY_OFF_CODES,
  isAttendanceProtectedForShiftCancelInTx,
  normalizeWorkDateString,
  resolveExcelShiftTemplate,
  upsertDailyOverrideRecord,
  type ExistingAssignmentRow,
  type ShiftRow,
} from './routes.ts';

export const shiftSubmissionsRouter = Router();

type QueryRunner = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;

export interface CanonicalDepartmentIdentity {
  departmentCode: string;
  departmentName: string;
  personnelCount: number;
}

export interface EvaluatedSubmissionItem {
  rowNumber: number;
  personId: string;
  fullName: string | null;
  departmentCode: string | null;
  departmentName: string | null;
  workDate: string;
  shiftCode: string;
  shiftId: number | null;
  shiftName: string | null;
  startTime: string | null;
  endTime: string | null;
  note: string;
  isClearDayOff: boolean;
  valid: boolean;
  status: string;
  errorCode: string | null;
  errorMessage: string | null;
  conflictAction: 'NEW' | 'REPLACE' | 'UNCHANGED' | 'PROTECTED_BLOCKED' | 'INVALID';
}

export interface EvaluatedSubmissionResult {
  items: EvaluatedSubmissionItem[];
  summary: {
    totalRows: number;
    validRows: number;
    invalidRows: number;
    newShiftsCount: number;
    replacedShiftsCount: number;
    unchangedCount: number;
    protectedCount: number;
    issueBreakdown: Record<string, number>;
  };
}

class DepartmentIdentityError extends Error {
  statusCode: number;
  code: string;
  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

class SubmissionWorkflowError extends Error {
  statusCode: number;
  code: string;
  detail?: Record<string, unknown>;
  constructor(statusCode: number, code: string, message: string, detail?: Record<string, unknown>) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.detail = detail;
  }
}

export function isValidPeriodYm(ym: string): boolean {
  if (!/^\d{4}-\d{2}$/.test(ym)) return false;
  const [, mmStr] = ym.split('-');
  const mm = Number(mmStr);
  return mm >= 1 && mm <= 12;
}

function getDefaultPeriodYmBangkok(): string {
  const nowBkk = new Date(Date.now() + 7 * 3600 * 1000);
  const yyyy = nowBkk.getUTCFullYear();
  const mm = String(nowBkk.getUTCMonth() + 1).padStart(2, '0');
  return `${yyyy}-${mm}`;
}

export function isCanonicalDepartmentCode(raw: unknown): boolean {
  const code = String(raw ?? '').trim();
  if (!code || code === '-' || code.toUpperCase() === 'NULL' || code.toUpperCase() === 'DEP-GEN') {
    return false;
  }
  return true;
}

export async function resolveDepartmentCatalog(
  queryRunner: QueryRunner = dbQuery
): Promise<CanonicalDepartmentIdentity[]> {
  let registryRows: Array<{ department_code: string; department_name: string; is_active: number }> = [];
  try {
    registryRows = await queryRunner<{ department_code: string; department_name: string; is_active: number }>(
      'SELECT department_code, department_name, is_active FROM departments WHERE is_active = 1'
    );
  } catch {
    registryRows = [];
  }

  const personnelRows = await queryRunner<{
    person_id: string;
    department_code: string | null;
    department_name: string;
  }>(
    'SELECT person_id, department_code, department_name FROM personnel WHERE is_active = 1'
  );

  const deptMap = new Map<string, { departmentName: string; personnelCount: number }>();

  for (const reg of registryRows) {
    const code = String(reg.department_code || '').trim();
    if (!isCanonicalDepartmentCode(code)) continue;
    deptMap.set(code, {
      departmentName: repairThaiMojibakeIfCorrupted(reg.department_name, code).text,
      personnelCount: 0,
    });
  }

  for (const p of personnelRows) {
    const code = String(p.department_code || '').trim();
    if (!isCanonicalDepartmentCode(code)) continue;
    const repairedName = repairThaiMojibakeIfCorrupted(p.department_name, code).text;
    const existing = deptMap.get(code);
    if (!existing) {
      deptMap.set(code, {
        departmentName: repairedName,
        personnelCount: 1,
      });
    } else {
      existing.personnelCount += 1;
    }
  }

  return Array.from(deptMap.entries())
    .map(([departmentCode, val]) => ({
      departmentCode,
      departmentName: val.departmentName,
      personnelCount: val.personnelCount,
    }))
    .sort((a, b) => a.departmentName.localeCompare(b.departmentName, 'th'));
}

export async function resolveDepartmentIdentityForPerson(
  queryRunner: QueryRunner,
  approvedPersonId: string | null | undefined
): Promise<CanonicalDepartmentIdentity> {
  const pid = String(approvedPersonId || '').trim();
  if (!pid) {
    throw new DepartmentIdentityError(
      403,
      'PERSON_MAPPING_REQUIRED',
      'บัญชีผู้ใช้งานนี้ยังไม่ได้ผูกกับรหัสบุคลากรในระบบ ไม่สามารถระบุหน่วยงานได้'
    );
  }

  const rows = await queryRunner<{
    person_id: string;
    department_code: string | null;
    department_name: string;
    is_active: number;
  }>(
    'SELECT person_id, department_code, department_name, is_active FROM personnel WHERE person_id = ? LIMIT 1',
    [pid]
  );
  const person = rows[0];
  if (!person || Number(person.is_active) !== 1) {
    throw new DepartmentIdentityError(
      403,
      'PERSONNEL_INACTIVE_OR_MISSING',
      'ไม่พบบุคลากรที่ผูกกับบัญชีผู้ใช้นี้ หรือบุคลากรพ้นสภาพการใช้งานแล้ว'
    );
  }

  const deptCode = String(person.department_code || '').trim();
  if (!isCanonicalDepartmentCode(deptCode)) {
    throw new DepartmentIdentityError(
      403,
      'DEPARTMENT_IDENTITY_UNRESOLVED',
      'ไม่พบรหัสหน่วยงานมาตรฐาน (HR_DEPARTMENT_ID / department_code) ของบุคลากรนี้ กรุณาซิงก์ข้อมูล HOSOffice หรือติดต่อผู้ดูแลระบบ'
    );
  }

  let registryName: string | null = null;
  try {
    const regRows = await queryRunner<{ department_name: string }>(
      'SELECT department_name FROM departments WHERE department_code = ? AND is_active = 1 LIMIT 1',
      [deptCode]
    );
    if (regRows[0]?.department_name) {
      registryName = repairThaiMojibakeIfCorrupted(regRows[0].department_name, deptCode).text;
    }
  } catch {
    registryName = null;
  }

  const peerRows = await queryRunner<{ department_name: string }>(
    'SELECT DISTINCT department_name FROM personnel WHERE is_active = 1 AND department_code = ?',
    [deptCode]
  );
  const distinctPeerNames = new Set(
    peerRows
      .map((r) => repairThaiMojibakeIfCorrupted(r.department_name, '').text.trim())
      .filter(Boolean)
  );
  if (!registryName && distinctPeerNames.size > 1) {
    throw new DepartmentIdentityError(
      409,
      'DEPARTMENT_IDENTITY_AMBIGUOUS',
      `รหัสหน่วยงาน ${deptCode} มีชื่อหน่วยงานซ้ำซ้อนกันในทะเบียนบุคลากร กรุณาปรับปรุงข้อมูล HOSOffice ให้เป็นมาตรฐานก่อนส่งตารางเวร`
    );
  }

  const countRows = await queryRunner<{ cnt: number }>(
    'SELECT COUNT(*) AS cnt FROM personnel WHERE is_active = 1 AND department_code = ?',
    [deptCode]
  );

  const repairedDeptName =
    registryName || repairThaiMojibakeIfCorrupted(person.department_name, deptCode).text;

  return {
    departmentCode: deptCode,
    departmentName: repairedDeptName,
    personnelCount: Number(countRows[0]?.cnt || 1),
  };
}

async function requireDepartmentSubmitAccess(
  req: Request,
  res: Response
): Promise<CanonicalDepartmentIdentity | null> {
  if (!req.user) {
    res.status(401).json({
      error: 'UNAUTHORIZED',
      message: 'กรุณาเข้าสู่ระบบ',
      requestId: req.requestId,
    });
    return null;
  }

  if (!req.user.canSubmitDepartmentShift) {
    await writeAuditLog({
      requestId: req.requestId,
      actorUsername: req.user.username,
      actorRole: req.user.role,
      ipAddress: req.ip || '127.0.0.1',
      action: 'DEPARTMENT_SHIFT_RBAC_DENIED',
      targetType: 'ENDPOINT',
      targetId: req.originalUrl,
      result: 'DENIED',
      errorCode: 'FORBIDDEN_DEPARTMENT_SUBMIT',
      detail: {
        canSubmitDepartmentShift: false,
        approvedPersonId: req.user.approvedPersonId,
      },
    });
    res.status(403).json({
      error: 'FORBIDDEN_DEPARTMENT_SUBMIT',
      message: 'บัญชีของคุณยังไม่ได้รับสิทธิ์ "อนุญาตให้ส่งข้อมูลตารางเวรของหน่วยงาน"',
      requestId: req.requestId,
    });
    return null;
  }

  try {
    return await resolveDepartmentIdentityForPerson(dbQuery, req.user.approvedPersonId);
  } catch (err) {
    if (err instanceof DepartmentIdentityError) {
      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user.username,
        actorRole: req.user.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'DEPARTMENT_IDENTITY_REJECTED',
        targetType: 'ENDPOINT',
        targetId: req.originalUrl,
        result: 'DENIED',
        errorCode: err.code,
        detail: { approvedPersonId: req.user.approvedPersonId },
      });
      res.status(err.statusCode).json({
        error: err.code,
        message: err.message,
        requestId: req.requestId,
      });
      return null;
    }
    throw err;
  }
}

function parseUploadedSchedulePayload(body: Record<string, unknown>): {
  filename: string;
  fileSha256: string;
  fileSizeBytes: number;
  parsedRows: ParsedScheduleExcelRow[];
} {
  const filename = String(body?.filename || body?.fileName || 'department_schedule.xlsx').trim() || 'department_schedule.xlsx';

  if (Array.isArray(body?.rows)) {
    const rawRows = body.rows as Array<Record<string, unknown>>;
    if (rawRows.length > 10000) {
      throw new SubmissionWorkflowError(
        400,
        'TOO_MANY_ROWS',
        'รองรับข้อมูลไม่เกิน 10,000 แถวต่อไฟล์'
      );
    }
    const parsedRows: ParsedScheduleExcelRow[] = rawRows.map((r, idx) => ({
      rowNumber: Number(r.rowNumber || idx + 2),
      personId: String(r.person_id ?? r.personId ?? '').trim(),
      workDate: normalizeExcelWorkDate(String(r.work_date ?? r.workDate ?? '')),
      shiftCode: String(r.shift_code ?? r.shiftCode ?? '').trim().toUpperCase(),
      note: String(r.note ?? '').trim(),
    }));
    const canonicalBuf = Buffer.from(JSON.stringify(parsedRows), 'utf8');
    return {
      filename,
      fileSha256: crypto.createHash('sha256').update(canonicalBuf).digest('hex'),
      fileSizeBytes: canonicalBuf.byteLength,
      parsedRows,
    };
  }

  const fileBase64 = String(body?.fileBase64 || body?.contentBase64 || '').trim();
  if (!fileBase64) {
    throw new SubmissionWorkflowError(
      400,
      'EXCEL_FILE_REQUIRED',
      'กรุณาเลือกไฟล์ Excel (.xlsx) ที่ต้องการประมวลผล'
    );
  }
  const cleanBase64 = fileBase64.replace(/^data:[^;]+;base64,/, '');
  const buf = Buffer.from(cleanBase64, 'base64');
  if (buf.byteLength === 0) {
    throw new SubmissionWorkflowError(400, 'EMPTY_FILE', 'ไฟล์ที่อัปโหลดว่างเปล่า');
  }
  const fileSha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const parsedRows = extractScheduleRecordsFromXlsxBuffer(buf);

  return {
    filename,
    fileSha256,
    fileSizeBytes: buf.byteLength,
    parsedRows,
  };
}

export async function evaluateDepartmentSubmissionRows(
  queryRunner: QueryRunner,
  parsedRows: ParsedScheduleExcelRow[],
  options: {
    periodYm: string;
    scopeDepartmentCode: string;
    conflictPolicy?: 'REPLACE_DATE';
  }
): Promise<EvaluatedSubmissionResult> {
  const { periodYm, scopeDepartmentCode } = options;

  const allPersonnel = await queryRunner<{
    person_id: string;
    full_name: string;
    department_code: string | null;
    department_name: string;
    is_active: number;
  }>(
    'SELECT person_id, full_name, department_code, department_name, is_active FROM personnel'
  );
  const personMap = new Map<
    string,
    { fullName: string; departmentCode: string | null; departmentName: string; isActive: boolean }
  >();
  for (const p of allPersonnel) {
    const pid = String(p.person_id ?? '').trim();
    personMap.set(pid, {
      fullName: repairThaiMojibakeIfCorrupted(p.full_name, pid).text,
      departmentCode: p.department_code ? String(p.department_code).trim() : null,
      departmentName: repairThaiMojibakeIfCorrupted(p.department_name, '-').text,
      isActive: Number(p.is_active) === 1,
    });
  }

  const allShifts = await queryRunner<ShiftRow>('SELECT * FROM shifts WHERE is_active = 1');

  const validDates: string[] = [];
  const validPersonIds = new Set<string>();
  for (const r of parsedRows) {
    const pid = String(r.personId || '').trim();
    const wd = normalizeExcelWorkDate(r.workDate);
    if (personMap.has(pid)) validPersonIds.add(pid);
    if (/^\d{4}-\d{2}-\d{2}$/.test(wd) && isValidGregorianYmd(wd)) {
      validDates.push(wd);
    }
  }

  const existingByPerson = new Map<string, ExistingAssignmentRow[]>();
  const protectedDateKeys = new Set<string>();
  const clearedOverrideKeys = new Set<string>();

  if (validPersonIds.size > 0 && validDates.length > 0) {
    validDates.sort();
    const minDate = addDaysToDateString(validDates[0], -1);
    const maxDate = addDaysToDateString(validDates[validDates.length - 1], 1);
    const pList = Array.from(validPersonIds);
    const placeholders = pList.map(() => '?').join(', ');

    const dbExisting = await queryRunner<ExistingAssignmentRow>(
      `SELECT id, person_id, shift_id, work_date,
              snapshot_shift_code, snapshot_shift_name,
              snapshot_start_time, snapshot_end_time, snapshot_is_cross_midnight, status
       FROM shift_assignments
       WHERE person_id IN (${placeholders})
         AND work_date >= ?
         AND work_date <= ?
         AND status = 'ACTIVE'`,
      [...pList, minDate, maxDate]
    );
    for (const ex of dbExisting) {
      const pid = String(ex.person_id ?? '').trim();
      const list = existingByPerson.get(pid) || [];
      list.push({
        ...ex,
        person_id: pid,
        work_date: normalizeWorkDateString(ex.work_date),
      });
      existingByPerson.set(pid, list);
    }

    const attRows = await queryRunner<{ person_id: string; work_date: unknown }>(
      `SELECT person_id, work_date
       FROM attendance
       WHERE person_id IN (${placeholders})
         AND work_date >= ?
         AND work_date <= ?
         AND (review_status = 'VERIFIED_APPROVED' OR COALESCE(is_locked_period, 0) = 1)`,
      [...pList, minDate, maxDate]
    );
    for (const a of attRows) {
      const pid = String(a.person_id || '').trim();
      const wd = normalizeWorkDateString(a.work_date);
      if (pid && wd) protectedDateKeys.add(`${pid}|${wd}`);
    }

    const ovRows = await queryRunner<{ person_id: string; work_date: unknown; override_state: string }>(
      `SELECT person_id, work_date, override_state
       FROM shift_daily_overrides
       WHERE person_id IN (${placeholders})
         AND work_date >= ?
         AND work_date <= ?
         AND override_state = 'CLEARED_ALL_SHIFTS'`,
      [...pList, minDate, maxDate]
    );
    for (const ov of ovRows) {
      const pid = String(ov.person_id || '').trim();
      const wd = normalizeWorkDateString(ov.work_date);
      if (pid && wd) clearedOverrideKeys.add(`${pid}|${wd}`);
    }
  }

  const acceptedInFileByPerson = new Map<
    string,
    Array<{
      rowNumber: number;
      workDate: string;
      isClearDayOff: boolean;
      shift: ShiftRow | null;
    }>
  >();

  const preliminaryItems: EvaluatedSubmissionItem[] = [];
  const issueBreakdown: Record<string, number> = {};
  const addIssue = (code: string) => {
    issueBreakdown[code] = (issueBreakdown[code] || 0) + 1;
  };

  for (const row of parsedRows) {
    const personId = String(row.personId || '').trim();
    const workDate = normalizeExcelWorkDate(row.workDate);
    const shiftCode = String(row.shiftCode || '').trim().toUpperCase();
    const personInfo = personMap.get(personId) || null;
    const isClearDayOff = EXCEL_CLEAR_DAY_OFF_CODES.has(shiftCode);
    const shiftInfo = isClearDayOff ? null : resolveExcelShiftTemplate(shiftCode, allShifts);

    const pushInvalid = (opts: {
      status: string;
      errorCode: string;
      errorMessage: string;
      conflictAction?: 'PROTECTED_BLOCKED' | 'INVALID';
      shift?: ShiftRow | null;
    }) => {
      addIssue(opts.errorCode);
      preliminaryItems.push({
        rowNumber: row.rowNumber,
        personId: personId || '-',
        fullName: personInfo?.fullName || null,
        departmentCode: personInfo?.departmentCode || null,
        departmentName: personInfo?.departmentName || null,
        workDate: workDate || '-',
        shiftCode: isClearDayOff ? 'OFF' : opts.shift?.shift_code || shiftCode || '-',
        shiftId: opts.shift?.id ?? null,
        shiftName: isClearDayOff ? 'วันหยุด (ไม่มีเวร)' : opts.shift?.shift_name || null,
        startTime: opts.shift?.start_time || null,
        endTime: opts.shift?.end_time || null,
        note: row.note,
        isClearDayOff,
        valid: false,
        status: opts.status,
        errorCode: opts.errorCode,
        errorMessage: opts.errorMessage,
        conflictAction: opts.conflictAction || 'INVALID',
      });
    };

    if (!personId || !personInfo) {
      pushInvalid({
        status: 'UNKNOWN_PERSONNEL',
        errorCode: 'UNKNOWN_PERSONNEL',
        errorMessage: `ไม่พบรหัสบุคลากร "${personId || '-'}" ในทะเบียนบุคลากร`,
      });
      continue;
    }

    if (!personInfo.isActive) {
      pushInvalid({
        status: 'INACTIVE_PERSONNEL',
        errorCode: 'INACTIVE_PERSONNEL',
        errorMessage: `บุคลากร "${personId}" (${personInfo.fullName}) พ้นสภาพการใช้งานแล้ว`,
      });
      continue;
    }

    if (!personInfo.departmentCode || personInfo.departmentCode !== scopeDepartmentCode) {
      pushInvalid({
        status: 'WRONG_DEPARTMENT',
        errorCode: 'WRONG_DEPARTMENT',
        errorMessage: `บุคลากร "${personId}" (${personInfo.fullName}) สังกัดหน่วยงาน "${personInfo.departmentName}" ไม่ใช่หน่วยงานที่ส่งข้อมูล`,
      });
      continue;
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate) || !isValidGregorianYmd(workDate)) {
      pushInvalid({
        status: 'INVALID_DATE',
        errorCode: 'INVALID_DATE',
        errorMessage: `รูปแบบวันที่ "${row.workDate}" ไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)`,
      });
      continue;
    }

    if (workDate.slice(0, 7) !== periodYm) {
      pushInvalid({
        status: 'OUT_OF_PERIOD_MONTH',
        errorCode: 'OUT_OF_PERIOD_MONTH',
        errorMessage: `วันที่ ${workDate} ไม่อยู่ในรอบเดือนที่เลือก (${periodYm})`,
      });
      continue;
    }

    if (!isClearDayOff && !shiftInfo) {
      pushInvalid({
        status: 'UNKNOWN_SHIFT_CODE',
        errorCode: 'UNKNOWN_SHIFT_CODE',
        errorMessage: `ไม่พบรหัสกะทำงาน "${shiftCode || '-'}" ในแม่แบบกะที่เปิดใช้งาน`,
      });
      continue;
    }

    const fileList = acceptedInFileByPerson.get(personId) || [];

    if (isClearDayOff) {
      const sameDateFileConflict = fileList.find((f) => f.workDate === workDate);
      if (sameDateFileConflict) {
        const isDupOff = sameDateFileConflict.isClearDayOff;
        pushInvalid({
          status: isDupOff ? 'DUPLICATE_IN_FILE' : 'OVERLAP_IN_FILE',
          errorCode: isDupOff ? 'DUPLICATE_IN_FILE' : 'OVERLAP_IN_FILE',
          errorMessage: isDupOff
            ? `กำหนดวันหยุด (OFF) ซ้ำกับแถวที่ ${sameDateFileConflict.rowNumber} ในไฟล์เดียวกัน`
            : `ไม่สามารถกำหนด OFF ร่วมกับกะทำงานในแถวที่ ${sameDateFileConflict.rowNumber} ในวันเดียวกันได้`,
        });
        continue;
      }
      fileList.push({ rowNumber: row.rowNumber, workDate, isClearDayOff: true, shift: null });
      acceptedInFileByPerson.set(personId, fileList);
      preliminaryItems.push({
        rowNumber: row.rowNumber,
        personId,
        fullName: personInfo.fullName,
        departmentCode: personInfo.departmentCode,
        departmentName: personInfo.departmentName,
        workDate,
        shiftCode: 'OFF',
        shiftId: null,
        shiftName: 'วันหยุด (ไม่มีเวร)',
        startTime: null,
        endTime: null,
        note: row.note,
        isClearDayOff: true,
        valid: true,
        status: 'READY',
        errorCode: null,
        errorMessage: null,
        conflictAction: 'NEW',
      });
      continue;
    }

    const resolvedShift = shiftInfo!;
    const candInt = computeAbsoluteIntervalMinutes(
      workDate,
      resolvedShift.start_time,
      resolvedShift.end_time,
      resolvedShift.is_cross_midnight
    );

    const fileOffConflict = fileList.find((f) => f.workDate === workDate && f.isClearDayOff);
    if (fileOffConflict) {
      pushInvalid({
        status: 'OVERLAP_IN_FILE',
        errorCode: 'OVERLAP_IN_FILE',
        errorMessage: `ขัดแย้งกับแถวที่ ${fileOffConflict.rowNumber} ที่ระบุเป็นวันหยุด (OFF) ในวันเดียวกัน`,
        shift: resolvedShift,
      });
      continue;
    }

    const fileDup = fileList.find(
      (f) => f.workDate === workDate && f.shift && Number(f.shift.id) === Number(resolvedShift.id)
    );
    if (fileDup) {
      pushInvalid({
        status: 'DUPLICATE_IN_FILE',
        errorCode: 'DUPLICATE_IN_FILE',
        errorMessage: `กะซ้ำกับแถวที่ ${fileDup.rowNumber} ในไฟล์เดียวกัน`,
        shift: resolvedShift,
      });
      continue;
    }

    const fileOverlap = fileList.find((f) => {
      if (!f.shift) return false;
      const fInt = computeAbsoluteIntervalMinutes(
        f.workDate,
        f.shift.start_time,
        f.shift.end_time,
        f.shift.is_cross_midnight
      );
      return (
        Math.max(candInt.startAbsMin, fInt.startAbsMin) <
        Math.min(candInt.endAbsMin, fInt.endAbsMin)
      );
    });
    if (fileOverlap && fileOverlap.shift) {
      pushInvalid({
        status: 'OVERLAP_IN_FILE',
        errorCode: 'OVERLAP_IN_FILE',
        errorMessage: `เวลาทับซ้อนกับแถวที่ ${fileOverlap.rowNumber} (${fileOverlap.shift.shift_name}) ในไฟล์เดียวกัน`,
        shift: resolvedShift,
      });
      continue;
    }

    // REPLACE_DATE policy: adjacent-day cross-midnight active shifts in DB still cannot overlap
    const adjacentDbList = (existingByPerson.get(personId) || []).filter((ex) => ex.work_date !== workDate);
    const adjacentOverlap = adjacentDbList.find((ex) => {
      const exInt = computeAbsoluteIntervalMinutes(
        ex.work_date,
        ex.snapshot_start_time,
        ex.snapshot_end_time,
        ex.snapshot_is_cross_midnight
      );
      return (
        Math.max(candInt.startAbsMin, exInt.startAbsMin) <
        Math.min(candInt.endAbsMin, exInt.endAbsMin)
      );
    });
    if (adjacentOverlap) {
      pushInvalid({
        status: 'OVERLAP_IN_DB',
        errorCode: 'OVERLAP_IN_DB',
        errorMessage: `เวลาทับซ้อนกับกะข้ามวันเดิมในระบบ ${adjacentOverlap.snapshot_shift_name} (${adjacentOverlap.work_date})`,
        shift: resolvedShift,
      });
      continue;
    }

    fileList.push({ rowNumber: row.rowNumber, workDate, isClearDayOff: false, shift: resolvedShift });
    acceptedInFileByPerson.set(personId, fileList);
    preliminaryItems.push({
      rowNumber: row.rowNumber,
      personId,
      fullName: personInfo.fullName,
      departmentCode: personInfo.departmentCode,
      departmentName: personInfo.departmentName,
      workDate,
      shiftCode: resolvedShift.shift_code,
      shiftId: resolvedShift.id,
      shiftName: resolvedShift.shift_name,
      startTime: resolvedShift.start_time,
      endTime: resolvedShift.end_time,
      note: row.note,
      isClearDayOff: false,
      valid: true,
      status: 'READY',
      errorCode: null,
      errorMessage: null,
      conflictAction: 'NEW',
    });
  }

  // Group valid rows by (personId, workDate) to compute accurate REPLACE_DATE impact & protected attendance checks
  const validIndexesByPersonDate = new Map<string, number[]>();
  preliminaryItems.forEach((it, idx) => {
    if (!it.valid) return;
    const key = `${it.personId}|${it.workDate}`;
    const list = validIndexesByPersonDate.get(key) || [];
    list.push(idx);
    validIndexesByPersonDate.set(key, list);
  });

  let newShiftsCount = 0;
  let replacedShiftsCount = 0;
  let unchangedCount = 0;
  let protectedCount = 0;

  for (const [key, itemIndexes] of validIndexesByPersonDate.entries()) {
    const [pid, wd] = key.split('|');
    const existingSameDate = (existingByPerson.get(pid) || []).filter((ex) => ex.work_date === wd);
    const existingShiftIdsSig = existingSameDate
      .map((ex) => Number(ex.shift_id))
      .sort((a, b) => a - b)
      .join(',');

    const submittedShiftIds = itemIndexes
      .map((idx) => preliminaryItems[idx])
      .filter((it) => !it.isClearDayOff && it.shiftId !== null)
      .map((it) => Number(it.shiftId))
      .sort((a, b) => a - b);
    const submittedSig = submittedShiftIds.join(',');
    const isAllOff = itemIndexes.every((idx) => preliminaryItems[idx].isClearDayOff);

    const isUnchanged =
      (isAllOff && existingSameDate.length === 0 && clearedOverrideKeys.has(key)) ||
      (!isAllOff && existingSameDate.length > 0 && existingShiftIdsSig === submittedSig);

    if (isUnchanged) {
      for (const idx of itemIndexes) {
        preliminaryItems[idx].conflictAction = 'UNCHANGED';
        unchangedCount++;
      }
      continue;
    }

    if (existingSameDate.length > 0) {
      if (protectedDateKeys.has(key)) {
        for (const idx of itemIndexes) {
          preliminaryItems[idx].valid = false;
          preliminaryItems[idx].status = 'VERIFIED_ATTENDANCE_PROTECTED';
          preliminaryItems[idx].errorCode = 'VERIFIED_ATTENDANCE_PROTECTED';
          preliminaryItems[idx].errorMessage = `ไม่สามารถแทนที่กะของ ${pid} วันที่ ${wd} ได้ เนื่องจากผลการลงเวลาได้รับอนุมัติแล้วหรือถูกล็อกงวด`;
          preliminaryItems[idx].conflictAction = 'PROTECTED_BLOCKED';
          addIssue('VERIFIED_ATTENDANCE_PROTECTED');
          protectedCount++;
        }
      } else {
        for (const idx of itemIndexes) {
          preliminaryItems[idx].conflictAction = 'REPLACE';
          replacedShiftsCount++;
        }
      }
    } else {
      for (const idx of itemIndexes) {
        preliminaryItems[idx].conflictAction = 'NEW';
        newShiftsCount++;
      }
    }
  }

  const validRows = preliminaryItems.filter((i) => i.valid).length;
  const invalidRows = preliminaryItems.length - validRows;

  return {
    items: preliminaryItems,
    summary: {
      totalRows: preliminaryItems.length,
      validRows,
      invalidRows,
      newShiftsCount,
      replacedShiftsCount,
      unchangedCount,
      protectedCount,
      issueBreakdown,
    },
  };
}

function summarizeBatchRow(row: Record<string, unknown>) {
  let issueSummary: Record<string, unknown> | null = null;
  if (typeof row.issue_summary_json === 'string' && row.issue_summary_json.trim()) {
    try {
      issueSummary = JSON.parse(row.issue_summary_json);
    } catch {
      issueSummary = null;
    }
  }
  return {
    id: Number(row.id),
    periodYm: String(row.period_ym),
    departmentCode: String(row.department_code),
    departmentName: repairThaiMojibakeIfCorrupted(String(row.department_name || ''), String(row.department_code || '')).text,
    revisionNo: Number(row.revision_no || 1),
    submittedByUserId: row.submitted_by_user_id !== null ? Number(row.submitted_by_user_id) : null,
    submittedByPersonId: row.submitted_by_person_id ? String(row.submitted_by_person_id) : null,
    submittedByUsername: String(row.submitted_by_username || ''),
    fileName: String(row.file_name || ''),
    fileSha256: String(row.file_sha256 || ''),
    fileSizeBytes: Number(row.file_size_bytes || 0),
    status: String(row.status),
    processingStatus: String(row.processing_status),
    conflictPolicy: String(row.conflict_policy || 'REPLACE_DATE'),
    totalRows: Number(row.total_rows || 0),
    validRows: Number(row.valid_rows || 0),
    invalidRows: Number(row.invalid_rows || 0),
    newShiftsCount: Number(row.new_shifts_count || 0),
    replacedShiftsCount: Number(row.replaced_shifts_count || 0),
    unchangedCount: Number(row.unchanged_count || 0),
    protectedCount: Number(row.protected_count || 0),
    issueSummary,
    processedAt: row.processed_at ? String(row.processed_at) : null,
    submittedAt: row.submitted_at ? String(row.submitted_at) : null,
    confirmedAt: row.confirmed_at ? String(row.confirmed_at) : null,
    confirmedBy: row.confirmed_by ? String(row.confirmed_by) : null,
    hrBatchRunId: row.hr_batch_run_id !== null && row.hr_batch_run_id !== undefined ? Number(row.hr_batch_run_id) : null,
    createdAt: row.created_at ? String(row.created_at) : null,
  };
}

function summarizeItemRow(row: Record<string, unknown>) {
  return {
    id: Number(row.id),
    batchId: Number(row.batch_id),
    rowNumber: Number(row.row_number),
    personId: String(row.person_id),
    fullName: row.full_name ? repairThaiMojibakeIfCorrupted(String(row.full_name), String(row.person_id)).text : null,
    departmentCode: row.department_code ? String(row.department_code) : null,
    workDate: String(row.work_date),
    shiftCode: String(row.shift_code),
    shiftId: row.shift_id !== null && row.shift_id !== undefined ? Number(row.shift_id) : null,
    shiftName: row.shift_name ? String(row.shift_name) : null,
    startTime: row.start_time ? String(row.start_time) : null,
    endTime: row.end_time ? String(row.end_time) : null,
    note: row.note ? String(row.note) : '',
    isClearDayOff: Number(row.is_clear_day_off || 0) === 1,
    valid: Number(row.valid || 0) === 1,
    status: String(row.status),
    errorCode: row.error_code ? String(row.error_code) : null,
    errorMessage: row.error_message ? String(row.error_message) : null,
    conflictAction: row.conflict_action ? String(row.conflict_action) : null,
  };
}

async function computeBatchDbFingerprint(
  queryRunner: QueryRunner,
  periodYm: string,
  readyBatchIds: number[]
): Promise<string> {
  const activeBatches = await queryRunner<{
    id: number;
    department_code: string;
    revision_no: number;
    file_sha256: string;
    processing_status: string;
  }>(
    `SELECT id, department_code, revision_no, file_sha256, processing_status
     FROM shift_submission_batches
     WHERE period_ym = ? AND active_submission_slot = 'ACTIVE_SUBMISSION'
     ORDER BY department_code ASC, id ASC`,
    [periodYm]
  );

  let personIds: string[] = [];
  if (readyBatchIds.length > 0) {
    const bPh = readyBatchIds.map(() => '?').join(', ');
    const pRows = await queryRunner<{ person_id: string }>(
      `SELECT DISTINCT person_id FROM shift_submission_items WHERE batch_id IN (${bPh}) ORDER BY person_id ASC`,
      readyBatchIds
    );
    personIds = pRows.map((r) => String(r.person_id).trim()).filter(Boolean);
  }

  let personnelSnap: unknown[] = [];
  let assignmentsSnap: unknown[] = [];
  let attendanceSnap: unknown[] = [];
  let overridesSnap: unknown[] = [];

  if (personIds.length > 0) {
    const pPh = personIds.map(() => '?').join(', ');
    const minDate = `${periodYm}-01`;
    const maxDate = `${periodYm}-31`;

    personnelSnap = await queryRunner(
      `SELECT person_id, department_code, is_active
       FROM personnel
       WHERE person_id IN (${pPh})
       ORDER BY person_id ASC`,
      personIds
    );
    assignmentsSnap = await queryRunner(
      `SELECT id, person_id, shift_id, work_date, status
       FROM shift_assignments
       WHERE person_id IN (${pPh}) AND work_date >= ? AND work_date <= ? AND status = 'ACTIVE'
       ORDER BY id ASC`,
      [...personIds, minDate, maxDate]
    );
    attendanceSnap = await queryRunner(
      `SELECT id, person_id, work_date, review_status, COALESCE(is_locked_period, 0) AS is_locked_period
       FROM attendance
       WHERE person_id IN (${pPh}) AND work_date >= ? AND work_date <= ?
         AND (review_status = 'VERIFIED_APPROVED' OR COALESCE(is_locked_period, 0) = 1)
       ORDER BY id ASC`,
      [...personIds, minDate, maxDate]
    );
    overridesSnap = await queryRunner(
      `SELECT person_id, work_date, override_state
       FROM shift_daily_overrides
       WHERE person_id IN (${pPh}) AND work_date >= ? AND work_date <= ?
       ORDER BY person_id ASC, work_date ASC`,
      [...personIds, minDate, maxDate]
    );
  }

  const payload = JSON.stringify({
    periodYm,
    activeBatches,
    personnelSnap,
    assignmentsSnap,
    attendanceSnap,
    overridesSnap,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

// ============================================================================
// 1. Download Department-Scoped Excel Template (.xlsx)
// ============================================================================
shiftSubmissionsRouter.get('/shift-submissions/template.xlsx', requireAuth, async (req, res, next) => {
  try {
    const periodYm = String(req.query.periodYm || getDefaultPeriodYmBangkok()).trim();
    const safePeriod = isValidPeriodYm(periodYm) ? periodYm : getDefaultPeriodYmBangkok();
    const isHrOrAdmin = req.user!.role === 'ADMIN' || req.user!.role === 'RESPONSIBLE_STAFF';

    let dept: CanonicalDepartmentIdentity | null = null;
    if (req.user!.canSubmitDepartmentShift && req.user!.approvedPersonId) {
      try {
        dept = await resolveDepartmentIdentityForPerson(dbQuery, req.user!.approvedPersonId);
      } catch (err) {
        if (!isHrOrAdmin) {
          if (err instanceof DepartmentIdentityError) {
            res.status(err.statusCode).json({ error: err.code, message: err.message, requestId: req.requestId });
            return;
          }
          throw err;
        }
      }
    } else if (!isHrOrAdmin) {
      res.status(403).json({
        error: 'FORBIDDEN_DEPARTMENT_SUBMIT',
        message: 'ไม่มีสิทธิ์ดาวน์โหลด Template ส่งข้อมูลตารางเวรของหน่วยงาน',
        requestId: req.requestId,
      });
      return;
    }

    const personnel = dept
      ? await dbQuery<{ person_id: string; full_name: string }>(
          'SELECT person_id, full_name FROM personnel WHERE is_active = 1 AND department_code = ? ORDER BY person_id ASC LIMIT 30',
          [dept.departmentCode]
        )
      : await dbQuery<{ person_id: string; full_name: string }>(
          'SELECT person_id, full_name FROM personnel WHERE is_active = 1 ORDER BY person_id ASC LIMIT 10'
        );

    const shifts = await dbQuery<{
      shift_code: string;
      shift_name: string;
      start_time: string;
      end_time: string;
    }>('SELECT shift_code, shift_name, start_time, end_time FROM shifts WHERE is_active = 1 ORDER BY id ASC');

    const buf = buildDepartmentTemplateXlsxBuffer({
      departmentName: dept?.departmentName || 'ทุกหน่วยงาน (HR Template)',
      periodYm: safePeriod,
      personnel: personnel.map((p) => ({
        personId: String(p.person_id).trim(),
        fullName: repairThaiMojibakeIfCorrupted(p.full_name, String(p.person_id)).text,
      })),
      shifts: shifts.map((s) => ({
        shiftCode: s.shift_code,
        shiftName: s.shift_name,
        startTime: s.start_time,
        endTime: s.end_time,
      })),
    });

    const fileSuffix = dept ? dept.departmentCode.replace(/[^a-zA-Z0-9_-]/g, '_') : 'hospital';
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Sam_Att_Dept_Shift_Template_${fileSuffix}_${safePeriod}.xlsx"`
    );
    res.send(buf);
  } catch (err) {
    next(err);
  }
});

// ============================================================================
// 2. Department Status & History (Page 01)
// ============================================================================
shiftSubmissionsRouter.get('/shift-submissions/my-department/status', requireAuth, async (req, res, next) => {
  try {
    const dept = await requireDepartmentSubmitAccess(req, res);
    if (!dept) return;

    const periodYm = String(req.query.periodYm || getDefaultPeriodYmBangkok()).trim();
    if (!isValidPeriodYm(periodYm)) {
      res.status(400).json({
        error: 'INVALID_PERIOD_YM',
        message: 'รูปแบบเดือนไม่ถูกต้อง (ต้องเป็น YYYY-MM)',
        requestId: req.requestId,
      });
      return;
    }

    const periodLock = await isPeriodClosed(`${periodYm}-01`);

    const allBatches = await dbQuery<Record<string, unknown>>(
      `SELECT * FROM shift_submission_batches
       WHERE period_ym = ? AND department_code = ?
       ORDER BY revision_no DESC, id DESC`,
      [periodYm, dept.departmentCode]
    );

    const activeRow = allBatches.find((b) => String(b.active_submission_slot || '') === 'ACTIVE_SUBMISSION') || null;
    const latestDraftRow =
      allBatches.find((b) => String(b.status) === 'DRAFT_PROCESSED' || String(b.status) === 'DRAFT_ISSUE') || null;
    const historyRows = allBatches.filter(
      (b) => String(b.status) !== 'DRAFT_PROCESSED' && String(b.status) !== 'DRAFT_ISSUE'
    );

    res.json({
      periodYm,
      periodClosed: periodLock.closed,
      department: dept,
      activeSubmission: activeRow ? summarizeBatchRow(activeRow) : null,
      latestDraft: latestDraftRow ? summarizeBatchRow(latestDraftRow) : null,
      history: historyRows.map(summarizeBatchRow),
      requestId: req.requestId,
    });
  } catch (err) {
    next(err);
  }
});

// ============================================================================
// 3. Department Upload & Validate -> Creates Isolated DRAFT Batch (Page 01)
// ============================================================================
shiftSubmissionsRouter.post('/shift-submissions/my-department/process', requireAuth, async (req, res, next) => {
  try {
    const dept = await requireDepartmentSubmitAccess(req, res);
    if (!dept) return;

    const periodYm = String(req.body?.periodYm || getDefaultPeriodYmBangkok()).trim();
    if (!isValidPeriodYm(periodYm)) {
      res.status(400).json({
        error: 'INVALID_PERIOD_YM',
        message: 'รูปแบบเดือนไม่ถูกต้อง (ต้องเป็น YYYY-MM)',
        requestId: req.requestId,
      });
      return;
    }

    const periodLock = await isPeriodClosed(`${periodYm}-01`);
    if (periodLock.closed) {
      res.status(409).json({
        error: 'PERIOD_CLOSED',
        message: `ไม่สามารถส่งตารางเวรในเดือน ${periodYm} ได้เนื่องจากปิดรอบบัญชีเวลาแล้ว`,
        periodYm,
        requestId: req.requestId,
      });
      return;
    }

    let uploaded: ReturnType<typeof parseUploadedSchedulePayload>;
    try {
      uploaded = parseUploadedSchedulePayload(req.body || {});
    } catch (err: unknown) {
      if (err instanceof SubmissionWorkflowError) {
        res.status(err.statusCode).json({ error: err.code, message: err.message, requestId: req.requestId });
        return;
      }
      res.status(400).json({
        error: 'INVALID_EXCEL_FILE',
        message: err instanceof Error ? err.message : 'ไม่สามารถอ่านไฟล์ .xlsx ได้',
        requestId: req.requestId,
      });
      return;
    }

    if (uploaded.parsedRows.length === 0) {
      res.status(400).json({
        error: 'EMPTY_EXCEL_ROWS',
        message: 'ไม่พบข้อมูลแถวตารางเวรในไฟล์ Excel (.xlsx)',
        requestId: req.requestId,
      });
      return;
    }

    const evaluation = await evaluateDepartmentSubmissionRows(dbQuery, uploaded.parsedRows, {
      periodYm,
      scopeDepartmentCode: dept.departmentCode,
      conflictPolicy: 'REPLACE_DATE',
    });

    const draftStatus = evaluation.summary.invalidRows === 0 ? 'DRAFT_PROCESSED' : 'DRAFT_ISSUE';
    const processingStatus = evaluation.summary.invalidRows === 0 ? 'DRAFT_READY' : 'DRAFT_ISSUE';

    const createdBatch = await dbTransaction(async (tx: DbTransactionContext) => {
      const maxRows = await tx.query<{ max_rev: number | null }>(
        'SELECT COALESCE(MAX(revision_no), 0) AS max_rev FROM shift_submission_batches WHERE period_ym = ? AND department_code = ?',
        [periodYm, dept.departmentCode]
      );
      const nextRev = Number(maxRows[0]?.max_rev || 0) + 1;

      const ins = await tx.execute(
        `INSERT INTO shift_submission_batches (
          period_ym, department_code, department_name, revision_no, active_submission_slot,
          idempotency_key, submitted_by_user_id, submitted_by_person_id, submitted_by_username,
          file_name, file_sha256, file_size_bytes, status, processing_status, conflict_policy,
          total_rows, valid_rows, invalid_rows, new_shifts_count, replaced_shifts_count,
          unchanged_count, protected_count, issue_summary_json, processed_at
        ) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'REPLACE_DATE', ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
        [
          periodYm,
          dept.departmentCode,
          dept.departmentName,
          nextRev,
          req.user!.id,
          req.user!.approvedPersonId,
          req.user!.username,
          uploaded.filename,
          uploaded.fileSha256,
          uploaded.fileSizeBytes,
          draftStatus,
          processingStatus,
          evaluation.summary.totalRows,
          evaluation.summary.validRows,
          evaluation.summary.invalidRows,
          evaluation.summary.newShiftsCount,
          evaluation.summary.replacedShiftsCount,
          evaluation.summary.unchangedCount,
          evaluation.summary.protectedCount,
          JSON.stringify(evaluation.summary.issueBreakdown),
        ]
      );
      const batchId = Number(ins.insertId);

      for (const item of evaluation.items) {
        await tx.execute(
          `INSERT INTO shift_submission_items (
            batch_id, \`row_number\`, person_id, full_name, department_code, work_date,
            shift_code, shift_id, shift_name, start_time, end_time, note,
            is_clear_day_off, valid, status, error_code, error_message, conflict_action
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            batchId,
            item.rowNumber,
            item.personId,
            item.fullName,
            item.departmentCode,
            item.workDate,
            item.shiftCode,
            item.shiftId,
            item.shiftName,
            item.startTime,
            item.endTime,
            item.note || null,
            item.isClearDayOff ? 1 : 0,
            item.valid ? 1 : 0,
            item.status,
            item.errorCode,
            item.errorMessage,
            item.conflictAction,
          ]
        );
      }

      const [savedRow] = await tx.query<Record<string, unknown>>(
        'SELECT * FROM shift_submission_batches WHERE id = ? LIMIT 1',
        [batchId]
      );
      const savedItems = await tx.query<Record<string, unknown>>(
        'SELECT * FROM shift_submission_items WHERE batch_id = ? ORDER BY `row_number` ASC, id ASC',
        [batchId]
      );
      return {
        batch: summarizeBatchRow(savedRow),
        items: savedItems.map(summarizeItemRow),
      };
    });

    await writeAuditLog({
      requestId: req.requestId,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      ipAddress: req.ip || '127.0.0.1',
      action: 'DEPARTMENT_SHIFT_DRAFT_PROCESSED',
      targetType: 'SHIFT_SUBMISSION_BATCH',
      targetId: String(createdBatch.batch.id),
      result: evaluation.summary.invalidRows === 0 ? 'SUCCESS' : 'PARTIAL_SUCCESS',
      detail: {
        periodYm,
        departmentCode: dept.departmentCode,
        fileName: uploaded.filename,
        summary: evaluation.summary,
      },
    });

    res.status(200).json({
      ...createdBatch,
      summary: evaluation.summary,
      canSubmitToHr: evaluation.summary.invalidRows === 0,
      requestId: req.requestId,
    });
  } catch (err) {
    next(err);
  }
});

// ============================================================================
// 4. Department Confirm Submit to HR (Promotes DRAFT_PROCESSED -> ACTIVE_SUBMISSION)
// ============================================================================
shiftSubmissionsRouter.post('/shift-submissions/my-department/submit', requireAuth, async (req, res, next) => {
  try {
    const dept = await requireDepartmentSubmitAccess(req, res);
    if (!dept) return;

    const draftBatchId = Number(req.body?.draftBatchId || req.body?.batchId);
    const idempotencyKey = req.body?.idempotencyKey ? String(req.body.idempotencyKey).trim().slice(0, 128) : null;

    if (!Number.isInteger(draftBatchId) || draftBatchId <= 0) {
      res.status(400).json({
        error: 'INVALID_BATCH_ID',
        message: 'กรุณาระบุรหัสรอบประมวลผล (draftBatchId) ที่ต้องการยืนยันส่งให้ HR',
        requestId: req.requestId,
      });
      return;
    }

    const txOutcome = await dbTransaction(async (tx: DbTransactionContext) => {
      if (idempotencyKey) {
        const existingIdem = await tx.query<Record<string, unknown>>(
          'SELECT * FROM shift_submission_batches WHERE idempotency_key = ? LIMIT 1',
          [idempotencyKey]
        );
        if (existingIdem[0]) {
          if (String(existingIdem[0].department_code) !== dept.departmentCode) {
            throw new SubmissionWorkflowError(
              403,
              'FORBIDDEN_CROSS_DEPARTMENT',
              'ไม่มีสิทธิ์เข้าถึงข้อมูลของหน่วยงานอื่น'
            );
          }
          return {
            idempotentReplay: true,
            batch: summarizeBatchRow(existingIdem[0]),
          };
        }
      }

      const draftRows = await tx.query<Record<string, unknown>>(
        'SELECT * FROM shift_submission_batches WHERE id = ? LIMIT 1',
        [draftBatchId]
      );
      const draft = draftRows[0];
      if (!draft) {
        throw new SubmissionWorkflowError(404, 'BATCH_NOT_FOUND', 'ไม่พบข้อมูลร่างที่ต้องการส่ง');
      }
      if (String(draft.department_code) !== dept.departmentCode) {
        throw new SubmissionWorkflowError(
          403,
          'FORBIDDEN_CROSS_DEPARTMENT',
          'ไม่อนุญาตให้ส่งข้อมูลตารางเวรแทนหน่วยงานอื่น'
        );
      }

      const periodYm = String(draft.period_ym);
      const periodLock = await isPeriodClosed(`${periodYm}-01`, tx);
      if (periodLock.closed) {
        throw new SubmissionWorkflowError(
          409,
          'PERIOD_CLOSED',
          `ไม่สามารถส่งข้อมูลได้เนื่องจากเดือน ${periodYm} ปิดรอบบัญชีเวลาแล้ว`
        );
      }

      if (String(draft.status) !== 'DRAFT_PROCESSED' || Number(draft.invalid_rows || 0) > 0) {
        throw new SubmissionWorkflowError(
          400,
          'DRAFT_HAS_VALIDATION_ERRORS',
          'ไม่สามารถส่งข้อมูลได้ กรุณาแก้ไขรายการที่มีข้อผิดพลาดและประมวลผลใหม่อีกครั้ง'
        );
      }

      // Live re-validation inside transaction before commit
      const draftItems = await tx.query<Record<string, unknown>>(
        'SELECT * FROM shift_submission_items WHERE batch_id = ? ORDER BY `row_number` ASC, id ASC',
        [draftBatchId]
      );
      const reEval = await evaluateDepartmentSubmissionRows(
        tx.query,
        draftItems.map((it) => ({
          rowNumber: Number(it.row_number),
          personId: String(it.person_id),
          workDate: String(it.work_date),
          shiftCode: String(it.shift_code),
          note: String(it.note || ''),
        })),
        { periodYm, scopeDepartmentCode: dept.departmentCode }
      );
      if (reEval.summary.invalidRows > 0) {
        await tx.execute(
          `UPDATE shift_submission_batches
           SET status = 'DRAFT_ISSUE', processing_status = 'DRAFT_ISSUE',
               valid_rows = ?, invalid_rows = ?, new_shifts_count = ?, replaced_shifts_count = ?,
               unchanged_count = ?, protected_count = ?, issue_summary_json = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [
            reEval.summary.validRows,
            reEval.summary.invalidRows,
            reEval.summary.newShiftsCount,
            reEval.summary.replacedShiftsCount,
            reEval.summary.unchangedCount,
            reEval.summary.protectedCount,
            JSON.stringify(reEval.summary.issueBreakdown),
            draftBatchId,
          ]
        );
        throw new SubmissionWorkflowError(
          409,
          'DRAFT_VALIDATION_STALE_ISSUES',
          'พบความเปลี่ยนแปลงในฐานข้อมูลทำให้มีรายการไม่ผ่านเกณฑ์ กรุณาตรวจสอบผลประมวลผลอีกครั้ง',
          { summary: reEval.summary }
        );
      }

      const activeRows = await tx.query<Record<string, unknown>>(
        `SELECT * FROM shift_submission_batches
         WHERE period_ym = ? AND department_code = ? AND active_submission_slot = 'ACTIVE_SUBMISSION'
         LIMIT 1`,
        [periodYm, dept.departmentCode]
      );
      const priorActive = activeRows[0] || null;

      if (priorActive) {
        const sameHash = String(priorActive.file_sha256) === String(draft.file_sha256);
        const alreadySentStates = new Set(['SUBMITTED', 'REVISION_SUBMITTED', 'HR_PROCESSED', 'CONFIRMED']);
        if (sameHash && alreadySentStates.has(String(priorActive.status)) && String(priorActive.processing_status) !== 'ISSUE_FOUND') {
          throw new SubmissionWorkflowError(
            409,
            'DUPLICATE_SUBMISSION_FILE',
            'ไฟล์นี้ถูกส่งให้ HR แล้วและข้อมูลเหมือนเดิม ไม่จำเป็นต้องส่งซ้ำ (หากต้องการแก้ไข กรุณาแก้ไขไฟล์ก่อนอัปโหลดใหม่)'
          );
        }

        await tx.execute(
          `UPDATE shift_submission_batches
           SET active_submission_slot = NULL,
               status = 'SUPERSEDED',
               superseded_by_id = ?,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [draftBatchId, priorActive.id]
        );
      }

      const nextStatus = priorActive ? 'REVISION_SUBMITTED' : 'SUBMITTED';
      await tx.execute(
        `UPDATE shift_submission_batches
         SET status = ?,
             processing_status = 'PENDING_HR',
             active_submission_slot = 'ACTIVE_SUBMISSION',
             idempotency_key = ?,
             valid_rows = ?,
             invalid_rows = ?,
             new_shifts_count = ?,
             replaced_shifts_count = ?,
             unchanged_count = ?,
             protected_count = ?,
             submitted_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [
          nextStatus,
          idempotencyKey,
          reEval.summary.validRows,
          reEval.summary.invalidRows,
          reEval.summary.newShiftsCount,
          reEval.summary.replacedShiftsCount,
          reEval.summary.unchangedCount,
          reEval.summary.protectedCount,
          draftBatchId,
        ]
      );

      const [updated] = await tx.query<Record<string, unknown>>(
        'SELECT * FROM shift_submission_batches WHERE id = ? LIMIT 1',
        [draftBatchId]
      );

      return {
        idempotentReplay: false,
        supersededBatchId: priorActive ? Number(priorActive.id) : null,
        batch: summarizeBatchRow(updated),
      };
    });

    if (!txOutcome.idempotentReplay) {
      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'DEPARTMENT_SHIFT_SUBMITTED',
        targetType: 'SHIFT_SUBMISSION_BATCH',
        targetId: String(txOutcome.batch.id),
        result: 'SUCCESS',
        detail: {
          periodYm: txOutcome.batch.periodYm,
          departmentCode: dept.departmentCode,
          revisionNo: txOutcome.batch.revisionNo,
          status: txOutcome.batch.status,
          supersededBatchId: txOutcome.supersededBatchId,
        },
      });
    }

    res.status(200).json({
      status: txOutcome.batch.status,
      idempotentReplay: txOutcome.idempotentReplay,
      batch: txOutcome.batch,
      requestId: req.requestId,
    });
  } catch (err: unknown) {
    if (err instanceof SubmissionWorkflowError) {
      res.status(err.statusCode).json({
        error: err.code,
        message: err.message,
        ...(err.detail || {}),
        requestId: req.requestId,
      });
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (/UNIQUE constraint failed|Duplicate entry/i.test(msg)) {
      res.status(409).json({
        error: 'SUBMISSION_CONCURRENCY_CONFLICT',
        message: 'มีการส่งข้อมูลของหน่วยงานนี้พร้อมกัน กรุณารีเฟรชและลองใหม่อีกครั้ง',
        requestId: req.requestId,
      });
      return;
    }
    next(err);
  }
});

// ============================================================================
// 5. HR Overview, Detail, Batch Process, Partial Confirm & History (Page 02)
// ============================================================================
shiftSubmissionsRouter.get(
  '/shift-submissions/hr/overview',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const periodYm = String(req.query.periodYm || getDefaultPeriodYmBangkok()).trim();
      if (!isValidPeriodYm(periodYm)) {
        res.status(400).json({
          error: 'INVALID_PERIOD_YM',
          message: 'รูปแบบเดือนไม่ถูกต้อง (ต้องเป็น YYYY-MM)',
          requestId: req.requestId,
        });
        return;
      }

      const [catalog, activeBatches, periodLock, latestRuns] = await Promise.all([
        resolveDepartmentCatalog(dbQuery),
        dbQuery<Record<string, unknown>>(
          `SELECT * FROM shift_submission_batches
           WHERE period_ym = ? AND active_submission_slot = 'ACTIVE_SUBMISSION'
           ORDER BY id DESC`,
          [periodYm]
        ),
        isPeriodClosed(`${periodYm}-01`),
        dbQuery<Record<string, unknown>>(
          `SELECT * FROM hr_shift_batch_runs
           WHERE period_ym = ?
           ORDER BY id DESC LIMIT 10`,
          [periodYm]
        ),
      ]);

      const batchByDept = new Map<string, ReturnType<typeof summarizeBatchRow>>();
      for (const raw of activeBatches) {
        const b = summarizeBatchRow(raw);
        if (!batchByDept.has(b.departmentCode)) {
          batchByDept.set(b.departmentCode, b);
        }
      }

      const deptMap = new Map<string, CanonicalDepartmentIdentity>();
      for (const c of catalog) {
        deptMap.set(c.departmentCode, c);
      }
      for (const [dCode, b] of batchByDept.entries()) {
        if (!deptMap.has(dCode)) {
          deptMap.set(dCode, {
            departmentCode: dCode,
            departmentName: b.departmentName,
            personnelCount: 0,
          });
        }
      }

      let submittedCount = 0;
      let notSubmittedCount = 0;
      let readyCount = 0;
      let issueCount = 0;
      let pendingHrCount = 0;
      let confirmedCount = 0;

      const departments = Array.from(deptMap.values())
        .sort((a, b) => a.departmentName.localeCompare(b.departmentName, 'th'))
        .map((d) => {
          const active = batchByDept.get(d.departmentCode) || null;
          const submissionStatus = active ? active.status : 'NOT_SUBMITTED';
          const processingStatus = active ? active.processingStatus : 'NOT_PROCESSED';

          if (!active) {
            notSubmittedCount++;
          } else {
            submittedCount++;
            if (processingStatus === 'HR_PROCESSED') readyCount++;
            else if (processingStatus === 'ISSUE_FOUND') issueCount++;
            else if (processingStatus === 'CONFIRMED') confirmedCount++;
            else pendingHrCount++;
          }

          return {
            departmentCode: d.departmentCode,
            departmentName: d.departmentName,
            personnelCount: d.personnelCount,
            submissionStatus,
            processingStatus,
            activeBatch: active,
          };
        });

      const latestProcessRun = latestRuns.find((r) => String(r.action_type) === 'PROCESS_ALL') || null;
      let latestBatchRunId: number | null = null;
      let latestImpactSummary: Record<string, number> | null = null;
      if (latestProcessRun && String(latestProcessRun.status) === 'PROCESSED') {
        latestBatchRunId = Number(latestProcessRun.id);
        latestImpactSummary = {
          newShiftsCount: Number(latestProcessRun.new_shifts_count || 0),
          replacedShiftsCount: Number(latestProcessRun.replaced_shifts_count || 0),
          unchangedCount: Number(latestProcessRun.unchanged_count || 0),
          protectedCount: Number(latestProcessRun.protected_count || 0),
          issueCount: Number(latestProcessRun.issue_count || 0),
        };
      }

      res.json({
        periodYm,
        periodClosed: periodLock.closed,
        summary: {
          departmentsTotal: departments.length,
          submittedCount,
          notSubmittedCount,
          readyCount,
          issueCount,
          pendingHrCount,
          confirmedCount,
        },
        latestBatchRunId,
        latestImpactSummary,
        departments,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

shiftSubmissionsRouter.get(
  '/shift-submissions/hr/departments/:deptCode/detail',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const deptCode = String(req.params.deptCode || '').trim();
      const periodYm = String(req.query.periodYm || getDefaultPeriodYmBangkok()).trim();

      if (!isCanonicalDepartmentCode(deptCode) || !isValidPeriodYm(periodYm)) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'รหัสหน่วยงานหรือรูปแบบเดือนไม่ถูกต้อง',
          requestId: req.requestId,
        });
        return;
      }

      const catalog = await resolveDepartmentCatalog(dbQuery);
      const deptInfo = catalog.find((c) => c.departmentCode === deptCode) || {
        departmentCode: deptCode,
        departmentName: deptCode,
        personnelCount: 0,
      };

      const batches = await dbQuery<Record<string, unknown>>(
        `SELECT * FROM shift_submission_batches
         WHERE period_ym = ? AND department_code = ?
           AND status NOT IN ('DRAFT_PROCESSED', 'DRAFT_ISSUE')
         ORDER BY revision_no DESC, id DESC`,
        [periodYm, deptCode]
      );
      const activeRaw = batches.find((b) => String(b.active_submission_slot || '') === 'ACTIVE_SUBMISSION') || null;
      let items: Array<ReturnType<typeof summarizeItemRow>> = [];
      if (activeRaw) {
        const rawItems = await dbQuery<Record<string, unknown>>(
          'SELECT * FROM shift_submission_items WHERE batch_id = ? ORDER BY `row_number` ASC, id ASC',
          [activeRaw.id]
        );
        items = rawItems.map(summarizeItemRow);
      }

      res.json({
        periodYm,
        department: deptInfo,
        activeBatch: activeRaw ? summarizeBatchRow(activeRaw) : null,
        items,
        revisions: batches.map(summarizeBatchRow),
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

shiftSubmissionsRouter.post(
  '/shift-submissions/hr/batch-process',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const periodYm = String(req.body?.periodYm || getDefaultPeriodYmBangkok()).trim();
      if (!isValidPeriodYm(periodYm)) {
        res.status(400).json({
          error: 'INVALID_PERIOD_YM',
          message: 'รูปแบบเดือนไม่ถูกต้อง (ต้องเป็น YYYY-MM)',
          requestId: req.requestId,
        });
        return;
      }

      const periodLock = await isPeriodClosed(`${periodYm}-01`);
      if (periodLock.closed) {
        res.status(409).json({
          error: 'PERIOD_CLOSED',
          message: `ไม่สามารถประมวลผลตารางเวรในเดือน ${periodYm} ได้เนื่องจากปิดรอบบัญชีเวลาแล้ว`,
          periodYm,
          requestId: req.requestId,
        });
        return;
      }

      const result = await dbTransaction(async (tx: DbTransactionContext) => {
        const catalog = await resolveDepartmentCatalog(tx.query);
        const activeBatches = await tx.query<Record<string, unknown>>(
          `SELECT * FROM shift_submission_batches
           WHERE period_ym = ? AND active_submission_slot = 'ACTIVE_SUBMISSION'
           ORDER BY department_code ASC, id DESC`,
          [periodYm]
        );

        // Claimed (person_id, work_date) across active department batches for cross-dept conflict detection
        const claimedPersonDates = new Map<string, string>();

        const readyManifestItems: Array<{
          batchId: number;
          departmentCode: string;
          departmentName: string;
          revisionNo: number;
          fileSha256: string;
        }> = [];
        const issueDepartments: Array<{ departmentCode: string; departmentName: string; invalidRows: number }> = [];
        let alreadyConfirmedCount = 0;

        let aggNew = 0;
        let aggReplace = 0;
        let aggUnchanged = 0;
        let aggProtected = 0;
        let aggIssue = 0;

        for (const batchRow of activeBatches) {
          const batchId = Number(batchRow.id);
          const deptCode = String(batchRow.department_code);
          const deptName = repairThaiMojibakeIfCorrupted(String(batchRow.department_name || ''), deptCode).text;
          const procStatus = String(batchRow.processing_status);

          if (procStatus === 'CONFIRMED') {
            alreadyConfirmedCount++;
            continue;
          }

          const rawItems = await tx.query<Record<string, unknown>>(
            'SELECT * FROM shift_submission_items WHERE batch_id = ? ORDER BY `row_number` ASC, id ASC',
            [batchId]
          );

          const evaluated = await evaluateDepartmentSubmissionRows(
            tx.query,
            rawItems.map((it) => ({
              rowNumber: Number(it.row_number),
              personId: String(it.person_id),
              workDate: String(it.work_date),
              shiftCode: String(it.shift_code),
              note: String(it.note || ''),
            })),
            { periodYm, scopeDepartmentCode: deptCode }
          );

          // Cross-department conflict check across batches in same batch-process run
          for (const item of evaluated.items) {
            if (!item.valid) continue;
            const pdKey = `${item.personId}|${item.workDate}`;
            const priorOwner = claimedPersonDates.get(pdKey);
            if (priorOwner && priorOwner !== deptCode) {
              item.valid = false;
              item.status = 'CROSS_DEPARTMENT_CONFLICT';
              item.errorCode = 'CROSS_DEPARTMENT_CONFLICT';
              item.errorMessage = `บุคลากร ${item.personId} วันที่ ${item.workDate} ถูกส่งซ้ำข้ามหน่วยงาน (ขัดแย้งกับหน่วยงาน ${priorOwner})`;
              item.conflictAction = 'INVALID';
              evaluated.summary.validRows = Math.max(0, evaluated.summary.validRows - 1);
              evaluated.summary.invalidRows += 1;
              evaluated.summary.issueBreakdown['CROSS_DEPARTMENT_CONFLICT'] =
                (evaluated.summary.issueBreakdown['CROSS_DEPARTMENT_CONFLICT'] || 0) + 1;
            } else {
              claimedPersonDates.set(pdKey, deptCode);
            }
          }

          // Re-persist refreshed item evaluations so UI & confirm step read exact latest state
          await tx.execute('DELETE FROM shift_submission_items WHERE batch_id = ?', [batchId]);
          for (const item of evaluated.items) {
            await tx.execute(
              `INSERT INTO shift_submission_items (
                batch_id, \`row_number\`, person_id, full_name, department_code, work_date,
                shift_code, shift_id, shift_name, start_time, end_time, note,
                is_clear_day_off, valid, status, error_code, error_message, conflict_action
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                batchId,
                item.rowNumber,
                item.personId,
                item.fullName,
                item.departmentCode,
                item.workDate,
                item.shiftCode,
                item.shiftId,
                item.shiftName,
                item.startTime,
                item.endTime,
                item.note || null,
                item.isClearDayOff ? 1 : 0,
                item.valid ? 1 : 0,
                item.status,
                item.errorCode,
                item.errorMessage,
                item.conflictAction,
              ]
            );
          }

          const nextProcStatus = evaluated.summary.invalidRows === 0 ? 'HR_PROCESSED' : 'ISSUE_FOUND';
          await tx.execute(
            `UPDATE shift_submission_batches
             SET processing_status = ?,
                 valid_rows = ?,
                 invalid_rows = ?,
                 new_shifts_count = ?,
                 replaced_shifts_count = ?,
                 unchanged_count = ?,
                 protected_count = ?,
                 issue_summary_json = ?,
                 processed_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            [
              nextProcStatus,
              evaluated.summary.validRows,
              evaluated.summary.invalidRows,
              evaluated.summary.newShiftsCount,
              evaluated.summary.replacedShiftsCount,
              evaluated.summary.unchangedCount,
              evaluated.summary.protectedCount,
              JSON.stringify(evaluated.summary.issueBreakdown),
              batchId,
            ]
          );

          if (nextProcStatus === 'HR_PROCESSED') {
            readyManifestItems.push({
              batchId,
              departmentCode: deptCode,
              departmentName: deptName,
              revisionNo: Number(batchRow.revision_no || 1),
              fileSha256: String(batchRow.file_sha256 || ''),
            });
            aggNew += evaluated.summary.newShiftsCount;
            aggReplace += evaluated.summary.replacedShiftsCount;
            aggUnchanged += evaluated.summary.unchangedCount;
            aggProtected += evaluated.summary.protectedCount;
          } else {
            issueDepartments.push({
              departmentCode: deptCode,
              departmentName: deptName,
              invalidRows: evaluated.summary.invalidRows,
            });
            aggProtected += evaluated.summary.protectedCount;
            aggIssue += evaluated.summary.invalidRows;
          }
        }

        const totalDepartments = Math.max(catalog.length, activeBatches.length);
        const notSubmittedCount = Math.max(0, totalDepartments - activeBatches.length);
        const readyBatchIds = readyManifestItems.map((m) => m.batchId);
        const dbFingerprint = await computeBatchDbFingerprint(tx.query, periodYm, readyBatchIds);

        const manifest = {
          periodYm,
          conflictPolicy: 'REPLACE_DATE',
          readySubmissions: readyManifestItems,
          dbFingerprint,
        };
        const summaryPayload = {
          departmentsTotal: totalDepartments,
          submittedCount: activeBatches.length,
          readyCount: readyManifestItems.length,
          notSubmittedCount,
          issueCount: issueDepartments.length,
          alreadyConfirmedCount,
          newShiftsCount: aggNew,
          replacedShiftsCount: aggReplace,
          unchangedCount: aggUnchanged,
          protectedCount: aggProtected,
          issueRowsCount: aggIssue,
          readyDepartments: readyManifestItems.map((r) => ({
            departmentCode: r.departmentCode,
            departmentName: r.departmentName,
            batchId: r.batchId,
          })),
          issueDepartments,
        };

        const runIns = await tx.execute(
          `INSERT INTO hr_shift_batch_runs (
            period_ym, action_type, idempotency_key, conflict_policy, status,
            manifest_json, summary_json,
            departments_total, departments_ready, departments_not_submitted, departments_issue, departments_confirmed,
            new_shifts_count, replaced_shifts_count, unchanged_count, protected_count, issue_count, triggered_by
          ) VALUES (?, 'PROCESS_ALL', NULL, 'REPLACE_DATE', 'PROCESSED', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
          [
            periodYm,
            JSON.stringify(manifest),
            JSON.stringify(summaryPayload),
            totalDepartments,
            readyManifestItems.length,
            notSubmittedCount,
            issueDepartments.length,
            aggNew,
            aggReplace,
            aggUnchanged,
            aggProtected,
            aggIssue,
            req.user!.username,
          ]
        );

        return {
          batchRunId: Number(runIns.insertId),
          summary: summaryPayload,
          impactSummary: {
            newShiftsCount: aggNew,
            replacedShiftsCount: aggReplace,
            unchangedCount: aggUnchanged,
            protectedCount: aggProtected,
            issueCount: aggIssue,
          },
        };
      });

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'HR_SHIFT_BATCH_PROCESSED',
        targetType: 'HR_SHIFT_BATCH_RUN',
        targetId: String(result.batchRunId),
        result: 'SUCCESS',
        detail: {
          periodYm,
          summary: result.summary,
          impactSummary: result.impactSummary,
        },
      });

      res.status(200).json({
        status: 'PROCESSED',
        periodYm,
        batchRunId: result.batchRunId,
        summary: result.summary,
        impactSummary: result.impactSummary,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

shiftSubmissionsRouter.post(
  '/shift-submissions/hr/confirm',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const periodYm = String(req.body?.periodYm || getDefaultPeriodYmBangkok()).trim();
      const batchRunId = Number(req.body?.batchRunId);
      const idempotencyKey = req.body?.idempotencyKey ? String(req.body.idempotencyKey).trim().slice(0, 128) : null;

      if (!isValidPeriodYm(periodYm)) {
        res.status(400).json({
          error: 'INVALID_PERIOD_YM',
          message: 'รูปแบบเดือนไม่ถูกต้อง (ต้องเป็น YYYY-MM)',
          requestId: req.requestId,
        });
        return;
      }

      if (!Number.isInteger(batchRunId) || batchRunId <= 0) {
        res.status(400).json({
          error: 'BATCH_RUN_ID_REQUIRED',
          message: 'กรุณากดประมวลผลทุกหน่วยงานก่อนยืนยันข้อมูล',
          requestId: req.requestId,
        });
        return;
      }

      const txOutcome = await dbTransaction(async (tx: DbTransactionContext) => {
        if (idempotencyKey) {
          const existingRun = await tx.query<Record<string, unknown>>(
            'SELECT * FROM hr_shift_batch_runs WHERE idempotency_key = ? LIMIT 1',
            [idempotencyKey]
          );
          if (existingRun[0]) {
            let parsedSummary: Record<string, unknown> = {};
            try {
              parsedSummary = JSON.parse(String(existingRun[0].summary_json || '{}'));
            } catch {
              parsedSummary = {};
            }
            return {
              idempotentReplay: true,
              confirmRunId: Number(existingRun[0].id),
              summary: parsedSummary,
            };
          }
        }

        const periodLock = await isPeriodClosed(`${periodYm}-01`, tx);
        if (periodLock.closed) {
          throw new SubmissionWorkflowError(
            409,
            'PERIOD_CLOSED',
            `ไม่สามารถยืนยันตารางเวรในเดือน ${periodYm} ได้เนื่องจากปิดรอบบัญชีเวลาแล้ว`
          );
        }

        const processRuns = await tx.query<Record<string, unknown>>(
          "SELECT * FROM hr_shift_batch_runs WHERE id = ? AND period_ym = ? AND action_type = 'PROCESS_ALL' LIMIT 1",
          [batchRunId, periodYm]
        );
        const processRun = processRuns[0];
        if (!processRun) {
          throw new SubmissionWorkflowError(
            404,
            'HR_BATCH_RUN_NOT_FOUND',
            'ไม่พบรอบการประมวลผลที่ระบุ กรุณากดประมวลผลทุกหน่วยงานใหม่อีกครั้ง'
          );
        }

        let manifest: {
          periodYm: string;
          readySubmissions: Array<{
            batchId: number;
            departmentCode: string;
            departmentName: string;
            revisionNo: number;
            fileSha256: string;
          }>;
          dbFingerprint: string;
        };
        try {
          manifest = JSON.parse(String(processRun.manifest_json || '{}'));
        } catch {
          throw new SubmissionWorkflowError(
            409,
            'STALE_HR_BATCH_REPROCESS_REQUIRED',
            'ข้อมูลรอบประมวลผลไม่สมบูรณ์ กรุณากดประมวลผลทุกหน่วยงานใหม่อีกครั้ง'
          );
        }

        const readyList = Array.isArray(manifest.readySubmissions) ? manifest.readySubmissions : [];
        if (readyList.length === 0) {
          throw new SubmissionWorkflowError(
            400,
            'NO_READY_DEPARTMENTS_TO_CONFIRM',
            'ไม่มีหน่วยงานที่มีสถานะพร้อมยืนยัน (HR_PROCESSED) ในรอบนี้'
          );
        }

        // Snapshot-lock verification: ensure neither submissions nor DB assignments/attendance/personnel mutated since PROCESS_ALL
        const readyIds = readyList.map((r) => Number(r.batchId));
        const liveFingerprint = await computeBatchDbFingerprint(tx.query, periodYm, readyIds);
        if (liveFingerprint !== manifest.dbFingerprint) {
          throw new SubmissionWorkflowError(
            409,
            'STALE_HR_BATCH_REPROCESS_REQUIRED',
            'ข้อมูลตารางเวร การอนุมัติเวลา หรือการส่งใหม่ของหน่วยงานมีการเปลี่ยนแปลงหลังจากประมวลผล กรุณากด "ประมวลผลทุกหน่วยงาน" ใหม่อีกครั้งก่อนยืนยัน'
          );
        }

        // Also ensure every target batch is still ACTIVE_SUBMISSION + HR_PROCESSED
        const readyPh = readyIds.map(() => '?').join(', ');
        const liveTargetBatches = await tx.query<Record<string, unknown>>(
          `SELECT id, department_code, department_name, revision_no, file_name, processing_status, active_submission_slot
           FROM shift_submission_batches
           WHERE id IN (${readyPh})`,
          readyIds
        );
        if (
          liveTargetBatches.length !== readyList.length ||
          liveTargetBatches.some(
            (b) =>
              String(b.active_submission_slot || '') !== 'ACTIVE_SUBMISSION' ||
              String(b.processing_status) !== 'HR_PROCESSED'
          )
        ) {
          throw new SubmissionWorkflowError(
            409,
            'STALE_HR_BATCH_REPROCESS_REQUIRED',
            'สถานะหน่วยงานเปลี่ยนแปลงแล้ว กรุณากด "ประมวลผลทุกหน่วยงาน" ใหม่อีกครั้ง'
          );
        }

        const allShifts = await tx.query<ShiftRow>('SELECT * FROM shifts WHERE is_active = 1');
        const shiftById = new Map<number, ShiftRow>();
        for (const s of allShifts) {
          shiftById.set(Number(s.id), s);
        }

        const confirmRunIns = await tx.execute(
          `INSERT INTO hr_shift_batch_runs (
            period_ym, action_type, idempotency_key, conflict_policy, status,
            manifest_json, summary_json,
            departments_total, departments_ready, departments_not_submitted, departments_issue, departments_confirmed,
            new_shifts_count, replaced_shifts_count, unchanged_count, protected_count, issue_count,
            triggered_by, confirmed_at
          ) VALUES (?, 'CONFIRM_READY', ?, 'REPLACE_DATE', 'CONFIRMED', ?, NULL, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, ?, CURRENT_TIMESTAMP)`,
          [
            periodYm,
            idempotencyKey,
            JSON.stringify({ sourceBatchRunId: batchRunId, readySubmissions: readyList }),
            Number(processRun.departments_total || 0),
            readyList.length,
            Number(processRun.departments_not_submitted || 0),
            Number(processRun.departments_issue || 0),
            readyList.length,
            Number(processRun.issue_count || 0),
            req.user!.username,
          ]
        );
        const confirmRunId = Number(confirmRunIns.insertId);

        let actualNew = 0;
        let actualReplaced = 0;
        let actualUnchanged = 0;
        const confirmedDepartments: Array<{
          departmentCode: string;
          departmentName: string;
          batchId: number;
          revisionNo: number;
          newShifts: number;
          replacedShifts: number;
          unchanged: number;
        }> = [];

        for (const readyMeta of readyList) {
          const bId = Number(readyMeta.batchId);
          const batchMeta = liveTargetBatches.find((b) => Number(b.id) === bId)!;
          const fileName = String(batchMeta.file_name || 'dept_schedule.xlsx');

          const rawItems = await tx.query<Record<string, unknown>>(
            'SELECT * FROM shift_submission_items WHERE batch_id = ? AND valid = 1 ORDER BY `row_number` ASC, id ASC',
            [bId]
          );

          // Group by (person_id, work_date)
          const byPersonDate = new Map<string, Array<Record<string, unknown>>>();
          for (const it of rawItems) {
            const pid = String(it.person_id).trim();
            const wd = String(it.work_date).trim();
            const key = `${pid}|${wd}`;
            const list = byPersonDate.get(key) || [];
            list.push(it);
            byPersonDate.set(key, list);
          }

          let deptNew = 0;
          let deptReplaced = 0;
          let deptUnchanged = 0;

          for (const [key, dayItems] of byPersonDate.entries()) {
            const [personId, workDate] = key.split('|');

            // Double check personnel belongs to this department and is active inside transaction
            const pCheck = await tx.query<{ department_code: string | null; is_active: number }>(
              'SELECT department_code, is_active FROM personnel WHERE person_id = ? LIMIT 1',
              [personId]
            );
            if (
              !pCheck[0] ||
              Number(pCheck[0].is_active) !== 1 ||
              String(pCheck[0].department_code || '').trim() !== readyMeta.departmentCode
            ) {
              throw new SubmissionWorkflowError(
                409,
                'CROSS_DEPARTMENT_OR_INACTIVE_PERSONNEL',
                `บุคลากร ${personId} ไม่อยู่ในหน่วยงาน ${readyMeta.departmentName} หรือพ้นสภาพการใช้งานแล้ว`
              );
            }

            const existingActive = await tx.query<ExistingAssignmentRow>(
              `SELECT id, person_id, shift_id, work_date, snapshot_shift_code, snapshot_shift_name,
                      snapshot_start_time, snapshot_end_time, snapshot_is_cross_midnight, status
               FROM shift_assignments
               WHERE person_id = ? AND work_date = ? AND status = 'ACTIVE'`,
              [personId, workDate]
            );

            const isAllOff = dayItems.every((it) => Number(it.is_clear_day_off || 0) === 1);
            const existingSig = existingActive
              .map((ex) => Number(ex.shift_id))
              .sort((a, b) => a - b)
              .join(',');
            const targetShiftIds = dayItems
              .filter((it) => Number(it.is_clear_day_off || 0) !== 1 && it.shift_id !== null)
              .map((it) => Number(it.shift_id))
              .sort((a, b) => a - b);
            const targetSig = targetShiftIds.join(',');

            const existingOv = await tx.query<{ override_state: string }>(
              'SELECT override_state FROM shift_daily_overrides WHERE person_id = ? AND work_date = ? LIMIT 1',
              [personId, workDate]
            );
            const alreadyCleared =
              existingActive.length === 0 && existingOv[0]?.override_state === 'CLEARED_ALL_SHIFTS';

            if ((isAllOff && alreadyCleared) || (!isAllOff && existingActive.length > 0 && existingSig === targetSig)) {
              deptUnchanged += dayItems.length;
              continue;
            }

            if (existingActive.length > 0) {
              if (await isAttendanceProtectedForShiftCancelInTx(tx, personId, workDate)) {
                throw new SubmissionWorkflowError(
                  409,
                  'VERIFIED_ATTENDANCE_PROTECTED',
                  `ไม่สามารถแทนที่กะของ ${personId} วันที่ ${workDate} ได้ เนื่องจากผลการลงเวลาได้รับอนุมัติแล้วหรือถูกล็อกงวด`
                );
              }
              for (const ex of existingActive) {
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
                    personId,
                    workDate,
                    ex.snapshot_shift_code,
                    isAllOff
                      ? `กำหนดวันหยุด (OFF) จากตารางเวรหน่วยงาน ${readyMeta.departmentName} (${fileName})`
                      : `แทนที่กะเดิม (REPLACE_DATE) จากการยืนยันตารางเวรหน่วยงาน ${readyMeta.departmentName} (${fileName})`,
                    req.user!.username,
                  ]
                );
              }
            }

            if (isAllOff) {
              await upsertDailyOverrideRecord(tx.execute, tx.query, {
                personId,
                workDate,
                overrideState: 'CLEARED_ALL_SHIFTS',
                reason: String(dayItems[0]?.note || '') || `วันหยุด (OFF) จากตารางเวรหน่วยงาน ${readyMeta.departmentName}`,
                actorUsername: req.user!.username,
              });
              if (existingActive.length > 0) deptReplaced += 1;
              else deptNew += 1;
            } else {
              for (const it of dayItems) {
                const shift = shiftById.get(Number(it.shift_id));
                if (!shift) {
                  throw new SubmissionWorkflowError(
                    409,
                    'SHIFT_TEMPLATE_NOT_ACTIVE',
                    `แม่แบบกะ ${String(it.shift_code)} ถูกปิดใช้งานแล้ว กรุณาประมวลผลใหม่`
                  );
                }
                await tx.execute(
                  `INSERT INTO shift_assignments (
                    person_id, shift_id, work_date, snapshot_shift_code, snapshot_shift_name,
                    snapshot_start_time, snapshot_end_time, snapshot_grace_minutes, snapshot_cutoff_time,
                    snapshot_is_cross_midnight, status, assigned_by
                  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?)`,
                  [
                    personId,
                    shift.id,
                    workDate,
                    shift.shift_code,
                    shift.shift_name,
                    shift.start_time,
                    shift.end_time,
                    shift.grace_minutes,
                    shift.cutoff_time,
                    shift.is_cross_midnight,
                    req.user!.username,
                  ]
                );
                if (existingActive.length > 0) deptReplaced += 1;
                else deptNew += 1;
              }
              await upsertDailyOverrideRecord(tx.execute, tx.query, {
                personId,
                workDate,
                overrideState: 'CUSTOM_ASSIGNED',
                reason: `นำเข้าตารางเวรหน่วยงาน ${readyMeta.departmentName} (รอบ #${confirmRunId})`,
                actorUsername: req.user!.username,
              });
            }
          }

          actualNew += deptNew;
          actualReplaced += deptReplaced;
          actualUnchanged += deptUnchanged;

          await tx.execute(
            `INSERT INTO shift_import_logs (
              filename, total_rows, valid_rows, invalid_rows, imported_count, skipped_count, imported_by, summary_json
            ) VALUES (?, ?, ?, 0, ?, 0, ?, ?)`,
            [
              `[${readyMeta.departmentCode}] ${fileName}`,
              rawItems.length,
              rawItems.length,
              deptNew + deptReplaced,
              req.user!.username,
              JSON.stringify({
                source: 'DEPARTMENT_SHIFT_WORKFLOW_V12',
                confirmRunId,
                batchId: bId,
                departmentCode: readyMeta.departmentCode,
                newShifts: deptNew,
                replacedShifts: deptReplaced,
                unchanged: deptUnchanged,
              }),
            ]
          );

          await tx.execute(
            `UPDATE shift_submission_batches
             SET processing_status = 'CONFIRMED',
                 confirmed_at = CURRENT_TIMESTAMP,
                 confirmed_by = ?,
                 hr_batch_run_id = ?,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            [req.user!.username, confirmRunId, bId]
          );

          confirmedDepartments.push({
            departmentCode: readyMeta.departmentCode,
            departmentName: readyMeta.departmentName,
            batchId: bId,
            revisionNo: Number(readyMeta.revisionNo || 1),
            newShifts: deptNew,
            replacedShifts: deptReplaced,
            unchanged: deptUnchanged,
          });
        }

        const finalSummary = {
          sourceBatchRunId: batchRunId,
          departmentsTotal: Number(processRun.departments_total || 0),
          confirmedDepartmentsCount: confirmedDepartments.length,
          skippedNotSubmittedCount: Number(processRun.departments_not_submitted || 0),
          skippedIssueCount: Number(processRun.departments_issue || 0),
          newShiftsCount: actualNew,
          replacedShiftsCount: actualReplaced,
          unchangedCount: actualUnchanged,
          protectedCount: Number(processRun.protected_count || 0),
          confirmedDepartments,
        };

        await tx.execute(
          `UPDATE hr_shift_batch_runs
           SET summary_json = ?,
               new_shifts_count = ?,
               replaced_shifts_count = ?,
               unchanged_count = ?
           WHERE id = ?`,
          [JSON.stringify(finalSummary), actualNew, actualReplaced, actualUnchanged, confirmRunId]
        );

        return {
          idempotentReplay: false,
          confirmRunId,
          summary: finalSummary,
        };
      });

      if (!txOutcome.idempotentReplay) {
        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'HR_SHIFT_BATCH_CONFIRMED',
          targetType: 'HR_SHIFT_BATCH_RUN',
          targetId: String(txOutcome.confirmRunId),
          result: 'SUCCESS',
          detail: {
            periodYm,
            confirmRunId: txOutcome.confirmRunId,
            summary: txOutcome.summary,
          },
        });
      }

      res.status(200).json({
        status: 'CONFIRMED',
        periodYm,
        idempotentReplay: txOutcome.idempotentReplay,
        confirmRunId: txOutcome.confirmRunId,
        summary: txOutcome.summary,
        requestId: req.requestId,
      });
    } catch (err: unknown) {
      if (err instanceof SubmissionWorkflowError) {
        res.status(err.statusCode).json({
          error: err.code,
          message: err.message,
          ...(err.detail || {}),
          requestId: req.requestId,
        });
        return;
      }
      next(err);
    }
  }
);

shiftSubmissionsRouter.get(
  '/shift-submissions/hr/history',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const periodYm = req.query.periodYm ? String(req.query.periodYm).trim() : '';
      if (periodYm && !isValidPeriodYm(periodYm)) {
        res.status(400).json({
          error: 'INVALID_PERIOD_YM',
          message: 'รูปแบบเดือนไม่ถูกต้อง (ต้องเป็น YYYY-MM)',
          requestId: req.requestId,
        });
        return;
      }

      const runs = await dbQuery<Record<string, unknown>>(
        periodYm
          ? "SELECT * FROM hr_shift_batch_runs WHERE period_ym = ? AND action_type = 'CONFIRM_READY' ORDER BY id DESC LIMIT 50"
          : "SELECT * FROM hr_shift_batch_runs WHERE action_type = 'CONFIRM_READY' ORDER BY id DESC LIMIT 50",
        periodYm ? [periodYm] : []
      );

      const batches = await dbQuery<Record<string, unknown>>(
        periodYm
          ? `SELECT * FROM shift_submission_batches
             WHERE period_ym = ? AND status NOT IN ('DRAFT_PROCESSED', 'DRAFT_ISSUE')
             ORDER BY id DESC LIMIT 100`
          : `SELECT * FROM shift_submission_batches
             WHERE status NOT IN ('DRAFT_PROCESSED', 'DRAFT_ISSUE')
             ORDER BY id DESC LIMIT 100`,
        periodYm ? [periodYm] : []
      );

      res.json({
        confirmRuns: runs.map((r) => {
          let summary: Record<string, unknown> | null = null;
          if (typeof r.summary_json === 'string' && r.summary_json.trim()) {
            try {
              summary = JSON.parse(r.summary_json);
            } catch {
              summary = null;
            }
          }
          return {
            id: Number(r.id),
            periodYm: String(r.period_ym),
            actionType: String(r.action_type),
            status: String(r.status),
            departmentsTotal: Number(r.departments_total || 0),
            departmentsReady: Number(r.departments_ready || 0),
            departmentsNotSubmitted: Number(r.departments_not_submitted || 0),
            departmentsIssue: Number(r.departments_issue || 0),
            departmentsConfirmed: Number(r.departments_confirmed || 0),
            newShiftsCount: Number(r.new_shifts_count || 0),
            replacedShiftsCount: Number(r.replaced_shifts_count || 0),
            unchangedCount: Number(r.unchanged_count || 0),
            protectedCount: Number(r.protected_count || 0),
            issueCount: Number(r.issue_count || 0),
            triggeredBy: String(r.triggered_by || ''),
            confirmedAt: r.confirmed_at ? String(r.confirmed_at) : null,
            createdAt: r.created_at ? String(r.created_at) : null,
            summary,
          };
        }),
        submissions: batches.map(summarizeBatchRow),
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// 6. Get Detailed Result of a Specific Submission / Draft Batch
// ============================================================================
shiftSubmissionsRouter.get('/shift-submissions/:id/result', requireAuth, async (req, res, next) => {
  try {
    const batchId = Number(req.params.id);
    if (!Number.isInteger(batchId) || batchId <= 0) {
      res.status(400).json({ error: 'INVALID_BATCH_ID', message: 'รหัสรอบส่งไม่ถูกต้อง', requestId: req.requestId });
      return;
    }

    const batchRows = await dbQuery<Record<string, unknown>>(
      'SELECT * FROM shift_submission_batches WHERE id = ? LIMIT 1',
      [batchId]
    );
    const batchRaw = batchRows[0];
    if (!batchRaw) {
      res.status(404).json({ error: 'BATCH_NOT_FOUND', message: 'ไม่พบข้อมูลรอบส่งที่ต้องการ', requestId: req.requestId });
      return;
    }

    const isHrOrAdmin = req.user!.role === 'ADMIN' || req.user!.role === 'RESPONSIBLE_STAFF';
    if (!isHrOrAdmin) {
      const dept = await requireDepartmentSubmitAccess(req, res);
      if (!dept) return;
      if (String(batchRaw.department_code) !== dept.departmentCode) {
        res.status(403).json({
          error: 'FORBIDDEN_CROSS_DEPARTMENT',
          message: 'ไม่มีสิทธิ์เข้าถึงผลการประมวลผลของหน่วยงานอื่น',
          requestId: req.requestId,
        });
        return;
      }
    }

    const rawItems = await dbQuery<Record<string, unknown>>(
      'SELECT * FROM shift_submission_items WHERE batch_id = ? ORDER BY `row_number` ASC, id ASC',
      [batchId]
    );

    const batch = summarizeBatchRow(batchRaw);
    const items = rawItems.map(summarizeItemRow);
    const invalidItems = items.filter((i) => !i.valid);

    res.json({
      batch,
      items,
      invalidItems,
      canSubmitToHr: batch.status === 'DRAFT_PROCESSED' && batch.invalidRows === 0,
      requestId: req.requestId,
    });
  } catch (err) {
    next(err);
  }
});
