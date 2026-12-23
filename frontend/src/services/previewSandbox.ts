/**
 * ============================================================================
 * โมดูลตัวกลาง Preview Sandbox & API Router จำลอง (Development / Preview Only)
 * ไฟล์: frontend/src/services/previewSandbox.ts
 * ============================================================================
 * กฎความปลอดภัยสำคัญ (Strict DEV / Production Isolation):
 * - ใช้เฉพาะเมื่อผู้ใช้เข้าโหมดทดลองใช้งานใน Development / AI Studio Preview (Non-Production)
 * - ใช้ State ร่วมกันทุกโมดูลจาก DevMockDataEngine (ข้อมูลเชื่อมโยงกันจริงทั้ง 13 โมดูล)
 * - Production Mode (isProduction=true หรือ previewModeAvailable=false) จะถูกปฏิเสธทันที (Fail-Closed)
 */
import type { AuthUser } from './api.ts';
import { getCurrentBangkokDateParts } from '../utils/thaiFormat.ts';
import {
  assertMockEngineAllowed,
  buildMockDataset,
  canOperateMockEngine,
  clearMockTransactionData,
  configureMockEngineEnvironment,
  DEFAULT_MOCK_SCALE,
  DEFAULT_MOCK_SCENARIO,
  DEFAULT_MOCK_SEED,
  getMockDatasetSummary,
  MOCK_DEPARTMENTS,
  MOCK_PERSONNEL_TYPES,
  verifyMockDatasetIntegrity,
  type DevMockEngineState,
  type IntegrityCheckResult,
  type MockDatasetScale,
  type MockDatasetScenario,
  type MockDatasetSummaryReport,
  type MockEngineEnvironmentContext,
  type MockSubmissionBatch,
  type PreviewRoleKey,
} from './devMockDataEngine.ts';

export type PreviewModeKind = 'DEPT_SHIFT' | 'HR_WORKSPACE';
export type {
  MockDatasetScale,
  MockDatasetScenario,
  MockDatasetSummaryReport,
  IntegrityCheckResult,
  PreviewRoleKey,
};

export interface PreviewSandboxErrorPayload {
  isPreviewApiError: true;
  status: number;
  code: string;
  message: string;
}

function throwPreviewError(status: number, code: string, message: string): never {
  const err: any = new Error(message);
  err.isPreviewApiError = true;
  err.status = status;
  err.code = code;
  throw err;
}

let activePreviewMode: PreviewModeKind | null = null;
let activeRoleKey: PreviewRoleKey = 'RESPONSIBLE_STAFF';
let sandboxState: DevMockEngineState | null = null;
let nextDraftId = 9001;
let nextBatchRunId = 7002;
let sandboxScannerOffsets: Record<number, number> = { 1: 0, 2: 2, 3: 18 };
let sandboxScannerSchedules: Array<{ id: number; schedule_label: string; cron_time: string; cron_expr: string; is_enabled: number }> = [
  { id: 1, schedule_label: 'รอบซิงก์ประจำชั่วโมง (จำลอง)', cron_time: '08:00', cron_expr: '0 * * * *', is_enabled: 0 },
];
let sandboxAutoSyncEnabled = false;
let sandboxAutoSyncInterval = 60;
let sandboxCentralConfig = {
  retentionCount: 10,
  externalDestination: '',
  encryptionEnabled: true,
  samMonitorEnabled: true,
  logLevel: 'info' as 'info' | 'warn' | 'error' | 'debug',
};
let sandboxEffectiveDateOverride: {
  effectiveDate: string;
  hidePreEffectiveData: boolean;
  excludePreEffectiveProcessing: boolean;
} | null = null;
let sandboxAutomationSeq = 2;
let sandboxAutomationEvents: Array<{
  eventId: string;
  sequence: number;
  eventType: string;
  jobId: string;
  ruleKey: string;
  stageId: string | null;
  stageLabel: string | null;
  status: string;
  timestamp: string;
  durationMs: number | null;
  itemCount: number | null;
  errorCode: string | null;
  summary: string | null;
}> = [];
const sandboxListeners = new Set<() => void>();

function resetAuxiliarySandboxState(): void {
  sandboxScannerOffsets = { 1: 0, 2: 2, 3: 18 };
  sandboxScannerSchedules = [
    { id: 1, schedule_label: 'รอบซิงก์ประจำชั่วโมง (จำลอง)', cron_time: '08:00', cron_expr: '0 * * * *', is_enabled: 0 },
  ];
  sandboxAutoSyncEnabled = false;
  sandboxAutoSyncInterval = 60;
  sandboxCentralConfig = {
    retentionCount: 10,
    externalDestination: '',
    encryptionEnabled: true,
    samMonitorEnabled: true,
    logLevel: 'info',
  };
  sandboxEffectiveDateOverride = null;
  sandboxAutomationSeq = 2;
  sandboxAutomationEvents = [];
}

