/**
 * ============================================================================
 * ไฟล์: backend/src/modules/attendance/processor.ts
 * หน้าที่: เครื่องมือประมวลผลและคำนวณเวลาปฏิบัติงาน (Attendance Reprocess Engine)
 * ============================================================================
 * กฎธุรกิจสำคัญ (ATT-01 ถึง ATT-16):
 * 1. ห้ามแก้ไขหรือลบข้อมูลในตาราง `raw_scans` เด็ดขาด (Immutable Raw Scans)
 * 2. ใช้ Global Multi-Shift Matching Engine (`matchingEngine.ts`) ประเมินทุกกะของบุคลากรร่วมกัน
 *    - เรียง Raw Scan ตาม `(canonical_bkk_time ASC, id ASC)` (ATT-02, TC-29)
 *    - ห้ามใช้ Raw Scan ID ซ้ำเกิน 1 บทบาท และบันทึกหลักฐานลง `attendance_raw_scan_usage` (ATT-03, ATT-09)
 *    - รองรับกะต่อเนื่องห่างกัน 1 นาทีโดยใช้สแกนคนละรายการ (ATT-04, ATT-05)
 *    - ใช้สแกนแรกที่เหมาะสมเป็น IN และสแกนแรกที่เหมาะสมเป็น OUT หลังจัดสรรทุกกะแล้ว (ATT-06, ATT-07)
 *    - กรณีสแกนเดียวทับซ้อนระหว่าง OUT กะแรกกับ IN กะถัดไป ให้จัดเป็น IN กะถัดไปก่อนโดยไม่ใช้ซ้ำ (ATT-16)
 *    - คำนวณออกก่อนเวลา (`early_checkout_indicator`, `early_checkout_minutes`) แยกจากสถานะความครบถ้วน (ATT-10, ATT-12, ATT-14)
 *    - รองรับการลาครึ่งวัน (`attendance_leaves`) โดยไม่แก้ไขแม่แบบกะทำงาน (ATT-15)
 * 3. การรัน Reprocess ซ้ำ (ATT-13):
 *    - รักษา `attendance_notes`, `hr_review_history`, `review_reason`, `reviewed_by`, `reviewed_at` เดิมไว้ครบถ้วน
 *    - หากผลจับคู่เปลี่ยนแปลงบนรายการที่เคยตรวจสอบแล้วหรือมีหมายเหตุ จะเปลี่ยน `review_status` เป็น `NEEDS_RE_REVIEW`
 *      และทำเครื่องหมาย `needs_re_review = 1` บนหมายเหตุ พร้อมบันทึกประวัติลง `attendance_matching_history`
 * ============================================================================
 */

import { dbQuery, dbExecute } from '../../database/adapter.ts';
import { writeAuditLog } from '../audit/service.ts';
import {
  normalizeWorkDateString,
  resolveEffectiveDailyScheduleForPersonDate,
  computeAbsoluteIntervalMinutes,
  loadPersonnelTypeRulesWithDefaultShifts,
  isFullDayPersonalHolidayLeaveType,
  type DailyOverrideRow,
  type ExistingAssignmentRow,
  type PersonnelTypeRuleRow,
} from '../shifts/routes.ts';
import {
  holidayRowToPublicHolidayAdapter,
  loadHospitalHolidaysForRange,
  resolveHolidayForPersonDate,
} from '../holidays/service.ts';
import { loadActiveWorkSchedulePolicies } from '../shifts/resolver.ts';
import {
  applyEffectiveDateRangeGuard,
  getSystemEffectiveDatePolicy,
} from '../settings/effectiveDate.ts';
import { extractYearMonth, findClosedPeriodsInRange } from '../periods/lock.ts';
import {
  addDaysYmd,
  matchPersonShiftsGlobally,
  type AttendanceCompletenessStatus,
  type LegacyAttendanceStatus,
  type MatchingLeaveInput,
  type MatchingRawScanInput,
  type MatchingShiftInput,
  type MatchedShiftOutcome,
} from './matchingEngine.ts';

export const ATTENDANCE_RULE_VERSION = 'v2.3.0-global-match-bkk';

export interface ReprocessOptions {
  dateFrom: string; // YYYY-MM-DD
  dateTo: string;   // YYYY-MM-DD
  personId?: string;
  machineNo?: number | null;
  referenceNowBkk?: string; // YYYY-MM-DD HH:mm:ss (defaults to current Asia/Bangkok time)
  actorUsername: string;
  actorRole?: string;
  requestId?: string;
  ipAddress?: string;
  skipMappingResolution?: boolean;
  historicalMappingMode?: 'NONE' | 'AUTHORIZED_SCOPE';
  historicalScopeDateFrom?: string | null;
  historicalScopeDateTo?: string | null;
  historicalMachineNo?: number | null;
  historicalAllowedRawScanIds?: Set<number>;
}

export interface CalculatedShiftAttendance {
  personId: string;
  workDate: string;
  shiftAssignmentId: number | null;
  shiftCode: string | null;
  shiftName: string | null;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  evaluatedStartTime: string | null;
  evaluatedEndTime: string | null;
  cutoffTimestamp: string | null;
  checkInTime: string | null;
  checkOutTime: string | null;
  checkInRawScanId: number | null;
  checkOutRawScanId: number | null;
  status: LegacyAttendanceStatus;
  attendanceStatus: AttendanceCompletenessStatus;
  secondaryFlags: string | null;
  isLate: number;
  lateMinutes: number;
  earlyCheckoutIndicator: number;
  earlyCheckoutMinutes: number;
  matchingRule: string;
  leaveId: number | null;
  leaveType: string | null;
  leaveStartTime: string | null;
  leaveEndTime: string | null;
}

const BKK_TIMESTAMP_FORMATTER = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Bangkok',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export function getBangkokNowString(): string {
  return BKK_TIMESTAMP_FORMATTER.format(new Date());
}

/**
 * แปลงค่า Timestamp (Date / ISO / 'YYYY-MM-DD HH:mm:ss') ให้เป็นรูปแบบมาตรฐานเขตเวลา Asia/Bangkok ('YYYY-MM-DD HH:mm:ss')
 * ป้องกันปัญหา Date object จาก MySQL2 หรือรูปแบบที่มีตัวคั่น 'T' ทำให้เปรียบเทียบวันที่/เวลาคลาดเคลื่อน
 */
export function normalizeBkkTimestamp(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? '' : BKK_TIMESTAMP_FORMATTER.format(raw);
  }
  const str = String(raw).trim();
  if (!str) return '';
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(str)) {
    const parsed = new Date(str);
    if (!Number.isNaN(parsed.getTime())) {
      return BKK_TIMESTAMP_FORMATTER.format(parsed);
    }
  }
  const match = /^(\d{4}-\d{2}-\d{2})[T\s]+(\d{2}:\d{2})(?::(\d{2}))?/.exec(str);
  if (match) {
    return `${match[1]} ${match[2]}:${match[3] || '00'}`;
  }
  return str.replace('T', ' ').slice(0, 19);
}

function normalizeNullableBkkTimestamp(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const normalized = normalizeBkkTimestamp(raw);
  return normalized ? normalized : null;
}

export async function getHalfDayPreCheckinWindowMinutes(): Promise<number> {
  try {
    const rows = await dbQuery<{ setting_value: string }>(
      "SELECT setting_value FROM attendance_settings WHERE setting_key = 'half_day_pre_checkin_window_minutes' LIMIT 1"
    );
    if (rows.length > 0) {
      const parsed = Number(rows[0].setting_value);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 240) {
        return Math.round(parsed);
      }
    }
  } catch {
    // Fallback to 60 minutes if settings table is not yet initialized
  }
  return 60;
}

interface NormalizedFingerprintMappingRow {
  id?: number;
  person_id: string;
  fingle_id: string;
  effective_from: string;
  effective_to: string | null;
  conflict_state: string;
}

export type UnmatchedReasonCode =
  | 'NO_FINGERPRINT_MAPPING'
  | 'BEFORE_EFFECTIVE_FROM'
  | 'AFTER_EFFECTIVE_TO'
  | 'DUPLICATE_CONFLICT';

export interface UnmatchedReasonBreakdown {
  NO_FINGERPRINT_MAPPING: number;
  BEFORE_EFFECTIVE_FROM: number;
  AFTER_EFFECTIVE_TO: number;
  DUPLICATE_CONFLICT: number;
}

export interface UnmatchedScanSample {
  enrollNumber: string;
  scanDate: string;
  reasonCode: UnmatchedReasonCode;
  reasonThai: string;
}

export const HISTORICAL_AUTHORIZED_NOTE_PREFIX = '[HISTORICAL_AUTHORIZED]';

export interface PersonnelMappingGuardRow {
  person_id: string;
  fingle_id: string | null;
  is_active: number;
  mapping_status: string;
}

export interface MappingResolutionStats {
  totalEvaluated: number;
  newlyMatched: number;
  existingUnmappedReprocessed: number;
  matchedCount: number;
  normalMappedCount: number;
  historicalMappedCount: number;
  historicalNewlyMatchedCount: number;
  historicalEligibleRemainingCount: number;
  historicalEligibleRawScanIds: number[];
  unmatchedCount: number;
  conflictCount: number;
  batchesProcessed: number;
  unmatchedReasons: UnmatchedReasonBreakdown;
  unmatchedSamples: UnmatchedScanSample[];
}

export interface HistoricalScopeInspectionResult {
  dateFrom: string;
  dateTo: string;
  machineNo: number | null;
  totalRawInScope: number;
  existingRawInScopeCount: number;
  alreadyMappedCount: number;
  normalEligibleCount: number;
  historicalEligibleCount: number;
  historicalEligibleRawScanIds: number[];
  historicalEligibleSamples: Array<{
    personId: string;
    fingleId: string;
    scanDate: string;
    effectiveFrom: string;
  }>;
  unmatchedCount: number;
  conflictCount: number;
  unmatchedReasons: UnmatchedReasonBreakdown;
  protectedAttendanceCount: number;
  closedPeriods: string[];
}

function evaluateScanMappingAgainstRows(
  enrollNumber: string,
  scanDateYmd: string,
  normalizedMappings: NormalizedFingerprintMappingRow[]
): {
  state: 'MATCHED' | 'UNMATCHED' | 'CONFLICT';
  personId: string | null;
  ruleNote: string;
  reasonCode: UnmatchedReasonCode | null;
  reasonThai: string | null;
} {
  const trimmedEnroll = String(enrollNumber || '').trim();
  const enrollRows = normalizedMappings.filter((m) => m.fingle_id === trimmedEnroll);
  const matchingRows = enrollRows.filter((m) => {
    if (m.effective_from > scanDateYmd) return false;
    if (m.effective_to && m.effective_to < scanDateYmd) return false;
    return true;
  });

  if (matchingRows.length === 1 && matchingRows[0].conflict_state === 'NONE') {
    return {
      state: 'MATCHED',
      personId: matchingRows[0].person_id,
      ruleNote: `Matched via fingerprint_mappings (${matchingRows[0].effective_from})`,
      reasonCode: null,
      reasonThai: null,
    };
  }
  if (
    matchingRows.length > 1 ||
    (matchingRows.length === 1 && matchingRows[0].conflict_state !== 'NONE')
  ) {
    return {
      state: 'CONFLICT',
      personId: null,
      ruleNote: 'DUPLICATE_ACTIVE_MAPPING: Duplicate or conflicting FINGLE_ID mapping in effective range',
      reasonCode: 'DUPLICATE_CONFLICT',
      reasonThai: `รหัสสแกน ${trimmedEnroll} ผูกซ้ำหรือขัดแย้งกันในช่วงวันที่ ${scanDateYmd}`,
    };
  }
  if (enrollRows.length > 0) {
    const earliestFrom = enrollRows
      .map((r) => r.effective_from)
      .filter(Boolean)
      .sort()[0];
    if (earliestFrom && scanDateYmd < earliestFrom) {
      return {
        state: 'UNMATCHED',
        personId: null,
        ruleNote: `BEFORE_EFFECTIVE_FROM: Scan date ${scanDateYmd} is earlier than fingerprint_mapping effective_from (${earliestFrom})`,
        reasonCode: 'BEFORE_EFFECTIVE_FROM',
        reasonThai: `รหัสสแกน ${trimmedEnroll} มีการสแกนวันที่ ${scanDateYmd} ก่อนวันที่มีผลของรหัสสแกน (${earliestFrom})`,
      };
    }
    const latestTo = enrollRows
      .map((r) => r.effective_to)
      .filter((v): v is string => Boolean(v))
      .sort()
      .at(-1);
    if (latestTo && scanDateYmd > latestTo) {
      return {
        state: 'UNMATCHED',
        personId: null,
        ruleNote: `AFTER_EFFECTIVE_TO: Scan date ${scanDateYmd} is after fingerprint_mapping effective_to (${latestTo})`,
        reasonCode: 'AFTER_EFFECTIVE_TO',
        reasonThai: `รหัสสแกน ${trimmedEnroll} มีการสแกนวันที่ ${scanDateYmd} หลังวันสิ้นสุดการถือครอง (${latestTo})`,
      };
    }
  }
  return {
    state: 'UNMATCHED',
    personId: null,
    ruleNote: 'NO_FINGERPRINT_MAPPING: No active fingerprint_mapping found for enroll_number on scan date',
    reasonCode: 'NO_FINGERPRINT_MAPPING',
    reasonThai: `ไม่พบข้อมูลบุคลากรที่ผูกรหัสสแกน ${trimmedEnroll} ในทะเบียนบุคลากร`,
  };
}

