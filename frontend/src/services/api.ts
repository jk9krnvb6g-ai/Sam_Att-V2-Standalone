/**
 * ============================================================================
 * โมดูลเชื่อมต่อ Backend API (Frontend API Service & HttpOnly Cookie + CSRF Manager)
 * ไฟล์: frontend/src/services/api.ts
 * ============================================================================
 * หน้าที่หลัก:
 * 1. ยกเลิกการเก็บ JWT Token ใน localStorage เพื่อป้องกันความเสี่ยงจาก XSS (แก้ไข P1 ข้อ 12)
 * 2. ใช้ HttpOnly, Secure, SameSite=Strict Cookie (`sam_att_session`) ร่วมกับ CSRF Token (`sam_att_csrf`)
 * 3. ฟังก์ชัน apiRequest(): ตัวกลางสำหรับส่ง HTTP Request ไปยัง /api/Sam_Att/*
 *    โดยตั้งค่า `credentials: 'include'` และแนบ Header `X-CSRF-Token` ให้อัตโนมัติ
 * 4. แปลงข้อผิดพลาดจากฝั่งเซิร์ฟเวอร์ให้อยู่ในรูปออบเจกต์ ApiClientError
 * 5. ฟังก์ชัน downloadLatenessCsv(): ดาวน์โหลดไฟล์รายงาน CSV สำหรับเปิดในโปรแกรม Excel
 */

import { isPreviewModeActive, handlePreviewApiRequest } from './previewSandbox.ts';
import { buildClientXlsxBlob, buildCsvBlobFromTable } from '../utils/previewExport.ts';

export type UserRole = 'ADMIN' | 'RESPONSIBLE_STAFF' | 'GENERAL_USER';

export interface AuthUser {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  approvedPersonId: string | null;
  mustChangePassword?: boolean;
  canSubmitDepartmentShift?: boolean;
  departmentSubmitEligibility?: {
    allowed: boolean;
    departmentCode: string | null;
    departmentName: string | null;
    reasonCode?: string;
  };
  personProfile?: {
    person_id: string;
    fingle_id: string | null;
    full_name: string;
    position_name: string | null;
    department_code?: string | null;
    department_name: string;
    personnel_type_name: string;
  } | null;
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly requestId?: string;
  public readonly failClosed?: boolean;
  public readonly data?: any;

  constructor(
    status: number,
    code: string,
    message: string,
    requestId?: string,
    failClosed?: boolean,
    data?: any
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.failClosed = failClosed;
    this.data = data;
  }
}

const API_BASE = '/api/Sam_Att';
const LEGACY_LOCALSTORAGE_JWT_KEY = 'sam_att_v2_token';
const CSRF_COOKIE_NAME = 'sam_att_csrf';

// เก็บเฉพาะในหน่วยความจำ (In-Memory Only) ห้ามเก็บ JWT ลง localStorage เด็ดขาด (แก้ไข P1 ข้อ 12)
// รองรับทั้ง HttpOnly Cookie (โหมดใช้งานจริง) และ In-Memory Bearer Fallback เมื่อเปิดผ่าน Cross-Origin Preview iFrame ที่เบราว์เซอร์บล็อก 3rd-party Cookie
let inMemoryCsrfToken: string | null = null;
let inMemorySessionJwt: string | null = null;

function readCsrfCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const pairs = document.cookie.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    if (k === CSRF_COOKIE_NAME) {
      try {
        return decodeURIComponent(v);
      } catch {
        return v;
      }
    }
  }
  return null;
}

/**
 * อ่านค่าสถานะเซสชัน/CSRF Token สำหรับตรวจสอบว่าเบราว์เซอร์มีเซสชันอยู่หรือไม่
 * พร้อมล้างค่า JWT เก่าที่อาจตกค้างใน localStorage ทิ้งอัตโนมัติ
 */
export function getStoredToken(): string | null {
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem(LEGACY_LOCALSTORAGE_JWT_KEY)) {
      localStorage.removeItem(LEGACY_LOCALSTORAGE_JWT_KEY);
    }
  } catch {
    // ignore storage access issues
  }
  return inMemoryCsrfToken || readCsrfCookie() || inMemorySessionJwt;
}

/**
 * บันทึกหรือล้างค่า CSRF Token ในหน่วยความจำเมื่อเข้าสู่ระบบหรือออกจากระบบ
 */
