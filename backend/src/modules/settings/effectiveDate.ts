/**
 * ============================================================================
 * โมดูลจัดการวันเริ่มใช้งานระบบจริง (System Effective Date Policy — REQ-04)
 * ไฟล์: backend/src/modules/settings/effectiveDate.ts
 * ============================================================================
 * นโยบายหลัก:
 * - ค่าตั้งต้น: '2026-10-01' (1 ตุลาคม 2569 / เริ่มต้นปีงบประมาณ 2570, Asia/Bangkok)
 * - ซ่อนข้อมูลลงเวลาก่อนวันเริ่มใช้งานจริงออกจากหน้าปฏิบัติงาน รายงาน และส่งออก
 * - งดประมวลผล Attendance Processing / Default Shift / Historical Mapping ก่อนวันเริ่มใช้งานจริง
 * - รักษาข้อมูลต้นฉบับทั้งหมด (raw_scans, attendance เดิม, audit logs) ห้ามลบ/TRUNCATE/DROP เด็ดขาด
 * - เปลี่ยนแปลงค่าได้เฉพาะ ADMIN พร้อม Impact Preview + Password Reauthentication + Audit Log
 */

import { Router } from 'express';
import {
  DatabaseUnavailableError,
  dbTransaction,
  dbQuery,
  listExistingTableNames,
  type DbTransactionContext,
} from '../../database/adapter.ts';
import { requireAuth, requireRoles } from '../../middleware/auth.ts';
import { verifyActorReauthentication } from '../auth/reauth.ts';
import { writeAuditLog } from '../audit/service.ts';
import { isValidGregorianYmd, resolverNormalizeYmd } from '../shifts/resolver.ts';

export const effectiveDateRouter = Router();

export const DEFAULT_SYSTEM_EFFECTIVE_DATE = '2026-10-01';
export const SETTING_KEY_EFFECTIVE_DATE = 'system_effective_date';
export const SETTING_KEY_HIDE_PRE_EFFECTIVE = 'hide_pre_effective_attendance_data';
export const SETTING_KEY_EXCLUDE_PRE_EFFECTIVE = 'exclude_pre_effective_attendance_processing';

const THAI_FULL_MONTHS = [
  'มกราคม',
  'กุมภาพันธ์',
  'มีนาคม',
  'เมษายน',
  'พฤษภาคม',
  'มิถุนายน',
  'กรกฎาคม',
  'สิงหาคม',
  'กันยายน',
  'ตุลาคม',
  'พฤศจิกายน',
  'ธันวาคม',
];

export interface SystemEffectiveDatePolicy {
  effectiveDate: string;
  hidePreEffectiveData: boolean;
  excludePreEffectiveProcessing: boolean;
  effectiveDateThaiLabel: string;
  initialFiscalYearBe: number;
  source: 'DB' | 'DEFAULT';
  updatedBy: string | null;
  updatedAt: string | null;
}

export function getFiscalYearBeForYmd(ymd: string): number {
  const norm = resolverNormalizeYmd(ymd);
  const [yStr, mStr] = norm.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) {
    return 2570;
  }
  return m >= 10 ? y + 544 : y + 543;
}

export function formatThaiFullDateLabel(ymd: string): string {
  const norm = resolverNormalizeYmd(ymd);
  const [yStr, mStr, dStr] = norm.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (!y || m < 1 || m > 12 || !d) return norm;
  return `${d} ${THAI_FULL_MONTHS[m - 1]} ${y + 543}`;
}

function parseBooleanSetting(raw: unknown, defaultVal: boolean): boolean {
  if (raw === undefined || raw === null || raw === '') return defaultVal;
  const s = String(raw).trim().toLowerCase();
  if (s === '1' || s === 'true' || s === 'yes' || s === 'on') return true;
  if (s === '0' || s === 'false' || s === 'no' || s === 'off') return false;
  return defaultVal;
}

export function isValidEffectiveDateInput(ymd: string): boolean {
  if (!isValidGregorianYmd(ymd)) return false;
  return ymd >= '2000-01-01' && ymd <= '2100-12-31';
}