function buildHistoricalAuthorizedRuleNote(params: {
  enrollNumber: string;
  effectiveFrom: string;
  scopeFrom?: string | null;
  scopeTo?: string | null;
  actor?: string | null;
}): string {
  const scopeLabel =
    params.scopeFrom && params.scopeTo
      ? `${params.scopeFrom}..${params.scopeTo}`
      : 'AUTHORIZED_SCOPE';
  const raw = `${HISTORICAL_AUTHORIZED_NOTE_PREFIX} Historical scan matched for FINGLE_ID ${params.enrollNumber} (effective_from=${params.effectiveFrom}, scope=${scopeLabel}, by=${params.actor || 'SYSTEM'})`;
  return raw.length > 480 ? raw.slice(0, 480) : raw;
}

function evaluateHistoricalMappingEligibility(params: {
  enrollNumber: string;
  scanDateYmd: string;
  enrollRows: NormalizedFingerprintMappingRow[];
  personnelById: Map<string, PersonnelMappingGuardRow>;
  personIdsByFingleId: Map<string, Set<string>>;
  normalOutcome: ReturnType<typeof evaluateScanMappingAgainstRows>;
}): {
  eligible: boolean;
  personId: string | null;
  effectiveFrom: string | null;
  blockingReasonCode: UnmatchedReasonCode | null;
} {
  const { enrollNumber, scanDateYmd, enrollRows, personnelById, personIdsByFingleId, normalOutcome } = params;
  const trimmedEnroll = String(enrollNumber || '').trim();

  if (normalOutcome.state !== 'UNMATCHED' || normalOutcome.reasonCode !== 'BEFORE_EFFECTIVE_FROM') {
    return {
      eligible: false,
      personId: null,
      effectiveFrom: null,
      blockingReasonCode: normalOutcome.reasonCode,
    };
  }

  if (enrollRows.length === 0) {
    return { eligible: false, personId: null, effectiveFrom: null, blockingReasonCode: 'NO_FINGERPRINT_MAPPING' };
  }

  // Must map cleanly to ONE unique person_id with zero conflicts
  const distinctPersonIds = new Set(enrollRows.map((r) => r.person_id).filter(Boolean));
  if (distinctPersonIds.size !== 1) {
    return { eligible: false, personId: null, effectiveFrom: null, blockingReasonCode: 'DUPLICATE_CONFLICT' };
  }

  if (enrollRows.some((r) => r.conflict_state !== 'NONE')) {
    return { eligible: false, personId: null, effectiveFrom: null, blockingReasonCode: 'DUPLICATE_CONFLICT' };
  }

  const candidatePersonId = Array.from(distinctPersonIds)[0];

  // Cross-check personnel table so no other person currently holds the same FINGLE_ID
  const holders = personIdsByFingleId.get(trimmedEnroll);
  if (holders) {
    for (const holderPid of holders) {
      if (holderPid !== candidatePersonId) {
        return { eligible: false, personId: null, effectiveFrom: null, blockingReasonCode: 'DUPLICATE_CONFLICT' };
      }
    }
  }

  const personRow = personnelById.get(candidatePersonId);
  if (!personRow) {
    return { eligible: false, personId: null, effectiveFrom: null, blockingReasonCode: 'NO_FINGERPRINT_MAPPING' };
  }
  if (String(personRow.mapping_status || '').trim().toUpperCase() === 'DUPLICATE_FINGLE_ID') {
    return { eligible: false, personId: null, effectiveFrom: null, blockingReasonCode: 'DUPLICATE_CONFLICT' };
  }

  // Never bypass AFTER_EFFECTIVE_TO or inactive/resigned personnel without valid effective_to coverage
  const hasEndedBeforeScan = enrollRows.some((r) => Boolean(r.effective_to && scanDateYmd > r.effective_to));
  if (hasEndedBeforeScan) {
    return { eligible: false, personId: null, effectiveFrom: null, blockingReasonCode: 'AFTER_EFFECTIVE_TO' };
  }
  if (Number(personRow.is_active) === 0) {
    const hasCoveringEffectiveTo = enrollRows.some((r) => Boolean(r.effective_to && scanDateYmd <= r.effective_to));
    if (!hasCoveringEffectiveTo) {
      return { eligible: false, personId: null, effectiveFrom: null, blockingReasonCode: 'AFTER_EFFECTIVE_TO' };
    }
  }

  const earliestFrom = enrollRows
    .map((r) => r.effective_from)
    .filter(Boolean)
    .sort()[0] || null;

  return {
    eligible: true,
    personId: candidatePersonId,
    effectiveFrom: earliestFrom,
    blockingReasonCode: null,
  };
}

async function loadPersonnelMappingGuards(): Promise<{
  personnelById: Map<string, PersonnelMappingGuardRow>;
  personIdsByFingleId: Map<string, Set<string>>;
}> {
  const rows = await dbQuery<{
    person_id: string;
    fingle_id: string | null;
    is_active: number;
    mapping_status: string;
  }>('SELECT person_id, fingle_id, is_active, mapping_status FROM personnel');

  const personnelById = new Map<string, PersonnelMappingGuardRow>();
  const personIdsByFingleId = new Map<string, Set<string>>();

  for (const r of rows) {
    const pid = String(r.person_id ?? '').trim();
    if (!pid) continue;
    const fingle = r.fingle_id !== null && r.fingle_id !== undefined && String(r.fingle_id).trim() !== ''
      ? String(r.fingle_id).trim()
      : null;
    personnelById.set(pid, {
      person_id: pid,
      fingle_id: fingle,
      is_active: Number(r.is_active ?? 1),
      mapping_status: String(r.mapping_status || 'VALID').trim(),
    });
    if (fingle) {
      const set = personIdsByFingleId.get(fingle) || new Set<string>();
      set.add(pid);
      personIdsByFingleId.set(fingle, set);
    }
  }

  return { personnelById, personIdsByFingleId };
}

async function loadNormalizedFingerprintMappings(): Promise<NormalizedFingerprintMappingRow[]> {
  const rawMappings = await dbQuery<{
    id?: number;
    person_id: string;
    fingle_id: string;
    effective_from: unknown;
    effective_to: unknown;
    conflict_state: string;
  }>('SELECT id, person_id, fingle_id, effective_from, effective_to, conflict_state FROM fingerprint_mappings');

  return rawMappings
    .map((m) => ({
      id: m.id,
      person_id: String(m.person_id ?? '').trim(),
      fingle_id: String(m.fingle_id ?? '').trim(),
      effective_from: normalizeWorkDateString(m.effective_from),
      effective_to:
        m.effective_to !== null && m.effective_to !== undefined && String(m.effective_to).trim() !== ''
          ? normalizeWorkDateString(m.effective_to)
          : null,
      conflict_state: String(m.conflict_state || 'NONE').trim().toUpperCase(),
    }))
    .filter((m) => Boolean(m.person_id && m.fingle_id && m.effective_from));
}

/**
 * ตรวจสอบขอบเขตข้อมูลสแกนย้อนหลังแบบอ่านอย่างเดียว (Read-Only สำหรับ Preview & HR Confirmation Dialog)
 * - ใช้ Logic เดียวกับ Unified Mapping Engine ทุกประการ
 * - ไม่แก้ไข raw_scans, raw_scan_mappings หรือ fingerprint_mappings
 */
