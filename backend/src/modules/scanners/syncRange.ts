/**
 * ============================================================================
 * โมดูลตรวจสอบและจัดการช่วงวันที่และเวลาสำหรับการดึงข้อมูลเครื่องสแกน
 * ไฟล์: backend/src/modules/scanners/syncRange.ts
 * ============================================================================
 * หน้าที่หลัก (MASTER HOTFIX #11):
 * - โหมดหลักบน UI มี 3 โหมดชัดเจน:
 *   1. TODAY       : ดึงข้อมูลเฉพาะวันนี้ (00:00:00 - 23:59:59 เขตเวลา Asia/Bangkok) · สิทธิ์ ADMIN / RESPONSIBLE_STAFF · ไม่ต้องยืนยันรหัสผ่าน
 *   2. DATE_RANGE  : ดึงข้อมูลตามช่วงวันที่ที่เลือก (รองรับข้ามเดือน/ข้ามปี ไม่จำกัด 90 วัน) · เฉพาะ ADMIN · ต้องยืนยันรหัสผ่าน
 *   3. ALL_RECORDS : ดึงข้อมูลทั้งหมดจากเครื่องสแกนและประมวลผล RAW ค้างในฐานข้อมูล · เฉพาะ ADMIN · ต้องยืนยันรหัสผ่าน
 * - คงการรองรับชื่อโหมดเดิมฝั่ง Backend API (CUSTOM_RANGE, FULL_HISTORICAL, ALL, ALL_SUPPORTED,
 *   MONTHLY, THIS_MONTH, PREVIOUS_MONTH) เพื่อความเข้ากันได้ย้อนหลังของระบบอัตโนมัติและ API เดิม
 *   โดยบังคับสิทธิ์ ADMIN + รหัสผ่านกับ CUSTOM_RANGE / DATE_RANGE / ALL_RECORDS / FULL_HISTORICAL / ALL บน /scanners/sync อย่างเคร่งครัดเพื่อป้องกัน Bypass
 * - รายงานข้อจำกัดจริงของ ScannerSyncCli.exe อย่างโปร่งใส (--days ไม่มี native pagination/streaming)
 */
import { getCurrentBangkokDateParts } from '../../utils/crypto.ts';

export type ScannerSyncMode =
  | 'TODAY'
  | 'DATE_RANGE'
  | 'ALL_RECORDS'
  | 'THIS_MONTH'
  | 'PREVIOUS_MONTH'
  | 'CUSTOM_RANGE'
  | 'MONTHLY'
  | 'FULL_HISTORICAL'
  | 'ALL';

export type CanonicalImportType =
  | 'TODAY'
  | 'DATE_RANGE'
  | 'CUSTOM_RANGE'
  | 'MONTHLY'
  | 'ALL_RECORDS'
  | 'FULL_HISTORICAL';

export type ScannerFilterStrategy =
  | 'BACKEND_POST_READ_FILTER'
  | 'EXE_DAYS_WINDOW_NO_POST_FILTER'
  | 'ALL_DEVICE_EVENTS_NO_POST_FILTER';

export const SCANNER_ALL_RECORDS_EXE_DAYS = 3650;

export interface ScannerSyncRangeInput {
  syncMode?: string | null;
  yearMonth?: string | null;
  dateFrom?: string | null;
  timeFrom?: string | null;
  dateTo?: string | null;
  timeTo?: string | null;
}

export interface ResolvedScannerSyncRange {
  syncMode: ScannerSyncMode;
  canonicalImportType: CanonicalImportType;
  yearMonth: string | null;
  timezone: 'Asia/Bangkok';
  filterFromBkk: string | null;
  filterToBkk: string | null;
  dateFrom: string | null;
  timeFrom: string | null;
  dateTo: string | null;
  timeTo: string | null;
  spanDays: number | null;
  exeDaysArg: number;
  filterStrategy: ScannerFilterStrategy;
  exeSupportsNativeDateTimeRange: false;
  filterModeNotice: string;
  exeLimitationWarning: string | null;
}

