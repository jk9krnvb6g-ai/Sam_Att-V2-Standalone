/**
 * ============================================================================
 * ยูทิลิตี้คำนวณการแสดงผลวันที่วันหยุดและวันเสาร์-อาทิตย์แบบมาตรฐานเดียวทั้งระบบ (REQ-02)
 * ไฟล์: frontend/src/utils/holidayDateDisplay.ts
 * ============================================================================
 * ข้อกำหนด:
 * - คำนวณวันในสัปดาห์จากวันที่ YYYY-MM-DD ตามปฏิทิน Asia/Bangkok (ไม่ขึ้นกับ Timezone ของเบราว์เซอร์)
 * - วันเสาร์: แสดง "วันเสาร์" สีแดง
 * - วันอาทิตย์: แสดง "วันอาทิตย์" สีแดง
 * - วันหยุดราชการ/วันหยุดโรงพยาบาล (รองรับขอบเขต PERSON > DEPARTMENT > ALL): แสดงชื่อวันหยุดจริงสีแดง
 * - หากวันหยุดตรงกับวันเสาร์หรือวันอาทิตย์: แสดงทั้งสองอย่างคู่กันอย่างชัดเจนโดยไม่ซ้ำซ้อน
 * - ใช้เฉพาะกับวันที่ปฏิบัติงาน/วันที่เวร (ห้ามใช้กับ created_at, updated_at, DOB หรือ audit timestamps)
 */

export interface HolidayCalendarEntry {
  id?: number;
  holiday_date: string;
  holiday_name: string;
  category?: string;
  scope_type?: string | null;
  department_name?: string | null;
  person_id?: string | null;
  override_policy?: string | null;
  is_active?: number | boolean | null;
}

export interface WorkDateHolidayMeta {
  ymd: string;
  dayOfWeek: number; // 0 = อา., 1 = จ., ..., 6 = ส.
  isSaturday: boolean;
  isSunday: boolean;
  isWeekend: boolean;
  weekendLabel: 'วันเสาร์' | 'วันอาทิตย์' | null;
  holidayNames: string[];
  isHoliday: boolean;
  isSpecialRedDate: boolean;
  subLabels: string[];
  combinedRedLabel: string | null;
}

export function normalizeWorkDateYmd(raw: unknown): string {
  if (!raw) return '';
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const bkkMs = raw.getTime() + 7 * 3600_000;
    const d = new Date(bkkMs);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
      d.getUTCDate()
    ).padStart(2, '0')}`;
  }
  const s = String(raw).trim();
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : '';
}

export function getBangkokDayOfWeekFromYmd(ymd: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return -1;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!y || mo < 1 || mo > 12 || d < 1 || d > 31) return -1;
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

export function resolveMatchedHolidaysForWorkDate(params: {
  ymd: string;
  personId?: string | null;
  departmentName?: string | null;
  holidays?: ReadonlyArray<HolidayCalendarEntry> | null;
}): HolidayCalendarEntry[] {
  const { ymd, personId, departmentName, holidays } = params;
  if (!ymd || !Array.isArray(holidays) || holidays.length === 0) {
    return [];
  }

  const pid = personId ? String(personId).trim() : '';
  const dept = departmentName ? String(departmentName).trim() : '';

  const personScoped: HolidayCalendarEntry[] = [];
  const deptScoped: HolidayCalendarEntry[] = [];
  const allScoped: HolidayCalendarEntry[] = [];

  for (const h of holidays) {
    if (!h) continue;
    if (h.is_active !== undefined && h.is_active !== null && Number(h.is_active) !== 1 && h.is_active !== true) {
      continue;
    }
    const hYmd = normalizeWorkDateYmd(h.holiday_date);
    if (hYmd !== ymd) continue;

    const scope = String(h.scope_type || 'ALL').trim().toUpperCase();
    if (scope === 'PERSON') {
      if (pid && String(h.person_id || '').trim() === pid) {
        personScoped.push(h);
      }
    } else if (scope === 'DEPARTMENT') {
      if (dept && String(h.department_name || '').trim() === dept) {
        deptScoped.push(h);
      }
    } else {
      allScoped.push(h);
    }
  }

  if (personScoped.length > 0) return personScoped;
  if (deptScoped.length > 0) return deptScoped;
  return allScoped;
}

export function resolveWorkDateHolidayMeta(params: {
  workDate: unknown;
  personId?: string | null;
  departmentName?: string | null;
  holidays?: ReadonlyArray<HolidayCalendarEntry> | null;
}): WorkDateHolidayMeta {
  const ymd = normalizeWorkDateYmd(params.workDate);
  const dayOfWeek = getBangkokDayOfWeekFromYmd(ymd);
  const isSaturday = dayOfWeek === 6;
  const isSunday = dayOfWeek === 0;
  const isWeekend = isSaturday || isSunday;
  const weekendLabel: 'วันเสาร์' | 'วันอาทิตย์' | null = isSaturday
    ? 'วันเสาร์'
    : isSunday
      ? 'วันอาทิตย์'
      : null;

  const matched = resolveMatchedHolidaysForWorkDate({
    ymd,
    personId: params.personId,
    departmentName: params.departmentName,
    holidays: params.holidays,
  });

  const holidayNames: string[] = [];
  const seenNames = new Set<string>();
  for (const h of matched) {
    const cleanName = String(h.holiday_name || '').trim();
    if (!cleanName) continue;
    const key = cleanName.toLowerCase();
    if (!seenNames.has(key)) {
      seenNames.add(key);
      holidayNames.push(cleanName);
    }
  }

  const subLabels: string[] = [];
  if (weekendLabel) {
    subLabels.push(weekendLabel);
  }
  for (const name of holidayNames) {
    if (weekendLabel && name === weekendLabel) continue;
    subLabels.push(name);
  }

  const isHoliday = holidayNames.length > 0;
  const isSpecialRedDate = isWeekend || isHoliday;

  return {
    ymd,
    dayOfWeek,
    isSaturday,
    isSunday,
    isWeekend,
    weekendLabel,
    holidayNames,
    isHoliday,
    isSpecialRedDate,
    subLabels,
    combinedRedLabel: subLabels.length > 0 ? subLabels.join(' · ') : null,
  };
}