export async function inspectHistoricalMappingScope(params: {
  dateFrom: string;
  dateTo: string;
  machineNo?: number | null;
  personId?: string;
}): Promise<HistoricalScopeInspectionResult> {
  const effectivePolicy = await getSystemEffectiveDatePolicy();
  const guard = applyEffectiveDateRangeGuard(
    params.dateFrom,
    params.dateTo,
    effectivePolicy,
    'PROCESS'
  );
  if (guard.fullyExcluded) {
    return {
      dateFrom: normalizeWorkDateString(params.dateFrom),
      dateTo: normalizeWorkDateString(params.dateTo),
      machineNo: params.machineNo ?? null,
      totalRawInScope: 0,
      existingRawInScopeCount: 0,
      alreadyMappedCount: 0,
      normalEligibleCount: 0,
      historicalEligibleCount: 0,
      historicalEligibleRawScanIds: [],
      historicalEligibleSamples: [],
      unmatchedCount: 0,
      conflictCount: 0,
      unmatchedReasons: {
        NO_FINGERPRINT_MAPPING: 0,
        BEFORE_EFFECTIVE_FROM: 0,
        AFTER_EFFECTIVE_TO: 0,
        DUPLICATE_CONFLICT: 0,
      },
      protectedAttendanceCount: 0,
      closedPeriods: [],
    };
  }
  const normFrom = guard.effectiveFrom;
  const normTo = guard.effectiveTo;
  const machineNo = params.machineNo ?? null;

  const normalizedMappings = await loadNormalizedFingerprintMappings();
  const mappingsByEnroll = new Map<string, NormalizedFingerprintMappingRow[]>();
  for (const m of normalizedMappings) {
    const list = mappingsByEnroll.get(m.fingle_id) || [];
    list.push(m);
    mappingsByEnroll.set(m.fingle_id, list);
  }
  const { personnelById, personIdsByFingleId } = await loadPersonnelMappingGuards();

  const scanSqlParams: unknown[] = [`${normFrom} 00:00:00`, `${normTo} 23:59:59`];
  let machineClause = '';
  if (machineNo !== null) {
    machineClause = ' AND rs.machine_no = ?';
    scanSqlParams.push(machineNo);
  }
  const personEnrollFilter = params.personId
    ? personnelById.get(String(params.personId).trim())?.fingle_id || null
    : null;
  let enrollClause = '';
  if (personEnrollFilter) {
    enrollClause = ' AND TRIM(rs.enroll_number) = ?';
    scanSqlParams.push(personEnrollFilter);
  }

  const scans = await dbQuery<{
    id: number;
    machine_no: number;
    enroll_number: string;
    canonical_bkk_time: unknown;
    matched_person_id: string | null;
    mapping_state: string | null;
    mapping_rule_note: string | null;
  }>(
    `SELECT rs.id, rs.machine_no, rs.enroll_number, rs.canonical_bkk_time,
            rsm.matched_person_id, rsm.mapping_state, rsm.mapping_rule_note
     FROM raw_scans rs
     LEFT JOIN raw_scan_mappings rsm ON rsm.raw_scan_id = rs.id
     WHERE rs.canonical_bkk_time >= ? AND rs.canonical_bkk_time <= ?${machineClause}${enrollClause}
     ORDER BY rs.canonical_bkk_time ASC, rs.id ASC`,
    scanSqlParams
  );

  let alreadyMappedCount = 0;
  let normalEligibleCount = 0;
  let historicalEligibleCount = 0;
  let unmatchedCount = 0;
  let conflictCount = 0;
  const historicalEligibleRawScanIds: number[] = [];
  const historicalEligibleSamples: Array<{
    personId: string;
    fingleId: string;
    scanDate: string;
    effectiveFrom: string;
  }> = [];
  const sampleKeys = new Set<string>();
  const unmatchedReasons: UnmatchedReasonBreakdown = {
    NO_FINGERPRINT_MAPPING: 0,
    BEFORE_EFFECTIVE_FROM: 0,
    AFTER_EFFECTIVE_TO: 0,
    DUPLICATE_CONFLICT: 0,
  };

  for (const s of scans) {
    const scanId = Number(s.id);
    const scanDate = normalizeBkkTimestamp(s.canonical_bkk_time).slice(0, 10);
    const trimmedEnroll = String(s.enroll_number || '').trim();
    const enrollRows = mappingsByEnroll.get(trimmedEnroll) || [];
    const normalOutcome = evaluateScanMappingAgainstRows(trimmedEnroll, scanDate, enrollRows);
    const alreadyHistoricalAuthorized =
      s.mapping_state === 'MATCHED' &&
      Boolean(s.matched_person_id) &&
      String(s.mapping_rule_note || '').startsWith(HISTORICAL_AUTHORIZED_NOTE_PREFIX);

    if (normalOutcome.state === 'MATCHED' && normalOutcome.personId) {
      normalEligibleCount++;
      if (s.mapping_state === 'MATCHED' && s.matched_person_id) {
        alreadyMappedCount++;
      }
      continue;
    }

    if (normalOutcome.reasonCode === 'BEFORE_EFFECTIVE_FROM') {
      const eligibility = evaluateHistoricalMappingEligibility({
        enrollNumber: trimmedEnroll,
        scanDateYmd: scanDate,
        enrollRows,
        personnelById,
        personIdsByFingleId,
        normalOutcome,
      });

      if (alreadyHistoricalAuthorized && eligibility.eligible && String(s.matched_person_id).trim() === eligibility.personId) {
        alreadyMappedCount++;
        continue;
      }

      if (eligibility.eligible && eligibility.personId) {
        historicalEligibleCount++;
        historicalEligibleRawScanIds.push(scanId);
        unmatchedReasons.BEFORE_EFFECTIVE_FROM++;
        const sk = `${eligibility.personId}:${trimmedEnroll}`;
        if (historicalEligibleSamples.length < 10 && !sampleKeys.has(sk)) {
          sampleKeys.add(sk);
          historicalEligibleSamples.push({
            personId: eligibility.personId,
            fingleId: trimmedEnroll,
            scanDate,
            effectiveFrom: eligibility.effectiveFrom || '-',
          });
        }
      } else {
        const blockReason = eligibility.blockingReasonCode || 'DUPLICATE_CONFLICT';
        if (blockReason === 'DUPLICATE_CONFLICT') {
          conflictCount++;
        } else {
          unmatchedCount++;
        }
        unmatchedReasons[blockReason]++;
      }
      continue;
    }

    if (normalOutcome.state === 'CONFLICT') {
      conflictCount++;
      unmatchedReasons.DUPLICATE_CONFLICT++;
    } else {
      unmatchedCount++;
      if (normalOutcome.reasonCode) {
        unmatchedReasons[normalOutcome.reasonCode]++;
      }
    }
  }

  // Count protected attendance rows (VERIFIED_APPROVED / REVIEWED / NEEDS_RE_REVIEW / locked / noted)
  const attParams: unknown[] = [normFrom, normTo];
  let attPersonClause = '';
  if (params.personId) {
    attPersonClause = ' AND a.person_id = ?';
    attParams.push(String(params.personId).trim());
  }
  const protectedRows = await dbQuery<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt
     FROM attendance a
     WHERE a.work_date >= ? AND a.work_date <= ?${attPersonClause}
       AND (
         a.review_status IN ('REVIEWED', 'VERIFIED_APPROVED', 'NEEDS_RE_REVIEW')
         OR COALESCE(a.is_locked_period, 0) = 1
         OR EXISTS (SELECT 1 FROM attendance_notes n WHERE n.attendance_id = a.id)
         OR EXISTS (SELECT 1 FROM hr_review_history h WHERE h.attendance_id = a.id)
       )`,
    attParams
  );
  const protectedAttendanceCount = Number(protectedRows[0]?.cnt ?? 0);
  const closedPeriods = await findClosedPeriodsInRange(normFrom, normTo);

  return {
    dateFrom: normFrom,
    dateTo: normTo,
    machineNo,
    totalRawInScope: scans.length,
    existingRawInScopeCount: scans.length,
    alreadyMappedCount,
    normalEligibleCount,
    historicalEligibleCount,
    historicalEligibleRawScanIds,
    historicalEligibleSamples,
    unmatchedCount,
    conflictCount,
    unmatchedReasons,
    protectedAttendanceCount,
    closedPeriods,
  };
}

/**
 * จับคู่ข้อมูลสแกนดิบ (raw_scans) เข้ากับบุคลากรผ่านตาราง fingerprint_mappings ตามช่วงวันที่ที่มีผล
 * กฎสำคัญ (MASTER HOTFIX #11 & #11.2):
 * - ห้ามแก้ไขตาราง raw_scans เด็ดขาด บันทึกผลการจับคู่ลง raw_scan_mappings เท่านั้น
 * - ห้ามแก้ไข effective_from / effective_to ใน fingerprint_mappings
 * - โหมดปกติ (NONE): คงการคุ้มครอง [HISTORICAL_AUTHORIZED] ที่เคยอนุญาตไว้แล้วหากยังไม่เกิดความขัดแย้งหรือ AFTER_EFFECTIVE_TO
 * - โหมด Historical (AUTHORIZED_SCOPE): จับคู่ BEFORE_EFFECTIVE_FROM เฉพาะในขอบเขต job/date/machine/ID ที่ได้รับสิทธิ์เท่านั้น
 */
export async function resolveRawScanPersonnelMappings(
  dateFrom: string,
  dateTo: string,
  options?: {
    fingleId?: string;
    machineNo?: number | null;
    batchSize?: number;
    excludeRawScanIdsFromExistingCount?: Set<number>;
    scopeDateFrom?: string;
    scopeDateTo?: string;
    historicalMappingMode?: 'NONE' | 'AUTHORIZED_SCOPE';
    historicalScopeDateFrom?: string | null;
    historicalScopeDateTo?: string | null;
    historicalMachineNo?: number | null;
    historicalAllowedRawScanIds?: Set<number>;
    historicalActor?: string;
    onBatchProgress?: (processed: number, batchIndex: number) => void;
  }
): Promise<MappingResolutionStats> {
  const normFrom = normalizeWorkDateString(dateFrom);
  const normTo = normalizeWorkDateString(dateTo);
  const extendedStart = addDaysYmd(normFrom, -1);
  const extendedEnd = addDaysYmd(normTo, 2);
  const scopeFrom = options?.scopeDateFrom ? normalizeWorkDateString(options.scopeDateFrom) : null;
  const scopeTo = options?.scopeDateTo ? normalizeWorkDateString(options.scopeDateTo) : null;
  const reportMachineNo = options?.machineNo ?? null;
  const historicalMode = options?.historicalMappingMode ?? 'NONE';
  const effectivePolicy = await getSystemEffectiveDatePolicy();
  const histFrom =
    options?.historicalScopeDateFrom
      ? normalizeWorkDateString(options.historicalScopeDateFrom)
      : scopeFrom || normFrom;
  const histTo = options?.historicalScopeDateTo
    ? normalizeWorkDateString(options.historicalScopeDateTo)
    : scopeTo || normTo;
  const guardedHistFrom =
    effectivePolicy.excludePreEffectiveProcessing && histFrom < effectivePolicy.effectiveDate
      ? effectivePolicy.effectiveDate
      : histFrom;
  const histMachineNo = options?.historicalMachineNo ?? null;
  const batchSize = Math.max(50, Math.min(2000, Math.floor(options?.batchSize || 500)));

  const normalizedMappings = await loadNormalizedFingerprintMappings();
  const mappingsByEnroll = new Map<string, NormalizedFingerprintMappingRow[]>();
  for (const m of normalizedMappings) {
    const list = mappingsByEnroll.get(m.fingle_id) || [];
    list.push(m);
    mappingsByEnroll.set(m.fingle_id, list);
  }
  const { personnelById, personIdsByFingleId } = await loadPersonnelMappingGuards();

  let totalEvaluated = 0;
  let newlyMatched = 0;
  let existingUnmappedReprocessed = 0;
  let matchedCount = 0;
  let normalMappedCount = 0;
  let historicalMappedCount = 0;
  let historicalNewlyMatchedCount = 0;
  let historicalEligibleRemainingCount = 0;
  const historicalEligibleRawScanIds: number[] = [];
  let unmatchedCount = 0;
  let conflictCount = 0;
  let batchesProcessed = 0;
  const unmatchedReasons: UnmatchedReasonBreakdown = {
    NO_FINGERPRINT_MAPPING: 0,
    BEFORE_EFFECTIVE_FROM: 0,
    AFTER_EFFECTIVE_TO: 0,
    DUPLICATE_CONFLICT: 0,
  };
  const unmatchedSamples: UnmatchedScanSample[] = [];
  const sampledKeys = new Set<string>();

  async function upsertDerivedMapping(
    rawScanId: number,
    dedupKey: string,
    enrollNumber: string,
    matchedPersonId: string | null,
    mappingState: 'MATCHED' | 'UNMATCHED' | 'CONFLICT',
    ruleNote: string,
    hasExistingRow: boolean
  ) {
    if (!hasExistingRow) {
      try {
        await dbExecute(
          `INSERT INTO raw_scan_mappings (
            raw_scan_id, event_dedup_key, enroll_number, matched_person_id, mapping_state, mapping_rule_note, resolved_at
          ) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
          [rawScanId, dedupKey, enrollNumber, matchedPersonId, mappingState, ruleNote]
        );
        return;
      } catch {
        // Fallback to UPDATE if concurrent insert created the row
      }
    }
    await dbExecute(
      `UPDATE raw_scan_mappings
       SET matched_person_id = ?, mapping_state = ?, mapping_rule_note = ?, resolved_at = CURRENT_TIMESTAMP
       WHERE raw_scan_id = ?`,
      [matchedPersonId, mappingState, ruleNote, rawScanId]
    );
  }

  let lastId = 0;
  while (true) {
    const scanParams: unknown[] = [`${extendedStart} 00:00:00`, `${extendedEnd} 23:59:59`, lastId];
    let fingleClause = '';
    if (options?.fingleId) {
      fingleClause = ' AND TRIM(rs.enroll_number) = ?';
      scanParams.push(String(options.fingleId).trim());
    }
    scanParams.push(batchSize);

    const scans = await dbQuery<{
      id: number;
      event_dedup_key: string;
      machine_no: number;
      enroll_number: string;
      canonical_bkk_time: unknown;
      rsm_raw_scan_id: number | null;
      matched_person_id: string | null;
      mapping_state: string | null;
      mapping_rule_note: string | null;
    }>(
      `SELECT rs.id, rs.event_dedup_key, rs.machine_no, rs.enroll_number, rs.canonical_bkk_time,
              rsm.raw_scan_id AS rsm_raw_scan_id,
              rsm.matched_person_id, rsm.mapping_state, rsm.mapping_rule_note
       FROM raw_scans rs
       LEFT JOIN raw_scan_mappings rsm ON rsm.raw_scan_id = rs.id
       WHERE rs.canonical_bkk_time >= ? AND rs.canonical_bkk_time <= ?
         AND rs.id > ?${fingleClause}
       ORDER BY rs.id ASC
       LIMIT ?`,
      scanParams
    );

    if (scans.length === 0) {
      break;
    }

    batchesProcessed++;

    for (const scan of scans) {
      const scanId = Number(scan.id);
      lastId = scanId;
      totalEvaluated++;

      const scanBkkTs = normalizeBkkTimestamp(scan.canonical_bkk_time);
      const scanDate = scanBkkTs.slice(0, 10);
      const scanMachineNo = Number(scan.machine_no);
      const trimmedEnroll = String(scan.enroll_number ?? '').trim();
      const enrollMappings = mappingsByEnroll.get(trimmedEnroll) || [];
      const normalOutcome = evaluateScanMappingAgainstRows(trimmedEnroll, scanDate, enrollMappings);

      const hasExistingRow = scan.rsm_raw_scan_id !== null && scan.rsm_raw_scan_id !== undefined;
      const wasPreviouslyUnmapped = !hasExistingRow || scan.mapping_state !== 'MATCHED' || !scan.matched_person_id;
      const alreadyHistoricalAuthorized =
        scan.mapping_state === 'MATCHED' &&
        Boolean(scan.matched_person_id) &&
        String(scan.mapping_rule_note || '').startsWith(HISTORICAL_AUTHORIZED_NOTE_PREFIX);
      const isNewlyInsertedThisRun = options?.excludeRawScanIdsFromExistingCount?.has(scanId) ?? false;
      const inReportingScope =
        (!scopeFrom || scanDate >= scopeFrom) &&
        (!scopeTo || scanDate <= scopeTo) &&
        (reportMachineNo === null || scanMachineNo === reportMachineNo);

      if (wasPreviouslyUnmapped && !isNewlyInsertedThisRun && inReportingScope) {
        existingUnmappedReprocessed++;
      }

      let finalState: 'MATCHED' | 'UNMATCHED' | 'CONFLICT' = normalOutcome.state;
      let finalPersonId: string | null = normalOutcome.personId;
      let finalRuleNote: string = normalOutcome.ruleNote;
      let finalReasonCode: UnmatchedReasonCode | null = normalOutcome.reasonCode;
      let finalReasonThai: string | null = normalOutcome.reasonThai;
      let matchedViaHistorical = false;
      let isNewlyMatchedHistorical = false;

      if (normalOutcome.state === 'MATCHED' && normalOutcome.personId) {
        if (inReportingScope) {
          matchedCount++;
          normalMappedCount++;
        }
        const currentPersonId = scan.matched_person_id ? String(scan.matched_person_id).trim() : null;
        if (currentPersonId !== normalOutcome.personId || scan.mapping_state !== 'MATCHED') {
          await upsertDerivedMapping(
            scanId,
            scan.event_dedup_key,
            trimmedEnroll,
            normalOutcome.personId,
            'MATCHED',
            normalOutcome.ruleNote,
            hasExistingRow
          );
          if (inReportingScope) {
            newlyMatched++;
          }
        }
        continue;
      }

      if (normalOutcome.reasonCode === 'BEFORE_EFFECTIVE_FROM') {
        const eligibility = evaluateHistoricalMappingEligibility({
          enrollNumber: trimmedEnroll,
          scanDateYmd: scanDate,
          enrollRows: enrollMappings,
          personnelById,
          personIdsByFingleId,
          normalOutcome,
        });

        const isPostEffectiveForHistory =
          !effectivePolicy.excludePreEffectiveProcessing ||
          scanDate >= effectivePolicy.effectiveDate;
        const inHistoricalJobScope =
          isPostEffectiveForHistory &&
          historicalMode === 'AUTHORIZED_SCOPE' &&
          (!guardedHistFrom || scanDate >= guardedHistFrom) &&
          (!histTo || scanDate <= histTo) &&
          (histMachineNo === null || scanMachineNo === histMachineNo) &&
          (!options?.historicalAllowedRawScanIds || options.historicalAllowedRawScanIds.has(scanId));

        if (inHistoricalJobScope && eligibility.eligible && eligibility.personId) {
          finalState = 'MATCHED';
          finalPersonId = eligibility.personId;
          finalRuleNote = buildHistoricalAuthorizedRuleNote({
            enrollNumber: trimmedEnroll,
            effectiveFrom: eligibility.effectiveFrom || '-',
            scopeFrom: guardedHistFrom,
            scopeTo: histTo,
            actor: options?.historicalActor,
          });
          finalReasonCode = null;
          finalReasonThai = null;
          matchedViaHistorical = true;
          isNewlyMatchedHistorical = !alreadyHistoricalAuthorized || String(scan.matched_person_id || '').trim() !== eligibility.personId;
        } else if (
          alreadyHistoricalAuthorized &&
          eligibility.eligible &&
          eligibility.personId &&
          String(scan.matched_person_id || '').trim() === eligibility.personId
        ) {
          // Preserve previously authorized historical mapping during normal reprocessing
          finalState = 'MATCHED';
          finalPersonId = eligibility.personId;
          finalRuleNote = String(scan.mapping_rule_note);
          finalReasonCode = null;
          finalReasonThai = null;
          matchedViaHistorical = true;
        } else if (!eligibility.eligible && eligibility.blockingReasonCode && eligibility.blockingReasonCode !== 'BEFORE_EFFECTIVE_FROM') {
          if (eligibility.blockingReasonCode === 'DUPLICATE_CONFLICT') {
            finalState = 'CONFLICT';
            finalPersonId = null;
            finalRuleNote = 'DUPLICATE_ACTIVE_MAPPING: Duplicate or conflicting FINGLE_ID mapping';
            finalReasonCode = 'DUPLICATE_CONFLICT';
            finalReasonThai = `รหัสสแกน ${trimmedEnroll} ผูกซ้ำหรือขัดแย้งกันในช่วงวันที่ ${scanDate}`;
          } else if (eligibility.blockingReasonCode === 'AFTER_EFFECTIVE_TO') {
            finalState = 'UNMATCHED';
            finalPersonId = null;
            finalRuleNote = `AFTER_EFFECTIVE_TO: Scan date ${scanDate} conflicts with resignation or effective_to`;
            finalReasonCode = 'AFTER_EFFECTIVE_TO';
            finalReasonThai = `รหัสสแกน ${trimmedEnroll} ขัดแย้งกับวันสิ้นสุดการถือครองหรือสถานะลาออก (${scanDate})`;
          }
        } else if (eligibility.eligible && inReportingScope && isPostEffectiveForHistory) {
          historicalEligibleRemainingCount++;
          historicalEligibleRawScanIds.push(scanId);
        }
      }

      if (finalState === 'MATCHED' && finalPersonId) {
        if (inReportingScope) {
          matchedCount++;
          if (matchedViaHistorical) {
            historicalMappedCount++;
          } else {
            normalMappedCount++;
          }
        }
        const currentPersonId = scan.matched_person_id ? String(scan.matched_person_id).trim() : null;
        if (
          currentPersonId !== finalPersonId ||
          scan.mapping_state !== 'MATCHED' ||
          scan.mapping_rule_note !== finalRuleNote
        ) {
          await upsertDerivedMapping(
            scanId,
            scan.event_dedup_key,
            trimmedEnroll,
            finalPersonId,
            'MATCHED',
            finalRuleNote,
            hasExistingRow
          );
          if (inReportingScope) {
            newlyMatched++;
            if (isNewlyMatchedHistorical) {
              historicalNewlyMatchedCount++;
            }
          }
        }
      } else if (finalState === 'CONFLICT') {
        if (inReportingScope) {
          conflictCount++;
          if (finalReasonCode) {
            unmatchedReasons[finalReasonCode]++;
            const sampleKey = `${trimmedEnroll}:${finalReasonCode}`;
            if (unmatchedSamples.length < 10 && !sampledKeys.has(sampleKey) && finalReasonThai) {
              sampledKeys.add(sampleKey);
              unmatchedSamples.push({
                enrollNumber: trimmedEnroll,
                scanDate,
                reasonCode: finalReasonCode,
                reasonThai: finalReasonThai,
              });
            }
          }
        }
        if (
          !hasExistingRow ||
          scan.mapping_state !== 'CONFLICT' ||
          scan.matched_person_id !== null ||
          scan.mapping_rule_note !== finalRuleNote
        ) {
          await upsertDerivedMapping(
            scanId,
            scan.event_dedup_key,
            trimmedEnroll,
            null,
            'CONFLICT',
            finalRuleNote,
            hasExistingRow
          );
        }
      } else {
        if (inReportingScope) {
          unmatchedCount++;
          if (finalReasonCode) {
            unmatchedReasons[finalReasonCode]++;
            const sampleKey = `${trimmedEnroll}:${finalReasonCode}`;
            if (unmatchedSamples.length < 10 && !sampledKeys.has(sampleKey) && finalReasonThai) {
              sampledKeys.add(sampleKey);
              unmatchedSamples.push({
                enrollNumber: trimmedEnroll,
                scanDate,
                reasonCode: finalReasonCode,
                reasonThai: finalReasonThai,
              });
            }
          }
        }
        if (
          !hasExistingRow ||
          scan.mapping_state !== 'UNMATCHED' ||
          scan.matched_person_id !== null ||
          scan.mapping_rule_note !== finalRuleNote
        ) {
          await upsertDerivedMapping(
            scanId,
            scan.event_dedup_key,
            trimmedEnroll,
            null,
            'UNMATCHED',
            finalRuleNote,
            hasExistingRow
          );
        }
      }
    }

    options?.onBatchProgress?.(totalEvaluated, batchesProcessed);
    if (scans.length < batchSize) {
      break;
    }
  }

  return {
    totalEvaluated,
    newlyMatched,
    existingUnmappedReprocessed,
    matchedCount,
    normalMappedCount,
    historicalMappedCount,
    historicalNewlyMatchedCount,
    historicalEligibleRemainingCount,
    historicalEligibleRawScanIds,
    unmatchedCount,
    conflictCount,
    batchesProcessed,
    unmatchedReasons,
    unmatchedSamples,
  };
}