export interface ResponsibleStaffMonthWindow {
  serverTodayBkkYmd: string;
  currentYearMonth: string;
  previousYearMonth: string;
  earliestAllowedYmd: string;
  allowedYearMonths: [string, string];
}

export class ScannerSyncRangeError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = 'ScannerSyncRangeError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

/**
 * ตรวจสอบว่าสตริง YYYY-MM-DD เป็นวันที่จริงตามปฏิทิน (ปฏิเสธ 2026-02-30 หรือเดือน 13)
 */
export function isValidYmdDate(ymd: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() + 1 === month &&
    dt.getUTCDate() === day
  );
}

/**
 * แปลงและตรวจสอบเดือนปฏิทิน YYYY-MM (รองรับปีอธิกสุรทินและเดือน 28/29/30/31 วันอย่างแม่นยำ)
 */
export function parseYearMonthBounds(rawYearMonth: string): {
  year: number;
  month: number;
  yearMonth: string;
  dateFrom: string;
  dateTo: string;
  daysInMonth: number;
} | null {
  const trimmed = String(rawYearMonth || '').trim();
  const match = /^(\d{4})-(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const ym = `${year}-${String(month).padStart(2, '0')}`;
  return {
    year,
    month,
    yearMonth: ym,
    dateFrom: `${ym}-01`,
    dateTo: `${ym}-${String(daysInMonth).padStart(2, '0')}`,
    daysInMonth,
  };
}

/**
 * คำนวณกรอบเดือนปฏิทินที่สิทธิ์ RESPONSIBLE_STAFF ได้รับอนุญาตโดยอ้างอิงเวลาปัจจุบันของ Server (Asia/Bangkok):
 * เฉพาะ "เดือนปัจจุบัน" และ "เดือนก่อนหน้า 1 เดือนปฏิทิน" (ไม่ใช่ rolling 60 วัน)
 * รองรับรอยต่อปี เช่น ม.ค. 2027 -> อนุญาต 2027-01 และ 2026-12 (เริ่มตั้งแต่ 2026-12-01)
 */
export function getResponsibleStaffMonthWindow(referenceDate?: Date): ResponsibleStaffMonthWindow {
  const bkk = getCurrentBangkokDateParts(referenceDate || new Date());
  const [currentYear, currentMonth] = bkk.currentYearMonth.split('-').map(Number);
  const currentYearMonth = `${currentYear}-${String(currentMonth).padStart(2, '0')}`;
  const prevYear = currentMonth === 1 ? currentYear - 1 : currentYear;
  const prevMonth = currentMonth === 1 ? 12 : currentMonth - 1;
  const previousYearMonth = `${prevYear}-${String(prevMonth).padStart(2, '0')}`;
  const earliestAllowedYmd = `${previousYearMonth}-01`;

  return {
    serverTodayBkkYmd: bkk.todayYmd,
    currentYearMonth,
    previousYearMonth,
    earliestAllowedYmd,
    allowedYearMonths: [previousYearMonth, currentYearMonth],
  };
}

/**
 * บังคับตรวจสิทธิ์ตาม Role และกรอบเวลาฝั่ง Server (Asia/Bangkok)
 * - สำหรับ context = 'SCANNER_SYNC' (POST /scanners/sync) และ 'EXISTING_RAW_REPROCESS':
 *   - TODAY: ADMIN และ RESPONSIBLE_STAFF (ไม่ต้องยืนยันรหัสผ่าน)
 *   - DATE_RANGE / CUSTOM_RANGE: ADMIN (Historical Mapping อัตโนมัติ) และ RESPONSIBLE_STAFF (ต้องยืนยันรหัสผ่าน + ยืนยัน Historical Confirmation Dialog หากพบข้อมูลก่อน effective_from)
 *   - ALL_RECORDS / FULL_HISTORICAL / ALL / ALL_SUPPORTED: ADMIN เท่านั้น
 *   - GENERAL_USER: ห้ามทุกโหมด (403)
 * - สำหรับ Attendance Reprocess / Resolve Unmatched ('ATTENDANCE_REPROCESS'):
 *   - คงนโยบายให้ RESPONSIBLE_STAFF ทำงานได้เฉพาะเดือนปัจจุบันและเดือนก่อนหน้า 1 เดือนปฏิทิน
 */
export function assertRoleAuthorizedForDateRange(params: {
  role: string;
  syncMode?: string | null;
  yearMonth?: string | null;
  dateFrom?: string | null;
  dateTo?: string | null;
  referenceDate?: Date;
  context?: 'SCANNER_SYNC' | 'ATTENDANCE_REPROCESS' | 'EXISTING_RAW_REPROCESS';
}): ResponsibleStaffMonthWindow {
  const role = String(params.role || '').trim().toUpperCase();
  const window = getResponsibleStaffMonthWindow(params.referenceDate);

  if (role === 'ADMIN') {
    return window;
  }

  if (role !== 'RESPONSIBLE_STAFF') {
    throw new ScannerSyncRangeError(
      'FORBIDDEN',
      'ไม่มีสิทธิ์ดำเนินการกับช่วงข้อมูลนี้',
      403
    );
  }

  const normalizedMode = String(params.syncMode || '').trim().toUpperCase();
  if (
    normalizedMode === 'ALL' ||
    normalizedMode === 'ALL_SUPPORTED' ||
    normalizedMode === 'ALL_RECORDS' ||
    normalizedMode === 'FULL_HISTORICAL'
  ) {
    throw new ScannerSyncRangeError(
      'FULL_HISTORICAL_ADMIN_ONLY',
      'โหมดดึงข้อมูลทั้งหมด (ALL_RECORDS / Full Historical) อนุญาตเฉพาะผู้ดูแลระบบ (ADMIN) เท่านั้น สิทธิ์เจ้าหน้าที่ผู้รับผิดชอบสามารถดำเนินการได้เฉพาะโหมดวันนี้ (TODAY) และโหมดเลือกช่วงวันที่ (DATE_RANGE)',
      403
    );
  }

  // MASTER HOTFIX #11.2: เจ้าหน้าที่ผู้รับผิดชอบ (RESPONSIBLE_STAFF / HR) ได้รับอนุญาตให้ใช้ DATE_RANGE / CUSTOM_RANGE
  // ทั้งใน Scanner Sync (POST /scanners/sync) และ Existing RAW Reprocessing โดยต้องยืนยันรหัสผ่านและยืนยัน Historical Confirmation Dialog
  if (
    (normalizedMode === 'DATE_RANGE' || normalizedMode === 'CUSTOM_RANGE') &&
    (params.context === 'SCANNER_SYNC' || params.context === 'EXISTING_RAW_REPROCESS')
  ) {
    return window;
  }

  if (normalizedMode === 'DATE_RANGE') {
    throw new ScannerSyncRangeError(
      'DATE_RANGE_ADMIN_ONLY',
      'โหมดเลือกช่วงวันที่ (DATE_RANGE) บนบริบทนี้อนุญาตเฉพาะผู้ดูแลระบบ (ADMIN) เท่านั้น',
      403
    );
  }

  if (normalizedMode === 'TODAY' || normalizedMode === 'THIS_MONTH' || normalizedMode === 'PREVIOUS_MONTH') {
    return window;
  }

  if (normalizedMode === 'MONTHLY') {
    const ym = String(params.yearMonth || '').trim();
    if (!window.allowedYearMonths.includes(ym)) {
      throw new ScannerSyncRangeError(
        'STAFF_MONTHLY_WINDOW_FORBIDDEN',
        `สิทธิ์เจ้าหน้าที่ผู้รับผิดชอบสามารถดึงข้อมูลรายเดือนได้เฉพาะเดือนปัจจุบัน (${window.currentYearMonth}) และเดือนก่อนหน้า 1 เดือน (${window.previousYearMonth}) ตามเวลาประเทศไทยเท่านั้น`,
        403
      );
    }
    return window;
  }

  const dateFrom = String(params.dateFrom || '').trim();
  if (dateFrom && isValidYmdDate(dateFrom) && dateFrom < window.earliestAllowedYmd) {
    throw new ScannerSyncRangeError(
      'STAFF_DATE_WINDOW_FORBIDDEN',
      `สิทธิ์เจ้าหน้าที่ผู้รับผิดชอบไม่สามารถดำเนินการกับข้อมูลย้อนหลังเกินเดือนก่อนหน้า 1 เดือนปฏิทินได้ (อนุญาตตั้งแต่ ${window.earliestAllowedYmd} เป็นต้นไป ตามเวลาประเทศไทย)`,
      403
    );
  }

  return window;
}

/**
 * แปลงและตรวจสอบเวลา HH:mm หรือ HH:mm:ss
 * คืนค่า { normalized: 'HH:mm:ss', compareBase: 'HH:mm:ss' }
 */
export function parseTimeOfDay(
  rawTime: string,
  boundary: 'start' | 'end'
): { normalized: string; compareBase: string } | null {
  const trimmed = rawTime.trim();
  const hhmm = /^(\d{2}):(\d{2})$/.exec(trimmed);
  if (hhmm) {
    const h = Number(hhmm[1]);
    const m = Number(hhmm[2]);
    if (h < 0 || h > 23 || m < 0 || m > 59) return null;
    const base = `${hhmm[1]}:${hhmm[2]}`;
    return {
      normalized: `${base}:${boundary === 'start' ? '00' : '59'}`,
      compareBase: `${base}:00`,
    };
  }

  const hhmmss = /^(\d{2}):(\d{2}):(\d{2})$/.exec(trimmed);
  if (hhmmss) {
    const h = Number(hhmmss[1]);
    const m = Number(hhmmss[2]);
    const s = Number(hhmmss[3]);
    if (h < 0 || h > 23 || m < 0 || m > 59 || s < 0 || s > 59) return null;
    const full = `${hhmmss[1]}:${hhmmss[2]}:${hhmmss[3]}`;
    return {
      normalized: full,
      compareBase: full,
    };
  }

  return null;
}

/**
 * คำนวณจำนวนวันปฏิทินระหว่าง startYmd ถึง endYmd (end - start)
 */
export function diffCalendarDaysYmd(startYmd: string, endYmd: string): number {
  const [sy, sm, sd] = startYmd.split('-').map(Number);
  const [ey, em, ed] = endYmd.split('-').map(Number);
  const startUtc = Date.UTC(sy, sm - 1, sd);
  const endUtc = Date.UTC(ey, em - 1, ed);
  return Math.round((endUtc - startUtc) / 86_400_000);
}

/**
 * ตรวจสอบและแปลงพารามิเตอร์ช่วงวันที่และเวลาสำหรับสั่งดึงข้อมูลจากเครื่องสแกน
 * ใช้เขตเวลา Asia/Bangkok (UTC+07:00) อย่างสม่ำเสมอ
 * ยกเลิกข้อจำกัด 90 วันสำหรับ DATE_RANGE / CUSTOM_RANGE และ ALL_RECORDS / FULL_HISTORICAL / ALL
 */
export function validateAndNormalizeScannerSyncRange(
  input: ScannerSyncRangeInput | undefined,
  options: {
    maxRangeDays?: number;
    defaultExeSyncDays: number;
    isScannerSyncCli: boolean;
    isScheduledSync?: boolean;
    referenceDate?: Date;
  }
): ResolvedScannerSyncRange {
  const defaultExeSyncDays = Math.max(1, Math.min(365, Math.floor(options.defaultExeSyncDays || 3)));
  const bkk = getCurrentBangkokDateParts(options.referenceDate || new Date());

  const hasExplicitRangeFields = Boolean(
    input?.dateFrom || input?.dateTo || input?.timeFrom || input?.timeTo
  );
  const hasYearMonth = Boolean(String(input?.yearMonth || '').trim());

  const rawMode = String(input?.syncMode || '').trim().toUpperCase();
  let syncMode: ScannerSyncMode;

  if (!rawMode) {
    if (hasYearMonth) {
      syncMode = 'MONTHLY';
    } else if (hasExplicitRangeFields) {
      syncMode = 'DATE_RANGE';
    } else {
      syncMode = 'ALL';
    }
  } else if (
    rawMode === 'TODAY' ||
    rawMode === 'DATE_RANGE' ||
    rawMode === 'ALL_RECORDS' ||
    rawMode === 'THIS_MONTH' ||
    rawMode === 'PREVIOUS_MONTH' ||
    rawMode === 'CUSTOM_RANGE' ||
    rawMode === 'MONTHLY' ||
    rawMode === 'FULL_HISTORICAL' ||
    rawMode === 'ALL'
  ) {
    syncMode = rawMode;
  } else if (rawMode === 'ALL_SUPPORTED') {
    syncMode = 'ALL';
  } else {
    throw new ScannerSyncRangeError(
      'INVALID_SYNC_MODE',
      `โหมดการดึงข้อมูลไม่ถูกต้อง (${rawMode}) รองรับเฉพาะ TODAY, DATE_RANGE หรือ ALL_RECORDS`
    );
  }

  if (syncMode === 'TODAY') {
    const filterFromBkk = `${bkk.todayYmd} 00:00:00`;
    const filterToBkk = `${bkk.todayYmd} 23:59:59`;
    const exeDaysArg = 1;
    const filterModeNotice = options.isScannerSyncCli
      ? `โปรแกรม ScannerSyncCli.exe อ่านข้อมูลย้อนหลัง 1 วัน (--days 1) แล้วระบบ Backend คัดกรองเฉพาะเวลาสแกนในวันนี้ (${filterFromBkk} ถึง ${filterToBkk} เวลาประเทศไทย) จับคู่บุคลากร และประมวลผลเวลาปฏิบัติงานอัตโนมัติ`
      : `ระบบอ่านข้อมูลจากโปรแกรมเครื่องสแกน แล้วคัดกรองเฉพาะเวลาสแกนในวันนี้ (${filterFromBkk} ถึง ${filterToBkk} เวลาประเทศไทย) บน Backend ก่อนบันทึก จับคู่บุคลากร และประมวลผลเวลาปฏิบัติงาน`;

    return {
      syncMode: 'TODAY',
      canonicalImportType: 'TODAY',
      yearMonth: null,
      timezone: 'Asia/Bangkok',
      filterFromBkk,
      filterToBkk,
      dateFrom: bkk.todayYmd,
      timeFrom: '00:00:00',
      dateTo: bkk.todayYmd,
      timeTo: '23:59:59',
      spanDays: 1,
      exeDaysArg,
      filterStrategy: 'BACKEND_POST_READ_FILTER',
      exeSupportsNativeDateTimeRange: false,
      filterModeNotice,
      exeLimitationWarning: null,
    };
  }

  if (syncMode === 'MONTHLY' || syncMode === 'THIS_MONTH' || syncMode === 'PREVIOUS_MONTH') {
    const staffWindow = getResponsibleStaffMonthWindow(options.referenceDate);
    const rawYm =
      syncMode === 'THIS_MONTH'
        ? staffWindow.currentYearMonth
        : syncMode === 'PREVIOUS_MONTH'
          ? staffWindow.previousYearMonth
          : String(input?.yearMonth || '').trim();
    const bounds = parseYearMonthBounds(rawYm);
    if (!bounds) {
      throw new ScannerSyncRangeError(
        'INVALID_YEAR_MONTH',
        `รูปแบบเดือนที่เลือกไม่ถูกต้อง (${rawYm || 'ว่าง'}) กรุณาระบุเป็น YYYY-MM เช่น 2026-11`
      );
    }

    const filterFromBkk = `${bounds.dateFrom} 00:00:00`;
    const filterToBkk = `${bounds.dateTo} 23:59:59`;
    const daysBackFromToday = Math.max(1, diffCalendarDaysYmd(bounds.dateFrom, bkk.todayYmd) + 1);
    const exeDaysArg = Math.max(1, Math.min(SCANNER_ALL_RECORDS_EXE_DAYS, Math.max(daysBackFromToday, bounds.daysInMonth)));
    const exeLimitationWarning =
      options.isScannerSyncCli && daysBackFromToday > 365
        ? `โปรแกรม ScannerSyncCli.exe รับพารามิเตอร์ --days ${exeDaysArg} (ไม่มี native date range/pagination บนตัวเครื่อง) ข้อมูลที่ดึงได้จริงขึ้นกับความจุหน่วยความจำของเครื่องสแกนแต่ละเครื่อง โดยข้อมูลสแกนดิบเดิมในฐานข้อมูลจะถูกจับคู่และประมวลผลครบถ้วน`
        : null;

    const filterModeNotice = options.isScannerSyncCli
      ? `ดึงข้อมูลรายเดือน ${bounds.yearMonth} (${filterFromBkk} ถึง ${filterToBkk} เวลาประเทศไทย) โดยส่ง --days ${exeDaysArg} ให้ ScannerSyncCli.exe แล้วคัดกรองเฉพาะรายการในเดือนที่เลือกบน Backend พร้อมกันข้อมูลซ้ำ จับคู่บุคลากร และประมวลผลเวลาปฏิบัติงาน`
      : `ดึงข้อมูลรายเดือน ${bounds.yearMonth} (${filterFromBkk} ถึง ${filterToBkk} เวลาประเทศไทย) โดยคัดกรองเฉพาะรายการในเดือนที่เลือกบน Backend พร้อมกันข้อมูลซ้ำ จับคู่บุคลากร และประมวลผลเวลาปฏิบัติงาน`;

    return {
      syncMode,
      canonicalImportType: 'MONTHLY',
      yearMonth: bounds.yearMonth,
      timezone: 'Asia/Bangkok',
      filterFromBkk,
      filterToBkk,
      dateFrom: bounds.dateFrom,
      timeFrom: '00:00:00',
      dateTo: bounds.dateTo,
      timeTo: '23:59:59',
      spanDays: bounds.daysInMonth,
      exeDaysArg,
      filterStrategy: 'BACKEND_POST_READ_FILTER',
      exeSupportsNativeDateTimeRange: false,
      filterModeNotice,
      exeLimitationWarning,
    };
  }

  if (syncMode === 'ALL_RECORDS' || syncMode === 'ALL' || syncMode === 'FULL_HISTORICAL') {
    const exeDaysArg = options.isScheduledSync
      ? defaultExeSyncDays
      : SCANNER_ALL_RECORDS_EXE_DAYS;
    const filterStrategy: ScannerFilterStrategy = options.isScannerSyncCli
      ? 'EXE_DAYS_WINDOW_NO_POST_FILTER'
      : 'ALL_DEVICE_EVENTS_NO_POST_FILTER';
    const exeLimitationWarning = options.isScannerSyncCli
      ? `ข้อจำกัดจริงของ ScannerSyncCli.exe / SDK เครื่องสแกน: โปรแกรมอ่านสแกนรับพารามิเตอร์ --days ${exeDaysArg} โดยไม่มี native pagination หรือ streaming บนตัวเครื่อง (ไม่ลบข้อมูลในเครื่องและไม่ปรับเวลาเครื่อง) จำนวนข้อมูลย้อนหลังที่อ่านได้จริงขึ้นอยู่กับหน่วยความจำที่เหลืออยู่ในเครื่องสแกนแต่ละเครื่อง และข้อมูลสแกนดิบเดิมทั้งหมดในฐานข้อมูลจะถูกตรวจสอบ Mapping และประมวลผลเป็น Batch อัตโนมัติ`
      : 'จำนวนข้อมูลย้อนหลังที่ได้จริงขึ้นอยู่กับความจุหน่วยความจำของเครื่องสแกนแต่ละเครื่อง โดยระบบจะนำเข้าแบบ Batch ตรวจสอบ Mapping ของ RAW เดิมที่ค้างทั้งหมด และประมวลผลเวลาปฏิบัติงานอัตโนมัติ';
    const filterModeNotice = options.isScannerSyncCli
      ? `ดึงข้อมูลทั้งหมดจากเครื่องสแกนที่เลือก (--days ${exeDaysArg} ไม่จำกัด 90 วัน) โดยไม่ตัดช่วงเวลาย่อย ตรวจสอบรายการซ้ำ จับคู่บุคลากร (รวม RAW เดิมที่ยังไม่ Map) และประมวลผลเวลาปฏิบัติงานแบบ Batch อัตโนมัติ`
      : 'ดึงข้อมูลทั้งหมดจากเครื่องสแกนที่เลือกโดยไม่จำกัดช่วงวัน ตรวจสอบรายการซ้ำ จับคู่บุคลากร และประมวลผลเวลาปฏิบัติงานแบบ Batch อัตโนมัติ';

    return {
      syncMode,
      canonicalImportType: syncMode === 'ALL_RECORDS' ? 'ALL_RECORDS' : 'FULL_HISTORICAL',
      yearMonth: null,
      timezone: 'Asia/Bangkok',
      filterFromBkk: null,
      filterToBkk: null,
      dateFrom: null,
      timeFrom: null,
      dateTo: null,
      timeTo: null,
      spanDays: null,
      exeDaysArg,
      filterStrategy,
      exeSupportsNativeDateTimeRange: false,
      filterModeNotice,
      exeLimitationWarning,
    };
  }

  // DATE_RANGE / CUSTOM_RANGE (ไม่จำกัด 90 วัน — รองรับข้ามเดือนและข้ามปี)
  const dateFrom = String(input?.dateFrom || '').trim();
  const dateTo = String(input?.dateTo || '').trim();
  const rawTimeFrom = String(input?.timeFrom ?? '00:00').trim() || '00:00';
  const rawTimeTo = String(input?.timeTo ?? '23:59').trim() || '23:59';

  if (!dateFrom || !dateTo) {
    throw new ScannerSyncRangeError(
      'INVALID_DATE_TIME_RANGE',
      'กรุณาระบุทั้งตั้งแต่วันที่และถึงวันที่สำหรับการดึงข้อมูลแบบเลือกช่วงวันที่'
    );
  }

  if (!isValidYmdDate(dateFrom)) {
    throw new ScannerSyncRangeError(
      'INVALID_DATE_TIME_RANGE',
      `รูปแบบหรือค่าของ "ตั้งแต่วันที่" ไม่ถูกต้อง (${dateFrom}) กรุณาระบุเป็น YYYY-MM-DD ที่ถูกต้องตามปฏิทิน`
    );
  }

  if (!isValidYmdDate(dateTo)) {
    throw new ScannerSyncRangeError(
      'INVALID_DATE_TIME_RANGE',
      `รูปแบบหรือค่าของ "ถึงวันที่" ไม่ถูกต้อง (${dateTo}) กรุณาระบุเป็น YYYY-MM-DD ที่ถูกต้องตามปฏิทิน`
    );
  }

  const parsedStart = parseTimeOfDay(rawTimeFrom, 'start');
  if (!parsedStart) {
    throw new ScannerSyncRangeError(
      'INVALID_DATE_TIME_RANGE',
      `รูปแบบ "เวลาเริ่มต้น" ไม่ถูกต้อง (${rawTimeFrom}) กรุณาระบุเป็น HH:mm หรือ HH:mm:ss`
    );
  }

  const parsedEnd = parseTimeOfDay(rawTimeTo, 'end');
  if (!parsedEnd) {
    throw new ScannerSyncRangeError(
      'INVALID_DATE_TIME_RANGE',
      `รูปแบบ "เวลาสิ้นสุด" ไม่ถูกต้อง (${rawTimeTo}) กรุณาระบุเป็น HH:mm หรือ HH:mm:ss`
    );
  }

  const startCompare = `${dateFrom} ${parsedStart.compareBase}`;
  const endCompare = `${dateTo} ${parsedEnd.compareBase}`;
  if (startCompare > endCompare) {
    throw new ScannerSyncRangeError(
      'INVALID_DATE_TIME_RANGE',
      `วันและเวลาเริ่มต้น (${dateFrom} ${rawTimeFrom}) ต้องไม่มากกว่าวันและเวลาสิ้นสุด (${dateTo} ${rawTimeTo})`
    );
  }

  const spanDays = diffCalendarDaysYmd(dateFrom, dateTo) + 1;
  const filterFromBkk = `${dateFrom} ${parsedStart.normalized}`;
  const filterToBkk = `${dateTo} ${parsedEnd.normalized}`;

  // คำนวณจำนวนวันย้อนหลังจากวันนี้ (Asia/Bangkok) เพื่อให้ ScannerSyncCli.exe ดึงย้อนหลังครอบคลุมถึง dateFrom โดยไม่จำกัดที่ 90 วัน
  const daysBackFromToday = Math.max(1, diffCalendarDaysYmd(dateFrom, bkk.todayYmd) + 1);
  const exeDaysArg = Math.max(1, Math.min(SCANNER_ALL_RECORDS_EXE_DAYS, Math.max(daysBackFromToday, spanDays)));

  const exeLimitationWarning =
    options.isScannerSyncCli && (daysBackFromToday > 90 || spanDays > 90)
      ? `โปรแกรม ScannerSyncCli.exe ไม่รองรับพารามิเตอร์ช่วงวันที่ตรงบนตัวเครื่อง (ไม่มี native pagination/streaming) ระบบจะส่ง --days ${exeDaysArg} แล้วคัดกรองช่วง ${dateFrom} ถึง ${dateTo} บน Backend ทั้งนี้จำนวนสแกนย้อนหลังที่ดึงได้จากเครื่องขึ้นอยู่กับความจุหน่วยความจำของเครื่องสแกนแต่ละเครื่อง ส่วนข้อมูล RAW ที่มีอยู่ในฐานข้อมูลแล้วในช่วงนี้จะถูกนำมา Mapping และประมวลผลครบถ้วน`
      : null;

  const filterModeNotice = options.isScannerSyncCli
    ? `โปรแกรม ScannerSyncCli.exe อ่านข้อมูลย้อนหลังครอบคลุม (--days ${exeDaysArg}) แล้วระบบ Backend คัดกรองเฉพาะรายการสแกนในช่วง ${filterFromBkk} ถึง ${filterToBkk} (Asia/Bangkok, ${spanDays} วัน) ตรวจสอบรายการซ้ำ จับคู่บุคลากร (รวม RAW เดิมที่ค้าง) และประมวลผลเวลาปฏิบัติงานแบบ Batch`
    : `ระบบอ่านข้อมูลจากโปรแกรมเครื่องสแกน แล้วคัดกรองเฉพาะรายการสแกนในช่วง ${filterFromBkk} ถึง ${filterToBkk} (Asia/Bangkok, ${spanDays} วัน) บน Backend พร้อมตรวจสอบรายการซ้ำ จับคู่บุคลากร และประมวลผลเวลาปฏิบัติงานแบบ Batch`;

  return {
    syncMode: syncMode === 'CUSTOM_RANGE' ? 'CUSTOM_RANGE' : 'DATE_RANGE',
    canonicalImportType: syncMode === 'CUSTOM_RANGE' ? 'CUSTOM_RANGE' : 'DATE_RANGE',
    yearMonth: null,
    timezone: 'Asia/Bangkok',
    filterFromBkk,
    filterToBkk,
    dateFrom,
    timeFrom: parsedStart.normalized,
    dateTo,
    timeTo: parsedEnd.normalized,
    spanDays,
    exeDaysArg,
    filterStrategy: 'BACKEND_POST_READ_FILTER',
    exeSupportsNativeDateTimeRange: false,
    filterModeNotice,
    exeLimitationWarning,
  };
}

/**
 * ตรวจสอบว่าเวลาสแกนมาตรฐาน (Asia/Bangkok 'YYYY-MM-DD HH:mm:ss') อยู่ในช่วงที่เลือกหรือไม่
 */
export function isCanonicalBkkTimeInRange(
  canonicalBkkTime: string,
  filterFromBkk: string | null,
  filterToBkk: string | null
): boolean {
  if (!filterFromBkk || !filterToBkk) {
    return true;
  }
  return canonicalBkkTime >= filterFromBkk && canonicalBkkTime <= filterToBkk;
}
