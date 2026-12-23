/**
 * ============================================================================
 * SAM_ATT V2 STANDALONE — DEV MOCK DATA ENGINE V1.0
 * ไฟล์: frontend/src/services/devMockDataEngine.ts
 * ============================================================================
 * กฎความปลอดภัยและการแยกสภาพแวดล้อม (Strict Environment Isolation):
 * - ทำงานเฉพาะใน Development / AI Studio Preview (Non-Production) เท่านั้น
 * - ห้ามเชื่อมต่อ Production Database / Production Scanner / HOSOffice จริง
 * - ห้ามนำไปใช้ใน Production Build (Fail-Closed: หาก isProduction=true หรือไม่ชัดเจน จะปฏิเสธทันที)
 * - ใช้ Seeded Random Generator + ข้อมูลบุคลากรไทยสมมุติ 100% เพื่อ Regression Testing
 */

import { getCurrentBangkokDateParts } from '../utils/thaiFormat.ts';

export type MockDatasetScale = 1000 | 5000 | 10000 | 50000;
export type MockDatasetScenario = 'NORMAL' | 'MIXED' | 'EDGE_CASES';
export type PreviewRoleKey =
  | 'ADMIN'
  | 'RESPONSIBLE_STAFF'
  | 'DEPT_SUBMITTER'
  | 'GENERAL_USER';

export interface MockEngineEnvironmentContext {
  isProduction: boolean;
  previewModeAvailable: boolean;
  source: string;
}

export class MockEngineIsolationError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

// Fail-closed by default until verified Non-Production runtime
let envContext: MockEngineEnvironmentContext = {
  isProduction: true,
  previewModeAvailable: false,
  source: 'UNINITIALIZED',
};

export function configureMockEngineEnvironment(ctx: MockEngineEnvironmentContext): void {
  envContext = { ...ctx };
}

export function canOperateMockEngine(): boolean {
  return envContext.isProduction === false && envContext.previewModeAvailable === true;
}

export function assertMockEngineAllowed(): void {
  if (!canOperateMockEngine()) {
    throw new MockEngineIsolationError(
      'PRODUCTION_ISOLATION_LOCKED',
      'ปฏิเสธการทำงานของ Dev Mock Data Engine: อนุญาตเฉพาะ Development / Preview Mode เท่านั้น (Fail-Closed)'
    );
  }
}