export async function getSystemEffectiveDatePolicy(): Promise<SystemEffectiveDatePolicy> {
  let effectiveDate = DEFAULT_SYSTEM_EFFECTIVE_DATE;
  let hidePreEffectiveData = true;
  let excludePreEffectiveProcessing = true;
  let source: 'DB' | 'DEFAULT' = 'DEFAULT';
  let updatedBy: string | null = null;
  let updatedAt: string | null = null;

  try {
    const rows = await dbQuery<{
      setting_key: string;
      setting_value: string;
      updated_by: string | null;
      updated_at: string | null;
    }>(
      `SELECT setting_key, setting_value, updated_by, updated_at
       FROM attendance_settings
       WHERE setting_key IN (?, ?, ?)`,
      [SETTING_KEY_EFFECTIVE_DATE, SETTING_KEY_HIDE_PRE_EFFECTIVE, SETTING_KEY_EXCLUDE_PRE_EFFECTIVE]
    );

    for (const row of rows) {
      if (row.setting_key === SETTING_KEY_EFFECTIVE_DATE) {
        const candidate = resolverNormalizeYmd(row.setting_value);
        if (isValidEffectiveDateInput(candidate)) {
          effectiveDate = candidate;
          source = 'DB';
          updatedBy = row.updated_by || null;
          updatedAt = row.updated_at ? String(row.updated_at) : null;
        }
      } else if (row.setting_key === SETTING_KEY_HIDE_PRE_EFFECTIVE) {
        hidePreEffectiveData = parseBooleanSetting(row.setting_value, true);
      } else if (row.setting_key === SETTING_KEY_EXCLUDE_PRE_EFFECTIVE) {
        excludePreEffectiveProcessing = parseBooleanSetting(row.setting_value, true);
      }
    }
  } catch (err: unknown) {
    if (err instanceof DatabaseUnavailableError) {
      throw err;
    }
    const existingTables = await listExistingTableNames();
    if (existingTables.has('attendance_settings')) {
      throw err;
    }
    // Fallback cleanly to default policy only if attendance_settings does not yet exist (pre-migration startup)
  }

  return {
    effectiveDate,
    hidePreEffectiveData,
    excludePreEffectiveProcessing,
    effectiveDateThaiLabel: formatThaiFullDateLabel(effectiveDate),
    initialFiscalYearBe: getFiscalYearBeForYmd(effectiveDate),
    source,
    updatedBy,
    updatedAt,
  };
}

export function applyEffectiveDateRangeGuard(
  dateFrom: string,
  dateTo: string,
  policy: SystemEffectiveDatePolicy,
  mode: 'HIDE' | 'PROCESS' = 'HIDE'
): {
  effectiveFrom: string;
  effectiveTo: string;
  clamped: boolean;
  fullyExcluded: boolean;
  effectiveDate: string;
} {
  const normFrom = resolverNormalizeYmd(dateFrom);
  const normTo = resolverNormalizeYmd(dateTo);
  const enabled = mode === 'HIDE' ? policy.hidePreEffectiveData : policy.excludePreEffectiveProcessing;

  if (!enabled) {
    return {
      effectiveFrom: normFrom,
      effectiveTo: normTo,
      clamped: false,
      fullyExcluded: false,
      effectiveDate: policy.effectiveDate,
    };
  }

  if (normTo < policy.effectiveDate) {
    return {
      effectiveFrom: policy.effectiveDate,
      effectiveTo: policy.effectiveDate,
      clamped: true,
      fullyExcluded: true,
      effectiveDate: policy.effectiveDate,
    };
  }

  if (normFrom < policy.effectiveDate) {
    return {
      effectiveFrom: policy.effectiveDate,
      effectiveTo: normTo,
      clamped: true,
      fullyExcluded: false,
      effectiveDate: policy.effectiveDate,
    };
  }

  return {
    effectiveFrom: normFrom,
    effectiveTo: normTo,
    clamped: false,
    fullyExcluded: false,
    effectiveDate: policy.effectiveDate,
  };
}

async function upsertSettingKeyTx(
  tx: DbTransactionContext,
  key: string,
  value: string,
  description: string,
  actorUsername: string
): Promise<void> {
  const existing = await tx.query<{ setting_key: string }>(
    'SELECT setting_key FROM attendance_settings WHERE setting_key = ? LIMIT 1',
    [key]
  );
  if (existing.length === 0) {
    await tx.execute(
      `INSERT INTO attendance_settings (setting_key, setting_value, description, updated_by)
       VALUES (?, ?, ?, ?)`,
      [key, value, description, actorUsername]
    );
  } else {
    await tx.execute(
      `UPDATE attendance_settings
       SET setting_value = ?, description = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
       WHERE setting_key = ?`,
      [value, description, actorUsername, key]
    );
  }
}

