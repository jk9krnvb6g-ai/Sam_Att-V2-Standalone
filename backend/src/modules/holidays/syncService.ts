/**
 * ============================================================================
 * Holiday Import Diff Engine, Provenance Audit & SSRF-Safe Official Sync
 * File: backend/src/modules/holidays/syncService.ts
 * ============================================================================
 */

import { Router } from 'express';
import crypto from 'crypto';
import dns from 'dns';
import net from 'net';
import {
  dbQuery,
  dbExecute,
  dbTransaction,
  type DbTransactionContext,
} from '../../database/adapter.ts';
import { requireAuth, requireRoles } from '../../middleware/auth.ts';
import { getCurrentBangkokDateParts } from '../../utils/crypto.ts';
import {
  buildWorkbookBuffer,
  buildXlsxBufferFromRows,
  isValidCalendarYmd,
  normalizeExcelWorkDate,
  parseCsvMatrix,
  parseHolidayImportRowsFromCsvOrXlsx,
  type ParsedHolidayImportRow,
} from '../../utils/xlsx.ts';
import { writeAuditLog } from '../audit/service.ts';
import { isPeriodClosed } from '../periods/lock.ts';
import {
  ALLOWED_HOLIDAY_CATEGORIES,
  loadHospitalHolidaysForRange,
  mapLegacyHolidayTypeToCategory,
  normalizeHolidayDateYmd,
  type HospitalHolidayRow,
} from './service.ts';

export const holidaySyncRouter = Router();

export const OFFICIAL_HOLIDAY_ALLOWED_DOMAINS = [
  'soc.go.th',
  'thaigov.go.th',
  'ratchakitcha.soc.go.th',
  'data.go.th',
] as const;

export interface HolidaySyncHttpResponse {
  status: number;
  contentType: string;
  bodyText: string;
  headers?: Record<string, string>;
}

export type HolidayHttpFetcher = (
  url: string,
  options: { timeoutMs: number }
) => Promise<HolidaySyncHttpResponse>;

let customHttpFetcherForTests: HolidayHttpFetcher | null = null;
let customDnsLookupForTests:
  | ((hostname: string) => Promise<Array<{ address: string; family: number }>>)
  | null = null;

export function setHolidayHttpFetcherForTests(fetcher: HolidayHttpFetcher | null): void {
  customHttpFetcherForTests = fetcher;
}

export function setHolidayDnsLookupForTests(
  lookupFn: ((hostname: string) => Promise<Array<{ address: string; family: number }>>) | null
): void {
  customDnsLookupForTests = lookupFn;
}

function isIpv4PrivateOrReserved(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 192 && b === 0 && parts[2] === 2) return true; // TEST-NET-1
  if (a >= 224) return true; // multicast / reserved
  return false;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const cleaned = String(rawIp || '').trim().toLowerCase();
  if (!cleaned) return true;
  const ipVersion = net.isIP(cleaned);
  if (ipVersion === 4) {
    return isIpv4PrivateOrReserved(cleaned);
  }
  if (ipVersion === 6) {
    if (cleaned === '::' || cleaned === '::1') return true;
    if (cleaned.startsWith('fc') || cleaned.startsWith('fd')) return true; // ULA fc00::/7
    if (cleaned.startsWith('fe80:') || cleaned.startsWith('fe8') || cleaned.startsWith('fe9') || cleaned.startsWith('fea') || cleaned.startsWith('feb')) {
      return true; // fe80::/10 link-local
    }
    const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(cleaned);
    if (v4Mapped) {
      return isIpv4PrivateOrReserved(v4Mapped[1]);
    }
    return false;
  }
  return true;
}

function isAllowedOfficialHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  return OFFICIAL_HOLIDAY_ALLOWED_DOMAINS.some(
    (domain) => lower === domain || lower.endsWith(`.${domain}`)
  );
}

export async function validateOfficialHolidayUrl(rawUrl: string): Promise<{
  ok: boolean;
  normalizedUrl?: string;
  errorCode?: string;
  message?: string;
}> {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    return {
      ok: false,
      errorCode: 'INVALID_URL',
      message: 'รูปแบบ URL แหล่งข้อมูลวันหยุดราชการไม่ถูกต้อง',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      errorCode: 'SSRF_HTTPS_REQUIRED',
      message: 'อนุญาตเฉพาะ URL แบบ HTTPS เท่านั้นเพื่อความปลอดภัย',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      errorCode: 'SSRF_CREDENTIALS_FORBIDDEN',
      message: 'ไม่อนุญาตให้ฝังชื่อผู้ใช้หรือรหัสผ่านใน URL',
    };
  }

  if (parsed.port && parsed.port !== '443') {
    return {
      ok: false,
      errorCode: 'SSRF_PORT_FORBIDDEN',
      message: 'อนุญาตเฉพาะพอร์ต HTTPS มาตรฐาน (443) เท่านั้น',
    };
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(host) !== 0) {
    return {
      ok: false,
      errorCode: 'SSRF_IP_FORBIDDEN',
      message: 'ไม่อนุญาตให้เชื่อมต่อด้วย IP Address โดยตรง ต้องใช้โดเมนราชการที่อนุญาตเท่านั้น',
    };
  }

  if (!isAllowedOfficialHostname(host)) {
    return {
      ok: false,
      errorCode: 'SSRF_DOMAIN_NOT_ALLOWED',
      message: `โดเมน "${host}" ไม่อยู่ในรายการแหล่งข้อมูลราชการที่อนุญาต (${OFFICIAL_HOLIDAY_ALLOWED_DOMAINS.join(', ')})`,
    };
  }

  try {
    const resolved = customDnsLookupForTests
      ? await customDnsLookupForTests(host)
      : await dns.promises.lookup(host, { all: true });
    if (!resolved || resolved.length === 0) {
      return {
        ok: false,
        errorCode: 'DNS_RESOLUTION_FAILED',
        message: `ไม่พบข้อมูล DNS ของโดเมน ${host}`,
      };
    }
    const blocked = resolved.find((entry) => isPrivateOrReservedIp(entry.address));
    if (blocked) {
      return {
        ok: false,
        errorCode: 'SSRF_PRIVATE_IP_BLOCKED',
        message: `ปฏิเสธการเชื่อมต่อ: โดเมน ${host} ชี้ไปยัง IP ภายในหรือ IP ต้องห้าม`,
      };
    }
  } catch (err) {
    return {
      ok: false,
      errorCode: 'DNS_LOOKUP_ERROR',
      message: `ไม่สามารถตรวจสอบ DNS ของ ${host}: ${(err as Error).message}`,
    };
  }

  return { ok: true, normalizedUrl: parsed.toString() };
}

const MAX_SYNC_RESPONSE_BYTES = 2 * 1024 * 1024;
const SYNC_TIMEOUT_MS = 8000;

export async function fetchOfficialHolidaySource(params: {
  sourceUrl: string;
  targetYearCe: number;
}): Promise<
  | {
      ok: true;
      rows: ParsedHolidayImportRow[];
      sourceHash: string;
      httpStatus: number;
      upstreamFormat: 'JSON' | 'CSV';
    }
  | {
      ok: false;
      reasonCode: string;
      httpStatus: number | null;
      message: string;
    }