// Mulberry32 deterministic seeded PRNG
function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function addDaysYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function shiftMonthYm(ym: string, deltaMonths: number): string {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}`;
}

function daysInMonth(ym: string): number {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export interface DepartmentSpec {
  code: string;
  name: string;
  workGroup: string;
  headcount: number;
  positions: string[];
}

export const MOCK_DEPARTMENTS: DepartmentSpec[] = [
  { code: 'OPD01', name: 'งานผู้ป่วยนอก (OPD)', workGroup: 'กลุ่มการพยาบาล', headcount: 40, positions: ['พยาบาลวิชาชีพชำนาญการ', 'พยาบาลวิชาชีพปฏิบัติการ', 'ผู้ช่วยเหลือคนไข้', 'เจ้าพนักงานเวชสถิติ'] },
  { code: 'ER01', name: 'งานอุบัติเหตุและฉุกเฉิน (ER)', workGroup: 'กลุ่มการพยาบาล', headcount: 35, positions: ['พยาบาลวิชาชีพชำนาญการ', 'พยาบาลวิชาชีพปฏิบัติการ', 'เจ้าพนักงานฉุกเฉินการแพทย์', 'พนักงานเปล'] },
  { code: 'IPD01', name: 'หอผู้ป่วยในชาย', workGroup: 'กลุ่มการพยาบาล', headcount: 30, positions: ['พยาบาลวิชาชีพชำนาญการ', 'พยาบาลวิชาชีพปฏิบัติการ', 'ผู้ช่วยเหลือคนไข้'] },
  { code: 'IPD02', name: 'หอผู้ป่วยในหญิง', workGroup: 'กลุ่มการพยาบาล', headcount: 30, positions: ['พยาบาลวิชาชีพชำนาญการ', 'พยาบาลวิชาชีพปฏิบัติการ', 'ผู้ช่วยเหลือคนไข้'] },
  { code: 'ICU01', name: 'หอผู้ป่วยหนัก (ICU)', workGroup: 'กลุ่มการพยาบาล', headcount: 28, positions: ['พยาบาลวิชาชีพชำนาญการพิเศษ', 'พยาบาลวิชาชีพปฏิบัติการ', 'ผู้ช่วยเหลือคนไข้'] },
  { code: 'LR01', name: 'งานห้องคลอด', workGroup: 'กลุ่มการพยาบาล', headcount: 24, positions: ['พยาบาลวิชาชีพชำนาญการ', 'พยาบาลวิชาชีพปฏิบัติการ', 'ผู้ช่วยเหลือคนไข้'] },
  { code: 'OR01', name: 'งานห้องผ่าตัด', workGroup: 'กลุ่มการพยาบาล', headcount: 28, positions: ['พยาบาลวิชาชีพชำนาญการ', 'พยาบาลวิชาชีพปฏิบัติการ', 'พนักงานห้องผ่าตัด'] },
  { code: 'PHARM01', name: 'กลุ่มงานเภสัชกรรม', workGroup: 'กลุ่มภารกิจด้านบริการทุติยภูมิ', headcount: 30, positions: ['เภสัชกรชำนาญการ', 'เภสัชกรปฏิบัติการ', 'เจ้าพนักงานเภสัชกรรม'] },
  { code: 'LAB01', name: 'กลุ่มงานเทคนิคการแพทย์', workGroup: 'กลุ่มภารกิจด้านบริการทุติยภูมิ', headcount: 25, positions: ['นักเทคนิคการแพทย์ชำนาญการ', 'นักเทคนิคการแพทย์ปฏิบัติการ', 'เจ้าพนักงานวิทยาศาสตร์การแพทย์'] },
  { code: 'XRAY01', name: 'งานรังสีวิทยา', workGroup: 'กลุ่มภารกิจด้านบริการทุติยภูมิ', headcount: 20, positions: ['นักรังสีการแพทย์', 'เจ้าพนักงานรังสีการแพทย์'] },
  { code: 'DENT01', name: 'กลุ่มงานทันตกรรม', workGroup: 'กลุ่มภารกิจด้านบริการปฐมภูมิ', headcount: 20, positions: ['ทันตแพทย์ชำนาญการ', 'เจ้าพนักงานทันตสาธารณสุข', 'ผู้ช่วยทันตแพทย์'] },
  { code: 'ADM01', name: 'กลุ่มงานบริหารทั่วไป', workGroup: 'กลุ่มงานบริหารทั่วไป', headcount: 40, positions: ['นักทรัพยากรบุคคลชำนาญการ', 'นักวิชาการคอมพิวเตอร์', 'เจ้าพนักงานการเงินและบัญชี', 'พนักงานธุรการ'] },
];

export const MOCK_PERSONNEL_TYPES = [
  { code: 'CIV', name: 'ข้าราชการ', defaultShiftCode: 'M' },
  { code: 'EMP', name: 'พนักงานกระทรวงสาธารณสุข', defaultShiftCode: 'M' },
  { code: 'GOV', name: 'พนักงานราชการ', defaultShiftCode: 'M' },
  { code: 'TMP', name: 'ลูกจ้างชั่วคราว', defaultShiftCode: 'M' },
];

export const MOCK_SHIFTS = [
  { id: 1, shift_code: 'M', shift_name: 'เวรเช้า (08:30–16:30)', shift_category: 'REGULAR', start_time: '08:30:00', end_time: '16:30:00', grace_minutes: 15, cutoff_time: '23:59:00', is_overnight: 0, is_cross_midnight: 0, color_hex: '#6D28D9', is_active: 1 },
  { id: 2, shift_code: 'A', shift_name: 'เวรบ่าย (16:00–00:00)', shift_category: 'SHIFT', start_time: '16:00:00', end_time: '00:00:00', grace_minutes: 15, cutoff_time: '02:00:00', is_overnight: 0, is_cross_midnight: 0, color_hex: '#D97706', is_active: 1 },
  { id: 3, shift_code: 'N', shift_name: 'เวรดึก (00:00–08:30)', shift_category: 'SHIFT', start_time: '00:00:00', end_time: '08:30:00', grace_minutes: 15, cutoff_time: '11:00:00', is_overnight: 1, is_cross_midnight: 1, color_hex: '#4C1D95', is_active: 1 },
  { id: 4, shift_code: 'O', shift_name: 'วันหยุด / OFF', shift_category: 'OFF', start_time: '00:00:00', end_time: '00:00:00', grace_minutes: 0, cutoff_time: null, is_overnight: 0, is_cross_midnight: 0, color_hex: '#64748B', is_active: 1 },
  { id: 5, shift_code: 'SP', shift_name: 'เวรเสริมพิเศษ (08:30–20:30)', shift_category: 'OVERTIME', start_time: '08:30:00', end_time: '20:30:00', grace_minutes: 15, cutoff_time: '23:59:00', is_overnight: 0, is_cross_midnight: 0, color_hex: '#0D9488', is_active: 1 },
  { id: 6, shift_code: 'BD', shift_name: 'เวรควบ บ่าย-ดึก (16:00–08:30)', shift_category: 'SHIFT', start_time: '16:00:00', end_time: '08:30:00', grace_minutes: 15, cutoff_time: '11:00:00', is_overnight: 1, is_cross_midnight: 1, color_hex: '#7C3AED', is_active: 1 },
];

export const MOCK_SCANNERS = [
  { id: 1, machine_no: 1, device_name: 'เครื่องสแกน 1 อาคารผู้ป่วยนอก (OPD)', location_name: 'โถงชั้น 1 อาคาร OPD', ip_address: '192.0.2.11', device_port: 4370, is_enabled: 1, is_active: 1, last_sync_status: 'SUCCESS' },
  { id: 2, machine_no: 2, device_name: 'เครื่องสแกน 2 ตึกอุบัติเหตุ-ฉุกเฉิน (ER)', location_name: 'ทางเข้าห้องฉุกเฉิน ER', ip_address: '192.0.2.12', device_port: 4370, is_enabled: 1, is_active: 1, last_sync_status: 'SUCCESS' },
  { id: 3, machine_no: 3, device_name: 'เครื่องสแกน 3 อาคารอำนวยการ', location_name: 'หน้าสำนักงาน HR ชั้น 2', ip_address: '192.0.2.13', device_port: 4370, is_enabled: 1, is_active: 1, last_sync_status: 'SUCCESS' },
];

// Realistic fictional Thai names (100% synthetic)
const THAI_PREFIXES_F = ['นางสาว', 'นาง'];
const THAI_PREFIXES_M = ['นาย'];
const THAI_FIRST_F = [
  'ณัฐธิดา', 'สุภาพร', 'พิมพ์ชนก', 'ศิริลักษณ์', 'กัญญารัตน์', 'ปิยะพร', 'อรุณี', 'วรรณิภา',
  'ชุติมา', 'นันทนา', 'ธิดารัตน์', 'จิราพร', 'ภัทราภรณ์', 'สิริพร', 'มยุรี', 'รัตนาพร',
  'เบญจมาศ', 'วราภรณ์', 'กมลชนก', 'อภิญญา', 'สุธาสินี', 'ปวีณา', 'ฉัตรสุดา', 'ดวงกมล',
];
const THAI_FIRST_M = [
  'ธนกฤต', 'กิตติพงษ์', 'ภูมิพัฒน์', 'ธีรศักดิ์', 'พงศกร', 'ณัฐพล', 'วรากร', 'อาทิตย์',
  'อนุชา', 'ชัยวัฒน์', 'สมเกียรติ', 'ประวิทย์', 'ศักดิ์ดา', 'วีระพงษ์', 'สุรชัย', 'นพดล',
  'ปิยวัฒน์', 'เอกลักษณ์', 'จักรพันธ์', 'ภาณุวัฒน์', 'พิเชษฐ์', 'อรรถพล',
];
const THAI_LAST_NAMES = [
  'สุขสวัสดิ์', 'วงศ์สุวรรณ', 'แสนดี', 'จันทร์เพ็ญ', 'ดวงใจ', 'ใจงาม', 'ศรีวิไล', 'รุ่งเรือง',
  'แก้วมณี', 'ทองคำ', 'บุญมี', 'พิทักษ์กุล', 'เจริญสุข', 'สมหวัง', 'มั่งมี', 'พูลทรัพย์',
  'อินทรีย์', 'แสงทอง', 'เพชรรัตน์', 'นวลจันทร์', 'สายชล', 'มั่นคง', 'วัฒนา', 'สุวรรณภูมิ',
  'ชาญชัย', 'ประเสริฐ', 'สวัสดิ์มงคล', 'อรุณรุ่ง', 'เกียรติกุล', 'สมบูรณ์ทรัพย์',
];

export interface MockSubmissionBatch {
  id: number;
  periodYm: string;
  departmentCode: string;
  departmentName: string;
  revisionNo: number;
  submittedByUsername: string;
  fileName: string;
  fileSizeBytes: number;
  status: string;
  processingStatus: string;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  newShiftsCount: number;
  replacedShiftsCount: number;
  unchangedCount: number;
  protectedCount: number;
  processedAt: string | null;
  submittedAt: string | null;
  confirmedAt: string | null;
  confirmedBy: string | null;
  createdAt: string | null;
  items: any[];
}

export interface DevMockEngineState {
  meta: {
    seed: number;
    scale: MockDatasetScale;
    scenario: MockDatasetScenario;
    generatedAt: string;
    cleared: boolean;
    periodMonths: string[];
    dateRangeStart: string;
    dateRangeEnd: string;
  };
  // Master data
  personnel: any[];
  mappingHistory: any[];
  shifts: any[];
  personnelTypeRules: any[];
  scanners: any[];
  holidays: any[];
  users: any[];
  // Relational transaction pools
  rawScans: any[];
  shiftAssignments: any[];
  attendanceItems: any[];
  deptSubmissions: MockSubmissionBatch[];
  hosofficeSyncLogs: any[];
  hosofficePushBatches: any[];
  auditLogs: any[];
  // Operational / workflow supporting state
  syncRuns: any[];
  completenessRuns: any[];
  hrBatchRunId: number;
  hrConfirmRuns: any[];
  periodStates: Record<string, { status: string; closedAt: string | null; closedBy: string | null; reopenedReason: string | null }>;
  periodHistory: any[];
  attendanceNotesById: Record<number, any[]>;
  attendanceReviewHistoryById: Record<number, any[]>;
  automationRules: any[];
  automationJobs: any[];
  automationPaused: boolean;
  automationEmergencyStop?: boolean;
  notifications: any[];
  // Staging unmatched / invalid samples (isolated so relational integrity remains clean)
  stagingAnomalies: any[];
}

const SCALE_DISTRIBUTIONS: Record<
  MockDatasetScale,
  {
    rawScans: number;
    shiftAssignments: number;
    attendanceRecords: number;
    submissionRecords: number;
    hosofficeRecords: number;
    auditLogs: number;
  }
> = {
  1000: { rawScans: 500, shiftAssignments: 300, attendanceRecords: 100, submissionRecords: 40, hosofficeRecords: 30, auditLogs: 30 },
  5000: { rawScans: 2500, shiftAssignments: 1500, attendanceRecords: 500, submissionRecords: 200, hosofficeRecords: 150, auditLogs: 150 },
  10000: { rawScans: 5000, shiftAssignments: 3000, attendanceRecords: 1000, submissionRecords: 400, hosofficeRecords: 300, auditLogs: 300 },
  50000: { rawScans: 25000, shiftAssignments: 15000, attendanceRecords: 5000, submissionRecords: 2000, hosofficeRecords: 1500, auditLogs: 1500 },
};

export const DEFAULT_MOCK_SEED = 25691222;
export const DEFAULT_MOCK_SCALE: MockDatasetScale = 5000;
export const DEFAULT_MOCK_SCENARIO: MockDatasetScenario = 'MIXED';

export function buildMockDataset(params?: {
  seed?: number;
  scale?: MockDatasetScale;
  scenario?: MockDatasetScenario;
}): DevMockEngineState {
  const seed = params?.seed ?? DEFAULT_MOCK_SEED;
  const scale: MockDatasetScale = params?.scale ?? DEFAULT_MOCK_SCALE;
  const scenario: MockDatasetScenario = params?.scenario ?? DEFAULT_MOCK_SCENARIO;
  const dist = SCALE_DISTRIBUTIONS[scale] || SCALE_DISTRIBUTIONS[5000];
  const rng = createSeededRng(seed);

  const bkk = getCurrentBangkokDateParts();
  const currentYm = bkk.currentYearMonth;
  const prevYm1 = shiftMonthYm(currentYm, -1);
  const prevYm2 = shiftMonthYm(currentYm, -2);
  const periodMonths = [prevYm2, prevYm1, currentYm];
  const dateRangeStart = `${prevYm2}-01`;
  const dateRangeEnd = bkk.todayYmd >= `${currentYm}-01` ? bkk.todayYmd : bkk.monthEndYmd;
  const nowIso = new Date().toISOString();

  // Enumerate all dates across >= 3 months (from prevYm2-01 up to max(todayYmd, currentYm-end))
  const allDates: string[] = [];
  for (const ym of periodMonths) {
    const dim = daysInMonth(ym);
    for (let day = 1; day <= dim; day++) {
      const ymd = `${ym}-${pad2(day)}`;
      if (ymd <= bkk.monthEndYmd) allDates.push(ymd);
    }
  }
  const pastOrTodayDates = allDates.filter((d) => d <= bkk.todayYmd);
  const usablePastDates = pastOrTodayDates.length > 0 ? pastOrTodayDates : allDates;

  // ── 1. MASTER DATA: 350 Synthetic Thai Personnel ──────────────────────────
  const personnel: any[] = [];
  const mappingHistory: any[] = [];
  let pNum = 1001;
  for (const dept of MOCK_DEPARTMENTS) {
    for (let i = 0; i < dept.headcount; i++) {
      const idx = pNum - 1001;
      const personId = `SAM-${pNum}`;
      const isFemale = rng() < 0.72;
      const prefix = isFemale
        ? THAI_PREFIXES_F[Math.floor(rng() * THAI_PREFIXES_F.length)]
        : THAI_PREFIXES_M[0];
      const firstName = isFemale
        ? THAI_FIRST_F[Math.floor(rng() * THAI_FIRST_F.length)]
        : THAI_FIRST_M[Math.floor(rng() * THAI_FIRST_M.length)];
      const lastName = THAI_LAST_NAMES[Math.floor(rng() * THAI_LAST_NAMES.length)];
      const fullName = `${prefix}${firstName} ${lastName}`;
      const pt = MOCK_PERSONNEL_TYPES[idx % MOCK_PERSONNEL_TYPES.length];
      const pos = dept.positions[idx % dept.positions.length];

      // Controlled mapping issues for testing HR mapping tab without corrupting 350 records
      let fingleId: string | null = String(pNum);
      let mappingStatus = 'VALID';
      let mappingIssueDetail: string | null = null;
      if (scenario !== 'NORMAL') {
        if (pNum === 1348 || pNum === 1349) {
          fingleId = null;
          mappingStatus = 'EMPTY_FINGLE_ID';
          mappingIssueDetail = 'ยังไม่ได้ระบุรหัสสแกนนิ้ว (FINGLE_ID) ในทะเบียน HOSOffice';
        } else if (pNum === 1350) {
          fingleId = '1347';
          mappingStatus = 'DUPLICATE_FINGLE_ID';
          mappingIssueDetail = 'รหัสสแกน 1347 ซ้ำซ้อนกับบุคลากร SAM-1347';
        }
      }

      const row = {
        id: idx + 1,
        person_id: personId,
        fingle_id: fingleId,
        full_name: fullName,
        position_name: pos,
        department_code: dept.code,
        department_name: dept.name,
        work_group_name: dept.workGroup,
        personnel_type_code: pt.code,
        personnel_type_name: pt.name,
        mapping_status: mappingStatus,
        mapping_issue_detail: mappingIssueDetail,
        effective_from: dateRangeStart,
        is_active: 1,
      };
      personnel.push(row);

      if (idx < 25 || mappingStatus !== 'VALID') {
        mappingHistory.push({
          id: mappingHistory.length + 1,
          person_id: personId,
          full_name: fullName,
          fingle_id: fingleId,
          effective_from: dateRangeStart,
          effective_to: null,
          unmatched_before_effective_count: mappingStatus === 'EMPTY_FINGLE_ID' ? 3 : 0,
          earliest_unmatched_date: mappingStatus === 'EMPTY_FINGLE_ID' ? addDaysYmd(bkk.todayYmd, -5) : null,
          latest_unmatched_date: mappingStatus === 'EMPTY_FINGLE_ID' ? addDaysYmd(bkk.todayYmd, -1) : null,
          conflict_state: mappingStatus === 'DUPLICATE_FINGLE_ID' ? 'DUPLICATE_FINGLE_ID' : 'OK',
          retroactive_adjusted_by: null,
          original_effective_from: dateRangeStart,
          retroactive_reason: null,
        });
      }
      pNum++;
    }
  }

  const validPersonnel = personnel.filter((p) => p.mapping_status === 'VALID');
  const personnelById = new Map<string, any>(personnel.map((p) => [p.person_id, p]));
  const shifts = MOCK_SHIFTS.map((s) => ({ ...s }));
  const shiftById = new Map<number, any>(shifts.map((s) => [s.id, s]));

  const personnelTypeRules = MOCK_PERSONNEL_TYPES.map((pt, i) => ({
    id: i + 1,
    personnel_type_code: pt.code,
    personnel_type_name: pt.name,
    default_shift_id: 1,
    shift_code: pt.defaultShiftCode,
    shift_name: 'เวรเช้า (08:30–16:30)',
    work_days_json: JSON.stringify([1, 2, 3, 4, 5]),
    is_enabled: 1,
  }));

  const scanners = MOCK_SCANNERS.map((sc) => ({
    ...sc,
    last_success_at: nowIso,
  }));

  // Hospital holidays across the 3-month window
  const holidays = [
    {
      id: 1,
      holiday_date: `${prevYm2}-13`,
      holiday_name: 'วันคล้ายวันสวรรคต (จำลอง)',
      category: 'NATIONAL',
      scope_type: 'ALL',
      department_name: null,
      person_id: null,
      override_policy: 'EXEMPT',
      source_name: 'ปฏิทินวันหยุดตัวอย่าง (Dev Mock)',
      approval_status: 'APPROVED',
      announcement_ref: 'MOCK-HOL-01',
      notes: 'ข้อมูลวันหยุดจำลองสำหรับทดสอบ',
      is_active: 1,
    },
    {
      id: 2,
      holiday_date: `${prevYm2}-23`,
      holiday_name: 'วันปิยมหาราช (จำลอง)',
      category: 'NATIONAL',
      scope_type: 'ALL',
      department_name: null,
      person_id: null,
      override_policy: 'WORK_WITH_OT',
      source_name: 'ปฏิทินวันหยุดตัวอย่าง (Dev Mock)',
      approval_status: 'APPROVED',
      announcement_ref: 'MOCK-HOL-02',
      notes: 'หน่วยงานเวร 24 ชม. คิดค่าล่วงเวลา',
      is_active: 1,
    },
    {
      id: 3,
      holiday_date: `${prevYm1}-05`,
      holiday_name: 'วันหยุดประจำเดือนก่อนหน้า (จำลอง)',
      category: 'NATIONAL',
      scope_type: 'ALL',
      department_name: null,
      person_id: null,
      override_policy: 'EXEMPT',
      source_name: 'ปฏิทินวันหยุดตัวอย่าง (Dev Mock)',
      approval_status: 'APPROVED',
      announcement_ref: 'MOCK-HOL-03',
      notes: null,
      is_active: 1,
    },
    {
      id: 4,
      holiday_date: `${currentYm}-05`,
      holiday_name: 'วันชาติ / วันพ่อแห่งชาติ',
      category: 'NATIONAL',
      scope_type: 'ALL',
      department_name: null,
      person_id: null,
      override_policy: 'WORK_WITH_OT',
      source_name: 'ปฏิทินวันหยุดตัวอย่าง (Dev Mock)',
      approval_status: 'APPROVED',
      announcement_ref: 'MOCK-HOL-04',
      notes: null,
      is_active: 1,
    },
    {
      id: 5,
      holiday_date: `${currentYm}-10`,
      holiday_name: 'วันรัฐธรรมนูญ',
      category: 'NATIONAL',
      scope_type: 'ALL',
      department_name: null,
      person_id: null,
      override_policy: 'EXEMPT',
      source_name: 'ปฏิทินวันหยุดตัวอย่าง (Dev Mock)',
      approval_status: 'APPROVED',
      announcement_ref: 'MOCK-HOL-05',
      notes: null,
      is_active: 1,
    },
  ];
  const holidayDateSet = new Set(holidays.map((h) => h.holiday_date));

  const users = [
    { id: 1, username: 'preview_admin', display_name: 'ผู้ดูแลระบบ (Preview Sandbox)', role: 'ADMIN', approved_person_id: 'SAM-1311', full_name: personnelById.get('SAM-1311')?.full_name, is_active: 1, can_submit_department_shift: 0, must_change_password: 0 },
    { id: 2, username: 'preview_hr', display_name: 'เจ้าหน้าที่ HR (Preview Sandbox)', role: 'RESPONSIBLE_STAFF', approved_person_id: 'SAM-1312', full_name: personnelById.get('SAM-1312')?.full_name, is_active: 1, can_submit_department_shift: 0, must_change_password: 0 },
    { id: 3, username: 'preview_opd_head', display_name: 'หัวหน้างานผู้ป่วยนอก OPD', role: 'GENERAL_USER', approved_person_id: 'SAM-1001', full_name: personnel[0].full_name, is_active: 1, can_submit_department_shift: 1, must_change_password: 0 },
    { id: 4, username: 'preview_er_head', display_name: 'หัวหน้างาน ER', role: 'GENERAL_USER', approved_person_id: 'SAM-1041', full_name: personnel[40].full_name, is_active: 1, can_submit_department_shift: 1, must_change_password: 0 },
    { id: 5, username: 'preview_user', display_name: 'บุคลากรทั่วไป (ไม่มีสิทธิ์ส่งเวร)', role: 'GENERAL_USER', approved_person_id: 'SAM-1002', full_name: personnel[1].full_name, is_active: 1, can_submit_department_shift: 0, must_change_password: 0 },
    { id: 6, username: 'hr_reviewer_02', display_name: 'นักทรัพยากรบุคคล (ตรวจเวร)', role: 'RESPONSIBLE_STAFF', approved_person_id: 'SAM-1313', full_name: personnelById.get('SAM-1313')?.full_name, is_active: 1, can_submit_department_shift: 0, must_change_password: 0 },
  ];

  // ── 2. RELATIONAL TRANSACTIONS: Shift Assignments (1,500 at default) ─────
  const shiftAssignments: any[] = [];
  const assignmentByPersonDate = new Map<string, any>();

  // Guarantee today has deterministic coverage across departments first
  for (let i = 0; i < Math.min(80, validPersonnel.length) && shiftAssignments.length < dist.shiftAssignments; i++) {
    const p = validPersonnel[i];
    const shId = (i % 3) + 1; // M, A, N
    const sh = shiftById.get(shId)!;
    const key = `${p.person_id}::${bkk.todayYmd}`;
    if (!assignmentByPersonDate.has(key)) {
      const rec = {
        id: shiftAssignments.length + 1,
        person_id: p.person_id,
        full_name: p.full_name,
        department_code: p.department_code,
        department_name: p.department_name,
        work_group_name: p.work_group_name,
        personnel_type_code: p.personnel_type_code,
        personnel_type_name: p.personnel_type_name,
        work_date: bkk.todayYmd,
        shift_id: sh.id,
        shift_code: sh.shift_code,
        shift_name: sh.shift_name,
        start_time: sh.start_time,
        end_time: sh.end_time,
        is_cross_midnight: sh.is_cross_midnight,
        color_hex: sh.color_hex,
        status: 'ASSIGNED',
      };
      shiftAssignments.push(rec);
      assignmentByPersonDate.set(key, rec);
    }
  }

  // Ensure SAM-1001 & SAM-1002 have rich current-month shifts so Personal Dashboard / MyAttendance shine
  for (let dOffset = -15; dOffset <= 5 && shiftAssignments.length < dist.shiftAssignments; dOffset++) {
    const ymd = addDaysYmd(bkk.todayYmd, dOffset);
    if (ymd < dateRangeStart) continue;
    for (const pid of ['SAM-1001', 'SAM-1002']) {
      if (shiftAssignments.length >= dist.shiftAssignments) break;
      const key = `${pid}::${ymd}`;
      if (assignmentByPersonDate.has(key)) continue;
      const p = personnelById.get(pid)!;
      const shId = Math.abs(dOffset) % 7 === 0 ? 4 : (Math.abs(dOffset) % 3) + 1;
      const sh = shiftById.get(shId)!;
      const rec = {
        id: shiftAssignments.length + 1,
        person_id: p.person_id,
        full_name: p.full_name,
        department_code: p.department_code,
        department_name: p.department_name,
        work_group_name: p.work_group_name,
        personnel_type_code: p.personnel_type_code,
        personnel_type_name: p.personnel_type_name,
        work_date: ymd,
        shift_id: sh.id,
        shift_code: sh.shift_code,
        shift_name: sh.shift_name,
        start_time: sh.start_time,
        end_time: sh.end_time,
        is_cross_midnight: sh.is_cross_midnight,
        color_hex: sh.color_hex,
        status: 'ASSIGNED',
      };
      shiftAssignments.push(rec);
      assignmentByPersonDate.set(key, rec);
    }
  }

  // Fill remaining shiftAssignments across all 3 months & 350 personnel
  let guardIter = 0;
  while (shiftAssignments.length < dist.shiftAssignments && guardIter < dist.shiftAssignments * 8) {
    guardIter++;
    const p = personnel[Math.floor(rng() * personnel.length)];
    const ymd = allDates[Math.floor(rng() * allDates.length)];
    const key = `${p.person_id}::${ymd}`;
    if (assignmentByPersonDate.has(key)) continue;
    const roll = rng();
    const shId = roll < 0.5 ? 1 : roll < 0.75 ? 2 : roll < 0.9 ? 3 : roll < 0.96 ? 4 : 5;
    const sh = shiftById.get(shId)!;
    const rec = {
      id: shiftAssignments.length + 1,
      person_id: p.person_id,
      full_name: p.full_name,
      department_code: p.department_code,
      department_name: p.department_name,
      work_group_name: p.work_group_name,
      personnel_type_code: p.personnel_type_code,
      personnel_type_name: p.personnel_type_name,
      work_date: ymd,
      shift_id: sh.id,
      shift_code: sh.shift_code,
      shift_name: sh.shift_name,
      start_time: sh.start_time,
      end_time: sh.end_time,
      is_cross_midnight: sh.is_cross_midnight,
      color_hex: sh.color_hex,
      status: 'ASSIGNED',
    };
    shiftAssignments.push(rec);
    assignmentByPersonDate.set(key, rec);
  }

  // ── 3. RELATIONAL TRANSACTIONS: Attendance Records (500 at default) ──────
  const attendanceItems: any[] = [];
  const attendanceNotesById: Record<number, any[]> = {};
  const attendanceReviewHistoryById: Record<number, any[]> = {};

  const anomalyThreshold =
    scenario === 'NORMAL' ? 0.08 : scenario === 'EDGE_CASES' ? 0.45 : 0.24;

  // Prefer past or today non-OFF assignments for attendance evaluation
  const eligibleAssignments = shiftAssignments.filter(
    (sa) => sa.shift_code !== 'O' && sa.work_date <= bkk.todayYmd
  );

  for (let i = 0; i < dist.attendanceRecords; i++) {
    const sa =
      eligibleAssignments[i] ||
      shiftAssignments[i % shiftAssignments.length];
    const p = personnelById.get(sa.person_id)!;
    const sh = shiftById.get(sa.shift_id)!;
    const isClosedPeriod = sa.work_date.startsWith(prevYm2);
    const isToday = sa.work_date === bkk.todayYmd;
    const isHoliday = holidayDateSet.has(sa.work_date);

    let status = 'NORMAL';
    let lateMinutes = 0;
    let earlyMinutes = 0;
    let checkInTime: string | null = null;
    let checkOutTime: string | null = null;
    let secondaryFlags: string | null = null;
    let reviewStatus = isClosedPeriod ? 'VERIFIED_APPROVED' : 'PENDING';

    // Determine realistic status deterministically
    const roll = rng();
    const outDate = sh.is_cross_midnight ? addDaysYmd(sa.work_date, 1) : sa.work_date;
    const schedStart = `${sa.work_date} ${sh.start_time}`;
    const schedEnd = `${outDate} ${sh.end_time}`;
    const startHour = Number(sh.start_time.slice(0, 2));
    const endHour = Number(sh.end_time.slice(0, 2));

    if (roll < anomalyThreshold * 0.4) {
      status = 'LATE';
      lateMinutes = 6 + Math.floor(rng() * 44);
      const inMin = (30 + lateMinutes) % 60;
      const inHr = startHour + Math.floor((30 + lateMinutes) / 60);
      checkInTime = `${sa.work_date} ${pad2(inHr % 24)}:${pad2(inMin)}:12`;
      checkOutTime = isToday && rng() < 0.4 ? null : `${outDate} ${pad2(endHour)}:32:05`;
      if (!checkOutTime) status = 'MISSING_CHECKOUT';
    } else if (roll < anomalyThreshold * 0.65) {
      status = 'EARLY_CHECKOUT';
      earlyMinutes = 12 + Math.floor(rng() * 35);
      const outMinTotal = Math.max(0, endHour * 60 + 30 - earlyMinutes);
      checkInTime = `${sa.work_date} ${pad2(startHour)}:22:08`;
      checkOutTime = `${outDate} ${pad2(Math.floor(outMinTotal / 60) % 24)}:${pad2(outMinTotal % 60)}:00`;
      secondaryFlags = 'EARLY_CHECKOUT';
    } else if (roll < anomalyThreshold * 0.85) {
      status = 'MISSING_CHECKOUT';
      checkInTime = `${sa.work_date} ${pad2(startHour)}:19:44`;
      checkOutTime = null;
    } else if (roll < anomalyThreshold * 0.95) {
      status = 'NO_SCAN';
      checkInTime = null;
      checkOutTime = null;
    } else if (scenario === 'EDGE_CASES' && roll < anomalyThreshold) {
      status = 'NEEDS_RE_REVIEW';
      checkInTime = `${sa.work_date} ${pad2(startHour)}:28:00`;
      checkOutTime = `${outDate} ${pad2(endHour)}:31:00`;
      reviewStatus = 'PENDING';
    } else {
      status = 'NORMAL';
      const earlyIn = 3 + Math.floor(rng() * 20);
      const inMinTotal = Math.max(0, startHour * 60 + 30 - earlyIn);
      checkInTime = `${sa.work_date} ${pad2(Math.floor(inMinTotal / 60) % 24)}:${pad2(inMinTotal % 60)}:${pad2(Math.floor(rng() * 59))}`;
      checkOutTime = `${outDate} ${pad2(endHour)}:3${Math.floor(rng() * 9)}:${pad2(Math.floor(rng() * 59))}`;
      if (!isClosedPeriod && rng() < 0.72) reviewStatus = 'VERIFIED_APPROVED';
    }

    if (isHoliday && checkInTime) {
      secondaryFlags = secondaryFlags ? `${secondaryFlags},HOLIDAY_WORK` : 'HOLIDAY_WORK';
    }
    if (i % 37 === 0) {
      secondaryFlags = secondaryFlags ? `${secondaryFlags},HALF_DAY_LEAVE` : 'HALF_DAY_LEAVE';
    }

    const attId = i + 1;
    const rec = {
      id: attId,
      person_id: p.person_id,
      fingle_id: p.fingle_id,
      full_name: p.full_name,
      department_code: p.department_code,
      department_name: p.department_name,
      work_group_name: p.work_group_name,
      personnel_type_code: p.personnel_type_code,
      personnel_type_name: p.personnel_type_name,
      work_date: sa.work_date,
      shift_assignment_id: sa.id,
      shift_id: sa.shift_id,
      shift_code: sa.shift_code,
      shift_name: sa.shift_name,
      scheduled_start: schedStart,
      scheduled_end: schedEnd,
      check_in_time: checkInTime,
      check_out_time: checkOutTime,
      status,
      review_status: reviewStatus,
      is_late: lateMinutes > 0 ? 1 : 0,
      late_minutes: lateMinutes,
      early_checkout_indicator: earlyMinutes > 0 ? 1 : 0,
      early_checkout_minutes: earlyMinutes,
      secondary_flags: secondaryFlags,
      is_holiday_work: isHoliday && checkInTime ? 1 : 0,
      record_version: 1,
      updated_at: nowIso,
    };
    attendanceItems.push(rec);

    if (status !== 'NORMAL' && reviewStatus === 'VERIFIED_APPROVED') {
      attendanceNotesById[attId] = [
        {
          id: attId * 10 + 1,
          note_type: 'HR_VERIFY',
          note_text: 'รับรองเวลาตามเอกสารปฏิบัติราชการ/อนุมัติหัวหน้างาน (Preview Sandbox)',
          created_by: 'preview_hr',
          created_at: nowIso,
        },
      ];
      attendanceReviewHistoryById[attId] = [
        {
          id: attId * 10 + 1,
          action: 'VERIFIED_APPROVED',
          previous_status: 'PENDING',
          new_status: 'VERIFIED_APPROVED',
          reason: 'ตรวจสอบเอกสารประกอบครบถ้วน',
          acted_by: 'preview_hr',
          acted_at: nowIso,
        },
      ];
    }
  }

  // ── 4. RELATIONAL TRANSACTIONS: Raw Scans (2,500 at default across 3 Scanners)
  const rawScans: any[] = [];
  const stagingAnomalies: any[] = [];

  for (let i = 0; i < attendanceItems.length && rawScans.length < dist.rawScans; i++) {
    const att = attendanceItems[i];
    const scanner = scanners[i % scanners.length];
    if (att.check_in_time) {
      rawScans.push({
        id: rawScans.length + 1,
        machine_no: scanner.machine_no,
        device_name: scanner.device_name,
        enroll_number: att.fingle_id || '9999',
        matched_person_id: att.fingle_id ? att.person_id : null,
        full_name: att.fingle_id ? att.full_name : 'ไม่พบรหัสเชื่อมโยง (Unmatched)',
        department_name: att.department_name,
        canonical_bkk_time: att.check_in_time,
        verify_mode: 1,
        in_out_mode: 0,
        work_code: 0,
        mapping_state: att.fingle_id ? 'MATCHED' : 'UNMATCHED',
        usage_role: 'CHECK_IN',
        used_shift_code: att.shift_code,
        attendance_id: att.id,
        unique_event_key: `mock-sha256-${seed}-${rawScans.length + 1}`,
        raw_payload_json: JSON.stringify({ machineNo: scanner.machine_no, enrollNumber: att.fingle_id || '9999' }),
      });
    }
    if (att.check_out_time && rawScans.length < dist.rawScans) {
      rawScans.push({
        id: rawScans.length + 1,
        machine_no: scanner.machine_no,
        device_name: scanner.device_name,
        enroll_number: att.fingle_id || '9999',
        matched_person_id: att.fingle_id ? att.person_id : null,
        full_name: att.fingle_id ? att.full_name : 'ไม่พบรหัสเชื่อมโยง (Unmatched)',
        department_name: att.department_name,
        canonical_bkk_time: att.check_out_time,
        verify_mode: 1,
        in_out_mode: 1,
        work_code: 0,
        mapping_state: att.fingle_id ? 'MATCHED' : 'UNMATCHED',
        usage_role: 'CHECK_OUT',
        used_shift_code: att.shift_code,
        attendance_id: att.id,
        unique_event_key: `mock-sha256-${seed}-${rawScans.length + 1}`,
        raw_payload_json: JSON.stringify({ machineNo: scanner.machine_no, enrollNumber: att.fingle_id || '9999' }),
      });
    }
  }

  // Fill remaining rawScans across shiftAssignments & controlled duplicate / unmatched staging events
  let scanCursor = 0;
  while (rawScans.length < dist.rawScans) {
    const sa = shiftAssignments[scanCursor % shiftAssignments.length];
    const p = personnelById.get(sa.person_id)!;
    const scanner = scanners[scanCursor % scanners.length];
    const isUnmatched = scenario !== 'NORMAL' && scanCursor % 43 === 0;
    const isDuplicate = scenario !== 'NORMAL' && scanCursor % 29 === 0;
    const hr = Number(sa.start_time.slice(0, 2));
    const min = scanCursor % 2 === 0 ? '21' : '34';
    const timeStr = `${sa.work_date} ${pad2(hr)}:${min}:${pad2(scanCursor % 59)}`;

    rawScans.push({
      id: rawScans.length + 1,
      machine_no: scanner.machine_no,
      device_name: scanner.device_name,
      enroll_number: isUnmatched ? '9998' : p.fingle_id || '1001',
      matched_person_id: isUnmatched ? null : p.person_id,
      full_name: isUnmatched ? 'รหัสสแกนค้างไม่พบทะเบียน (9998)' : p.full_name,
      department_name: isUnmatched ? 'ไม่ระบุหน่วยงาน' : p.department_name,
      canonical_bkk_time: timeStr,
      verify_mode: 1,
      in_out_mode: scanCursor % 2,
      work_code: 0,
      mapping_state: isUnmatched ? 'UNMATCHED' : isDuplicate ? 'DUPLICATE_SKIPPED' : 'MATCHED',
      usage_role: scanCursor % 2 === 0 ? 'CHECK_IN' : 'CHECK_OUT',
      used_shift_code: sa.shift_code,
      attendance_id: null,
      unique_event_key: `mock-sha256-${seed}-${rawScans.length + 1}`,
      raw_payload_json: JSON.stringify({ machineNo: scanner.machine_no, enrollNumber: isUnmatched ? '9998' : p.fingle_id || '1001' }),
    });
    if (isUnmatched) {
      stagingAnomalies.push({
        type: 'UNMATCHED_SCAN',
        enrollNumber: '9998',
        scanTime: timeStr,
        reason: 'รหัสสแกน 9998 ยังไม่มีใน HOSOffice (จำลองใน Staging)',
      });
    }
    scanCursor++;
  }

  // ── 5. RELATIONAL TRANSACTIONS: Department Shift Submissions (200 items at default)
  const deptSubmissions: MockSubmissionBatch[] = [];
  const deptsInBatch = MOCK_DEPARTMENTS.slice(0, 8); // 8 active depts + 4 NOT_SUBMITTED in currentYm
  const perBatchItemsTarget = Math.max(2, Math.floor(dist.submissionRecords / deptsInBatch.length));
  let totalSubItemsCreated = 0;

  deptsInBatch.forEach((dept, dIdx) => {
    const deptPeople = personnel.filter((p) => p.department_code === dept.code);
    const itemQuota =
      dIdx === deptsInBatch.length - 1
        ? Math.max(2, dist.submissionRecords - totalSubItemsCreated)
        : perBatchItemsTarget;

    // 0: OPD01 -> SUBMITTED / HR_PROCESSED (ready)
    // 1: ER01 -> REVISION_SUBMITTED / HR_PROCESSED
    // 2..5: IPD01..OR01 -> SUBMITTED / CONFIRMED (HR ยืนยันบางหน่วยงาน)
    // 6..7: PHARM01, LAB01 -> SUBMITTED / ISSUE_FOUND (staging mismatch/missing person)
    let status = 'SUBMITTED';
    let processingStatus = 'HR_PROCESSED';
    let revisionNo = 1;
    let confirmedAt: string | null = null;
    let confirmedBy: string | null = null;

    if (dIdx === 1) {
      status = 'REVISION_SUBMITTED';
      revisionNo = 2;
    } else if (dIdx >= 2 && dIdx <= 5) {
      processingStatus = 'CONFIRMED';
      confirmedAt = nowIso;
      confirmedBy = 'preview_hr';
    } else if (dIdx >= 6 && scenario !== 'NORMAL') {
      processingStatus = 'ISSUE_FOUND';
    }

    const items: any[] = [];
    for (let k = 0; k < itemQuota; k++) {
      const p = deptPeople[k % deptPeople.length];
      const day = (k % Math.min(28, daysInMonth(currentYm))) + 1;
      const ymd = `${currentYm}-${pad2(day)}`;
      const sh = MOCK_SHIFTS[(k + dIdx) % 3];
      const isBadRow = processingStatus === 'ISSUE_FOUND' && k === itemQuota - 1;
      const conflictAction = k % 5 === 1 ? 'REPLACE_DATE' : k % 7 === 0 ? 'UNCHANGED' : 'INSERT';

      items.push({
        id: (dIdx + 1) * 10000 + k + 1,
        rowNumber: k + 2,
        personId: isBadRow ? 'SAM-9999' : p.person_id,
        fullName: isBadRow ? 'ชื่อบุคลากรไม่ตรง / ไม่พบในทะเบียน' : p.full_name,
        workDate: ymd,
        shiftCode: isBadRow ? 'X' : sh.shift_code,
        shiftName: isBadRow ? 'ไม่พบรหัสกะ' : sh.shift_name,
        valid: !isBadRow,
        conflictAction: isBadRow ? null : conflictAction,
        errorMessage: isBadRow
          ? 'ไม่พบข้อมูลบุคลากร SAM-9999 และชื่อไม่ตรงกับทะเบียนกลาง (Staging Isolation)'
          : null,
      });

      if (isBadRow) {
        stagingAnomalies.push({
          type: 'INVALID_SHIFT_IMPORT_ROW',
          departmentCode: dept.code,
          personId: 'SAM-9999',
          reason: 'ไม่พบข้อมูลบุคลากร / ชื่อบุคลากรไม่ตรง (Staging Isolation)',
        });
      }
    }
    totalSubItemsCreated += items.length;
    const validRows = items.filter((it) => it.valid).length;
    const invalidRows = items.length - validRows;

    deptSubmissions.push({
      id: 8001 + dIdx,
      periodYm: currentYm,
      departmentCode: dept.code,
      departmentName: dept.name,
      revisionNo,
      submittedByUsername: dIdx === 0 ? 'preview_opd_head' : `dept_${dept.code.toLowerCase()}`,
      fileName: `shift_${dept.code.toLowerCase()}_${currentYm}_rev${revisionNo}.xlsx`,
      fileSizeBytes: 18432 + items.length * 128,
      status,
      processingStatus,
      totalRows: items.length,
      validRows,
      invalidRows,
      newShiftsCount: items.filter((it) => it.conflictAction === 'INSERT').length,
      replacedShiftsCount: items.filter((it) => it.conflictAction === 'REPLACE_DATE').length,
      unchangedCount: items.filter((it) => it.conflictAction === 'UNCHANGED').length,
      protectedCount: 0,
      processedAt: nowIso,
      submittedAt: nowIso,
      confirmedAt,
      confirmedBy,
      createdAt: nowIso,
      items,
    });
  });

  // ── 6. RELATIONAL TRANSACTIONS: HOSOffice Integration (150 at default) ─────
  const hosSyncTarget = Math.ceil(dist.hosofficeRecords * 0.6);
  const hosPushTarget = dist.hosofficeRecords - hosSyncTarget;
  const hosofficeSyncLogs: any[] = [];
  const hosofficePushBatches: any[] = [];

  for (let i = 0; i < hosSyncTarget; i++) {
    const failed = scenario !== 'NORMAL' && i === 1;
    const ts = addDaysYmd(bkk.todayYmd, -(i % 75));
    hosofficeSyncLogs.push({
      id: hosSyncTarget - i,
      started_at: `${ts}T08:00:00+07:00`,
      status: failed ? 'FAILED' : 'SUCCESS',
      records_fetched: failed ? 0 : personnel.length,
      records_upserted: failed ? 0 : 12 + (i % 15),
      mapping_conflicts: scenario === 'NORMAL' ? 0 : 3,
      error_code: failed ? 'MOCK_HOSOFFICE_TIMEOUT' : null,
      error_message: failed ? 'จำลองการเชื่อมต่อ HOSOffice ชั่วคราวไม่สำเร็จ (Import Failure Test)' : null,
      triggered_by: i % 2 === 0 ? 'preview_admin' : 'preview_hr',
    });
  }

  for (let i = 0; i < hosPushTarget; i++) {
    const failed = scenario !== 'NORMAL' && i === 1;
    const ymIdx = i % periodMonths.length;
    const ym = periodMonths[ymIdx];
    hosofficePushBatches.push({
      id: 3000 + hosPushTarget - i,
      idempotency_key: `mock-push-${seed}-${ym}-${i + 1}`,
      push_mode: 'PREVIEW_SANDBOX',
      date_from: `${ym}-01`,
      date_to: `${ym}-${pad2(daysInMonth(ym))}`,
      total_records: 80 + (i % 45),
      valid_records: failed ? 0 : 80 + (i % 45),
      invalid_records: failed ? 12 : 0,
      status: failed ? 'FAILED' : 'DRY_RUN_SANDBOX',
      initiated_by: i % 2 === 0 ? 'preview_hr' : 'preview_admin',
      created_at: `${addDaysYmd(bkk.todayYmd, -(i % 60))}T16:30:00+07:00`,
      error_message: failed ? 'จำลองปลายทาง HOSOffice ปฏิเสธแพ็กเกจ (Export Failure Test)' : null,
    });
  }

  // ── 7. RELATIONAL TRANSACTIONS: Audit Logs (150 at default) ────────────────
  const auditTemplates = [
    { action: 'LOGIN_SUCCESS', targetType: 'AUTH', result: 'SUCCESS' },
    { action: 'HOSOFFICE_PERSONNEL_SYNC', targetType: 'PERSONNEL', result: 'SUCCESS' },
    { action: 'SCANNER_SYNC_EXECUTE', targetType: 'SCANNER', result: 'SUCCESS' },
    { action: 'SHIFT_SUBMISSION_BATCH_PROCESS', targetType: 'SHIFT_SUBMISSION', result: 'SUCCESS' },
    { action: 'SHIFT_SUBMISSION_CONFIRM', targetType: 'SHIFT_SUBMISSION', result: 'SUCCESS' },
    { action: 'ATTENDANCE_REVIEW_APPROVE', targetType: 'ATTENDANCE', result: 'SUCCESS' },
    { action: 'ATTENDANCE_PERIOD_CLOSE', targetType: 'PERIOD', result: 'SUCCESS' },
    { action: 'PERMISSION_DENIED', targetType: 'RBAC_GUARD', result: 'DENIED' },
  ];
  const auditLogs: any[] = [];
  for (let i = 0; i < dist.auditLogs; i++) {
    const tpl = auditTemplates[i % auditTemplates.length];
    const dayBack = i % 85;
    const isDenied = tpl.result === 'DENIED';
    auditLogs.push({
      id: dist.auditLogs - i,
      request_id: `mock-req-${seed}-${i + 1}`,
      actor_username: isDenied ? 'preview_user' : i % 3 === 0 ? 'preview_admin' : 'preview_hr',
      actor_role: isDenied ? 'GENERAL_USER' : i % 3 === 0 ? 'ADMIN' : 'RESPONSIBLE_STAFF',
      action: tpl.action,
      target_type: tpl.targetType,
      target_id: isDenied ? '/admin/users' : String((i % 20) + 1),
      result: tpl.result,
      detail_json: JSON.stringify({ previewSandbox: true, sequence: i + 1 }),
      created_at: `${addDaysYmd(bkk.todayYmd, -dayBack)}T${pad2(8 + (i % 10))}:${pad2(i % 60)}:00+07:00`,
    });
  }

  // ── 8. SUPPORTING SYNC RUNS, PERIODS, AUTOMATION & HEALTH ────────────────
  const syncRuns = [
    {
      id: 503,
      trigger_mode: 'MANUAL',
      sync_scope_mode: 'TODAY',
      status: 'SUCCESS',
      total_events_read: 148,
      matched_in_range_count: 145,
      filtered_out_count: 3,
      new_scans_inserted: 42,
      duplicate_scans_skipped: 106,
      matched_scans_count: 142,
      conflict_scans_count: scenario === 'NORMAL' ? 0 : 3,
      attendance_created_count: 34,
      attendance_updated_count: 18,
      failed_events_count: 0,
      filter_from_bkk: `${bkk.todayYmd} 00:00:00`,
      filter_to_bkk: `${bkk.todayYmd} 23:59:59`,
      filter_strategy: 'DEVICE_RANGE_CLIENT_FILTER',
      started_at: nowIso,
      completed_at: nowIso,
    },
    {
      id: 502,
      trigger_mode: 'AUTO_SCHEDULE',
      sync_scope_mode: 'RANGE',
      status: 'SUCCESS',
      total_events_read: 620,
      matched_in_range_count: 612,
      filtered_out_count: 8,
      new_scans_inserted: 210,
      duplicate_scans_skipped: 410,
      matched_scans_count: 608,
      conflict_scans_count: 4,
      attendance_created_count: 120,
      attendance_updated_count: 45,
      failed_events_count: 0,
      filter_from_bkk: `${addDaysYmd(bkk.todayYmd, -7)} 00:00:00`,
      filter_to_bkk: `${addDaysYmd(bkk.todayYmd, -1)} 23:59:59`,
      filter_strategy: 'DEVICE_RANGE_CLIENT_FILTER',
      started_at: `${addDaysYmd(bkk.todayYmd, -1)}T08:05:00+07:00`,
      completed_at: `${addDaysYmd(bkk.todayYmd, -1)}T08:05:14+07:00`,
    },
  ];

  const periodStates: DevMockEngineState['periodStates'] = {
    [prevYm2]: {
      status: 'CLOSED',
      closedAt: `${prevYm1}-04T17:00:00+07:00`,
      closedBy: 'preview_hr',
      reopenedReason: null,
    },
    [prevYm1]: {
      status: 'READY_TO_CLOSE',
      closedAt: null,
      closedBy: null,
      reopenedReason: null,
    },
    [currentYm]: {
      status: 'OPEN',
      closedAt: null,
      closedBy: null,
      reopenedReason: null,
    },
  };

  const periodHistory = [
    {
      id: 1,
      acted_at: `${prevYm1}-04T17:00:00+07:00`,
      period_ym: prevYm2,
      action_type: 'CLOSE_PERIOD',
      previous_status: 'READY_TO_CLOSE',
      new_status: 'CLOSED',
      reason: 'ปิดงวดบัญชีเวลาเรียบร้อย (Preview Sandbox)',
      acted_by: 'preview_hr',
    },
    {
      id: 2,
      acted_at: `${currentYm}-02T10:30:00+07:00`,
      period_ym: prevYm1,
      action_type: 'STATUS_CHANGE',
      previous_status: 'REVIEWING',
      new_status: 'READY_TO_CLOSE',
      reason: 'ตรวจรับรองรายการครบถ้วน พร้อมปิดรอบ',
      acted_by: 'preview_hr',
    },
  ];

  const hrConfirmRuns = deptSubmissions
    .filter((b) => b.processingStatus === 'CONFIRMED')
    .slice(0, 1)
    .map((b) => ({
      id: 6001,
      periodYm: b.periodYm,
      actionType: 'CONFIRM_PARTIAL',
      status: 'COMPLETED',
      departmentsTotal: MOCK_DEPARTMENTS.length,
      departmentsReady: 2,
      departmentsNotSubmitted: 4,
      departmentsIssue: scenario === 'NORMAL' ? 0 : 2,
      departmentsConfirmed: 4,
      newShiftsCount: 64,
      replacedShiftsCount: 8,
      unchangedCount: 12,
      protectedCount: 0,
      issueCount: scenario === 'NORMAL' ? 0 : 2,
      triggeredBy: 'preview_hr',
      confirmedAt: nowIso,
      createdAt: nowIso,
      summary: {
        confirmedDepartments: deptSubmissions
          .filter((d) => d.processingStatus === 'CONFIRMED')
          .map((d) => d.departmentName),
      },
    }));

  const buildCanonicalStages = (itemCount: number, summarySuffix: string) => [
    { stageId: 'preflight', order: 1, labelEn: 'Preflight', labelThai: 'ตรวจความพร้อม', status: 'COMPLETED', startedAt: nowIso, finishedAt: nowIso, durationMs: 42, itemCount: 1, summary: `ตรวจความพร้อมใน Preview Sandbox ผ่าน (${summarySuffix})`, errorCode: null },
    { stageId: 'acquisition', order: 2, labelEn: 'Data Acquisition', labelThai: 'รับเข้าข้อมูล', status: 'COMPLETED', startedAt: nowIso, finishedAt: nowIso, durationMs: 118, itemCount, summary: `โหลดชุดข้อมูลจำลอง ${itemCount} รายการ`, errorCode: null },
    { stageId: 'deduplication', order: 3, labelEn: 'Deduplication', labelThai: 'คัดกรองข้อมูลซ้ำ', status: 'COMPLETED', startedAt: nowIso, finishedAt: nowIso, durationMs: 36, itemCount, summary: 'ไม่พบข้อมูลซ้ำซ้อนในชุดจำลอง', errorCode: null },
    { stageId: 'matching', order: 4, labelEn: 'Matching', labelThai: 'จับคู่บุคลากรและเวร', status: 'COMPLETED', startedAt: nowIso, finishedAt: nowIso, durationMs: 95, itemCount, summary: `จับคู่บุคลากรและกะเวรครบถ้วน`, errorCode: null },
    { stageId: 'calculation', order: 5, labelEn: 'Calculation', labelThai: 'ประมวลผลและวิเคราะห์', status: 'COMPLETED', startedAt: nowIso, finishedAt: nowIso, durationMs: 84, itemCount, summary: 'คำนวณเวลาเข้า-ออกและสถานะมาสายสำเร็จ', errorCode: null },
    { stageId: 'completion', order: 6, labelEn: 'Completion', labelThai: 'สรุปและบันทึก Audit', status: 'COMPLETED', startedAt: nowIso, finishedAt: nowIso, durationMs: 28, itemCount, summary: 'บันทึกผลลงระบบจำลองเรียบร้อย', errorCode: null },
  ];

  const automationRules = [
    {
      ruleKey: 'SCANNER_AUTO_SYNC',
      labelThai: 'ซิงก์เครื่องสแกนนิ้วอัตโนมัติ (3 เครื่อง)',
      nameThai: 'ซิงก์เครื่องสแกนนิ้วอัตโนมัติ (3 เครื่อง)',
      descriptionThai: 'ดึงข้อมูลการสแกนลายนิ้วมือจำลองจากเครื่องสแกนทั้ง 3 จุด และนำเข้าคิวประมวลผล',
      safetyClass: 'CONTROLLED_AUTOMATION',
      lockGroup: 'SCANNER_SYNC',
      isCoreRule: true,
      category: 'DATA_PIPELINE',
      recommendedScheduleThai: 'ทุก 60 นาที',
      enabled: false,
      isEnabled: false,
      intervalMinutes: 60,
      maxRetries: 2,
      timeoutMs: 120000,
      allowedRolesToRun: ['ADMIN', 'RESPONSIBLE_STAFF'],
      scheduleExpr: 'ทุก 60 นาที',
      status: 'IDLE',
      lastRunAt: nowIso,
      lastSuccessAt: nowIso,
      lastStatus: 'SUCCESS',
      lastResult: 'SUCCESS',
      nextRunAt: null,
      updatedBy: 'preview_admin',
      updatedAt: nowIso,
    },
    {
      ruleKey: 'HOSOFFICE_PERSONNEL_SYNC',
      labelThai: 'ซิงก์บุคลากร HOSOffice (Sandbox)',
      nameThai: 'ซิงก์บุคลากร HOSOffice (Sandbox)',
      descriptionThai: 'อัปเดตทะเบียนบุคลากรและหน่วยงานจำลองจากชุดข้อมูลตัวอย่าง 350 คน',
      safetyClass: 'READ_ONLY_AUTOMATION',
      lockGroup: 'PERSONNEL_SYNC',
      isCoreRule: true,
      category: 'DATA_PIPELINE',
      recommendedScheduleThai: 'วันละ 1 ครั้ง (06:00)',
      enabled: false,
      isEnabled: false,
      intervalMinutes: 1440,
      maxRetries: 2,
      timeoutMs: 120000,
      allowedRolesToRun: ['ADMIN', 'RESPONSIBLE_STAFF'],
      scheduleExpr: 'วันละ 1 ครั้ง (06:00)',
      status: 'IDLE',
      lastRunAt: nowIso,
      lastSuccessAt: nowIso,
      lastStatus: 'SUCCESS',
      lastResult: 'SUCCESS',
      nextRunAt: null,
      updatedBy: 'preview_admin',
      updatedAt: nowIso,
    },
    {
      ruleKey: 'ATTENDANCE_AUTO_EVAL',
      labelThai: 'ประมวลผลสถานะลงเวลาอัตโนมัติ',
      nameThai: 'ประมวลผลสถานะลงเวลาอัตโนมัติ',
      descriptionThai: 'จับคู่ข้อมูลสแกนกับตารางเวรและคำนวณมาสาย/ขาดสแกนในชุดข้อมูลจำลอง',
      safetyClass: 'CONTROLLED_AUTOMATION',
      lockGroup: 'ATTENDANCE_EVAL',
      isCoreRule: true,
      category: 'DATA_PIPELINE',
      recommendedScheduleThai: 'หลังซิงก์เครื่องสแกน',
      enabled: true,
      isEnabled: true,
      intervalMinutes: 30,
      maxRetries: 2,
      timeoutMs: 120000,
      allowedRolesToRun: ['ADMIN', 'RESPONSIBLE_STAFF'],
      scheduleExpr: 'หลังซิงก์เครื่องสแกน',
      status: 'IDLE',
      lastRunAt: nowIso,
      lastSuccessAt: nowIso,
      lastStatus: 'SUCCESS',
      lastResult: 'SUCCESS',
      nextRunAt: nowIso,
      updatedBy: 'preview_admin',
      updatedAt: nowIso,
    },
    {
      ruleKey: 'COMPLETENESS_RECHECK',
      labelThai: 'ตรวจสอบความครบถ้วนข้อมูลลงเวลา',
      nameThai: 'ตรวจสอบความครบถ้วนข้อมูลลงเวลา',
      descriptionThai: 'ตรวจจับรายการเวรที่ยังไม่มีข้อมูลสแกนหรือรอการจับคู่บุคลากร',
      safetyClass: 'READ_ONLY_AUTOMATION',
      lockGroup: 'ATTENDANCE_COMPLETENESS',
      category: 'HR_OPERATIONS',
      recommendedScheduleThai: 'ทุกวันเวลา 23:30 น.',
      enabled: true,
      isEnabled: true,
      intervalMinutes: 720,
      maxRetries: 1,
      timeoutMs: 90000,
      allowedRolesToRun: ['ADMIN', 'RESPONSIBLE_STAFF'],
      scheduleExpr: 'ทุก 12 ชั่วโมง',
      status: 'IDLE',
      lastRunAt: nowIso,
      lastSuccessAt: nowIso,
      lastStatus: 'SUCCESS',
      lastResult: 'SUCCESS',
      nextRunAt: nowIso,
      updatedBy: 'preview_admin',
      updatedAt: nowIso,
    },
    {
      ruleKey: 'SYSTEM_HEALTH_DIAGNOSTICS',
      labelThai: 'ตรวจสุขภาพองค์ประกอบระบบอัตโนมัติ',
      nameThai: 'ตรวจสุขภาพองค์ประกอบระบบอัตโนมัติ',
      descriptionThai: 'ตรวจสอบสถานะ API, ฐานข้อมูลจำลอง, เครื่องสแกน และพื้นที่จัดเก็บแบบอ่านอย่างเดียว',
      safetyClass: 'READ_ONLY_AUTOMATION',
      lockGroup: 'HEALTH_DIAGNOSTICS',
      category: 'MONITORING',
      recommendedScheduleThai: 'ทุก 15 นาที',
      enabled: true,
      isEnabled: true,
      intervalMinutes: 15,
      maxRetries: 1,
      timeoutMs: 30000,
      allowedRolesToRun: ['ADMIN'],
      scheduleExpr: 'ทุก 15 นาที',
      status: 'IDLE',
      lastRunAt: nowIso,
      lastSuccessAt: nowIso,
      lastStatus: 'SUCCESS',
      lastResult: 'SUCCESS',
      nextRunAt: nowIso,
      updatedBy: 'preview_admin',
      updatedAt: nowIso,
    },
    {
      ruleKey: 'BACKUP_INTEGRITY_VERIFY',
      labelThai: 'ตรวจสอบความสมบูรณ์ไฟล์สำรองข้อมูล',
      nameThai: 'ตรวจสอบความสมบูรณ์ไฟล์สำรองข้อมูล',
      descriptionThai: 'ทวนสอบค่า SHA-256 ของชุดสำรองข้อมูลจำลองโดยไม่เขียนทับระบบจริง',
      safetyClass: 'READ_ONLY_AUTOMATION',
      lockGroup: 'BACKUP_VERIFY',
      category: 'MAINTENANCE',
      recommendedScheduleThai: 'วันละ 1 ครั้ง (03:00)',
      enabled: false,
      isEnabled: false,
      intervalMinutes: 1440,
      maxRetries: 1,
      timeoutMs: 60000,
      allowedRolesToRun: ['ADMIN'],
      scheduleExpr: 'วันละ 1 ครั้ง',
      status: 'IDLE',
      lastRunAt: nowIso,
      lastSuccessAt: nowIso,
      lastStatus: 'SUCCESS',
      lastResult: 'SUCCESS',
      nextRunAt: null,
      updatedBy: 'preview_admin',
      updatedAt: nowIso,
    },
  ];

  const automationJobs = [
    {
      jobId: 'mock-job-101',
      ruleKey: 'ATTENDANCE_AUTO_EVAL',
      labelThai: 'ประมวลผลสถานะลงเวลาอัตโนมัติ',
      safetyClass: 'CONTROLLED_AUTOMATION',
      lockGroup: 'ATTENDANCE_EVAL',
      status: 'SUCCESS',
      triggerMode: 'SCHEDULED',
      actorUsername: 'preview_hr',
      actorRole: 'RESPONSIBLE_STAFF',
      currentStep: 'เสร็จสิ้นการประมวลผลเวลาปฏิบัติงาน',
      progressCurrent: attendanceItems.length,
      progressTotal: attendanceItems.length,
      progressPercent: 100,
      attemptCount: 1,
      maxRetries: 2,
      queuedAt: nowIso,
      startedAt: nowIso,
      finishedAt: nowIso,
      errorCode: null,
      errorMessage: null,
      resultSummary: {
        processedCount: attendanceItems.length,
        mode: 'PREVIEW_SANDBOX',
        messageThai: 'ประมวลผลสำเร็จ (Preview Sandbox)',
      },
      stages: buildCanonicalStages(attendanceItems.length, 'ATTENDANCE_AUTO_EVAL'),
      logs: [
        { timestamp: nowIso, level: 'INFO', message: `เริ่มงานประมวลผลลงเวลา ${attendanceItems.length} รายการ (Preview Sandbox)` },
        { timestamp: nowIso, level: 'INFO', message: 'จับคู่กะเวรและคำนวณสถานะครบถ้วน 6 ขั้นตอน' },
      ],
    },
    {
      jobId: 'mock-job-102',
      ruleKey: 'SYSTEM_HEALTH_DIAGNOSTICS',
      labelThai: 'ตรวจสุขภาพองค์ประกอบระบบอัตโนมัติ',
      safetyClass: 'READ_ONLY_AUTOMATION',
      lockGroup: 'HEALTH_DIAGNOSTICS',
      status: 'SUCCESS',
      triggerMode: 'MANUAL',
      actorUsername: 'preview_admin',
      actorRole: 'ADMIN',
      currentStep: 'ตรวจสุขภาพองค์ประกอบระบบครบทั้ง 9 รายการ',
      progressCurrent: 9,
      progressTotal: 9,
      progressPercent: 100,
      attemptCount: 1,
      maxRetries: 1,
      queuedAt: nowIso,
      startedAt: nowIso,
      finishedAt: nowIso,
      errorCode: null,
      errorMessage: null,
      resultSummary: {
        healthyCount: 9,
        totalChecks: 9,
        mode: 'PREVIEW_SANDBOX',
      },
      stages: buildCanonicalStages(9, 'SYSTEM_HEALTH_DIAGNOSTICS'),
      logs: [
        { timestamp: nowIso, level: 'INFO', message: 'ตรวจสอบสุขภาพระบบจำลองทั้ง 9 องค์ประกอบเรียบร้อย' },
      ],
    },
  ];

  const notifications = [
    { id: 1, category: 'HR_REVIEW', severity: 'WARNING', title: 'มีรายการลงเวลารอ HR ตรวจสอบ', message: `พบรายการสถานะรอตรวจสอบจากชุดข้อมูลจำลอง (${scenario})`, createdAt: nowIso },
    { id: 2, category: 'SHIFT_PORTAL', severity: 'INFO', title: 'หน่วยงานส่งตารางเวรแล้ว', message: `${deptSubmissions.length} หน่วยงานส่งตารางเวรเข้าสู่ระบบในงวด ${currentYm}`, createdAt: nowIso },
    { id: 3, category: 'SCANNER', severity: 'INFO', title: 'เครื่องสแกนจำลองทั้ง 3 เครื่องพร้อมใช้งาน', message: 'ซิงก์ข้อมูลจำลองล่าสุดเรียบร้อย (Preview Sandbox)', createdAt: nowIso },
  ];

  return {
    meta: {
      seed,
      scale,
      scenario,
      generatedAt: nowIso,
      cleared: false,
      periodMonths,
      dateRangeStart,
      dateRangeEnd,
    },
    personnel,
    mappingHistory,
    shifts,
    personnelTypeRules,
    scanners,
    holidays,
    users,
    rawScans,
    shiftAssignments,
    attendanceItems,
    deptSubmissions,
    hosofficeSyncLogs,
    hosofficePushBatches,
    auditLogs,
    syncRuns,
    completenessRuns: [],
    hrBatchRunId: 7001,
    hrConfirmRuns,
    periodStates,
    periodHistory,
    attendanceNotesById,
    attendanceReviewHistoryById,
    automationRules,
    automationJobs,
    automationPaused: false,
    automationEmergencyStop: false,
    notifications,
    stagingAnomalies,
  };
}

export function clearMockTransactionData(state: DevMockEngineState): DevMockEngineState {
  assertMockEngineAllowed();
  const next: DevMockEngineState = {
    ...state,
    meta: {
      ...state.meta,
      cleared: true,
      generatedAt: new Date().toISOString(),
    },
    rawScans: [],
    shiftAssignments: [],
    attendanceItems: [],
    deptSubmissions: [],
    hosofficeSyncLogs: [],
    hosofficePushBatches: [],
    auditLogs: [],
    syncRuns: [],
    completenessRuns: [],
    hrConfirmRuns: [],
    attendanceNotesById: {},
    attendanceReviewHistoryById: {},
    stagingAnomalies: [],
  };
  return next;
}

export interface MockDatasetSummaryReport {
  seed: number;
  scale: MockDatasetScale;
  scenario: MockDatasetScenario;
  cleared: boolean;
  generatedAt: string;
  periodMonths: string[];
  dateRangeStart: string;
  dateRangeEnd: string;
  masterCounts: {
    personnel: number;
    departments: number;
    scanners: number;
    shifts: number;
    holidays: number;
    users: number;
  };
  transactionCounts: {
    rawScans: number;
    shiftAssignments: number;
    attendanceRecords: number;
    submissionRecords: number;
    hosofficeRecords: number;
    auditLogs: number;
    totalTransactions: number;
  };
  submissionBatchesCount: number;
  stagingAnomaliesCount: number;
}

export function getMockDatasetSummary(state: DevMockEngineState): MockDatasetSummaryReport {
  const submissionRecords = state.deptSubmissions.reduce(
    (sum, b) => sum + (Array.isArray(b.items) ? b.items.length : 0),
    0
  );
  const hosofficeRecords =
    state.hosofficeSyncLogs.length + state.hosofficePushBatches.length;
  const totalTransactions =
    state.rawScans.length +
    state.shiftAssignments.length +
    state.attendanceItems.length +
    submissionRecords +
    hosofficeRecords +
    state.auditLogs.length;

  return {
    seed: state.meta.seed,
    scale: state.meta.scale,
    scenario: state.meta.scenario,
    cleared: state.meta.cleared,
    generatedAt: state.meta.generatedAt,
    periodMonths: state.meta.periodMonths,
    dateRangeStart: state.meta.dateRangeStart,
    dateRangeEnd: state.meta.dateRangeEnd,
    masterCounts: {
      personnel: state.personnel.length,
      departments: MOCK_DEPARTMENTS.length,
      scanners: state.scanners.length,
      shifts: state.shifts.length,
      holidays: state.holidays.length,
      users: state.users.length,
    },
    transactionCounts: {
      rawScans: state.rawScans.length,
      shiftAssignments: state.shiftAssignments.length,
      attendanceRecords: state.attendanceItems.length,
      submissionRecords,
      hosofficeRecords,
      auditLogs: state.auditLogs.length,
      totalTransactions,
    },
    submissionBatchesCount: state.deptSubmissions.length,
    stagingAnomaliesCount: state.stagingAnomalies.length,
  };
}

export interface IntegrityCheckResult {
  passed: boolean;
  checkedAt: string;
  checks: Array<{
    key: string;
    labelThai: string;
    passed: boolean;
    detailThai: string;
  }>;
  summary: MockDatasetSummaryReport;
}

export function verifyMockDatasetIntegrity(state: DevMockEngineState): IntegrityCheckResult {
  assertMockEngineAllowed();
  const personIds = new Set(state.personnel.map((p) => p.person_id));
  const deptCodes = new Set(MOCK_DEPARTMENTS.map((d) => d.code));
  const shiftIds = new Set(state.shifts.map((s) => s.id));
  const assignIds = new Set(state.shiftAssignments.map((sa) => sa.id));
  const scannerNos = new Set(state.scanners.map((sc) => sc.machine_no));

  const badShiftRefs = state.shiftAssignments.filter(
    (sa) => !personIds.has(sa.person_id) || !shiftIds.has(sa.shift_id) || !deptCodes.has(sa.department_code)
  ).length;
  const badAttendanceRefs = state.attendanceItems.filter(
    (a) => !personIds.has(a.person_id) || !assignIds.has(a.shift_assignment_id) || !shiftIds.has(a.shift_id)
  ).length;
  const badScannerRefs = state.rawScans.filter(
    (r) => !scannerNos.has(r.machine_no) || (r.matched_person_id && !personIds.has(r.matched_person_id))
  ).length;
  const badBatchRefs = state.deptSubmissions.filter(
    (b) => !deptCodes.has(b.departmentCode)
  ).length;
  const badUserRefs = state.users.filter(
    (u) => u.approved_person_id && !personIds.has(u.approved_person_id)
  ).length;

  const summary = getMockDatasetSummary(state);
  const checks = [
    {
      key: 'FK_SHIFT_ASSIGNMENTS',
      labelThai: 'ความเชื่อมโยงตารางเวร (Employee ID · Shift ID · Department ID)',
      passed: badShiftRefs === 0,
      detailThai: badShiftRefs === 0
        ? `ผ่านทั้ง ${state.shiftAssignments.length.toLocaleString('th-TH')} รายการ (ไม่พบ Foreign Key ลอย)`
        : `พบความผิดพลาด ${badShiftRefs} รายการ`,
    },
    {
      key: 'FK_ATTENDANCE_CERTIFICATION',
      labelThai: 'ความเชื่อมโยงข้อมูลลงเวลาและการรับรอง (Attendance · Assignment · Person)',
      passed: badAttendanceRefs === 0,
      detailThai: badAttendanceRefs === 0
        ? `ผ่านทั้ง ${state.attendanceItems.length.toLocaleString('th-TH')} รายการ`
        : `พบความผิดพลาด ${badAttendanceRefs} รายการ`,
    },
    {
      key: 'FK_SCANNER_RECORDS',
      labelThai: 'ความเชื่อมโยงข้อมูลเครื่องสแกน (Scanner 1–3 · Matched Employee ID)',
      passed: badScannerRefs === 0,
      detailThai: badScannerRefs === 0
        ? `ผ่านทั้ง ${state.rawScans.length.toLocaleString('th-TH')} รายการ (Unmatched ถูกแยกใน Staging)`
        : `พบความผิดพลาด ${badScannerRefs} รายการ`,
    },
    {
      key: 'FK_SUBMISSION_BATCHES',
      labelThai: 'ความเชื่อมโยงชุดส่งตารางเวรหน่วยงานกับหน่วยงานในระบบ',
      passed: badBatchRefs === 0 && badUserRefs === 0,
      detailThai: badBatchRefs === 0 && badUserRefs === 0
        ? `ผ่านทั้ง ${state.deptSubmissions.length} ชุด และบัญชีผู้ใช้ ${state.users.length} บัญชี (ข้อมูลผิดพลาดถูกแยกใน Staging ${state.stagingAnomalies.length} จุด)`
        : `พบความผิดพลาด Batch=${badBatchRefs}, User=${badUserRefs}`,
    },
    {
      key: 'ENV_ISOLATION',
      labelThai: 'การแยกสภาพแวดล้อม DEV/Preview จาก Production',
      passed: canOperateMockEngine(),
      detailThai: 'ยืนยันทำงานใน In-Memory Dev Sandbox เท่านั้น ไม่เชื่อมต่อ DB/Scanner/HOSOffice จริง',
    },
  ];

  return {
    passed: checks.every((c) => c.passed),
    checkedAt: new Date().toISOString(),
    checks,
    summary,
  };
}