async function computeEffectiveDateImpactCounts(candidateDate: string): Promise<{
  preEffectiveAttendanceCount: number;
  preEffectiveShiftAssignmentCount: number;
  preEffectiveRawScanCount: number;
  fromEffectiveAttendanceCount: number;
  fromEffectiveRawScanCount: number;
  preservedAllOriginalRecords: boolean;
}> {
  const [attBeforeRows, attAfterRows, shiftBeforeRows, rawBeforeRows, rawAfterRows] =
    await Promise.all([
      dbQuery<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM attendance WHERE work_date < ?',
        [candidateDate]
      ),
      dbQuery<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM attendance WHERE work_date >= ?',
        [candidateDate]
      ),
      dbQuery<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM shift_assignments WHERE work_date < ? AND status = 'ACTIVE'",
        [candidateDate]
      ),
      dbQuery<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM raw_scans WHERE canonical_bkk_time < ?',
        [`${candidateDate} 00:00:00`]
      ),
      dbQuery<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM raw_scans WHERE canonical_bkk_time >= ?',
        [`${candidateDate} 00:00:00`]
      ),
    ]);

  return {
    preEffectiveAttendanceCount: Number(attBeforeRows[0]?.cnt || 0),
    preEffectiveShiftAssignmentCount: Number(shiftBeforeRows[0]?.cnt || 0),
    preEffectiveRawScanCount: Number(rawBeforeRows[0]?.cnt || 0),
    fromEffectiveAttendanceCount: Number(attAfterRows[0]?.cnt || 0),
    fromEffectiveRawScanCount: Number(rawAfterRows[0]?.cnt || 0),
    preservedAllOriginalRecords: true,
  };
}

// Non-sensitive policy endpoint for all authenticated roles (used for PeriodFilterBar & lower-bound guard)
effectiveDateRouter.get('/attendance/effective-date-policy', requireAuth, async (_req, res, next) => {
  try {
    const policy = await getSystemEffectiveDatePolicy();
    res.json({
      effectiveDate: policy.effectiveDate,
      hidePreEffectiveData: policy.hidePreEffectiveData,
      excludePreEffectiveProcessing: policy.excludePreEffectiveProcessing,
      effectiveDateThaiLabel: policy.effectiveDateThaiLabel,
      initialFiscalYearBe: policy.initialFiscalYearBe,
    });
  } catch (err) {
    next(err);
  }
});

// ADMIN view of System Effective Date & current pre-effective impact
effectiveDateRouter.get(
  '/attendance/system-effective-date',
  requireAuth,
  requireRoles('ADMIN'),
  async (_req, res, next) => {
    try {
      const policy = await getSystemEffectiveDatePolicy();
      const impact = await computeEffectiveDateImpactCounts(policy.effectiveDate);
      res.json({
        policy,
        impact,
      });
    } catch (err) {
      next(err);
    }
  }
);

