/**
 * ============================================================================
 * Work Schedule Policy Service & Routes (Hierarchy, Overlap Check, History & Legacy Transition)
 * File: backend/src/modules/shifts/workPolicyService.ts
 * ============================================================================
 */

import crypto from 'crypto';
import { Router } from 'express';
import {
  dbQuery,
  dbTransaction,
  type DbTransactionContext,
} from '../../database/adapter.ts';
import { requireAuth, requireRoles } from '../../middleware/auth.ts';
import { getCurrentBangkokDateParts } from '../../utils/crypto.ts';
import { writeAuditLog } from '../audit/service.ts';
import { listAllClosedPeriods } from '../periods/lock.ts';
import {
  isValidGregorianYmd,
  loadActiveWorkSchedulePolicies,
  normalizeWorkdaysCsv,
  resolveWorkPolicyHierarchy,
  resolverNormalizePersonnelTypeCode,
  resolverNormalizeYmd,
  type PolicyScopeLevel,
  type WorkScheduleMode,
  type WorkSchedulePolicyRow,
} from './resolver.ts';

export const workPoliciesRouter = Router();

const ALLOWED_SCOPE_LEVELS = new Set<PolicyScopeLevel>(['HOSPITAL', 'DEPARTMENT', 'PERSONNEL']);
const ALLOWED_SCHEDULE_MODES = new Set<WorkScheduleMode>(['FIXED', 'SHIFT', 'LEGACY_UNCONFIRMED']);

interface PolicyInputValidationResult {
  error?: string;
  scopeLevel: PolicyScopeLevel;
  departmentName: string | null;
  personId: string | null;
  scheduleMode: WorkScheduleMode;
  defaultShiftId: number | null;
  workdays: string;
  respectHospitalHolidays: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  notes: string | null;
}

function validatePolicyInput(rawBody: Record<string, unknown>): PolicyInputValidationResult {
  const scopeLevel = String(rawBody?.scopeLevel || 'DEPARTMENT').trim().toUpperCase() as PolicyScopeLevel;
  const departmentName = rawBody?.departmentName ? String(rawBody.departmentName).trim() : null;
  const personId = rawBody?.personId ? String(rawBody.personId).trim() : null;
  const scheduleMode = String(rawBody?.scheduleMode || 'FIXED').trim().toUpperCase() as WorkScheduleMode;
  const defaultShiftIdRaw =
    rawBody?.defaultShiftId !== undefined && rawBody?.defaultShiftId !== null && rawBody?.defaultShiftId !== ''
      ? Number(rawBody.defaultShiftId)
      : null;
  const workdays =
    scheduleMode === 'SHIFT'
      ? ''
      : normalizeWorkdaysCsv(rawBody?.workdays, '1,2,3,4,5');
  const respectHospitalHolidays =
    scheduleMode === 'SHIFT'
      ? 0
      : rawBody?.respectHospitalHolidays === false || rawBody?.respectHospitalHolidays === 0
        ? 0
        : 1;
  const effectiveFrom = resolverNormalizeYmd(
    rawBody?.effectiveFrom || getCurrentBangkokDateParts().todayYmd
  );
  const rawEffTo = rawBody?.effectiveTo !== undefined && rawBody?.effectiveTo !== null && String(rawBody.effectiveTo).trim() !== ''
    ? resolverNormalizeYmd(rawBody.effectiveTo)
    : null;
  const notes = rawBody?.notes ? String(rawBody.notes).trim().slice(0, 500) : null;

  const base: PolicyInputValidationResult = {
    scopeLevel,
    departmentName: scopeLevel === 'DEPARTMENT' ? departmentName : null,
    personId: scopeLevel === 'PERSONNEL' ? personId : null,
    scheduleMode,
    defaultShiftId: scheduleMode === 'FIXED' ? defaultShiftIdRaw : null,
    workdays,
    respectHospitalHolidays,
    effectiveFrom,
    effectiveTo: rawEffTo,
    notes,
  };

  if (!ALLOWED_SCOPE_LEVELS.has(scopeLevel)) {
    return { ...base, error: 'ระดับนโยบายต้องเป็น HOSPITAL, DEPARTMENT หรือ PERSONNEL เท่านั้น' };
  }
  if (scopeLevel === 'DEPARTMENT' && !departmentName) {
    return { ...base, error: 'กรุณาระบุชื่อหน่วยงานสำหรับนโยบายระดับหน่วยงาน' };
  }
  if (scopeLevel === 'PERSONNEL' && !personId) {
    return { ...base, error: 'กรุณาระบุรหัสบุคลากรสำหรับนโยบายระดับรายบุคคล' };
  }
  if (!ALLOWED_SCHEDULE_MODES.has(scheduleMode)) {
    return { ...base, error: 'รูปแบบการทำงานต้องเป็น FIXED, SHIFT หรือ LEGACY_UNCONFIRMED' };
  }
  if (!isValidGregorianYmd(effectiveFrom)) {
    return { ...base, error: 'วันที่มีผลบังคับใช้ (effectiveFrom) ไม่ถูกต้องตามปฏิทิน' };
  }
  if (rawEffTo && !isValidGregorianYmd(rawEffTo)) {
    return { ...base, error: 'วันที่สิ้นสุดผลบังคับใช้ (effectiveTo) ไม่ถูกต้องตามปฏิทิน' };
  }
  if (rawEffTo && rawEffTo < effectiveFrom) {
    return { ...base, error: 'วันที่สิ้นสุดผลบังคับใช้ต้องไม่น้อยกว่าวันที่มีผลเริ่มต้น' };
  }
  if (scheduleMode === 'FIXED') {
    if (!defaultShiftIdRaw || !Number.isInteger(defaultShiftIdRaw) || defaultShiftIdRaw <= 0) {
      return { ...base, error: 'โหมดทำงานปกติ/เวลาคงที่ (FIXED) จำเป็นต้องเลือกแม่แบบกะเริ่มต้น' };
    }
    if (!workdays) {
      return { ...base, error: 'โหมดทำงานปกติ/เวลาคงที่ (FIXED) จำเป็นต้องเลือกวันทำงานประจำสัปดาห์อย่างน้อย 1 วัน' };
    }
  }

  return base;
}

export function policyIntervalsOverlap(
  startA: string,
  endA: string | null,
  startB: string,
  endB: string | null
): boolean {
  const eA = endA || '9999-12-31';
  const eB = endB || '9999-12-31';
  return startA <= eB && startB <= eA;
}

export function findOverlappingScopePolicies(params: {
  policies: readonly WorkSchedulePolicyRow[];
  scopeLevel: PolicyScopeLevel;
  departmentName: string | null;
  personId: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  excludePolicyId?: number;
}): WorkSchedulePolicyRow[] {
  return params.policies.filter((p) => {
    if (Number(p.is_active ?? 1) !== 1) return false;
    if (params.excludePolicyId && Number(p.id) === Number(params.excludePolicyId)) return false;
    if (p.scope_level !== params.scopeLevel) return false;
    if (params.scopeLevel === 'DEPARTMENT' && (p.department_name || '') !== (params.departmentName || '')) {
      return false;
    }
    if (params.scopeLevel === 'PERSONNEL' && (p.person_id || '') !== (params.personId || '')) {
      return false;
    }
    return policyIntervalsOverlap(
      params.effectiveFrom,
      params.effectiveTo,
      p.effective_from,
      p.effective_to
    );
  });
}