> {
  const urlCheck = await validateOfficialHolidayUrl(params.sourceUrl);
  if (!urlCheck.ok || !urlCheck.normalizedUrl) {
    return {
      ok: false,
      reasonCode: urlCheck.errorCode || 'SSRF_BLOCKED',
      httpStatus: null,
      message: urlCheck.message || 'URL ไม่ผ่านการตรวจสอบความปลอดภัย',
    };
  }

  let currentUrl = urlCheck.normalizedUrl;
  let httpStatus: number | null = null;
  let contentType = '';
  let bodyText = '';

  try {
    if (customHttpFetcherForTests) {
      const resp = await customHttpFetcherForTests(currentUrl, { timeoutMs: SYNC_TIMEOUT_MS });
      httpStatus = resp.status;
      contentType = String(resp.contentType || '').toLowerCase();
      bodyText = String(resp.bodyText || '');
      if (Buffer.byteLength(bodyText, 'utf8') > MAX_SYNC_RESPONSE_BYTES) {
        return {
          ok: false,
          reasonCode: 'RESPONSE_TOO_LARGE',
          httpStatus,
          message: 'ข้อมูลที่ตอบกลับจากแหล่งข้อมูลมีขนาดเกิน 2 MB',
        };
      }
    } else {
      for (let hop = 0; hop < 3; hop++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS);
        try {
          const resp = await fetch(currentUrl, {
            method: 'GET',
            redirect: 'manual',
            signal: controller.signal,
            headers: {
              Accept: 'application/json, text/csv, text/plain',
              'User-Agent': 'SamAtt-Hospital-HolidaySync/2.2',
            },
          });
          httpStatus = resp.status;

          if (resp.status >= 300 && resp.status < 400) {
            const loc = resp.headers.get('location');
            if (!loc) {
              return {
                ok: false,
                reasonCode: 'INVALID_REDIRECT',
                httpStatus,
                message: 'แหล่งข้อมูลปลายทางส่ง Redirect โดยไม่ระบุปลายทาง',
              };
            }
            const nextUrl = new URL(loc, currentUrl).toString();
            const redirectCheck = await validateOfficialHolidayUrl(nextUrl);
            if (!redirectCheck.ok || !redirectCheck.normalizedUrl) {
              return {
                ok: false,
                reasonCode: redirectCheck.errorCode || 'SSRF_REDIRECT_BLOCKED',
                httpStatus,
                message: redirectCheck.message || 'Redirect ปลายทางไม่อยู่ในโดเมนราชการที่อนุญาต',
              };
            }
            currentUrl = redirectCheck.normalizedUrl;
            continue;
          }

          if (!resp.ok) {
            return {
              ok: false,
              reasonCode: 'UPSTREAM_HTTP_ERROR',
              httpStatus,
              message: `แหล่งข้อมูลราชการตอบกลับสถานะ HTTP ${resp.status}`,
            };
          }

          contentType = String(resp.headers.get('content-type') || '').toLowerCase();
          const buf = Buffer.from(await resp.arrayBuffer());
          if (buf.byteLength > MAX_SYNC_RESPONSE_BYTES) {
            return {
              ok: false,
              reasonCode: 'RESPONSE_TOO_LARGE',
              httpStatus,
              message: 'ข้อมูลที่ตอบกลับจากแหล่งข้อมูลมีขนาดเกิน 2 MB',
            };
          }
          bodyText = buf.toString('utf8');
          break;
        } finally {
          clearTimeout(timer);
        }
      }
    }
  } catch (err) {
    return {
      ok: false,
      reasonCode: 'HONEST_UPSTREAM_LIMITATION',
      httpStatus,
      message: `ไม่สามารถเชื่อมต่อแหล่งข้อมูลราชการได้ (${(err as Error).message}) — ระบบไม่มีการสร้างวันหยุดจำลอง กรุณานำเข้าผ่านไฟล์ CSV / Excel (.xlsx) ที่มีประกาศอ้างอิง`,
    };
  }

  const trimmed = bodyText.trim();
  const sourceHash = crypto.createHash('sha256').update(bodyText, 'utf8').digest('hex');

  if (!trimmed) {
    return {
      ok: false,
      reasonCode: 'EMPTY_RESPONSE',
      httpStatus,
      message: 'แหล่งข้อมูลต้นทางส่งข้อมูลว่างเปล่า',
    };
  }

  // Reject HTML cleanly with honest message
  if (
    contentType.includes('text/html') ||
    trimmed.toLowerCase().startsWith('<!doctype') ||
    trimmed.toLowerCase().startsWith('<html')
  ) {
    return {
      ok: false,
      reasonCode: 'HONEST_UPSTREAM_LIMITATION',
      httpStatus,
      message:
        'แหล่งข้อมูลปลายทางส่งกลับเป็นหน้าเว็บ HTML (ยังไม่มี Structured JSON/CSV REST API สาธารณะที่อ่านได้โดยตรง) — กรุณานำเข้าวันหยุดจากไฟล์ CSV หรือ Excel (.xlsx) เพื่อตรวจสอบและอนุมัติ',
    };
  }

  // Try JSON parse
  if (contentType.includes('application/json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const jsonVal = JSON.parse(trimmed) as unknown;
      const list = Array.isArray(jsonVal)
        ? jsonVal
        : Array.isArray((jsonVal as Record<string, unknown>)?.holidays)
          ? ((jsonVal as Record<string, unknown>).holidays as unknown[])
          : Array.isArray((jsonVal as Record<string, unknown>)?.records)
            ? ((jsonVal as Record<string, unknown>).records as unknown[])
            : Array.isArray((jsonVal as Record<string, unknown>)?.result &&
                ((jsonVal as Record<string, unknown>).result as Record<string, unknown>)?.records)
              ? (((jsonVal as Record<string, unknown>).result as Record<string, unknown>)
                  .records as unknown[])
              : [];

      const rows: ParsedHolidayImportRow[] = [];
      list.forEach((rawItem, idx) => {
        const rec = (rawItem || {}) as Record<string, unknown>;
        const rawDate = String(
          rec.holiday_date || rec.holidayDate || rec.date || rec.Date || ''
        ).trim();
        const rawName = String(
          rec.holiday_name || rec.holidayName || rec.name || rec.Name || rec.title || ''
        ).trim();
        if (!rawDate && !rawName) return;
        rows.push({
          rowNumber: idx + 1,
          holidayDate: normalizeExcelWorkDate(rawDate),
          holidayName: rawName,
          category: String(rec.category || rec.holiday_type || rec.type || 'NATIONAL').trim(),
          scopeType: String(rec.scope_type || rec.scopeType || 'ALL').trim().toUpperCase(),
          departmentName: rec.department_name ? String(rec.department_name).trim() : null,
          personId: rec.person_id ? String(rec.person_id).trim() : null,
          overridePolicy: String(rec.override_policy || rec.overridePolicy || 'EXEMPT')
            .trim()
            .toUpperCase(),
          announcementRef: rec.announcement_ref ? String(rec.announcement_ref).trim() : null,
          notes: rec.notes ? String(rec.notes).trim() : null,
        });
      });

      if (rows.length === 0) {
        return {
          ok: false,
          reasonCode: 'HONEST_UPSTREAM_LIMITATION',
          httpStatus,
          message: `โครงสร้าง JSON จากแหล่งข้อมูลไม่พบรายการวันหยุดสำหรับปี ${params.targetYearCe + 543}`,
        };
      }
      return { ok: true, rows, sourceHash, httpStatus: httpStatus ?? 200, upstreamFormat: 'JSON' };
    } catch {
      return {
        ok: false,
        reasonCode: 'INVALID_UPSTREAM_JSON',
        httpStatus,
        message: 'ไม่สามารถแปลงข้อมูล JSON จากแหล่งข้อมูลปลายทางได้',
      };
    }
  }

  // Try CSV parse
  const matrix = parseCsvMatrix(trimmed);
  if (matrix.length > 0) {
    const csvParsed = parseHolidayImportRowsFromCsvOrXlsx({ csvText: trimmed });
    if (csvParsed.length > 0) {
      return {
        ok: true,
        rows: csvParsed,
        sourceHash,
        httpStatus: httpStatus ?? 200,
        upstreamFormat: 'CSV',
      };
    }
  }

  return {
    ok: false,
    reasonCode: 'HONEST_UPSTREAM_LIMITATION',
    httpStatus,
    message: 'รูปแบบข้อมูลจากแหล่งข้อมูลไม่รองรับการแปลงอัตโนมัติ กรุณานำเข้าผ่าน CSV หรือ Excel (.xlsx)',
  };
}