/**
 * จำลองผลการจับคู่ Raw Scan กับบุคลากรในหน่วยความจำเท่านั้น (Read-Only สำหรับ Preview ห้ามเขียนลง DB)
 * คงสถานะของ [HISTORICAL_AUTHORIZED] ที่ได้รับอนุญาตแล้วหากยังไม่เกิด Conflict / AFTER_EFFECTIVE_TO
 */
async function resolveRawScanMappingsInMemory(
  dateFrom: string,
  dateTo: string
): Promise<Map<number, string>> {
  const extendedStart = addDaysYmd(normalizeWorkDateString(dateFrom), -1);
  const extendedEnd = addDaysYmd(normalizeWorkDateString(dateTo), 2);
  const scans = await dbQuery<{
    id: number;
    enroll_number: string;
    canonical_bkk_time: unknown;
    matched_person_id: string | null;
    mapping_state: string | null;
    mapping_rule_note: string | null;
  }>(
    `SELECT rs.id, rs.enroll_number, rs.canonical_bkk_time,
            rsm.matched_person_id, rsm.mapping_state, rsm.mapping_rule_note
     FROM raw_scans rs
     LEFT JOIN raw_scan_mappings rsm ON rsm.raw_scan_id = rs.id
     WHERE rs.canonical_bkk_time >= ? AND rs.canonical_bkk_time <= ?
     ORDER BY rs.canonical_bkk_time ASC, rs.id ASC`,
    [`${extendedStart} 00:00:00`, `${extendedEnd} 23:59:59`]
  );
  const normalizedMappings = await loadNormalizedFingerprintMappings();
  const mappingsByEnroll = new Map<string, NormalizedFingerprintMappingRow[]>();
  for (const m of normalizedMappings) {
    const list = mappingsByEnroll.get(m.fingle_id) || [];
    list.push(m);
    mappingsByEnroll.set(m.fingle_id, list);
  }
  const { personnelById, personIdsByFingleId } = await loadPersonnelMappingGuards();
  const matchedMap = new Map<number, string>();
  for (const scan of scans) {
    const scanDate = normalizeBkkTimestamp(scan.canonical_bkk_time).slice(0, 10);
    const trimmedEnroll = String(scan.enroll_number || '').trim();
    const enrollRows = mappingsByEnroll.get(trimmedEnroll) || [];
    const outcome = evaluateScanMappingAgainstRows(trimmedEnroll, scanDate, enrollRows);
    if (outcome.state === 'MATCHED' && outcome.personId) {
      matchedMap.set(Number(scan.id), outcome.personId);
    } else if (
      outcome.reasonCode === 'BEFORE_EFFECTIVE_FROM' &&
      scan.mapping_state === 'MATCHED' &&
      scan.matched_person_id &&
      String(scan.mapping_rule_note || '').startsWith(HISTORICAL_AUTHORIZED_NOTE_PREFIX)
    ) {
      const eligibility = evaluateHistoricalMappingEligibility({
        enrollNumber: trimmedEnroll,
        scanDateYmd: scanDate,
        enrollRows,
        personnelById,
        personIdsByFingleId,
        normalOutcome: outcome,
      });
      if (eligibility.eligible && eligibility.personId === String(scan.matched_person_id).trim()) {
        matchedMap.set(Number(scan.id), eligibility.personId);
      }
    }
  }
  return matchedMap;
}

export function buildDateRangeList(dateFrom: string, dateTo: string): string[] {
  const start = normalizeWorkDateString(dateFrom);
  const end = normalizeWorkDateString(dateTo);
  const out: string[] = [];
  let cur = start;
  let guard = 0;
  // Support multi-year FULL_HISTORICAL ranges without silently dropping days at 420 days
  while (cur <= end && guard < 3660) {
    out.push(cur);
    cur = addDaysYmd(cur, 1);
    guard++;
  }
  return out;
}

/**
 * Pure deterministic calculation of attendance rows for a date range using the
 * Global Multi-Shift Matching Engine (ATT-01..ATT-16).
 *
 * Evaluates shifts across [dateFrom - 1 .. dateTo + 1] together with all raw scans
 * in [dateFrom - 1 00:00:00 .. dateTo + 2 23:59:59] so cross-midnight boundary shifts
 * never reuse scans, then returns only outcomes whose workDate lies in [dateFrom .. dateTo].
 */