export function setStoredToken(csrfToken: string | null): void {
  inMemoryCsrfToken = csrfToken;
  if (!csrfToken) {
    inMemorySessionJwt = null;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(LEGACY_LOCALSTORAGE_JWT_KEY);
    }
  } catch {
    // ignore
  }
}

/**
 * สร้าง HTTP Headers สำหรับคำขอที่ต้องยืนยันตัวตน (รวมถึง SSE Stream)
 * โดยส่ง X-CSRF-Token และ In-Memory Bearer Fallback เสมอโดยไม่แตะต้อง localStorage
 */
export function getAuthRequestHeaders(extra?: Record<string, string>): Record<string, string> {
  const csrfToken = inMemoryCsrfToken || readCsrfCookie();
  const headers: Record<string, string> = {
    'X-Requested-With': 'SamAttV2Client',
    ...(extra || {}),
  };
  if (csrfToken) {
    headers['X-CSRF-Token'] = csrfToken;
  }
  if (inMemorySessionJwt && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${inMemorySessionJwt}`;
  }
  return headers;
}

/**
 * ฟังก์ชันกลางสำหรับเรียกใช้งาน REST API ภายใต้ /api/Sam_Att/*
 * ส่ง HttpOnly Cookie ไปพร้อมกับ `credentials: 'include'` และแนบ `X-CSRF-Token`
 */
export async function apiRequest<T = any>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  if (isPreviewModeActive()) {
    try {
      return await handlePreviewApiRequest<T>(endpoint, options);
    } catch (err: any) {
      if (err && err.isPreviewApiError) {
        throw new ApiClientError(err.status || 400, err.code || 'PREVIEW_ERROR', err.message);
      }
      throw err;
    }
  }
  const headers = getAuthRequestHeaders(options.headers as Record<string, string> | undefined);

  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    credentials: 'include',
    headers,
  });

  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    let errData: any = {};
    if (contentType.includes('application/json')) {
      errData = await res.json().catch(() => ({}));
    }
    throw new ApiClientError(
      res.status,
      errData.error || errData.code || `HTTP_${res.status}`,
      errData.message || `เกิดข้อผิดพลาดในการเชื่อมต่อ (${res.status})`,
      errData.requestId,
      Boolean(errData.failClosed),
      errData
    );
  }

  if (contentType.includes('text/csv')) {
    return (await res.text()) as unknown as T;
  }

  const jsonData = await res.json();
  if (jsonData && typeof jsonData === 'object') {
    if (typeof jsonData.csrfToken === 'string') {
      inMemoryCsrfToken = jsonData.csrfToken;
    }
    if (typeof jsonData.token === 'string') {
      inMemorySessionJwt = jsonData.token;
    }
  }
  return jsonData as T;
}

/**
 * ฟังก์ชันดาวน์โหลดรายงานสถิติการมาสายเป็นไฟล์ .csv
 */
export async function downloadLatenessCsv(params: {
  dateFrom: string;
  dateTo: string;
  department?: string;
  personnelType?: string;
}): Promise<void> {
  const qs = new URLSearchParams({
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    ...(params.department ? { department: params.department } : {}),
    ...(params.personnelType ? { personnelType: params.personnelType } : {}),
  });

  const csvText = await apiRequest<string>(`/reports/lateness/export.csv?${qs.toString()}`);
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `sam_att_lateness_${params.dateFrom}_${params.dateTo}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * ฟังก์ชันดาวน์โหลดไฟล์แม่แบบตารางเวร Excel (.xlsx)
 */
export async function downloadShiftImportTemplateXlsx(): Promise<void> {
  if (isPreviewModeActive()) {
    const csvSample =
      'person_id,full_name,work_date,shift_code\nSAM-1001,นางสาวณัฐธิดา สุขสวัสดิ์,2026-12-01,M\nSAM-1002,นายธนกฤต วงศ์สุวรรณ,2026-12-01,A\n';
    const blob = new Blob([csvSample], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Preview_Sam_Att_Schedule_Import_Template.xlsx';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return;
  }
  const csrfToken = inMemoryCsrfToken || readCsrfCookie();
  const headers: Record<string, string> = {
    'X-Requested-With': 'SamAttV2Client',
  };
  if (csrfToken) {
    headers['X-CSRF-Token'] = csrfToken;
  }
  if (inMemorySessionJwt) {
    headers['Authorization'] = `Bearer ${inMemorySessionJwt}`;
  }

  const res = await fetch(`${API_BASE}/shift-assignments/import-template.xlsx`, {
    method: 'GET',
    credentials: 'include',
    headers,
  });

  if (!res.ok) {
    throw new ApiClientError(
      res.status,
      `HTTP_${res.status}`,
      'ไม่สามารถดาวน์โหลดไฟล์ Template Excel ได้'
    );
  }

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'Sam_Att_Schedule_Import_Template.xlsx';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function downloadAuthenticatedBlob(
  endpoint: string,
  fallbackFilename: string,
  errorMessage: string
): Promise<void> {
  if (isPreviewModeActive()) {
    const queryIdx = endpoint.indexOf('?');
    const pathOnly = queryIdx >= 0 ? endpoint.slice(0, queryIdx) : endpoint;
    const rawQs = queryIdx >= 0 ? endpoint.slice(queryIdx + 1) : '';
    let blob: Blob | null = null;

    if (
      pathOnly === '/reports/center/export.xlsx' ||
      pathOnly === '/reports/center/export.csv' ||
      pathOnly === '/reports/lateness/export.xlsx' ||
      pathOnly === '/reports/lateness/export.csv'
    ) {
      const qs = new URLSearchParams(rawQs);
      if (
        pathOnly === '/reports/lateness/export.xlsx' ||
        pathOnly === '/reports/lateness/export.csv'
      ) {
        qs.set('reportType', 'LATENESS');
      }
      qs.set('page', '1');
      qs.set('pageSize', 'ALL');
      const reportRes = await handlePreviewApiRequest<any>(`/reports/center?${qs.toString()}`);
      const headers: string[] = reportRes.headers || [];
      const rows: Array<Array<string | number>> = reportRes.rows || [];
      const summaryRows: Array<{ metric: string; value: string | number; unit: string }> =
        reportRes.summaryRows || [];
      if (pathOnly.endsWith('.csv')) {
        blob = buildCsvBlobFromTable(headers, rows);
      } else {
        blob = buildClientXlsxBlob([
          {
            name: 'สรุปภาพรวม',
            title: `${reportRes.titleThai || 'รายงาน'} — โรงพยาบาลสามชุก`,
            subtitle: reportRes.subtitleThai || 'Preview Sandbox',
            headers: ['ตัวชี้วัดสรุป', 'ค่า / จำนวน', 'หน่วย'],
            rows: summaryRows.map((s) => [s.metric, s.value, s.unit]),
          },
          {
            name: 'รายละเอียดรายงาน',
            title: reportRes.titleThai || 'รายละเอียดรายงาน',
            subtitle: reportRes.subtitleThai || 'Preview Sandbox',
            headers,
            rows,
          },
        ]);
      }
    } else if (pathOnly === '/holidays/export.csv' || pathOnly === '/holidays/export.xlsx') {
      const holRes = await handlePreviewApiRequest<any>(
        `/holidays${rawQs ? `?${rawQs}` : ''}`
      );
      const headers = ['วันที่', 'ชื่อวันหยุด', 'หมวดหมู่', 'ขอบเขต', 'สถานะ'];
      const rows = (holRes.items || []).map((h: any) => [
        h.holiday_date,
        h.holiday_name,
        h.category,
        h.scope_type,
        Number(h.is_active ?? 1) === 1 ? 'ใช้งาน' : 'ปิดใช้งาน',
      ]);
      blob = pathOnly.endsWith('.csv')
        ? buildCsvBlobFromTable(headers, rows)
        : buildClientXlsxBlob([
            { name: 'ปฏิทินวันหยุด', title: 'ปฏิทินวันหยุดโรงพยาบาล (Preview Sandbox)', headers, rows },
          ]);
    } else if (pathOnly === '/shift-assignments/export.xlsx') {
      const saRes = await handlePreviewApiRequest<any>(
        `/shift-assignments${rawQs ? `?${rawQs}` : ''}`
      );
      const headers = ['วันที่เวร', 'รหัสบุคลากร', 'ชื่อ-สกุล', 'หน่วยงาน', 'รหัสกะ', 'เวลากะ', 'สถานะ'];
      const rows = (saRes.items || []).map((sa: any) => [
        sa.work_date,
        sa.person_id,
        sa.full_name,
        sa.department_name,
        sa.shift_code,
        `${sa.start_time || ''}-${sa.end_time || ''}`,
        sa.status,
      ]);
      blob = buildClientXlsxBlob([
        { name: 'ตารางเวร', title: 'ตารางเวรบุคลากร (Preview Sandbox)', headers, rows },
      ]);
    } else if (pathOnly === '/holidays/import-template.xlsx') {
      blob = buildClientXlsxBlob([
        {
          name: 'HolidayTemplate',
          title: 'แม่แบบนำเข้าปฏิทินวันหยุด (Preview Sandbox)',
          headers: ['holiday_date', 'holiday_name', 'category', 'scope_type', 'override_policy'],
          rows: [['2026-12-05', 'วันพ่อแห่งชาติ', 'PUBLIC', 'ALL', 'EXEMPT']],
        },
      ]);
    }

    if (!blob) {
      const previewNotice = `\ufeffSAM_ATT Preview Sandbox Export (${fallbackFilename})\nหมายเหตุ: ไฟล์จำลองเพื่อทดสอบการส่งออกใน Preview Mode ไม่ใช่ข้อมูลจริงจากฐานข้อมูล Production\nendpoint,${endpoint}\n`;
      blob = new Blob([previewNotice], {
        type: fallbackFilename.endsWith('.csv')
          ? 'text/csv;charset=utf-8;'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Preview_${fallbackFilename}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return;
  }
  const csrfToken = inMemoryCsrfToken || readCsrfCookie();
  const headers: Record<string, string> = {
    'X-Requested-With': 'SamAttV2Client',
  };
  if (csrfToken) {
    headers['X-CSRF-Token'] = csrfToken;
  }
  if (inMemorySessionJwt) {
    headers['Authorization'] = `Bearer ${inMemorySessionJwt}`;
  }

  const res = await fetch(`${API_BASE}${endpoint}`, {
    method: 'GET',
    credentials: 'include',
    headers,
  });

  if (!res.ok) {
    const contentType = res.headers.get('content-type') || '';
    let errData: any = {};
    if (contentType.includes('application/json')) {
      errData = await res.json().catch(() => ({}));
    }
    throw new ApiClientError(
      res.status,
      errData.error || `HTTP_${res.status}`,
      errData.message || errorMessage,
      errData.requestId
    );
  }

  const disposition = res.headers.get('content-disposition') || '';
  const fnMatch = disposition.match(/filename="?([^"]+)"?/i);
  const filename = fnMatch?.[1] || fallbackFilename;

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function downloadReportCenterXlsx(params: {
  reportType: string;
  dateFrom: string;
  dateTo: string;
  department?: string;
  personnelType?: string;
}): Promise<void> {
  const qs = new URLSearchParams({
    reportType: params.reportType,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    ...(params.department ? { department: params.department } : {}),
    ...(params.personnelType ? { personnelType: params.personnelType } : {}),
  });
  await downloadAuthenticatedBlob(
    `/reports/center/export.xlsx?${qs.toString()}`,
    `sam_att_${params.reportType.toLowerCase()}_${params.dateFrom}_${params.dateTo}.xlsx`,
    'ไม่สามารถดาวน์โหลดไฟล์รายงาน Excel (.xlsx) ได้'
  );
}

export async function downloadReportCenterCsv(params: {
  reportType: string;
  dateFrom: string;
  dateTo: string;
  department?: string;
  personnelType?: string;
}): Promise<void> {
  const qs = new URLSearchParams({
    reportType: params.reportType,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    ...(params.department ? { department: params.department } : {}),
    ...(params.personnelType ? { personnelType: params.personnelType } : {}),
  });
  await downloadAuthenticatedBlob(
    `/reports/center/export.csv?${qs.toString()}`,
    `sam_att_${params.reportType.toLowerCase()}_${params.dateFrom}_${params.dateTo}.csv`,
    'ไม่สามารถดาวน์โหลดไฟล์รายงาน CSV ได้'
  );
}

export async function downloadLatenessXlsx(params: {
  dateFrom: string;
  dateTo: string;
  department?: string;
  personnelType?: string;
}): Promise<void> {
  const qs = new URLSearchParams({
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    ...(params.department ? { department: params.department } : {}),
    ...(params.personnelType ? { personnelType: params.personnelType } : {}),
  });
  await downloadAuthenticatedBlob(
    `/reports/lateness/export.xlsx?${qs.toString()}`,
    `sam_att_lateness_${params.dateFrom}_${params.dateTo}.xlsx`,
    'ไม่สามารถดาวน์โหลดไฟล์ Excel รายงานการมาสายได้'
  );
}

export async function downloadHolidaysCsv(params: {
  year?: string;
  dateFrom?: string;
  dateTo?: string;
}): Promise<void> {
  const qs = new URLSearchParams();
  if (params.year) qs.set('year', params.year);
  if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params.dateTo) qs.set('dateTo', params.dateTo);
  await downloadAuthenticatedBlob(
    `/holidays/export.csv?${qs.toString()}`,
    `sam_att_holidays_${params.year || 'all'}.csv`,
    'ไม่สามารถส่งออกปฏิทินวันหยุด CSV ได้'
  );
}

export async function downloadShiftAssignmentsXlsx(params: {
  dateFrom: string;
  dateTo: string;
  department?: string;
  workGroupName?: string;
  personnelType?: string;
  shiftId?: string;
  status?: string;
}): Promise<void> {
  const qs = new URLSearchParams({
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    ...(params.department && params.department !== 'ALL' ? { department: params.department } : {}),
    ...(params.workGroupName && params.workGroupName !== 'ALL'
      ? { workGroupName: params.workGroupName }
      : {}),
    ...(params.personnelType && params.personnelType !== 'ALL'
      ? { personnelType: params.personnelType }
      : {}),
    ...(params.shiftId && params.shiftId !== 'ALL' ? { shiftId: params.shiftId } : {}),
    ...(params.status && params.status !== 'ALL' ? { status: params.status } : {}),
  });
  await downloadAuthenticatedBlob(
    `/shift-assignments/export.xlsx?${qs.toString()}`,
    `sam_att_shifts_${params.dateFrom}_${params.dateTo}.xlsx`,
    'ไม่สามารถส่งออกตารางเวร Excel (.xlsx) ได้'
  );
}

export async function downloadHolidayImportTemplateXlsx(): Promise<void> {
  await downloadAuthenticatedBlob(
    '/holidays/import-template.xlsx',
    'Sam_Att_Holiday_Template.xlsx',
    'ไม่สามารถดาวน์โหลดไฟล์แม่แบบวันหยุด Excel (.xlsx) ได้'
  );
}

export async function downloadHolidaysXlsx(params: {
  year?: string;
  dateFrom?: string;
  dateTo?: string;
}): Promise<void> {
  const qs = new URLSearchParams();
  if (params.year) qs.set('year', params.year);
  if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params.dateTo) qs.set('dateTo', params.dateTo);
  await downloadAuthenticatedBlob(
    `/holidays/export.xlsx?${qs.toString()}`,
    `sam_att_holidays_${params.year || 'all'}.xlsx`,
    'ไม่สามารถส่งออกปฏิทินวันหยุด Excel (.xlsx) ได้'
  );
}

export async function downloadDepartmentShiftTemplateXlsx(periodYm?: string): Promise<void> {
  if (isPreviewModeActive()) {
    const ym = periodYm || '2026-12';
    const blob = buildClientXlsxBlob([
      {
        name: 'ShiftTemplate',
        title: `แม่แบบส่งตารางเวรหน่วยงาน (${ym})`,
        headers: ['person_id', 'full_name', 'work_date', 'shift_code'],
        rows: [
          ['SAM-1001', 'นางสาวณัฐธิดา สุขสวัสดิ์', `${ym}-01`, 'M'],
          ['SAM-1001', 'นางสาวณัฐธิดา สุขสวัสดิ์', `${ym}-02`, 'A'],
        ],
      },
    ]);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Preview_Department_Shift_Template_${ym}.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return;
  }
  const qs = new URLSearchParams();
  if (periodYm) qs.set('periodYm', periodYm);
  const query = qs.toString();
  await downloadAuthenticatedBlob(
    `/shift-submissions/template.xlsx${query ? `?${query}` : ''}`,
    `Sam_Att_Department_Shift_Template${periodYm ? `_${periodYm}` : ''}.xlsx`,
    'ไม่สามารถดาวน์โหลดไฟล์ Template ตารางเวรหน่วยงาน (.xlsx) ได้'
  );
}