// ADMIN read-only preview before changing System Effective Date
effectiveDateRouter.post(
  '/attendance/system-effective-date/preview',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const candidateDate = resolverNormalizeYmd(req.body?.systemEffectiveDate || req.body?.effectiveDate);
      if (!isValidEffectiveDateInput(candidateDate)) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'กรุณาระบุวันเริ่มใช้งานระบบจริงในรูปแบบ YYYY-MM-DD (ระหว่าง 2000-01-01 ถึง 2100-12-31)',
          requestId: req.requestId,
        });
        return;
      }

      const currentPolicy = await getSystemEffectiveDatePolicy();
      const hidePreEffectiveData =
        req.body?.hidePreEffectiveData !== undefined
          ? parseBooleanSetting(req.body.hidePreEffectiveData, true)
          : currentPolicy.hidePreEffectiveData;
      const excludePreEffectiveProcessing =
        req.body?.excludePreEffectiveProcessing !== undefined
          ? parseBooleanSetting(req.body.excludePreEffectiveProcessing, true)
          : currentPolicy.excludePreEffectiveProcessing;
      const impact = await computeEffectiveDateImpactCounts(candidateDate);

      res.json({
        currentEffectiveDate: currentPolicy.effectiveDate,
        proposedEffectiveDate: candidateDate,
        proposedEffectiveDateThaiLabel: formatThaiFullDateLabel(candidateDate),
        proposedInitialFiscalYearBe: getFiscalYearBeForYmd(candidateDate),
        hidePreEffectiveData,
        excludePreEffectiveProcessing,
        impact,
        nonDestructiveGuarantee:
          'ข้อมูลเดิมทั้งหมดในตาราง raw_scans, attendance และประวัติระบบจะถูกเก็บรักษาไว้ครบถ้วน ไม่มีการลบข้อมูลใดๆ',
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

// ADMIN update System Effective Date (Password Reauthentication + Audit Log required)
effectiveDateRouter.put(
  '/attendance/system-effective-date',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const candidateDate = resolverNormalizeYmd(req.body?.systemEffectiveDate || req.body?.effectiveDate);
      if (!isValidEffectiveDateInput(candidateDate)) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'กรุณาระบุวันเริ่มใช้งานระบบจริงในรูปแบบ YYYY-MM-DD (ระหว่าง 2000-01-01 ถึง 2100-12-31)',
          requestId: req.requestId,
        });
        return;
      }

      const reauth = await verifyActorReauthentication({
        userId: req.user!.id,
        username: req.user!.username,
        role: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        requestId: req.requestId,
        operationName: 'SYSTEM_EFFECTIVE_DATE_UPDATE',
        targetType: 'ATTENDANCE_SETTINGS',
        targetId: SETTING_KEY_EFFECTIVE_DATE,
        confirmPassword: req.body?.confirmPassword,
        impactAcknowledged: req.body?.impactAcknowledged === true,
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

      const previousPolicy = await getSystemEffectiveDatePolicy();
      const hidePreEffectiveData = parseBooleanSetting(
        req.body?.hidePreEffectiveData,
        previousPolicy.hidePreEffectiveData
      );
      const excludePreEffectiveProcessing = parseBooleanSetting(
        req.body?.excludePreEffectiveProcessing,
        previousPolicy.excludePreEffectiveProcessing
      );

      await dbTransaction(async (tx) => {
        await upsertSettingKeyTx(
          tx,
          SETTING_KEY_EFFECTIVE_DATE,
          candidateDate,
          'วันเริ่มใช้งานระบบลงเวลาปฏิบัติงานจริง (YYYY-MM-DD, Asia/Bangkok)',
          req.user!.username
        );
        await upsertSettingKeyTx(
          tx,
          SETTING_KEY_HIDE_PRE_EFFECTIVE,
          hidePreEffectiveData ? '1' : '0',
          'ซ่อนข้อมูลลงเวลาก่อนวันเริ่มใช้งานจริงออกจากหน้าปฏิบัติงานและรายงาน (1=ซ่อน, 0=แสดง)',
          req.user!.username
        );
        await upsertSettingKeyTx(
          tx,
          SETTING_KEY_EXCLUDE_PRE_EFFECTIVE,
          excludePreEffectiveProcessing ? '1' : '0',
          'งดประมวลผล Attendance / Default Shift / Historical Mapping ก่อนวันเริ่มใช้งานจริง (1=งด, 0=ประมวลผล)',
          req.user!.username
        );
      });

      const updatedPolicy = await getSystemEffectiveDatePolicy();
      const impact = await computeEffectiveDateImpactCounts(updatedPolicy.effectiveDate);

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'SYSTEM_EFFECTIVE_DATE_UPDATED',
        targetType: 'ATTENDANCE_SETTINGS',
        targetId: SETTING_KEY_EFFECTIVE_DATE,
        result: 'SUCCESS',
        detail: {
          previousEffectiveDate: previousPolicy.effectiveDate,
          newEffectiveDate: updatedPolicy.effectiveDate,
          previousHidePreEffectiveData: previousPolicy.hidePreEffectiveData,
          newHidePreEffectiveData: updatedPolicy.hidePreEffectiveData,
          previousExcludePreEffectiveProcessing: previousPolicy.excludePreEffectiveProcessing,
          newExcludePreEffectiveProcessing: updatedPolicy.excludePreEffectiveProcessing,
          impact,
        },
      });

      res.json({
        status: 'UPDATED',
        policy: updatedPolicy,
        impact,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);