export async function computeAttendanceOutcomes(
  options: ReprocessOptions,
  overrides?: { inMemoryMatchedPersonByScanId?: Map<number, string> }
): Promise<CalculatedShiftAttendance[]> {
  const nowBkk = normalizeBkkTimestamp(options.referenceNowBkk || getBangkokNowString());
  const halfDayPreCheckinWindowMinutes = await getHalfDayPreCheckinWindowMinutes();
  const effectivePolicy = await getSystemEffectiveDatePolicy();
  const effectiveGuard = applyEffectiveDateRangeGuard(
    options.dateFrom,
    options.dateTo,
    effectivePolicy,
    'PROCESS'
  );
  if (effectiveGuard.fullyExcluded) {
    return [];
  }

  const boundedFrom = effectiveGuard.effectiveFrom;
  const boundedTo = effectiveGuard.effectiveTo;
  const evalDateFrom = addDaysYmd(boundedFrom, -1);
  const evalDateTo = addDaysYmd(boundedTo, 1);
  const prevDayBeforeEval = addDaysYmd(evalDateFrom, -1);

  const assignmentParams: unknown[] = [prevDayBeforeEval, evalDateTo];
  let personClause = '';
  if (options.personId) {
    personClause = ' AND sa.person_id = ?';
    assignmentParams.push(options.personId);
  }

  const rawAssignments = await dbQuery<{
    id: number;
    person_id: string;
    shift_id: number;
    work_date: string;
    snapshot_shift_code: string;
    snapshot_shift_name: string;
    snapshot_start_time: string;
    snapshot_end_time: string;
    snapshot_grace_minutes: number;
    snapshot_cutoff_time: string;
    snapshot_is_cross_midnight: number;
    mapping_status: string;
    checkin_window_before_min: number | null;
    checkin_window_after_min: number | null;
    checkout_window_before_min: number | null;
    checkout_window_after_min: number | null;
  }>(
    `SELECT sa.id, sa.person_id, sa.shift_id, sa.work_date,
            sa.snapshot_shift_code, sa.snapshot_shift_name,
            sa.snapshot_start_time, sa.snapshot_end_time,
            sa.snapshot_grace_minutes, sa.snapshot_cutoff_time,
            sa.snapshot_is_cross_midnight,
            p.mapping_status,
            s.checkin_window_before_min,
            s.checkin_window_after_min,
            s.checkout_window_before_min,
            s.checkout_window_after_min
     FROM shift_assignments sa
     INNER JOIN personnel p ON p.person_id = sa.person_id
     LEFT JOIN shifts s ON s.id = sa.shift_id
     WHERE sa.status = 'ACTIVE'
       AND sa.work_date >= ? AND sa.work_date <= ?${personClause}
     ORDER BY sa.work_date ASC, sa.snapshot_start_time ASC, sa.id ASC`,
    assignmentParams
  );

  const personnelParams: unknown[] = [];
  let personnelWhere = 'WHERE is_active = 1';
  if (options.personId) {
    personnelWhere += ' AND person_id = ?';
    personnelParams.push(options.personId);
  }
  const activePersonnel = await dbQuery<{
    person_id: string;
    department_name: string;
    personnel_type_code: string;
    personnel_type_name: string;
    mapping_status: string;
  }>(
    `SELECT person_id, department_name, personnel_type_code, personnel_type_name, mapping_status
     FROM personnel
     ${personnelWhere}
     ORDER BY person_id ASC`,
    personnelParams
  );

  const rawOverrides = await dbQuery<DailyOverrideRow>(
    `SELECT * FROM shift_daily_overrides WHERE work_date >= ? AND work_date <= ?`,
    [evalDateFrom, evalDateTo]
  );
  const overridesByPersonDate = new Map<string, DailyOverrideRow>();
  for (const ov of rawOverrides) {
    const pid = String(ov.person_id ?? '').trim();
    const wDate = normalizeWorkDateString(ov.work_date);
    overridesByPersonDate.set(`${pid}:${wDate}`, {
      ...ov,
      person_id: pid,
      work_date: wDate,
    });
  }

  const rawRules = await loadPersonnelTypeRulesWithDefaultShifts();
  const rulesByCode = new Map<string, PersonnelTypeRuleRow>();
  for (const r of rawRules) {
    rulesByCode.set(String(r.personnel_type_code || '').trim().toUpperCase(), {
      ...r,
      effective_from: normalizeWorkDateString(r.effective_from || '2026-01-01'),
    });
  }

  const assignmentWindowById = new Map<
    number,
    {
      inBefore: number;
      inAfter: number;
      outBefore: number;
      outAfter: number;
    }
  >();

  const assignmentsByPersonDate = new Map<string, ExistingAssignmentRow[]>();
  for (const sa of rawAssignments) {
    const pid = String(sa.person_id ?? '').trim();
    const wDate = normalizeWorkDateString(sa.work_date);
    const key = `${pid}:${wDate}`;
    const list = assignmentsByPersonDate.get(key) || [];
    list.push({
      id: sa.id,
      person_id: pid,
      shift_id: sa.shift_id,
      work_date: wDate,
      snapshot_shift_code: sa.snapshot_shift_code,
      snapshot_shift_name: sa.snapshot_shift_name,
      snapshot_start_time: sa.snapshot_start_time,
      snapshot_end_time: sa.snapshot_end_time,
      snapshot_grace_minutes: sa.snapshot_grace_minutes,
      snapshot_cutoff_time: sa.snapshot_cutoff_time,
      snapshot_is_cross_midnight: sa.snapshot_is_cross_midnight,
      status: 'ACTIVE',
    });
    assignmentsByPersonDate.set(key, list);

    assignmentWindowById.set(sa.id, {
      inBefore: Number(sa.checkin_window_before_min ?? 120),
      inAfter: Number(sa.checkin_window_after_min ?? 240),
      outBefore: Number(sa.checkout_window_before_min ?? 180),
      outAfter: Number(sa.checkout_window_after_min ?? 240),
    });
  }

  // Load unified scoped holidays (hospital_holidays + public_holidays), work schedule policies, and active leaves BEFORE resolving daily schedules
  const [hospitalHolidays, workSchedulePolicies] = await Promise.all([
    loadHospitalHolidaysForRange(evalDateFrom, evalDateTo),
    loadActiveWorkSchedulePolicies(),
  ]);

  const leaveParams: unknown[] = [evalDateFrom, evalDateTo];
  let leavePersonClause = '';
  if (options.personId) {
    leavePersonClause = ' AND person_id = ?';
    leaveParams.push(options.personId);
  }
  let rawLeaves: Array<{
    id: number;
    person_id: string;
    work_date: string;
    shift_assignment_id: number | null;
    leave_type: string;
    leave_start_time: string;
    leave_end_time: string;
    reason: string | null;
  }> = [];
  try {
    rawLeaves = await dbQuery(
      `SELECT id, person_id, work_date, shift_assignment_id, leave_type, leave_start_time, leave_end_time, reason
       FROM attendance_leaves
       WHERE status = 'ACTIVE'
         AND work_date >= ? AND work_date <= ?${leavePersonClause}
       ORDER BY id ASC`,
      leaveParams
    );
  } catch {
    rawLeaves = [];
  }

  const leavesByPerson = new Map<string, MatchingLeaveInput[]>();
  const personalHolidayByPersonDate = new Map<string, { label?: string | null; reason?: string | null }>();
  for (const lv of rawLeaves) {
    const pid = String(lv.person_id || '').trim();
    const wDate = normalizeWorkDateString(lv.work_date);
    const list = leavesByPerson.get(pid) || [];
    list.push({
      id: Number(lv.id),
      personId: pid,
      workDate: wDate,
      shiftAssignmentId: lv.shift_assignment_id !== null ? Number(lv.shift_assignment_id) : null,
      leaveType: lv.leave_type,
      leaveStartTime: lv.leave_start_time,
      leaveEndTime: lv.leave_end_time,
      reason: lv.reason,
    });
    leavesByPerson.set(pid, list);

    if (isFullDayPersonalHolidayLeaveType(lv.leave_type)) {
      personalHolidayByPersonDate.set(`${pid}:${wDate}`, {
        label: lv.reason || lv.leave_type,
        reason: lv.reason,
      });
    }
  }

  // Construct effective shift inputs across [evalDateFrom .. evalDateTo] per person
  const dateList = buildDateRangeList(evalDateFrom, evalDateTo);
  const shiftsByPerson = new Map<string, MatchingShiftInput[]>();

  for (const workDate of dateList) {
    for (const person of activePersonnel) {
      const pid = String(person.person_id ?? '').trim();
      const key = `${pid}:${workDate}`;
      const dayAssignments = assignmentsByPersonDate.get(key) || [];
      // REQ-04: Do not generate default shifts or NO_SCAN before System Effective Date;
      // keep explicit cross-midnight assignments on eval boundary (effectiveDate - 1) solely to prevent scan reuse across boundary.
      if (effectivePolicy.excludePreEffectiveProcessing && workDate < effectivePolicy.effectiveDate) {
        for (const sa of dayAssignments) {
          if (Number(sa.snapshot_is_cross_midnight ?? 0) !== 1) continue;
          const win = assignmentWindowById.get(sa.id);
          const typeRule = rulesByCode.get(String(person.personnel_type_code || '').trim().toUpperCase());
          const list = shiftsByPerson.get(pid) || [];
          list.push({
            personId: pid,
            workDate,
            shiftAssignmentId: sa.id,
            shiftCode: sa.snapshot_shift_code,
            shiftName: sa.snapshot_shift_name,
            startTime: sa.snapshot_start_time,
            endTime: sa.snapshot_end_time,
            graceMinutes: Number(sa.snapshot_grace_minutes ?? 0),
            cutoffTime: String(sa.snapshot_cutoff_time || '11:00'),
            isCrossMidnight: 1,
            mappingStatus: person.mapping_status,
            checkinWindowBeforeMin: win?.inBefore ?? Number((typeRule as any)?.CheckinWindowBeforeMinutes ?? 120),
            checkinWindowAfterMin: win?.inAfter ?? 240,
            checkoutWindowBeforeMin: win?.outBefore ?? 180,
            checkoutWindowAfterMin: win?.outAfter ?? Number((typeRule as any)?.CheckoutWindowAfterMinutes ?? 240),
          });
          shiftsByPerson.set(pid, list);
        }
        continue;
      }

      const dayOverride = overridesByPersonDate.get(key) || null;
      const dayPersonalHoliday = personalHolidayByPersonDate.get(key) || null;
      const dayScopedHoliday = resolveHolidayForPersonDate({
        workDate,
        personId: pid,
        departmentName: person.department_name,
        holidays: hospitalHolidays,
      });
      const dayPublicHoliday = holidayRowToPublicHolidayAdapter(dayScopedHoliday);

      const resolved = resolveEffectiveDailyScheduleForPersonDate({
        person,
        workDate,
        activeAssignments: dayAssignments,
        dailyOverride: dayOverride,
        rulesByCode,
        workPolicies: workSchedulePolicies,
        hospitalHolidays,
        publicHoliday: dayPublicHoliday,
        personalHoliday: dayPersonalHoliday,
      });

      if (
        resolved.state === 'CLEARED_ALL_SHIFTS' ||
        resolved.state === 'PUBLIC_HOLIDAY' ||
        resolved.state === 'PERSONAL_HOLIDAY' ||
        resolved.state === 'NON_WORKING_DAY' ||
        resolved.state === 'UNCONFIGURED_DEFAULT_RULE' ||
        resolved.state === 'WAITING_SCHEDULE' ||
        resolved.state === 'WAITING_POLICY'
      ) {
        continue;
      }

      const typeRule =
        resolved.defaultRule ||
        rulesByCode.get(String(person.personnel_type_code || '').trim().toUpperCase());

      for (const eff of resolved.effectiveShifts) {
        if (eff.isDefaultFromType) {
          if (person.mapping_status !== 'VALID' && resolved.state !== 'RESTORED_DEFAULT') {
            continue;
          }
          const prevDate = addDaysYmd(workDate, -1);
          const prevDayList = assignmentsByPersonDate.get(`${pid}:${prevDate}`) || [];
          const candInt = computeAbsoluteIntervalMinutes(
            workDate,
            eff.startTime,
            eff.endTime,
            eff.isCrossMidnight
          );
          const overlapsPrevCross = prevDayList.some((prevShift) => {
            const prevInt = computeAbsoluteIntervalMinutes(
              prevShift.work_date,
              prevShift.snapshot_start_time,
              prevShift.snapshot_end_time,
              prevShift.snapshot_is_cross_midnight
            );
            return (
              Math.max(candInt.startAbsMin, prevInt.startAbsMin) <
              Math.min(candInt.endAbsMin, prevInt.endAbsMin)
            );
          });
          if (overlapsPrevCross) {
            continue;
          }
        }

        const win =
          eff.assignmentId !== null ? assignmentWindowById.get(eff.assignmentId) : undefined;
        const checkinWindowBeforeMin =
          win?.inBefore ?? Number((typeRule as any)?.CheckinWindowBeforeMinutes ?? 120);
        const checkinWindowAfterMin = win?.inAfter ?? 240;
        const checkoutWindowBeforeMin = win?.outBefore ?? 180;
        const checkoutWindowAfterMin =
          win?.outAfter ?? Number((typeRule as any)?.CheckoutWindowAfterMinutes ?? 240);

        const list = shiftsByPerson.get(pid) || [];
        list.push({
          personId: pid,
          workDate,
          shiftAssignmentId: eff.assignmentId,
          shiftCode: eff.shiftCode,
          shiftName: eff.shiftName,
          startTime: eff.startTime,
          endTime: eff.endTime,
          graceMinutes: Number(eff.graceMinutes ?? 0),
          cutoffTime: eff.cutoffTime,
          isCrossMidnight: Number(eff.isCrossMidnight ?? 0),
          mappingStatus: person.mapping_status,
          checkinWindowBeforeMin,
          checkinWindowAfterMin,
          checkoutWindowBeforeMin,
          checkoutWindowAfterMin,
        });
        shiftsByPerson.set(pid, list);
      }
    }
  }

  // Load all raw scans across [evalDateFrom 00:00:00 .. boundedTo + 2 23:59:59] sorted by (canonical_bkk_time ASC, id ASC) (ATT-02, TC-29)
  const scanWindowStart = `${evalDateFrom} 00:00:00`;
  const scanWindowEnd = `${addDaysYmd(boundedTo, 2)} 23:59:59`;
  const scanParams: unknown[] = [scanWindowStart, scanWindowEnd];
  let scanPersonClause = '';
  if (options.personId) {
    scanPersonClause = ' AND rsm.matched_person_id = ?';
    scanParams.push(options.personId);
  }

  const scansByPerson = new Map<string, MatchingRawScanInput[]>();

  if (overrides?.inMemoryMatchedPersonByScanId) {
    const rawScans = await dbQuery<{
      id: number;
      canonical_bkk_time: unknown;
      in_out_mode: number;
    }>(
      `SELECT id, canonical_bkk_time, in_out_mode
       FROM raw_scans
       WHERE canonical_bkk_time >= ? AND canonical_bkk_time <= ?
       ORDER BY canonical_bkk_time ASC, id ASC`,
      [scanWindowStart, scanWindowEnd]
    );

    const targetPersonId = options.personId ? String(options.personId).trim() : null;
    for (const s of rawScans) {
      const pid = overrides.inMemoryMatchedPersonByScanId.get(Number(s.id));
      if (!pid) continue;
      if (targetPersonId && pid !== targetPersonId) continue;
      const canonicalBkkTime = normalizeBkkTimestamp(s.canonical_bkk_time);
      if (!canonicalBkkTime) continue;
      const list = scansByPerson.get(pid) || [];
      list.push({
        id: Number(s.id),
        personId: pid,
        canonicalBkkTime,
        inOutMode: Number(s.in_out_mode),
      });
      scansByPerson.set(pid, list);
    }
  } else {
    const rawScans = await dbQuery<{
      id: number;
      matched_person_id: string | null;
      canonical_bkk_time: unknown;
      in_out_mode: number;
    }>(
      `SELECT rs.id, rsm.matched_person_id, rs.canonical_bkk_time, rs.in_out_mode
       FROM raw_scans rs
       INNER JOIN raw_scan_mappings rsm ON rsm.raw_scan_id = rs.id
       WHERE rsm.mapping_state = 'MATCHED'
         AND rsm.matched_person_id IS NOT NULL
         AND rs.canonical_bkk_time >= ? AND rs.canonical_bkk_time <= ?${scanPersonClause}
       ORDER BY rs.canonical_bkk_time ASC, rs.id ASC`,
      scanParams
    );

    for (const s of rawScans) {
      const pid = String(s.matched_person_id || '').trim();
      if (!pid) continue;
      const canonicalBkkTime = normalizeBkkTimestamp(s.canonical_bkk_time);
      if (!canonicalBkkTime) continue;
      const list = scansByPerson.get(pid) || [];
      list.push({
        id: Number(s.id),
        personId: pid,
        canonicalBkkTime,
        inOutMode: Number(s.in_out_mode),
      });
      scansByPerson.set(pid, list);
    }
  }

  // Active leaves were loaded above before daily schedule resolution and mapped into leavesByPerson.

  // Run Global Multi-Shift Matching per person
  const results: CalculatedShiftAttendance[] = [];
  for (const [personId, personShifts] of shiftsByPerson.entries()) {
    const personScans = scansByPerson.get(personId) || [];
    const personLeaves = leavesByPerson.get(personId) || [];

    const matchResult = matchPersonShiftsGlobally({
      shifts: personShifts,
      rawScans: personScans,
      leaves: personLeaves,
      config: {
        referenceNowBkk: nowBkk,
        halfDayPreCheckinWindowMinutes,
      },
    });

    for (const outcome of matchResult.outcomes) {
      if (
        outcome.workDate >= boundedFrom &&
        outcome.workDate <= boundedTo &&
        (!effectivePolicy.excludePreEffectiveProcessing || outcome.workDate >= effectivePolicy.effectiveDate)
      ) {
        results.push(mapOutcomeToCalculated(outcome));
      }
    }
  }

  results.sort(
    (a, b) =>
      a.workDate.localeCompare(b.workDate) ||
      a.personId.localeCompare(b.personId) ||
      String(a.scheduledStart || '').localeCompare(String(b.scheduledStart || ''))
  );

  return results;
}