function notifySandboxSubscribers(): void {
  for (const fn of sandboxListeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeMockEngine(listener: () => void): () => void {
  sandboxListeners.add(listener);
  return () => {
    sandboxListeners.delete(listener);
  };
}

export function setPreviewEnvironmentContext(ctx: MockEngineEnvironmentContext): void {
  configureMockEngineEnvironment(ctx);
  if (ctx.isProduction || !ctx.previewModeAvailable) {
    activePreviewMode = null;
    sandboxState = null;
  }
}

export function isPreviewModeActive(): boolean {
  return activePreviewMode !== null && canOperateMockEngine();
}

export function getActivePreviewMode(): PreviewModeKind | null {
  return isPreviewModeActive() ? activePreviewMode : null;
}

export function getActivePreviewRoleKey(): PreviewRoleKey {
  return activeRoleKey;
}

function ensureSandboxState(): DevMockEngineState {
  assertMockEngineAllowed();
  if (!sandboxState) {
    sandboxState = buildMockDataset({
      seed: DEFAULT_MOCK_SEED,
      scale: DEFAULT_MOCK_SCALE,
      scenario: DEFAULT_MOCK_SCENARIO,
    });
  }
  return sandboxState;
}

export function getPreviewSandboxStateReadOnly(): DevMockEngineState {
  return ensureSandboxState();
}

export function buildPreviewAuthUser(roleOrKind: PreviewModeKind | PreviewRoleKey): AuthUser {
  const roleKey: PreviewRoleKey =
    roleOrKind === 'DEPT_SHIFT'
      ? 'DEPT_SUBMITTER'
      : roleOrKind === 'HR_WORKSPACE'
        ? 'RESPONSIBLE_STAFF'
        : roleOrKind;

  if (roleKey === 'ADMIN') {
    return {
      id: 99000,
      username: 'preview_admin',
      displayName: 'ผู้ดูแลระบบ (Preview Sandbox)',
      role: 'ADMIN',
      approvedPersonId: 'SAM-1311',
      mustChangePassword: false,
      canSubmitDepartmentShift: false,
      departmentSubmitEligibility: {
        allowed: false,
        departmentCode: null,
        departmentName: null,
      },
      personProfile: {
        person_id: 'SAM-1311',
        fingle_id: '1311',
        full_name: 'นายเอกลักษณ์ ทดลองระบบ (ADMIN)',
        position_name: 'นักวิชาการคอมพิวเตอร์ชำนาญการ',
        department_code: 'ADM01',
        department_name: 'กลุ่มงานบริหารทั่วไป',
        personnel_type_name: 'ข้าราชการ',
      },
    };
  }

  if (roleKey === 'RESPONSIBLE_STAFF') {
    return {
      id: 99002,
      username: 'preview_hr',
      displayName: 'เจ้าหน้าที่ HR (โหมดทดลอง)',
      role: 'RESPONSIBLE_STAFF',
      approvedPersonId: 'SAM-1312',
      mustChangePassword: false,
      canSubmitDepartmentShift: false,
      departmentSubmitEligibility: {
        allowed: false,
        departmentCode: null,
        departmentName: null,
      },
      personProfile: {
        person_id: 'SAM-1312',
        fingle_id: '1312',
        full_name: 'นางสาวพิมพ์ชนก ทดลองระบบ (HR)',
        position_name: 'นักทรัพยากรบุคคลชำนาญการ',
        department_code: 'ADM01',
        department_name: 'กลุ่มงานบริหารทั่วไป',
        personnel_type_name: 'ข้าราชการ',
      },
    };
  }

  if (roleKey === 'GENERAL_USER') {
    return {
      id: 99005,
      username: 'preview_user',
      displayName: 'บุคลากรทั่วไป (ไม่มีสิทธิ์ส่งเวร)',
      role: 'GENERAL_USER',
      approvedPersonId: 'SAM-1002',
      mustChangePassword: false,
      canSubmitDepartmentShift: false,
      departmentSubmitEligibility: {
        allowed: false,
        departmentCode: 'OPD01',
        departmentName: 'งานผู้ป่วยนอก (OPD)',
        reasonCode: 'NO_DEPT_SUBMIT_PERMISSION',
      },
      personProfile: {
        person_id: 'SAM-1002',
        fingle_id: '1002',
        full_name: sandboxState?.personnel[1]?.full_name || 'นายธนกฤต วงศ์สุวรรณ',
        position_name: 'เจ้าพนักงานเวชสถิติ',
        department_code: 'OPD01',
        department_name: 'งานผู้ป่วยนอก (OPD)',
        personnel_type_name: 'พนักงานกระทรวงสาธารณสุข',
      },
    };
  }

  // DEPT_SUBMITTER (GENERAL_USER + Department Shift Submission Permission)
  return {
    id: 99001,
    username: 'preview_opd_head',
    displayName: 'หัวหน้างานผู้ป่วยนอก OPD (โหมดทดลอง)',
    role: 'GENERAL_USER',
    approvedPersonId: 'SAM-1001',
    mustChangePassword: false,
    canSubmitDepartmentShift: true,
    departmentSubmitEligibility: {
      allowed: true,
      departmentCode: 'OPD01',
      departmentName: 'งานผู้ป่วยนอก (OPD)',
    },
    personProfile: {
      person_id: 'SAM-1001',
      fingle_id: '1001',
      full_name: sandboxState?.personnel[0]?.full_name || 'นางสาวณัฐธิดา สุขสวัสดิ์',
      position_name: 'พยาบาลวิชาชีพชำนาญการ',
      department_code: 'OPD01',
      department_name: 'งานผู้ป่วยนอก (OPD)',
      personnel_type_name: 'ข้าราชการ',
    },
  };
}

export function enterPreviewSandbox(kindOrRole: PreviewModeKind | PreviewRoleKey): AuthUser {
  assertMockEngineAllowed();
  activePreviewMode =
    kindOrRole === 'DEPT_SHIFT' || kindOrRole === 'DEPT_SUBMITTER'
      ? 'DEPT_SHIFT'
      : 'HR_WORKSPACE';
  activeRoleKey =
    kindOrRole === 'DEPT_SHIFT'
      ? 'DEPT_SUBMITTER'
      : kindOrRole === 'HR_WORKSPACE'
        ? 'RESPONSIBLE_STAFF'
        : kindOrRole;

  if (!sandboxState) {
    sandboxState = buildMockDataset({
      seed: DEFAULT_MOCK_SEED,
      scale: DEFAULT_MOCK_SCALE,
      scenario: DEFAULT_MOCK_SCENARIO,
    });
  }
  notifySandboxSubscribers();
  return buildPreviewAuthUser(activeRoleKey);
}

export function switchPreviewRole(roleKey: PreviewRoleKey): AuthUser {
  assertMockEngineAllowed();
  ensureSandboxState();
  activeRoleKey = roleKey;
  if (roleKey === 'DEPT_SUBMITTER') {
    activePreviewMode = 'DEPT_SHIFT';
  } else {
    activePreviewMode = 'HR_WORKSPACE';
  }
  notifySandboxSubscribers();
  return buildPreviewAuthUser(roleKey);
}

export function exitPreviewSandbox(): void {
  activePreviewMode = null;
  notifySandboxSubscribers();
}

// ── DEV MOCK DATA CENTER OPERATIONS ─────────────────────────────────────────
export function generateDevMockDataset(params: {
  scale: MockDatasetScale;
  scenario: MockDatasetScenario;
  seed?: number;
}): MockDatasetSummaryReport {
  assertMockEngineAllowed();
  const seed = params.seed ?? DEFAULT_MOCK_SEED;
  sandboxState = buildMockDataset({
    seed,
    scale: params.scale,
    scenario: params.scenario,
  });
  resetAuxiliarySandboxState();
  notifySandboxSubscribers();
  return getMockDatasetSummary(sandboxState);
}

export function randomizeDevMockDataset(
  scale?: MockDatasetScale,
  scenario?: MockDatasetScenario
): MockDatasetSummaryReport {
  assertMockEngineAllowed();
  const prev = ensureSandboxState();
  const nextSeed = ((prev.meta.seed * 1664525 + 1013904223) >>> 0) || 123456789;
  sandboxState = buildMockDataset({
    seed: nextSeed,
    scale: scale ?? prev.meta.scale,
    scenario: scenario ?? prev.meta.scenario,
  });
  resetAuxiliarySandboxState();
  notifySandboxSubscribers();
  return getMockDatasetSummary(sandboxState);
}

export function resetDevMockDataset(): MockDatasetSummaryReport {
  assertMockEngineAllowed();
  sandboxState = buildMockDataset({
    seed: DEFAULT_MOCK_SEED,
    scale: DEFAULT_MOCK_SCALE,
    scenario: DEFAULT_MOCK_SCENARIO,
  });
  resetAuxiliarySandboxState();
  notifySandboxSubscribers();
  return getMockDatasetSummary(sandboxState);
}

export function clearDevMockDataset(): MockDatasetSummaryReport {
  assertMockEngineAllowed();
  const st = ensureSandboxState();
  sandboxState = clearMockTransactionData(st);
  notifySandboxSubscribers();
  return getMockDatasetSummary(sandboxState);
}

export function verifyDevMockIntegrity(): IntegrityCheckResult {
  assertMockEngineAllowed();
  const st = ensureSandboxState();
  return verifyMockDatasetIntegrity(st);
}

export function getDevMockSummary(): MockDatasetSummaryReport {
  assertMockEngineAllowed();
  return getMockDatasetSummary(ensureSandboxState());
}

export function createMockSampleXlsxFile(periodYm?: string): File {
  const st = ensureSandboxState();
  const ym = periodYm || getCurrentBangkokDateParts().currentYearMonth;
  const p1 = st.personnel[0] || { person_id: 'SAM-1001', full_name: 'นางสาวณัฐธิดา สุขสวัสดิ์' };
  const p2 = st.personnel[1] || { person_id: 'SAM-1002', full_name: 'นายธนกฤต วงศ์สุวรรณ' };
  const sampleCsvLikeContent = [
    'person_id,full_name,work_date,shift_code',
    `${p1.person_id},${p1.full_name},${ym}-01,M`,
    `${p1.person_id},${p1.full_name},${ym}-02,A`,
    `${p2.person_id},${p2.full_name},${ym}-01,M`,
    `${p2.person_id},${p2.full_name},${ym}-03,N`,
  ].join('\n');
  const blob = new Blob([sampleCsvLikeContent], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  return new File([blob], `sample_opd_shifts_${ym}.xlsx`, {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

function appendMockAudit(
  st: DevMockEngineState,
  action: string,
  targetType: string,
  targetId: string,
  result: 'SUCCESS' | 'DENIED' | 'BLOCKED' = 'SUCCESS',
  detail: Record<string, unknown> = {}
) {
  const user = buildPreviewAuthUser(activeRoleKey);
  st.auditLogs.unshift({
    id: (st.auditLogs[0]?.id ?? 0) + 1,
    request_id: `preview-${Date.now().toString(36)}`,
    actor_username: user.username,
    actor_role: user.role,
    action,
    target_type: targetType,
    target_id: targetId,
    result,
    detail_json: JSON.stringify({ previewSandbox: true, ...detail }),
    created_at: new Date().toISOString(),
  });
}

function requirePreviewRole(
  st: DevMockEngineState,
  allowed: PreviewRoleKey[],
  endpoint: string
): void {
  if (!allowed.includes(activeRoleKey)) {
    appendMockAudit(st, 'PERMISSION_DENIED', 'PREVIEW_RBAC', endpoint, 'DENIED', {
      attemptedBy: activeRoleKey,
      required: allowed,
    });
    throwPreviewError(
      403,
      'FORBIDDEN',
      `ไม่มีสิทธิ์เข้าถึงเมนูนี้ในบทบาท "${activeRoleKey}" (ทดสอบการปฏิเสธสิทธิ์ใน Preview Sandbox)`
    );
  }
}

function checkPeriodLocked(st: DevMockEngineState, ymdOrYm: string): boolean {
  const ym = ymdOrYm.slice(0, 7);
  return st.periodStates[ym]?.status === 'CLOSED';
}

function buildMockParsedBatch(
  st: DevMockEngineState,
  params: {
    periodYm: string;
    filename: string;
    sizeBytes?: number;
    departmentCode?: string;
    departmentName?: string;
  }
): MockSubmissionBatch {
  const ym = params.periodYm || getCurrentBangkokDateParts().currentYearMonth;
  const nowIso = new Date().toISOString();
  const id = nextDraftId++;
  const includeSampleIssue =
    params.filename.toLowerCase().includes('issue') ||
    params.filename.toLowerCase().includes('err');

  const deptCode = params.departmentCode || 'OPD01';
  const deptPeople = st.personnel.filter((p) => p.department_code === deptCode);
  const p1 = deptPeople[0] || st.personnel[0];
  const p2 = deptPeople[1] || st.personnel[1];

  const items: any[] = [
    {
      id: id * 10 + 1,
      rowNumber: 2,
      personId: p1.person_id,
      fullName: p1.full_name,
      workDate: `${ym}-05`,
      shiftCode: 'M',
      shiftName: 'เวรเช้า (08:30–16:30)',
      valid: true,
      conflictAction: 'INSERT',
      errorMessage: null,
    },
    {
      id: id * 10 + 2,
      rowNumber: 3,
      personId: p1.person_id,
      fullName: p1.full_name,
      workDate: `${ym}-06`,
      shiftCode: 'A',
      shiftName: 'เวรบ่าย (16:00–00:00)',
      valid: true,
      conflictAction: 'REPLACE_DATE',
      errorMessage: null,
    },
    {
      id: id * 10 + 3,
      rowNumber: 4,
      personId: p2.person_id,
      fullName: p2.full_name,
      workDate: `${ym}-05`,
      shiftCode: 'N',
      shiftName: 'เวรดึก (00:00–08:30)',
      valid: true,
      conflictAction: 'INSERT',
      errorMessage: null,
    },
    {
      id: id * 10 + 4,
      rowNumber: 5,
      personId: p2.person_id,
      fullName: p2.full_name,
      workDate: `${ym}-06`,
      shiftCode: 'O',
      shiftName: 'วันหยุด / OFF',
      valid: true,
      conflictAction: 'UNCHANGED',
      errorMessage: null,
    },
  ];

  if (includeSampleIssue) {
    items.push({
      id: id * 10 + 5,
      rowNumber: 6,
      personId: 'SAM-9999',
      fullName: 'ไม่พบในทะเบียนกลาง',
      workDate: `${ym}-07`,
      shiftCode: 'X',
      shiftName: 'ไม่พบรหัสกะ',
      valid: false,
      conflictAction: null,
      errorMessage: 'ไม่พบรหัสบุคลากร SAM-9999 หรือรหัสกะ X ในระบบ (Staging)',
    });
  }

  const validRows = items.filter((i) => i.valid).length;
  const invalidRows = items.length - validRows;
  const prevSubmitted = st.deptSubmissions.filter(
    (s) =>
      s.periodYm === ym &&
      s.departmentCode === deptCode &&
      (s.status === 'SUBMITTED' || s.status === 'REVISION_SUBMITTED')
  );

  return {
    id,
    periodYm: ym,
    departmentCode: deptCode,
    departmentName: params.departmentName || 'งานผู้ป่วยนอก (OPD)',
    revisionNo: prevSubmitted.length + 1,
    submittedByUsername: buildPreviewAuthUser(activeRoleKey).username,
    fileName: params.filename || `shift_opd_${ym}.xlsx`,
    fileSizeBytes: params.sizeBytes ?? 18432,
    status: invalidRows > 0 ? 'DRAFT_ISSUE' : 'DRAFT_PROCESSED',
    processingStatus: invalidRows > 0 ? 'ISSUE_FOUND' : 'HR_PROCESSED',
    totalRows: items.length,
    validRows,
    invalidRows,
    newShiftsCount: items.filter((i) => i.conflictAction === 'INSERT').length,
    replacedShiftsCount: items.filter((i) => i.conflictAction === 'REPLACE_DATE').length,
    unchangedCount: items.filter((i) => i.conflictAction === 'UNCHANGED').length,
    protectedCount: 0,
    processedAt: nowIso,
    submittedAt: null,
    confirmedAt: null,
    confirmedBy: null,
    createdAt: nowIso,
    items,
  };
}

function buildDepartmentOverviewRows(st: DevMockEngineState, periodYm: string) {
  return MOCK_DEPARTMENTS.map((dept) => {
    const personnelCount = st.personnel.filter((p) => p.department_code === dept.code).length || dept.headcount;
    const deptBatches = st.deptSubmissions.filter(
      (b) => b.periodYm === periodYm && b.departmentCode === dept.code
    );
    const activeBatch =
      deptBatches.find((b) => b.status === 'SUBMITTED' || b.status === 'REVISION_SUBMITTED') ||
      deptBatches[0] ||
      null;

    return {
      departmentCode: dept.code,
      departmentName: dept.name,
      personnelCount,
      submissionStatus: activeBatch ? activeBatch.status : 'NOT_SUBMITTED',
      processingStatus: activeBatch ? activeBatch.processingStatus : 'NONE',
      activeBatch: activeBatch
        ? {
            id: activeBatch.id,
            revisionNo: activeBatch.revisionNo,
            fileName: activeBatch.fileName,
            submittedByUsername: activeBatch.submittedByUsername,
            totalRows: activeBatch.totalRows,
            validRows: activeBatch.validRows,
            invalidRows: activeBatch.invalidRows,
            newShiftsCount: activeBatch.newShiftsCount,
            replacedShiftsCount: activeBatch.replacedShiftsCount,
            unchangedCount: activeBatch.unchangedCount,
            protectedCount: activeBatch.protectedCount,
            submittedAt: activeBatch.submittedAt,
            processedAt: activeBatch.processedAt,
            confirmedAt: activeBatch.confirmedAt,
          }
        : null,
    };
  });
}

function computeAttendanceSummary(items: any[]) {
  const uniquePeople = new Set(items.map((r) => r.person_id));
  const lateRows = items.filter(
    (r) =>
      r.status === 'LATE' ||
      r.status === 'MISSING_CHECKOUT_AND_LATE' ||
      Number(r.late_minutes || 0) > 0
  );
  const latePeopleSet = new Set(lateRows.map((r) => r.person_id));
  const normalCount = items.filter((r) => r.status === 'NORMAL').length;
  const lateOnlyCount = items.filter(
    (r) => r.status === 'LATE' || r.status === 'MISSING_CHECKOUT_AND_LATE'
  ).length;
  const earlyCheckoutCount = items.filter(
    (r) => r.status === 'EARLY_CHECKOUT' || Number(r.early_checkout_minutes || 0) > 0
  ).length;
  const missingCheckinCount = items.filter((r) => r.status === 'MISSING_CHECKIN').length;
  const missingCheckoutCount = items.filter((r) => r.status === 'MISSING_CHECKOUT').length;
  const missingCheckoutLateCount = items.filter(
    (r) => r.status === 'MISSING_CHECKOUT_AND_LATE'
  ).length;
  const noScanCount = items.filter((r) => r.status === 'NO_SCAN').length;
  const needsReReviewCount = items.filter(
    (r) => r.status === 'NEEDS_RE_REVIEW' || r.review_status === 'NEEDS_RE_REVIEW'
  ).length;
  const inProgressCount = items.filter(
    (r) => r.status === 'IN_PROGRESS' || r.status === 'IN_PROGRESS_LATE'
  ).length;
  const pendingMappingCount = items.filter((r) => r.status === 'PENDING_MAPPING').length;
  const pendingReviewCount = items.filter((r) =>
    ['PENDING', 'NEEDS_RE_REVIEW', 'IN_PROGRESS'].includes(String(r.review_status || ''))
  ).length;
  const missingOrNoScan =
    noScanCount + missingCheckinCount + missingCheckoutCount + missingCheckoutLateCount;
  const inProgressOrPending = inProgressCount + pendingMappingCount;
  const totalLateMinutes = lateRows.reduce((s, r) => s + Number(r.late_minutes || 0), 0);

  return {
    total: items.length,
    totalShifts: items.length,
    evaluatedPersonnelCount: uniquePeople.size,
    normal: normalCount,
    normalCount,
    latePeople: latePeopleSet.size,
    late: lateOnlyCount,
    lateOccurrences: lateRows.length,
    lateOnlyCount,
    totalLateMinutes,
    earlyCheckoutCount,
    missingCheckinCount,
    missingCheckoutCount,
    missingCheckoutLateCount,
    noScanCount,
    missingOrNoScan,
    absent: noScanCount,
    needsReReviewCount,
    pendingReviewCount,
    pendingReview: pendingReviewCount,
    inProgressCount,
    inProgressOrPending,
    lateInProgressCount: 0,
  };
}

function matchesAttendanceStatusFilter(row: any, status: string): boolean {
  if (!status || status === 'ALL') return true;
  if (status === 'LATE_PRIMARY') {
    return (
      row.status === 'LATE' ||
      row.status === 'MISSING_CHECKOUT_AND_LATE' ||
      Number(row.late_minutes || 0) > 0
    );
  }
  if (status === 'MISSING_OR_NO_SCAN') {
    return ['NO_SCAN', 'MISSING_CHECKIN', 'MISSING_CHECKOUT', 'MISSING_CHECKOUT_AND_LATE'].includes(
      String(row.status || '')
    );
  }
  if (status === 'IN_PROGRESS_OR_PENDING') {
    return ['IN_PROGRESS', 'IN_PROGRESS_LATE', 'PENDING_MAPPING'].includes(
      String(row.status || '')
    );
  }
  return row.status === status;
}

function matchesAttendanceReviewFilter(row: any, reviewStatus: string): boolean {
  if (!reviewStatus || reviewStatus === 'ALL') return true;
  if (reviewStatus === 'VERIFIED') {
    return ['VERIFIED_APPROVED', 'REVIEWED', 'VERIFIED', 'APPROVED'].includes(
      String(row.review_status || '')
    );
  }
  if (reviewStatus === 'PENDING') {
    return ['PENDING', 'NEEDS_RE_REVIEW'].includes(String(row.review_status || ''));
  }
  if (reviewStatus === 'IN_PROGRESS') {
    return (
      row.review_status === 'IN_PROGRESS' ||
      ['IN_PROGRESS', 'IN_PROGRESS_LATE'].includes(String(row.status || ''))
    );
  }
  return row.review_status === reviewStatus;
}

function filterAttendanceList(
  st: DevMockEngineState,
  qs: URLSearchParams,
  opts: { ignoreStatus?: boolean; ignoreReviewStatus?: boolean } = {}
) {
  const dateFrom = qs.get('dateFrom') || '';
  const dateTo = qs.get('dateTo') || '';
  const department = qs.get('department') || '';
  const personnelType = qs.get('personnelType') || '';
  const status = opts.ignoreStatus ? '' : qs.get('status') || '';
  const reviewStatus = opts.ignoreReviewStatus ? '' : qs.get('reviewStatus') || '';
  const search = (qs.get('search') || '').trim().toLowerCase();
  const sortBy = qs.get('sortBy') || 'work_date';
  const sortDir = String(qs.get('sortDir') || 'DESC').toUpperCase() === 'ASC' ? 1 : -1;

  const filtered = st.attendanceItems.filter((row) => {
    if (dateFrom && row.work_date < dateFrom) return false;
    if (dateTo && row.work_date > dateTo) return false;
    if (department && row.department_name !== department && row.department_code !== department) return false;
    if (personnelType && row.personnel_type_code !== personnelType) return false;
    if (!matchesAttendanceStatusFilter(row, status)) return false;
    if (!matchesAttendanceReviewFilter(row, reviewStatus)) return false;
    if (search) {
      const hay = `${row.person_id} ${row.full_name} ${row.department_name} ${row.fingle_id || ''}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  if (sortBy) {
    filtered.sort((a, b) => {
      if (sortBy === 'late_minutes' || sortBy === 'early_checkout_minutes') {
        return (Number(a[sortBy] || 0) - Number(b[sortBy] || 0)) * sortDir;
      }
      const va = String(a[sortBy] ?? '');
      const vb = String(b[sortBy] ?? '');
      return va.localeCompare(vb, 'th') * sortDir;
    });
  }

  return filtered;
}

export async function handlePreviewApiRequest<T = any>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  assertMockEngineAllowed();
  const st = ensureSandboxState();
  const bkk = getCurrentBangkokDateParts();
  const [pathOnly, queryStr] = endpoint.split('?');
  const qs = new URLSearchParams(queryStr || '');
  const method = String(options.method || 'GET').toUpperCase();
  const body = options.body && typeof options.body === 'string' ? JSON.parse(options.body) : {};

  await new Promise((r) => setTimeout(r, 80));

  // ── AUTH, HEALTH & POLICY ──────────────────────────────────────────────────
  if (pathOnly === '/health') {
    return {
      status: 'OK',
      dataMode: 'DEMO',
      hospitalName: 'โรงพยาบาลสามชุก (Preview Sandbox)',
      hospitalProvince: 'จังหวัดสุพรรณบุรี',
      isProduction: false,
      previewModeAvailable: true,
    } as T;
  }

  if (pathOnly === '/auth/me') {
    return {
      user: buildPreviewAuthUser(activeRoleKey),
      dataMode: 'DEMO',
    } as T;
  }

  if (pathOnly === '/auth/logout' && method === 'POST') {
    exitPreviewSandbox();
    return { ok: true } as T;
  }

  if (pathOnly === '/auth/change-password' && method === 'POST') {
    appendMockAudit(st, 'USER_CHANGE_PASSWORD', 'USER', buildPreviewAuthUser(activeRoleKey).username);
    return { ok: true, message: 'จำลองเปลี่ยนรหัสผ่านสำเร็จ (Preview Sandbox)' } as T;
  }

  if (pathOnly === '/attendance/effective-date-policy' || pathOnly === '/effective-date-policy') {
    return {
      effectiveDate: st.meta.dateRangeStart,
      hidePreEffectiveData: true,
      excludePreEffectiveProcessing: true,
      effectiveDateThaiLabel: 'ช่วงข้อมูลจำลองย้อนหลัง 3 เดือน (Preview Sandbox)',
      initialFiscalYearBe: Number(bkk.currentYearMonth.slice(0, 4)) + 543,
    } as T;
  }

  if (pathOnly === '/jobs/active') {
    return { inProgress: false, activeJob: null, latestJob: null } as T;
  }

  if (pathOnly === '/notifications' || pathOnly === '/notifications/center') {
    return { items: st.notifications } as T;
  }

  if (pathOnly === '/notifications/read-all' && method === 'POST') {
    st.notifications.forEach((n: any) => {
      n.isRead = true;
      n.readAt = new Date().toISOString();
    });
    notifySandboxSubscribers();
    return { ok: true, updatedCount: st.notifications.length } as T;
  }

  if (/^\/notifications\/([^/]+)\/(read|acknowledge)$/.test(pathOnly) && method === 'POST') {
    const [, nid, act] = pathOnly.match(/^\/notifications\/([^/]+)\/(read|acknowledge)$/)!;
    const target = st.notifications.find((n: any) => String(n.id) === decodeURIComponent(nid));
    if (target) {
      target.isRead = true;
      target.readAt = new Date().toISOString();
      if (act === 'acknowledge') {
        target.acknowledgedAt = new Date().toISOString();
      }
    }
    notifySandboxSubscribers();
    return { ok: true, item: target || null } as T;
  }

  // ── PERSONAL ENDPOINTS (ALL ROLES) ─────────────────────────────────────────
  if (pathOnly === '/me/attendance') {
    const authUser = buildPreviewAuthUser(activeRoleKey);
    const pid = authUser.approvedPersonId || 'SAM-1001';
    const dateFrom = qs.get('dateFrom') || '';
    const dateTo = qs.get('dateTo') || '';
    const mine = st.attendanceItems.filter(
      (r) => r.person_id === pid && (!dateFrom || r.work_date >= dateFrom) && (!dateTo || r.work_date <= dateTo)
    );
    const summary = computeAttendanceSummary(mine);
    return {
      items: mine,
      summary: {
        totalShifts: summary.totalShifts,
        normalCount: summary.normalCount,
        lateCount: summary.lateOccurrences,
        lateMinutesTotal: summary.totalLateMinutes,
        missingCount: summary.noScanCount + summary.missingCheckinCount + summary.missingCheckoutCount,
      },
      availableShifts: st.shifts,
    } as T;
  }

  if (pathOnly === '/me/shifts') {
    const authUser = buildPreviewAuthUser(activeRoleKey);
    const pid = authUser.approvedPersonId || 'SAM-1001';
    const dateFrom = qs.get('dateFrom') || '';
    const dateTo = qs.get('dateTo') || '';
    return {
      items: st.shiftAssignments.filter(
        (sa) => sa.person_id === pid && (!dateFrom || sa.work_date >= dateFrom) && (!dateTo || sa.work_date <= dateTo)
      ),
    } as T;
  }

  if (pathOnly === '/me/raw-scans') {
    const authUser = buildPreviewAuthUser(activeRoleKey);
    const pid = authUser.approvedPersonId || 'SAM-1001';
    return {
      items: st.rawScans.filter((r) => r.matched_person_id === pid).slice(0, 100),
    } as T;
  }

  // ── DEPARTMENT SHIFT SUBMISSION (PORTAL + PREVIEW) ─────────────────────────
  if (pathOnly === '/shift-submissions/my-department/status') {
    requirePreviewRole(st, ['DEPT_SUBMITTER', 'RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const periodYm = qs.get('periodYm') || bkk.currentYearMonth;
    const authUser = buildPreviewAuthUser(activeRoleKey);
    const deptCode = authUser.departmentSubmitEligibility?.departmentCode || 'OPD01';
    const deptName = authUser.departmentSubmitEligibility?.departmentName || 'งานผู้ป่วยนอก (OPD)';
    const periodBatches = st.deptSubmissions.filter(
      (b) => b.periodYm === periodYm && b.departmentCode === deptCode
    );
    const activeSubmission =
      periodBatches.find((b) => b.status === 'SUBMITTED' || b.status === 'REVISION_SUBMITTED') || null;
    const latestDraft =
      periodBatches.find((b) => b.status === 'DRAFT_PROCESSED' || b.status === 'DRAFT_ISSUE') || null;
    return {
      periodYm,
      periodClosed: checkPeriodLocked(st, periodYm),
      department: {
        departmentCode: deptCode,
        departmentName: deptName,
      },
      activeSubmission,
      latestDraft,
      history: periodBatches,
    } as T;
  }

  if (pathOnly === '/shift-submissions/my-department/process' && method === 'POST') {
    requirePreviewRole(st, ['DEPT_SUBMITTER', 'RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const periodYm = body.periodYm || bkk.currentYearMonth;
    if (checkPeriodLocked(st, periodYm)) {
      throwPreviewError(409, 'PERIOD_CLOSED', `งวดบัญชี ${periodYm} ปิดรอบแล้ว ไม่สามารถอัปโหลดแก้ไขได้`);
    }
    const authUser = buildPreviewAuthUser(activeRoleKey);
    const deptCode = authUser.departmentSubmitEligibility?.departmentCode || 'OPD01';
    const deptName = authUser.departmentSubmitEligibility?.departmentName || 'งานผู้ป่วยนอก (OPD)';
    const batch = buildMockParsedBatch(st, {
      periodYm,
      filename: body.filename || 'department_shifts.xlsx',
      sizeBytes: body.fileSizeBytes,
      departmentCode: deptCode,
      departmentName: deptName,
    });
    st.deptSubmissions.unshift(batch);
    appendMockAudit(st, 'SHIFT_DRAFT_PROCESSED', 'SHIFT_SUBMISSION', String(batch.id));
    notifySandboxSubscribers();
    return {
      batch,
      items: batch.items,
      canSubmitToHr: batch.invalidRows === 0,
    } as T;
  }

  if (/^\/shift-submissions\/(\d+)\/result$/.test(pathOnly)) {
    const id = Number(pathOnly.match(/^\/shift-submissions\/(\d+)\/result$/)![1]);
    const found = st.deptSubmissions.find((b) => b.id === id) || st.deptSubmissions[0] || null;
    return {
      batch: found,
      items: found?.items || [],
      canSubmitToHr: found ? found.invalidRows === 0 && found.status.startsWith('DRAFT') : false,
    } as T;
  }

  if (pathOnly === '/shift-submissions/my-department/submit' && method === 'POST') {
    requirePreviewRole(st, ['DEPT_SUBMITTER', 'RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const draftId = Number(body.draftBatchId);
    const target = st.deptSubmissions.find((b) => b.id === draftId);
    if (!target) {
      throwPreviewError(404, 'BATCH_NOT_FOUND', 'ไม่พบชุดร่างตารางเวรที่ต้องการส่ง');
    }
    if (checkPeriodLocked(st, target.periodYm)) {
      throwPreviewError(409, 'PERIOD_CLOSED', `งวดบัญชี ${target.periodYm} ปิดรอบแล้ว`);
    }
    const hasPrev = st.deptSubmissions.some(
      (b) =>
        b.periodYm === target.periodYm &&
        b.departmentCode === target.departmentCode &&
        (b.status === 'SUBMITTED' || b.status === 'REVISION_SUBMITTED') &&
        b.id !== target.id
    );
    st.deptSubmissions.forEach((b) => {
      if (
        b.periodYm === target.periodYm &&
        b.departmentCode === target.departmentCode &&
        (b.status === 'SUBMITTED' || b.status === 'REVISION_SUBMITTED') &&
        b.id !== target.id
      ) {
        b.status = 'SUPERSEDED';
      }
    });
    target.status = hasPrev ? 'REVISION_SUBMITTED' : 'SUBMITTED';
    target.processingStatus = target.invalidRows > 0 ? 'ISSUE_FOUND' : 'HR_PROCESSED';
    target.submittedAt = new Date().toISOString();
    appendMockAudit(st, 'SHIFT_SUBMITTED_TO_HR', 'SHIFT_SUBMISSION', String(target.id), 'SUCCESS', {
      departmentCode: target.departmentCode,
      revisionNo: target.revisionNo,
    });
    notifySandboxSubscribers();
    return {
      batch: target,
      message: `ส่งข้อมูลตารางเวรหน่วยงาน "${target.departmentName}" สำเร็จ (ข้อมูลจำลอง Preview Sandbox — สะท้อนผลใน HR Workspace ทันที)`,
    } as T;
  }

  // ── HR SHIFT SUBMISSIONS TRACKING (HR WORKSPACE TAB 02) ──────────────────
  if (pathOnly === '/shift-submissions/hr/overview') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const periodYm = qs.get('periodYm') || bkk.currentYearMonth;
    const departments = buildDepartmentOverviewRows(st, periodYm);
    const submittedCount = departments.filter((d) => d.submissionStatus !== 'NOT_SUBMITTED').length;
    const notSubmittedCount = departments.length - submittedCount;
    const readyCount = departments.filter((d) => d.processingStatus === 'HR_PROCESSED').length;
    const issueCount = departments.filter((d) => d.processingStatus === 'ISSUE_FOUND').length;
    const confirmedCount = departments.filter((d) => d.processingStatus === 'CONFIRMED').length;

    const latestImpactSummary = departments.reduce(
      (acc, d) => {
        if (d.activeBatch) {
          acc.newShiftsCount += Number(d.activeBatch.newShiftsCount || 0);
          acc.replacedShiftsCount += Number(d.activeBatch.replacedShiftsCount || 0);
          acc.unchangedCount += Number(d.activeBatch.unchangedCount || 0);
          acc.protectedCount += Number(d.activeBatch.protectedCount || 0);
          acc.issueCount += Number(d.activeBatch.invalidRows || 0);
        }
        return acc;
      },
      { newShiftsCount: 0, replacedShiftsCount: 0, unchangedCount: 0, protectedCount: 0, issueCount: 0 }
    );

    return {
      periodYm,
      periodClosed: checkPeriodLocked(st, periodYm),
      summary: {
        departmentsTotal: departments.length,
        submittedCount,
        notSubmittedCount,
        readyCount,
        issueCount,
        pendingHrCount: Math.max(0, submittedCount - confirmedCount),
        confirmedCount,
      },
      latestBatchRunId: st.hrBatchRunId,
      latestImpactSummary,
      departments,
    } as T;
  }

  if (/^\/shift-submissions\/hr\/departments\/([^/]+)\/detail$/.test(pathOnly)) {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const code = decodeURIComponent(pathOnly.match(/^\/shift-submissions\/hr\/departments\/([^/]+)\/detail$/)![1]);
    const periodYm = qs.get('periodYm') || bkk.currentYearMonth;
    const dept = MOCK_DEPARTMENTS.find((d) => d.code === code) || { code, name: code, headcount: 0 };
    const personnelCount = st.personnel.filter((p) => p.department_code === code).length || dept.headcount;
    const batch =
      st.deptSubmissions.find(
        (b) => b.periodYm === periodYm && b.departmentCode === code && (b.status === 'SUBMITTED' || b.status === 'REVISION_SUBMITTED')
      ) ||
      st.deptSubmissions.find((b) => b.departmentCode === code) ||
      null;
    return {
      department: { departmentCode: dept.code, departmentName: dept.name, personnelCount },
      activeBatch: batch,
      items: batch?.items || [],
    } as T;
  }

  if (pathOnly === '/shift-submissions/hr/history') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return { confirmRuns: st.hrConfirmRuns } as T;
  }

  if (pathOnly === '/shift-submissions/hr/batch-process' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const periodYm = body.periodYm || bkk.currentYearMonth;
    st.deptSubmissions.forEach((b) => {
      if (b.periodYm === periodYm && (b.status === 'SUBMITTED' || b.status === 'REVISION_SUBMITTED')) {
        if (b.processingStatus !== 'CONFIRMED') {
          b.processingStatus = b.invalidRows > 0 ? 'ISSUE_FOUND' : 'HR_PROCESSED';
          b.processedAt = new Date().toISOString();
        }
      }
    });
    st.hrBatchRunId = nextBatchRunId++;
    const depts = buildDepartmentOverviewRows(st, periodYm);
    const readyCount = depts.filter((d) => d.processingStatus === 'HR_PROCESSED').length;
    const issueCount = depts.filter((d) => d.processingStatus === 'ISSUE_FOUND').length;
    const notSubmittedCount = depts.filter((d) => d.submissionStatus === 'NOT_SUBMITTED').length;
    const confirmedCount = depts.filter((d) => d.processingStatus === 'CONFIRMED').length;

    const impactSummary = depts.reduce(
      (acc, d) => {
        if (d.activeBatch) {
          acc.newShiftsCount += Number(d.activeBatch.newShiftsCount || 0);
          acc.replacedShiftsCount += Number(d.activeBatch.replacedShiftsCount || 0);
          acc.unchangedCount += Number(d.activeBatch.unchangedCount || 0);
          acc.protectedCount += Number(d.activeBatch.protectedCount || 0);
        }
        return acc;
      },
      { newShiftsCount: 0, replacedShiftsCount: 0, unchangedCount: 0, protectedCount: 0 }
    );

    appendMockAudit(st, 'HR_BATCH_PROCESS_SHIFTS', 'SHIFT_SUBMISSION', periodYm);
    notifySandboxSubscribers();
    return {
      batchRunId: st.hrBatchRunId,
      summary: { readyCount, issueCount, notSubmittedCount, confirmedCount },
      impactSummary,
      message: 'ประมวลผลชุดข้อมูลตารางเวรสำเร็จ (ข้อมูลจำลอง Preview Sandbox)',
    } as T;
  }

  if (pathOnly === '/shift-submissions/hr/confirm' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const periodYm = body.periodYm || bkk.currentYearMonth;
    if (checkPeriodLocked(st, periodYm)) {
      throwPreviewError(409, 'PERIOD_CLOSED', `งวดบัญชี ${periodYm} ปิดรอบแล้ว ไม่สามารถยืนยันตารางเวรได้`);
    }
    const targetCodes = Array.isArray(body.departmentCodes) ? new Set(body.departmentCodes) : null;
    const nowIso = new Date().toISOString();
    let newShiftsCount = 0;
    let replacedShiftsCount = 0;
    let unchangedCount = 0;
    let protectedCount = 0;
    const confirmedDepartments: string[] = [];

    const personnelMap = new Map(st.personnel.map((p) => [p.person_id, p]));
    const shiftMap = new Map(st.shifts.map((s) => [s.shift_code, s]));

    st.deptSubmissions.forEach((b) => {
      if (b.periodYm !== periodYm) return;
      if (b.status !== 'SUBMITTED' && b.status !== 'REVISION_SUBMITTED') return;
      if (targetCodes && !targetCodes.has(b.departmentCode)) return;
      if (b.processingStatus === 'HR_PROCESSED') {
        b.processingStatus = 'CONFIRMED';
        b.confirmedAt = nowIso;
        b.confirmedBy = buildPreviewAuthUser(activeRoleKey).username;
        confirmedDepartments.push(b.departmentName);
        newShiftsCount += b.newShiftsCount;
        replacedShiftsCount += b.replacedShiftsCount;
        unchangedCount += b.unchangedCount;
        protectedCount += b.protectedCount;

        // Reflect confirmed shifts into st.shiftAssignments relationally
        for (const it of b.items) {
          if (!it.valid) continue;
          const p = personnelMap.get(it.personId);
          const sh = shiftMap.get(it.shiftCode);
          if (!p || !sh) continue;
          const existingIdx = st.shiftAssignments.findIndex(
            (sa) => sa.person_id === p.person_id && sa.work_date === it.workDate
          );
          const newRec = {
            id: existingIdx >= 0 ? st.shiftAssignments[existingIdx].id : (st.shiftAssignments[0]?.id ?? 0) + st.shiftAssignments.length + 1,
            person_id: p.person_id,
            full_name: p.full_name,
            department_code: p.department_code,
            department_name: p.department_name,
            work_group_name: p.work_group_name,
            personnel_type_code: p.personnel_type_code,
            personnel_type_name: p.personnel_type_name,
            work_date: it.workDate,
            shift_id: sh.id,
            shift_code: sh.shift_code,
            shift_name: sh.shift_name,
            start_time: sh.start_time,
            end_time: sh.end_time,
            is_cross_midnight: sh.is_cross_midnight,
            color_hex: sh.color_hex,
            status: 'ASSIGNED',
          };
          if (existingIdx >= 0) st.shiftAssignments[existingIdx] = newRec;
          else st.shiftAssignments.push(newRec);
        }
      }
    });

    const depts = buildDepartmentOverviewRows(st, periodYm);
    const skippedNotSubmittedCount = depts.filter((d) => d.submissionStatus === 'NOT_SUBMITTED').length;
    const skippedIssueCount = depts.filter((d) => d.processingStatus === 'ISSUE_FOUND').length;

    const run = {
      id: Date.now(),
      periodYm,
      actionType: skippedNotSubmittedCount + skippedIssueCount > 0 ? 'CONFIRM_PARTIAL' : 'CONFIRM_ALL',
      status: 'COMPLETED',
      departmentsTotal: depts.length,
      departmentsReady: depts.filter((d) => d.processingStatus === 'HR_PROCESSED').length,
      departmentsNotSubmitted: skippedNotSubmittedCount,
      departmentsIssue: skippedIssueCount,
      departmentsConfirmed: confirmedDepartments.length,
      newShiftsCount,
      replacedShiftsCount,
      unchangedCount,
      protectedCount,
      issueCount: skippedIssueCount,
      triggeredBy: buildPreviewAuthUser(activeRoleKey).username,
      confirmedAt: nowIso,
      createdAt: nowIso,
      summary: { confirmedDepartments },
    };
    st.hrConfirmRuns.unshift(run);
    appendMockAudit(st, 'HR_CONFIRM_SHIFT_SUBMISSIONS', 'SHIFT_SUBMISSION', periodYm, 'SUCCESS', {
      confirmedDepartmentsCount: confirmedDepartments.length,
    });
    notifySandboxSubscribers();

    return {
      summary: {
        confirmedDepartmentsCount: confirmedDepartments.length,
        newShiftsCount,
        replacedShiftsCount,
        unchangedCount,
        skippedNotSubmittedCount,
        skippedIssueCount,
      },
      message: `ยืนยันนำเข้าตารางเวร ${confirmedDepartments.length} หน่วยงานเรียบร้อย (ข้อมูลจำลอง Preview Sandbox)`,
    } as T;
  }

  // ── DASHBOARD SUMMARY ──────────────────────────────────────────────────────
  if (pathOnly === '/dashboard/summary') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const filtered = filterAttendanceList(st, qs);
    const kpis = computeAttendanceSummary(filtered);

    const deptMap = new Map<string, any>();
    for (const r of filtered) {
      const cur = deptMap.get(r.department_name) || {
        departmentName: r.department_name,
        totalShifts: 0,
        latePeopleSet: new Set<string>(),
        lateOccurrences: 0,
        totalLateMinutes: 0,
        noScanCount: 0,
      };
      cur.totalShifts++;
      if (r.status === 'LATE' || Number(r.late_minutes || 0) > 0) {
        cur.latePeopleSet.add(r.person_id);
        cur.lateOccurrences++;
        cur.totalLateMinutes += Number(r.late_minutes || 0);
      }
      if (r.status === 'NO_SCAN') cur.noScanCount++;
      deptMap.set(r.department_name, cur);
    }

    const departmentBreakdown = Array.from(deptMap.values()).map((d) => ({
      departmentName: d.departmentName,
      totalShifts: d.totalShifts,
      latePeople: d.latePeopleSet.size,
      lateOccurrences: d.lateOccurrences,
      totalLateMinutes: d.totalLateMinutes,
      noScanCount: d.noScanCount,
    }));

    const personMap = new Map<string, any>();
    for (const r of filtered) {
      const cur = personMap.get(r.person_id) || {
        personId: r.person_id,
        fullName: r.full_name,
        departmentName: r.department_name,
        totalShifts: 0,
        lateOccurrences: 0,
        totalLateMinutes: 0,
        noScanCount: 0,
        missingCheckoutCount: 0,
      };
      cur.totalShifts++;
      if (r.status === 'LATE' || Number(r.late_minutes || 0) > 0) {
        cur.lateOccurrences++;
        cur.totalLateMinutes += Number(r.late_minutes || 0);
      }
      if (r.status === 'NO_SCAN') cur.noScanCount++;
      if (r.status === 'MISSING_CHECKOUT') cur.missingCheckoutCount++;
      personMap.set(r.person_id, cur);
    }

    const activePersonnelTotal = st.personnel.filter((p) => Number(p.is_active ?? 1) === 1).length;
    const todayScheduled = st.shiftAssignments.filter(
      (sa) => sa.work_date === bkk.todayYmd && sa.shift_code !== 'O'
    ).length;
    const todayAtt = st.attendanceItems.filter((a) => a.work_date === bkk.todayYmd);
    const todayCompleted = todayAtt.filter((a) => a.status === 'NORMAL').length;

    return {
      kpi: kpis,
      kpis,
      activePersonnelTotal,
      dataMode: 'DEMO',
      todaySummary: {
        workDate: bkk.todayYmd,
        scheduled: todayScheduled || todayAtt.length,
        completed: todayCompleted,
        inProgress: 0,
        lateInProgress: 0,
      },
      departmentBreakdown,
      ranking: Array.from(personMap.values()).slice(0, 100),
      scannerTelemetry: {
        onlineDevices: st.scanners.filter((s) => s.is_enabled === 1).length,
        activeDevices: st.scanners.filter((s) => s.is_enabled === 1).length,
        totalDevices: st.scanners.length,
        lastSuccessTimestamp: st.syncRuns[0]?.completed_at || new Date().toISOString(),
      },
      availableDepartments: MOCK_DEPARTMENTS.map((d) => d.name),
      availablePersonnelTypes: MOCK_PERSONNEL_TYPES.map((p) => ({ code: p.code, name: p.name })),
      isEmptyPeriod: filtered.length === 0,
    } as T;
  }

  // ── HR TAB 01 — PERSONNEL & MAPPING ────────────────────────────────────────
  if (pathOnly === '/personnel') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const search = (qs.get('search') || '').trim().toLowerCase();
    const mappingStatus = qs.get('mappingStatus') || '';
    const department = qs.get('department') || '';

    const items = st.personnel.filter((p) => {
      if (mappingStatus && p.mapping_status !== mappingStatus) return false;
      if (department && p.department_name !== department && p.department_code !== department) return false;
      if (search) {
        const hay = `${p.person_id} ${p.full_name} ${p.fingle_id || ''} ${p.department_name}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    return {
      items,
      totalCount: items.length,
      syncLogs: st.hosofficeSyncLogs,
    } as T;
  }

  if (pathOnly === '/personnel/mapping-issues' || pathOnly === '/personnel/issues') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const issues = st.personnel.filter((p) => p.mapping_status !== 'VALID');
    return {
      personnelIssues: issues,
      mappingHistory: st.mappingHistory,
      unmatchedRawSummary: {
        totalCount: st.rawScans.filter((r) => r.mapping_state === 'UNMATCHED').length,
      },
    } as T;
  }

  if (pathOnly === '/personnel/sync' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const conflicts = st.personnel.filter((p) => p.mapping_status !== 'VALID').length;
    const newLog = {
      id: (st.hosofficeSyncLogs[0]?.id ?? 0) + 1,
      started_at: new Date().toISOString(),
      status: 'SUCCESS',
      records_fetched: st.personnel.length,
      records_upserted: st.personnel.length,
      mapping_conflicts: conflicts,
      error_code: null,
      error_message: null,
      triggered_by: `${buildPreviewAuthUser(activeRoleKey).username} (Preview Sandbox)`,
    };
    st.hosofficeSyncLogs.unshift(newLog);
    appendMockAudit(st, 'HOSOFFICE_PERSONNEL_SYNC', 'PERSONNEL', String(newLog.id));
    notifySandboxSubscribers();
    return {
      ok: true,
      recordsFetched: st.personnel.length,
      recordsUpserted: st.personnel.length,
      mappingConflictsFound: conflicts,
      deactivatedCount: 0,
      reactivatedCount: 0,
      unverifiedMissingCount: 0,
      autoMappingResolution: { newlyMatched: 0 },
      message: 'จำลองซิงก์บุคลากรจาก HOSOffice สำเร็จ (ข้อมูลจำลอง Preview Sandbox — ไม่เชื่อมต่อฐานข้อมูล HOSOffice จริง)',
    } as T;
  }

  if (pathOnly === '/personnel/mappings/resolve-unmatched' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const unmatched = st.rawScans.filter((r) => r.mapping_state === 'UNMATCHED').length;
    appendMockAudit(st, 'RESOLVE_UNMATCHED_SCANS', 'PERSONNEL', 'batch');
    return {
      newlyMatched: 0,
      stillUnmatched: unmatched,
      conflicts: st.personnel.filter((p) => p.mapping_status === 'DUPLICATE_FINGLE_ID').length,
      reprocess: { processedCount: st.attendanceItems.length },
      message: 'จำลองตรวจสอบสแกนค้างเสร็จสิ้น (Preview Sandbox)',
    } as T;
  }

  if (/^\/personnel\/mappings\/([^/]+)\/retroactive-preview$/.test(pathOnly) && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const id = decodeURIComponent(
      pathOnly.match(/^\/personnel\/mappings\/([^/]+)\/retroactive-preview$/)![1]
    );
    const unmatchedCount = st.rawScans.filter((r) => r.mapping_state === 'UNMATCHED').length;
    return {
      mappingId: id,
      proposedEffectiveFrom: body.proposedEffectiveFrom || st.meta.dateRangeStart,
      proposedEffectiveTo: body.proposedEffectiveTo || null,
      willBecomeMatchedCount: Math.min(3, unmatchedCount),
      alreadyMatchedCount: 12,
      blockedByConflictCount: 0,
      outOfRangeRemainingUnmatchedCount: Math.max(0, unmatchedCount - 3),
      conflicts: [],
      canApprove: true,
    } as T;
  }

  if (/^\/personnel\/mappings\/([^/]+)\/retroactive-approve$/.test(pathOnly) && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const id = decodeURIComponent(
      pathOnly.match(/^\/personnel\/mappings\/([^/]+)\/retroactive-approve$/)![1]
    );
    const person = st.personnel.find((p) => String(p.id) === id || p.person_id === id);
    if (person) {
      person.retroactive_adjusted_by = buildPreviewAuthUser(activeRoleKey).username;
      person.retroactive_reason = body.reason || 'ปรับวันที่มีผลย้อนหลังใน Preview Sandbox';
    }
    appendMockAudit(st, 'MAPPING_RETROACTIVE_APPROVE', 'PERSONNEL', id);
    notifySandboxSubscribers();
    return {
      ok: true,
      mappingResolution: { newlyMatched: 2 },
      reprocess: { processedCount: body.reprocessAttendance ? 4 : 0 },
    } as T;
  }

  if (pathOnly === '/personnel/go-live/status') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    return {
      goLiveModeEnabled: true,
      goLiveCompletedAt: null,
      earliestUnmatchedDate: st.meta.dateRangeStart,
      unmatchedRawScansCount: st.rawScans.filter((r) => r.mapping_state === 'UNMATCHED').length,
      mappingsCount: st.personnel.filter((p) => p.fingle_id).length,
    } as T;
  }

  if (pathOnly === '/personnel/go-live/preview' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const unmatched = st.rawScans.filter((r) => r.mapping_state === 'UNMATCHED').length;
    return {
      canExecute: true,
      proposedEffectiveFrom: body.proposedEffectiveFrom || st.meta.dateRangeStart,
      eligibleMappingsCount: st.personnel.filter((p) => p.fingle_id).length,
      willMatchRawScansCount: unmatched,
      conflictCount: 0,
      conflicts: [],
    } as T;
  }

  if (pathOnly === '/personnel/go-live/execute' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    appendMockAudit(st, 'GO_LIVE_EXECUTE', 'PERSONNEL', String(body.proposedEffectiveFrom || ''));
    notifySandboxSubscribers();
    return {
      ok: true,
      updatedMappingsCount: st.personnel.filter((p) => p.fingle_id).length,
      mappingResolution: { newlyMatched: 2 },
      reprocess: { processedCount: 12 },
    } as T;
  }

  if (pathOnly === '/personnel/go-live/complete' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    appendMockAudit(st, 'GO_LIVE_COMPLETE', 'PERSONNEL', 'COMPLETED');
    return { ok: true, completedAt: new Date().toISOString() } as T;
  }

  // ── HR TAB 02 — SHIFTS, ROSTER MATRIX, HOLIDAYS & RULES ────────────────────
  if (pathOnly === '/shifts') {
    return {
      items: st.shifts,
      personnelTypeRules: st.personnelTypeRules,
    } as T;
  }

  if (pathOnly === '/shifts' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const created = {
      id: st.shifts.length + 1,
      shift_code: String(body.shiftCode || 'NEW').toUpperCase(),
      shift_name: String(body.shiftName || 'กะใหม่ (Sandbox)'),
      shift_category: body.shiftCategory || 'SHIFT',
      start_time: body.startTime || '08:30:00',
      end_time: body.endTime || '16:30:00',
      grace_minutes: Number(body.graceMinutes ?? 15),
      cutoff_time: body.cutoffTime || '23:59:00',
      is_overnight: body.isCrossMidnight ? 1 : 0,
      is_cross_midnight: body.isCrossMidnight ? 1 : 0,
      color_hex: body.colorHex || '#6D28D9',
      is_active: 1,
    };
    st.shifts.push(created);
    notifySandboxSubscribers();
    return { item: created, message: 'สร้างกะทำงานสำเร็จ (Preview Sandbox)' } as T;
  }

  if (/^\/shifts\/(\d+)$/.test(pathOnly) && method === 'PUT') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const id = Number(pathOnly.match(/^\/shifts\/(\d+)$/)![1]);
    const target = st.shifts.find((s) => s.id === id);
    if (target) {
      Object.assign(target, {
        shift_name: body.shiftName ?? target.shift_name,
        start_time: body.startTime ?? target.start_time,
        end_time: body.endTime ?? target.end_time,
        color_hex: body.colorHex ?? target.color_hex,
      });
    }
    notifySandboxSubscribers();
    return { item: target, message: 'อัปเดตกะทำงานสำเร็จ (Preview Sandbox)' } as T;
  }

  if (/^\/shifts\/(\d+)$/.test(pathOnly) && method === 'DELETE') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const id = Number(pathOnly.match(/^\/shifts\/(\d+)$/)![1]);
    st.shifts = st.shifts.filter((s) => s.id !== id);
    appendMockAudit(st, 'SHIFT_DELETE', 'SHIFT', String(id));
    notifySandboxSubscribers();
    return { ok: true, message: 'ลบแม่แบบกะสำเร็จ (Preview Sandbox)' } as T;
  }

  if (pathOnly === '/shifts/work-policies' && method === 'GET') {
    const fixedCount = st.personnel.filter((p) => p.personnel_type_code === 'PERM').length;
    const shiftCount = Math.max(0, st.personnel.length - fixedCount);
    return {
      items: [],
      history: [],
      legacyCandidates: MOCK_PERSONNEL_TYPES.map((pt) => ({
        personnelTypeCode: pt.code,
        personnelTypeName: pt.name,
        totalPersonnel: st.personnel.filter((p) => p.personnel_type_code === pt.code).length,
        uncoveredPersonnel: 0,
        legacyDefaultShiftId: st.shifts[0]?.id ?? null,
        legacyDefaultWorkdays: '1,2,3,4,5',
      })),
      coverageSummary: {
        totalActivePersonnel: st.personnel.length,
        FIXED: fixedCount,
        SHIFT: shiftCount,
        LEGACY_RULE_FALLBACK: 0,
        LEGACY_UNCONFIRMED: 0,
        UNCONFIGURED: 0,
      },
      effectivePolicies: {},
    } as T;
  }

  if (pathOnly === '/shifts/work-policies/preview' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return {
      canProceed: true,
      previewDigest: `preview-policy-${Date.now()}`,
      affectedPersonnelCount: body.scopeLevel === 'HOSPITAL' ? st.personnel.length : 12,
      conflicts: [],
      warnings: [],
    } as T;
  }

  if (pathOnly === '/shifts/work-policies' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    appendMockAudit(st, 'WORK_POLICY_CREATE', 'WORK_POLICY', String(body.scopeLevel || 'DEPARTMENT'));
    return { ok: true, id: Date.now(), message: 'บันทึกนโยบายรูปแบบการทำงานสำเร็จ (Preview Sandbox)' } as T;
  }

  if (/^\/shifts\/work-policies\/(\d+)$/.test(pathOnly) && method === 'PUT') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return { ok: true, message: 'อัปเดตนโยบายสำเร็จ (Preview Sandbox)' } as T;
  }

  if (/^\/shifts\/work-policies\/(\d+)\/deactivate$/.test(pathOnly) && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return { ok: true, message: 'ปิดการใช้งานนโยบายสำเร็จ (Preview Sandbox)' } as T;
  }

  if (pathOnly === '/shifts/work-policies/revert-to-parent' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return { ok: true, message: 'คืนค่าสืบทอดนโยบายระดับแม่สำเร็จ (Preview Sandbox)' } as T;
  }

  if (pathOnly === '/shifts/work-policies/legacy-transition/preview' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return { canProceed: true, items: body.items || [], estimatedCreatedCount: (body.items || []).length } as T;
  }

  if (pathOnly === '/shifts/work-policies/legacy-transition/confirm' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return { ok: true, createdCount: Array.isArray(body.items) ? body.items.length : 0 } as T;
  }

  if (pathOnly === '/personnel-type-rules') {
    return { items: st.personnelTypeRules } as T;
  }

  if (pathOnly === '/personnel-type-rules' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return { ok: true, message: 'บันทึกกติกาประเภทบุคลากรสำเร็จ (Preview Sandbox)' } as T;
  }

  if (/^\/personnel-type-rules\/(\d+)$/.test(pathOnly) && method === 'PUT') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const id = Number(pathOnly.match(/^\/personnel-type-rules\/(\d+)$/)![1]);
    const rule = st.personnelTypeRules.find((r) => r.id === id);
    if (rule) Object.assign(rule, body);
    notifySandboxSubscribers();
    return { item: rule, message: 'อัปเดตกติกาประเภทบุคลากรสำเร็จ (Preview Sandbox)' } as T;
  }

  if (/^\/personnel-type-rules\/\d+\/toggle$/.test(pathOnly) && method === 'PATCH') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const id = Number(pathOnly.match(/^\/personnel-type-rules\/(\d+)\/toggle$/)![1]);
    const rule = st.personnelTypeRules.find((r) => r.id === id);
    if (rule) rule.is_enabled = rule.is_enabled ? 0 : 1;
    notifySandboxSubscribers();
    return { item: rule } as T;
  }

  if (pathOnly === '/shift-assignments') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN', 'DEPT_SUBMITTER'], pathOnly);
    const dateFrom = qs.get('dateFrom') || '';
    const dateTo = qs.get('dateTo') || '';
    const department = qs.get('department') || '';
    const personnelType = qs.get('personnelType') || '';
    const shiftId = qs.get('shiftId') || '';
    const search = (qs.get('search') || '').trim().toLowerCase();

    const filtered = st.shiftAssignments.filter((sa) => {
      if (dateFrom && sa.work_date < dateFrom) return false;
      if (dateTo && sa.work_date > dateTo) return false;
      if (department && department !== 'ALL' && sa.department_name !== department && sa.department_code !== department) return false;
      if (personnelType && personnelType !== 'ALL' && sa.personnel_type_code !== personnelType) return false;
      if (shiftId && shiftId !== 'ALL' && String(sa.shift_id) !== shiftId) return false;
      if (search) {
        const hay = `${sa.person_id} ${sa.full_name} ${sa.department_name}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const closedPeriods = Object.entries(st.periodStates)
      .filter(([, v]) => v.status === 'CLOSED')
      .map(([ym]) => ym);

    return {
      items: filtered,
      dailyOverrides: [],
      publicHolidays: st.holidays.map((h) => ({ holiday_date: h.holiday_date, holiday_name: h.holiday_name })),
      hospitalHolidays: st.holidays,
      workSchedulePolicies: [],
      effectivePolicies: {},
      closedPeriods,
      summary: {
        totalAssignments: filtered.length,
        uniquePersonnel: new Set(filtered.map((f) => f.person_id)).size,
        autoShiftsCount: 0,
        manualShiftsCount: filtered.length,
        totalEffectiveShiftsCount: filtered.length,
        waitingSchedulePersonDays: 0,
        waitingPolicyPersonDays: 0,
        unconfiguredPersonDays: 0,
        fixedPersonnelCount: st.personnel.filter((p) => p.personnel_type_code === 'PERM').length,
        shiftPersonnelCount: st.personnel.filter((p) => p.personnel_type_code !== 'PERM').length,
        legacyUnconfirmedCount: 0,
        unconfiguredPersonnelCount: 0,
      },
      personnelTypeRules: st.personnelTypeRules,
      cancellationLogs: [],
    } as T;
  }

  if (pathOnly === '/shift-assignments/daily-cell') {
    const personId = qs.get('personId') || 'SAM-1001';
    const workDate = qs.get('workDate') || bkk.todayYmd;
    const person = st.personnel.find((p) => p.person_id === personId) || st.personnel[0];
    const currentShifts = st.shiftAssignments.filter(
      (sa) => sa.person_id === person.person_id && sa.work_date === workDate
    );
    return {
      person,
      workDate,
      effectiveState: currentShifts.length > 0 ? 'ASSIGNED' : 'UNASSIGNED',
      isPeriodClosed: checkPeriodLocked(st, workDate),
      effectiveShifts: currentShifts.map((sa) => ({
        id: sa.shift_id,
        shiftId: sa.shift_id,
        shiftCode: sa.shift_code,
        shiftName: sa.shift_name,
        startTime: sa.start_time,
        endTime: sa.end_time,
        source: 'ASSIGNMENT',
      })),
      availableTemplates: st.shifts.map((s) => ({
        id: s.id,
        shiftCode: s.shift_code,
        shiftName: s.shift_name,
        shiftCategory: s.shift_category,
        startTime: s.start_time,
        endTime: s.end_time,
        graceMinutes: s.grace_minutes,
        cutoffTime: s.cutoff_time,
        isCrossMidnight: Boolean(s.is_cross_midnight),
      })),
      selectedTemplateIds: currentShifts.map((s) => s.shift_id),
      dailyOverride: null,
      clearedAll: false,
      defaultRule: null,
      carryoverFromPrevDay: [],
      nextDayShifts: [],
      specialExistingAssignments: [],
    } as T;
  }

  if (pathOnly === '/shift-assignments/daily-cell-sync-preview' && method === 'POST') {
    const workDate = body.workDate || bkk.todayYmd;
    if (checkPeriodLocked(st, workDate)) {
      return { canProceed: false, reasonThai: `งวด ${workDate.slice(0, 7)} ปิดรอบบัญชีแล้ว`, conflicts: [] } as T;
    }
    const reqIds: number[] = Array.isArray(body.shiftIds) ? body.shiftIds.map(Number) : [];
    const resultingShifts = st.shifts.filter((s) => reqIds.includes(s.id)).map((s) => ({
      id: s.id,
      shiftCode: s.shift_code,
      shiftName: s.shift_name,
    }));
    return {
      canProceed: true,
      existingEffectiveShifts: [],
      resultingShifts,
      shiftsToAdd: resultingShifts,
      shiftsToRemove: [],
      shiftsToKeep: [],
      conflicts: [],
    } as T;
  }

  if (pathOnly === '/shift-assignments/daily-cell-sync' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const personId = String(body.personId || 'SAM-1001');
    const workDate = String(body.workDate || bkk.todayYmd);
    if (checkPeriodLocked(st, workDate)) {
      throwPreviewError(409, 'PERIOD_CLOSED', `งวดบัญชี ${workDate.slice(0, 7)} ปิดรอบแล้ว (Locked Period)`);
    }
    const person = st.personnel.find((p) => p.person_id === personId);
    const reqIds: number[] = Array.isArray(body.shiftIds) ? body.shiftIds.map(Number) : [];
    st.shiftAssignments = st.shiftAssignments.filter(
      (sa) => !(sa.person_id === personId && sa.work_date === workDate)
    );
    if (person) {
      for (const sid of reqIds) {
        const sh = st.shifts.find((s) => s.id === sid);
        if (!sh) continue;
        st.shiftAssignments.push({
          id: st.shiftAssignments.length + 10000,
          person_id: person.person_id,
          full_name: person.full_name,
          department_code: person.department_code,
          department_name: person.department_name,
          work_group_name: person.work_group_name,
          personnel_type_code: person.personnel_type_code,
          personnel_type_name: person.personnel_type_name,
          work_date: workDate,
          shift_id: sh.id,
          shift_code: sh.shift_code,
          shift_name: sh.shift_name,
          start_time: sh.start_time,
          end_time: sh.end_time,
          is_cross_midnight: sh.is_cross_midnight,
          color_hex: sh.color_hex,
          status: 'ASSIGNED',
        });
      }
    }
    appendMockAudit(st, 'UPDATE_DAILY_SHIFT', 'SHIFT_ASSIGNMENT', `${personId}:${workDate}`);
    notifySandboxSubscribers();
    return { message: 'บันทึกการปรับเปลี่ยนกะรายวันสำเร็จ (ข้อมูลจำลอง Preview Sandbox)' } as T;
  }

  if (pathOnly === '/shift-assignments/bulk-preview' && method === 'POST') {
    const personIds: string[] = Array.isArray(body.personIds) ? body.personIds : [];
    const dates: string[] = Array.isArray(body.dates) ? body.dates : [];
    const sh = st.shifts.find((s) => s.id === Number(body.shiftId)) || st.shifts[0];
    const items: any[] = [];
    for (const pid of personIds) {
      const p = st.personnel.find((x) => x.person_id === pid);
      for (const d of dates) {
        items.push({
          personId: pid,
          fullName: p?.full_name || pid,
          workDate: d,
          shiftCode: sh.shift_code,
          shiftName: sh.shift_name,
          startTime: sh.start_time,
          endTime: sh.end_time,
          status: checkPeriodLocked(st, d) ? 'CONFLICT' : 'READY',
        });
      }
    }
    return {
      summary: {
        totalRequested: items.length,
        readyCount: items.filter((i) => i.status === 'READY').length,
        duplicateCount: 0,
        overlapCount: 0,
        replaceAffectedCells: 0,
        clearAffectedCells: 0,
        notAssignedCount: 0,
        conflictCount: items.filter((i) => i.status !== 'READY').length,
      },
      shiftSnapshots: [sh],
      shiftSnapshot: sh,
      items,
    } as T;
  }

  if (pathOnly === '/shift-assignments/bulk' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const personIds: string[] = Array.isArray(body.personIds) ? body.personIds : [];
    const dates: string[] = Array.isArray(body.dates) ? body.dates : [];
    const sh = st.shifts.find((s) => s.id === Number(body.shiftId)) || st.shifts[0];
    let insertedCount = 0;
    let skippedConflictCount = 0;
    for (const pid of personIds) {
      const p = st.personnel.find((x) => x.person_id === pid);
      if (!p) continue;
      for (const d of dates) {
        if (checkPeriodLocked(st, d)) {
          skippedConflictCount++;
          continue;
        }
        st.shiftAssignments = st.shiftAssignments.filter(
          (sa) => !(sa.person_id === pid && sa.work_date === d)
        );
        st.shiftAssignments.push({
          id: st.shiftAssignments.length + 20000,
          person_id: p.person_id,
          full_name: p.full_name,
          department_code: p.department_code,
          department_name: p.department_name,
          work_group_name: p.work_group_name,
          personnel_type_code: p.personnel_type_code,
          personnel_type_name: p.personnel_type_name,
          work_date: d,
          shift_id: sh.id,
          shift_code: sh.shift_code,
          shift_name: sh.shift_name,
          start_time: sh.start_time,
          end_time: sh.end_time,
          is_cross_midnight: sh.is_cross_midnight,
          color_hex: sh.color_hex,
          status: 'ASSIGNED',
        });
        insertedCount++;
      }
    }
    notifySandboxSubscribers();
    return {
      insertedCount,
      cancelledCount: 0,
      clearedCellsCount: 0,
      skippedConflictCount,
      message: 'จัดตารางเวรแบบกลุ่มสำเร็จ (ข้อมูลจำลอง Preview Sandbox)',
    } as T;
  }

  if (/^\/shift-assignments\/(\d+)$/.test(pathOnly) && method === 'DELETE') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const id = Number(pathOnly.match(/^\/shift-assignments\/(\d+)$/)![1]);
    st.shiftAssignments = st.shiftAssignments.filter((sa) => Number(sa.id) !== id);
    appendMockAudit(st, 'SHIFT_ASSIGNMENT_DELETE', 'SHIFT_ASSIGNMENT', String(id));
    notifySandboxSubscribers();
    return { ok: true, message: 'ลบรายการเวรสำเร็จ (Preview Sandbox)' } as T;
  }

  if (pathOnly === '/shift-assignments/import-excel/preview' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return {
      summary: { totalRows: 4, validCount: 4, invalidCount: 0, replaceCount: 1 },
      items: [],
      message: 'ตรวจสอบไฟล์ Excel สำเร็จ (Preview Sandbox)',
    } as T;
  }

  if (pathOnly === '/shift-assignments/import-excel/confirm' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    appendMockAudit(st, 'SHIFT_IMPORT_EXCEL', 'SHIFT_ASSIGNMENT', String(body.fileName || 'excel'));
    return { insertedCount: 4, skippedCount: 0, message: 'นำเข้าตารางเวรจาก Excel สำเร็จ (Preview Sandbox)' } as T;
  }

  if (pathOnly === '/shift-assignments/copy-month/preview' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const srcMonth = String(body.sourceMonth || bkk.currentYearMonth);
    const srcItems = st.shiftAssignments.filter(
      (sa) => sa.work_date.startsWith(srcMonth) && (!body.departmentName || sa.department_name === body.departmentName)
    );
    return {
      canProceed: true,
      sourceCount: srcItems.length,
      readyCount: srcItems.length,
      conflictCount: 0,
      skippedCount: 0,
      summary: {
        sourceAssignments: srcItems.length,
        willInsert: srcItems.length,
        willOverwrite: 0,
        conflicts: 0,
      },
    } as T;
  }

  if (pathOnly === '/shift-assignments/copy-month/confirm' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const srcMonth = String(body.sourceMonth || bkk.currentYearMonth);
    const tgtMonth = String(body.targetMonth || bkk.currentYearMonth);
    const srcItems = st.shiftAssignments.filter(
      (sa) => sa.work_date.startsWith(srcMonth) && (!body.departmentName || sa.department_name === body.departmentName)
    );
    appendMockAudit(st, 'SHIFT_COPY_MONTH', 'SHIFT_ASSIGNMENT', `${srcMonth}->${tgtMonth}`);
    return {
      ok: true,
      insertedCount: Math.min(srcItems.length, 60),
      message: `คัดลอกตารางเวรจาก ${srcMonth} ไป ${tgtMonth} สำเร็จ (Preview Sandbox)`,
    } as T;
  }

  if (pathOnly === '/shift-assignments/rotating-pattern/preview' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const personCount = Array.isArray(body.personIds) && body.personIds.length > 0 ? body.personIds.length : 5;
    return {
      canProceed: true,
      estimatedCells: personCount * 7,
      conflictCount: 0,
      summary: { totalCells: personCount * 7, readyCount: personCount * 7, conflictCount: 0 },
    } as T;
  }

  if (pathOnly === '/shift-assignments/rotating-pattern/confirm' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const personCount = Array.isArray(body.personIds) && body.personIds.length > 0 ? body.personIds.length : 5;
    appendMockAudit(st, 'SHIFT_ROTATING_PATTERN', 'SHIFT_ASSIGNMENT', String(body.startDate || ''));
    return {
      ok: true,
      insertedCount: personCount * 7,
      message: 'สร้างตารางเวรหมุนเวียนสำเร็จ (Preview Sandbox)',
    } as T;
  }

  // ── HOLIDAYS ───────────────────────────────────────────────────────────────
  if (pathOnly === '/holidays' && method === 'GET') {
    const year = qs.get('year') || '';
    const category = qs.get('category') || '';
    const scopeType = qs.get('scopeType') || '';
    const items = st.holidays.filter((h) => {
      if (year && !String(h.holiday_date).startsWith(year)) return false;
      if (category && h.category !== category) return false;
      if (scopeType && h.scope_type !== scopeType) return false;
      return true;
    });
    return { items } as T;
  }

  if (pathOnly === '/holidays' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const created = {
      id: st.holidays.length + 1,
      holiday_date: body.holidayDate,
      holiday_name: body.holidayName,
      category: body.category || 'SPECIAL',
      scope_type: body.scopeType || 'ALL',
      department_name: body.departmentName || null,
      person_id: body.personId || null,
      override_policy: body.overridePolicy || 'EXEMPT',
      source_name: 'บันทึกโดย HR (Preview Sandbox)',
      approval_status: 'APPROVED',
      announcement_ref: body.announcementRef || null,
      notes: body.notes || null,
      is_active: 1,
    };
    st.holidays.push(created);
    notifySandboxSubscribers();
    return { item: created, message: 'เพิ่มวันหยุดสำเร็จ (Preview Sandbox)' } as T;
  }

  if (/^\/holidays\/(\d+)\/impact-preview$/.test(pathOnly) && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const hDate = String(body.holidayDate || bkk.todayYmd).slice(0, 10);
    const affectedAtt = st.attendanceItems.filter((a) => a.work_date === hDate);
    const affectedShifts = st.shiftAssignments.filter((sa) => sa.work_date === hDate);
    return {
      periodYm: hDate.slice(0, 7),
      periodClosed: checkPeriodLocked(st, hDate),
      affectedAttendanceCount: affectedAtt.length,
      explicitShiftAssignmentCount: affectedShifts.length,
      reviewedRecordsCount: affectedAtt.filter((a) => a.review_status === 'VERIFIED_APPROVED').length,
      sampleAffectedAttendance: affectedAtt.slice(0, 20),
    } as T;
  }

  if (/^\/holidays\/(\d+)\/reprocess$/.test(pathOnly) && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const hDate = String(body.holidayDate || bkk.todayYmd).slice(0, 10);
    const affectedAtt = st.attendanceItems.filter((a) => a.work_date === hDate);
    affectedAtt.forEach((a) => {
      a.is_holiday_work = 1;
    });
    appendMockAudit(st, 'HOLIDAY_REPROCESS', 'HOLIDAY', hDate);
    notifySandboxSubscribers();
    return {
      ok: true,
      reprocessResult: { totalProcessed: affectedAtt.length, updatedCount: affectedAtt.length },
    } as T;
  }

  if (/^\/holidays\/(\d+)$/.test(pathOnly)) {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const id = Number(pathOnly.match(/^\/holidays\/(\d+)$/)![1]);
    if (method === 'PUT') {
      const target = st.holidays.find((h) => h.id === id);
      if (target) {
        Object.assign(target, {
          holiday_date: body.holidayDate ?? target.holiday_date,
          holiday_name: body.holidayName ?? target.holiday_name,
          category: body.category ?? target.category,
          override_policy: body.overridePolicy ?? target.override_policy,
          notes: body.notes ?? target.notes,
        });
      }
      notifySandboxSubscribers();
      return { item: target } as T;
    }
    if (method === 'DELETE') {
      st.holidays = st.holidays.filter((h) => h.id !== id);
      notifySandboxSubscribers();
      return { ok: true } as T;
    }
  }

  if (pathOnly === '/holidays/sync-settings') {
    if (method === 'PUT' || method === 'POST') {
      requirePreviewRole(st, ['ADMIN'], pathOnly);
    }
    return {
      settings: {
        is_enabled: body.isEnabled ? 1 : 0,
        frequency: body.frequency || 'MANUAL',
        source_name: body.sourceName || 'ปฏิทินวันหยุดตัวอย่าง',
        official_source_url: body.officialSourceUrl || '',
        last_run_at: new Date().toISOString(),
        last_status: 'OK',
        last_message: 'บันทึกการตั้งค่าใน Preview Sandbox แล้ว',
      },
      allowedDomains: ['soc.go.th', 'thaigov.go.th', 'ratchakitcha.soc.go.th', 'data.go.th'],
      recentRuns: [],
    } as T;
  }

  if (pathOnly === '/holidays/sync-now' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return {
      status: 'STAGED_PENDING_APPROVAL',
      itemsFound: 0,
      excludedBankOnlyCount: 0,
      duplicateCheck: { newCount: 0, changedCount: 0, duplicateCount: 0, conflictCount: 0, cancelledCount: 0 },
      summary: { total: 0, newCount: 0, changedCount: 0, duplicateCount: 0, conflictCount: 0, cancelledCount: 0, invalidCount: 0 },
      message: 'โหมด Preview Sandbox ไม่ดึงข้อมูลจากอินเทอร์เน็ตภายนอก — สามารถเพิ่มหรือนำเข้าวันหยุดจำลองได้ทันที',
    } as T;
  }

  if (pathOnly === '/holidays/import/preview' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return {
      batchId: Date.now(),
      status: 'PENDING_APPROVAL',
      sourceName: body.sourceName || 'นำเข้าจากไฟล์ (Preview Sandbox)',
      summary: { total: 0, newCount: 0, changedCount: 0, cancelledCount: 0, duplicateCount: 0, conflictCount: 0, invalidCount: 0 },
      items: [],
    } as T;
  }

  if (/^\/holidays\/import\/(\d+)\/(approve|reject)$/.test(pathOnly) && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return { ok: true, message: 'ดำเนินการชุดนำเข้าวันหยุดสำเร็จ (Preview Sandbox)' } as T;
  }

  if (pathOnly === '/holidays/import-batches') {
    return { batches: [], syncRuns: [] } as T;
  }

  // ── HR TAB 03 — SCANNERS, SYNC RUNS, RAW SCANS ─────────────────────────────
  if (pathOnly === '/scanners' && method === 'GET') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const isAdmin = activeRoleKey === 'ADMIN';
    const devices = st.scanners.map((sc) =>
      isAdmin
        ? { ...sc }
        : {
            id: sc.id,
            machine_no: sc.machine_no,
            device_name: sc.device_name,
            location_name: sc.location_name,
            is_enabled: sc.is_enabled,
            is_active: sc.is_active,
            last_sync_status: sc.last_sync_status,
            last_success_at: sc.last_success_at,
          }
    );
    return {
      devices,
      schedules: isAdmin ? sandboxScannerSchedules : [],
      schedulerStatus: {
        autoSyncEnabled: sandboxAutoSyncEnabled,
        intervalMinutes: sandboxAutoSyncInterval,
        nextSyncAt: null,
      },
      autoSyncConfig: { enabled: sandboxAutoSyncEnabled, intervalMinutes: sandboxAutoSyncInterval },
      syncRangeCapabilities: {
        explanationTh: 'รองรับการดึงข้อมูลจำลองย้อนหลังตามช่วงวันที่จากเครื่องสแกน 3 เครื่อง (Preview Sandbox)',
      },
      exeContractStatus: isAdmin ? { readerExePath: 'C:\\Sam_Att\\ScannerReader\\ScannerSyncCli.exe' } : undefined,
    } as T;
  }

  const buildScannerTimeOverview = () => {
    const isAdmin = activeRoleKey === 'ADMIN';
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    const devices = st.scanners.map((sc) => {
      const enabled = Number(sc.is_enabled ?? 1) === 1;
      const offsetSeconds = sandboxScannerOffsets[sc.id] ?? 0;
      const scannerIso = new Date(nowMs + offsetSeconds * 1000).toISOString();
      const absDrift = Math.abs(offsetSeconds);
      const status = !enabled
        ? 'DISABLED'
        : absDrift <= 5
          ? 'IN_SYNC'
          : absDrift <= 120
            ? 'SLIGHT_DRIFT'
            : 'HIGH_DRIFT';
      const driftDirection =
        offsetSeconds === 0 ? 'EXACT' : offsetSeconds > 0 ? 'AHEAD' : 'BEHIND';
      const statusLabelTh =
        status === 'DISABLED'
          ? 'ปิดใช้งานเครื่อง'
          : status === 'IN_SYNC'
            ? 'ตรงกับ Server'
            : status === 'SLIGHT_DRIFT'
              ? 'คลาดเคลื่อนเล็กน้อย'
              : 'คลาดเคลื่อนมาก';
      return {
        deviceId: sc.id,
        machineNo: sc.machine_no,
        deviceName: sc.device_name,
        ipAddress: isAdmin ? sc.ip_address : 'REDACTED',
        devicePort: isAdmin ? sc.device_port : 4370,
        locationName: sc.location_name || 'โรงพยาบาลสามชุก',
        isEnabled: enabled,
        scannerTimeBkk: enabled ? scannerIso : null,
        serverTimeBkk: nowIso,
        offsetSeconds: enabled ? offsetSeconds : null,
        driftDirection: enabled ? driftDirection : 'UNKNOWN',
        offsetDisplayTh:
          offsetSeconds === 0
            ? 'ตรงเวลา (0 วินาที)'
            : offsetSeconds > 0
              ? `เร็วกว่า Server +${offsetSeconds} วินาที`
              : `ช้ากว่า Server ${offsetSeconds} วินาที`,
        status,
        statusLabelTh,
        lastCheckedAtBkk: nowIso,
        lastCheckedBy: buildPreviewAuthUser(activeRoleKey).username,
        lastSyncedAtBkk: sc.last_success_at || nowIso,
        lastSyncedBy: 'preview_admin',
        lastErrorCode: null,
        lastErrorMessageTh: null,
      };
    });

    const summary = {
      totalDevices: devices.length,
      inSyncCount: devices.filter((d) => d.status === 'IN_SYNC').length,
      driftedCount: devices.filter((d) => d.status === 'SLIGHT_DRIFT' || d.status === 'HIGH_DRIFT').length,
      unreachableCount: 0,
      uncheckedCount: 0,
    };

    return {
      serverTimeStatus: {
        serverTimeBkk: nowIso,
        timezone: 'Asia/Bangkok',
        timezoneValid: true,
        w32TimeServiceRunning: true,
        w32TimeSyncHealthy: true,
        timeSource: 'time.windows.com / NTP Pool (Preview Sandbox)',
        stratum: 2,
        lastSuccessfulSync: nowIso,
        trustedForScannerTimeSync: true,
        warningMessageTh: null,
        checkedAtBkk: nowIso,
      },
      toleranceSeconds: 5,
      cliExecutablePath: isAdmin ? 'C:\\Sam_Att\\ScannerReader\\ScannerTimeCli.exe' : '',
      cliBinaryPresent: true,
      summary,
      devices,
      history: st.auditLogs
        .filter((l) => String(l.action || '').startsWith('SCANNER_TIME'))
        .slice(0, 15)
        .map((l) => ({
          id: l.id,
          createdAt: l.created_at,
          actorUsername: l.actor_username,
          actorRole: l.actor_role,
          action: l.action,
          targetId: l.target_id,
          result: l.result,
          errorCode: null,
          detail: null,
        })),
    };
  };

  if (pathOnly === '/scanners/time/status') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return buildScannerTimeOverview() as T;
  }

  if (pathOnly === '/scanners/time/check-all' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    appendMockAudit(st, 'SCANNER_TIME_CHECK_ALL', 'SCANNER', 'ALL');
    const overview = buildScannerTimeOverview();
    return {
      totalDevices: overview.devices.length,
      checkedCount: overview.devices.filter((d) => d.isEnabled).length,
      inSyncCount: overview.summary.inSyncCount,
      driftedCount: overview.summary.driftedCount,
      unreachableCount: 0,
      skippedDisabledCount: overview.devices.filter((d) => !d.isEnabled).length,
      results: overview.devices,
    } as T;
  }

  if (/^\/scanners\/(\d+)\/time\/check$/.test(pathOnly) && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const devId = Number(pathOnly.match(/^\/scanners\/(\d+)\/time\/check$/)![1]);
    appendMockAudit(st, 'SCANNER_TIME_CHECK', 'SCANNER', String(devId));
    const overview = buildScannerTimeOverview();
    const snapshot = overview.devices.find((d) => d.deviceId === devId) || overview.devices[0];
    return { snapshot, serverTimeStatus: overview.serverTimeStatus } as T;
  }

  if (pathOnly === '/scanners/time/sync-all' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    for (const sc of st.scanners) {
      if (Number(sc.is_enabled ?? 1) === 1) {
        sandboxScannerOffsets[sc.id] = 0;
      }
    }
    appendMockAudit(st, 'SCANNER_TIME_SYNC_ALL', 'SCANNER', 'ALL');
    const overview = buildScannerTimeOverview();
    notifySandboxSubscribers();
    return {
      totalDevices: overview.devices.length,
      syncedCount: overview.devices.filter((d) => d.isEnabled).length,
      failedCount: 0,
      skippedCount: overview.devices.filter((d) => !d.isEnabled).length,
      results: overview.devices.map((d) => ({
        deviceId: d.deviceId,
        machineNo: d.machineNo,
        deviceName: d.deviceName,
        ok: true,
        snapshot: d,
        message: 'ปรับเวลาตรงกับ Server สำเร็จ (Preview Sandbox)',
      })),
    } as T;
  }

  if (/^\/scanners\/(\d+)\/time\/sync$/.test(pathOnly) && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const devId = Number(pathOnly.match(/^\/scanners\/(\d+)\/time\/sync$/)![1]);
    const beforeOffset = sandboxScannerOffsets[devId] ?? 0;
    const beforeBkk = new Date(Date.now() + beforeOffset * 1000).toISOString();
    sandboxScannerOffsets[devId] = 0;
    appendMockAudit(st, 'SCANNER_TIME_SYNC', 'SCANNER', String(devId));
    const overview = buildScannerTimeOverview();
    const snapshot = overview.devices.find((d) => d.deviceId === devId) || overview.devices[0];
    notifySandboxSubscribers();
    return {
      snapshot,
      timeBeforeBkk: beforeBkk,
      timeAfterBkk: snapshot.scannerTimeBkk,
      offsetBeforeSeconds: beforeOffset,
      offsetAfterSeconds: 0,
      verified: true,
    } as T;
  }

  if (pathOnly === '/scanners' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const newId = st.scanners.reduce((m, s) => Math.max(m, Number(s.id || 0)), 0) + 1;
    const created = {
      id: newId,
      machine_no: Number(body.machineNo || newId),
      device_name: String(body.deviceName || `เครื่องสแกน #${newId}`),
      ip_address: String(body.ipAddress || `10.2.0.${50 + newId}`),
      device_port: Number(body.devicePort || 4370),
      location_name: String(body.locationName || 'โรงพยาบาลสามชุก'),
      is_enabled: 1,
      is_active: 1,
      last_sync_status: 'SUCCESS',
      last_success_at: new Date().toISOString(),
    };
    st.scanners.push(created);
    sandboxScannerOffsets[newId] = 0;
    appendMockAudit(st, 'SCANNER_CREATE', 'SCANNER', String(newId));
    notifySandboxSubscribers();
    return { ok: true, item: created, message: 'ลงทะเบียนเครื่องสแกนสำเร็จ (Preview Sandbox)' } as T;
  }

  if (/^\/scanners\/(\d+)$/.test(pathOnly) && method === 'PUT') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    return { ok: true, message: 'บันทึกการตั้งค่าเครื่องสแกนสำเร็จ (Preview Sandbox)' } as T;
  }

  if (/^\/scanners\/(\d+)\/enabled$/.test(pathOnly) && method === 'PATCH') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const devId = Number(pathOnly.match(/^\/scanners\/(\d+)\/enabled$/)![1]);
    const target = st.scanners.find((s) => s.id === devId);
    if (target) {
      target.is_enabled = body.isEnabled ? 1 : 0;
      target.is_active = body.isEnabled ? 1 : 0;
    }
    appendMockAudit(st, 'SCANNER_TOGGLE', 'SCANNER', String(devId));
    notifySandboxSubscribers();
    return { ok: true, item: target } as T;
  }

  if (pathOnly === '/scanners/scheduler/config' && method === 'PUT') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    sandboxAutoSyncEnabled = Boolean(body.autoSyncEnabled);
    sandboxAutoSyncInterval = Number(body.intervalMinutes || 60);
    return {
      ok: true,
      schedulerStatus: {
        autoSyncEnabled: sandboxAutoSyncEnabled,
        intervalMinutes: sandboxAutoSyncInterval,
        nextSyncAt: null,
      },
    } as T;
  }

  if (pathOnly === '/scanners/ingest' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const events: any[] = Array.isArray(body.events) ? body.events : [];
    appendMockAudit(st, 'SCANNER_INGEST', 'SCANNER', 'JSON');
    return {
      totalRead: events.length,
      newInserted: events.length,
      duplicatesSkipped: 0,
    } as T;
  }

  if (pathOnly === '/sync-schedules' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const nextId = sandboxScannerSchedules.reduce((m, s) => Math.max(m, s.id), 0) + 1;
    const item = {
      id: nextId,
      schedule_label: String(body.scheduleLabel || `รอบซิงก์ #${nextId}`),
      cron_time: String(body.cronTime || '08:00'),
      cron_expr: `0 ${String(body.cronTime || '08:00').split(':')[0]} * * *`,
      is_enabled: 1,
    };
    sandboxScannerSchedules.push(item);
    return { item } as T;
  }

  if (/^\/sync-schedules\/(\d+)$/.test(pathOnly) && method === 'PATCH') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const sid = Number(pathOnly.match(/^\/sync-schedules\/(\d+)$/)![1]);
    const item = sandboxScannerSchedules.find((s) => s.id === sid);
    if (item) {
      item.is_enabled = body.isEnabled ? 1 : 0;
    }
    return { item } as T;
  }

  if (pathOnly === '/sync-runs' || pathOnly === '/scanners/sync-runs') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return { items: st.syncRuns, total: st.syncRuns.length } as T;
  }

  if (/^\/sync-runs\/(\d+)$/.test(pathOnly)) {
    const id = Number(pathOnly.match(/^\/sync-runs\/(\d+)$/)![1]);
    return { item: st.syncRuns.find((r) => r.id === id) || st.syncRuns[0] || null } as T;
  }

  if (pathOnly === '/scanners/auto-sync/status') {
    return { enabled: false, intervalMinutes: 60, lastSuccessAt: st.syncRuns[0]?.completed_at || null, nextSyncAt: null } as T;
  }

  if (pathOnly === '/scanners/sync' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const nextRunId = (st.syncRuns[0]?.id ?? 503) + 1;
    const nowIso = new Date().toISOString();
    const syncRun = {
      id: nextRunId,
      trigger_mode: 'MANUAL',
      sync_scope_mode: body.syncMode || 'TODAY',
      status: 'SUCCESS',
      total_events_read: 24,
      matched_in_range_count: 24,
      filtered_out_count: 0,
      new_scans_inserted: 6,
      duplicate_scans_skipped: 18,
      matched_scans_count: 24,
      conflict_scans_count: 0,
      attendance_created_count: 4,
      attendance_updated_count: 2,
      failed_events_count: 0,
      filter_from_bkk: `${bkk.todayYmd} 00:00:00`,
      filter_to_bkk: `${bkk.todayYmd} 23:59:59`,
      filter_strategy: 'DEVICE_RANGE_CLIENT_FILTER',
      started_at: nowIso,
      completed_at: nowIso,
    };
    st.syncRuns.unshift(syncRun);
    appendMockAudit(st, 'SCANNER_SYNC_EXECUTE', 'SCANNER', String(nextRunId));
    notifySandboxSubscribers();
    return {
      syncRunId: nextRunId,
      status: 'SUCCESS',
      syncMode: body.syncMode || 'TODAY',
      durationMs: 380,
      totalReadFromDevice: 24,
      newInserted: 6,
      duplicatesSkipped: 18,
      existingRawReprocessedCount: 0,
      matchedScansCount: 24,
      unmatchedCount: 0,
      attendanceCreatedCount: 4,
      attendanceUpdatedCount: 2,
      errorCount: 0,
      filterFromBkk: syncRun.filter_from_bkk,
      filterToBkk: syncRun.filter_to_bkk,
      scannerImportSummary: { totalReadFromDevice: 24, newInserted: 6, duplicatesSkipped: 18, failedCount: 0 },
      mappingSummary: { totalEvaluated: 24, normalMappedCount: 24, unmatchedCount: 0, conflictCount: 0 },
      attendanceProcessingSummary: { status: 'SUCCESS', insertedCount: 4, updatedCount: 2 },
      message: 'จำลองดึงข้อมูลจากเครื่องสแกนทั้ง 3 เครื่องสำเร็จ (ข้อมูลจำลอง Preview Sandbox — ไม่เชื่อมต่อเครื่องสแกนจริง)',
    } as T;
  }

  if (pathOnly === '/raw-scans') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const search = (qs.get('search') || '').trim().toLowerCase();
    const mappingState = qs.get('mappingState') || '';
    const machineNo = qs.get('machineNo') || '';
    const dateFrom = qs.get('dateFrom') || '';
    const dateTo = qs.get('dateTo') || '';
    const page = Math.max(1, Number(qs.get('page') || 1));
    const pageSize = Math.max(1, Number(qs.get('pageSize') || 50));

    const filtered = st.rawScans.filter((r) => {
      if (mappingState && mappingState !== 'ALL' && r.mapping_state !== mappingState) return false;
      if (machineNo && machineNo !== 'ALL' && String(r.machine_no) !== machineNo) return false;
      const ymd = String(r.canonical_bkk_time || '').slice(0, 10);
      if (dateFrom && ymd < dateFrom) return false;
      if (dateTo && ymd > dateTo) return false;
      if (search) {
        const hay = `${r.enroll_number} ${r.matched_person_id || ''} ${r.full_name}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const sliced = filtered.slice((page - 1) * pageSize, page * pageSize);
    return {
      items: sliced,
      totalCount: filtered.length,
      unmatchedCount: st.rawScans.filter((r) => r.mapping_state === 'UNMATCHED').length,
    } as T;
  }

  // ── HR TAB 03 — ATTENDANCE & REVIEW ────────────────────────────────────────
  if (pathOnly === '/attendance' || pathOnly === '/attendance-review') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const filtered = filterAttendanceList(st, qs);
    const rangeBase = filterAttendanceList(st, qs, { ignoreStatus: true, ignoreReviewStatus: true });
    const page = Math.max(1, Number(qs.get('page') || 1));
    const rawPageSize = qs.get('pageSize') || '50';
    const paged =
      rawPageSize === 'ALL'
        ? filtered
        : filtered.slice((page - 1) * Number(rawPageSize), page * Number(rawPageSize));
    const summary = computeAttendanceSummary(filtered);
    return {
      items: paged,
      totalCount: filtered.length,
      summary,
      tabCounts: {
        all: rangeBase.length,
        pending: rangeBase.filter((r) =>
          ['PENDING', 'NEEDS_RE_REVIEW'].includes(String(r.review_status || ''))
        ).length,
        inProgress: rangeBase.filter(
          (r) =>
            r.review_status === 'IN_PROGRESS' ||
            ['IN_PROGRESS', 'IN_PROGRESS_LATE'].includes(String(r.status || ''))
        ).length,
        verified: rangeBase.filter((r) =>
          ['VERIFIED_APPROVED', 'REVIEWED', 'VERIFIED', 'APPROVED'].includes(
            String(r.review_status || '')
          )
        ).length,
      },
      availableDepartments: MOCK_DEPARTMENTS.map((d) => d.name),
      availablePersonnelTypes: MOCK_PERSONNEL_TYPES.map((p) => ({ code: p.code, name: p.name })),
      holidays: st.holidays,
      notes: [],
      reviewHistory: [],
    } as T;
  }

  if (/^\/attendance\/(\d+)\/scans$/.test(pathOnly)) {
    const id = Number(pathOnly.match(/^\/attendance\/(\d+)\/scans$/)![1]);
    const att = st.attendanceItems.find((a) => a.id === id);
    const scans = att
      ? st.rawScans.filter(
          (r) =>
            r.attendance_id === id ||
            (r.matched_person_id === att.person_id && String(r.canonical_bkk_time).startsWith(att.work_date))
        )
      : [];
    return {
      scans,
      matchingHistory: st.attendanceReviewHistoryById[id] || [],
      notes: st.attendanceNotesById[id] || [],
      lateBreakdown: att && att.late_minutes > 0 ? { lateMinutes: att.late_minutes, graceMinutes: 15 } : null,
    } as T;
  }

  if (/^\/attendance\/(\d+)\/notes$/.test(pathOnly) && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const id = Number(pathOnly.match(/^\/attendance\/(\d+)\/notes$/)![1]);
    const att = st.attendanceItems.find((a) => a.id === id);
    if (att && checkPeriodLocked(st, att.work_date)) {
      throwPreviewError(409, 'PERIOD_CLOSED', `งวด ${att.work_date.slice(0, 7)} ปิดรอบแล้ว (Locked Period)`);
    }
    const list = st.attendanceNotesById[id] || [];
    list.unshift({
      id: Date.now(),
      note_type: body.noteType || 'HR_NOTE',
      note_text: body.noteText || '',
      created_by: buildPreviewAuthUser(activeRoleKey).username,
      created_at: new Date().toISOString(),
    });
    st.attendanceNotesById[id] = list;
    return { ok: true, notes: list, message: 'บันทึกหมายเหตุสำเร็จ (Preview Sandbox)' } as T;
  }

  if (/^\/attendance\/(\d+)\/review$/.test(pathOnly) && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const id = Number(pathOnly.match(/^\/attendance\/(\d+)\/review$/)![1]);
    const att = st.attendanceItems.find((a) => a.id === id);
    if (!att) throwPreviewError(404, 'ATTENDANCE_NOT_FOUND', 'ไม่พบรายการลงเวลา');
    if (checkPeriodLocked(st, att.work_date)) {
      throwPreviewError(409, 'PERIOD_CLOSED', `งวดบัญชี ${att.work_date.slice(0, 7)} ปิดรอบแล้ว (Locked Period)`);
    }
    const prev = att.review_status;
    att.review_status = body.decision || body.reviewStatus || 'VERIFIED_APPROVED';
    att.record_version = Number(att.record_version || 1) + 1;
    const hist = st.attendanceReviewHistoryById[id] || [];
    hist.unshift({
      id: Date.now(),
      action: att.review_status,
      previous_status: prev,
      new_status: att.review_status,
      reason: body.reason || 'รับรองรายการโดย HR (Preview Sandbox)',
      acted_by: buildPreviewAuthUser(activeRoleKey).username,
      acted_at: new Date().toISOString(),
    });
    st.attendanceReviewHistoryById[id] = hist;
    appendMockAudit(st, 'ATTENDANCE_REVIEW_APPROVE', 'ATTENDANCE', String(id));
    notifySandboxSubscribers();
    return { item: att, message: 'บันทึกผลการรับรองเวลาสำเร็จ (Preview Sandbox)' } as T;
  }

  if (pathOnly === '/attendance/bulk-review/preview' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const ids: number[] = Array.isArray(body.attendanceIds) ? body.attendanceIds.map(Number) : [];
    const eligibleItems: any[] = [];
    const ineligibleItems: any[] = [];
    for (const id of ids) {
      const att = st.attendanceItems.find((a) => a.id === id);
      if (!att) continue;
      if (checkPeriodLocked(st, att.work_date)) {
        ineligibleItems.push({ id: att.id, fullName: att.full_name, reason: 'ปิดรอบบัญชีแล้ว' });
      } else {
        eligibleItems.push({ id: att.id, recordVersion: att.record_version, fullName: att.full_name });
      }
    }
    return {
      eligibleCount: eligibleItems.length,
      ineligibleCount: ineligibleItems.length,
      eligibleItems,
      ineligibleItems,
    } as T;
  }

  if (pathOnly === '/attendance/bulk-review' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const items: any[] = Array.isArray(body.items) ? body.items : [];
    const succeeded: any[] = [];
    const failed: any[] = [];
    for (const item of items) {
      const att = st.attendanceItems.find((a) => a.id === Number(item.id ?? item));
      if (!att || checkPeriodLocked(st, att.work_date)) {
        failed.push({ id: Number(item.id ?? item), reason: 'PERIOD_CLOSED' });
        continue;
      }
      att.review_status = body.decision || 'VERIFIED_APPROVED';
      att.record_version = Number(att.record_version || 1) + 1;
      succeeded.push({ id: att.id });
    }
    notifySandboxSubscribers();
    return {
      succeededCount: succeeded.length,
      failedCount: failed.length,
      succeeded,
      failed,
    } as T;
  }

  if ((pathOnly === '/attendance/reprocess/preview' || pathOnly === '/attendance/process-historical/preview') && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return {
      canProceed: true,
      dateFrom: body.dateFrom || bkk.monthStartYmd,
      dateTo: body.dateTo || bkk.todayYmd,
      affectedCount: st.attendanceItems.length,
      closedPeriodsSkipped: Object.keys(st.periodStates).filter((ym) => st.periodStates[ym].status === 'CLOSED'),
    } as T;
  }

  if ((pathOnly === '/attendance/reprocess' || pathOnly === '/attendance/process-historical') && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return {
      status: 'SUCCESS',
      dateFrom: body.dateFrom || bkk.monthStartYmd,
      dateTo: body.dateTo || bkk.todayYmd,
      normalMappedCount: st.rawScans.length,
      historicalMappedCount: st.rawScans.length,
      attendanceCreatedCount: 0,
      attendanceUpdatedCount: st.attendanceItems.length,
      closedPeriodsSkipped: Object.keys(st.periodStates).filter((ym) => st.periodStates[ym].status === 'CLOSED'),
      unchangedCount: st.attendanceItems.length,
      createdCount: 0,
      updatedCount: st.attendanceItems.length,
      message: 'ประมวลผลเวลาปฏิบัติงานใหม่สำเร็จ (ข้อมูลจำลอง Preview Sandbox)',
    } as T;
  }

  if (pathOnly === '/attendance/leaves' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return { ok: true, message: 'บันทึกข้อมูลการลาครึ่งวันสำเร็จ (Preview Sandbox)' } as T;
  }

  // ── HR TAB 03 — COMPLETENESS ───────────────────────────────────────────────
  if (pathOnly === '/attendance/completeness') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const assignedIdsWithAtt = new Set(st.attendanceItems.map((a) => a.shift_assignment_id));
    const missingAtt = st.shiftAssignments
      .filter((sa) => sa.shift_code !== 'O' && sa.work_date <= bkk.todayYmd && !assignedIdsWithAtt.has(sa.id))
      .slice(0, 40)
      .map((sa) => ({
        gapType: 'MISSING_ATTENDANCE',
        workDate: sa.work_date,
        personId: sa.person_id,
        fullName: sa.full_name,
        fingleId: sa.person_id.replace('SAM-', ''),
        departmentName: sa.department_name,
        shiftCode: sa.shift_code,
        shiftName: sa.shift_name,
        reasonThai: 'มีตารางเวรแล้วแต่ยังไม่พบเรคคอร์ดประมวลผลลงเวลา',
      }));
    const unmatchedGaps = st.rawScans
      .filter((r) => r.mapping_state === 'UNMATCHED')
      .slice(0, 20)
      .map((r) => ({
        gapType: 'UNPROCESSED_SCAN',
        workDate: String(r.canonical_bkk_time).slice(0, 10),
        personId: null,
        fullName: r.full_name,
        fingleId: r.enroll_number,
        departmentName: r.department_name,
        shiftCode: r.used_shift_code || 'M',
        shiftName: 'ไม่ระบุ',
        reasonThai: 'สแกนลายนิ้วมือค้างยังไม่ได้จับคู่กับบุคลากร',
      }));
    const missingMappings = st.personnel
      .filter((p) => p.mapping_status !== 'VALID')
      .map((p) => ({
        gapType: 'MISSING_MAPPING',
        workDate: bkk.todayYmd,
        personId: p.person_id,
        fullName: p.full_name,
        fingleId: p.fingle_id || '—',
        departmentName: p.department_name,
        shiftCode: 'M',
        shiftName: 'เวรเช้า',
        reasonThai: p.mapping_issue_detail || 'ปัญหารหัสสแกน FINGLE_ID',
      }));

    return {
      metrics: {
        expectedShiftCount: st.shiftAssignments.filter((sa) => sa.shift_code !== 'O' && sa.work_date <= bkk.todayYmd).length,
        totalPersonnelEvaluated: st.personnel.length,
        existingAttendanceCount: st.attendanceItems.length,
        pendingReviewCount: st.attendanceItems.filter((a) => a.review_status === 'PENDING').length,
        missingAttendanceCount: missingAtt.length,
        unprocessedScanCount: unmatchedGaps.length,
        missingMappingCount: missingMappings.length,
        conflictCount: 0,
      },
      closedPeriods: Object.keys(st.periodStates).filter((ym) => st.periodStates[ym].status === 'CLOSED'),
      gapItems: [...missingMappings, ...missingAtt, ...unmatchedGaps],
      recentRuns: st.completenessRuns,
    } as T;
  }

  if (pathOnly === '/attendance/completeness/process-preview' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return {
      canExecute: true,
      blockedReasonThai: null,
      metrics: {
        missingAttendanceCount: 0,
        unprocessedScanCount: st.rawScans.filter((r) => r.mapping_state === 'UNMATCHED').length,
        missingMappingCount: st.personnel.filter((p) => p.mapping_status !== 'VALID').length,
        conflictCount: 0,
      },
    } as T;
  }

  if (pathOnly === '/attendance/completeness/process' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const run = {
      id: Date.now(),
      actedAt: new Date().toISOString(),
      status: 'COMPLETED',
      message: 'ตรวจสอบความครบถ้วนเรียบร้อย (Preview Sandbox)',
    };
    st.completenessRuns.unshift(run);
    notifySandboxSubscribers();
    return {
      status: 'COMPLETED',
      beforeMetrics: { missingAttendanceCount: 2 },
      afterSnapshot: { metrics: { missingAttendanceCount: 0, unprocessedScanCount: 0, missingMappingCount: 0, conflictCount: 0 } },
      failedItems: [],
      message: 'ประมวลผลอุดช่องว่างความครบถ้วนสำเร็จ (Preview Sandbox)',
    } as T;
  }

  // ── HR TAB 04 — HR WORK CENTER ─────────────────────────────────────────────
  if (pathOnly === '/hr-work-center/overview') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const tab = (qs.get('tab') || 'URGENT').toUpperCase();
    const search = (qs.get('search') || '').trim().toLowerCase();
    const department = qs.get('department') || '';
    const currentYm = bkk.currentYearMonth;
    const pState = st.periodStates[currentYm] || { status: 'OPEN' };

    const toQueueItem = (a: any) => ({
      attendanceId: a.id,
      workDate: a.work_date,
      personId: a.person_id,
      fullName: a.full_name,
      departmentName: a.department_name,
      shiftCode: a.shift_code,
      status: a.status,
      reviewStatus: a.review_status,
      reasonThai:
        a.status === 'LATE'
          ? `มาสาย ${a.late_minutes} นาที`
          : a.status === 'EARLY_CHECKOUT'
            ? `กลับก่อน ${a.early_checkout_minutes} นาที`
            : a.status === 'MISSING_CHECKOUT'
              ? 'ลืมสแกนออกงาน'
              : a.status === 'NO_SCAN'
                ? 'ไม่พบข้อมูลสแกน'
                : 'ลงเวลาปกติ',
      targetView: 'attendanceReview',
    });

    const urgent = st.attendanceItems.filter(
      (a) => a.review_status === 'PENDING' && a.status !== 'NORMAL'
    );
    const today = st.attendanceItems.filter((a) => a.work_date === bkk.todayYmd);
    const pending = st.attendanceItems.filter((a) => a.review_status === 'PENDING');
    const completed = st.attendanceItems.filter((a) => a.review_status === 'VERIFIED_APPROVED');

    const pool =
      tab === 'URGENT'
        ? urgent
        : tab === 'TODAY'
          ? today
          : tab === 'PENDING'
            ? pending
            : tab === 'COMPLETED'
              ? completed
              : st.attendanceItems;

    const filteredPool = pool.filter((a) => {
      if (department && a.department_name !== department) return false;
      if (search && !`${a.person_id} ${a.full_name} ${a.department_name}`.toLowerCase().includes(search)) return false;
      return true;
    });

    const approvedInRange = st.attendanceItems.filter((a) => a.review_status === 'VERIFIED_APPROVED').length;
    const summary = computeAttendanceSummary(today);

    return {
      periodStatus: {
        periodYm: currentYm,
        closed: pState.status === 'CLOSED',
        status: pState.status,
      },
      lastScannerSync: {
        status: st.syncRuns[0]?.status || 'SUCCESS',
        completed_at: st.syncRuns[0]?.completed_at || new Date().toISOString(),
      },
      hosofficePreviewReadiness: {
        modeLabelThai: 'Preview Sandbox (จำลองข้อมูล — ไม่ส่งลงฐานข้อมูล HOSOffice จริง)',
        approvedRecordsInRange: approvedInRange,
      },
      overview: {
        scheduledToday: today.length,
        inProgress: 0,
        completed: summary.normalCount,
        late: summary.lateOccurrences,
        missingScan: summary.noScanCount,
        incompleteData: summary.missingCheckoutCount + summary.missingCheckinCount,
        pendingReview: pending.length,
        lateScanReviewRequiredCount: urgent.filter((u) => u.status === 'LATE').length,
        unmatchedRawScans: st.rawScans.filter((r) => r.mapping_state === 'UNMATCHED').length,
        conflictRawScans: 0,
      },
      bucketCounts: {
        URGENT: urgent.length,
        TODAY: today.length,
        PENDING: pending.length,
        COMPLETED: completed.length,
        ALL: st.attendanceItems.length,
      },
      filteredBucketCounts: {
        URGENT: urgent.filter(
          (a) =>
            (!department || a.department_name === department) &&
            (!search || `${a.person_id} ${a.full_name} ${a.department_name}`.toLowerCase().includes(search))
        ).length,
        TODAY: today.filter(
          (a) =>
            (!department || a.department_name === department) &&
            (!search || `${a.person_id} ${a.full_name} ${a.department_name}`.toLowerCase().includes(search))
        ).length,
        PENDING: pending.filter(
          (a) =>
            (!department || a.department_name === department) &&
            (!search || `${a.person_id} ${a.full_name} ${a.department_name}`.toLowerCase().includes(search))
        ).length,
        COMPLETED: completed.filter(
          (a) =>
            (!department || a.department_name === department) &&
            (!search || `${a.person_id} ${a.full_name} ${a.department_name}`.toLowerCase().includes(search))
        ).length,
        ALL: st.attendanceItems.filter(
          (a) =>
            (!department || a.department_name === department) &&
            (!search || `${a.person_id} ${a.full_name} ${a.department_name}`.toLowerCase().includes(search))
        ).length,
      },
      queueItems: filteredPool.slice(0, 100).map(toQueueItem),
      totalItems: filteredPool.length,
      page: 1,
    } as T;
  }

  // ── HR TAB 05 — HOSOFFICE INTEGRATION ──────────────────────────────────────
  if (pathOnly === '/hosoffice/push-history') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return {
      livePushEnabled: true, // Allowed as safe Sandbox simulation ONLY in Preview
      items: st.hosofficePushBatches,
      summary: { totalBatches: st.hosofficePushBatches.length },
    } as T;
  }

  if (pathOnly === '/hosoffice/push/preview' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const dateFrom = body.dateFrom || bkk.monthStartYmd;
    const dateTo = body.dateTo || bkk.monthEndYmd;
    const approved = st.attendanceItems.filter(
      (a) => a.review_status === 'VERIFIED_APPROVED' && a.work_date >= dateFrom && a.work_date <= dateTo
    );
    const pending = st.attendanceItems.filter(
      (a) => a.review_status === 'PENDING' && a.work_date >= dateFrom && a.work_date <= dateTo
    );
    return {
      previewId: `mock-prev-${Date.now()}`,
      dataHash: `sha256-sandbox-${st.meta.seed}`,
      idempotencyKey: `idem-sandbox-${dateFrom}-${dateTo}-${Date.now()}`,
      validCount: approved.length,
      invalidCount: pending.slice(0, 5).length,
      validItems: approved.slice(0, 50).map((a) => ({
        attendanceId: a.id,
        workDate: a.work_date,
        personId: a.person_id,
        fullName: a.full_name,
        departmentName: a.department_name,
        checkInTime: a.check_in_time,
        checkOutTime: a.check_out_time,
        status: a.status,
      })),
      invalidItems: pending.slice(0, 5).map((a) => ({
        attendanceId: a.id,
        personId: a.person_id,
        fullName: a.full_name,
        workDate: a.work_date,
        reason: 'รายการยังรอ HR ตรวจสอบรับรองก่อนส่งออก',
      })),
      summaryText: `Dry-Run Preview: ข้อมูลพร้อมส่ง ${approved.length} รายการ (ข้อมูลจำลอง Preview Sandbox — ไม่เชื่อมต่อ HOSOffice จริง)`,
    } as T;
  }

  if (pathOnly === '/hosoffice/push' && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const simulateFail = Boolean(body.simulateFailure);
    const recordCount = Number(body.validCount ?? 45);
    const newBatch = {
      id: (st.hosofficePushBatches[0]?.id ?? 3000) + 1,
      idempotency_key: body.idempotencyKey || `mock-push-${Date.now()}`,
      push_mode: 'PREVIEW_SANDBOX',
      date_from: body.dateFrom || bkk.monthStartYmd,
      date_to: body.dateTo || bkk.monthEndYmd,
      total_records: recordCount,
      valid_records: simulateFail ? 0 : recordCount,
      invalid_records: simulateFail ? recordCount : 0,
      status: simulateFail ? 'FAILED' : 'DRY_RUN_SANDBOX',
      initiated_by: `${buildPreviewAuthUser(activeRoleKey).username} (Preview Sandbox)`,
      created_at: new Date().toISOString(),
    };
    st.hosofficePushBatches.unshift(newBatch);
    appendMockAudit(
      st,
      'HOSOFFICE_PUSH_SIMULATED',
      'HOSOFFICE_BATCH',
      String(newBatch.id),
      simulateFail ? 'BLOCKED' : 'SUCCESS'
    );
    notifySandboxSubscribers();
    if (simulateFail) {
      throwPreviewError(502, 'MOCK_HOSOFFICE_EXPORT_ERROR', 'จำลองการส่งออก HOSOffice ไม่สำเร็จ (Preview Sandbox Failure Test)');
    }
    return {
      pushedRecords: recordCount,
      message: `จำลองส่งข้อมูลกลับ HOSOffice สำเร็จ ${recordCount.toLocaleString('th-TH')} รายการ (ข้อมูลจำลอง Preview Sandbox — ไม่เขียนลงฐานข้อมูล HOSOffice จริง)`,
    } as T;
  }

  // ── HR TAB 06 — MONTHLY CLOSING ────────────────────────────────────────────
  if (pathOnly === '/attendance-periods') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    return { history: st.periodHistory } as T;
  }

  if (/^\/attendance-periods\/([^/]+)\/readiness$/.test(pathOnly)) {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const ym = decodeURIComponent(pathOnly.match(/^\/attendance-periods\/([^/]+)\/readiness$/)![1]);
    const periodInfo = st.periodStates[ym] || { status: 'OPEN', closedAt: null, closedBy: null, reopenedReason: null };
    const monthAtt = st.attendanceItems.filter((a) => a.work_date.startsWith(ym));
    const monthShifts = st.shiftAssignments.filter((sa) => sa.work_date.startsWith(ym));
    const pendingItems = monthAtt.filter((a) => a.review_status === 'PENDING');
    const approvedItems = monthAtt.filter((a) => a.review_status === 'VERIFIED_APPROVED');
    const lateItems = monthAtt.filter((a) => a.status === 'LATE');
    const noScanItems = monthAtt.filter((a) => a.status === 'NO_SCAN');
    const missingScanItems = monthAtt.filter(
      (a) => a.status === 'MISSING_CHECKIN' || a.status === 'MISSING_CHECKOUT'
    );

    const blockingIssues =
      pendingItems.length > 0 && ym === bkk.currentYearMonth
        ? [
            {
              code: 'PENDING_HR_REVIEW',
              labelThai: 'มีรายการลงเวลารอ HR ตรวจสอบรับรอง',
              count: pendingItems.length,
              targetView: 'attendanceReview',
            },
          ]
        : [];
    const warnings =
      noScanItems.length > 0
        ? [
            {
              code: 'NO_SCAN_FOUND',
              labelThai: 'พบรายการไม่สแกนนิ้วในงวดนี้ (ตรวจสอบหมายเหตุแล้ว)',
              count: noScanItems.length,
              targetView: 'attendanceReview',
            },
          ]
        : [];

    return {
      periodYm: ym,
      currentStatus: periodInfo.status,
      canClose: blockingIssues.length === 0 && periodInfo.status !== 'CLOSED',
      blockingIssuesCount: blockingIssues.length,
      warningsCount: warnings.length,
      blockingIssues,
      warnings,
      summary: {
        totalShiftAssignments: monthShifts.length,
        totalAttendanceRecords: monthAtt.length,
        completeCount: monthAtt.filter((a) => a.status === 'NORMAL').length,
        approvedCount: approvedItems.length,
        lateCount: lateItems.length,
        noScanCount: noScanItems.length,
        missingScanCount: missingScanItems.length,
        lateScanReviewRequiredCount: pendingItems.filter((a) => a.status === 'LATE').length,
      },
      history: st.periodHistory.filter((h) => h.period_ym === ym || st.periodHistory.length > 0),
    } as T;
  }

  if (/^\/attendance-periods\/([^/]+)\/(status|close|reopen)$/.test(pathOnly) && method === 'POST') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const m = pathOnly.match(/^\/attendance-periods\/([^/]+)\/(status|close|reopen)$/)!;
    const ym = decodeURIComponent(m[1]);
    const action = m[2];
    const prev = st.periodStates[ym]?.status || 'OPEN';
    const nextStatus =
      action === 'close' ? 'CLOSED' : action === 'reopen' ? 'REOPENED' : String(body.status || 'REVIEWING');
    const nowIso = new Date().toISOString();
    st.periodStates[ym] = {
      status: nextStatus,
      closedAt: nextStatus === 'CLOSED' ? nowIso : null,
      closedBy: nextStatus === 'CLOSED' ? buildPreviewAuthUser(activeRoleKey).username : null,
      reopenedReason: action === 'reopen' ? body.reason || 'เปิดงวดจำลองเพื่อแก้ไข' : null,
    };
    st.periodHistory.unshift({
      id: st.periodHistory.length + 1,
      acted_at: nowIso,
      period_ym: ym,
      action_type: action === 'close' ? 'CLOSE_PERIOD' : action === 'reopen' ? 'REOPEN_PERIOD' : 'STATUS_CHANGE',
      previous_status: prev,
      new_status: nextStatus,
      reason: body.reason || 'ดำเนินการใน Preview Sandbox',
      acted_by: buildPreviewAuthUser(activeRoleKey).username,
    });
    appendMockAudit(st, `PERIOD_${action.toUpperCase()}`, 'PERIOD', ym);
    notifySandboxSubscribers();
    return {
      status: nextStatus,
      message: `อัปเดตสถานะงวด ${ym} เป็น "${nextStatus}" สำเร็จ (ข้อมูลจำลอง Preview Sandbox)`,
      warning: action === 'reopen' ? 'เปิดงวดบัญชีซ้ำในโหมดจำลอง (Preview Sandbox)' : undefined,
    } as T;
  }

  // ── HR TAB 07 — REPORT CENTER (11 TYPES) ──────────────────────────────────
  if (pathOnly === '/reports/center') {
    const reportType = (qs.get('reportType') || 'SUMMARY').toUpperCase();
    if (reportType !== 'OWN_ATTENDANCE') {
      requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    }
    const filtered =
      reportType === 'OWN_ATTENDANCE'
        ? st.attendanceItems.filter(
            (a) => a.person_id === (buildPreviewAuthUser(activeRoleKey).approvedPersonId || 'SAM-1001')
          )
        : filterAttendanceList(st, qs);

    const availableReportTypes = [
      ...(activeRoleKey === 'GENERAL_USER' || activeRoleKey === 'DEPT_SUBMITTER'
        ? []
        : [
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
          ]),
      { key: 'OWN_ATTENDANCE', labelThai: '11. รายงานเวลาปฏิบัติงานส่วนบุคคล', adminOnlyOrg: false },
    ];

    const reportMeta = availableReportTypes.find((r) => r.key === reportType) || availableReportTypes[0];
    const sum = computeAttendanceSummary(filtered);
    let headers: string[] = [];
    let rows: Array<Array<string | number>> = [];

    if (reportType === 'SUMMARY' || reportType === 'DEPARTMENT_SUMMARY') {
      headers = ['หน่วยงาน', 'จำนวนเวรทั้งหมด', 'ปกติ (เวร)', 'มาสาย (ครั้ง)', 'นาทีสายรวม', 'ขาดสแกน (เวร)'];
      const map = new Map<string, any>();
      for (const r of filtered) {
        const cur = map.get(r.department_name) || { total: 0, normal: 0, late: 0, lateMin: 0, noScan: 0 };
        cur.total++;
        if (r.status === 'NORMAL') cur.normal++;
        if (
          r.status === 'LATE' ||
          r.status === 'MISSING_CHECKOUT_AND_LATE' ||
          Number(r.late_minutes || 0) > 0
        ) {
          cur.late++;
          cur.lateMin += Number(r.late_minutes || 0);
        }
        if (r.status === 'NO_SCAN') cur.noScan++;
        map.set(r.department_name, cur);
      }
      rows = Array.from(map.entries()).map(([dept, v]) => [dept, v.total, v.normal, v.late, v.lateMin, v.noScan]);
    } else if (reportType === 'LATENESS') {
      headers = [
        'รหัสบุคลากร',
        'ชื่อ-สกุล',
        'หน่วยงาน',
        'ประเภทบุคลากร',
        'เวรทั้งหมด',
        'จำนวนครั้งที่มาสาย',
        'มาสาย (นาที)',
        'นาทีสายเฉลี่ย/ครั้ง',
      ];
      const byPerson = new Map<
        string,
        {
          personId: string;
          fullName: string;
          departmentName: string;
          personnelTypeName: string;
          totalShifts: number;
          lateOccurrences: number;
          totalLateMinutes: number;
        }
      >();
      for (const r of filtered) {
        const cur = byPerson.get(r.person_id) || {
          personId: r.person_id,
          fullName: r.full_name,
          departmentName: r.department_name,
          personnelTypeName: r.personnel_type_name || 'ไม่ระบุ',
          totalShifts: 0,
          lateOccurrences: 0,
          totalLateMinutes: 0,
        };
        cur.totalShifts++;
        if (
          r.status === 'LATE' ||
          r.status === 'MISSING_CHECKOUT_AND_LATE' ||
          Number(r.late_minutes || 0) > 0
        ) {
          cur.lateOccurrences++;
          cur.totalLateMinutes += Number(r.late_minutes || 0);
        }
        byPerson.set(r.person_id, cur);
      }
      rows = Array.from(byPerson.values())
        .filter((r) => r.lateOccurrences > 0 || r.totalLateMinutes > 0)
        .sort(
          (a, b) =>
            b.totalLateMinutes - a.totalLateMinutes ||
            b.lateOccurrences - a.lateOccurrences ||
            a.personId.localeCompare(b.personId, 'en')
        )
        .map((r) => [
          r.personId,
          r.fullName,
          r.departmentName,
          r.personnelTypeName,
          r.totalShifts,
          r.lateOccurrences,
          r.totalLateMinutes,
          r.lateOccurrences > 0
            ? Math.round((r.totalLateMinutes / r.lateOccurrences) * 10) / 10
            : 0,
        ]);
    } else if (reportType === 'EARLY_CHECKOUT') {
      headers = ['รหัสบุคลากร', 'ชื่อ-นามสกุล', 'หน่วยงาน', 'วันที่', 'กะ', 'ออกงานจริง', 'ออกก่อน (นาที)'];
      rows = filtered
        .filter((r) => r.status === 'EARLY_CHECKOUT')
        .map((r) => [r.person_id, r.full_name, r.department_name, r.work_date, r.shift_code, r.check_out_time || '—', Number(r.early_checkout_minutes || 0)]);
    } else if (reportType === 'MISSING_SCANS') {
      headers = ['รหัสบุคลากร', 'ชื่อ-นามสกุล', 'หน่วยงาน', 'วันที่', 'กะ', 'สถานะ', 'สถานะรับรอง'];
      rows = filtered
        .filter((r) => ['NO_SCAN', 'MISSING_CHECKIN', 'MISSING_CHECKOUT', 'MISSING_CHECKOUT_AND_LATE'].includes(r.status))
        .map((r) => [r.person_id, r.full_name, r.department_name, r.work_date, r.shift_code, r.status, r.review_status]);
    } else if (reportType === 'HOLIDAY_WORK') {
      headers = ['วันที่', 'รหัสบุคลากร', 'ชื่อ-นามสกุล', 'หน่วยงาน', 'กะ', 'สแกนเข้า', 'สแกนออก'];
      rows = filtered
        .filter((r) => Number(r.is_holiday_work || 0) === 1)
        .map((r) => [r.work_date, r.person_id, r.full_name, r.department_name, r.shift_code, r.check_in_time || '—', r.check_out_time || '—']);
    } else if (reportType === 'HALF_DAY_LEAVE') {
      headers = ['วันที่', 'รหัสบุคลากร', 'ชื่อ-นามสกุล', 'หน่วยงาน', 'กะ', 'หมายเหตุพิเศษ'];
      rows = filtered
        .filter((r) => String(r.secondary_flags || '').includes('HALF_DAY_LEAVE'))
        .map((r) => [r.work_date, r.person_id, r.full_name, r.department_name, r.shift_code, 'ลาครึ่งวัน / ลาบางส่วน']);
    } else if (reportType === 'HR_REVIEW_AUDIT') {
      headers = ['วันที่', 'รหัสบุคลากร', 'ชื่อ-นามสกุล', 'หน่วยงาน', 'สถานะลงเวลา', 'สถานะรับรอง HR'];
      rows = filtered.map((r) => [r.work_date, r.person_id, r.full_name, r.department_name, r.status, r.review_status]);
    } else {
      // DAILY_ATTENDANCE, IN_PROGRESS_TODAY, OWN_ATTENDANCE
      const base =
        reportType === 'IN_PROGRESS_TODAY'
          ? filtered.filter((r) => r.work_date === bkk.todayYmd)
          : filtered;
      headers = ['วันที่', 'รหัสบุคลากร', 'ชื่อ-นามสกุล', 'หน่วยงาน', 'กะ', 'สแกนเข้า', 'สแกนออก', 'สถานะ'];
      rows = base.map((r) => [r.work_date, r.person_id, r.full_name, r.department_name, r.shift_code, r.check_in_time || '—', r.check_out_time || '—', r.status]);
    }

    return {
      reportType,
      titleThai: `${reportMeta.labelThai} (Preview Sandbox)`,
      subtitleThai: `ข้อมูลจำลองเชื่อมโยงระหว่างโมดูล (${filtered.length.toLocaleString('th-TH')} รายการในช่วงที่เลือก)`,
      summaryRows: [
        { metric: 'เวรทั้งหมดในช่วงเวลา', value: sum.totalShifts, unit: 'เวร' },
        { metric: 'ลงเวลาปกติ', value: sum.normalCount, unit: 'เวร' },
        { metric: 'จำนวนครั้งที่มาสาย', value: sum.lateOccurrences, unit: 'ครั้ง' },
        { metric: 'บุคลากรที่มาสาย', value: sum.latePeople, unit: 'คน' },
        { metric: 'นาทีสายรวม', value: sum.totalLateMinutes, unit: 'นาที' },
        { metric: 'ไม่พบ / ขาดสแกน', value: sum.missingOrNoScan, unit: 'เวร' },
      ],
      headers,
      rows: rows.slice(0, 250),
      totalRows: rows.length,
      availableReportTypes,
      availableDepartments: MOCK_DEPARTMENTS.map((d) => d.name),
      availablePersonnelTypes: MOCK_PERSONNEL_TYPES.map((p) => ({ code: p.code, name: p.name })),
    } as T;
  }

  if (pathOnly === '/reports/lateness') {
    requirePreviewRole(st, ['RESPONSIBLE_STAFF', 'ADMIN'], pathOnly);
    const filtered = filterAttendanceList(st, qs);
    const sum = computeAttendanceSummary(filtered);
    const byPerson = new Map<string, any>();
    for (const r of filtered) {
      const cur = byPerson.get(r.person_id) || {
        personId: r.person_id,
        fullName: r.full_name,
        departmentName: r.department_name,
        personnelTypeName: r.personnel_type_name || 'ไม่ระบุ',
        totalShifts: 0,
        lateOccurrences: 0,
        totalLateMinutes: 0,
        noScanCount: 0,
        missingCheckoutCount: 0,
      };
      cur.totalShifts++;
      if (
        r.status === 'LATE' ||
        r.status === 'MISSING_CHECKOUT_AND_LATE' ||
        Number(r.late_minutes || 0) > 0
      ) {
        cur.lateOccurrences++;
        cur.totalLateMinutes += Number(r.late_minutes || 0);
      }
      if (r.status === 'NO_SCAN') cur.noScanCount++;
      if (r.status === 'MISSING_CHECKOUT' || r.status === 'MISSING_CHECKOUT_AND_LATE') {
        cur.missingCheckoutCount++;
      }
      byPerson.set(r.person_id, cur);
    }
    const ranking = Array.from(byPerson.values())
      .filter((r) => r.lateOccurrences > 0 || r.totalLateMinutes > 0)
      .map((r) => ({
        ...r,
        avgLateMinutesPerOccurrence:
          r.lateOccurrences > 0
            ? Math.round((r.totalLateMinutes / r.lateOccurrences) * 10) / 10
            : 0,
      }))
      .sort(
        (a, b) =>
          b.totalLateMinutes - a.totalLateMinutes || b.lateOccurrences - a.lateOccurrences
      );
    return { kpi: sum, ranking, items: filtered } as T;
  }

  // ── SYSTEM MANAGEMENT (ADMIN ONLY) ─────────────────────────────────────────
  if (pathOnly === '/users' && method === 'GET') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    return { items: st.users } as T;
  }

  if (pathOnly === '/users' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const nextUid = st.users.reduce((m, u) => Math.max(m, Number(u.id || 0)), 0) + 1;
    const created = {
      id: nextUid,
      username: body.username,
      display_name: body.displayName,
      role: body.role || 'GENERAL_USER',
      approved_person_id: body.approvedPersonId || null,
      full_name: st.personnel.find((p) => p.person_id === body.approvedPersonId)?.full_name || null,
      is_active: 1,
      can_submit_department_shift: body.canSubmitDepartmentShift ? 1 : 0,
      must_change_password: 0,
    };
    st.users.push(created);
    appendMockAudit(st, 'USER_CREATE', 'USER', String(created.id));
    notifySandboxSubscribers();
    return { item: created, temporaryPassword: 'PreviewTemp#2026' } as T;
  }

  if (/^\/users\/(\d+)$/.test(pathOnly) && method === 'PUT') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const uid = Number(pathOnly.match(/^\/users\/(\d+)$/)![1]);
    const target = st.users.find((u) => u.id === uid);
    if (!target) throwPreviewError(404, 'USER_NOT_FOUND', 'ไม่พบบัญชีผู้ใช้งาน');
    target.display_name = body.displayName ?? target.display_name;
    target.role = body.role ?? target.role;
    target.approved_person_id = body.approvedPersonId !== undefined ? body.approvedPersonId : target.approved_person_id;
    target.full_name = target.approved_person_id
      ? st.personnel.find((p) => p.person_id === target.approved_person_id)?.full_name || target.full_name
      : null;
    if (body.isActive !== undefined) target.is_active = body.isActive ? 1 : 0;
    if (body.canSubmitDepartmentShift !== undefined) {
      target.can_submit_department_shift = body.canSubmitDepartmentShift ? 1 : 0;
    }
    appendMockAudit(st, 'USER_UPDATE', 'USER', String(uid));
    notifySandboxSubscribers();
    return { item: target } as T;
  }

  if (/^\/users\/(\d+)\/status$/.test(pathOnly) && method === 'PATCH') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const uid = Number(pathOnly.match(/^\/users\/(\d+)\/status$/)![1]);
    const target = st.users.find((u) => u.id === uid);
    if (!target) throwPreviewError(404, 'USER_NOT_FOUND', 'ไม่พบบัญชีผู้ใช้งาน');
    target.is_active = body.isActive ? 1 : 0;
    appendMockAudit(st, 'USER_UPDATE', 'USER', String(uid));
    notifySandboxSubscribers();
    return { item: target } as T;
  }

  if (/^\/users\/(\d+)\/reset-password$/.test(pathOnly) && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const uid = Number(pathOnly.match(/^\/users\/(\d+)\/reset-password$/)![1]);
    const target = st.users.find((u) => u.id === uid);
    if (!target) throwPreviewError(404, 'USER_NOT_FOUND', 'ไม่พบบัญชีผู้ใช้งาน');
    target.must_change_password = 1;
    appendMockAudit(st, 'USER_UPDATE', 'USER', String(uid));
    notifySandboxSubscribers();
    return {
      username: target.username,
      displayName: target.display_name,
      temporaryPassword: `SamReset#${uid}2026`,
    } as T;
  }

  if (pathOnly === '/users/bulk-candidates') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const linked = new Set(st.users.map((u) => u.approved_person_id).filter(Boolean));
    const existingUsernames = new Set(st.users.map((u) => String(u.username).toLowerCase()));
    const activePersonnel = st.personnel.filter((p) => Number(p.is_active ?? 1) === 1);
    const unlinked = activePersonnel.filter((p) => !linked.has(p.person_id));
    const items = unlinked.slice(0, 100).map((p) => {
      const suggestedUsername = String(p.person_id || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      return {
        personId: p.person_id,
        fullName: p.full_name,
        fingleId: p.fingle_id || null,
        departmentName: p.department_name,
        personnelTypeCode: p.personnel_type_code,
        personnelTypeName: p.personnel_type_name,
        suggestedUsername,
        usernameExists: existingUsernames.has(suggestedUsername),
      };
    });
    return {
      items,
      summary: {
        totalActivePersonnel: activePersonnel.length,
        alreadyLinkedCount: activePersonnel.length - unlinked.length,
        availableCandidateCount: unlinked.length,
      },
    } as T;
  }

  if (pathOnly === '/users/bulk-create' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const candidates: any[] = Array.isArray(body.candidates) ? body.candidates : [];
    const created: any[] = [];
    for (const c of candidates) {
      const nextUid = st.users.reduce((m, u) => Math.max(m, Number(u.id || 0)), 0) + 1;
      const newUser = {
        id: nextUid,
        username: String(c.username || c.personId).toLowerCase(),
        display_name: String(c.displayName || c.personId),
        role: c.role || body.defaultRole || 'GENERAL_USER',
        approved_person_id: c.personId,
        full_name: c.displayName || null,
        is_active: 1,
        can_submit_department_shift: 0,
        must_change_password: 1,
      };
      st.users.push(newUser);
      created.push({ personId: c.personId, username: newUser.username, id: newUser.id });
    }
    appendMockAudit(st, 'USERS_BULK_CREATED', 'USER', `count:${created.length}`);
    notifySandboxSubscribers();
    return {
      totalRequested: candidates.length,
      createdCount: created.length,
      failedCount: 0,
      created,
      failed: [],
    } as T;
  }

  if (pathOnly === '/system-logs') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const search = (qs.get('search') || '').trim().toLowerCase();
    const actor = qs.get('actor') || '';
    const action = qs.get('action') || '';
    const result = qs.get('result') || '';
    const date = qs.get('date') || '';
    const items = st.auditLogs.filter((l) => {
      if (actor && l.actor_username !== actor) return false;
      if (action && l.action !== action) return false;
      if (result && l.result !== result) return false;
      if (date && !String(l.created_at).startsWith(date)) return false;
      if (search && !`${l.action} ${l.actor_username} ${l.target_type}`.toLowerCase().includes(search)) return false;
      return true;
    });
    return { items: items.slice(0, Number(qs.get('limit') || 250)) } as T;
  }

  if (pathOnly === '/system/health-center') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const nowIso = new Date().toISOString();
    const datasetSummary = getMockDatasetSummary(st);
    const enabledScanners = st.scanners.filter((s) => Number(s.is_enabled ?? 1) === 1).length;
    const pendingAtt = st.attendanceItems.filter((a) => a.review_status === 'PENDING').length;
    const autoPaused = Boolean(st.automationPaused || st.automationEmergencyStop);
    const components = [
      {
        key: 'backend',
        labelThai: 'Backend API (Preview Sandbox)',
        status: 'HEALTHY',
        detailThai: 'ทำงานแบบ In-Memory Sandbox แยกขาดจาก Production อย่างสมบูรณ์',
        metrics: { mode: 'PREVIEW_SANDBOX', uptimeSeconds: 86400, nodeVersion: 'v22.14.0' },
      },
      {
        key: 'database',
        labelThai: 'ฐานข้อมูลจำลอง (Dev Mock Engine)',
        status: 'HEALTHY',
        detailThai: `มีบุคลากร ${st.personnel.length} คน และธุรกรรม ${datasetSummary.transactionCounts.totalTransactions.toLocaleString('th-TH')} รายการ`,
        metrics: { personnelCount: st.personnel.length, totalTransactions: datasetSummary.transactionCounts.totalTransactions, latencyMs: 2 },
      },
      {
        key: 'scanner',
        labelThai: `เครื่องสแกนจำลอง (${enabledScanners}/${st.scanners.length} เครื่อง)`,
        status: enabledScanners > 0 ? 'HEALTHY' : 'WARNING',
        detailThai: `เครื่องสแกนพร้อมใช้งาน ${enabledScanners} จาก ${st.scanners.length} เครื่อง`,
        metrics: { activeDevices: enabledScanners, totalDevices: st.scanners.length, rawScansCount: st.rawScans.length },
      },
      {
        key: 'automationEngine',
        labelThai: 'ระบบอัตโนมัติ (Automation Engine)',
        status: autoPaused ? 'WARNING' : 'HEALTHY',
        detailThai: autoPaused ? 'หยุด Scheduler ชั่วคราวใน Sandbox' : 'สแตนด์บายพร้อมใช้งาน (Event-Driven Sandbox)',
        metrics: { enabledRules: st.automationRules.filter((r) => r.enabled).length, totalRules: st.automationRules.length },
      },
      {
        key: 'backup',
        labelThai: 'ระบบสำรองและ Snapshot (Sandbox)',
        status: 'HEALTHY',
        detailThai: 'จำลองจุดตรวจสอบ Snapshot และความสมบูรณ์ไฟล์สำรอง (Read-Only)',
        metrics: { verifiedSnapshots: 2, backupFiles: 2 },
      },
      {
        key: 'hosoffice',
        labelThai: 'การเชื่อมต่อ HOSOffice (Sandbox)',
        status: 'HEALTHY',
        detailThai: 'จำลอง Dry-Run ปลอดภัย ไม่เชื่อมต่อฐานข้อมูล HOSOffice จริง',
        metrics: { syncLogs: st.hosofficeSyncLogs.length, pushBatches: st.hosofficePushBatches.length },
      },
      {
        key: 'processingBacklog',
        labelThai: 'คิวประมวลผลลงเวลา (Attendance Queue)',
        status: 'HEALTHY',
        detailThai: `รายการลงเวลาทั้งหมด ${st.attendanceItems.length} รายการ (รอ HR ตรวจ ${pendingAtt} รายการ)`,
        metrics: { totalAttendance: st.attendanceItems.length, pendingReview: pendingAtt },
      },
      {
        key: 'githubUpdater',
        labelThai: 'ศูนย์ตรวจสอบอัปเดต (Update Center)',
        status: 'HEALTHY',
        detailThai: 'Automatic Update: OFF · Web Update: DEFERRED · Production Hold: ON',
        metrics: { automaticUpdate: 'OFF', webUpdate: 'DEFERRED' },
      },
      {
        key: 'diskSpace',
        labelThai: 'พื้นที่จัดเก็บข้อมูล (Sandbox Storage)',
        status: 'HEALTHY',
        detailThai: 'พื้นที่จำลองพร้อมใช้งาน 120 GB (In-Memory Sandbox)',
        metrics: { freeGb: 120, usagePercent: 24 },
      },
    ];
    const healthyCount = components.filter((c) => c.status === 'HEALTHY').length;
    const warningCount = components.filter((c) => c.status === 'WARNING').length;
    const criticalCount = components.filter((c) => c.status === 'CRITICAL').length;
    return {
      overallStatus: criticalCount > 0 ? 'CRITICAL' : warningCount > 0 ? 'WARNING' : 'HEALTHY',
      checkedAt: nowIso,
      summary: {
        totalChecks: components.length,
        healthyCount,
        warningCount,
        criticalCount,
        unknownCount: 0,
        notConfiguredCount: 0,
      },
      components,
    } as T;
  }

  if (pathOnly === '/backup-recovery/status') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const nowIso = new Date().toISOString();
    return {
      lastBackupAt: nowIso,
      backupStatus: 'HEALTHY',
      sandboxMode: true,
      applicationSnapshots: {
        rollbackReady: true,
        snapshotRoot: 'D:\\Backups\\Sam_Att\\Snapshots (Preview Sandbox)',
        verifiedRollbackEligibleCount: 2,
        totalCount: 2,
        lastKnownGood: {
          snapshotName: 'snap-v2.0.0-lkg-sandbox',
        },
        manualRollbackCommand: '.\\Update.ps1 -Rollback',
      },
      databaseBackups: {
        recoveryReadiness: 'UNVERIFIED_FILE_ONLY',
        honestLimitationThai:
          'ข้อมูลไฟล์ .sql ด้านล่างเป็นรายการจำลองใน Preview Sandbox เท่านั้น ไม่ได้เข้าถึงหรือแก้ไขฐานข้อมูล Production จริง',
        backupDir: 'C:\\SamAttBackups\\MySQL (Preview Sandbox)',
        fileCount: 2,
        recoveryVerified: false,
        files: [
          {
            name: `sam_att_sandbox_${bkk.todayYmd}.sql`,
            sizeBytes: 2457600,
            modifiedAt: nowIso,
            checksumStatus: 'VERIFIED_MATCH',
            isOutdated: false,
          },
          {
            name: `sam_att_sandbox_${bkk.monthStartYmd}.sql`,
            sizeBytes: 2184500,
            modifiedAt: nowIso,
            checksumStatus: 'VERIFIED_MATCH',
            isOutdated: false,
          },
        ],
      },
    } as T;
  }

  // ── SYSTEM MANAGEMENT 6-GROUP CONSOLE & EFFECTIVE DATE POLICY ──────────────
  const canonical21Steps = [
    { stepNumber: 1, id: 'preflight_env', titleThai: 'ตรวจสอบสภาพแวดล้อมและความปลอดภัย', phase: 'PREFLIGHT' },
    { stepNumber: 2, id: 'verify_source', titleThai: 'ตรวจสอบแหล่งที่มาแพ็กเกจอัปเดต', phase: 'PREFLIGHT' },
    { stepNumber: 3, id: 'verify_manifest', titleThai: 'ตรวจความถูกต้อง Manifest และ Trust Anchor', phase: 'PREFLIGHT' },
    { stepNumber: 4, id: 'check_schema_diff', titleThai: 'วิเคราะห์ความเปลี่ยนแปลงฐานข้อมูล', phase: 'PREFLIGHT' },
    { stepNumber: 5, id: 'create_app_snapshot', titleThai: 'สร้าง Application Snapshot สำรอง', phase: 'BACKUP' },
    { stepNumber: 6, id: 'create_db_backup', titleThai: 'สำรองฐานข้อมูลพร้อมรหัสตรวจสอบ SHA-256', phase: 'BACKUP' },
    { stepNumber: 7, id: 'lock_maintenance', titleThai: 'ล็อกการเขียนงานเบื้องหลังชั่วคราว', phase: 'PREPARE' },
    { stepNumber: 8, id: 'extract_package', titleThai: 'แตกไฟล์แพ็กเกจอย่างปลอดภัย', phase: 'STAGE' },
    { stepNumber: 9, id: 'sync_dependencies', titleThai: 'ตรวจสอบและติดตั้ง Dependencies', phase: 'BUILD' },
    { stepNumber: 10, id: 'compile_backend', titleThai: 'คอมไพล์ Backend TypeScript', phase: 'BUILD' },
    { stepNumber: 11, id: 'build_frontend', titleThai: 'คอมไพล์ Frontend Bundle', phase: 'BUILD' },
    { stepNumber: 12, id: 'verify_artifacts', titleThai: 'ตรวจความครบถ้วนไฟล์หลัง Build', phase: 'BUILD' },
    { stepNumber: 13, id: 'apply_migrations', titleThai: 'รัน Database Migration ที่อนุมัติแล้ว', phase: 'MIGRATE' },
    { stepNumber: 14, id: 'verify_schema_integrity', titleThai: 'ตรวจความถูกต้องโครงสร้างฐานข้อมูล', phase: 'MIGRATE' },
    { stepNumber: 15, id: 'swap_release', titleThai: 'สลับไฟล์แอปพลิเคชันสู่เวอร์ชันใหม่', phase: 'DEPLOY' },
    { stepNumber: 16, id: 'restart_service', titleThai: 'รีสตาร์ท Windows Service / Runtime', phase: 'DEPLOY' },
    { stepNumber: 17, id: 'wait_port_4101', titleThai: 'รอระบบตอบสนองบนพอร์ตที่กำหนด', phase: 'VERIFY' },
    { stepNumber: 18, id: 'run_health_check', titleThai: 'ตรวจสอบ Health Endpoint', phase: 'VERIFY' },
    { stepNumber: 19, id: 'verify_monitor', titleThai: 'ยืนยัน SAM-MONITOR Heartbeat', phase: 'VERIFY' },
    { stepNumber: 20, id: 'mark_lkg', titleThai: 'บันทึก Last Known Good Snapshot', phase: 'FINALIZE' },
    { stepNumber: 21, id: 'audit_and_unlock', titleThai: 'บันทึก Audit Log และปลดล็อกระบบ', phase: 'FINALIZE' },
  ];

  const getEffectiveDatePolicyPayload = () => {
    const eff = sandboxEffectiveDateOverride || {
      effectiveDate: st.meta.dateRangeStart,
      hidePreEffectiveData: true,
      excludePreEffectiveProcessing: true,
    };
    const yearCe = Number(eff.effectiveDate.slice(0, 4)) || 2026;
    const preAtt = st.attendanceItems.filter((a) => a.work_date < eff.effectiveDate).length;
    const preShift = st.shiftAssignments.filter((s) => s.work_date < eff.effectiveDate).length;
    const preRaw = st.rawScans.filter((r) => String(r.canonical_bkk_time).slice(0, 10) < eff.effectiveDate).length;
    return {
      policy: {
        effectiveDate: eff.effectiveDate,
        hidePreEffectiveData: eff.hidePreEffectiveData,
        excludePreEffectiveProcessing: eff.excludePreEffectiveProcessing,
        effectiveDateThaiLabel: `${eff.effectiveDate} (Preview Sandbox)`,
        initialFiscalYearBe: yearCe + 543,
      },
      impact: {
        preEffectiveAttendanceCount: preAtt,
        preEffectiveShiftAssignmentCount: preShift,
        preEffectiveRawScanCount: preRaw,
        fromEffectiveAttendanceCount: Math.max(0, st.attendanceItems.length - preAtt),
      },
    };
  };

  if (pathOnly === '/management/overview') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const nowIso = new Date().toISOString();
    return {
      centralConfig: {
        layoutMode: 'SAM_DEV_V1_4_UNIFIED',
        applicationRoot: 'C:\\Sam_Att_V2 (Preview Sandbox)',
        privateRuntime: {
          activeNodeVersion: 'v22.14.0',
          privateRuntimePresent: true,
          nodeVersionCompatible: true,
        },
        paths: {
          centralConfigPath: 'C:\\Sam_Att_V2\\Config\\sam_att.config.json (Sandbox)',
          appDir: 'C:\\Sam_Att_V2\\App',
          configDir: 'C:\\Sam_Att_V2\\Config',
          runtimeNodeDir: 'C:\\Sam_Att_V2\\Runtime\\Node',
          serviceDir: 'C:\\Sam_Att_V2\\Service',
          certsDir: 'C:\\Sam_Att_V2\\Certs',
          stateDir: 'C:\\Sam_Att_V2\\State',
          logsDir: 'C:\\Sam_Att_V2\\Logs',
          updateDir: 'C:\\Sam_Att_V2\\Update',
          backupsDir: 'C:\\Sam_Att_V2\\Backups',
        },
        domains: {
          application: { dataMode: 'DEMO' },
          backup: {
            retentionCount: sandboxCentralConfig.retentionCount,
            externalDestination: sandboxCentralConfig.externalDestination,
            encryptionEnabled: sandboxCentralConfig.encryptionEnabled,
          },
          monitoring: { samMonitorEnabled: sandboxCentralConfig.samMonitorEnabled },
          logging: { level: sandboxCentralConfig.logLevel, retentionDays: 90 },
          update: { webUpdateEnabled: false, requireDetachedTrustAnchor: true },
          database: { passwordConfigured: true },
          security: { jwtSecretConfigured: true },
          github: { tokenConfigured: false, tokenMaskedHint: null },
          server: { windowsServiceName: 'Sam_Att_V2_Sandbox' },
        },
      },
      samMonitor: {
        overallStatus: 'HEALTHY',
        healthScore: 98,
        application: {
          environmentMode: 'DEMO',
          version: '2.0.0-sandbox',
          releaseId: 'v2.0.0-preview',
          manifestStatus: 'VALID',
          identityValid: true,
          uptimeSeconds: 86400,
        },
        database: { connected: true, latencyMs: 2 },
        storage: { diskFreeGb: 120 },
        runtime: { scannerSyncCliPresent: true },
        worker: {
          heartbeat: {
            heartbeatPresent: true,
            workerOnline: true,
            workerStatus: 'ONLINE',
            lastHeartbeatAt: nowIso,
          },
          queue: { pendingCount: 0 },
        },
        backup: {
          databaseReadiness: 'UNVERIFIED_FILE_ONLY',
          encryptionKeyConfigured: true,
        },
        automation: {
          persistenceHealthy: true,
          enabledRulesCount: st.automationRules.filter((r) => r.enabled).length,
          runningCount: 0,
          failedCount: 0,
        },
      },
      backups: {
        backupsRoot: 'C:\\Sam_Att_V2\\Backups (Preview Sandbox)',
        encryptionEnabled: sandboxCentralConfig.encryptionEnabled,
        counts: { application: 2, database: 2, full: 1 },
        items: [
          {
            relativePath: `full/sam_att_full_sandbox_${bkk.todayYmd}.zip.enc`,
            sizeBytes: 3145728,
            modifiedAt: nowIso,
            encrypted: true,
          },
          {
            relativePath: `database/sam_att_db_sandbox_${bkk.todayYmd}.sql.sha256`,
            sizeBytes: 2457600,
            modifiedAt: nowIso,
            encrypted: false,
          },
        ],
      },
      localPackages: {
        downloadsDir: 'C:\\Sam_Att_V2\\Update\\Downloads (Sandbox)',
        policyDir: 'C:\\Sam_Att_V2\\Update\\Policy (Sandbox)',
        packages: [],
      },
      migration: {
        discovery: { items: [] },
        cliCommands: {
          dryRunPlan: '.\\Migrate-SamAtt.ps1 -DryRun',
          executeLegacyToUnified: '.\\Migrate-SamAtt.ps1 -Execute',
        },
      },
      canonical21UpdateSteps: canonical21Steps,
    } as T;
  }

  if (pathOnly === '/management/config' && method === 'PATCH') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    if (body.backup) {
      if (body.backup.retentionCount !== undefined) sandboxCentralConfig.retentionCount = Number(body.backup.retentionCount);
      if (body.backup.externalDestination !== undefined) sandboxCentralConfig.externalDestination = String(body.backup.externalDestination);
      if (body.backup.encryptionEnabled !== undefined) sandboxCentralConfig.encryptionEnabled = Boolean(body.backup.encryptionEnabled);
    }
    if (body.monitoring && body.monitoring.samMonitorEnabled !== undefined) {
      sandboxCentralConfig.samMonitorEnabled = Boolean(body.monitoring.samMonitorEnabled);
    }
    if (body.logging && body.logging.level) {
      sandboxCentralConfig.logLevel = body.logging.level;
    }
    appendMockAudit(st, 'MANAGEMENT_CONFIG_UPDATE', 'SYSTEM_CONFIG', 'centralConfig');
    return {
      ok: true,
      saved: { savedAt: new Date().toISOString(), sandboxMode: true },
    } as T;
  }

  if (pathOnly === '/management/backups/verify' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    return {
      verified: true,
      relativePath: body.relativePath || 'full/sam_att_full_sandbox.zip.enc',
      sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      message: 'ตรวจสอบความสมบูรณ์ใน Preview Sandbox ผ่าน (ไม่แก้ไขไฟล์จริง)',
    } as T;
  }

  if (pathOnly === '/management/restore/preview' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    return {
      dryRunOnly: true,
      mode: body.mode || 'RestoreFull',
      relativePath: body.relativePath || 'full/sam_att_full_sandbox.zip.enc',
      steps: [
        '1. ตรวจสอบลายเซ็นและค่า SHA-256 ของไฟล์สำรองจำลอง',
        '2. ตรวจสอบพื้นที่ว่างและความเข้ากันได้ของ Schema',
        '3. โหมด Dry-Run Sandbox — ไม่มีการเขียนทับฐานข้อมูลจริง',
      ],
      cliCommand: `.\\Restore-SamAtt.ps1 -Mode ${body.mode || 'RestoreFull'} -Archive "${body.relativePath || 'archive.zip'}"`,
    } as T;
  }

  if (pathOnly === '/management/migration/plan' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    return {
      dryRunOnly: true,
      targetRoot: body.targetRoot || 'C:\\Sam_Att_V2',
      discovery: { items: [] },
      cliCommands: {
        dryRunPlan: '.\\Migrate-SamAtt.ps1 -DryRun',
        executeLegacyToUnified: '.\\Migrate-SamAtt.ps1 -Execute',
      },
      summaryThai: 'สร้างแผนจำลองการย้ายเซิร์ฟเวอร์เรียบร้อย (Dry-Run Sandbox)',
    } as T;
  }

  if (pathOnly === '/management/packages/local') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    return {
      downloadsDir: 'C:\\Sam_Att_V2\\Update\\Downloads (Preview Sandbox)',
      policyDir: 'C:\\Sam_Att_V2\\Update\\Policy (Preview Sandbox)',
      packages: [],
      canonical21UpdateSteps: canonical21Steps,
    } as T;
  }

  if (pathOnly === '/management/packages/inspect' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    return {
      inspection: {
        fileName: body.fileName || 'package.zip',
        valid: false,
        reasonThai: 'โหมด Preview Sandbox ไม่อนุญาตให้ติดตั้งแพ็กเกจอัปเดตจริง',
      },
    } as T;
  }

  if ((pathOnly === '/management/packages/upload' || pathOnly === '/management/packages/request-install') && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    return {
      ok: false,
      webUpdate: 'DEFERRED',
      automaticUpdate: false,
      message: 'โหมด Preview Sandbox ระงับการอัปโหลดและติดตั้งแพ็กเกจ Production (Web Update: DEFERRED)',
    } as T;
  }

  if (pathOnly === '/attendance/system-effective-date' && method === 'GET') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    return getEffectiveDatePolicyPayload() as T;
  }

  if (pathOnly === '/attendance/system-effective-date/preview' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const targetDate = String(body.systemEffectiveDate || st.meta.dateRangeStart);
    const preAtt = st.attendanceItems.filter((a) => a.work_date < targetDate).length;
    const preShift = st.shiftAssignments.filter((s) => s.work_date < targetDate).length;
    const preRaw = st.rawScans.filter((r) => String(r.canonical_bkk_time).slice(0, 10) < targetDate).length;
    const impact = {
      preEffectiveAttendanceCount: preAtt,
      preEffectiveShiftAssignmentCount: preShift,
      preEffectiveRawScanCount: preRaw,
      fromEffectiveAttendanceCount: Math.max(0, st.attendanceItems.length - preAtt),
    };
    return {
      systemEffectiveDate: targetDate,
      impact,
      ...impact,
    } as T;
  }

  if (pathOnly === '/attendance/system-effective-date' && method === 'PUT') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    sandboxEffectiveDateOverride = {
      effectiveDate: String(body.systemEffectiveDate || st.meta.dateRangeStart),
      hidePreEffectiveData: Boolean(body.hidePreEffectiveData),
      excludePreEffectiveProcessing: Boolean(body.excludePreEffectiveProcessing),
    };
    appendMockAudit(st, 'SYSTEM_EFFECTIVE_DATE_UPDATED', 'POLICY', sandboxEffectiveDateOverride.effectiveDate);
    return getEffectiveDatePolicyPayload() as T;
  }

  // ── AUTOMATION COMMAND CENTER ──────────────────────────────────────────────
  const buildAutomationSummaryPayload = () => {
    const nowIso = new Date().toISOString();
    const enabledCount = st.automationRules.filter((r) => Boolean(r.enabled ?? r.isEnabled)).length;
    const runningCount = st.automationJobs.filter((j) => j.status === 'RUNNING' || j.status === 'RETRYING').length;
    const queuedCount = st.automationJobs.filter((j) => j.status === 'QUEUED').length;
    const failedCount = st.automationJobs.filter((j) => j.status === 'FAILED').length;
    const successCount = st.automationJobs.filter((j) => j.status === 'SUCCESS' || j.status === 'COMPLETED').length;
    const finishedCount = successCount + failedCount;
    return {
      runningCount,
      queuedCount,
      failedCount,
      successCount,
      waitingApprovalCount: 0,
      terminationUnconfirmedCount: 0,
      enabledRulesCount: enabledCount,
      totalRulesCount: st.automationRules.length,
      enabledTaskRegistryCount: enabledCount,
      totalTaskRegistryCount: st.automationRules.length,
      successRatePercent: finishedCount > 0 ? Math.round((successCount / finishedCount) * 100) : 100,
      lastSuccessfulRunAt: st.automationJobs.find((j) => j.status === 'SUCCESS')?.finishedAt || nowIso,
      nextScheduledRunAt: null,
      automationCoveragePercent: 100,
      humanActionRequiredCount: 9,
      latestEventSequence: sandboxAutomationSeq,
      schedulerState: st.automationEmergencyStop ? 'EMERGENCY_STOP' : st.automationPaused ? 'PAUSED' : 'STANDBY',
      controlState: {
        schedulerPaused: Boolean(st.automationPaused),
        pausedBy: st.automationPaused ? buildPreviewAuthUser(activeRoleKey).username : null,
        pausedAt: st.automationPaused ? nowIso : null,
        pauseReason: st.automationPaused ? 'หยุดชั่วคราวใน Preview Sandbox' : null,
        emergencyStopActive: Boolean(st.automationEmergencyStop),
        emergencyStoppedBy: st.automationEmergencyStop ? buildPreviewAuthUser(activeRoleKey).username : null,
        emergencyStoppedAt: st.automationEmergencyStop ? nowIso : null,
        emergencyStopReason: st.automationEmergencyStop ? 'Emergency Stop (Preview Sandbox)' : null,
        schedulerHeartbeatAt: nowIso,
        maxConcurrency: 3,
      },
      persistenceHealth: {
        healthy: true,
        stateFilePath: 'In-Memory Preview Sandbox',
        storageMode: 'PREVIEW_SANDBOX',
        lastLoadStatus: 'OK',
        lastPersistError: null,
        quarantinedFilePath: null,
        unconfirmedLockCount: 0,
      },
      activeLocks: [],
      humanApprovalOnlyActions: [
        'HR_ATTENDANCE_APPROVAL',
        'HISTORICAL_ATTENDANCE_CORRECTION',
        'HOLIDAY_APPROVAL_APPLY',
        'SCANNER_CLOCK_ADJUSTMENT',
        'PERIOD_CLOSE_REOPEN',
        'HOSOFFICE_LIVE_PUSH',
        'PRODUCTION_SYSTEM_UPDATE',
        'PRODUCTION_ROLLBACK',
        'DATABASE_MIGRATION_OR_RESTORE',
      ],
      recentJobs: st.automationJobs,
    };
  };

  if (pathOnly === '/automation/rules') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    return {
      rules: st.automationRules,
      taskRegistry: st.automationRules,
      summary: buildAutomationSummaryPayload(),
    } as T;
  }

  if (pathOnly === '/automation/jobs' || pathOnly === '/automation/summary') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const summary = buildAutomationSummaryPayload();
    return {
      items: st.automationJobs,
      ...summary,
      summary,
    } as T;
  }

  if (pathOnly === '/automation/events') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const sinceSeq = Number(qs.get('sinceSequence') || 0);
    if (sandboxAutomationEvents.length === 0) {
      const nowIso = new Date().toISOString();
      sandboxAutomationEvents = [
        {
          eventId: 'evt-sandbox-1',
          sequence: 1,
          eventType: 'JOB_COMPLETED',
          jobId: st.automationJobs[0]?.jobId || 'mock-job-101',
          ruleKey: st.automationJobs[0]?.ruleKey || 'ATTENDANCE_AUTO_EVAL',
          stageId: 'completion',
          stageLabel: 'สรุปและบันทึก Audit',
          status: 'COMPLETED',
          timestamp: nowIso,
          durationMs: 403,
          itemCount: st.attendanceItems.length,
          errorCode: null,
          summary: 'ประมวลผลชุดข้อมูลจำลองสำเร็จ (Preview Sandbox)',
        },
        {
          eventId: 'evt-sandbox-2',
          sequence: 2,
          eventType: 'JOB_COMPLETED',
          jobId: st.automationJobs[1]?.jobId || 'mock-job-102',
          ruleKey: 'SYSTEM_HEALTH_DIAGNOSTICS',
          stageId: 'completion',
          stageLabel: 'สรุปและบันทึก Audit',
          status: 'COMPLETED',
          timestamp: nowIso,
          durationMs: 125,
          itemCount: 9,
          errorCode: null,
          summary: 'ตรวจสอบสุขภาพองค์ประกอบระบบครบ 9 รายการ (Preview Sandbox)',
        },
      ];
    }
    return {
      items: sandboxAutomationEvents.filter((e) => e.sequence > sinceSeq),
      latestSequence: sandboxAutomationSeq,
      serverTime: new Date().toISOString(),
    } as T;
  }

  if (pathOnly === '/automation/jobs/run' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    if (st.automationEmergencyStop) {
      throwPreviewError(409, 'EMERGENCY_STOP_ACTIVE', 'เปิดใช้งาน Emergency Stop อยู่ ไม่สามารถสั่งงานใหม่ได้');
    }
    const ruleKey = String(body.ruleKey || 'ATTENDANCE_AUTO_EVAL');
    const rule = st.automationRules.find((r) => r.ruleKey === ruleKey) || st.automationRules[0];
    const nowIso = new Date().toISOString();
    const jobId = `mock-job-${Date.now()}`;
    const job = {
      jobId,
      ruleKey: rule.ruleKey,
      labelThai: rule.labelThai,
      safetyClass: rule.safetyClass || 'CONTROLLED_AUTOMATION',
      lockGroup: rule.lockGroup || 'DEFAULT',
      status: 'SUCCESS',
      triggerMode: 'MANUAL',
      actorUsername: buildPreviewAuthUser(activeRoleKey).username,
      actorRole: activeRoleKey,
      currentStep: 'เสร็จสิ้นการทำงานใน Preview Sandbox',
      progressCurrent: 100,
      progressTotal: 100,
      progressPercent: 100,
      attemptCount: 1,
      maxRetries: rule.maxRetries ?? 2,
      queuedAt: nowIso,
      startedAt: nowIso,
      finishedAt: nowIso,
      errorCode: null,
      errorMessage: null,
      resultSummary: { messageThai: 'ดำเนินการสำเร็จ (Preview Sandbox)' },
      stages: [
        { stageId: 'preflight', order: 1, labelEn: 'Preflight', labelThai: 'ตรวจความพร้อม', status: 'COMPLETED', startedAt: nowIso, finishedAt: nowIso, durationMs: 25, itemCount: 1, summary: 'ผ่านเกณฑ์ความปลอดภัย Sandbox', errorCode: null },
        { stageId: 'acquisition', order: 2, labelEn: 'Data Acquisition', labelThai: 'รับเข้าข้อมูล', status: 'COMPLETED', startedAt: nowIso, finishedAt: nowIso, durationMs: 60, itemCount: 10, summary: 'อ่านข้อมูลจากชุดจำลอง', errorCode: null },
        { stageId: 'deduplication', order: 3, labelEn: 'Deduplication', labelThai: 'คัดกรองข้อมูลซ้ำ', status: 'COMPLETED', startedAt: nowIso, finishedAt: nowIso, durationMs: 18, itemCount: 10, summary: 'คัดกรองสำเร็จ', errorCode: null },
        { stageId: 'matching', order: 4, labelEn: 'Matching', labelThai: 'จับคู่บุคลากรและเวร', status: 'COMPLETED', startedAt: nowIso, finishedAt: nowIso, durationMs: 44, itemCount: 10, summary: 'จับคู่สำเร็จ', errorCode: null },
        { stageId: 'calculation', order: 5, labelEn: 'Calculation', labelThai: 'ประมวลผลและวิเคราะห์', status: 'COMPLETED', startedAt: nowIso, finishedAt: nowIso, durationMs: 52, itemCount: 10, summary: 'คำนวณสำเร็จ', errorCode: null },
        { stageId: 'completion', order: 6, labelEn: 'Completion', labelThai: 'สรุปและบันทึก Audit', status: 'COMPLETED', startedAt: nowIso, finishedAt: nowIso, durationMs: 15, itemCount: 10, summary: 'เสร็จสิ้นสมบูรณ์', errorCode: null },
      ],
      logs: [{ timestamp: nowIso, level: 'INFO', message: `สั่งรัน "${rule.labelThai}" สำเร็จ (Preview Sandbox)` }],
    };
    st.automationJobs.unshift(job);
    rule.lastRunAt = nowIso;
    rule.lastSuccessAt = nowIso;
    rule.lastStatus = 'SUCCESS';
    sandboxAutomationSeq += 1;
    sandboxAutomationEvents.push({
      eventId: `evt-sandbox-${sandboxAutomationSeq}`,
      sequence: sandboxAutomationSeq,
      eventType: 'JOB_COMPLETED',
      jobId,
      ruleKey: rule.ruleKey,
      stageId: 'completion',
      stageLabel: 'สรุปและบันทึก Audit',
      status: 'COMPLETED',
      timestamp: nowIso,
      durationMs: 214,
      itemCount: 10,
      errorCode: null,
      summary: `รัน "${rule.labelThai}" สำเร็จ (Preview Sandbox)`,
    });
    appendMockAudit(st, 'AUTOMATION_JOB_RUN', 'AUTOMATION', rule.ruleKey);
    notifySandboxSubscribers();
    return { status: 'SUCCESS', job } as T;
  }

  if (/^\/automation\/jobs\/([^/]+)\/retry$/.test(pathOnly) && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const origId = decodeURIComponent(pathOnly.match(/^\/automation\/jobs\/([^/]+)\/retry$/)![1]);
    const orig = st.automationJobs.find((j) => j.jobId === origId) || st.automationJobs[0];
    const nowIso = new Date().toISOString();
    const retried = {
      ...orig,
      jobId: `mock-job-retry-${Date.now()}`,
      status: 'SUCCESS',
      triggerMode: 'RETRY',
      retriedFromJobId: orig?.jobId || origId,
      queuedAt: nowIso,
      startedAt: nowIso,
      finishedAt: nowIso,
    };
    st.automationJobs.unshift(retried);
    return { job: retried } as T;
  }

  if (/^\/automation\/jobs\/([^/]+)\/(cancel|acknowledge-termination)$/.test(pathOnly) && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const m = pathOnly.match(/^\/automation\/jobs\/([^/]+)\/(cancel|acknowledge-termination)$/)!;
    const target = st.automationJobs.find((j) => j.jobId === decodeURIComponent(m[1])) || st.automationJobs[0];
    if (target) target.status = 'CANCELLED';
    return { status: 'CANCELLED', job: target, lockReleased: true } as T;
  }

  if (/^\/automation\/rules\/([^/]+)$/.test(pathOnly) && method === 'PUT') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const ruleKey = decodeURIComponent(pathOnly.match(/^\/automation\/rules\/([^/]+)$/)![1]);
    const rule = st.automationRules.find((r) => r.ruleKey === ruleKey);
    if (!rule) throwPreviewError(404, 'RULE_NOT_FOUND', 'ไม่พบกฎอัตโนมัติ');
    if (body.enabled !== undefined) {
      rule.enabled = Boolean(body.enabled);
      rule.isEnabled = Boolean(body.enabled);
    }
    if (body.intervalMinutes !== undefined) rule.intervalMinutes = Number(body.intervalMinutes);
    if (body.maxRetries !== undefined) rule.maxRetries = Number(body.maxRetries);
    if (body.timeoutMs !== undefined) rule.timeoutMs = Number(body.timeoutMs);
    rule.updatedAt = new Date().toISOString();
    rule.updatedBy = buildPreviewAuthUser(activeRoleKey).username;
    appendMockAudit(st, 'AUTOMATION_RULE_UPDATE', 'AUTOMATION', ruleKey);
    notifySandboxSubscribers();
    return { rule } as T;
  }

  if (pathOnly === '/automation/control/pause' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    st.automationPaused = true;
    return { ok: true } as T;
  }

  if (pathOnly === '/automation/control/resume' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    st.automationPaused = false;
    st.automationEmergencyStop = false;
    return { ok: true } as T;
  }

  if (pathOnly === '/automation/control/emergency-stop' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    st.automationEmergencyStop = true;
    st.automationPaused = true;
    return { ok: true, inFlightJobsCount: 0 } as T;
  }

  // ── DEPLOYMENT & UPDATE CENTER (SAFE SANDBOX — AUTOMATIC UPDATE OFF) ───────
  const buildDeploymentReadiness = () => ({
    canDeploy: false,
    canExecuteUpdate: false,
    checkedAt: new Date().toISOString(),
    blockingFailures: 0,
    blockingReasons: ['โหมด Preview Sandbox — ปิดการอัปเดต Production จริง'],
    warnings: 0,
    passedCount: 6,
    totalChecks: 6,
    checks: [
      { id: 'env_isolation', label: 'DEV / Preview Sandbox Isolation', status: 'PASS', blocking: false, detail: 'แยกขาดจาก Production Server และ Database จริง' },
      { id: 'auto_update_off', label: 'Automatic Update: OFF', status: 'PASS', blocking: false, detail: 'ปิดการอัปเดตอัตโนมัติตามนโยบาย SAM-DEV V1.4' },
      { id: 'web_update_deferred', label: 'Web Update: DEFERRED', status: 'PASS', blocking: false, detail: 'ระงับการสั่งอัปเดตจากหน้าเว็บ (HOLD)' },
      { id: 'schema_verified', label: 'Database Schema Integrity', status: 'PASS', blocking: false, detail: 'ไม่พบ Pending Migration ค้างอยู่' },
      { id: 'backup_policy', label: 'Backup & Rollback Snapshot', status: 'PASS', blocking: false, detail: 'มี Last Known Good Snapshot พร้อมใช้งาน' },
      { id: 'working_tree', label: 'Release Alignment', status: 'PASS', blocking: false, detail: 'ตรงกับรุ่นอนุมัติปัจจุบัน v2.0.0' },
    ],
  });

  if (pathOnly === '/deployment/status') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const nowIso = new Date().toISOString();
    return {
      repository: 'Sam_Att V2 Standalone (Preview Sandbox)',
      repositoryUrl: 'https://github.com/samchuk-hospital/sam_att_v2',
      branch: 'main',
      installedVersion: '2.0.0-dev-sandbox',
      currentVersion: '2.0.0-dev-sandbox',
      currentCommit: '952abf31a106648dfa25168bd0d081e4b6341aaf',
      currentCommitShort: '952abf31',
      automaticUpdate: false,
      webUpdateEnabled: false,
      webUpdate: 'DEFERRED',
      productionDeploymentHold: true,
      tokenConfigured: false,
      tokenMaskedHint: null,
      envFileExists: true,
      manualUpdateCommand: '.\\Update.ps1',
      manualRollbackCommand: '.\\Update.ps1 -Rollback',
      snapshotRootPolicy: 'D:\\Backups\\Sam_Att\\Snapshots (Preview Sandbox)',
      availableSnapshots: [
        {
          snapshotName: 'snap-v2.0.0-lkg-sandbox',
          snapshotDir: 'D:\\Backups\\Sam_Att\\Snapshots\\snap-v2.0.0-lkg-sandbox',
          createdAt: nowIso,
          commitBefore: '952abf31',
          targetCommit: '952abf31',
          version: '2.0.0-dev-sandbox',
          integrityStatus: 'VERIFIED',
          isLastKnownGood: true,
          rollbackApproved: true,
          dbCompatible: true,
          rollbackEligible: true,
        },
      ],
      eligibleForwardCandidates: [],
      history: [
        {
          id: 1,
          createdAt: nowIso,
          actorUsername: 'preview_admin',
          action: 'DEPLOYMENT_VERSION_CHECKED',
          status: 'SUCCESS',
          targetCommit: '952abf31',
          summary: 'ตรวจสอบความพร้อมใน Preview Sandbox (Automatic Update: OFF)',
        },
      ],
      activeJob: null,
      latestJob: null,
      canonical9Stages: [
        { stageNumber: 1, stageCode: 'PREFLIGHT', labelThai: '1. ตรวจสอบความพร้อม', status: 'PASS' },
        { stageNumber: 2, stageCode: 'SOURCE_VERIFY', labelThai: '2. ตรวจสอบแหล่งแพ็กเกจ', status: 'PASS' },
        { stageNumber: 3, stageCode: 'TRUST_ANCHOR', labelThai: '3. ตรวจสอบลายเซ็นและ Trust Anchor', status: 'PASS' },
        { stageNumber: 4, stageCode: 'SCHEMA_CHECK', labelThai: '4. ตรวจสอบโครงสร้างฐานข้อมูล', status: 'PASS' },
        { stageNumber: 5, stageCode: 'SNAPSHOT', labelThai: '5. สำรอง Snapshot ก่อนอัปเดต', status: 'PASS' },
        { stageNumber: 6, stageCode: 'BUILD', labelThai: '6. ติดตั้งและ Build แอปพลิเคชัน', status: 'PASS' },
        { stageNumber: 7, stageCode: 'DEPLOY', labelThai: '7. อัปเดตและรีสตาร์ทบริการ', status: 'SKIP' },
        { stageNumber: 8, stageCode: 'HEALTH_CHECK', labelThai: '8. ตรวจสุขภาพหลังอัปเดต', status: 'PASS' },
        { stageNumber: 9, stageCode: 'FINALIZE', labelThai: '9. สรุปผลและบันทึก Audit', status: 'PASS' },
      ],
      modeStatus: {
        modeA: { labelThai: 'Mode A · GitHub Release', enabled: false, reasonThai: 'Web Update: DEFERRED' },
        modeB: { labelThai: 'Mode B · Upload ZIP Release', enabled: false, reasonThai: 'Web Update: DEFERRED' },
        modeC: { labelThai: 'Mode C · Local Package', enabled: false, reasonThai: 'Web Update: DEFERRED' },
      },
      combinedPendingMigrations: [],
    } as T;
  }

  if (pathOnly === '/deployment/check-updates' && method === 'POST') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    const nowIso = new Date().toISOString();
    return {
      githubReachable: true,
      hasUpdates: false,
      approvedUpdateAvailable: false,
      statusLabelThai: 'ระบบเป็นเวอร์ชันปัจจุบันแล้ว (Preview Sandbox — Automatic Update: OFF)',
      branch: 'main',
      currentCommit: '952abf31',
      targetCommit: '952abf31',
      checkedAt: nowIso,
      eligibleForwardCandidates: [],
      appliedMigrations: ['001_init.sql', '002_shift_portal.sql', '003_sam_dev_v1_4.sql'],
      pendingMigrations: [],
      pendingMigrationDetails: [],
      checksumMismatches: [],
      migrationApprovalRequired: false,
      readiness: buildDeploymentReadiness(),
    } as T;
  }

  if (pathOnly === '/deployment/readiness') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    return buildDeploymentReadiness() as T;
  }

  if (pathOnly === '/deployment/progress') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    return { job: null } as T;
  }

  if (pathOnly === '/deployment/migrations') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    return {
      appliedMigrations: ['001_init.sql', '002_shift_portal.sql', '003_sam_dev_v1_4.sql'],
      pendingFiles: [],
      combinedPendingMigrations: [],
      pendingDetails: [],
      checksumMismatches: [],
      migrationApprovalRequired: false,
      git: {
        branch: 'main',
        currentCommit: '952abf31',
        targetCommit: '952abf31',
        hasUpdates: false,
      },
    } as T;
  }

  if (pathOnly === '/deployment/update-notification') {
    return { hasNotification: false, automaticUpdate: false, webUpdate: 'DEFERRED' } as T;
  }

  if (pathOnly === '/deployment/github-token') {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    return { ok: true, tokenConfigured: false, message: 'Preview Sandbox ไม่บันทึก GitHub Token จริง' } as T;
  }

  if (
    (pathOnly === '/deployment/rollback-app' ||
      pathOnly === '/deployment/run-bat' ||
      pathOnly === '/deployment/request-update') &&
    method === 'POST'
  ) {
    requirePreviewRole(st, ['ADMIN'], pathOnly);
    return {
      ok: false,
      automaticUpdate: false,
      webUpdate: 'DEFERRED',
      productionDeploymentHold: true,
      message: 'โหมด Preview Sandbox — ปิดการ Deploy / Rollback Production (Production Hold: ON)',
    } as T;
  }

  return {} as T;
}