export type HolidayDiffStatus =
  | 'NEW'
  | 'DUPLICATE'
  | 'CHANGED'
  | 'CANCELLED'
  | 'CONFLICT'
  | 'INVALID';

export interface EvaluatedHolidayDiffItem {
  rowNumber: number;
  holidayDate: string;
  holidayName: string;
  category: string;
  scopeType: string;
  departmentName: string | null;
  personId: string | null;
  overridePolicy: string;
  announcementRef: string | null;
  notes: string | null;
  diffStatus: HolidayDiffStatus;
  existingHolidayId: number | null;
  existingHolidayName: string | null;
  hasShiftConflict: boolean;
  shiftConflictCount: number;
  attendanceConflictCount: number;
  periodClosed: boolean;
  errorMessage: string | null;
  canApprove: boolean;
}

export async function evaluateHolidayImportDiff(
  queryRunner: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>,
  parsedRows: ParsedHolidayImportRow[],
  options?: { targetYearCe?: number }
): Promise<{
  items: EvaluatedHolidayDiffItem[];
  summary: {
    total: number;
    newCount: number;
    duplicateCount: number;
    changedCount: number;
    cancelledCount: number;
    conflictCount: number;
    invalidCount: number;
  };
}> {
  const validDates = parsedRows
    .map((r) => normalizeHolidayDateYmd(r.holidayDate))
    .filter((d) => isValidCalendarYmd(d));

  const minDate =
    options?.targetYearCe && validDates.length === 0
      ? `${options.targetYearCe}-01-01`
      : validDates.length > 0
        ? [...validDates].sort()[0]
        : '2026-01-01';
  const maxDate =
    options?.targetYearCe && validDates.length === 0
      ? `${options.targetYearCe}-12-31`
      : validDates.length > 0
        ? [...validDates].sort()[validDates.length - 1]
        : '2026-12-31';

  const existingHolidays = await loadHospitalHolidaysForRange(minDate, maxDate, {
    includeInactive: false,
  });

  // Check shift_assignments & attendance on parsed valid dates
  const shiftCountByDate = new Map<string, number>();
  const attCountByDate = new Map<string, number>();
  if (validDates.length > 0) {
    const uniqDates = Array.from(new Set(validDates));
    const dPlaceholders = uniqDates.map(() => '?').join(', ');
    const saCounts = await queryRunner<{ work_date: string; cnt: number }>(
      `SELECT work_date, COUNT(*) AS cnt FROM shift_assignments
       WHERE work_date IN (${dPlaceholders}) AND status = 'ACTIVE'
       GROUP BY work_date`,
      uniqDates
    );
    for (const row of saCounts) {
      shiftCountByDate.set(normalizeHolidayDateYmd(row.work_date), Number(row.cnt || 0));
    }
    const attCounts = await queryRunner<{ work_date: string; cnt: number }>(
      `SELECT work_date, COUNT(*) AS cnt FROM attendance
       WHERE work_date IN (${dPlaceholders})
       GROUP BY work_date`,
      uniqDates
    );
    for (const row of attCounts) {
      attCountByDate.set(normalizeHolidayDateYmd(row.work_date), Number(row.cnt || 0));
    }
  }

  const seenKeysInBatch = new Set<string>();
  const items: EvaluatedHolidayDiffItem[] = [];
  let newCount = 0;
  let duplicateCount = 0;
  let changedCount = 0;
  let cancelledCount = 0;
  let conflictCount = 0;
  let invalidCount = 0;

  for (const r of parsedRows) {
    const hDate = normalizeHolidayDateYmd(r.holidayDate);
    const category = mapLegacyHolidayTypeToCategory(r.category || 'NATIONAL');
    const scopeType = ['ALL', 'DEPARTMENT', 'PERSON'].includes(r.scopeType) ? r.scopeType : 'ALL';
    const overridePolicy = ['EXEMPT', 'EXEMPT_ALL', 'WORK_WITH_OT', 'MANDATORY_SHIFT'].includes(
      r.overridePolicy
    )
      ? r.overridePolicy
      : 'EXEMPT';

    if (!isValidCalendarYmd(hDate) || !r.holidayName) {
      invalidCount++;
      items.push({
        rowNumber: r.rowNumber,
        holidayDate: hDate || '-',
        holidayName: r.holidayName || '-',
        category,
        scopeType,
        departmentName: r.departmentName,
        personId: r.personId,
        overridePolicy,
        announcementRef: r.announcementRef,
        notes: r.notes,
        diffStatus: 'INVALID',
        existingHolidayId: null,
        existingHolidayName: null,
        hasShiftConflict: false,
        shiftConflictCount: 0,
        attendanceConflictCount: 0,
        periodClosed: false,
        errorMessage: !isValidCalendarYmd(hDate)
          ? `วันที่ "${r.holidayDate}" ไม่ถูกต้องตามปฏิทิน`
          : 'กรุณาระบุชื่อวันหยุด',
        canApprove: false,
      });
      continue;
    }

    if (scopeType === 'DEPARTMENT' && !r.departmentName) {
      invalidCount++;
      items.push({
        rowNumber: r.rowNumber,
        holidayDate: hDate,
        holidayName: r.holidayName,
        category,
        scopeType,
        departmentName: null,
        personId: null,
        overridePolicy,
        announcementRef: r.announcementRef,
        notes: r.notes,
        diffStatus: 'INVALID',
        existingHolidayId: null,
        existingHolidayName: null,
        hasShiftConflict: false,
        shiftConflictCount: 0,
        attendanceConflictCount: 0,
        periodClosed: false,
        errorMessage: 'วันหยุดเฉพาะหน่วยงานต้องระบุชื่อหน่วยงาน',
        canApprove: false,
      });
      continue;
    }

    if (scopeType === 'PERSON' && !r.personId) {
      invalidCount++;
      items.push({
        rowNumber: r.rowNumber,
        holidayDate: hDate,
        holidayName: r.holidayName,
        category,
        scopeType,
        departmentName: null,
        personId: null,
        overridePolicy,
        announcementRef: r.announcementRef,
        notes: r.notes,
        diffStatus: 'INVALID',
        existingHolidayId: null,
        existingHolidayName: null,
        hasShiftConflict: false,
        shiftConflictCount: 0,
        attendanceConflictCount: 0,
        periodClosed: false,
        errorMessage: 'วันหยุดเฉพาะบุคคลต้องระบุรหัสบุคลากร',
        canApprove: false,
      });
      continue;
    }

    const batchKey = `${hDate}|${scopeType}|${r.departmentName || ''}|${r.personId || ''}`;
    if (seenKeysInBatch.has(batchKey)) {
      duplicateCount++;
      items.push({
        rowNumber: r.rowNumber,
        holidayDate: hDate,
        holidayName: r.holidayName,
        category,
        scopeType,
        departmentName: r.departmentName,
        personId: r.personId,
        overridePolicy,
        announcementRef: r.announcementRef,
        notes: r.notes,
        diffStatus: 'DUPLICATE',
        existingHolidayId: null,
        existingHolidayName: null,
        hasShiftConflict: false,
        shiftConflictCount: 0,
        attendanceConflictCount: 0,
        periodClosed: false,
        errorMessage: 'วันหยุดซ้ำกันภายในชุดข้อมูลที่นำเข้า',
        canApprove: false,
      });
      continue;
    }
    seenKeysInBatch.add(batchKey);

    const periodLock = await isPeriodClosed(hDate);
    const shiftConflicts = shiftCountByDate.get(hDate) || 0;
    const attConflicts = attCountByDate.get(hDate) || 0;

    const existingMatch = existingHolidays.find(
      (eh) =>
        eh.holiday_date === hDate &&
        eh.scope_type === scopeType &&
        (eh.department_name || '') === (r.departmentName || '') &&
        (eh.person_id || '') === (r.personId || '')
    );

    if (periodLock.closed) {
      conflictCount++;
      items.push({
        rowNumber: r.rowNumber,
        holidayDate: hDate,
        holidayName: r.holidayName,
        category,
        scopeType,
        departmentName: r.departmentName,
        personId: r.personId,
        overridePolicy,
        announcementRef: r.announcementRef,
        notes: r.notes,
        diffStatus: 'CONFLICT',
        existingHolidayId: existingMatch ? existingMatch.id : null,
        existingHolidayName: existingMatch ? existingMatch.holiday_name : null,
        hasShiftConflict: shiftConflicts > 0,
        shiftConflictCount: shiftConflicts,
        attendanceConflictCount: attConflicts,
        periodClosed: true,
        errorMessage: `งวดเดือน ${periodLock.periodYm} ปิดรอบบัญชีแล้ว ไม่สามารถนำเข้าได้`,
        canApprove: false,
      });
      continue;
    }

    if (existingMatch) {
      const sameFields =
        existingMatch.holiday_name === r.holidayName &&
        existingMatch.category === category &&
        existingMatch.override_policy === overridePolicy;
      if (sameFields) {
        duplicateCount++;
        items.push({
          rowNumber: r.rowNumber,
          holidayDate: hDate,
          holidayName: r.holidayName,
          category,
          scopeType,
          departmentName: r.departmentName,
          personId: r.personId,
          overridePolicy,
          announcementRef: r.announcementRef,
          notes: r.notes,
          diffStatus: 'DUPLICATE',
          existingHolidayId: existingMatch.id,
          existingHolidayName: existingMatch.holiday_name,
          hasShiftConflict: shiftConflicts > 0,
          shiftConflictCount: shiftConflicts,
          attendanceConflictCount: attConflicts,
          periodClosed: false,
          errorMessage: 'ข้อมูลวันหยุดตรงกับที่มีอยู่ในระบบแล้ว',
          canApprove: false,
        });
      } else {
        changedCount++;
        items.push({
          rowNumber: r.rowNumber,
          holidayDate: hDate,
          holidayName: r.holidayName,
          category,
          scopeType,
          departmentName: r.departmentName,
          personId: r.personId,
          overridePolicy,
          announcementRef: r.announcementRef,
          notes: r.notes,
          diffStatus: 'CHANGED',
          existingHolidayId: existingMatch.id,
          existingHolidayName: existingMatch.holiday_name,
          hasShiftConflict: shiftConflicts > 0,
          shiftConflictCount: shiftConflicts,
          attendanceConflictCount: attConflicts,
          periodClosed: false,
          errorMessage: `เปลี่ยนแปลงจาก "${existingMatch.holiday_name}"`,
          canApprove: true,
        });
      }
      continue;
    }

    if (shiftConflicts > 0 || attConflicts > 0) {
      conflictCount++;
      items.push({
        rowNumber: r.rowNumber,
        holidayDate: hDate,
        holidayName: r.holidayName,
        category,
        scopeType,
        departmentName: r.departmentName,
        personId: r.personId,
        overridePolicy,
        announcementRef: r.announcementRef,
        notes: r.notes,
        diffStatus: 'CONFLICT',
        existingHolidayId: null,
        existingHolidayName: null,
        hasShiftConflict: shiftConflicts > 0,
        shiftConflictCount: shiftConflicts,
        attendanceConflictCount: attConflicts,
        periodClosed: false,
        errorMessage: `พบเวรที่จัดไว้แล้ว ${shiftConflicts} รายการ (ระบบจะไม่ลบเวรที่จัดไว้แล้วโดยอัตโนมัติ)`,
        canApprove: true,
      });
      continue;
    }

    if (ALLOWED_HOLIDAY_CATEGORIES.has(category)) {
      newCount++;
      items.push({
        rowNumber: r.rowNumber,
        holidayDate: hDate,
        holidayName: r.holidayName,
        category,
        scopeType,
        departmentName: r.departmentName,
        personId: r.personId,
        overridePolicy,
        announcementRef: r.announcementRef,
        notes: r.notes,
        diffStatus: 'NEW',
        existingHolidayId: null,
        existingHolidayName: null,
        hasShiftConflict: false,
        shiftConflictCount: 0,
        attendanceConflictCount: 0,
        periodClosed: false,
        errorMessage: null,
        canApprove: true,
      });
    }
  }

  return {
    items,
    summary: {
      total: items.length,
      newCount,
      duplicateCount,
      changedCount,
      cancelledCount,
      conflictCount,
      invalidCount,
    },
  };
}