function mapOutcomeToCalculated(o: MatchedShiftOutcome): CalculatedShiftAttendance {
  return {
    personId: o.personId,
    workDate: o.workDate,
    shiftAssignmentId: o.shiftAssignmentId,
    shiftCode: o.shiftCode,
    shiftName: o.shiftName,
    scheduledStart: o.scheduledStart,
    scheduledEnd: o.scheduledEnd,
    evaluatedStartTime: o.evaluatedStartTime,
    evaluatedEndTime: o.evaluatedEndTime,
    cutoffTimestamp: o.cutoffTimestamp,
    checkInTime: o.checkInTime,
    checkOutTime: o.checkOutTime,
    checkInRawScanId: o.checkInRawScanId,
    checkOutRawScanId: o.checkOutRawScanId,
    status: o.status,
    attendanceStatus: o.attendanceStatus,
    secondaryFlags: o.secondaryFlags,
    isLate: o.isLate,
    lateMinutes: o.lateMinutes,
    earlyCheckoutIndicator: o.earlyCheckoutIndicator,
    earlyCheckoutMinutes: o.earlyCheckoutMinutes,
    matchingRule: o.matchingRule,
    leaveId: o.leaveId,
    leaveType: o.leaveType,
    leaveStartTime: o.leaveStartTime,
    leaveEndTime: o.leaveEndTime,
  };
}

function hasMaterialAttendanceChange(
  prev: {
    status: string;
    attendance_status?: string | null;
    check_in_time: unknown;
    check_out_time: unknown;
    check_in_raw_scan_id: number | null;
    check_out_raw_scan_id: number | null;
    late_minutes: number;
    early_checkout_minutes?: number | null;
    evaluated_start_time?: unknown;
    evaluated_end_time?: unknown;
  },
  next: CalculatedShiftAttendance
): boolean {
  const prevInId =
    prev.check_in_raw_scan_id !== null && prev.check_in_raw_scan_id !== undefined
      ? Number(prev.check_in_raw_scan_id)
      : null;
  const prevOutId =
    prev.check_out_raw_scan_id !== null && prev.check_out_raw_scan_id !== undefined
      ? Number(prev.check_out_raw_scan_id)
      : null;
  const prevAttStatus =
    prev.attendance_status ||
    (prev.status === 'NORMAL' || prev.status === 'LATE' ? 'COMPLETE' : prev.status);

  return (
    prev.status !== next.status ||
    prevAttStatus !== next.attendanceStatus ||
    prevInId !== next.checkInRawScanId ||
    prevOutId !== next.checkOutRawScanId ||
    normalizeNullableBkkTimestamp(prev.check_in_time) !== normalizeNullableBkkTimestamp(next.checkInTime) ||
    normalizeNullableBkkTimestamp(prev.check_out_time) !== normalizeNullableBkkTimestamp(next.checkOutTime) ||
    Number(prev.late_minutes || 0) !== Number(next.lateMinutes || 0) ||
    Number(prev.early_checkout_minutes || 0) !== Number(next.earlyCheckoutMinutes || 0) ||
    normalizeNullableBkkTimestamp(prev.evaluated_start_time) !==
      normalizeNullableBkkTimestamp(next.evaluatedStartTime) ||
    normalizeNullableBkkTimestamp(prev.evaluated_end_time) !==
      normalizeNullableBkkTimestamp(next.evaluatedEndTime)
  );
}

/**
 * พรีวิวผลการ Reprocess แบบ Read-Only (ไม่แก้ไข raw_scan_mappings, attendance หรือตารางใดๆ)
 */
export async function previewReprocessRange(options: ReprocessOptions) {
  const effectivePolicy = await getSystemEffectiveDatePolicy();
  const effectiveGuard = applyEffectiveDateRangeGuard(
    options.dateFrom,
    options.dateTo,
    effectivePolicy,
    'PROCESS'
  );
  if (effectiveGuard.fullyExcluded) {
    return {
      dateFrom: options.dateFrom,
      dateTo: options.dateTo,
      effectiveDate: effectivePolicy.effectiveDate,
      clampedFromEffectiveDate: true,
      skippedPreEffective: true,
      ruleVersion: ATTENDANCE_RULE_VERSION,
      totalEvaluated: 0,
      newRecordsCount: 0,
      changedCount: 0,
      unchangedCount: 0,
      willFlagReReviewCount: 0,
      diffs: [],
    };
  }

  const boundedOptions: ReprocessOptions = {
    ...options,
    dateFrom: effectiveGuard.effectiveFrom,
    dateTo: effectiveGuard.effectiveTo,
  };

  const inMemoryMatchedPersonByScanId = await resolveRawScanMappingsInMemory(
    boundedOptions.dateFrom,
    boundedOptions.dateTo
  );
  const projected = await computeAttendanceOutcomes(boundedOptions, {
    inMemoryMatchedPersonByScanId,
  });

  const existingParams: unknown[] = [boundedOptions.dateFrom, boundedOptions.dateTo];
  let personClause = '';
  if (boundedOptions.personId) {
    personClause = ' AND person_id = ?';
    existingParams.push(boundedOptions.personId);
  }

  const existing = await dbQuery<{
    id: number;
    person_id: string;
    work_date: string;
    shift_assignment_id: number | null;
    shift_code: string | null;
    status: string;
    attendance_status: string | null;
    late_minutes: number;
    early_checkout_minutes: number | null;
    check_in_time: string | null;
    check_out_time: string | null;
    check_in_raw_scan_id: number | null;
    check_out_raw_scan_id: number | null;
    evaluated_start_time: string | null;
    evaluated_end_time: string | null;
    review_status: string;
  }>(
    `SELECT id, person_id, work_date, shift_assignment_id, shift_code, status, attendance_status,
            late_minutes, early_checkout_minutes, check_in_time, check_out_time,
            check_in_raw_scan_id, check_out_raw_scan_id, evaluated_start_time, evaluated_end_time, review_status
     FROM attendance
     WHERE work_date >= ? AND work_date <= ?${personClause}`,
    existingParams
  );

  let changedCount = 0;
  let newRecordsCount = 0;
  let unchangedCount = 0;
  let willFlagReReviewCount = 0;
  const diffs: Array<{
    personId: string;
    workDate: string;
    shiftCode: string | null;
    previousStatus: string | null;
    newStatus: string;
    previousAttendanceStatus: string | null;
    newAttendanceStatus: string;
    previousLateMinutes: number | null;
    newLateMinutes: number;
    previousEarlyCheckoutMinutes: number | null;
    newEarlyCheckoutMinutes: number;
    willFlagReReview: boolean;
  }> = [];

  for (const item of projected) {
    const match = existing.find(
      (e) =>
        String(e.person_id).trim() === item.personId &&
        normalizeWorkDateString(e.work_date) === item.workDate &&
        (item.shiftAssignmentId !== null
          ? Number(e.shift_assignment_id) === Number(item.shiftAssignmentId)
          : e.shift_assignment_id === null && e.shift_code === item.shiftCode)
    );
    if (!match) {
      newRecordsCount++;
      diffs.push({
        personId: item.personId,
        workDate: item.workDate,
        shiftCode: item.shiftCode,
        previousStatus: null,
        newStatus: item.status,
        previousAttendanceStatus: null,
        newAttendanceStatus: item.attendanceStatus,
        previousLateMinutes: null,
        newLateMinutes: item.lateMinutes,
        previousEarlyCheckoutMinutes: null,
        newEarlyCheckoutMinutes: item.earlyCheckoutMinutes,
        willFlagReReview: false,
      });
    } else if (hasMaterialAttendanceChange(match, item)) {
      changedCount++;
      const willFlagReReview =
        match.review_status === 'REVIEWED' || match.review_status === 'VERIFIED_APPROVED';
      if (willFlagReReview) willFlagReReviewCount++;
      diffs.push({
        personId: item.personId,
        workDate: item.workDate,
        shiftCode: item.shiftCode,
        previousStatus: match.status,
        newStatus: item.status,
        previousAttendanceStatus: match.attendance_status,
        newAttendanceStatus: item.attendanceStatus,
        previousLateMinutes: Number(match.late_minutes),
        newLateMinutes: item.lateMinutes,
        previousEarlyCheckoutMinutes: Number(match.early_checkout_minutes || 0),
        newEarlyCheckoutMinutes: item.earlyCheckoutMinutes,
        willFlagReReview,
      });
    } else {
      unchangedCount++;
    }
  }

  return {
    dateFrom: options.dateFrom,
    dateTo: options.dateTo,
    ruleVersion: ATTENDANCE_RULE_VERSION,
    totalEvaluated: projected.length,
    newRecordsCount,
    changedCount,
    unchangedCount,
    willFlagReReviewCount,
    diffs,
  };
}

/**
 * Executes idempotent Attendance Reprocess without mutating raw_scans:
 * - Persists global matching results and enforces DB-level scan anti-reuse via attendance_raw_scan_usage (ATT-03)
 * - Preserves attendance_notes, hr_review_history, review_reason, reviewed_by, reviewed_at (ATT-13)
 * - Flags NEEDS_RE_REVIEW + attendance_notes.needs_re_review = 1 and records attendance_matching_history
 *   when material matching results change on previously reviewed / noted shifts (ATT-13, TC-26)
 */
let reprocessExecutionQueue: Promise<unknown> = Promise.resolve();

export function reprocessAttendanceRange(options: ReprocessOptions) {
  const run = reprocessExecutionQueue.then(() => runReprocessAttendanceRangeInternal(options));
  reprocessExecutionQueue = run.catch(() => undefined);
  return run;
}

