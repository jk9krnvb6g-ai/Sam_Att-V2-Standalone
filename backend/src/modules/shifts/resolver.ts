/**
 * ============================================================================
 * Unified Work Schedule Policy & Daily Shift Resolver (Single Source of Truth)
 * File: backend/src/modules/shifts/resolver.ts
 * ============================================================================
 * Resolves effective daily work schedule across:
 *   1. Period Close / Attendance Lock metadata
 *   2. Explicit manual shift_assignments (CUSTOM_ASSIGNED — never overridden by holidays)
 *   3. Explicit daily override: CLEARED_ALL_SHIFTS ("ไม่มีเวร")
 *   4. Explicit personal holiday or active full-day leave (PERSONAL_HOLIDAY)
 *   5. Active Work Schedule Policy Hierarchy: PERSONNEL > DEPARTMENT > HOSPITAL
 *      - FIXED: respects configured workdays, respect_hospital_holidays, and default_shift_id
 *      - SHIFT: explicit roster only, never auto-generates default shift, never treats
 *               weekends/holidays as off automatically; unscheduled -> WAITING_SCHEDULE
 *      - LEGACY_UNCONFIRMED: unscheduled -> WAITING_POLICY
 *   6. Backward-compatible fallback to confirmed personnel_type_rules when no policy exists
 * ============================================================================
 */

import { dbQuery } from '../../database/adapter.ts';
import type { HospitalHolidayRow } from '../holidays/service.ts';
import {
  holidayRowToPublicHolidayAdapter,
  resolveHolidayForPersonDate,
} from '../holidays/service.ts';

export type WorkScheduleMode = 'FIXED' | 'SHIFT' | 'LEGACY_UNCONFIRMED';
export type PolicyScopeLevel = 'PERSONNEL' | 'DEPARTMENT' | 'HOSPITAL';

export type DailyScheduleState =
  | 'DEFAULT_FROM_TYPE'
  | 'CUSTOM_ASSIGNED'
  | 'CLEARED_ALL_SHIFTS'
  | 'PUBLIC_HOLIDAY'
  | 'PERSONAL_HOLIDAY'
  | 'NON_WORKING_DAY'
  | 'RESTORED_DEFAULT'
  | 'UNCONFIGURED_DEFAULT_RULE'
  | 'WAITING_SCHEDULE'
  | 'WAITING_POLICY';