// ============================================================================
// Routes
// ============================================================================

holidaySyncRouter.get(
  '/holidays/import-template.xlsx',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (_req, res, next) => {
    try {
      const bkkYear = Number(getCurrentBangkokDateParts().currentYear);
      const rows: string[][] = [
        [
          'holiday_date',
          'holiday_name',
          'category',
          'scope_type',
          'department_name',
          'person_id',
          'override_policy',
          'announcement_ref',
          'notes',
        ],
        [
          `${bkkYear}-01-01`,
          'วันขึ้นปีใหม่',
          'NATIONAL',
          'ALL',
          '',
          '',
          'EXEMPT',
          'มติ ครม. ประจำปี',
          'วันหยุดราชการประจำปี',
        ],
        [
          `${bkkYear}-04-13`,
          'วันสงกรานต์',
          'NATIONAL',
          'ALL',
          '',
          '',
          'EXEMPT',
          'มติ ครม.',
          '',
        ],
        [
          `${bkkYear}-05-05`,
          'วันชดเชยวันฉัตรมงคล',
          'COMPENSATORY',
          'ALL',
          '',
          '',
          'EXEMPT',
          'ประกาศสำนักนายกรัฐมนตรี',
          '',
        ],
        [
          `${bkkYear}-08-14`,
          'วันหยุดพิเศษประจำหน่วยงาน (ยกตัวอย่าง)',
          'SPECIAL',
          'DEPARTMENT',
          'งานบริหารทั่วไป',
          '',
          'EXEMPT',
          'คำสั่ง รพ.สามชุก',
          '',
        ],
      ];
      const buf = buildXlsxBufferFromRows('HolidayImportTemplate', rows);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="Sam_Att_Holiday_Template.xlsx"'
      );
      res.send(buf);
    } catch (err) {
      next(err);
    }
  }
);