async function runReprocessAttendanceRangeInternal(options: ReprocessOptions) {
  const effectivePolicy = await getSystemEffectiveDatePolicy();
  const effectiveGuard = applyEffectiveDateRangeGuard(
    options.dateFrom,
    options.dateTo,
    effectivePolicy,
    'PROCESS'
  );
  if (effectiveGuard.fullyExcluded) {
    return {
      dateFrom: options.dateFrom,
      dateTo: options.dateTo,
      effectiveDate: effectivePolicy.effectiveDate,
      skippedPreEffective: true,
      clampedFromEffectiveDate: true,
      ruleVersion: ATTENDANCE_RULE_VERSION,
      totalProcessed: 0,
      insertedCount: 0,
      updatedCount: 0,
      changedCount: 0,
      unchangedCount: 0,
      reReviewFlaggedCount: 0,
      manualEditsPreservedCount: 0,
      closedPeriodSkippedCount: 0,
      closedPeriodsSkipped: [],
      lateScanReviewFlaggedCount: 0,
      earlyCheckoutCount: 0,
      missingCheckinCount: 0,
      usageRowsCount: 0,
      mappingStats: {
        totalEvaluated: 0,
        newlyMatched: 0,
        existingUnmappedReprocessed: 0,
        matchedCount: 0,
        normalMappedCount: 0,
        historicalMappedCount: 0,
        historicalNewlyMatchedCount: 0,
        historicalEligibleRemainingCount: 0,
        historicalEligibleRawScanIds: [],
        unmatchedCount: 0,
        conflictCount: 0,
        batchesProcessed: 0,
        unmatchedReasons: {
          NO_FINGERPRINT_MAPPING: 0,
          BEFORE_EFFECTIVE_FROM: 0,
          AFTER_EFFECTIVE_TO: 0,
          DUPLICATE_CONFLICT: 0,
        },
        unmatchedSamples: [],
      },
    };
  }

  const effectiveOptions: ReprocessOptions = {
    ...options,
    dateFrom: effectiveGuard.effectiveFrom,
    dateTo: effectiveGuard.effectiveTo,
    historicalScopeDateFrom:
      options.historicalScopeDateFrom && options.historicalScopeDateFrom < effectiveGuard.effectiveFrom
        ? effectiveGuard.effectiveFrom
        : options.historicalScopeDateFrom,
  };

  const mappingStats: MappingResolutionStats = effectiveOptions.skipMappingResolution
    ? {
        totalEvaluated: 0,
        newlyMatched: 0,
        existingUnmappedReprocessed: 0,
        matchedCount: 0,
        normalMappedCount: 0,
        historicalMappedCount: 0,
        historicalNewlyMatchedCount: 0,
        historicalEligibleRemainingCount: 0,
        historicalEligibleRawScanIds: [],
        unmatchedCount: 0,
        conflictCount: 0,
        batchesProcessed: 0,
        unmatchedReasons: {
          NO_FINGERPRINT_MAPPING: 0,
          BEFORE_EFFECTIVE_FROM: 0,
          AFTER_EFFECTIVE_TO: 0,
          DUPLICATE_CONFLICT: 0,
        },
        unmatchedSamples: [],
      }
    : await resolveRawScanPersonnelMappings(effectiveOptions.dateFrom, effectiveOptions.dateTo, {
        machineNo: effectiveOptions.machineNo ?? null,
        historicalMappingMode: effectiveOptions.historicalMappingMode,
        historicalScopeDateFrom: effectiveOptions.historicalScopeDateFrom ?? effectiveOptions.dateFrom,
        historicalScopeDateTo: effectiveOptions.historicalScopeDateTo ?? effectiveOptions.dateTo,
        historicalMachineNo: effectiveOptions.historicalMachineNo ?? effectiveOptions.machineNo ?? null,
        historicalAllowedRawScanIds: effectiveOptions.historicalAllowedRawScanIds,
        historicalActor: effectiveOptions.actorUsername,
      });
  const closedPeriods = await findClosedPeriodsInRange(effectiveOptions.dateFrom, effectiveOptions.dateTo);
  const closedPeriodSet = new Set(closedPeriods);
  const projected = await computeAttendanceOutcomes(effectiveOptions);

  let insertedCount = 0;
  let updatedCount = 0;
  let changedCount = 0;
  let unchangedCount = 0;
  let reReviewFlaggedCount = 0;
  let closedPeriodSkippedCount = 0;
  let lateScanReviewFlaggedCount = 0;
  let manualEditsPreservedCount = 0;
  const keptAttendanceIds = new Set<number>();
  const pendingUsageRows: Array<{
    rawScanId: number;
    attendanceId: number;
    personId: string;
    workDate: string;
    shiftAssignmentId: number | null;
    shiftCode: string | null;
    usageRole: 'CHECK_IN' | 'CHECK_OUT';
  }> = [];

  for (const item of projected) {
    const existing =
      item.shiftAssignmentId !== null
        ? await dbQuery<{
            id: number;
            review_status: string;
            is_locked_period: number;
            status: string;
            attendance_status: string | null;
            check_in_time: string | null;
            check_out_time: string | null;
            check_in_raw_scan_id: number | null;
            check_out_raw_scan_id: number | null;
            late_minutes: number;
            early_checkout_minutes: number | null;
            evaluated_start_time: string | null;
            evaluated_end_time: string | null;
          }>(
            `SELECT id, review_status, COALESCE(is_locked_period, 0) AS is_locked_period,
                    status, attendance_status,
                    check_in_time, check_out_time, check_in_raw_scan_id, check_out_raw_scan_id,
                    late_minutes, early_checkout_minutes, evaluated_start_time, evaluated_end_time
             FROM attendance
             WHERE person_id = ? AND work_date = ? AND shift_assignment_id = ? LIMIT 1`,
            [item.personId, item.workDate, item.shiftAssignmentId]
          )
        : await dbQuery<{
            id: number;
            review_status: string;
            is_locked_period: number;
            status: string;
            attendance_status: string | null;
            check_in_time: string | null;
            check_out_time: string | null;
            check_in_raw_scan_id: number | null;
            check_out_raw_scan_id: number | null;
            late_minutes: number;
            early_checkout_minutes: number | null;
            evaluated_start_time: string | null;
            evaluated_end_time: string | null;
          }>(
            `SELECT id, review_status, COALESCE(is_locked_period, 0) AS is_locked_period,
                    status, attendance_status,
                    check_in_time, check_out_time, check_in_raw_scan_id, check_out_raw_scan_id,
                    late_minutes, early_checkout_minutes, evaluated_start_time, evaluated_end_time
             FROM attendance
             WHERE person_id = ? AND work_date = ? AND shift_assignment_id IS NULL AND shift_code = ? LIMIT 1`,
            [item.personId, item.workDate, item.shiftCode]
          );

    const itemPeriodYm = extractYearMonth(item.workDate);
    const existingRowLocked = existing.length > 0 && Number(existing[0].is_locked_period || 0) === 1;
    if (closedPeriodSet.has(itemPeriodYm) || existingRowLocked) {
      closedPeriodSkippedCount++;
      if (existing.length > 0) {
        const prev = existing[0];
        if (prev.review_status !== 'PENDING' || existingRowLocked) {
          manualEditsPreservedCount++;
        }
        const lockedId = Number(prev.id);
        keptAttendanceIds.add(lockedId);
        if (hasMaterialAttendanceChange(prev, item)) {
          lateScanReviewFlaggedCount++;
          try {
            await dbExecute(
              `UPDATE attendance
               SET late_scan_review_required = 1, is_locked_period = 1
               WHERE id = ?`,
              [lockedId]
            );
          } catch {
            // Best-effort in case legacy schema lacks late_scan_review_required
          }
          await dbExecute(
            `INSERT INTO attendance_matching_history (
              attendance_id, person_id, work_date, shift_assignment_id,
              previous_check_in_raw_scan_id, new_check_in_raw_scan_id,
              previous_check_out_raw_scan_id, new_check_out_raw_scan_id,
              previous_status, new_status,
              previous_attendance_status, new_attendance_status,
              previous_late_minutes, new_late_minutes,
              previous_early_checkout_minutes, new_early_checkout_minutes,
              previous_review_status, new_review_status,
              matching_rule, change_reason, rule_version, triggered_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              lockedId,
              item.personId,
              item.workDate,
              item.shiftAssignmentId,
              prev.check_in_raw_scan_id,
              prev.check_in_raw_scan_id,
              prev.check_out_raw_scan_id,
              prev.check_out_raw_scan_id,
              prev.status,
              prev.status,
              prev.attendance_status,
              prev.attendance_status,
              Number(prev.late_minutes || 0),
              Number(prev.late_minutes || 0),
              Number(prev.early_checkout_minutes || 0),
              Number(prev.early_checkout_minutes || 0),
              prev.review_status,
              prev.review_status,
              item.matchingRule,
              'REPROCESS_SKIPPED_CLOSED_PERIOD_LATE_SCAN',
              ATTENDANCE_RULE_VERSION,
              options.actorUsername,
            ]
          );
        }
      }
      continue;
    }

    let attendanceId: number;

    if (existing.length === 0) {
      const ins = await dbExecute(
        `INSERT INTO attendance (
          person_id, work_date, shift_assignment_id, shift_code, shift_name,
          scheduled_start, scheduled_end, evaluated_start_time, evaluated_end_time, cutoff_timestamp,
          check_in_time, check_out_time, check_in_raw_scan_id, check_out_raw_scan_id,
          status, attendance_status, secondary_flags, is_late, late_minutes,
          early_checkout_indicator, early_checkout_minutes,
          review_status, rule_version, matching_rule, processed_at,
          leave_id, leave_type, leave_start_time, leave_end_time
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, CURRENT_TIMESTAMP, ?, ?, ?, ?)`,
        [
          item.personId,
          item.workDate,
          item.shiftAssignmentId,
          item.shiftCode,
          item.shiftName,
          item.scheduledStart,
          item.scheduledEnd,
          item.evaluatedStartTime,
          item.evaluatedEndTime,
          item.cutoffTimestamp,
          item.checkInTime,
          item.checkOutTime,
          item.checkInRawScanId,
          item.checkOutRawScanId,
          item.status,
          item.attendanceStatus,
          item.secondaryFlags,
          item.isLate,
          item.lateMinutes,
          item.earlyCheckoutIndicator,
          item.earlyCheckoutMinutes,
          ATTENDANCE_RULE_VERSION,
          item.matchingRule,
          item.leaveId,
          item.leaveType,
          item.leaveStartTime,
          item.leaveEndTime,
        ]
      );
      attendanceId = Number(ins.insertId || 0);
      if (attendanceId) keptAttendanceIds.add(attendanceId);
      insertedCount++;
    } else {
      const prev = existing[0];
      attendanceId = Number(prev.id);
      keptAttendanceIds.add(attendanceId);

      const changed = hasMaterialAttendanceChange(prev, item);
      let nextReviewStatus = prev.review_status;
      const existingNotes = await dbQuery<{ id: number }>(
        'SELECT id FROM attendance_notes WHERE attendance_id = ? LIMIT 1',
        [attendanceId]
      );
      const wasReviewedOrNoted =
        prev.review_status === 'REVIEWED' ||
        prev.review_status === 'VERIFIED_APPROVED' ||
        prev.review_status === 'NEEDS_RE_REVIEW' ||
        existingNotes.length > 0;
      if (wasReviewedOrNoted) {
        manualEditsPreservedCount++;
      }

      if (changed) {
        changedCount++;
        if (wasReviewedOrNoted) {
          nextReviewStatus = 'NEEDS_RE_REVIEW';
          reReviewFlaggedCount++;
          if (existingNotes.length > 0) {
            await dbExecute(
              'UPDATE attendance_notes SET needs_re_review = 1 WHERE attendance_id = ?',
              [attendanceId]
            );
          }
        }

        await dbExecute(
          `INSERT INTO attendance_matching_history (
            attendance_id, person_id, work_date, shift_assignment_id,
            previous_check_in_raw_scan_id, new_check_in_raw_scan_id,
            previous_check_out_raw_scan_id, new_check_out_raw_scan_id,
            previous_status, new_status,
            previous_attendance_status, new_attendance_status,
            previous_late_minutes, new_late_minutes,
            previous_early_checkout_minutes, new_early_checkout_minutes,
            previous_review_status, new_review_status,
            matching_rule, change_reason, rule_version, triggered_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            attendanceId,
            item.personId,
            item.workDate,
            item.shiftAssignmentId,
            prev.check_in_raw_scan_id,
            item.checkInRawScanId,
            prev.check_out_raw_scan_id,
            item.checkOutRawScanId,
            prev.status,
            item.status,
            prev.attendance_status,
            item.attendanceStatus,
            Number(prev.late_minutes || 0),
            item.lateMinutes,
            Number(prev.early_checkout_minutes || 0),
            item.earlyCheckoutMinutes,
            prev.review_status,
            nextReviewStatus,
            item.matchingRule,
            wasReviewedOrNoted
              ? 'REPROCESS_CHANGED_REVIEWED_OR_NOTED_SHIFT'
              : 'REPROCESS_MATCHING_UPDATED',
            ATTENDANCE_RULE_VERSION,
            options.actorUsername,
          ]
        );
      } else {
        unchangedCount++;
      }

      await dbExecute(
        `UPDATE attendance
         SET shift_code = ?, shift_name = ?, scheduled_start = ?, scheduled_end = ?,
             evaluated_start_time = ?, evaluated_end_time = ?, cutoff_timestamp = ?,
             check_in_time = ?, check_out_time = ?,
             check_in_raw_scan_id = ?, check_out_raw_scan_id = ?,
             status = ?, attendance_status = ?, secondary_flags = ?,
             is_late = ?, late_minutes = ?,
             early_checkout_indicator = ?, early_checkout_minutes = ?,
             review_status = ?, rule_version = ?, matching_rule = ?,
             leave_id = ?, leave_type = ?, leave_start_time = ?, leave_end_time = ?,
             calculated_at = CURRENT_TIMESTAMP, processed_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [
          item.shiftCode,
          item.shiftName,
          item.scheduledStart,
          item.scheduledEnd,
          item.evaluatedStartTime,
          item.evaluatedEndTime,
          item.cutoffTimestamp,
          item.checkInTime,
          item.checkOutTime,
          item.checkInRawScanId,
          item.checkOutRawScanId,
          item.status,
          item.attendanceStatus,
          item.secondaryFlags,
          item.isLate,
          item.lateMinutes,
          item.earlyCheckoutIndicator,
          item.earlyCheckoutMinutes,
          nextReviewStatus,
          ATTENDANCE_RULE_VERSION,
          item.matchingRule,
          item.leaveId,
          item.leaveType,
          item.leaveStartTime,
          item.leaveEndTime,
          attendanceId,
        ]
      );
      updatedCount++;
    }

    if (attendanceId) {
      if (item.checkInRawScanId !== null) {
        pendingUsageRows.push({
          rawScanId: item.checkInRawScanId,
          attendanceId,
          personId: item.personId,
          workDate: item.workDate,
          shiftAssignmentId: item.shiftAssignmentId,
          shiftCode: item.shiftCode,
          usageRole: 'CHECK_IN',
        });
      }
      if (item.checkOutRawScanId !== null) {
        pendingUsageRows.push({
          rawScanId: item.checkOutRawScanId,
          attendanceId,
          personId: item.personId,
          workDate: item.workDate,
          shiftAssignmentId: item.shiftAssignmentId,
          shiftCode: item.shiftCode,
          usageRole: 'CHECK_OUT',
        });
      }
    }
  }

  // Synchronize attendance_raw_scan_usage for the reprocessed open-period scope (ATT-03 DB-level anti-reuse)
  const existingInRange = await dbQuery<{
    id: number;
    person_id: string;
    work_date: string;
    review_status: string;
    is_locked_period: number;
  }>(
    `SELECT id, person_id, work_date, review_status, COALESCE(is_locked_period, 0) AS is_locked_period
     FROM attendance
     WHERE work_date >= ? AND work_date <= ?${effectiveOptions.personId ? ' AND person_id = ?' : ''}`,
    effectiveOptions.personId
      ? [effectiveOptions.dateFrom, effectiveOptions.dateTo, effectiveOptions.personId]
      : [effectiveOptions.dateFrom, effectiveOptions.dateTo]
  );

  const isLockedAttendanceRow = (r: { work_date: string; is_locked_period?: number }) =>
    closedPeriodSet.has(extractYearMonth(normalizeWorkDateString(r.work_date))) ||
    Number(r.is_locked_period || 0) === 1;

  const lockedAttendanceIdSet = new Set<number>(
    existingInRange.filter((r) => isLockedAttendanceRow(r)).map((r) => Number(r.id))
  );

  const inRangeOpenAttendanceIds = new Set<number>(
    existingInRange.filter((r) => !isLockedAttendanceRow(r)).map((r) => Number(r.id))
  );
  for (const id of keptAttendanceIds) {
    // Only clear usage for open-period rows being updated in this run
    const matched = existingInRange.find((r) => Number(r.id) === id);
    if (!matched || !isLockedAttendanceRow(matched)) {
      inRangeOpenAttendanceIds.add(id);
    }
  }

  // Clear previous usage rows belonging to open-period attendance records in this reprocessed range
  for (const attId of inRangeOpenAttendanceIds) {
    await dbExecute('DELETE FROM attendance_raw_scan_usage WHERE attendance_id = ?', [attId]);
  }

  // Insert new usage rows; PRIMARY KEY (raw_scan_id) strictly blocks any duplicate reuse within the reprocessed set
  const insertedScanIdsThisRun = new Set<number>();
  for (const u of pendingUsageRows) {
    if (insertedScanIdsThisRun.has(u.rawScanId)) {
      throw new Error(
        `ATT03_SCAN_REUSE_VIOLATION: raw_scan_id=${u.rawScanId} attempted reuse across shifts`
      );
    }
    const staleClaim = await dbQuery<{ attendance_id: number; work_date: string }>(
      'SELECT attendance_id, work_date FROM attendance_raw_scan_usage WHERE raw_scan_id = ? LIMIT 1',
      [u.rawScanId]
    );
    if (staleClaim.length > 0) {
      const claimYm = extractYearMonth(normalizeWorkDateString(staleClaim[0].work_date));
      const claimAttId = Number(staleClaim[0].attendance_id);
      if (closedPeriodSet.has(claimYm) || lockedAttendanceIdSet.has(claimAttId)) {
        continue;
      }
      const claimAttRows = await dbQuery<{ is_locked_period: number }>(
        'SELECT COALESCE(is_locked_period, 0) AS is_locked_period FROM attendance WHERE id = ? LIMIT 1',
        [claimAttId]
      );
      if (claimAttRows.length > 0 && Number(claimAttRows[0].is_locked_period || 0) === 1) {
        continue;
      }
      if (!keptAttendanceIds.has(claimAttId)) {
        await dbExecute('DELETE FROM attendance_raw_scan_usage WHERE raw_scan_id = ?', [u.rawScanId]);
      }
    }
    await dbExecute(
      `INSERT INTO attendance_raw_scan_usage (
        raw_scan_id, attendance_id, person_id, work_date, shift_assignment_id, shift_code, usage_role
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        u.rawScanId,
        u.attendanceId,
        u.personId,
        u.workDate,
        u.shiftAssignmentId,
        u.shiftCode,
        u.usageRole,
      ]
    );
    insertedScanIdsThisRun.add(u.rawScanId);
  }

  // Delete obsolete PENDING attendance rows in OPEN periods if their shift was removed or cleared
  for (const row of existingInRange) {
    const rowId = Number(row.id);
    if (isLockedAttendanceRow(row)) {
      continue;
    }
    if (!keptAttendanceIds.has(rowId) && row.review_status === 'PENDING') {
      const notes = await dbQuery<{ id: number }>(
        'SELECT id FROM attendance_notes WHERE attendance_id = ? LIMIT 1',
        [rowId]
      );
      const reviews = await dbQuery<{ id: number }>(
        'SELECT id FROM hr_review_history WHERE attendance_id = ? LIMIT 1',
        [rowId]
      );
      if (notes.length === 0 && reviews.length === 0) {
        await dbExecute('DELETE FROM attendance_raw_scan_usage WHERE attendance_id = ?', [rowId]);
        await dbExecute('DELETE FROM attendance_matching_history WHERE attendance_id = ?', [rowId]);
        await dbExecute('DELETE FROM attendance WHERE id = ?', [rowId]);
      }
    }
  }

  const earlyCheckoutCount = projected.filter((p) => p.earlyCheckoutIndicator === 1).length;
  const missingCheckinCount = projected.filter((p) => p.attendanceStatus === 'MISSING_CHECKIN').length;
  const usageRowsCount = insertedScanIdsThisRun.size;

  await writeAuditLog({
    requestId: options.requestId || 'reprocess-internal',
    actorUsername: options.actorUsername,
    actorRole: options.actorRole || 'SYSTEM',
    ipAddress: options.ipAddress || '127.0.0.1',
    action: 'ATTENDANCE_REPROCESS',
    targetType: 'ATTENDANCE_RANGE',
    targetId: `${options.dateFrom}..${options.dateTo}`,
    result: 'SUCCESS',
    detail: {
      dateFrom: options.dateFrom,
      dateTo: options.dateTo,
      insertedCount,
      updatedCount,
      changedCount,
      unchangedCount,
      reReviewFlaggedCount,
      manualEditsPreservedCount,
      closedPeriodSkippedCount,
      lateScanReviewFlaggedCount,
      earlyCheckoutCount,
      missingCheckinCount,
      usageRowsCount,
      mappingStats,
      ruleVersion: ATTENDANCE_RULE_VERSION,
    },
  });

  return {
    dateFrom: options.dateFrom,
    dateTo: options.dateTo,
    ruleVersion: ATTENDANCE_RULE_VERSION,
    totalProcessed: projected.length,
    insertedCount,
    updatedCount,
    changedCount,
    unchangedCount,
    reReviewFlaggedCount,
    manualEditsPreservedCount,
    closedPeriodSkippedCount,
    closedPeriodsSkipped: closedPeriods,
    lateScanReviewFlaggedCount,
    earlyCheckoutCount,
    missingCheckinCount,
    usageRowsCount,
    mappingStats,
  };
}

export interface ChunkedBatchRange {
  batchIndex: number;
  dateFrom: string;
  dateTo: string;
}

export interface ChunkedBatchOutcome {
  batchIndex: number;
  dateFrom: string;
  dateTo: string;
  status: 'SUCCESS' | 'FAILED';
  totalProcessed: number;
  insertedCount: number;
  updatedCount: number;
  closedPeriodSkippedCount: number;
  errorCode: string | null;
  errorMessage: string | null;
  retryable: boolean;
}

export interface ChunkedReprocessOptions extends ReprocessOptions {
  chunkDays?: number;
  retryBatches?: Array<{ dateFrom: string; dateTo: string }>;
  onBatchProgress?: (progress: {
    completedBatches: number;
    totalBatches: number;
    currentRange: string;
  }) => void;
  simulateBatchFailureForTests?: (batch: ChunkedBatchRange) => void;
}

export function splitDateRangeIntoChunks(
  dateFrom: string,
  dateTo: string,
  chunkDays = 14
): ChunkedBatchRange[] {
  const start = normalizeWorkDateString(dateFrom);
  const end = normalizeWorkDateString(dateTo);
  if (!start || !end || start > end) return [];
  const step = Math.max(1, Math.min(90, Math.floor(chunkDays || 14)));
  const chunks: ChunkedBatchRange[] = [];
  let cur = start;
  let idx = 0;
  while (cur <= end && idx < 2000) {
    const tentativeEnd = addDaysYmd(cur, step - 1);
    const chunkEnd = tentativeEnd < end ? tentativeEnd : end;
    chunks.push({
      batchIndex: idx + 1,
      dateFrom: cur,
      dateTo: chunkEnd,
    });
    if (chunkEnd >= end) break;
    cur = addDaysYmd(chunkEnd, 1);
    idx++;
  }
  return chunks;
}

export async function getRawScansHistoricalDateBounds(): Promise<{
  minDate: string | null;
  maxDate: string | null;
  totalScans: number;
}> {
  const rows = await dbQuery<{
    minDate: unknown;
    maxDate: unknown;
    totalScans: number | string;
  }>(
    `SELECT MIN(SUBSTR(canonical_bkk_time, 1, 10)) AS minDate,
            MAX(SUBSTR(canonical_bkk_time, 1, 10)) AS maxDate,
            COUNT(*) AS totalScans
     FROM raw_scans`
  );
  const row = rows[0];
  const minRaw = row?.minDate ? normalizeWorkDateString(row.minDate) : '';
  const maxRaw = row?.maxDate ? normalizeWorkDateString(row.maxDate) : '';
  const validYmd = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
  return {
    minDate: validYmd(minRaw) ? minRaw : null,
    maxDate: validYmd(maxRaw) ? maxRaw : null,
    totalScans: Number(row?.totalScans || 0),
  };
}

export async function chunkedReprocessAttendanceRange(options: ChunkedReprocessOptions) {
  const normalizedFrom = normalizeWorkDateString(options.dateFrom);
  const normalizedTo = normalizeWorkDateString(options.dateTo);
  const batches: ChunkedBatchRange[] =
    Array.isArray(options.retryBatches) && options.retryBatches.length > 0
      ? options.retryBatches
          .map((b, i) => ({
            batchIndex: i + 1,
            dateFrom: normalizeWorkDateString(b.dateFrom),
            dateTo: normalizeWorkDateString(b.dateTo),
          }))
          .filter((b) => /^\d{4}-\d{2}-\d{2}$/.test(b.dateFrom) && /^\d{4}-\d{2}-\d{2}$/.test(b.dateTo) && b.dateFrom <= b.dateTo)
          .sort((a, b) => a.dateFrom.localeCompare(b.dateFrom))
      : splitDateRangeIntoChunks(normalizedFrom, normalizedTo, options.chunkDays ?? 14);

  const batchOutcomes: ChunkedBatchOutcome[] = [];
  const closedPeriodsSkippedSet = new Set<string>();
  let totalProcessed = 0;
  let insertedCount = 0;
  let updatedCount = 0;
  let changedCount = 0;
  let unchangedCount = 0;
  let reReviewFlaggedCount = 0;
  let manualEditsPreservedCount = 0;
  let closedPeriodSkippedCount = 0;
  let lateScanReviewFlaggedCount = 0;
  let earlyCheckoutCount = 0;
  let missingCheckinCount = 0;
  let usageRowsCount = 0;
  let mapEvaluated = 0;
  let mapNewlyMatched = 0;
  let mapExistingUnmappedReprocessed = 0;
  let mapMatched = 0;
  let mapUnmatched = 0;
  let mapConflict = 0;

  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    options.onBatchProgress?.({
      completedBatches: i,
      totalBatches: batches.length,
      currentRange: `${batch.dateFrom}..${batch.dateTo}`,
    });

    try {
      if (options.simulateBatchFailureForTests) {
        options.simulateBatchFailureForTests(batch);
      }
      const res = await reprocessAttendanceRange({
        ...options,
        dateFrom: batch.dateFrom,
        dateTo: batch.dateTo,
      });

      totalProcessed += res.totalProcessed;
      insertedCount += res.insertedCount;
      updatedCount += res.updatedCount;
      changedCount += res.changedCount;
      unchangedCount += res.unchangedCount;
      reReviewFlaggedCount += res.reReviewFlaggedCount;
      manualEditsPreservedCount += Number(res.manualEditsPreservedCount || 0);
      closedPeriodSkippedCount += res.closedPeriodSkippedCount;
      lateScanReviewFlaggedCount += res.lateScanReviewFlaggedCount;
      earlyCheckoutCount += res.earlyCheckoutCount;
      missingCheckinCount += res.missingCheckinCount;
      usageRowsCount += res.usageRowsCount;
      for (const ym of res.closedPeriodsSkipped || []) {
        closedPeriodsSkippedSet.add(ym);
      }
      mapEvaluated += Number(res.mappingStats?.totalEvaluated || 0);
      mapNewlyMatched += Number(res.mappingStats?.newlyMatched || 0);
      mapExistingUnmappedReprocessed += Number(res.mappingStats?.existingUnmappedReprocessed || 0);
      mapMatched += Number(res.mappingStats?.matchedCount || 0);
      mapUnmatched += Number(res.mappingStats?.unmatchedCount || 0);
      mapConflict += Number(res.mappingStats?.conflictCount || 0);

      batchOutcomes.push({
        batchIndex: batch.batchIndex,
        dateFrom: batch.dateFrom,
        dateTo: batch.dateTo,
        status: 'SUCCESS',
        totalProcessed: res.totalProcessed,
        insertedCount: res.insertedCount,
        updatedCount: res.updatedCount,
        closedPeriodSkippedCount: res.closedPeriodSkippedCount,
        errorCode: null,
        errorMessage: null,
        retryable: false,
      });
    } catch (err: unknown) {
      const errCode =
        (err as { code?: string })?.code || 'ATTENDANCE_BATCH_PROCESSING_FAILED';
      const errMsg = err instanceof Error ? err.message : String(err);
      batchOutcomes.push({
        batchIndex: batch.batchIndex,
        dateFrom: batch.dateFrom,
        dateTo: batch.dateTo,
        status: 'FAILED',
        totalProcessed: 0,
        insertedCount: 0,
        updatedCount: 0,
        closedPeriodSkippedCount: 0,
        errorCode: errCode,
        errorMessage: errMsg,
        retryable: true,
      });
    }
  }

  options.onBatchProgress?.({
    completedBatches: batches.length,
    totalBatches: batches.length,
    currentRange: `${normalizedFrom}..${normalizedTo}`,
  });

  const failedBatches = batchOutcomes.filter((b) => b.status === 'FAILED');
  const batchesCompleted = batchOutcomes.length - failedBatches.length;
  const batchesFailed = failedBatches.length;
  const status: 'SUCCESS' | 'PARTIAL_SUCCESS' | 'FAILED' =
    batchesFailed === 0 ? 'SUCCESS' : batchesCompleted > 0 ? 'PARTIAL_SUCCESS' : 'FAILED';

  return {
    dateFrom: normalizedFrom,
    dateTo: normalizedTo,
    ruleVersion: ATTENDANCE_RULE_VERSION,
    status,
    batchesTotal: batchOutcomes.length,
    batchesCompleted,
    batchesFailed,
    failedBatches,
    processedDateRanges: batchOutcomes,
    closedPeriodsSkipped: Array.from(closedPeriodsSkippedSet).sort(),
    totalProcessed,
    insertedCount,
    updatedCount,
    changedCount,
    unchangedCount,
    reReviewFlaggedCount,
    manualEditsPreservedCount,
    closedPeriodSkippedCount,
    lateScanReviewFlaggedCount,
    earlyCheckoutCount,
    missingCheckinCount,
    usageRowsCount,
    mappingStats: {
      totalEvaluated: mapEvaluated,
      newlyMatched: mapNewlyMatched,
      existingUnmappedReprocessed: mapExistingUnmappedReprocessed,
      matchedCount: mapMatched,
      unmatchedCount: mapUnmatched,
      conflictCount: mapConflict,
    },
  };
}