export interface ResolverShiftAssignmentRow {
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

export interface ResolverDailyOverrideRow {
  id?: number;
  person_id: string;
  work_date: string;
  override_state:
    | 'CUSTOM_ASSIGNED'
    | 'CLEARED_ALL_SHIFTS'
    | 'PERSONAL_HOLIDAY'
    | 'RESTORED_DEFAULT';
  reason: string | null;
  updated_by: string;
  updated_at?: string;
}

export interface ResolverPersonnelTypeRuleRow {
  id: number;
  personnel_type_code: string;
  personnel_type_name: string;
  default_start_time: string;
  default_end_time: string;
  default_grace_minutes: number;
  default_cutoff_time: string;
  effective_from: string;
  is_active: number;
  CheckinWindowBeforeMinutes: number;
  CheckoutWindowAfterMinutes: number;
  require_checkout: number;
  allow_overlapping_shifts: number;
  rule_version: string;
  updated_at?: string;
  default_shift_id?: number | null;
  default_shift_code?: string | null;
  default_shift_name?: string | null;
  default_shift_category?: string | null;
  default_shift_start_time?: string | null;
  default_shift_end_time?: string | null;
  default_shift_grace_minutes?: number | null;
  default_shift_cutoff_time?: string | null;
  default_shift_is_cross_midnight?: number | null;
  default_shift_is_active?: number | null;
  default_assigned_by?: string | null;
  default_assigned_reason?: string | null;
  default_updated_at?: string | null;
  default_workdays?: string | null;
}

export interface ResolverPublicHolidayRow {
  id: number;
  holiday_date: string;
  holiday_name: string;
  holiday_type: string;
  is_active: number;
  created_by?: string;
  created_at?: string;
}

export interface WorkSchedulePolicyRow {
  id: number;
  scope_level: PolicyScopeLevel;
  department_name: string | null;
  person_id: string | null;
  schedule_mode: WorkScheduleMode;
  default_shift_id: number | null;
  workdays: string | null;
  respect_hospital_holidays: number;
  effective_from: string;
  effective_to: string | null;
  is_active: number;
  is_confirmed: number;
  legacy_source_code: string | null;
  notes: string | null;
  created_by: string;
  updated_by: string | null;
  created_at?: string;
  updated_at?: string;
  default_shift_code?: string | null;
  default_shift_name?: string | null;
  default_shift_category?: string | null;
  default_shift_start_time?: string | null;
  default_shift_end_time?: string | null;
  default_shift_grace_minutes?: number | null;
  default_shift_cutoff_time?: string | null;
  default_shift_is_cross_midnight?: number | null;
  default_shift_is_active?: number | null;
}

export interface ResolvedPolicySource {
  level: PolicyScopeLevel | 'LEGACY_TYPE_RULE' | 'NONE';
  policyId: number | null;
  scopeLabelThai: string;
  scheduleMode: WorkScheduleMode | 'UNCONFIGURED';
  defaultShiftId: number | null;
  defaultShiftCode: string | null;
  defaultShiftName: string | null;
  workdays: string | null;
  respectHospitalHolidays: boolean;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  isConfirmed: boolean;
}

export const RESOLVER_ALL_WORKDAYS = '1,2,3,4,5,6,0';
export const RESOLVER_WEEKDAY_WORKDAYS = '1,2,3,4,5';
const WORKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

export function resolverNormalizeYmd(raw: unknown): string {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const bkkMs = raw.getTime() + 7 * 3600_000;
    const bkkDate = new Date(bkkMs);
    const y = bkkDate.getUTCFullYear();
    const m = String(bkkDate.getUTCMonth() + 1).padStart(2, '0');
    const d = String(bkkDate.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const str = String(raw ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return str;
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(str)) {
    const parsed = new Date(str);
    if (!Number.isNaN(parsed.getTime())) {
      const bkkMs = parsed.getTime() + 7 * 3600_000;
      const bkkDate = new Date(bkkMs);
      const y = bkkDate.getUTCFullYear();
      const m = String(bkkDate.getUTCMonth() + 1).padStart(2, '0');
      const d = String(bkkDate.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
  }
  if (/^\d{4}-\d{2}-\d{2}\s/.test(str)) {
    return str.slice(0, 10);
  }
  return str;
}

export function isValidGregorianYmd(ymd: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
  const [y, m, d] = ymd.split('-').map(Number);
  if (y < 1900 || y > 2600 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() + 1 === m &&
    dt.getUTCDate() === d
  );
}

export function normalizeWorkdaysCsv(
  raw: unknown,
  fallback: string = RESOLVER_WEEKDAY_WORKDAYS
): string {
  if (raw === undefined || raw === null) return fallback;
  const tokens: string[] = Array.isArray(raw)
    ? raw.map((item) => String(item).trim())
    : String(raw)
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
  if (tokens.length === 0) return '';
  const validSet = new Set<number>();
  for (const tok of tokens) {
    if (/^[0-6]$/.test(tok)) {
      validSet.add(Number(tok));
    }
  }
  if (validSet.size === 0) return '';
  return WORKDAY_ORDER.filter((d) => validSet.has(d)).join(',');
}

export function resolverIsWorkDateInWorkdays(
  workDate: string,
  workdays: string | null | undefined
): boolean {
  if (workdays === undefined || workdays === null) return true;
  const trimmed = String(workdays).trim();
  if (!trimmed) return false;
  const [yStr, mStr, dStr] = resolverNormalizeYmd(workDate).split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (!y || !m || !d) return false;
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const allowed = new Set(
    trimmed
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^[0-6]$/.test(s))
      .map(Number)
  );
  return allowed.has(weekday);
}

export function resolverNormalizePersonnelTypeCode(rawCode: unknown, rawName?: unknown): string {
  const code = String(rawCode ?? '').trim().toUpperCase();
  const name = String(rawName ?? '').trim();

  if (code === '01' || code === '1' || code === 'CIVIL_SERVANT') return 'CIVIL_SERVANT';
  if (code === '02' || code === '2' || code === 'PERMANENT_EMP') return 'PERMANENT_EMP';
  if (code === '03' || code === '3' || code === 'GOV_EMPLOYEE') return 'GOV_EMPLOYEE';
  if (code === '04' || code === '4' || code === 'PUBLIC_HEALTH_EMP') return 'PUBLIC_HEALTH_EMP';
  if (code === '05' || code === '5' || code === '06' || code === '6' || code === 'TEMP_EMPLOYEE') {
    return 'TEMP_EMPLOYEE';
  }

  if (!code && name) {
    if (name.includes('ข้าราชการ')) return 'CIVIL_SERVANT';
    if (name.includes('ลูกจ้างประจำ')) return 'PERMANENT_EMP';
    if (name.includes('พนักงานราชการ')) return 'GOV_EMPLOYEE';
    if (name.includes('พกส') || name.includes('พนักงานกระทรวง')) return 'PUBLIC_HEALTH_EMP';
    if (name.includes('ชั่วคราว') || name.includes('รายวัน')) return 'TEMP_EMPLOYEE';
  }

  return code || 'UNKNOWN_TYPE';
}

export function resolvePolicyDefaultShiftSpec(policy: WorkSchedulePolicyRow | null | undefined): {
  shiftId: number;
  shiftCode: string;
  shiftName: string;
  shiftCategory: string;
  startTime: string;
  endTime: string;
  graceMinutes: number;
  cutoffTime: string;
  isCrossMidnight: number;
} | null {
  if (!policy || !policy.default_shift_id) return null;
  if (policy.default_shift_is_active !== undefined && Number(policy.default_shift_is_active) !== 1) {
    return null;
  }
  const startTime = String(policy.default_shift_start_time || '').trim();
  const endTime = String(policy.default_shift_end_time || '').trim();
  if (!startTime || !endTime) return null;
  return {
    shiftId: Number(policy.default_shift_id),
    shiftCode: String(policy.default_shift_code || '').trim(),
    shiftName: String(policy.default_shift_name || '').trim() || 'กะตามนโยบาย',
    shiftCategory: String(policy.default_shift_category || 'OFFICIAL').trim(),
    startTime,
    endTime,
    graceMinutes: Number(policy.default_shift_grace_minutes ?? 15),
    cutoffTime: String(policy.default_shift_cutoff_time || '11:00').trim(),
    isCrossMidnight: Number(policy.default_shift_is_cross_midnight ?? (endTime <= startTime ? 1 : 0)),
  };
}

export function resolveLegacyRuleDefaultShiftSpec(rule: ResolverPersonnelTypeRuleRow | null | undefined): {
  shiftId: number | null;
  shiftCode: string;
  shiftName: string;
  shiftCategory: string;
  startTime: string;
  endTime: string;
  graceMinutes: number;
  cutoffTime: string;
  isCrossMidnight: number;
} | null {
  if (!rule) return null;

  if (rule.default_shift_id && Number(rule.default_shift_is_active ?? 1) === 1) {
    const startTime = String(rule.default_shift_start_time || rule.default_start_time || '').trim();
    const endTime = String(rule.default_shift_end_time || rule.default_end_time || '').trim();
    if (!startTime || !endTime) return null;
    const isCross =
      rule.default_shift_is_cross_midnight !== undefined &&
      rule.default_shift_is_cross_midnight !== null
        ? Number(rule.default_shift_is_cross_midnight)
        : endTime <= startTime
          ? 1
          : 0;
    return {
      shiftId: Number(rule.default_shift_id),
      shiftCode: String(rule.default_shift_code || `DEF-${rule.personnel_type_code}`),
      shiftName: String(rule.default_shift_name || `เวรเริ่มต้น (${rule.personnel_type_name})`),
      shiftCategory: String(rule.default_shift_category || 'OFFICIAL'),
      startTime,
      endTime,
      graceMinutes: Number(rule.default_shift_grace_minutes ?? rule.default_grace_minutes ?? 15),
      cutoffTime: String(rule.default_shift_cutoff_time || rule.default_cutoff_time || '11:00'),
      isCrossMidnight: isCross,
    };
  }

  const legacyStart = String(rule.default_start_time || '').trim();
  const legacyEnd = String(rule.default_end_time || '').trim();
  if (!legacyStart || !legacyEnd) return null;

  return {
    shiftId: null,
    shiftCode: `DEF-${rule.personnel_type_code}`,
    shiftName: `เวรเริ่มต้น (${rule.personnel_type_name})`,
    shiftCategory: 'OFFICIAL',
    startTime: legacyStart,
    endTime: legacyEnd,
    graceMinutes: Number(rule.default_grace_minutes ?? 15),
    cutoffTime: String(rule.default_cutoff_time || '11:00'),
    isCrossMidnight: legacyEnd <= legacyStart ? 1 : 0,
  };
}

/**
 * โหลดนโยบายรูปแบบการทำงานที่เปิดใช้งานทั้งหมดพร้อมข้อมูลแม่แบบกะเริ่มต้น
 */
export async function loadActiveWorkSchedulePolicies(
  queryRunner: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]> = dbQuery,
  options?: { includeInactive?: boolean }
): Promise<WorkSchedulePolicyRow[]> {
  try {
    const activeWhere = options?.includeInactive ? '1=1' : 'p.is_active = 1';
    const rows = await queryRunner<WorkSchedulePolicyRow>(
      `SELECT p.*,
              s.shift_code AS default_shift_code,
              s.shift_name AS default_shift_name,
              s.shift_category AS default_shift_category,
              s.start_time AS default_shift_start_time,
              s.end_time AS default_shift_end_time,
              s.grace_minutes AS default_shift_grace_minutes,
              s.cutoff_time AS default_shift_cutoff_time,
              s.is_cross_midnight AS default_shift_is_cross_midnight,
              s.is_active AS default_shift_is_active
       FROM work_schedule_policies p
       LEFT JOIN shifts s ON s.id = p.default_shift_id
       WHERE ${activeWhere}
       ORDER BY p.effective_from DESC, p.id DESC`
    );
    return rows.map((r) => ({
      ...r,
      scope_level: String(r.scope_level || 'HOSPITAL').trim().toUpperCase() as PolicyScopeLevel,
      department_name: r.department_name ? String(r.department_name).trim() : null,
      person_id: r.person_id ? String(r.person_id).trim() : null,
      schedule_mode: String(r.schedule_mode || 'FIXED').trim().toUpperCase() as WorkScheduleMode,
      default_shift_id: r.default_shift_id !== null && r.default_shift_id !== undefined ? Number(r.default_shift_id) : null,
      workdays:
        r.workdays !== undefined && r.workdays !== null
          ? normalizeWorkdaysCsv(r.workdays, '')
          : null,
      respect_hospital_holidays: Number(r.respect_hospital_holidays ?? 1),
      effective_from: resolverNormalizeYmd(r.effective_from),
      effective_to:
        r.effective_to !== null && r.effective_to !== undefined && String(r.effective_to).trim() !== ''
          ? resolverNormalizeYmd(r.effective_to)
          : null,
      is_active: Number(r.is_active ?? 1),
      is_confirmed: Number(r.is_confirmed ?? 1),
    }));
  } catch {
    // Fallback cleanly before migration 007
    return [];
  }
}

/**
 * หานโยบายที่มีผลตามลำดับชั้น: PERSONNEL > DEPARTMENT > HOSPITAL
 * เฉพาะนโยบายที่มีผลบังคับใช้ ณ วัน workDate และ is_active = 1
 */
export function resolveWorkPolicyHierarchy(params: {
  personId: string;
  departmentName?: string | null;
  workDate: string;
  policies: readonly WorkSchedulePolicyRow[];
}): WorkSchedulePolicyRow | null {
  const pid = String(params.personId || '').trim();
  const dept = String(params.departmentName || '').trim();
  const workDate = resolverNormalizeYmd(params.workDate);

  const matching = params.policies.filter((p) => {
    if (Number(p.is_active ?? 1) !== 1) return false;
    const effFrom = resolverNormalizeYmd(p.effective_from);
    if (!effFrom || effFrom > workDate) return false;
    if (p.effective_to) {
      const effTo = resolverNormalizeYmd(p.effective_to);
      if (effTo && effTo < workDate) return false;
    }
    if (p.scope_level === 'PERSONNEL') return Boolean(pid && p.person_id === pid);
    if (p.scope_level === 'DEPARTMENT') return Boolean(dept && p.department_name === dept);
    return p.scope_level === 'HOSPITAL';
  });

  if (matching.length === 0) return null;

  const sortLatest = (a: WorkSchedulePolicyRow, b: WorkSchedulePolicyRow) =>
    b.effective_from.localeCompare(a.effective_from) || Number(b.id) - Number(a.id);

  const personal = matching.filter((m) => m.scope_level === 'PERSONNEL').sort(sortLatest);
  if (personal.length > 0) return personal[0];

  const departmental = matching.filter((m) => m.scope_level === 'DEPARTMENT').sort(sortLatest);
  if (departmental.length > 0) return departmental[0];

  const hospital = matching.filter((m) => m.scope_level === 'HOSPITAL').sort(sortLatest);
  return hospital[0] || null;
}

export function buildPolicySourceSummary(
  policy: WorkSchedulePolicyRow | null,
  legacyRule: ResolverPersonnelTypeRuleRow | null
): ResolvedPolicySource {
  if (policy) {
    const scopeLabelThai =
      policy.scope_level === 'PERSONNEL'
        ? `รายบุคคล (${policy.person_id})`
        : policy.scope_level === 'DEPARTMENT'
          ? `ระดับหน่วยงาน (${policy.department_name})`
          : 'ระดับโรงพยาบาล';
    return {
      level: policy.scope_level,
      policyId: Number(policy.id),
      scopeLabelThai,
      scheduleMode: policy.schedule_mode,
      defaultShiftId: policy.default_shift_id ? Number(policy.default_shift_id) : null,
      defaultShiftCode: policy.default_shift_code || null,
      defaultShiftName: policy.default_shift_name || null,
      workdays: policy.workdays || null,
      respectHospitalHolidays: Number(policy.respect_hospital_holidays ?? 1) === 1,
      effectiveFrom: policy.effective_from,
      effectiveTo: policy.effective_to || null,
      isConfirmed: Number(policy.is_confirmed ?? 1) === 1,
    };
  }

  if (legacyRule) {
    const spec = resolveLegacyRuleDefaultShiftSpec(legacyRule);
    return {
      level: 'LEGACY_TYPE_RULE',
      policyId: null,
      scopeLabelThai: `กติกาเดิมตามประเภท (${legacyRule.personnel_type_name})`,
      scheduleMode: spec ? 'FIXED' : 'LEGACY_UNCONFIRMED',
      defaultShiftId: spec?.shiftId ?? null,
      defaultShiftCode: spec?.shiftCode ?? null,
      defaultShiftName: spec?.shiftName ?? null,
      workdays: legacyRule.default_workdays || RESOLVER_WEEKDAY_WORKDAYS,
      respectHospitalHolidays: true,
      effectiveFrom: legacyRule.effective_from || null,
      effectiveTo: null,
      isConfirmed: false,
    };
  }

  return {
    level: 'NONE',
    policyId: null,
    scopeLabelThai: 'ยังไม่ได้ตั้งค่านโยบายเวลาทำงาน',
    scheduleMode: 'UNCONFIGURED',
    defaultShiftId: null,
    defaultShiftCode: null,
    defaultShiftName: null,
    workdays: null,
    respectHospitalHolidays: true,
    effectiveFrom: null,
    effectiveTo: null,
    isConfirmed: false,
  };
}

/**
 * Single Source of Truth สำหรับคำนวณตารางเวรที่มีผลจริงของบุคลากร 1 คนใน 1 วัน
 * ใช้ร่วมกันทั้ง Calendar Grid, Quick Daily Cell Modal, Processor, Completeness, Reports และ HR Work Center
 */
export function resolveEffectiveDailyScheduleUnified(params: {
  person: {
    person_id: string;
    department_name?: string | null;
    personnel_type_code?: string | null;
    personnel_type_name?: string | null;
  };
  workDate: string;
  activeAssignments: ResolverShiftAssignmentRow[];
  dailyOverride: ResolverDailyOverrideRow | null | undefined;
  rulesByCode: Map<string, ResolverPersonnelTypeRuleRow>;
  workPolicies?: readonly WorkSchedulePolicyRow[];
  hospitalHolidays?: readonly HospitalHolidayRow[];
  publicHoliday?: ResolverPublicHolidayRow | null;
  personalHoliday?: { reason?: string | null; source?: 'OVERRIDE' | 'LEAVE' } | null;
  isPeriodClosed?: boolean;
}): {
  state: DailyScheduleState;
  scheduleMode: WorkScheduleMode | 'UNCONFIGURED';
  policySource: ResolvedPolicySource;
  activePolicy: WorkSchedulePolicyRow | null;
  scopedHoliday: HospitalHolidayRow | null;
  isPeriodClosed: boolean;
  effectiveShifts: Array<{
    isDefaultFromType: boolean;
    assignmentId: number | null;
    shiftId: number | null;
    shiftCode: string;
    shiftName: string;
    startTime: string;
    endTime: string;
    graceMinutes: number;
    cutoffTime: string;
    isCrossMidnight: number;
  }>;
  defaultRule: ResolverPersonnelTypeRuleRow | null;
  unconfiguredMessage: string | null;
} {
  const workDate = resolverNormalizeYmd(params.workDate);
  const pid = String(params.person.person_id || '').trim();
  const dept = params.person.department_name ? String(params.person.department_name).trim() : null;

  const canonicalTypeCode = resolverNormalizePersonnelTypeCode(
    params.person.personnel_type_code,
    params.person.personnel_type_name
  );
  const directRule =
    params.rulesByCode.get(String(params.person.personnel_type_code || '').trim().toUpperCase()) ||
    params.rulesByCode.get(canonicalTypeCode) ||
    null;

  const activePolicy =
    params.workPolicies && params.workPolicies.length > 0
      ? resolveWorkPolicyHierarchy({
          personId: pid,
          departmentName: dept,
          workDate,
          policies: params.workPolicies,
        })
      : null;

  const policySource = buildPolicySourceSummary(activePolicy, directRule);
  const scopedHoliday =
    params.hospitalHolidays && params.hospitalHolidays.length > 0
      ? resolveHolidayForPersonDate({
          workDate,
          personId: pid,
          departmentName: dept,
          holidays: [...params.hospitalHolidays],
        })
      : null;
  const effectivePublicHoliday =
    params.publicHoliday !== undefined
      ? params.publicHoliday
      : holidayRowToPublicHolidayAdapter(scopedHoliday);

  const isPeriodClosedFlag = Boolean(params.isPeriodClosed);

  // 1. ตารางเวรรายบุคคล (Manual / Bulk / Rotating / Imported shift_assignments) มีผลสูงสุดเสมอ (แม้ตรงวันหยุด)
  if (params.activeAssignments.length > 0) {
    return {
      state: 'CUSTOM_ASSIGNED',
      scheduleMode: policySource.scheduleMode,
      policySource,
      activePolicy,
      scopedHoliday,
      isPeriodClosed: isPeriodClosedFlag,
      effectiveShifts: params.activeAssignments.map((a) => ({
        isDefaultFromType: false,
        assignmentId: a.id,
        shiftId: a.shift_id,
        shiftCode: a.snapshot_shift_code,
        shiftName: a.snapshot_shift_name,
        startTime: a.snapshot_start_time,
        endTime: a.snapshot_end_time,
        graceMinutes: Number(a.snapshot_grace_minutes ?? 15),
        cutoffTime: String(a.snapshot_cutoff_time || '11:00'),
        isCrossMidnight: Number(a.snapshot_is_cross_midnight ?? 0),
      })),
      defaultRule: directRule,
      unconfiguredMessage: null,
    };
  }

  // 2. ตั้งใจลบทุกกะ (Explicit No-Shift: CLEARED_ALL_SHIFTS)
  if (params.dailyOverride?.override_state === 'CLEARED_ALL_SHIFTS') {
    return {
      state: 'CLEARED_ALL_SHIFTS',
      scheduleMode: policySource.scheduleMode,
      policySource,
      activePolicy,
      scopedHoliday,
      isPeriodClosed: isPeriodClosedFlag,
      effectiveShifts: [],
      defaultRule: directRule,
      unconfiguredMessage: null,
    };
  }

  // 3. วันหยุดส่วนบุคคล / ลาเต็มวัน
  if (params.dailyOverride?.override_state === 'PERSONAL_HOLIDAY' || params.personalHoliday) {
    return {
      state: 'PERSONAL_HOLIDAY',
      scheduleMode: policySource.scheduleMode,
      policySource,
      activePolicy,
      scopedHoliday,
      isPeriodClosed: isPeriodClosedFlag,
      effectiveShifts: [],
      defaultRule: directRule,
      unconfiguredMessage: null,
    };
  }

  // 4. กรณีมี Work Schedule Policy ชัดเจน (PERSONNEL > DEPARTMENT > HOSPITAL)
  if (activePolicy) {
    if (activePolicy.schedule_mode === 'SHIFT') {
      // โหมดทำงานเป็นกะ: ไม่สร้างเวรอัตโนมัติ ไม่หยุดเสาร์-อาทิตย์หรือวันหยุดราชการอัตโนมัติ
      // วันที่ยังไม่จัดเวร -> WAITING_SCHEDULE ("รอจัดเวร")
      return {
        state: 'WAITING_SCHEDULE',
        scheduleMode: 'SHIFT',
        policySource,
        activePolicy,
        scopedHoliday,
        isPeriodClosed: isPeriodClosedFlag,
        effectiveShifts: [],
        defaultRule: directRule,
        unconfiguredMessage: 'โหมดทำงานเป็นกะ — รอจัดเวร',
      };
    }

    if (activePolicy.schedule_mode === 'LEGACY_UNCONFIRMED') {
      return {
        state: 'WAITING_POLICY',
        scheduleMode: 'LEGACY_UNCONFIRMED',
        policySource,
        activePolicy,
        scopedHoliday,
        isPeriodClosed: isPeriodClosedFlag,
        effectiveShifts: [],
        defaultRule: directRule,
        unconfiguredMessage: 'รอตั้งค่านโยบายรูปแบบการทำงาน',
      };
    }

    // โหมด FIXED: ตรวจวันหยุดโรงพยาบาลตามสิทธิ์ respect_hospital_holidays -> วันหยุดประจำสัปดาห์ -> กะเริ่มต้น
    if (
      Number(activePolicy.respect_hospital_holidays ?? 1) === 1 &&
      effectivePublicHoliday &&
      Number(effectivePublicHoliday.is_active ?? 1) === 1
    ) {
      return {
        state: 'PUBLIC_HOLIDAY',
        scheduleMode: 'FIXED',
        policySource,
        activePolicy,
        scopedHoliday,
        isPeriodClosed: isPeriodClosedFlag,
        effectiveShifts: [],
        defaultRule: directRule,
        unconfiguredMessage: null,
      };
    }

    const fixedSpec = resolvePolicyDefaultShiftSpec(activePolicy);
    if (!fixedSpec) {
      return {
        state: 'WAITING_POLICY',
        scheduleMode: 'FIXED',
        policySource,
        activePolicy,
        scopedHoliday,
        isPeriodClosed: isPeriodClosedFlag,
        effectiveShifts: [],
        defaultRule: directRule,
        unconfiguredMessage: 'นโยบายเวลาราชการ/เวลาคงที่ยังไม่ได้เลือกแม่แบบกะเริ่มต้น',
      };
    }

    if (!resolverIsWorkDateInWorkdays(workDate, activePolicy.workdays)) {
      return {
        state: 'NON_WORKING_DAY',
        scheduleMode: 'FIXED',
        policySource,
        activePolicy,
        scopedHoliday,
        isPeriodClosed: isPeriodClosedFlag,
        effectiveShifts: [],
        defaultRule: directRule,
        unconfiguredMessage: null,
      };
    }

    return {
      state:
        params.dailyOverride?.override_state === 'RESTORED_DEFAULT'
          ? 'RESTORED_DEFAULT'
          : 'DEFAULT_FROM_TYPE',
      scheduleMode: 'FIXED',
      policySource,
      activePolicy,
      scopedHoliday,
      isPeriodClosed: isPeriodClosedFlag,
      effectiveShifts: [
        {
          isDefaultFromType: true,
          assignmentId: null,
          shiftId: fixedSpec.shiftId,
          shiftCode: fixedSpec.shiftCode,
          shiftName: fixedSpec.shiftName,
          startTime: fixedSpec.startTime,
          endTime: fixedSpec.endTime,
          graceMinutes: fixedSpec.graceMinutes,
          cutoffTime: fixedSpec.cutoffTime,
          isCrossMidnight: fixedSpec.isCrossMidnight,
        },
      ],
      defaultRule: directRule,
      unconfiguredMessage: null,
    };
  }

  // 5. ไม่มี Work Schedule Policy -> ใช้พฤติกรรม Backward Compatibility กับวันหยุด + personnel_type_rules
  if (effectivePublicHoliday && Number(effectivePublicHoliday.is_active ?? 1) === 1) {
    return {
      state: 'PUBLIC_HOLIDAY',
      scheduleMode: policySource.scheduleMode,
      policySource,
      activePolicy: null,
      scopedHoliday,
      isPeriodClosed: isPeriodClosedFlag,
      effectiveShifts: [],
      defaultRule: directRule,
      unconfiguredMessage: null,
    };
  }

  const isLegacyRuleActive =
    directRule !== null &&
    Number(directRule.is_active ?? 1) === 1 &&
    resolverNormalizeYmd(directRule.effective_from || '2026-01-01') <= workDate;

  const legacySpec = isLegacyRuleActive ? resolveLegacyRuleDefaultShiftSpec(directRule) : null;
  if (!directRule || !isLegacyRuleActive || !legacySpec) {
    return {
      state: 'UNCONFIGURED_DEFAULT_RULE',
      scheduleMode: 'UNCONFIGURED',
      policySource,
      activePolicy: null,
      scopedHoliday,
      isPeriodClosed: isPeriodClosedFlag,
      effectiveShifts: [],
      defaultRule: directRule,
      unconfiguredMessage: `ยังไม่ได้ตั้งค่านโยบาย/กะเริ่มต้นสำหรับ (${params.person.personnel_type_name || canonicalTypeCode})`,
    };
  }

  if (!resolverIsWorkDateInWorkdays(workDate, directRule.default_workdays)) {
    return {
      state: 'NON_WORKING_DAY',
      scheduleMode: 'FIXED',
      policySource,
      activePolicy: null,
      scopedHoliday,
      isPeriodClosed: isPeriodClosedFlag,
      effectiveShifts: [],
      defaultRule: directRule,
      unconfiguredMessage: null,
    };
  }

  return {
    state:
      params.dailyOverride?.override_state === 'RESTORED_DEFAULT'
        ? 'RESTORED_DEFAULT'
        : 'DEFAULT_FROM_TYPE',
    scheduleMode: 'FIXED',
    policySource,
    activePolicy: null,
    scopedHoliday,
    isPeriodClosed: isPeriodClosedFlag,
    effectiveShifts: [
      {
        isDefaultFromType: true,
        assignmentId: null,
        shiftId: legacySpec.shiftId,
        shiftCode: legacySpec.shiftCode,
        shiftName: legacySpec.shiftName,
        startTime: legacySpec.startTime,
        endTime: legacySpec.endTime,
        graceMinutes: legacySpec.graceMinutes,
        cutoffTime: legacySpec.cutoffTime,
        isCrossMidnight: legacySpec.isCrossMidnight,
      },
    ],
    defaultRule: directRule,
    unconfiguredMessage: null,
  };
}