holidaySyncRouter.get(
  '/holidays/export.xlsx',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const bkk = getCurrentBangkokDateParts();
      const yearParam = /^\d{4}$/.test(String(req.query.year || ''))
        ? String(req.query.year)
        : bkk.currentYear;
      const dateFrom = req.query.dateFrom
        ? normalizeHolidayDateYmd(req.query.dateFrom)
        : `${yearParam}-01-01`;
      const dateTo = req.query.dateTo
        ? normalizeHolidayDateYmd(req.query.dateTo)
        : `${yearParam}-12-31`;

      const items = await loadHospitalHolidaysForRange(dateFrom, dateTo);
      const dataRows = items.map((h) => [
        h.holiday_date,
        h.holiday_name,
        h.category,
        h.scope_type,
        h.department_name || '-',
        h.person_id || '-',
        h.override_policy,
        h.source_name || 'Manual/System',
        h.announcement_ref || '-',
        h.approval_status || 'APPROVED',
        h.approved_by || h.created_by || '-',
        h.notes || '',
      ]);

      const buf = buildWorkbookBuffer([
        {
          name: 'ปฏิทินวันหยุด',
          title: `ปฏิทินวันหยุดโรงพยาบาลสามชุก (${dateFrom} ถึง ${dateTo})`,
          subtitle: `ส่งออกโดย ${req.user!.username} | ทั้งหมด ${dataRows.length} วัน`,
          headers: [
            'วันที่วันหยุด',
            'ชื่อวันหยุด',
            'ประเภท',
            'ขอบเขต',
            'หน่วยงาน',
            'รหัสบุคลากร',
            'นโยบายจัดเวร',
            'แหล่งที่มา',
            'เลขอ้างอิงประกาศ',
            'สถานะอนุมัติ',
            'ผู้อนุมัติ/ผู้บันทึก',
            'หมายเหตุ',
          ],
          rows: dataRows,
        },
      ]);

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'HOLIDAY_EXPORT_XLSX',
        targetType: 'HOSPITAL_HOLIDAY',
        targetId: `${dateFrom}..${dateTo}`,
        result: 'SUCCESS',
        detail: { rowCount: dataRows.length },
      });

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="sam_att_holidays_${dateFrom}_${dateTo}.xlsx"`
      );
      res.send(buf);
    } catch (err) {
      next(err);
    }
  }
);

holidaySyncRouter.post(
  '/holidays/import/preview',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const mode = String(req.body?.mode || 'CSV').trim().toUpperCase();
      const targetYearCe = Number(req.body?.targetYearCe || getCurrentBangkokDateParts().currentYear);
      const sourceName = String(
        req.body?.sourceName || (mode === 'GOV_WEB_SYNC' ? 'แหล่งข้อมูลราชการ (HTTPS)' : `นำเข้าไฟล์ ${mode}`)
      ).trim();
      const sourceUrl = req.body?.sourceUrl ? String(req.body.sourceUrl).trim() : null;
      const announcementRef = req.body?.announcementRef ? String(req.body.announcementRef).trim() : null;
      const publishedDate = req.body?.publishedDate ? normalizeHolidayDateYmd(req.body.publishedDate) : null;
      const retrievedDate = getCurrentBangkokDateParts().todayYmd;

      let parsedRows: ParsedHolidayImportRow[] = [];
      let sourceHash = '';

      if (mode === 'GOV_WEB_SYNC') {
        if (!sourceUrl) {
          res.status(400).json({
            error: 'VALIDATION_ERROR',
            message: 'กรุณาระบุ URL แหล่งข้อมูลราชการ (HTTPS)',
            requestId: req.requestId,
          });
          return;
        }
        const fetchRes = await fetchOfficialHolidaySource({
          sourceUrl,
          targetYearCe,
        });
        if (!fetchRes.ok) {
          await dbExecute(
            `INSERT INTO holiday_sync_runs (
              trigger_mode, source_url, status, reason_code, http_status, message, items_found, triggered_by
            ) VALUES ('MANUAL', ?, 'UNAVAILABLE', ?, ?, ?, 0, ?)`,
            [sourceUrl, fetchRes.reasonCode, fetchRes.httpStatus, fetchRes.message, req.user!.username]
          ).catch(() => {});

          const isSsrf = fetchRes.reasonCode.startsWith('SSRF') || fetchRes.reasonCode === 'INVALID_URL';
          res.status(isSsrf ? 400 : 422).json({
            error: fetchRes.reasonCode,
            message: fetchRes.message,
            honestLimitation: fetchRes.reasonCode === 'HONEST_UPSTREAM_LIMITATION',
            requestId: req.requestId,
          });
          return;
        }
        parsedRows = fetchRes.rows;
        sourceHash = fetchRes.sourceHash;
      } else {
        try {
          parsedRows = parseHolidayImportRowsFromCsvOrXlsx({
            csvText: req.body?.csvText ? String(req.body.csvText) : undefined,
            fileBase64: req.body?.fileBase64 ? String(req.body.fileBase64) : undefined,
          });
        } catch (err) {
          res.status(400).json({
            error: 'VALIDATION_ERROR',
            message: (err as Error).message,
            requestId: req.requestId,
          });
          return;
        }
        const hashPayload = String(req.body?.csvText || req.body?.fileBase64 || '');
        sourceHash = crypto.createHash('sha256').update(hashPayload, 'utf8').digest('hex');
      }

      if (parsedRows.length === 0) {
        res.status(400).json({
          error: 'EMPTY_IMPORT',
          message: 'ไม่พบรายการวันหยุดในข้อมูลที่ส่งเข้ามา',
          requestId: req.requestId,
        });
        return;
      }

      const diffResult = await evaluateHolidayImportDiff(dbQuery, parsedRows, { targetYearCe });

      // Persist staging batch + items
      const batchId = await dbTransaction(async (tx: DbTransactionContext) => {
        const ins = await tx.execute(
          `INSERT INTO holiday_import_batches (
            source_type, source_name, source_url, announcement_ref, published_date,
            retrieved_date, target_year_ce, source_hash, status,
            total_items, new_count, changed_count, duplicate_count, conflict_count, invalid_count,
            created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?, ?, ?, ?, ?)`,
          [
            mode === 'GOV_WEB_SYNC' ? 'GOV_WEB_SYNC' : mode === 'XLSX' ? 'XLSX' : 'CSV',
            sourceName,
            sourceUrl,
            announcementRef,
            publishedDate && isValidCalendarYmd(publishedDate) ? publishedDate : null,
            retrievedDate,
            targetYearCe,
            sourceHash,
            diffResult.summary.total,
            diffResult.summary.newCount,
            diffResult.summary.changedCount,
            diffResult.summary.duplicateCount,
            diffResult.summary.conflictCount,
            diffResult.summary.invalidCount,
            req.user!.username,
          ]
        );
        const createdBatchId = Number(ins.insertId);
        for (const item of diffResult.items) {
          await tx.execute(
            `INSERT INTO holiday_import_items (
              batch_id, holiday_date, holiday_name, category, scope_type,
              department_name, person_id, override_policy, announcement_ref, notes,
              diff_status, existing_holiday_id, has_shift_conflict, conflict_detail, approval_status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`,
            [
              createdBatchId,
              item.holidayDate,
              item.holidayName,
              item.category,
              item.scopeType,
              item.departmentName,
              item.personId,
              item.overridePolicy,
              item.announcementRef || announcementRef,
              item.notes,
              item.diffStatus,
              item.existingHolidayId,
              item.hasShiftConflict ? 1 : 0,
              item.errorMessage,
            ]
          );
        }
        return createdBatchId;
      });

      const persistedItems = await dbQuery<Record<string, unknown>>(
        'SELECT * FROM holiday_import_items WHERE batch_id = ? ORDER BY id ASC',
        [batchId]
      );

      res.status(201).json({
        status: 'PENDING_APPROVAL',
        batchId,
        sourceName,
        sourceUrl,
        announcementRef,
        publishedDate,
        retrievedDate,
        sourceHash,
        summary: diffResult.summary,
        items: persistedItems.map((pi, idx) => ({
          ...diffResult.items[idx],
          id: Number(pi.id),
        })),
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

holidaySyncRouter.post(
  '/holidays/import/:batchId/approve',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const batchId = Number(req.params.batchId);
      if (!Number.isInteger(batchId) || batchId <= 0) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: 'รหัสชุดนำเข้าไม่ถูกต้อง' });
        return;
      }

      const batches = await dbQuery<{
        id: number;
        source_name: string;
        source_url: string | null;
        announcement_ref: string | null;
        published_date: string | null;
        retrieved_date: string | null;
        source_hash: string | null;
        status: string;
      }>('SELECT * FROM holiday_import_batches WHERE id = ? LIMIT 1', [batchId]);
      if (batches.length === 0) {
        res.status(404).json({ error: 'BATCH_NOT_FOUND', message: 'ไม่พบชุดรายการนำเข้าวันหยุด' });
        return;
      }
      const batch = batches[0];

      const selectedItemIds: number[] | null = Array.isArray(req.body?.itemIds)
        ? req.body.itemIds.map((x: unknown) => Number(x)).filter((n: number) => n > 0)
        : null;

      const allItems = await dbQuery<{
        id: number;
        holiday_date: string;
        holiday_name: string;
        category: string;
        scope_type: string;
        department_name: string | null;
        person_id: string | null;
        override_policy: string;
        announcement_ref: string | null;
        notes: string | null;
        diff_status: string;
        existing_holiday_id: number | null;
        approval_status: string;
      }>('SELECT * FROM holiday_import_items WHERE batch_id = ? ORDER BY id ASC', [batchId]);

      const targetItems = allItems.filter((item) => {
        if (item.approval_status === 'APPROVED') return false;
        if (item.diff_status === 'INVALID' || item.diff_status === 'DUPLICATE') return false;
        if (selectedItemIds && selectedItemIds.length > 0) {
          return selectedItemIds.includes(Number(item.id));
        }
        return true;
      });

      if (targetItems.length === 0) {
        res.status(400).json({
          error: 'NO_APPROVABLE_ITEMS',
          message: 'ไม่มีรายการวันหยุดที่สามารถอนุมัติได้ในชุดนี้',
          requestId: req.requestId,
        });
        return;
      }

      for (const item of targetItems) {
        const ymd = normalizeHolidayDateYmd(item.holiday_date);
        if (!isValidCalendarYmd(ymd)) {
          res.status(400).json({ error: 'INVALID_DATE', message: `วันที่ ${item.holiday_date} ไม่ถูกต้อง` });
          return;
        }
        const lock = await isPeriodClosed(ymd);
        if (lock.closed) {
          res.status(409).json({
            error: 'PERIOD_CLOSED',
            message: `ไม่สามารถอนุมัติวันหยุด ${ymd} ได้เนื่องจากงวดเดือน ${lock.periodYm} ปิดรอบแล้ว`,
            periodYm: lock.periodYm,
            requestId: req.requestId,
          });
          return;
        }
      }

      const applied = await dbTransaction(async (tx: DbTransactionContext) => {
        let appliedCount = 0;
        for (const item of targetItems) {
          const ymd = normalizeHolidayDateYmd(item.holiday_date);
          const refText = item.announcement_ref || batch.announcement_ref;
          const existing = await tx.query<{ id: number }>(
            `SELECT id FROM hospital_holidays
             WHERE holiday_date = ? AND scope_type = ?
               AND COALESCE(department_name, '') = COALESCE(?, '')
               AND COALESCE(person_id, '') = COALESCE(?, '')
             LIMIT 1`,
            [ymd, item.scope_type, item.department_name, item.person_id]
          );

          if (existing.length > 0) {
            await tx.execute(
              `UPDATE hospital_holidays
               SET holiday_name = ?, category = ?, override_policy = ?, is_active = 1,
                   notes = ?, source_name = ?, source_url = ?, announcement_ref = ?,
                   published_date = ?, retrieved_date = ?, import_batch_id = ?,
                   approval_status = 'APPROVED', approved_by = ?, approved_at = CURRENT_TIMESTAMP,
                   source_hash = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
               WHERE id = ?`,
              [
                item.holiday_name,
                item.category,
                item.override_policy,
                item.notes,
                batch.source_name,
                batch.source_url,
                refText,
                batch.published_date ? normalizeHolidayDateYmd(batch.published_date) : null,
                batch.retrieved_date ? normalizeHolidayDateYmd(batch.retrieved_date) : null,
                batchId,
                req.user!.username,
                batch.source_hash,
                req.user!.username,
                existing[0].id,
              ]
            );
          } else {
            await tx.execute(
              `INSERT INTO hospital_holidays (
                holiday_date, holiday_name, category, scope_type, department_name, person_id,
                override_policy, is_active, notes,
                source_name, source_url, announcement_ref, published_date, retrieved_date,
                import_batch_id, approval_status, approved_by, approved_at, source_hash,
                created_by, updated_by
              ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 'APPROVED', ?, CURRENT_TIMESTAMP, ?, ?, ?)`,
              [
                ymd,
                item.holiday_name,
                item.category,
                item.scope_type,
                item.department_name,
                item.person_id,
                item.override_policy,
                item.notes,
                batch.source_name,
                batch.source_url,
                refText,
                batch.published_date ? normalizeHolidayDateYmd(batch.published_date) : null,
                batch.retrieved_date ? normalizeHolidayDateYmd(batch.retrieved_date) : null,
                batchId,
                req.user!.username,
                batch.source_hash,
                req.user!.username,
                req.user!.username,
              ]
            );
          }

          if (item.scope_type === 'ALL') {
            const legacy = await tx.query<{ id: number }>(
              'SELECT id FROM public_holidays WHERE holiday_date = ? LIMIT 1',
              [ymd]
            );
            if (legacy.length > 0) {
              await tx.execute(
                'UPDATE public_holidays SET holiday_name = ?, holiday_type = ?, is_active = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
                [item.holiday_name, item.category, legacy[0].id]
              );
            } else {
              await tx.execute(
                'INSERT INTO public_holidays (holiday_date, holiday_name, holiday_type, is_active, created_by) VALUES (?, ?, ?, 1, ?)',
                [ymd, item.holiday_name, item.category, req.user!.username]
              );
            }
          }

          await tx.execute(
            "UPDATE holiday_import_items SET approval_status = 'APPROVED' WHERE id = ?",
            [item.id]
          );
          appliedCount++;
        }

        const nextStatus =
          appliedCount === allItems.filter((x) => x.diff_status !== 'INVALID' && x.diff_status !== 'DUPLICATE').length
            ? 'APPROVED'
            : 'PARTIAL_APPROVED';
        await tx.execute(
          `UPDATE holiday_import_batches
           SET status = ?, approved_by = ?, approved_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [nextStatus, req.user!.username, batchId]
        );
        return { appliedCount, batchStatus: nextStatus };
      });

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'HOLIDAY_IMPORT_BATCH_APPROVED',
        targetType: 'HOLIDAY_IMPORT_BATCH',
        targetId: String(batchId),
        result: 'SUCCESS',
        detail: {
          batchId,
          appliedCount: applied.appliedCount,
          batchStatus: applied.batchStatus,
          existingShiftAssignmentsPreserved: true,
        },
      });

      res.json({
        status: applied.batchStatus,
        batchId,
        appliedCount: applied.appliedCount,
        message: `อนุมัติและนำเข้าวันหยุดเรียบร้อยแล้ว ${applied.appliedCount} รายการ (คงเวรที่จัดไว้แล้วเดิมทั้งหมด)`,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

holidaySyncRouter.post(
  '/holidays/import/:batchId/reject',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const batchId = Number(req.params.batchId);
      const reason = String(req.body?.reason || 'ปฏิเสธการนำเข้าวันหยุด').trim();

      const existing = await dbQuery<{ id: number }>('SELECT id FROM holiday_import_batches WHERE id = ? LIMIT 1', [
        batchId,
      ]);
      if (existing.length === 0) {
        res.status(404).json({ error: 'BATCH_NOT_FOUND', message: 'ไม่พบชุดรายการนำเข้าวันหยุด' });
        return;
      }

      await dbTransaction(async (tx) => {
        await tx.execute(
          "UPDATE holiday_import_items SET approval_status = 'REJECTED' WHERE batch_id = ? AND approval_status = 'PENDING'",
          [batchId]
        );
        await tx.execute(
          `UPDATE holiday_import_batches
           SET status = 'REJECTED', approved_by = ?, approved_at = CURRENT_TIMESTAMP, rejection_reason = ?
           WHERE id = ?`,
          [req.user!.username, reason, batchId]
        );
      });

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'HOLIDAY_IMPORT_BATCH_REJECTED',
        targetType: 'HOLIDAY_IMPORT_BATCH',
        targetId: String(batchId),
        result: 'SUCCESS',
        detail: { batchId, reason },
      });

      res.json({
        status: 'REJECTED',
        batchId,
        message: 'ปฏิเสธชุดนำเข้าวันหยุดเรียบร้อยแล้ว',
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

holidaySyncRouter.get('/holidays/import-batches', requireAuth, async (_req, res, next) => {
  try {
    const [batches, syncRuns] = await Promise.all([
      dbQuery<Record<string, unknown>>(
        'SELECT * FROM holiday_import_batches ORDER BY id DESC LIMIT 30'
      ),
      dbQuery<Record<string, unknown>>(
        'SELECT * FROM holiday_sync_runs ORDER BY id DESC LIMIT 20'
      ),
    ]);
    res.json({ batches, syncRuns });
  } catch (err) {
    next(err);
  }
});

holidaySyncRouter.get('/holidays/import-batches/:batchId', requireAuth, async (req, res, next) => {
  try {
    const batchId = Number(req.params.batchId);
    const [batches, items] = await Promise.all([
      dbQuery<Record<string, unknown>>('SELECT * FROM holiday_import_batches WHERE id = ? LIMIT 1', [
        batchId,
      ]),
      dbQuery<Record<string, unknown>>('SELECT * FROM holiday_import_items WHERE batch_id = ? ORDER BY id ASC', [
        batchId,
      ]),
    ]);
    if (batches.length === 0) {
      res.status(404).json({ error: 'BATCH_NOT_FOUND', message: 'ไม่พบชุดรายการนำเข้าวันหยุด' });
      return;
    }
    res.json({ batch: batches[0], items });
  } catch (err) {
    next(err);
  }
});

holidaySyncRouter.get('/holidays/sync-settings', requireAuth, async (_req, res, next) => {
  try {
    const rows = await dbQuery<Record<string, unknown>>(
      'SELECT * FROM holiday_sync_settings WHERE id = 1 LIMIT 1'
    );
    const settings = rows[0] || {
      id: 1,
      is_enabled: 0,
      frequency: 'MANUAL',
      official_source_url: 'https://data.go.th',
      source_name: 'สำนักงานขับเคลื่อนการปฏิรูปประเทศ/ข้อมูลเปิดภาครัฐ',
      is_running: 0,
      last_run_at: null,
      last_status: null,
      last_message: 'ซิงค์อัตโนมัติปิดอยู่เป็นค่าเริ่มต้น (นำเข้าแบบตรวจสอบก่อนอนุมัติ)',
    };
    const runs = await dbQuery<Record<string, unknown>>(
      'SELECT * FROM holiday_sync_runs ORDER BY id DESC LIMIT 15'
    );
    res.json({
      settings,
      allowedDomains: OFFICIAL_HOLIDAY_ALLOWED_DOMAINS,
      recentRuns: runs,
    });
  } catch (err) {
    next(err);
  }
});

holidaySyncRouter.put(
  '/holidays/sync-settings',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const isEnabled = req.body?.isEnabled === true || req.body?.isEnabled === 1 ? 1 : 0;
      const frequency = ['MANUAL', 'WEEKLY', 'MONTHLY'].includes(
        String(req.body?.frequency || 'MANUAL').trim().toUpperCase()
      )
        ? String(req.body.frequency).trim().toUpperCase()
        : 'MANUAL';
      const sourceName = String(
        req.body?.sourceName || 'แหล่งข้อมูลวันหยุดราชการ (HTTPS)'
      ).trim();
      const officialSourceUrl = req.body?.officialSourceUrl
        ? String(req.body.officialSourceUrl).trim()
        : null;

      if (officialSourceUrl) {
        const urlCheck = await validateOfficialHolidayUrl(officialSourceUrl);
        if (!urlCheck.ok) {
          res.status(400).json({
            error: urlCheck.errorCode || 'SSRF_BLOCKED',
            message: urlCheck.message,
            requestId: req.requestId,
          });
          return;
        }
      }

      const existing = await dbQuery<{ id: number }>('SELECT id FROM holiday_sync_settings WHERE id = 1 LIMIT 1');
      if (existing.length > 0) {
        await dbExecute(
          `UPDATE holiday_sync_settings
           SET is_enabled = ?, frequency = ?, official_source_url = ?, source_name = ?,
               updated_by = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = 1`,
          [isEnabled, frequency, officialSourceUrl, sourceName, req.user!.username]
        );
      } else {
        await dbExecute(
          `INSERT INTO holiday_sync_settings (
            id, is_enabled, frequency, official_source_url, source_name, is_running, updated_by
          ) VALUES (1, ?, ?, ?, ?, 0, ?)`,
          [isEnabled, frequency, officialSourceUrl, sourceName, req.user!.username]
        );
      }

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'HOLIDAY_SYNC_SETTINGS_UPDATED',
        targetType: 'HOLIDAY_SYNC_SETTINGS',
        targetId: '1',
        result: 'SUCCESS',
        detail: { isEnabled, frequency, officialSourceUrl, sourceName },
      });

      const updated = await dbQuery<Record<string, unknown>>(
        'SELECT * FROM holiday_sync_settings WHERE id = 1 LIMIT 1'
      );
      res.json({
        status: 'UPDATED',
        settings: updated[0],
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

holidaySyncRouter.post(
  '/holidays/sync-now',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    let lockAcquired = false;
    try {
      const targetYearCe = Number(req.body?.targetYearCe || getCurrentBangkokDateParts().currentYear);
      const settingsRows = await dbQuery<{
        id: number;
        is_enabled: number;
        official_source_url: string | null;
        source_name: string;
        is_running: number;
      }>('SELECT * FROM holiday_sync_settings WHERE id = 1 LIMIT 1');

      if (settingsRows.length === 0) {
        await dbExecute(
          `INSERT INTO holiday_sync_settings (id, is_enabled, frequency, source_name, is_running)
           VALUES (1, 0, 'MANUAL', 'แหล่งข้อมูลวันหยุดราชการ', 0)`
        );
      }

      // Single-flight atomic lock acquisition
      const lockRes = await dbExecute(
        'UPDATE holiday_sync_settings SET is_running = 1, updated_by = ? WHERE id = 1 AND is_running = 0',
        [req.user!.username]
      );
      if (Number(lockRes.affectedRows || 0) === 0) {
        res.status(409).json({
          error: 'SYNC_ALREADY_RUNNING',
          message: 'กำลังดำเนินการตรวจสอบวันหยุดราชการอยู่แล้ว กรุณารอสักครู่',
          requestId: req.requestId,
        });
        return;
      }
      lockAcquired = true;

      const sourceUrl = String(
        req.body?.sourceUrl || settingsRows[0]?.official_source_url || ''
      ).trim();
      const sourceName = String(
        req.body?.sourceName || settingsRows[0]?.source_name || 'แหล่งข้อมูลราชการ (HTTPS)'
      ).trim();

      if (!sourceUrl) {
        await dbExecute(
          `INSERT INTO holiday_sync_runs (
            trigger_mode, source_url, status, reason_code, message, items_found, triggered_by
          ) VALUES ('MANUAL', '', 'UNAVAILABLE', 'SOURCE_URL_REQUIRED', 'ยังไม่ได้กำหนด URL แหล่งข้อมูลราชการ', 0, ?)`,
          [req.user!.username]
        );
        res.status(400).json({
          error: 'SOURCE_URL_REQUIRED',
          message: 'ยังไม่ได้กำหนด URL แหล่งข้อมูลวันหยุดราชการ (HTTPS)',
          requestId: req.requestId,
        });
        return;
      }

      const fetchRes = await fetchOfficialHolidaySource({ sourceUrl, targetYearCe });
      if (!fetchRes.ok) {
        await dbExecute(
          `INSERT INTO holiday_sync_runs (
            trigger_mode, source_url, status, reason_code, http_status, message, items_found, triggered_by
          ) VALUES ('MANUAL', ?, 'UNAVAILABLE', ?, ?, ?, 0, ?)`,
          [sourceUrl, fetchRes.reasonCode, fetchRes.httpStatus, fetchRes.message, req.user!.username]
        );
        await dbExecute(
          `UPDATE holiday_sync_settings
           SET last_run_at = CURRENT_TIMESTAMP, last_status = 'UNAVAILABLE', last_message = ?
           WHERE id = 1`,
          [fetchRes.message.slice(0, 480)]
        );
        const isSsrf = fetchRes.reasonCode.startsWith('SSRF') || fetchRes.reasonCode === 'INVALID_URL';
        res.status(isSsrf ? 400 : 422).json({
          error: fetchRes.reasonCode,
          message: fetchRes.message,
          honestLimitation: fetchRes.reasonCode === 'HONEST_UPSTREAM_LIMITATION',
          requestId: req.requestId,
        });
        return;
      }

      const diffResult = await evaluateHolidayImportDiff(dbQuery, fetchRes.rows, { targetYearCe });
      const retrievedDate = getCurrentBangkokDateParts().todayYmd;

      const batchId = await dbTransaction(async (tx: DbTransactionContext) => {
        const ins = await tx.execute(
          `INSERT INTO holiday_import_batches (
            source_type, source_name, source_url, retrieved_date, target_year_ce,
            source_hash, status, total_items, new_count, changed_count, duplicate_count,
            conflict_count, invalid_count, created_by
          ) VALUES ('GOV_WEB_SYNC', ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?, ?, ?, ?, ?)`,
          [
            sourceName,
            sourceUrl,
            retrievedDate,
            targetYearCe,
            fetchRes.sourceHash,
            diffResult.summary.total,
            diffResult.summary.newCount,
            diffResult.summary.changedCount,
            diffResult.summary.duplicateCount,
            diffResult.summary.conflictCount,
            diffResult.summary.invalidCount,
            req.user!.username,
          ]
        );
        const createdBatchId = Number(ins.insertId);
        for (const item of diffResult.items) {
          await tx.execute(
            `INSERT INTO holiday_import_items (
              batch_id, holiday_date, holiday_name, category, scope_type,
              department_name, person_id, override_policy, announcement_ref, notes,
              diff_status, existing_holiday_id, has_shift_conflict, conflict_detail, approval_status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`,
            [
              createdBatchId,
              item.holidayDate,
              item.holidayName,
              item.category,
              item.scopeType,
              item.departmentName,
              item.personId,
              item.overridePolicy,
              item.announcementRef,
              item.notes,
              item.diffStatus,
              item.existingHolidayId,
              item.hasShiftConflict ? 1 : 0,
              item.errorMessage,
            ]
          );
        }
        return createdBatchId;
      });

      await dbExecute(
        `INSERT INTO holiday_sync_runs (
          trigger_mode, source_url, status, reason_code, http_status, message,
          items_found, batch_id, triggered_by
        ) VALUES ('MANUAL', ?, 'STAGED_PENDING_APPROVAL', 'OK', ?, 'ดึงรายการวันหยุดสำเร็จ (รอ HR ตรวจสอบและอนุมัติ)', ?, ?, ?)`,
        [sourceUrl, fetchRes.httpStatus, diffResult.summary.total, batchId, req.user!.username]
      );
      await dbExecute(
        `UPDATE holiday_sync_settings
         SET last_run_at = CURRENT_TIMESTAMP, last_status = 'STAGED_PENDING_APPROVAL',
             last_message = 'ดึงข้อมูลสำเร็จ — รอ HR อนุมัติก่อนนำเข้าจริง'
         WHERE id = 1`
      );

      res.json({
        status: 'STAGED_PENDING_APPROVAL',
        batchId,
        summary: diffResult.summary,
        message: `ดึงรายการวันหยุดสำเร็จ ${diffResult.summary.total} รายการ — สร้างชุดตรวจสอบ (รอ HR อนุมัติก่อนมีผลจริง)`,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    } finally {
      if (lockAcquired) {
        await dbExecute('UPDATE holiday_sync_settings SET is_running = 0 WHERE id = 1').catch(() => {});
      }
    }
  }
);