function getMonthEndYmd(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${ym}-${String(lastDay).padStart(2, '0')}`;
}

async function findOverlappingClosedPeriodsForRange(
  effectiveFrom: string,
  effectiveTo: string | null,
  tx?: DbTransactionContext
): Promise<{ closedPeriods: string[]; overlapping: string[]; lastClosedMonthEnd: string | null }> {
  const closedPeriods = await listAllClosedPeriods(tx);
  const overlapping = closedPeriods.filter((ym) =>
    policyIntervalsOverlap(effectiveFrom, effectiveTo, `${ym}-01`, getMonthEndYmd(ym))
  );
  const lastClosedMonthEnd =
    closedPeriods.length > 0 ? getMonthEndYmd(closedPeriods[closedPeriods.length - 1]) : null;
  return { closedPeriods, overlapping, lastClosedMonthEnd };
}

function computePolicyPreviewDigest(params: {
  draft: Omit<PolicyInputValidationResult, 'error'>;
  overlaps: readonly WorkSchedulePolicyRow[];
  targetPolicy?: WorkSchedulePolicyRow | null;
}): string {
  const canonical = {
    scopeLevel: params.draft.scopeLevel,
    departmentName: params.draft.departmentName,
    personId: params.draft.personId,
    scheduleMode: params.draft.scheduleMode,
    defaultShiftId: params.draft.defaultShiftId,
    workdays: params.draft.workdays,
    respectHospitalHolidays: params.draft.respectHospitalHolidays,
    effectiveFrom: params.draft.effectiveFrom,
    effectiveTo: params.draft.effectiveTo,
    overlapIds: params.overlaps.map((o) => Number(o.id)).sort((a, b) => a - b),
    targetUpdatedAt: params.targetPolicy ? String(params.targetPolicy.updated_at || '') : null,
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

function computeLegacyTransitionPreviewDigest(
  plan: ReadonlyArray<{
    personnelTypeCode: string;
    scheduleMode: 'FIXED' | 'SHIFT';
    defaultShiftId: number | null;
    workdays: string;
    respectHospitalHolidays: number;
    effectiveFrom: string;
    targetPersonnelIds: string[];
    validationError: string | null;
  }>
): string {
  const canonical = plan.map((p) => ({
    personnelTypeCode: p.personnelTypeCode,
    scheduleMode: p.scheduleMode,
    defaultShiftId: p.defaultShiftId,
    workdays: p.workdays,
    respectHospitalHolidays: p.respectHospitalHolidays,
    effectiveFrom: p.effectiveFrom,
    targetPersonnelIds: [...p.targetPersonnelIds].sort(),
    validationError: p.validationError,
  }));
  return crypto.createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

async function computeAffectedPersonnelForPolicyDraft(params: {
  scopeLevel: PolicyScopeLevel;
  departmentName: string | null;
  personId: string | null;
  effectiveFrom: string;
  existingPolicies: readonly WorkSchedulePolicyRow[];
  queryRunner?: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;
}): Promise<{
  affectedCount: number;
  overriddenCount: number;
  samplePersonnel: Array<{ person_id: string; full_name: string; department_name: string }>;
}> {
  const qr = params.queryRunner || dbQuery;
  const activePersonnel = await qr<{
    person_id: string;
    full_name: string;
    department_name: string;
  }>(
    'SELECT person_id, full_name, department_name FROM personnel WHERE is_active = 1 ORDER BY department_name ASC, full_name ASC'
  );

  const inScope = activePersonnel.filter((p) => {
    if (params.scopeLevel === 'PERSONNEL') return p.person_id === params.personId;
    if (params.scopeLevel === 'DEPARTMENT') return p.department_name === params.departmentName;
    return true;
  });

  let affectedCount = 0;
  let overriddenCount = 0;
  const samplePersonnel: Array<{ person_id: string; full_name: string; department_name: string }> = [];

  for (const person of inScope) {
    const curHigher = resolveWorkPolicyHierarchy({
      personId: person.person_id,
      departmentName: person.department_name,
      workDate: params.effectiveFrom,
      policies: params.existingPolicies,
    });

    const isOverriddenByHigherScope =
      curHigher !== null &&
      ((params.scopeLevel === 'HOSPITAL' &&
        (curHigher.scope_level === 'DEPARTMENT' || curHigher.scope_level === 'PERSONNEL')) ||
        (params.scopeLevel === 'DEPARTMENT' && curHigher.scope_level === 'PERSONNEL'));

    if (isOverriddenByHigherScope) {
      overriddenCount++;
    } else {
      affectedCount++;
      if (samplePersonnel.length < 15) {
        samplePersonnel.push(person);
      }
    }
  }

  return { affectedCount, overriddenCount, samplePersonnel };
}

// GET /shifts/work-policies — โหลดนโยบายรูปแบบการทำงาน ประวัติ และข้อมูลสำหรับช่วยแปลงจากระบบเดิม
workPoliciesRouter.get(
  '/shifts/work-policies',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const includeInactive = req.query.includeInactive === '1' || req.query.includeInactive === 'true';
      const bkkToday = getCurrentBangkokDateParts().todayYmd;

      const [policies, history, typeRules, personnel] = await Promise.all([
        loadActiveWorkSchedulePolicies(dbQuery, { includeInactive }),
        dbQuery<Record<string, unknown>>(
          'SELECT * FROM work_schedule_policy_history ORDER BY id DESC LIMIT 100'
        ).catch(() => []),
        dbQuery<Record<string, unknown>>(
          `SELECT r.*, COALESCE(ds.shift_id, r.default_shift_id) AS resolved_default_shift_id,
                  s.shift_code AS default_shift_code, s.shift_name AS default_shift_name
           FROM personnel_type_rules r
           LEFT JOIN personnel_type_default_shifts ds ON ds.personnel_type_code = r.personnel_type_code
           LEFT JOIN shifts s ON s.id = COALESCE(ds.shift_id, r.default_shift_id)
           ORDER BY r.id ASC`
        ),
        dbQuery<{
          person_id: string;
          full_name: string;
          department_name: string;
          personnel_type_code: string;
          personnel_type_name: string;
        }>(
          'SELECT person_id, full_name, department_name, personnel_type_code, personnel_type_name FROM personnel WHERE is_active = 1'
        ),
      ]);

      const activePolicies = policies.filter((p) => Number(p.is_active) === 1);
      const countsByPolicyMode = {
        FIXED: 0,
        SHIFT: 0,
        LEGACY_UNCONFIRMED: 0,
        LEGACY_RULE_FALLBACK: 0,
        UNCONFIGURED: 0,
      };

      const uncoveredByType = new Map<
        string,
        {
          totalPersonnel: number;
          uncoveredPersonnel: number;
          samplePersonIds: string[];
        }
      >();

      for (const person of personnel) {
        const canonicalType = resolverNormalizePersonnelTypeCode(
          person.personnel_type_code,
          person.personnel_type_name
        );
        const effPolicy = resolveWorkPolicyHierarchy({
          personId: person.person_id,
          departmentName: person.department_name,
          workDate: bkkToday,
          policies: activePolicies,
        });

        const bucket = uncoveredByType.get(canonicalType) || {
          totalPersonnel: 0,
          uncoveredPersonnel: 0,
          samplePersonIds: [],
        };
        bucket.totalPersonnel++;

        if (effPolicy) {
          countsByPolicyMode[effPolicy.schedule_mode]++;
        } else {
          bucket.uncoveredPersonnel++;
          if (bucket.samplePersonIds.length < 10) {
            bucket.samplePersonIds.push(person.person_id);
          }
          const matchedRule = typeRules.find(
            (r) => String(r.personnel_type_code || '').toUpperCase() === canonicalType
          );
          if (matchedRule && Number(matchedRule.is_active ?? 1) === 1 && (matchedRule.resolved_default_shift_id || matchedRule.default_start_time)) {
            countsByPolicyMode.LEGACY_RULE_FALLBACK++;
          } else {
            countsByPolicyMode.UNCONFIGURED++;
          }
        }
        uncoveredByType.set(canonicalType, bucket);
      }

      const legacyCandidates = typeRules.map((r) => {
        const code = String(r.personnel_type_code || '').toUpperCase();
        const stats = uncoveredByType.get(code) || {
          totalPersonnel: 0,
          uncoveredPersonnel: 0,
          samplePersonIds: [],
        };
        return {
          personnelTypeCode: code,
          personnelTypeName: String(r.personnel_type_name || code),
          legacyDefaultShiftId: r.resolved_default_shift_id ? Number(r.resolved_default_shift_id) : null,
          legacyDefaultShiftCode: r.default_shift_code || null,
          legacyDefaultShiftName: r.default_shift_name || null,
          legacyDefaultWorkdays: String(r.default_workdays || '1,2,3,4,5'),
          totalPersonnel: stats.totalPersonnel,
          uncoveredPersonnel: stats.uncoveredPersonnel,
          samplePersonIds: stats.samplePersonIds,
        };
      });

      res.json({
        items: policies,
        history,
        legacyCandidates,
        coverageSummary: {
          totalActivePersonnel: personnel.length,
          ...countsByPolicyMode,
        },
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /shifts/work-policies/preview — พรีวิวผลกระทบและตรวจช่วงวันทับซ้อนก่อนบันทึก
workPoliciesRouter.post(
  '/shifts/work-policies/preview',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const parsed = validatePolicyInput((req.body || {}) as Record<string, unknown>);
      if (parsed.error) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: parsed.error,
          requestId: req.requestId,
        });
        return;
      }

      if (parsed.scopeLevel === 'PERSONNEL' && parsed.personId) {
        const pRows = await dbQuery<{ person_id: string }>(
          'SELECT person_id FROM personnel WHERE person_id = ? LIMIT 1',
          [parsed.personId]
        );
        if (pRows.length === 0) {
          res.status(404).json({
            error: 'PERSONNEL_NOT_FOUND',
            message: `ไม่พบรหัสบุคลากร ${parsed.personId}`,
            requestId: req.requestId,
          });
          return;
        }
      }

      if (parsed.scheduleMode === 'FIXED' && parsed.defaultShiftId) {
        const sRows = await dbQuery<{ id: number }>(
          'SELECT id FROM shifts WHERE id = ? AND is_active = 1 LIMIT 1',
          [parsed.defaultShiftId]
        );
        if (sRows.length === 0) {
          res.status(404).json({
            error: 'SHIFT_NOT_FOUND',
            message: 'ไม่พบแม่แบบกะที่เลือก หรือแม่แบบกะถูกปิดใช้งาน',
            requestId: req.requestId,
          });
          return;
        }
      }

      const existingPolicies = await loadActiveWorkSchedulePolicies(dbQuery);
      const excludePolicyId = req.body?.policyId ? Number(req.body.policyId) : undefined;
      const targetPolicyRows =
        excludePolicyId && Number.isInteger(excludePolicyId) && excludePolicyId > 0
          ? await dbQuery<WorkSchedulePolicyRow>(
              'SELECT * FROM work_schedule_policies WHERE id = ? LIMIT 1',
              [excludePolicyId]
            )
          : [];
      const targetPolicy = targetPolicyRows[0] || null;
      const overlaps = findOverlappingScopePolicies({
        policies: existingPolicies,
        scopeLevel: parsed.scopeLevel,
        departmentName: parsed.departmentName,
        personId: parsed.personId,
        effectiveFrom: parsed.effectiveFrom,
        effectiveTo: parsed.effectiveTo,
        excludePolicyId,
      });

      const closedCheck = await findOverlappingClosedPeriodsForRange(
        parsed.effectiveFrom,
        parsed.effectiveTo
      );

      const impact = await computeAffectedPersonnelForPolicyDraft({
        scopeLevel: parsed.scopeLevel,
        departmentName: parsed.departmentName,
        personId: parsed.personId,
        effectiveFrom: parsed.effectiveFrom,
        existingPolicies,
      });

      const previewDigest = computePolicyPreviewDigest({
        draft: parsed,
        overlaps,
        targetPolicy,
      });

      res.json({
        canProceed: overlaps.length === 0 && closedCheck.overlapping.length === 0,
        overlapConflicts: overlaps,
        closedPeriodConflicts: closedCheck.overlapping,
        previewDigest,
        impact,
        draft: parsed,
        notice:
          'การตั้งค่านโยบายมีผลตั้งแต่วันที่มีผลเป็นต้นไป และจะไม่แก้ไขตารางเวรที่จัดไว้แล้วหรือประวัติเวลาที่ปิดรอบ/อนุมัติแล้ว',
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /shifts/work-policies — สร้างนโยบายรูปแบบการทำงาน (ต้องยืนยันหลัง Preview)
workPoliciesRouter.post(
  '/shifts/work-policies',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      if (req.body?.confirmPolicyChange !== true) {
        res.status(400).json({
          error: 'CONFIRMATION_REQUIRED',
          message: 'กรุณาตรวจสอบพรีวิวผลกระทบและยืนยันการเปลี่ยนนโยบายก่อนบันทึก',
          requestId: req.requestId,
        });
        return;
      }

      const parsed = validatePolicyInput((req.body || {}) as Record<string, unknown>);
      if (parsed.error) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: parsed.error,
          requestId: req.requestId,
        });
        return;
      }

      if (parsed.scopeLevel === 'PERSONNEL' && parsed.personId) {
        const pRows = await dbQuery<{ person_id: string }>(
          'SELECT person_id FROM personnel WHERE person_id = ? LIMIT 1',
          [parsed.personId]
        );
        if (pRows.length === 0) {
          res.status(404).json({
            error: 'PERSONNEL_NOT_FOUND',
            message: `ไม่พบรหัสบุคลากร ${parsed.personId}`,
            requestId: req.requestId,
          });
          return;
        }
      }

      if (parsed.scheduleMode === 'FIXED' && parsed.defaultShiftId) {
        const sRows = await dbQuery<{ id: number }>(
          'SELECT id FROM shifts WHERE id = ? AND is_active = 1 LIMIT 1',
          [parsed.defaultShiftId]
        );
        if (sRows.length === 0) {
          res.status(404).json({
            error: 'SHIFT_NOT_FOUND',
            message: 'ไม่พบแม่แบบกะเริ่มต้นที่เลือก หรือแม่แบบกะถูกปิดใช้งาน',
            requestId: req.requestId,
          });
          return;
        }
      }

      const expectedPreviewDigest =
        typeof req.body?.previewDigest === 'string' && req.body.previewDigest.trim()
          ? req.body.previewDigest.trim()
          : null;

      const txResult = await dbTransaction(async (tx: DbTransactionContext) => {
        const closedCheck = await findOverlappingClosedPeriodsForRange(
          parsed.effectiveFrom,
          parsed.effectiveTo,
          tx
        );
        if (closedCheck.overlapping.length > 0) {
          return {
            status: 'PERIOD_CLOSED' as const,
            closedPeriods: closedCheck.overlapping,
          };
        }

        const existingPolicies = await loadActiveWorkSchedulePolicies(tx.query);
        const overlaps = findOverlappingScopePolicies({
          policies: existingPolicies,
          scopeLevel: parsed.scopeLevel,
          departmentName: parsed.departmentName,
          personId: parsed.personId,
          effectiveFrom: parsed.effectiveFrom,
          effectiveTo: parsed.effectiveTo,
        });

        if (expectedPreviewDigest) {
          const currentDigest = computePolicyPreviewDigest({ draft: parsed, overlaps });
          if (currentDigest !== expectedPreviewDigest) {
            return { status: 'STALE_PREVIEW' as const };
          }
        }

        if (overlaps.length > 0) {
          return { status: 'CONFLICT' as const, overlaps };
        }

        const impact = await computeAffectedPersonnelForPolicyDraft({
          scopeLevel: parsed.scopeLevel,
          departmentName: parsed.departmentName,
          personId: parsed.personId,
          effectiveFrom: parsed.effectiveFrom,
          existingPolicies,
          queryRunner: tx.query,
        });

        const ins = await tx.execute(
          `INSERT INTO work_schedule_policies (
            scope_level, department_name, person_id, schedule_mode, default_shift_id,
            workdays, respect_hospital_holidays, effective_from, effective_to,
            is_active, is_confirmed, notes, created_by, updated_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?)`,
          [
            parsed.scopeLevel,
            parsed.departmentName,
            parsed.personId,
            parsed.scheduleMode,
            parsed.defaultShiftId,
            parsed.workdays,
            parsed.respectHospitalHolidays,
            parsed.effectiveFrom,
            parsed.effectiveTo,
            parsed.notes,
            req.user!.username,
            req.user!.username,
          ]
        );
        const policyId = Number(ins.insertId);

        await tx.execute(
          `INSERT INTO work_schedule_policy_history (
            policy_id, scope_level, department_name, person_id,
            previous_schedule_mode, new_schedule_mode, default_shift_id, workdays,
            respect_hospital_holidays, effective_from, effective_to, action_type,
            reason, affected_personnel_count, changed_by
          ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 'POLICY_CREATED', ?, ?, ?)`,
          [
            policyId,
            parsed.scopeLevel,
            parsed.departmentName,
            parsed.personId,
            parsed.scheduleMode,
            parsed.defaultShiftId,
            parsed.workdays,
            parsed.respectHospitalHolidays,
            parsed.effectiveFrom,
            parsed.effectiveTo,
            parsed.notes || 'สร้างนโยบายรูปแบบการทำงานใหม่',
            impact.affectedCount,
            req.user!.username,
          ]
        );

        return { status: 'OK' as const, policyId, impact };
      });

      if (txResult.status === 'PERIOD_CLOSED') {
        res.status(409).json({
          error: 'PERIOD_CLOSED',
          message: `ไม่สามารถตั้งนโยบายที่มีผลย้อนหลังทับซ้อนงวดเดือนที่ปิดรอบบัญชีแล้วได้ (${txResult.closedPeriods.join(', ')})`,
          closedPeriods: txResult.closedPeriods,
          requestId: req.requestId,
        });
        return;
      }
      if (txResult.status === 'STALE_PREVIEW') {
        res.status(409).json({
          error: 'STALE_PREVIEW',
          message: 'ข้อมูลนโยบายมีการเปลี่ยนแปลงหลังจากพรีวิว กรุณาพรีวิวผลกระทบใหม่อีกครั้ง',
          requestId: req.requestId,
        });
        return;
      }
      if (txResult.status === 'CONFLICT') {
        res.status(409).json({
          error: 'POLICY_DATE_OVERLAP',
          message: 'พบช่วงวันที่มีผลบังคับใช้ทับซ้อนกับนโยบายเดิมในขอบเขตเดียวกัน กรุณาปิดนโยบายเดิมหรือกำหนดช่วงวันที่ไม่ทับซ้อน',
          overlaps: txResult.overlaps,
          requestId: req.requestId,
        });
        return;
      }

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'WORK_SCHEDULE_POLICY_CREATED',
        targetType: 'WORK_SCHEDULE_POLICY',
        targetId: String(txResult.policyId),
        result: 'SUCCESS',
        detail: {
          ...parsed,
          affectedPersonnelCount: txResult.impact.affectedCount,
        },
      });

      res.status(201).json({
        status: 'CREATED',
        id: txResult.policyId,
        policy: parsed,
        impact: txResult.impact,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

// PUT /shifts/work-policies/:id — แก้ไขนโยบายรูปแบบการทำงาน
workPoliciesRouter.put(
  '/shifts/work-policies/:id',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const policyId = Number(req.params.id);
      if (!Number.isInteger(policyId) || policyId <= 0) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: 'รหัสนโยบายไม่ถูกต้อง' });
        return;
      }
      if (req.body?.confirmPolicyChange !== true) {
        res.status(400).json({
          error: 'CONFIRMATION_REQUIRED',
          message: 'กรุณายืนยันการแก้ไขนโยบายรูปแบบการทำงาน',
          requestId: req.requestId,
        });
        return;
      }

      const existingRows = await dbQuery<WorkSchedulePolicyRow>(
        'SELECT * FROM work_schedule_policies WHERE id = ? LIMIT 1',
        [policyId]
      );
      if (existingRows.length === 0) {
        res.status(404).json({ error: 'POLICY_NOT_FOUND', message: 'ไม่พบนโยบายที่ต้องการแก้ไข' });
        return;
      }
      const prev = existingRows[0];
      const parsed = validatePolicyInput({
        scopeLevel: req.body?.scopeLevel ?? prev.scope_level,
        departmentName:
          req.body?.departmentName !== undefined ? req.body.departmentName : prev.department_name,
        personId: req.body?.personId !== undefined ? req.body.personId : prev.person_id,
        scheduleMode: req.body?.scheduleMode ?? prev.schedule_mode,
        defaultShiftId:
          req.body?.defaultShiftId !== undefined ? req.body.defaultShiftId : prev.default_shift_id,
        workdays: req.body?.workdays !== undefined ? req.body.workdays : prev.workdays,
        respectHospitalHolidays:
          req.body?.respectHospitalHolidays !== undefined
            ? req.body.respectHospitalHolidays
            : prev.respect_hospital_holidays,
        effectiveFrom: req.body?.effectiveFrom ?? resolverNormalizeYmd(prev.effective_from),
        effectiveTo:
          req.body?.effectiveTo !== undefined
            ? req.body.effectiveTo
            : prev.effective_to
              ? resolverNormalizeYmd(prev.effective_to)
              : null,
        notes: req.body?.notes !== undefined ? req.body.notes : prev.notes,
      });

      if (parsed.error) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error });
        return;
      }

      const hasExpectedUpdatedAtKey =
        Boolean(req.body) && Object.prototype.hasOwnProperty.call(req.body, 'expectedUpdatedAt');
      const hasPreviewDigestKey =
        Boolean(req.body) && Object.prototype.hasOwnProperty.call(req.body, 'previewDigest');
      const requireOptimisticConcurrency =
        req.body?.requireOptimisticConcurrency === true ||
        req.headers['x-require-optimistic-concurrency'] === '1';

      if (
        hasExpectedUpdatedAtKey &&
        (typeof req.body.expectedUpdatedAt !== 'string' || !req.body.expectedUpdatedAt.trim())
      ) {
        res.status(400).json({
          error: 'OPTIMISTIC_CONCURRENCY_TOKEN_REQUIRED',
          message: 'ค่า expectedUpdatedAt สำหรับตรวจสอบ Optimistic Concurrency ห้ามเป็นค่าว่างหรือ null',
          requestId: req.requestId,
        });
        return;
      }
      if (
        hasPreviewDigestKey &&
        req.body.previewDigest !== undefined &&
        (typeof req.body.previewDigest !== 'string' || !req.body.previewDigest.trim())
      ) {
        res.status(400).json({
          error: 'OPTIMISTIC_CONCURRENCY_TOKEN_REQUIRED',
          message: 'ค่า previewDigest สำหรับตรวจสอบ Optimistic Concurrency ห้ามเป็นค่าว่างหรือ null',
          requestId: req.requestId,
        });
        return;
      }

      const expectedPreviewDigest =
        typeof req.body?.previewDigest === 'string' && req.body.previewDigest.trim()
          ? req.body.previewDigest.trim()
          : null;
      const expectedUpdatedAt =
        typeof req.body?.expectedUpdatedAt === 'string' && req.body.expectedUpdatedAt.trim()
          ? req.body.expectedUpdatedAt.trim()
          : null;

      if (requireOptimisticConcurrency && !expectedUpdatedAt && !expectedPreviewDigest) {
        res.status(400).json({
          error: 'OPTIMISTIC_CONCURRENCY_TOKEN_REQUIRED',
          message: 'ต้องระบุ expectedUpdatedAt หรือ previewDigest เพื่อป้องกันการเขียนทับข้อมูลพร้อมกัน (Optimistic Concurrency)',
          requestId: req.requestId,
        });
        return;
      }

      const initialReadUpdatedAt = String(prev.updated_at || '');

      const txResult = await dbTransaction(async (tx: DbTransactionContext) => {
        const freshPrevRows = await tx.query<WorkSchedulePolicyRow>(
          'SELECT * FROM work_schedule_policies WHERE id = ? LIMIT 1',
          [policyId]
        );
        if (freshPrevRows.length === 0) {
          return { status: 'NOT_FOUND' as const };
        }
        const freshPrev = freshPrevRows[0];
        const freshUpdatedAt = String(freshPrev.updated_at || '');
        if (
          (expectedUpdatedAt !== null && freshUpdatedAt !== expectedUpdatedAt) ||
          freshUpdatedAt !== initialReadUpdatedAt
        ) {
          return { status: 'CONCURRENT_MODIFICATION' as const };
        }

        const prevEffFrom = resolverNormalizeYmd(freshPrev.effective_from);
        const prevEffTo = freshPrev.effective_to ? resolverNormalizeYmd(freshPrev.effective_to) : null;
        const closedOld = await findOverlappingClosedPeriodsForRange(prevEffFrom, prevEffTo, tx);
        const closedNew = await findOverlappingClosedPeriodsForRange(
          parsed.effectiveFrom,
          parsed.effectiveTo,
          tx
        );

        const historicalFieldsChanged =
          parsed.scopeLevel !== freshPrev.scope_level ||
          (parsed.departmentName || null) !== (freshPrev.department_name || null) ||
          (parsed.personId || null) !== (freshPrev.person_id || null) ||
          parsed.scheduleMode !== freshPrev.schedule_mode ||
          (parsed.defaultShiftId ?? null) !==
            (freshPrev.default_shift_id !== null && freshPrev.default_shift_id !== undefined
              ? Number(freshPrev.default_shift_id)
              : null) ||
          parsed.workdays !==
            (freshPrev.schedule_mode === 'SHIFT'
              ? ''
              : normalizeWorkdaysCsv(freshPrev.workdays, '1,2,3,4,5')) ||
          parsed.respectHospitalHolidays !== Number(freshPrev.respect_hospital_holidays ?? 1) ||
          parsed.effectiveFrom !== prevEffFrom;

        if (closedOld.overlapping.length > 0 || closedNew.overlapping.length > 0) {
          const allowedFutureEndDateOnly =
            !historicalFieldsChanged &&
            parsed.effectiveTo !== null &&
            closedOld.lastClosedMonthEnd !== null &&
            parsed.effectiveTo >= closedOld.lastClosedMonthEnd;

          if (!allowedFutureEndDateOnly) {
            const combinedClosed = Array.from(
              new Set([...closedOld.overlapping, ...closedNew.overlapping])
            ).sort();
            return { status: 'PERIOD_CLOSED' as const, closedPeriods: combinedClosed };
          }
        }

        const activePolicies = await loadActiveWorkSchedulePolicies(tx.query);
        const overlaps = findOverlappingScopePolicies({
          policies: activePolicies,
          scopeLevel: parsed.scopeLevel,
          departmentName: parsed.departmentName,
          personId: parsed.personId,
          effectiveFrom: parsed.effectiveFrom,
          effectiveTo: parsed.effectiveTo,
          excludePolicyId: policyId,
        });

        if (expectedPreviewDigest) {
          const currentDigest = computePolicyPreviewDigest({
            draft: parsed,
            overlaps,
            targetPolicy: freshPrev,
          });
          if (currentDigest !== expectedPreviewDigest) {
            return { status: 'STALE_PREVIEW' as const };
          }
        }

        if (overlaps.length > 0) {
          return { status: 'CONFLICT' as const, overlaps };
        }

        const impact = await computeAffectedPersonnelForPolicyDraft({
          scopeLevel: parsed.scopeLevel,
          departmentName: parsed.departmentName,
          personId: parsed.personId,
          effectiveFrom: parsed.effectiveFrom,
          existingPolicies: activePolicies,
          queryRunner: tx.query,
        });

        const casUpdatedAt = expectedUpdatedAt !== null ? expectedUpdatedAt : freshUpdatedAt;
        const updRes = await tx.execute(
          `UPDATE work_schedule_policies
           SET scope_level = ?, department_name = ?, person_id = ?, schedule_mode = ?,
               default_shift_id = ?, workdays = ?, respect_hospital_holidays = ?,
               effective_from = ?, effective_to = ?, notes = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND is_active = 1 AND COALESCE(CAST(updated_at AS TEXT), '') = ?`,
          [
            parsed.scopeLevel,
            parsed.departmentName,
            parsed.personId,
            parsed.scheduleMode,
            parsed.defaultShiftId,
            parsed.workdays,
            parsed.respectHospitalHolidays,
            parsed.effectiveFrom,
            parsed.effectiveTo,
            parsed.notes,
            req.user!.username,
            policyId,
            casUpdatedAt,
          ]
        );
        if (Number(updRes.affectedRows || 0) === 0) {
          return { status: 'CONCURRENT_MODIFICATION' as const };
        }

        await tx.execute(
          `INSERT INTO work_schedule_policy_history (
            policy_id, scope_level, department_name, person_id,
            previous_schedule_mode, new_schedule_mode, default_shift_id, workdays,
            respect_hospital_holidays, effective_from, effective_to, action_type,
            reason, affected_personnel_count, changed_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'POLICY_UPDATED', ?, ?, ?)`,
          [
            policyId,
            parsed.scopeLevel,
            parsed.departmentName,
            parsed.personId,
            freshPrev.schedule_mode,
            parsed.scheduleMode,
            parsed.defaultShiftId,
            parsed.workdays,
            parsed.respectHospitalHolidays,
            parsed.effectiveFrom,
            parsed.effectiveTo,
            parsed.notes || 'แก้ไขนโยบายรูปแบบการทำงาน',
            impact.affectedCount,
            req.user!.username,
          ]
        );

        return { status: 'OK' as const, impact };
      });

      if (txResult.status === 'NOT_FOUND') {
        res.status(404).json({ error: 'POLICY_NOT_FOUND', message: 'ไม่พบนโยบายที่ต้องการแก้ไข' });
        return;
      }
      if (txResult.status === 'CONCURRENT_MODIFICATION') {
        res.status(409).json({
          error: 'CONCURRENT_MODIFICATION',
          message: 'นโยบายนี้ถูกแก้ไขโดยผู้ใช้อื่นก่อนหน้า กรุณาโหลดข้อมูลใหม่แล้วลองอีกครั้ง',
          requestId: req.requestId,
        });
        return;
      }
      if (txResult.status === 'PERIOD_CLOSED') {
        res.status(409).json({
          error: 'PERIOD_CLOSED',
          message: `ไม่สามารถแก้ไขนโยบายที่มีผลทับซ้อนงวดเดือนที่ปิดรอบบัญชีแล้วได้ (${txResult.closedPeriods.join(', ')})`,
          closedPeriods: txResult.closedPeriods,
          requestId: req.requestId,
        });
        return;
      }
      if (txResult.status === 'STALE_PREVIEW') {
        res.status(409).json({
          error: 'STALE_PREVIEW',
          message: 'ข้อมูลนโยบายมีการเปลี่ยนแปลงหลังจากพรีวิว กรุณาพรีวิวผลกระทบใหม่อีกครั้ง',
          requestId: req.requestId,
        });
        return;
      }
      if (txResult.status === 'CONFLICT') {
        res.status(409).json({
          error: 'POLICY_DATE_OVERLAP',
          message: 'ช่วงวันที่มีผลทับซ้อนกับนโยบายเดิมในขอบเขตเดียวกัน',
          overlaps: txResult.overlaps,
          requestId: req.requestId,
        });
        return;
      }

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'WORK_SCHEDULE_POLICY_UPDATED',
        targetType: 'WORK_SCHEDULE_POLICY',
        targetId: String(policyId),
        result: 'SUCCESS',
        detail: { ...parsed },
      });

      res.json({
        status: 'UPDATED',
        id: policyId,
        policy: parsed,
        impact: txResult.impact,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /shifts/work-policies/:id/deactivate — ปิดการใช้งานนโยบาย
workPoliciesRouter.post(
  '/shifts/work-policies/:id/deactivate',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const policyId = Number(req.params.id);
      if (!Number.isInteger(policyId) || policyId <= 0) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: 'รหัสนโยบายไม่ถูกต้อง' });
        return;
      }
      const reason = String(req.body?.reason || 'ปิดการใช้งานนโยบาย').trim();
      const hasExpectedUpdatedAtKey =
        Boolean(req.body) && Object.prototype.hasOwnProperty.call(req.body, 'expectedUpdatedAt');
      if (
        hasExpectedUpdatedAtKey &&
        (typeof req.body.expectedUpdatedAt !== 'string' || !req.body.expectedUpdatedAt.trim())
      ) {
        res.status(400).json({
          error: 'OPTIMISTIC_CONCURRENCY_TOKEN_REQUIRED',
          message: 'ค่า expectedUpdatedAt สำหรับตรวจสอบ Optimistic Concurrency ห้ามเป็นค่าว่างหรือ null',
          requestId: req.requestId,
        });
        return;
      }
      const expectedUpdatedAt =
        typeof req.body?.expectedUpdatedAt === 'string' && req.body.expectedUpdatedAt.trim()
          ? req.body.expectedUpdatedAt.trim()
          : null;

      const txOutcome = await dbTransaction(async (tx: DbTransactionContext) => {
        const rows = await tx.query<WorkSchedulePolicyRow>(
          'SELECT * FROM work_schedule_policies WHERE id = ? LIMIT 1',
          [policyId]
        );
        if (rows.length === 0) {
          return { status: 'NOT_FOUND' as const };
        }
        const policy = rows[0];
        if (Number(policy.is_active) !== 1) {
          return { status: 'ALREADY_INACTIVE' as const };
        }
        const currentUpdatedAt = String(policy.updated_at || '');
        if (expectedUpdatedAt !== null && currentUpdatedAt !== expectedUpdatedAt) {
          return { status: 'CONCURRENT_MODIFICATION' as const };
        }

        const closedCheck = await findOverlappingClosedPeriodsForRange(
          resolverNormalizeYmd(policy.effective_from),
          policy.effective_to ? resolverNormalizeYmd(policy.effective_to) : null,
          tx
        );
        if (closedCheck.overlapping.length > 0) {
          return { status: 'PERIOD_CLOSED' as const, closedPeriods: closedCheck.overlapping };
        }

        const casUpdatedAt = expectedUpdatedAt !== null ? expectedUpdatedAt : currentUpdatedAt;
        const upd = await tx.execute(
          `UPDATE work_schedule_policies
           SET is_active = 0, updated_by = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND is_active = 1 AND COALESCE(CAST(updated_at AS TEXT), '') = ?`,
          [req.user!.username, policyId, casUpdatedAt]
        );
        if (Number(upd.affectedRows || 0) === 0) {
          return { status: 'CONCURRENT_MODIFICATION' as const };
        }

        await tx.execute(
          `INSERT INTO work_schedule_policy_history (
            policy_id, scope_level, department_name, person_id,
            previous_schedule_mode, new_schedule_mode, default_shift_id, workdays,
            respect_hospital_holidays, effective_from, effective_to, action_type,
            reason, affected_personnel_count, changed_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'POLICY_DEACTIVATED', ?, 0, ?)`,
          [
            policyId,
            policy.scope_level,
            policy.department_name,
            policy.person_id,
            policy.schedule_mode,
            policy.schedule_mode,
            policy.default_shift_id,
            policy.workdays,
            policy.respect_hospital_holidays,
            resolverNormalizeYmd(policy.effective_from),
            policy.effective_to ? resolverNormalizeYmd(policy.effective_to) : null,
            reason,
            req.user!.username,
          ]
        );

        return { status: 'OK' as const, policy };
      });

      if (txOutcome.status === 'NOT_FOUND') {
        res.status(404).json({ error: 'POLICY_NOT_FOUND', message: 'ไม่พบนโยบายที่ต้องการปิดใช้งาน' });
        return;
      }
      if (txOutcome.status === 'ALREADY_INACTIVE' || txOutcome.status === 'CONCURRENT_MODIFICATION') {
        res.status(409).json({
          error: 'CONCURRENT_MODIFICATION',
          message: 'นโยบายนี้ถูกปิดใช้งานหรือแก้ไขไปแล้ว กรุณาโหลดข้อมูลใหม่',
          requestId: req.requestId,
        });
        return;
      }
      if (txOutcome.status === 'PERIOD_CLOSED') {
        res.status(409).json({
          error: 'PERIOD_CLOSED',
          message: `ไม่สามารถปิดใช้งานนโยบายที่มีผลทับซ้อนงวดเดือนที่ปิดรอบบัญชีแล้วได้ (${txOutcome.closedPeriods.join(', ')}) แนะนำให้กำหนดวันที่สิ้นสุดในอนาคตแทน`,
          closedPeriods: txOutcome.closedPeriods,
          requestId: req.requestId,
        });
        return;
      }

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'WORK_SCHEDULE_POLICY_DEACTIVATED',
        targetType: 'WORK_SCHEDULE_POLICY',
        targetId: String(policyId),
        result: 'SUCCESS',
        detail: { reason, scopeLevel: txOutcome.policy.scope_level },
      });

      res.json({ status: 'DEACTIVATED', id: policyId, requestId: req.requestId });
    } catch (err) {
      next(err);
    }
  }
);

// POST /shifts/work-policies/revert-to-parent — คืนค่านโยบายรายบุคคล/หน่วยงานกลับไปสืบทอดจากระดับแม่
workPoliciesRouter.post(
  '/shifts/work-policies/revert-to-parent',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const scopeLevel = String(req.body?.scopeLevel || '').trim().toUpperCase();
      const departmentName = req.body?.departmentName ? String(req.body.departmentName).trim() : null;
      const personId = req.body?.personId ? String(req.body.personId).trim() : null;
      const reason = String(req.body?.reason || 'คืนค่าการสืบทอดนโยบายจากระดับแม่').trim();

      if (scopeLevel !== 'PERSONNEL' && scopeLevel !== 'DEPARTMENT') {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'การคืนค่าสืบทอดนโยบายรองรับเฉพาะระดับ PERSONNEL หรือ DEPARTMENT',
        });
        return;
      }
      if (scopeLevel === 'PERSONNEL' && !personId) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: 'กรุณาระบุรหัสบุคลากร' });
        return;
      }
      if (scopeLevel === 'DEPARTMENT' && !departmentName) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: 'กรุณาระบุชื่อหน่วยงาน' });
        return;
      }

      const revertTx = await dbTransaction(async (tx: DbTransactionContext) => {
        const targets = await tx.query<WorkSchedulePolicyRow>(
          scopeLevel === 'PERSONNEL'
            ? "SELECT * FROM work_schedule_policies WHERE scope_level = 'PERSONNEL' AND person_id = ? AND is_active = 1"
            : "SELECT * FROM work_schedule_policies WHERE scope_level = 'DEPARTMENT' AND department_name = ? AND is_active = 1",
          [scopeLevel === 'PERSONNEL' ? personId : departmentName]
        );

        for (const t of targets) {
          const closedCheck = await findOverlappingClosedPeriodsForRange(
            resolverNormalizeYmd(t.effective_from),
            t.effective_to ? resolverNormalizeYmd(t.effective_to) : null,
            tx
          );
          if (closedCheck.overlapping.length > 0) {
            return {
              status: 'PERIOD_CLOSED' as const,
              closedPeriods: closedCheck.overlapping,
              deactivatedCount: 0,
            };
          }
        }

        for (const t of targets) {
          await tx.execute(
            'UPDATE work_schedule_policies SET is_active = 0, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND is_active = 1',
            [req.user!.username, t.id]
          );
          await tx.execute(
            `INSERT INTO work_schedule_policy_history (
              policy_id, scope_level, department_name, person_id,
              previous_schedule_mode, new_schedule_mode, default_shift_id, workdays,
              respect_hospital_holidays, effective_from, effective_to, action_type,
              reason, affected_personnel_count, changed_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'REVERTED_TO_PARENT', ?, 1, ?)`,
            [
              t.id,
              t.scope_level,
              t.department_name,
              t.person_id,
              t.schedule_mode,
              t.schedule_mode,
              t.default_shift_id,
              t.workdays,
              t.respect_hospital_holidays,
              resolverNormalizeYmd(t.effective_from),
              t.effective_to ? resolverNormalizeYmd(t.effective_to) : null,
              reason,
              req.user!.username,
            ]
          );
        }
        return { status: 'OK' as const, closedPeriods: [] as string[], deactivatedCount: targets.length };
      });

      if (revertTx.status === 'PERIOD_CLOSED') {
        res.status(409).json({
          error: 'PERIOD_CLOSED',
          message: `ไม่สามารถคืนค่าสืบทอดนโยบายที่มีผลทับซ้อนงวดเดือนที่ปิดรอบบัญชีแล้วได้ (${revertTx.closedPeriods.join(', ')})`,
          closedPeriods: revertTx.closedPeriods,
          requestId: req.requestId,
        });
        return;
      }

      const deactivatedCount = revertTx.deactivatedCount;

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'WORK_SCHEDULE_POLICY_REVERTED',
        targetType: 'WORK_SCHEDULE_POLICY',
        targetId: scopeLevel === 'PERSONNEL' ? personId! : departmentName!,
        result: 'SUCCESS',
        detail: { scopeLevel, departmentName, personId, deactivatedCount, reason },
      });

      res.json({
        status: 'REVERTED',
        deactivatedCount,
        message: 'คืนค่าการสืบทอดนโยบายจากระดับแม่เรียบร้อยแล้ว',
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

interface LegacyTransitionItemInput {
  personnelTypeCode: string;
  scheduleMode: 'FIXED' | 'SHIFT';
  defaultShiftId?: number | null;
  workdays?: string;
  respectHospitalHolidays?: boolean;
  effectiveFrom?: string;
}

async function evaluateLegacyTransitionPlan(
  queryRunner: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>,
  items: LegacyTransitionItemInput[]
) {
  const activePolicies = await loadActiveWorkSchedulePolicies(queryRunner);
  const personnel = await queryRunner<{
    person_id: string;
    full_name: string;
    department_name: string;
    personnel_type_code: string;
    personnel_type_name: string;
  }>(
    'SELECT person_id, full_name, department_name, personnel_type_code, personnel_type_name FROM personnel WHERE is_active = 1'
  );
  const shifts = await queryRunner<{ id: number; shift_code: string; shift_name: string; is_active: number }>(
    'SELECT id, shift_code, shift_name, is_active FROM shifts WHERE is_active = 1'
  );
  const shiftMap = new Map(shifts.map((s) => [Number(s.id), s]));
  const todayYmd = getCurrentBangkokDateParts().todayYmd;

  const planRows: Array<{
    personnelTypeCode: string;
    scheduleMode: 'FIXED' | 'SHIFT';
    defaultShiftId: number | null;
    defaultShiftName: string | null;
    workdays: string;
    respectHospitalHolidays: number;
    effectiveFrom: string;
    targetPersonnelIds: string[];
    skippedAlreadyCoveredCount: number;
    validationError: string | null;
  }> = [];

  for (const item of items) {
    const typeCode = String(item.personnelTypeCode || '').trim().toUpperCase();
    const mode = String(item.scheduleMode || '').trim().toUpperCase() as 'FIXED' | 'SHIFT';
    const effFrom = resolverNormalizeYmd(item.effectiveFrom || todayYmd);
    const shiftId = mode === 'FIXED' && item.defaultShiftId ? Number(item.defaultShiftId) : null;
    const shiftObj = shiftId ? shiftMap.get(shiftId) || null : null;
    const workdays = mode === 'SHIFT' ? '' : normalizeWorkdaysCsv(item.workdays, '1,2,3,4,5');
    const respectHolidays = mode === 'SHIFT' ? 0 : item.respectHospitalHolidays === false ? 0 : 1;

    let validationError: string | null = null;
    if (!typeCode || (mode !== 'FIXED' && mode !== 'SHIFT')) {
      validationError = 'ประเภทบุคลากรหรือโหมดการทำงานไม่ถูกต้อง';
    } else if (!isValidGregorianYmd(effFrom)) {
      validationError = 'วันที่มีผลบังคับใช้ไม่ถูกต้อง';
    } else if (mode === 'FIXED' && !shiftObj) {
      validationError = 'โหมด FIXED ต้องระบุแม่แบบกะเริ่มต้นที่เปิดใช้งาน';
    } else if (mode === 'FIXED' && !workdays) {
      validationError = 'โหมด FIXED ต้องระบุวันทำงานอย่างน้อย 1 วัน';
    }

    const matchedPeople = personnel.filter(
      (p) =>
        resolverNormalizePersonnelTypeCode(p.personnel_type_code, p.personnel_type_name) ===
        typeCode
    );
    const targetPersonnelIds: string[] = [];
    let skippedAlreadyCoveredCount = 0;

    for (const p of matchedPeople) {
      const hasPersonPolicy = activePolicies.some(
        (pol) =>
          pol.scope_level === 'PERSONNEL' &&
          pol.person_id === p.person_id &&
          policyIntervalsOverlap(effFrom, null, pol.effective_from, pol.effective_to)
      );
      if (hasPersonPolicy) {
        skippedAlreadyCoveredCount++;
      } else {
        targetPersonnelIds.push(p.person_id);
      }
    }

    planRows.push({
      personnelTypeCode: typeCode,
      scheduleMode: mode,
      defaultShiftId: shiftId,
      defaultShiftName: shiftObj?.shift_name || null,
      workdays,
      respectHospitalHolidays: respectHolidays,
      effectiveFrom: effFrom,
      targetPersonnelIds,
      skippedAlreadyCoveredCount,
      validationError,
    });
  }

  return planRows;
}

// POST /shifts/work-policies/legacy-transition/preview — วิเคราะห์ผลกระทบก่อนแปลงกติกาเดิม
workPoliciesRouter.post(
  '/shifts/work-policies/legacy-transition/preview',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const rawItems = Array.isArray(req.body?.items) ? (req.body.items as LegacyTransitionItemInput[]) : [];
      if (rawItems.length === 0) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'กรุณาเลือกรายการประเภทบุคลากรที่ต้องการแปลงนโยบายอย่างน้อย 1 รายการ',
        });
        return;
      }

      const plan = await evaluateLegacyTransitionPlan(dbQuery, rawItems);
      const closedConflictSet = new Set<string>();
      for (const row of plan) {
        if (!row.validationError) {
          const closedCheck = await findOverlappingClosedPeriodsForRange(row.effectiveFrom, null);
          for (const ym of closedCheck.overlapping) closedConflictSet.add(ym);
        }
      }
      const totalWillCreate = plan.reduce((acc, r) => acc + (r.validationError ? 0 : r.targetPersonnelIds.length), 0);
      const hasErrors = plan.some((r) => Boolean(r.validationError));
      const previewDigest = computeLegacyTransitionPreviewDigest(plan);

      res.json({
        canProceed: !hasErrors && closedConflictSet.size === 0 && totalWillCreate > 0,
        closedPeriodConflicts: Array.from(closedConflictSet).sort(),
        previewDigest,
        totalWillCreate,
        plan,
        notice: 'การแปลงนโยบายเป็นการกำหนดโหมดระดับรายบุคคลเพื่อแยกความรับผิดชอบจากประเภทการจ้างงาน และไม่กระทบข้อมูลเวร/เวลาทำงานย้อนหลัง',
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /shifts/work-policies/legacy-transition/confirm — ยืนยันแปลงกติกาเดิมเป็นนโยบายทางการ
workPoliciesRouter.post(
  '/shifts/work-policies/legacy-transition/confirm',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      if (req.body?.confirmTransition !== true) {
        res.status(400).json({
          error: 'CONFIRMATION_REQUIRED',
          message: 'กรุณายืนยันการแปลงนโยบายจากระบบเดิมอย่างชัดเจนก่อนบันทึก',
        });
        return;
      }
      const rawItems = Array.isArray(req.body?.items) ? (req.body.items as LegacyTransitionItemInput[]) : [];
      if (rawItems.length === 0) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'กรุณาเลือกรายการประเภทบุคลากรที่ต้องการแปลงนโยบายอย่างน้อย 1 รายการ',
        });
        return;
      }
      const expectedPreviewDigest =
        typeof req.body?.previewDigest === 'string' && req.body.previewDigest.trim()
          ? req.body.previewDigest.trim()
          : null;

      const txOutcome = await dbTransaction(async (tx: DbTransactionContext) => {
        const plan = await evaluateLegacyTransitionPlan(tx.query, rawItems);
        const invalid = plan.find((p) => Boolean(p.validationError));
        if (invalid) {
          return { status: 'VALIDATION_ERROR' as const, error: invalid.validationError!, plan };
        }

        const closedConflictSet = new Set<string>();
        for (const group of plan) {
          const closedCheck = await findOverlappingClosedPeriodsForRange(group.effectiveFrom, null, tx);
          for (const ym of closedCheck.overlapping) closedConflictSet.add(ym);
        }
        if (closedConflictSet.size > 0) {
          return {
            status: 'PERIOD_CLOSED' as const,
            closedPeriods: Array.from(closedConflictSet).sort(),
          };
        }

        if (expectedPreviewDigest) {
          const currentDigest = computeLegacyTransitionPreviewDigest(plan);
          if (currentDigest !== expectedPreviewDigest) {
            return { status: 'STALE_PREVIEW' as const };
          }
        }

        let createdCount = 0;
        for (const group of plan) {
          for (const pid of group.targetPersonnelIds) {
            const ins = await tx.execute(
              `INSERT INTO work_schedule_policies (
                scope_level, department_name, person_id, schedule_mode, default_shift_id,
                workdays, respect_hospital_holidays, effective_from, effective_to,
                is_active, is_confirmed, legacy_source_code, notes, created_by, updated_by
              ) VALUES ('PERSONNEL', NULL, ?, ?, ?, ?, ?, ?, NULL, 1, 1, ?, ?, ?, ?)`,
              [
                pid,
                group.scheduleMode,
                group.defaultShiftId,
                group.workdays,
                group.respectHospitalHolidays,
                group.effectiveFrom,
                group.personnelTypeCode,
                `แปลงจากกติกาเดิม (${group.personnelTypeCode})`,
                req.user!.username,
                req.user!.username,
              ]
            );
            const polId = Number(ins.insertId);
            await tx.execute(
              `INSERT INTO work_schedule_policy_history (
                policy_id, scope_level, department_name, person_id,
                previous_schedule_mode, new_schedule_mode, default_shift_id, workdays,
                respect_hospital_holidays, effective_from, effective_to, action_type,
                reason, affected_personnel_count, changed_by
              ) VALUES (?, 'PERSONNEL', NULL, ?, 'LEGACY_UNCONFIRMED', ?, ?, ?, ?, ?, NULL, 'LEGACY_TRANSITION_CONFIRMED', ?, 1, ?)`,
              [
                polId,
                pid,
                group.scheduleMode,
                group.defaultShiftId,
                group.workdays,
                group.respectHospitalHolidays,
                group.effectiveFrom,
                `แปลงกติกาเดิม (${group.personnelTypeCode})`,
                req.user!.username,
              ]
            );
            createdCount++;
          }
        }
        return { status: 'OK' as const, createdCount, plan };
      });

      if (txOutcome.status === 'PERIOD_CLOSED') {
        res.status(409).json({
          error: 'PERIOD_CLOSED',
          message: `ไม่สามารถแปลงนโยบายที่มีผลทับซ้อนงวดเดือนที่ปิดรอบบัญชีแล้วได้ (${txOutcome.closedPeriods.join(', ')})`,
          closedPeriods: txOutcome.closedPeriods,
          requestId: req.requestId,
        });
        return;
      }
      if (txOutcome.status === 'STALE_PREVIEW') {
        res.status(409).json({
          error: 'STALE_PREVIEW',
          message: 'ข้อมูลบุคลากรหรือนโยบายมีการเปลี่ยนแปลงหลังจากพรีวิว กรุณาพรีวิวใหม่อีกครั้ง',
          requestId: req.requestId,
        });
        return;
      }
      if (txOutcome.status !== 'OK') {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: txOutcome.error,
          plan: txOutcome.plan,
          requestId: req.requestId,
        });
        return;
      }

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'LEGACY_POLICY_TRANSITION_CONFIRMED',
        targetType: 'WORK_SCHEDULE_POLICY',
        targetId: String(txOutcome.createdCount),
        result: 'SUCCESS',
        detail: {
          createdCount: txOutcome.createdCount,
          types: rawItems.map((i) => ({ type: i.personnelTypeCode, mode: i.scheduleMode })),
        },
      });

      res.json({
        status: 'TRANSITIONED',
        createdCount: txOutcome.createdCount,
        plan: txOutcome.plan,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);
