/**
 * ============================================================================
 * Holiday Import Diff Engine, Provenance Audit & SSRF-Safe Official Sync
 * File: backend/src/modules/holidays/syncService.ts
 * ============================================================================
 */

import { Router } from 'express';
import crypto from 'crypto';
import dns from 'dns';
import http from 'http';
import https from 'https';
import net from 'net';
import { domainToASCII } from 'url';
import zlib from 'zlib';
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
} from './service.ts';

export const holidaySyncRouter = Router();

export const OFFICIAL_HOLIDAY_ALLOWED_DOMAINS = [
  'soc.go.th',
  'thaigov.go.th',
  'ratchakitcha.soc.go.th',
  'data.go.th',
] as const;

export const ALLOWED_HOLIDAY_SYNC_MIME_TYPES = new Set([
  'application/json',
  'text/json',
  'application/problem+json',
  'text/csv',
  'application/csv',
  'text/plain',
]);

export const KAPOOK_ALLOWED_HOSTNAME = 'calendar.kapook.com';
export const KAPOOK_SOURCE_NAME = 'Kapook Holiday Calendar';
export const KAPOOK_SOURCE_TYPE = 'HTML';
export const KAPOOK_SOURCE_CLASSIFICATION = 'THIRD_PARTY_REFERENCE';
export const KAPOOK_DISCLAIMER_THAI =
  'ข้อมูลนี้ดึงจากแหล่งอ้างอิงภายนอก (Kapook Holiday Calendar · Third-Party Reference) ไม่ใช่ประกาศราชกิจจานุเบกษาโดยตรง กรุณาตรวจสอบกับมติ ครม. / ประกาศสำนักนายกรัฐมนตรี หรือประกาศโรงพยาบาลก่อนกดอนุมัติ';

const THAI_MONTH_NAME_TO_NUMBER: Record<string, number> = {
  มกราคม: 1,
  กุมภาพันธ์: 2,
  มีนาคม: 3,
  เมษายน: 4,
  พฤษภาคม: 5,
  มิถุนายน: 6,
  กรกฎาคม: 7,
  สิงหาคม: 8,
  กันยายน: 9,
  ตุลาคม: 10,
  พฤศจิกายน: 11,
  ธันวาคม: 12,
};

export function buildKapookHolidayUrl(targetYearBe: number): string {
  const yr = Math.trunc(Number(targetYearBe));
  if (!Number.isInteger(yr) || yr < 2500 || yr > 2699) {
    throw new HolidaySyncHttpError(
      400,
      'INVALID_YEAR_BE',
      'ปี พ.ศ. สำหรับดึงวันหยุด Kapook ต้องอยู่ระหว่าง 2500 ถึง 2699'
    );
  }
  return `https://${KAPOOK_ALLOWED_HOSTNAME}/${yr}/holiday`;
}

function isKapookRelatedHostname(rawHost: string): boolean {
  const cleaned = rawHost.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  const asciiHost = domainToASCII(cleaned).toLowerCase().replace(/\.$/, '');
  return asciiHost === 'kapook.com' || asciiHost.endsWith('.kapook.com');
}

export function isKapookHolidayUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    const rawHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
    const asciiHost = domainToASCII(rawHost).toLowerCase().replace(/\.$/, '');
    return asciiHost === KAPOOK_ALLOWED_HOSTNAME;
  } catch {
    return false;
  }
}

export async function validateKapookHolidayUrl(
  rawUrl: string,
  expectedTargetYearBe?: number
): Promise<{
  ok: boolean;
  normalizedUrl?: string;
  hostname?: string;
  targetYearBe?: number;
  pinnedAddresses?: Array<{ address: string; family: number }>;
  errorCode?: string;
  detailCode?: string;
  message?: string;
}> {
  const rawInput = String(rawUrl || '').trim();
  if (!rawInput || /[\x00-\x1f\x7f\s]/.test(rawInput)) {
    return {
      ok: false,
      errorCode: 'SOURCE_NOT_ALLOWED',
      detailCode: 'INVALID_URL',
      message: 'รูปแบบ URL สำหรับ Kapook Holiday Calendar ไม่ถูกต้อง',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawInput);
  } catch {
    return {
      ok: false,
      errorCode: 'SOURCE_NOT_ALLOWED',
      detailCode: 'INVALID_URL',
      message: 'ไม่สามารถอ่านรูปแบบ URL สำหรับ Kapook Holiday Calendar ได้',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      errorCode: 'SOURCE_NOT_ALLOWED',
      detailCode: 'SSRF_HTTPS_REQUIRED',
      message: 'ไม่อนุญาตโปรโตคอลอื่น — ต้องใช้ https://calendar.kapook.com เท่านั้น',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      errorCode: 'SOURCE_NOT_ALLOWED',
      detailCode: 'SSRF_CREDENTIALS_FORBIDDEN',
      message: 'ไม่อนุญาตให้ฝังข้อมูลรับรองตัวตนใน URL',
    };
  }

  if (parsed.port && parsed.port !== '443') {
    return {
      ok: false,
      errorCode: 'SOURCE_NOT_ALLOWED',
      detailCode: 'SSRF_PORT_FORBIDDEN',
      message: 'อนุญาตเฉพาะพอร์ต HTTPS มาตรฐาน (443) เท่านั้น',
    };
  }

  const rawHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  const asciiHost = domainToASCII(rawHost).toLowerCase().replace(/\.$/, '');
  if (!asciiHost || net.isIP(rawHost) !== 0 || net.isIP(asciiHost) !== 0) {
    return {
      ok: false,
      errorCode: 'SOURCE_NOT_ALLOWED',
      detailCode: 'SSRF_IP_FORBIDDEN',
      message: 'ไม่อนุญาตให้เชื่อมต่อด้วย IP Address โดยตรง ต้องใช้ https://calendar.kapook.com เท่านั้น',
    };
  }

  if (asciiHost !== KAPOOK_ALLOWED_HOSTNAME) {
    return {
      ok: false,
      errorCode: 'SOURCE_NOT_ALLOWED',
      detailCode: 'SSRF_DOMAIN_NOT_ALLOWED',
      message: `ไม่อนุญาตโฮสต์ "${asciiHost}" — อนุญาตเฉพาะโดเมน ${KAPOOK_ALLOWED_HOSTNAME} แบบเจาะจงเท่านั้น`,
    };
  }

  if (parsed.search || parsed.hash) {
    return {
      ok: false,
      errorCode: 'SOURCE_NOT_ALLOWED',
      detailCode: 'INVALID_KAPOOK_PATH',
      message: 'ไม่อนุญาต Query String หรือ Fragment บน URL ของ Kapook Holiday Calendar',
    };
  }

  const pathMatch = /^\/(25\d{2}|26\d{2})\/holiday$/.exec(parsed.pathname);
  if (!pathMatch) {
    return {
      ok: false,
      errorCode: 'SOURCE_NOT_ALLOWED',
      detailCode: 'INVALID_KAPOOK_PATH',
      message: 'พาธ URL ของ Kapook ต้องอยู่ในรูปแบบ /{BE_YEAR}/holiday เท่านั้น (เช่น /2569/holiday)',
    };
  }

  const pathYearBe = Number(pathMatch[1]);
  if (
    expectedTargetYearBe !== undefined &&
    Number.isInteger(expectedTargetYearBe) &&
    pathYearBe !== expectedTargetYearBe
  ) {
    return {
      ok: false,
      errorCode: 'SOURCE_NOT_ALLOWED',
      detailCode: 'KAPOOK_YEAR_MISMATCH',
      message: `ปี พ.ศ. ใน URL (${pathYearBe}) ไม่ตรงกับปีเป้าหมายที่เลือก (${expectedTargetYearBe})`,
    };
  }

  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = customDnsLookupForTests
      ? await customDnsLookupForTests(asciiHost)
      : await dns.promises.lookup(asciiHost, { all: true });
    if (!resolved || resolved.length === 0) {
      return {
        ok: false,
        errorCode: 'SOURCE_UNAVAILABLE',
        detailCode: 'DNS_RESOLUTION_FAILED',
        message: `ไม่พบข้อมูล DNS ของโดเมน ${asciiHost}`,
      };
    }
    const blocked = resolved.find((entry) => isPrivateOrReservedIp(entry.address));
    if (blocked) {
      return {
        ok: false,
        errorCode: 'SOURCE_NOT_ALLOWED',
        detailCode: 'SSRF_PRIVATE_IP_BLOCKED',
        message: `ปฏิเสธการเชื่อมต่อ: โดเมน ${asciiHost} ชี้ไปยัง IP ภายในหรือ IP ต้องห้าม`,
      };
    }
  } catch (err) {
    return {
      ok: false,
      errorCode: 'SOURCE_UNAVAILABLE',
      detailCode: 'DNS_LOOKUP_ERROR',
      message: `ไม่สามารถตรวจสอบ DNS ของ ${asciiHost}: ${(err as Error).message}`,
    };
  }

  parsed.hostname = asciiHost;
  return {
    ok: true,
    normalizedUrl: parsed.toString(),
    hostname: asciiHost,
    targetYearBe: pathYearBe,
    pinnedAddresses: resolved,
  };
}

function decodeHtmlEntities(input: string): string {
  return String(input || '')
    .replace(/&nbsp;|&#160;|&#xA0;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    });
}

function stripHtmlToPlainText(htmlFragment: string): string {
  const withoutScripts = String(htmlFragment || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntities(withoutScripts)
    .replace(/[\u00a0\s]+/g, ' ')
    .trim();
}

function normalizeThaiDigits(input: string): string {
  const thaiDigits = '๐๑๒๓๔๕๖๗๘๙';
  return String(input || '').replace(/[๐-๙]/g, (ch) => String(thaiDigits.indexOf(ch)));
}

function isKapookHolidayCellActive(cellText: string): boolean {
  const cleaned = stripHtmlToPlainText(cellText);
  if (!cleaned || cleaned === '-' || cleaned === '—') {
    return false;
  }
  if (cleaned.includes('ไม่หยุด') || cleaned.includes('ไม่ใช่')) {
    return false;
  }
  return cleaned.includes('วันหยุด') || cleaned === '✓' || cleaned === '✔' || cleaned === 'ใช่';
}

export function classifyKapookGovHolidayCategory(holidayName: string): 'NATIONAL' | 'COMPENSATORY' | 'SPECIAL' {
  const text = String(holidayName || '').trim();
  if (text.includes('ชดเชย')) {
    return 'COMPENSATORY';
  }
  if (
    text.includes('กรณีพิเศษ') ||
    text.includes('วันหยุดพิเศษ') ||
    text.includes('เพิ่มเป็นกรณีพิเศษ') ||
    text.includes('พิเศษ')
  ) {
    return 'SPECIAL';
  }
  return 'NATIONAL';
}

export interface KapookParseResultOk {
  ok: true;
  rows: ParsedHolidayImportRow[];
  targetYearCe: number;
  targetYearBe: number;
  govHolidaysCount: number;
  bankOnlyExcludedCount: number;
  nonHolidaySkippedCount: number;
  outOfYearSkippedCount: number;
  excludedBankOnlyHolidays: Array<{ holidayDate: string; holidayName: string }>;
}

export interface KapookParseResultError {
  ok: false;
  reasonCode:
    | 'SOURCE_EMPTY'
    | 'SOURCE_ACCESS_RESTRICTED'
    | 'SOURCE_FORMAT_CHANGED'
    | 'SOURCE_YEAR_NOT_AVAILABLE'
    | 'SOURCE_VALIDATION_FAILED';
  message: string;
}

export function parseKapookHolidayHtml(
  html: string,
  options: { targetYearCe: number }
): KapookParseResultOk | KapookParseResultError {
  const rawHtml = String(html || '');
  const trimmed = rawHtml.trim();
  const targetYearCe = Number(options.targetYearCe);
  const targetYearBe = targetYearCe + 543;

  if (!trimmed) {
    return {
      ok: false,
      reasonCode: 'SOURCE_EMPTY',
      message: 'แหล่งข้อมูล Kapook ส่งข้อมูลว่างเปล่า (SOURCE_EMPTY)',
    };
  }

  const lower = trimmed.toLowerCase();
  const wrapIdx = rawHtml.search(/id\s*=\s*["']?holiday_wrap["']?/i);
  if (wrapIdx === -1) {
    if (
      lower.includes('cf-browser-verification') ||
      lower.includes('just a moment...') ||
      lower.includes('access denied') ||
      lower.includes('captcha') ||
      lower.includes('cloudflare')
    ) {
      return {
        ok: false,
        reasonCode: 'SOURCE_ACCESS_RESTRICTED',
        message: 'ไม่สามารถเข้าถึงหน้าปฏิทินวันหยุด Kapook ได้เนื่องจากติดข้อจำกัดการเข้าถึงหรือระบบป้องกันบอท',
      };
    }
    return {
      ok: false,
      reasonCode: 'SOURCE_FORMAT_CHANGED',
      message: 'ไม่พบโครงสร้างตารางวันหยุด (#holiday_wrap) ในหน้า HTML จาก Kapook Holiday Calendar — โครงสร้างต้นทางอาจเปลี่ยนแปลง',
    };
  }

  const afterWrap = rawHtml.slice(wrapIdx);
  const ulMatch = /<ul\b[^>]*>([\s\S]*?)<\/ul>/i.exec(afterWrap);
  if (!ulMatch) {
    return {
      ok: false,
      reasonCode: 'SOURCE_FORMAT_CHANGED',
      message: 'ไม่พบรายการ <ul> ภายในส่วนแสดงวันหยุดของ Kapook Holiday Calendar',
    };
  }

  const liMatches = Array.from(ulMatch[1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)).map((m) => m[1]);
  if (liMatches.length === 0) {
    return {
      ok: false,
      reasonCode: 'SOURCE_EMPTY',
      message: 'รายการวันหยุดภายในหน้า Kapook Holiday Calendar ว่างเปล่า',
    };
  }

  // Locate header row dynamically to identify "ธนาคาร" and "ราชการ" column indexes
  let headerIdx = -1;
  let govColIdx = -1;
  let bankColIdx = -1;
  for (let i = 0; i < liMatches.length; i++) {
    const emMatches = Array.from(liMatches[i].matchAll(/<em\b[^>]*>([\s\S]*?)<\/em>/gi)).map((m) =>
      stripHtmlToPlainText(m[1])
    );
    const foundGov = emMatches.findIndex((txt) => txt.includes('ราชการ'));
    const foundBank = emMatches.findIndex((txt) => txt.includes('ธนาคาร'));
    if (foundGov !== -1 && foundBank !== -1) {
      headerIdx = i;
      govColIdx = foundGov;
      bankColIdx = foundBank;
      break;
    }
  }

  if (headerIdx === -1 || govColIdx === -1 || bankColIdx === -1) {
    return {
      ok: false,
      reasonCode: 'SOURCE_FORMAT_CHANGED',
      message: 'ไม่พบหัวคอลัมน์ "ธนาคาร" และ "ราชการ" ในโครงสร้างหน้า Kapook Holiday Calendar',
    };
  }

  const dataItems = liMatches.slice(headerIdx + 1);
  if (dataItems.length === 0) {
    return {
      ok: false,
      reasonCode: 'SOURCE_YEAR_NOT_AVAILABLE',
      message: `ยังไม่มีข้อมูลวันหยุดสำหรับปี พ.ศ. ${targetYearBe} (${targetYearCe}) บน Kapook Holiday Calendar`,
    };
  }

  const rows: ParsedHolidayImportRow[] = [];
  const excludedBankOnlyHolidays: Array<{ holidayDate: string; holidayName: string }> = [];
  let bankOnlyExcludedCount = 0;
  let nonHolidaySkippedCount = 0;
  let outOfYearSkippedCount = 0;
  let invalidRowError: string | null = null;

  for (const liHtml of dataItems) {
    const dateSpanMatch = /<span\b[^>]*class\s*=\s*["'][^"']*\bdate\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(
      liHtml
    );
    const emCells = Array.from(liHtml.matchAll(/<em\b[^>]*>([\s\S]*?)<\/em>/gi)).map((m) => m[1]);

    // Ignore non-holiday promo/ad list items that have neither date span nor holiday columns
    if (!dateSpanMatch && emCells.length === 0) {
      nonHolidaySkippedCount++;
      continue;
    }

    if (!dateSpanMatch) {
      nonHolidaySkippedCount++;
      continue;
    }

    const rawDateText = normalizeThaiDigits(stripHtmlToPlainText(dateSpanMatch[1]));
    const datePartsMatch = /^(\d{1,2})\s+([^\s\d]+)\s+(\d{4})$/.exec(rawDateText);
    if (!datePartsMatch) {
      invalidRowError = `พบข้อมูลวันที่รูปแบบไม่ถูกต้องในหน้าเว็บ Kapook: "${rawDateText}"`;
      break;
    }

    const dayNum = Number(datePartsMatch[1]);
    const thaiMonthName = datePartsMatch[2].trim();
    const beYearNum = Number(datePartsMatch[3]);
    const monthNum = THAI_MONTH_NAME_TO_NUMBER[thaiMonthName];
    if (!monthNum) {
      invalidRowError = `ไม่พบชื่อเดือนภาษาไทยที่ถูกต้อง: "${thaiMonthName}"`;
      break;
    }

    const ceYearNum = beYearNum - 543;
    const ymd = `${String(ceYearNum).padStart(4, '0')}-${String(monthNum).padStart(2, '0')}-${String(
      dayNum
    ).padStart(2, '0')}`;
    if (!isValidCalendarYmd(ymd)) {
      invalidRowError = `วันที่ "${rawDateText}" (${ymd}) ไม่ถูกต้องตามปฏิทิน`;
      break;
    }

    const strongMatch = /<strong\b[^>]*>([\s\S]*?)<\/strong>/i.exec(liHtml);
    const anchorMatch = /<a\b[^>]*>([\s\S]*?)<\/a>/i.exec(liHtml);
    const holidayName = stripHtmlToPlainText(strongMatch?.[1] || anchorMatch?.[1] || '');
    if (!holidayName) {
      invalidRowError = `ไม่พบชื่อวันหยุดสำหรับวันที่ ${rawDateText}`;
      break;
    }

    if (emCells.length <= Math.max(govColIdx, bankColIdx)) {
      invalidRowError = `จำนวนคอลัมน์สถานะวันหยุดไม่ครบถ้วนในแถว "${holidayName}" (${ymd})`;
      break;
    }

    if (ceYearNum !== targetYearCe) {
      outOfYearSkippedCount++;
      continue;
    }

    const isGovHoliday = isKapookHolidayCellActive(emCells[govColIdx]);
    const isBankHoliday = isKapookHolidayCellActive(emCells[bankColIdx]);

    if (!isGovHoliday) {
      if (isBankHoliday) {
        bankOnlyExcludedCount++;
        excludedBankOnlyHolidays.push({ holidayDate: ymd, holidayName });
      } else {
        nonHolidaySkippedCount++;
      }
      continue;
    }

    const category = classifyKapookGovHolidayCategory(holidayName);
    rows.push({
      rowNumber: rows.length + 1,
      holidayDate: ymd,
      holidayName,
      category,
      scopeType: 'ALL',
      departmentName: null,
      personId: null,
      overridePolicy: 'EXEMPT',
      announcementRef: null,
      notes: isBankHoliday
        ? `วันหยุดราชการและธนาคาร (อ้างอิง Kapook พ.ศ. ${targetYearBe})`
        : `วันหยุดราชการ (อ้างอิง Kapook พ.ศ. ${targetYearBe})`,
    });
  }

  if (invalidRowError) {
    return {
      ok: false,
      reasonCode: 'SOURCE_VALIDATION_FAILED',
      message: `${invalidRowError} — ยกเลิกการแปลงข้อมูลเพื่อป้องกันการนำเข้าข้อมูลคลาดเคลื่อน`,
    };
  }

  if (rows.length === 0) {
    if (outOfYearSkippedCount > 0 && bankOnlyExcludedCount === 0) {
      return {
        ok: false,
        reasonCode: 'SOURCE_YEAR_NOT_AVAILABLE',
        message: `ยังไม่มีข้อมูลวันหยุดสำหรับปี พ.ศ. ${targetYearBe} (${targetYearCe}) บน Kapook Holiday Calendar`,
      };
    }
    return {
      ok: false,
      reasonCode: 'SOURCE_EMPTY',
      message: `ไม่พบวันหยุดราชการในปี พ.ศ. ${targetYearBe} จากข้อมูล Kapook Holiday Calendar (คัดกรองวันหยุดธนาคารออก ${bankOnlyExcludedCount} วัน)`,
    };
  }

  rows.sort((a, b) => a.holidayDate.localeCompare(b.holidayDate));
  rows.forEach((r, idx) => {
    r.rowNumber = idx + 1;
  });

  return {
    ok: true,
    rows,
    targetYearCe,
    targetYearBe,
    govHolidaysCount: rows.length,
    bankOnlyExcludedCount,
    nonHolidaySkippedCount,
    outOfYearSkippedCount,
    excludedBankOnlyHolidays,
  };
}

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

export type HolidayHttpsRequester = (
  url: URL,
  options: https.RequestOptions,
  cb: (res: http.IncomingMessage) => void
) => http.ClientRequest;

let customHttpFetcherForTests: HolidayHttpFetcher | null = null;
let customHttpsRequesterForTests: HolidayHttpsRequester | null = null;
let customDnsLookupForTests:
  | ((hostname: string) => Promise<Array<{ address: string; family: number }>>)
  | null = null;
let customSyncTimeoutMsForTests: number | null = null;

export function setHolidayHttpFetcherForTests(fetcher: HolidayHttpFetcher | null): void {
  customHttpFetcherForTests = fetcher;
}

export function setHolidayHttpsRequesterForTests(requester: HolidayHttpsRequester | null): void {
  customHttpsRequesterForTests = requester;
}

export function setHolidayDnsLookupForTests(
  lookupFn: ((hostname: string) => Promise<Array<{ address: string; family: number }>>) | null
): void {
  customDnsLookupForTests = lookupFn;
}

export function setHolidaySyncTimeoutMsForTests(timeoutMs: number | null): void {
  customSyncTimeoutMsForTests = timeoutMs;
}

class HolidaySyncHttpError extends Error {
  statusCode: number;
  code: string;
  extra?: Record<string, unknown>;

  constructor(statusCode: number, code: string, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.extra = extra;
  }
}

function isIpv4PrivateOrReserved(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 deprecated 6to4 relay
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function parseIpv6Groups(raw: string): number[] | null {
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned || cleaned.includes('%') || net.isIP(cleaned) !== 6) {
    return null;
  }

  let working = cleaned;
  // Convert trailing IPv4 dotted-quad (e.g., ::ffff:127.0.0.1) to two 16-bit hex groups
  const lastColon = working.lastIndexOf(':');
  const tail = lastColon >= 0 ? working.slice(lastColon + 1) : '';
  if (tail.includes('.')) {
    const v4Parts = tail.split('.').map(Number);
    if (v4Parts.length !== 4 || v4Parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((v4Parts[0] << 8) | v4Parts[1]).toString(16);
    const lo = ((v4Parts[2] << 8) | v4Parts[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const dblIdx = working.indexOf('::');
  if (dblIdx !== -1) {
    if (working.indexOf('::', dblIdx + 2) !== -1) return null;
    const leftRaw = working.slice(0, dblIdx);
    const rightRaw = working.slice(dblIdx + 2);
    const left = leftRaw ? leftRaw.split(':') : [];
    const right = rightRaw ? rightRaw.split(':') : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    const fullParts = [...left, ...Array(missing).fill('0'), ...right];
    const nums = fullParts.map((p) => (/^[0-9a-f]{1,4}$/.test(p) ? parseInt(p, 16) : -1));
    return nums.length === 8 && nums.every((n) => n >= 0 && n <= 0xffff) ? nums : null;
  }

  const parts = working.split(':');
  if (parts.length !== 8) return null;
  const nums = parts.map((p) => (/^[0-9a-f]{1,4}$/.test(p) ? parseInt(p, 16) : -1));
  return nums.every((n) => n >= 0 && n <= 0xffff) ? nums : null;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const cleaned = String(rawIp || '').trim().toLowerCase();
  if (!cleaned || cleaned.includes('%')) return true;
  const ipVersion = net.isIP(cleaned);
  if (ipVersion === 4) {
    return isIpv4PrivateOrReserved(cleaned);
  }
  if (ipVersion === 6) {
    const g = parseIpv6Groups(cleaned);
    if (!g) return true;

    // ::/96 (unspecified ::, loopback ::1, deprecated IPv4-compatible)
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
      return true;
    }
    // ::ffff:0:0/96 IPv4-mapped (covers both dotted & hex forms e.g. ::ffff:7f00:1)
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
      const embedded = `${(g[6] >> 8) & 0xff}.${g[6] & 0xff}.${(g[7] >> 8) & 0xff}.${g[7] & 0xff}`;
      return isIpv4PrivateOrReserved(embedded);
    }
    // ::ffff:0:0:0/96 IPv4-translated
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
      return true;
    }
    // 64:ff9b::/96 and 64:ff9b:1::/48 NAT64
    if (g[0] === 0x0064 && g[1] === 0xff9b) {
      return true;
    }
    // 100::/64 Discard-Only
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) {
      return true;
    }
    // 2001::/32 Teredo, 2001:2::/48 Benchmarking, 2001:db8::/32 Documentation
    if (
      g[0] === 0x2001 &&
      (g[1] === 0x0000 || (g[1] === 0x0002 && g[2] === 0x0000) || g[1] === 0x0db8)
    ) {
      return true;
    }
    // 2002::/16 Deprecated 6to4
    if (g[0] === 0x2002) {
      return true;
    }
    // fc00::/7 Unique Local Address (ULA)
    if ((g[0] & 0xfe00) === 0xfc00) {
      return true;
    }
    // fe80::/10 Link-Local & fec0::/10 Deprecated Site-Local
    if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) {
      return true;
    }
    // ff00::/8 Multicast
    if ((g[0] & 0xff00) === 0xff00) {
      return true;
    }
    return false;
  }
  return true;
}

function normalizeRemoteAddressForComparison(rawIp: string, pinnedFamily: number): string {
  const trimmed = String(rawIp || '').trim().toLowerCase();
  if (pinnedFamily === 4 && trimmed.startsWith('::ffff:')) {
    const candidate = trimmed.slice(7);
    if (net.isIPv4(candidate)) return candidate;
  }
  if (net.isIP(trimmed) === 6) {
    const groups = parseIpv6Groups(trimmed);
    if (groups) {
      return groups.map((n) => n.toString(16).padStart(4, '0')).join(':');
    }
  }
  return trimmed;
}

function isSameIpAddress(a: string, b: string, family: number): boolean {
  return (
    normalizeRemoteAddressForComparison(a, family) ===
    normalizeRemoteAddressForComparison(b, family)
  );
}

function isAllowedOfficialHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  return OFFICIAL_HOLIDAY_ALLOWED_DOMAINS.some(
    (domain) => lower === domain || lower.endsWith(`.${domain}`)
  );
}

export function isBareOfficialHomepageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    const rawHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
    const asciiHost = domainToASCII(rawHost).toLowerCase().replace(/\.$/, '');
    if (!asciiHost || !isAllowedOfficialHostname(asciiHost)) {
      return false;
    }
    return (parsed.pathname === '' || parsed.pathname === '/') && !parsed.search;
  } catch {
    return false;
  }
}

export async function validateOfficialHolidayUrl(rawUrl: string): Promise<{
  ok: boolean;
  normalizedUrl?: string;
  hostname?: string;
  pinnedAddresses?: Array<{ address: string; family: number }>;
  errorCode?: string;
  message?: string;
}> {
  const rawInput = String(rawUrl || '').trim();
  if (!rawInput || /[\x00-\x1f\x7f\s]/.test(rawInput)) {
    return {
      ok: false,
      errorCode: 'INVALID_URL',
      message: 'รูปแบบ URL แหล่งข้อมูลวันหยุดราชการไม่ถูกต้อง',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawInput);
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

  const rawHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  const asciiHost = domainToASCII(rawHost).toLowerCase().replace(/\.$/, '');
  if (!asciiHost || net.isIP(rawHost) !== 0 || net.isIP(asciiHost) !== 0) {
    return {
      ok: false,
      errorCode: 'SSRF_IP_FORBIDDEN',
      message: 'ไม่อนุญาตให้เชื่อมต่อด้วย IP Address โดยตรง ต้องใช้โดเมนราชการที่อนุญาตเท่านั้น',
    };
  }

  if (!/^[a-z0-9.-]+$/.test(asciiHost)) {
    return {
      ok: false,
      errorCode: 'INVALID_URL',
      message: 'ชื่อโฮสต์ใน URL ไม่ถูกต้องตามมาตรฐาน',
    };
  }

  if (!isAllowedOfficialHostname(asciiHost)) {
    return {
      ok: false,
      errorCode: 'SSRF_DOMAIN_NOT_ALLOWED',
      message: `โดเมน "${asciiHost}" ไม่อยู่ในรายการแหล่งข้อมูลราชการที่อนุญาต (${OFFICIAL_HOLIDAY_ALLOWED_DOMAINS.join(', ')})`,
    };
  }

  if (isBareOfficialHomepageUrl(parsed.toString())) {
    return {
      ok: false,
      errorCode: 'INVALID_HOMEPAGE_ENDPOINT',
      message:
        'URL นี้เป็นเพียงหน้าแรกของเว็บไซต์ราชการ ยังไม่ใช่ Endpoint ข้อมูล JSON/CSV โดยตรง — กรุณาระบุพาธไฟล์ข้อมูลหรือนำเข้าผ่าน CSV / Excel (.xlsx)',
    };
  }

  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = customDnsLookupForTests
      ? await customDnsLookupForTests(asciiHost)
      : await dns.promises.lookup(asciiHost, { all: true });
    if (!resolved || resolved.length === 0) {
      return {
        ok: false,
        errorCode: 'DNS_RESOLUTION_FAILED',
        message: `ไม่พบข้อมูล DNS ของโดเมน ${asciiHost}`,
      };
    }
    const blocked = resolved.find((entry) => isPrivateOrReservedIp(entry.address));
    if (blocked) {
      return {
        ok: false,
        errorCode: 'SSRF_PRIVATE_IP_BLOCKED',
        message: `ปฏิเสธการเชื่อมต่อ: โดเมน ${asciiHost} ชี้ไปยัง IP ภายในหรือ IP ต้องห้าม`,
      };
    }
  } catch (err) {
    return {
      ok: false,
      errorCode: 'DNS_LOOKUP_ERROR',
      message: `ไม่สามารถตรวจสอบ DNS ของ ${asciiHost}: ${(err as Error).message}`,
    };
  }

  // Canonicalize host to ASCII punycode form
  parsed.hostname = asciiHost;
  return {
    ok: true,
    normalizedUrl: parsed.toString(),
    hostname: asciiHost,
    pinnedAddresses: resolved,
  };
}

export const MAX_SYNC_RESPONSE_BYTES = 2 * 1024 * 1024;
export const SYNC_TIMEOUT_MS = 8000;
export const MAX_SYNC_REDIRECTS = 3;

function normalizeMimeType(rawContentType: string | undefined | null): string {
  return String(rawContentType || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
}

function classifyMimeType(
  rawContentType: string | undefined | null,
  mode: 'OFFICIAL' | 'KAPOOK' = 'OFFICIAL'
):
  | { ok: true; mime: string }
  | { ok: false; reasonCode: string; message: string } {
  const mime = normalizeMimeType(rawContentType);
  if (mode === 'KAPOOK') {
    if (mime === 'text/html' || mime === 'application/xhtml+xml') {
      return { ok: true, mime };
    }
    return {
      ok: false,
      reasonCode: 'SOURCE_FORMAT_CHANGED',
      message: `รูปแบบข้อมูลจาก Kapook ไม่ใช่หน้าเว็บ HTML (${mime || 'ไม่ระบุ'})`,
    };
  }
  if (mime === 'text/html' || mime === 'application/xhtml+xml') {
    return {
      ok: false,
      reasonCode: 'HONEST_UPSTREAM_LIMITATION',
      message:
        'แหล่งข้อมูลปลายทางส่งกลับเป็นหน้าเว็บ HTML (ยังไม่มี Structured JSON/CSV REST API สาธารณะที่อ่านได้โดยตรง) — กรุณานำเข้าวันหยุดจากไฟล์ CSV หรือ Excel (.xlsx) เพื่อตรวจสอบและอนุมัติ',
    };
  }
  if (!mime || !ALLOWED_HOLIDAY_SYNC_MIME_TYPES.has(mime)) {
    return {
      ok: false,
      reasonCode: 'UNSUPPORTED_CONTENT_TYPE',
      message: `ชนิดข้อมูลที่ตอบกลับ (${mime || 'ไม่ระบุ'}) ไม่รองรับ — อนุญาตเฉพาะ JSON, CSV หรือข้อความธรรมดาเท่านั้น`,
    };
  }
  return { ok: true, mime };
}

class SyncFetchRejectionError extends Error {
  reasonCode: string;
  httpStatus: number | null;

  constructor(reasonCode: string, message: string, httpStatus: number | null = null) {
    super(message);
    this.reasonCode = reasonCode;
    this.httpStatus = httpStatus;
  }
}

async function performSinglePinnedHttpsRequest(params: {
  targetUrl: string;
  pinnedHostname: string;
  pinnedAddress: { address: string; family: number };
  remainingMs: number;
  mode?: 'OFFICIAL' | 'KAPOOK';
}): Promise<
  | { kind: 'redirect'; status: number; location: string }
  | { kind: 'ok'; status: number; contentType: string; bodyText: string }
> {
  const fetchMode = params.mode || 'OFFICIAL';
  const parsed = new URL(params.targetUrl);
  const agent = new https.Agent({ keepAlive: false });
  const requester: HolidayHttpsRequester =
    customHttpsRequesterForTests ||
    ((url, options, cb) => https.request(url, options, cb));

  return new Promise((resolve, reject) => {
    let settled = false;
    let activeReq: http.ClientRequest | null = null;
    let activeRes: http.IncomingMessage | null = null;
    let activeDecompressor: (NodeJS.ReadWriteStream & { destroy?: () => void }) | null = null;

    const cleanup = () => {
      clearTimeout(deadlineTimer);
      try {
        agent.destroy();
      } catch {
        // ignore
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      try {
        activeDecompressor?.destroy?.();
      } catch {
        // ignore
      }
      try {
        activeRes?.destroy?.();
      } catch {
        // ignore
      }
      try {
        activeReq?.destroy?.();
      } catch {
        // ignore
      }
      cleanup();
      reject(err);
    };

    const finishRedirect = (status: number, location: string) => {
      if (settled) return;
      settled = true;
      try {
        activeRes?.destroy?.();
      } catch {
        // ignore
      }
      cleanup();
      resolve({ kind: 'redirect', status, location });
    };

    const finishOk = (status: number, contentType: string, bodyText: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ kind: 'ok', status, contentType, bodyText });
    };

    const deadlineTimer = setTimeout(() => {
      fail(
        new SyncFetchRejectionError(
          fetchMode === 'KAPOOK' ? 'FETCH_TIMEOUT' : 'HONEST_UPSTREAM_LIMITATION',
          fetchMode === 'KAPOOK'
            ? 'การเชื่อมต่อ Kapook Holiday Calendar เกินเวลาที่กำหนด (8 วินาที)'
            : 'การเชื่อมต่อแหล่งข้อมูลราชการเกินเวลาที่กำหนด (8 วินาที)',
          null
        )
      );
    }, Math.max(1, params.remainingMs));

    try {
      const reqOptions: https.RequestOptions = {
        method: 'GET',
        agent,
        servername: params.pinnedHostname,
        rejectUnauthorized: true,
        headers: {
          Host: parsed.host,
          Accept:
            fetchMode === 'KAPOOK'
              ? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
              : 'application/json, text/csv, text/plain',
          'Accept-Encoding': 'gzip, deflate, br',
          'User-Agent': 'SamAtt-Hospital-HolidaySync/2.2',
        },
        lookup: ((hostname: string, opts: dns.LookupOptions | ((err: NodeJS.ErrnoException | null, address: string, family: number) => void), cb?: (err: NodeJS.ErrnoException | null, address: unknown, family?: number) => void) => {
          const callback = (typeof opts === 'function' ? opts : cb) as (
            err: NodeJS.ErrnoException | null,
            address: unknown,
            family?: number
          ) => void;
          const optionsObj = (typeof opts === 'function' ? {} : opts || {}) as dns.LookupAllOptions;
          const reqHost = String(hostname || '').toLowerCase().replace(/\.$/, '');
          if (reqHost !== params.pinnedHostname) {
            callback(new Error(`DNS pinning mismatch for ${reqHost}`), '');
            return;
          }
          if (optionsObj.all) {
            callback(null, [{ address: params.pinnedAddress.address, family: params.pinnedAddress.family }]);
            return;
          }
          callback(null, params.pinnedAddress.address, params.pinnedAddress.family);
        }) as unknown as https.RequestOptions['lookup'],
      };

      activeReq = requester(parsed, reqOptions, (res) => {
        activeRes = res;
        const status = Number(res.statusCode || 0);

        const remoteAddr = res.socket?.remoteAddress;
        if (remoteAddr) {
          if (
            isPrivateOrReservedIp(remoteAddr) ||
            !isSameIpAddress(remoteAddr, params.pinnedAddress.address, params.pinnedAddress.family)
          ) {
            fail(
              new SyncFetchRejectionError(
                'SSRF_DNS_REBINDING_BLOCKED',
                'ปฏิเสธการเชื่อมต่อ: IP ปลายทางจริงของซ็อกเก็ตไม่ตรงกับผล DNS ที่ผ่านการตรวจสอบ',
                status || null
              )
            );
            return;
          }
        }

        if (status >= 300 && status < 400) {
          const rawLoc = res.headers['location'];
          const loc = Array.isArray(rawLoc) ? rawLoc[0] : rawLoc;
          if (!loc) {
            fail(
              new SyncFetchRejectionError(
                'INVALID_REDIRECT',
                'แหล่งข้อมูลปลายทางส่ง Redirect โดยไม่ระบุปลายทาง',
                status
              )
            );
            return;
          }
          finishRedirect(status, String(loc));
          return;
        }

        if (status < 200 || status >= 300) {
          if (fetchMode === 'KAPOOK') {
            if (status === 401 || status === 403 || status === 429) {
              fail(
                new SyncFetchRejectionError(
                  'SOURCE_ACCESS_RESTRICTED',
                  `Kapook ปฏิเสธการเข้าถึงหรือจำกัดอัตราการเรียกข้อมูล (HTTP ${status})`,
                  status
                )
              );
              return;
            }
            if (status === 404) {
              fail(
                new SyncFetchRejectionError(
                  'SOURCE_YEAR_NOT_AVAILABLE',
                  `ไม่พบหน้าวันหยุดสำหรับปีที่เลือกบน Kapook Holiday Calendar (HTTP 404)`,
                  status
                )
              );
              return;
            }
            fail(
              new SyncFetchRejectionError(
                'SOURCE_UNAVAILABLE',
                `แหล่งข้อมูล Kapook ตอบกลับสถานะ HTTP ${status}`,
                status
              )
            );
            return;
          }
          fail(
            new SyncFetchRejectionError(
              'UPSTREAM_HTTP_ERROR',
              `แหล่งข้อมูลราชการตอบกลับสถานะ HTTP ${status}`,
              status
            )
          );
          return;
        }

        const rawCl = res.headers['content-length'];
        const clStr = Array.isArray(rawCl) ? rawCl[0] : rawCl;
        if (clStr !== undefined) {
          const clNum = Number(clStr);
          if (Number.isFinite(clNum) && clNum > MAX_SYNC_RESPONSE_BYTES) {
            fail(
              new SyncFetchRejectionError(
                'RESPONSE_TOO_LARGE',
                'ข้อมูลที่ตอบกลับจากแหล่งข้อมูลมีขนาดเกิน 2 MB',
                status
              )
            );
            return;
          }
        }

        const rawCt = res.headers['content-type'];
        const ctHeader = Array.isArray(rawCt) ? rawCt[0] : String(rawCt || '');
        const mimeCheck = classifyMimeType(ctHeader, fetchMode);
        if (!mimeCheck.ok) {
          fail(new SyncFetchRejectionError(mimeCheck.reasonCode, mimeCheck.message, status));
          return;
        }

        const rawEncoding = res.headers['content-encoding'];
        const encoding = String(Array.isArray(rawEncoding) ? rawEncoding[0] : rawEncoding || '')
          .trim()
          .toLowerCase();

        let wireBytes = 0;
        let decompressedBytes = 0;
        const chunks: Buffer[] = [];

        const pushChunkWithLimit = (chunk: Buffer) => {
          decompressedBytes += chunk.byteLength;
          if (decompressedBytes > MAX_SYNC_RESPONSE_BYTES) {
            fail(
              new SyncFetchRejectionError(
                'RESPONSE_TOO_LARGE',
                'ข้อมูลที่ตอบกลับจากแหล่งข้อมูลมีขนาดเกิน 2 MB (ตรวจพบระหว่างสตรีมข้อมูล)',
                status
              )
            );
            return false;
          }
          chunks.push(chunk);
          return true;
        };

        let decompressor: NodeJS.ReadWriteStream | null = null;
        if (!encoding || encoding === 'identity') {
          decompressor = null;
        } else if (encoding === 'gzip' || encoding === 'x-gzip') {
          decompressor = zlib.createGunzip();
        } else if (encoding === 'deflate') {
          decompressor = zlib.createInflate();
        } else if (encoding === 'br') {
          decompressor = zlib.createBrotliDecompress();
        } else {
          fail(
            new SyncFetchRejectionError(
              'UNSUPPORTED_CONTENT_ENCODING',
              `ไม่รองรับการบีบอัดข้อมูลชนิด ${encoding}`,
              status
            )
          );
          return;
        }
        activeDecompressor = decompressor;

        res.on('data', (rawChunk: Buffer | string) => {
          if (settled) return;
          const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
          wireBytes += buf.byteLength;
          if (wireBytes > MAX_SYNC_RESPONSE_BYTES) {
            fail(
              new SyncFetchRejectionError(
                'RESPONSE_TOO_LARGE',
                'ข้อมูลที่ตอบกลับจากแหล่งข้อมูลมีขนาดเกิน 2 MB',
                status
              )
            );
            return;
          }
          if (!decompressor) {
            pushChunkWithLimit(buf);
          }
        });

        res.on('error', (err) => {
          fail(
            new SyncFetchRejectionError(
              'HONEST_UPSTREAM_LIMITATION',
              `การรับข้อมูลจากแหล่งข้อมูลขัดข้อง (${err.message})`,
              status
            )
          );
        });

        if (decompressor) {
          decompressor.on('data', (rawChunk: Buffer | string) => {
            if (settled) return;
            const buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
            pushChunkWithLimit(buf);
          });
          decompressor.on('error', (err) => {
            fail(
              new SyncFetchRejectionError(
                'INVALID_COMPRESSED_RESPONSE',
                `ไม่สามารถคลายการบีบอัดข้อมูลจากแหล่งข้อมูล (${err.message})`,
                status
              )
            );
          });
          decompressor.on('end', () => {
            if (settled) return;
            const body = Buffer.concat(chunks).toString('utf8');
            finishOk(status, ctHeader, body);
          });
          res.pipe(decompressor);
        } else {
          res.on('end', () => {
            if (settled) return;
            const body = Buffer.concat(chunks).toString('utf8');
            finishOk(status, ctHeader, body);
          });
        }
      });

      activeReq.on('socket', (sock: net.Socket) => {
        sock.on('connect', () => {
          const remoteAddr = sock.remoteAddress;
          if (
            remoteAddr &&
            (isPrivateOrReservedIp(remoteAddr) ||
              !isSameIpAddress(remoteAddr, params.pinnedAddress.address, params.pinnedAddress.family))
          ) {
            fail(
              new SyncFetchRejectionError(
                'SSRF_DNS_REBINDING_BLOCKED',
                'ปฏิเสธการเชื่อมต่อ: IP ของซ็อกเก็ตไม่ตรงกับผล DNS ที่ผ่านการตรวจสอบ',
                null
              )
            );
          }
        });
      });

      activeReq.on('error', (err) => {
        if (err instanceof SyncFetchRejectionError) {
          fail(err);
          return;
        }
        fail(
          new SyncFetchRejectionError(
            fetchMode === 'KAPOOK' ? 'SOURCE_UNAVAILABLE' : 'HONEST_UPSTREAM_LIMITATION',
            fetchMode === 'KAPOOK'
              ? `ไม่สามารถเชื่อมต่อ Kapook Holiday Calendar ได้ (${err.message})`
              : `ไม่สามารถเชื่อมต่อแหล่งข้อมูลราชการได้ (${err.message}) — ระบบไม่มีการสร้างวันหยุดจำลอง กรุณานำเข้าผ่านไฟล์ CSV / Excel (.xlsx) ที่มีประกาศอ้างอิง`,
            null
          )
        );
      });

      activeReq.end();
    } catch (err) {
      fail(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export async function fetchKapookHolidaySource(params: {
  targetYearCe: number;
  sourceUrl?: string;
}): Promise<
  | {
      ok: true;
      rows: ParsedHolidayImportRow[];
      sourceHash: string;
      httpStatus: number;
      sourceUrl: string;
      targetYearCe: number;
      targetYearBe: number;
      govHolidaysCount: number;
      bankOnlyExcludedCount: number;
      excludedBankOnlyHolidays: Array<{ holidayDate: string; holidayName: string }>;
    }
  | {
      ok: false;
      reasonCode: string;
      detailCode?: string;
      httpStatus: number | null;
      message: string;
      sourceUrl: string;
    }
> {
  const targetYearCe = Number(params.targetYearCe);
  const targetYearBe = targetYearCe + 543;
  let candidateUrl = params.sourceUrl ? String(params.sourceUrl).trim() : '';
  if (!candidateUrl) {
    try {
      candidateUrl = buildKapookHolidayUrl(targetYearBe);
    } catch (err) {
      return {
        ok: false,
        reasonCode: 'SOURCE_NOT_ALLOWED',
        detailCode: 'INVALID_YEAR_BE',
        httpStatus: null,
        message: (err as Error).message,
        sourceUrl: '',
      };
    }
  }

  let urlCheck = await validateKapookHolidayUrl(
    candidateUrl,
    params.sourceUrl ? undefined : targetYearBe
  );
  if (!urlCheck.ok || !urlCheck.normalizedUrl || !urlCheck.hostname || !urlCheck.pinnedAddresses?.length) {
    return {
      ok: false,
      reasonCode: urlCheck.errorCode || 'SOURCE_NOT_ALLOWED',
      detailCode: urlCheck.detailCode,
      httpStatus: null,
      message: urlCheck.message || 'URL สำหรับ Kapook ไม่ผ่านการตรวจสอบความปลอดภัย',
      sourceUrl: candidateUrl,
    };
  }

  let currentUrl = urlCheck.normalizedUrl;
  const effectiveTargetYearBe = urlCheck.targetYearBe ?? targetYearBe;
  const effectiveTargetYearCe = effectiveTargetYearBe - 543;
  let httpStatus: number | null = null;
  let contentType = '';
  let bodyText = '';
  const effectiveTimeoutMs =
    customSyncTimeoutMsForTests !== null ? customSyncTimeoutMsForTests : SYNC_TIMEOUT_MS;
  const deadlineAt = Date.now() + effectiveTimeoutMs;

  try {
    if (customHttpFetcherForTests) {
      const fetcher = customHttpFetcherForTests;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const resp = await Promise.race([
        fetcher(currentUrl, { timeoutMs: effectiveTimeoutMs }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(
              new SyncFetchRejectionError(
                'FETCH_TIMEOUT',
                'การเชื่อมต่อ Kapook Holiday Calendar เกินเวลาที่กำหนด (8 วินาที)',
                null
              )
            );
          }, Math.max(1, effectiveTimeoutMs));
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });

      httpStatus = Number(resp.status || 0);
      if (httpStatus === 401 || httpStatus === 403 || httpStatus === 429) {
        return {
          ok: false,
          reasonCode: 'SOURCE_ACCESS_RESTRICTED',
          httpStatus,
          message: `Kapook ปฏิเสธการเข้าถึงหรือจำกัดอัตราการเรียกข้อมูล (HTTP ${httpStatus})`,
          sourceUrl: currentUrl,
        };
      }
      if (httpStatus === 404) {
        return {
          ok: false,
          reasonCode: 'SOURCE_YEAR_NOT_AVAILABLE',
          httpStatus,
          message: `ไม่พบหน้าวันหยุดสำหรับปี พ.ศ. ${effectiveTargetYearBe} บน Kapook Holiday Calendar (HTTP 404)`,
          sourceUrl: currentUrl,
        };
      }
      if (httpStatus < 200 || httpStatus >= 300) {
        return {
          ok: false,
          reasonCode: 'SOURCE_UNAVAILABLE',
          httpStatus,
          message: `แหล่งข้อมูล Kapook ตอบกลับสถานะ HTTP ${httpStatus}`,
          sourceUrl: currentUrl,
        };
      }
      const clHeader = resp.headers?.['content-length'];
      if (clHeader !== undefined && Number(clHeader) > MAX_SYNC_RESPONSE_BYTES) {
        return {
          ok: false,
          reasonCode: 'SOURCE_VALIDATION_FAILED',
          httpStatus,
          message: 'ข้อมูลที่ตอบกลับจากแหล่งข้อมูลมีขนาดเกิน 2 MB',
          sourceUrl: currentUrl,
        };
      }
      contentType = String(resp.contentType || '').toLowerCase();
      const mimeCheck = classifyMimeType(contentType, 'KAPOOK');
      if (!mimeCheck.ok) {
        return {
          ok: false,
          reasonCode: mimeCheck.reasonCode,
          httpStatus,
          message: mimeCheck.message,
          sourceUrl: currentUrl,
        };
      }
      bodyText = String(resp.bodyText || '');
      if (Buffer.byteLength(bodyText, 'utf8') > MAX_SYNC_RESPONSE_BYTES) {
        return {
          ok: false,
          reasonCode: 'SOURCE_VALIDATION_FAILED',
          httpStatus,
          message: 'ข้อมูลที่ตอบกลับจากแหล่งข้อมูลมีขนาดเกิน 2 MB',
          sourceUrl: currentUrl,
        };
      }
    } else {
      let redirectsFollowed = 0;
      while (true) {
        const remainingMs = deadlineAt - Date.now();
        if (remainingMs <= 0) {
          return {
            ok: false,
            reasonCode: 'FETCH_TIMEOUT',
            httpStatus,
            message: 'การเชื่อมต่อ Kapook Holiday Calendar เกินเวลาที่กำหนด (8 วินาที)',
            sourceUrl: currentUrl,
          };
        }

        const hopRes = await performSinglePinnedHttpsRequest({
          targetUrl: currentUrl,
          pinnedHostname: urlCheck.hostname!,
          pinnedAddress: urlCheck.pinnedAddresses![0],
          remainingMs,
          mode: 'KAPOOK',
        });

        if (hopRes.kind === 'redirect') {
          httpStatus = hopRes.status;
          redirectsFollowed += 1;
          if (redirectsFollowed > MAX_SYNC_REDIRECTS) {
            return {
              ok: false,
              reasonCode: 'SOURCE_NOT_ALLOWED',
              httpStatus,
              message: `แหล่งข้อมูลส่ง Redirect เกินจำนวนสูงสุดที่อนุญาต (${MAX_SYNC_REDIRECTS} ครั้ง)`,
              sourceUrl: currentUrl,
            };
          }
          let nextUrl: string;
          try {
            nextUrl = new URL(hopRes.location, currentUrl).toString();
          } catch {
            return {
              ok: false,
              reasonCode: 'SOURCE_NOT_ALLOWED',
              httpStatus,
              message: 'รูปแบบ Location Redirect ไม่ถูกต้อง',
              sourceUrl: currentUrl,
            };
          }
          const redirectCheck = await validateKapookHolidayUrl(nextUrl);
          if (
            !redirectCheck.ok ||
            !redirectCheck.normalizedUrl ||
            !redirectCheck.hostname ||
            !redirectCheck.pinnedAddresses?.length
          ) {
            return {
              ok: false,
              reasonCode: redirectCheck.errorCode || 'SOURCE_NOT_ALLOWED',
              detailCode: redirectCheck.detailCode,
              httpStatus,
              message: redirectCheck.message || 'Redirect ปลายทางไม่อยู่ในรายการที่อนุญาต',
              sourceUrl: currentUrl,
            };
          }
          urlCheck = redirectCheck;
          currentUrl = redirectCheck.normalizedUrl;
          continue;
        }

        httpStatus = hopRes.status;
        contentType = hopRes.contentType.toLowerCase();
        bodyText = hopRes.bodyText;
        break;
      }
    }
  } catch (err) {
    if (err instanceof SyncFetchRejectionError) {
      return {
        ok: false,
        reasonCode: err.reasonCode,
        httpStatus: err.httpStatus ?? httpStatus,
        message: err.message,
        sourceUrl: currentUrl,
      };
    }
    const errMsg = (err as Error)?.message || String(err);
    const errCode = (err as { code?: string; name?: string })?.code || (err as { name?: string })?.name || '';
    const isTimeout =
      errCode === 'ETIMEDOUT' ||
      errCode === 'ESOCKETTIMEDOUT' ||
      errCode === 'AbortError' ||
      /timeout|timed out/i.test(errMsg);
    return {
      ok: false,
      reasonCode: isTimeout ? 'FETCH_TIMEOUT' : 'SOURCE_UNAVAILABLE',
      httpStatus,
      message: isTimeout
        ? 'การเชื่อมต่อ Kapook Holiday Calendar เกินเวลาที่กำหนด (8 วินาที)'
        : `ไม่สามารถเชื่อมต่อ Kapook Holiday Calendar ได้ (${errMsg})`,
      sourceUrl: currentUrl,
    };
  }

  const parsedResult = parseKapookHolidayHtml(bodyText, { targetYearCe: effectiveTargetYearCe });
  if (!parsedResult.ok) {
    return {
      ok: false,
      reasonCode: parsedResult.reasonCode,
      httpStatus,
      message: parsedResult.message,
      sourceUrl: currentUrl,
    };
  }

  const sourceHash = crypto.createHash('sha256').update(bodyText, 'utf8').digest('hex');
  return {
    ok: true,
    rows: parsedResult.rows,
    sourceHash,
    httpStatus: httpStatus ?? 200,
    sourceUrl: currentUrl,
    targetYearCe: parsedResult.targetYearCe,
    targetYearBe: parsedResult.targetYearBe,
    govHolidaysCount: parsedResult.govHolidaysCount,
    bankOnlyExcludedCount: parsedResult.bankOnlyExcludedCount,
    excludedBankOnlyHolidays: parsedResult.excludedBankOnlyHolidays,
  };
}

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
  let urlCheck = await validateOfficialHolidayUrl(params.sourceUrl);
  if (!urlCheck.ok || !urlCheck.normalizedUrl || !urlCheck.hostname || !urlCheck.pinnedAddresses?.length) {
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
  const effectiveTimeoutMs =
    customSyncTimeoutMsForTests !== null ? customSyncTimeoutMsForTests : SYNC_TIMEOUT_MS;
  const deadlineAt = Date.now() + effectiveTimeoutMs;

  try {
    if (customHttpFetcherForTests) {
      const resp = await customHttpFetcherForTests(currentUrl, { timeoutMs: effectiveTimeoutMs });
      httpStatus = resp.status;
      const clHeader = resp.headers?.['content-length'];
      if (clHeader !== undefined && Number(clHeader) > MAX_SYNC_RESPONSE_BYTES) {
        return {
          ok: false,
          reasonCode: 'RESPONSE_TOO_LARGE',
          httpStatus,
          message: 'ข้อมูลที่ตอบกลับจากแหล่งข้อมูลมีขนาดเกิน 2 MB',
        };
      }
      contentType = String(resp.contentType || '').toLowerCase();
      const mimeCheck = classifyMimeType(contentType);
      if (!mimeCheck.ok) {
        return {
          ok: false,
          reasonCode: mimeCheck.reasonCode,
          httpStatus,
          message: mimeCheck.message,
        };
      }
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
      let redirectsFollowed = 0;
      while (true) {
        const remainingMs = deadlineAt - Date.now();
        if (remainingMs <= 0) {
          return {
            ok: false,
            reasonCode: 'HONEST_UPSTREAM_LIMITATION',
            httpStatus,
            message: 'การเชื่อมต่อแหล่งข้อมูลราชการเกินเวลาที่กำหนด (8 วินาที)',
          };
        }

        const hopRes = await performSinglePinnedHttpsRequest({
          targetUrl: currentUrl,
          pinnedHostname: urlCheck.hostname!,
          pinnedAddress: urlCheck.pinnedAddresses![0],
          remainingMs,
        });

        if (hopRes.kind === 'redirect') {
          httpStatus = hopRes.status;
          redirectsFollowed += 1;
          if (redirectsFollowed > MAX_SYNC_REDIRECTS) {
            return {
              ok: false,
              reasonCode: 'TOO_MANY_REDIRECTS',
              httpStatus,
              message: `แหล่งข้อมูลส่ง Redirect เกินจำนวนสูงสุดที่อนุญาต (${MAX_SYNC_REDIRECTS} ครั้ง)`,
            };
          }
          let nextUrl: string;
          try {
            nextUrl = new URL(hopRes.location, currentUrl).toString();
          } catch {
            return {
              ok: false,
              reasonCode: 'INVALID_REDIRECT',
              httpStatus,
              message: 'รูปแบบ Location Redirect ไม่ถูกต้อง',
            };
          }
          const redirectCheck = await validateOfficialHolidayUrl(nextUrl);
          if (
            !redirectCheck.ok ||
            !redirectCheck.normalizedUrl ||
            !redirectCheck.hostname ||
            !redirectCheck.pinnedAddresses?.length
          ) {
            return {
              ok: false,
              reasonCode: redirectCheck.errorCode || 'SSRF_REDIRECT_BLOCKED',
              httpStatus,
              message: redirectCheck.message || 'Redirect ปลายทางไม่อยู่ในโดเมนราชการที่อนุญาต',
            };
          }
          urlCheck = redirectCheck;
          currentUrl = redirectCheck.normalizedUrl;
          continue;
        }

        httpStatus = hopRes.status;
        contentType = hopRes.contentType.toLowerCase();
        bodyText = hopRes.bodyText;
        break;
      }
    }
  } catch (err) {
    if (err instanceof SyncFetchRejectionError) {
      return {
        ok: false,
        reasonCode: err.reasonCode,
        httpStatus: err.httpStatus ?? httpStatus,
        message: err.message,
      };
    }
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
  const baseMime = normalizeMimeType(contentType);
  if (
    baseMime === 'text/html' ||
    baseMime === 'application/xhtml+xml' ||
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

  if (trimmed.startsWith('<?xml') || trimmed.startsWith('<')) {
    return {
      ok: false,
      reasonCode: 'UNSUPPORTED_CONTENT_TYPE',
      httpStatus,
      message: 'ไม่รองรับข้อมูลรูปแบบ XML/HTML สำหรับนำเข้าวันหยุดอัตโนมัติ — อนุญาตเฉพาะ JSON หรือ CSV เท่านั้น',
    };
  }

  // Try JSON parse
  if (
    baseMime === 'application/json' ||
    baseMime === 'text/json' ||
    baseMime === 'application/problem+json' ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[')
  ) {
    try {
      const jsonVal = JSON.parse(trimmed) as unknown;
      const list = Array.isArray(jsonVal)
        ? jsonVal
        : Array.isArray((jsonVal as Record<string, unknown>)?.holidays)
          ? ((jsonVal as Record<string, unknown>).holidays as unknown[])
          : Array.isArray((jsonVal as Record<string, unknown>)?.records)
            ? ((jsonVal as Record<string, unknown>).records as unknown[])
            : Array.isArray(
                  (jsonVal as Record<string, unknown>)?.result &&
                    ((jsonVal as Record<string, unknown>).result as Record<string, unknown>)?.records
                )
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

  // Try CSV parse (only for text/csv, application/csv, text/plain)
  if (baseMime === 'text/csv' || baseMime === 'application/csv' || baseMime === 'text/plain') {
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
  }

  return {
    ok: false,
    reasonCode: 'HONEST_UPSTREAM_LIMITATION',
    httpStatus,
    message: 'รูปแบบข้อมูลจากแหล่งข้อมูลไม่รองรับการแปลงอัตโนมัติ กรุณานำเข้าผ่าน CSV หรือ Excel (.xlsx)',
  };
}

export function computeHolidayBatchPreviewDigest(
  batchId: number,
  items: Array<{
    holidayDate?: string;
    holiday_date?: string;
    holidayName?: string;
    holiday_name?: string;
    category?: string;
    scopeType?: string;
    scope_type?: string;
    departmentName?: string | null;
    department_name?: string | null;
    personId?: string | null;
    person_id?: string | null;
    overridePolicy?: string;
    override_policy?: string;
    diffStatus?: string;
    diff_status?: string;
  }>
): string {
  const canonical = items.map((item) => ({
    holidayDate: normalizeHolidayDateYmd(item.holidayDate ?? item.holiday_date ?? ''),
    holidayName: String(item.holidayName ?? item.holiday_name ?? ''),
    category: String(item.category ?? ''),
    scopeType: String(item.scopeType ?? item.scope_type ?? ''),
    departmentName: item.departmentName ?? item.department_name ?? null,
    personId: item.personId ?? item.person_id ?? null,
    overridePolicy: String(item.overridePolicy ?? item.override_policy ?? ''),
    diffStatus: String(item.diffStatus ?? item.diff_status ?? ''),
  }));
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ batchId, items: canonical }), 'utf8')
    .digest('hex');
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
  isManualProtected?: boolean;
  hasShiftConflict: boolean;
  shiftConflictCount: number;
  attendanceConflictCount: number;
  periodClosed: boolean;
  errorMessage: string | null;
  canApprove: boolean;
}

export const CANONICAL_HOLIDAY_JSON_FIELDS = [
  'holiday_date',
  'holiday_name',
  'category',
  'scope_type',
  'department_name',
  'person_id',
  'override_policy',
  'announcement_ref',
  'notes',
] as const;

export function parseHolidayImportRowsFromJson(input: {
  jsonText?: string;
  jsonItems?: unknown[];
}): ParsedHolidayImportRow[] {
  let rawList: unknown[] | null = null;

  if (Array.isArray(input.jsonItems)) {
    rawList = input.jsonItems;
  } else {
    const rawText = String(input.jsonText || '').trim();
    if (!rawText) {
      throw new Error('กรุณาระบุข้อมูล JSON หรืออัปโหลดไฟล์ .json สำหรับนำเข้าวันหยุด');
    }
    if (Buffer.byteLength(rawText, 'utf8') > MAX_SYNC_RESPONSE_BYTES) {
      throw new Error('ขนาดข้อมูล JSON เกินขีดจำกัดสูงสุด 2 MB');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new Error('รูปแบบ JSON ไม่ถูกต้อง กรุณาตรวจสอบวงเล็บ เครื่องหมายคำพูด และโครงสร้าง JSON');
    }

    if (Array.isArray(parsed)) {
      rawList = parsed;
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      if (Array.isArray(obj.holidays)) {
        rawList = obj.holidays;
      } else if (Array.isArray(obj.records)) {
        rawList = obj.records;
      } else if (Array.isArray(obj.items)) {
        rawList = obj.items;
      } else if (
        obj.result &&
        typeof obj.result === 'object' &&
        Array.isArray((obj.result as Record<string, unknown>).records)
      ) {
        rawList = (obj.result as Record<string, unknown>).records as unknown[];
      }
    }
  }

  if (!Array.isArray(rawList)) {
    throw new Error(
      'โครงสร้าง JSON ต้องเป็นอาเรย์ของรายการวันหยุด [...] หรืออ็อบเจกต์ { "holidays": [...] }'
    );
  }
  if (rawList.length === 0) {
    throw new Error('ไม่พบรายการวันหยุดในข้อมูล JSON');
  }
  if (rawList.length > 2000) {
    throw new Error('จำนวนรายการวันหยุดในไฟล์ JSON เกินขีดจำกัด 2,000 รายการต่อครั้ง');
  }

  const rows: ParsedHolidayImportRow[] = [];
  rawList.forEach((rawItem, idx) => {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      rows.push({
        rowNumber: idx + 1,
        holidayDate: '',
        holidayName: '',
        category: 'NATIONAL',
        scopeType: 'ALL',
        departmentName: null,
        personId: null,
        overridePolicy: 'EXEMPT',
        announcementRef: null,
        notes: null,
      });
      return;
    }
    const rec = rawItem as Record<string, unknown>;
    const rawDate = String(rec.holiday_date ?? rec.holidayDate ?? rec.date ?? '').trim();
    const rawName = String(rec.holiday_name ?? rec.holidayName ?? rec.name ?? '').trim();
    const rawCategory = String(rec.category ?? rec.holiday_type ?? rec.type ?? 'NATIONAL').trim();
    const rawScope = String(rec.scope_type ?? rec.scopeType ?? 'ALL')
      .trim()
      .toUpperCase();
    const rawDept = rec.department_name ?? rec.departmentName;
    const rawPerson = rec.person_id ?? rec.personId;
    const rawPolicy = String(rec.override_policy ?? rec.overridePolicy ?? 'EXEMPT')
      .trim()
      .toUpperCase();
    const rawRef = rec.announcement_ref ?? rec.announcementRef;
    const rawNotes = rec.notes ?? rec.note;

    rows.push({
      rowNumber: idx + 1,
      holidayDate: normalizeExcelWorkDate(rawDate),
      holidayName: rawName,
      category: rawCategory || 'NATIONAL',
      scopeType: rawScope || 'ALL',
      departmentName: rawDept !== undefined && rawDept !== null && String(rawDept).trim() ? String(rawDept).trim() : null,
      personId: rawPerson !== undefined && rawPerson !== null && String(rawPerson).trim() ? String(rawPerson).trim() : null,
      overridePolicy: rawPolicy || 'EXEMPT',
      announcementRef: rawRef !== undefined && rawRef !== null && String(rawRef).trim() ? String(rawRef).trim() : null,
      notes: rawNotes !== undefined && rawNotes !== null && String(rawNotes).trim() ? String(rawNotes).trim() : null,
    });
  });

  return rows;
}

export async function evaluateHolidayImportDiff(
  queryRunner: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>,
  parsedRows: ParsedHolidayImportRow[],
  options?: { targetYearCe?: number; detectMissingFromSource?: boolean }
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
    options?.detectMissingFromSource && options?.targetYearCe
      ? `${options.targetYearCe}-01-01`
      : options?.targetYearCe && validDates.length === 0
        ? `${options.targetYearCe}-01-01`
        : validDates.length > 0
          ? [...validDates].sort()[0]
          : '2026-01-01';
  const maxDate =
    options?.detectMissingFromSource && options?.targetYearCe
      ? `${options.targetYearCe}-12-31`
      : options?.targetYearCe && validDates.length === 0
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
        const isManualProtected =
          existingMatch.import_batch_id === null || existingMatch.import_batch_id === undefined;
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
          isManualProtected,
          hasShiftConflict: shiftConflicts > 0,
          shiftConflictCount: shiftConflicts,
          attendanceConflictCount: attConflicts,
          periodClosed: false,
          errorMessage: isManualProtected
            ? `เปลี่ยนแปลงจาก "${existingMatch.holiday_name}" (วันหยุดอนุมัติด้วยตนเอง — ได้รับการป้องกันการเขียนทับอัตโนมัติ)`
            : `เปลี่ยนแปลงจาก "${existingMatch.holiday_name}"`,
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

  if (options?.detectMissingFromSource && options?.targetYearCe) {
    const yearPrefix = `${options.targetYearCe}-`;
    for (const eh of existingHolidays) {
      if (eh.scope_type !== 'ALL') continue;
      if (!eh.holiday_date.startsWith(yearPrefix)) continue;
      const key = `${eh.holiday_date}|ALL||`;
      if (seenKeysInBatch.has(key)) continue;
      const isSyncedOrGovCategory =
        (eh.import_batch_id !== null && eh.import_batch_id !== undefined) ||
        eh.category === 'NATIONAL' ||
        eh.category === 'COMPENSATORY';
      if (!isSyncedOrGovCategory) continue;

      cancelledCount++;
      const isManualProtected = eh.import_batch_id === null || eh.import_batch_id === undefined;
      items.push({
        rowNumber: items.length + 1,
        holidayDate: eh.holiday_date,
        holidayName: eh.holiday_name,
        category: eh.category,
        scopeType: eh.scope_type,
        departmentName: eh.department_name || null,
        personId: eh.person_id || null,
        overridePolicy: eh.override_policy,
        announcementRef: null,
        notes: 'วันหยุดเดิมที่ไม่ปรากฏในแหล่งข้อมูลล่าสุด (คงข้อมูลเดิมไว้)',
        diffStatus: 'CANCELLED',
        existingHolidayId: eh.id,
        existingHolidayName: eh.holiday_name,
        isManualProtected,
        hasShiftConflict: false,
        shiftConflictCount: 0,
        attendanceConflictCount: 0,
        periodClosed: false,
        errorMessage:
          'ไม่พบวันหยุดนี้ในแหล่งข้อมูลล่าสุด — ระบบคงข้อมูลเดิมไว้ให้ HR ตรวจสอบ (ไม่ลบอัตโนมัติ)',
        canApprove: false,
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

          const isClientBlocked =
            fetchRes.reasonCode.startsWith('SSRF') ||
            fetchRes.reasonCode === 'INVALID_URL' ||
            fetchRes.reasonCode === 'INVALID_HOMEPAGE_ENDPOINT' ||
            fetchRes.reasonCode === 'SOURCE_NOT_CONFIGURED';
          res.status(isClientBlocked ? 400 : 422).json({
            error: fetchRes.reasonCode,
            message: fetchRes.message,
            honestLimitation: fetchRes.reasonCode === 'HONEST_UPSTREAM_LIMITATION',
            requestId: req.requestId,
          });
          return;
        }
        parsedRows = fetchRes.rows;
        sourceHash = fetchRes.sourceHash;
      } else if (mode === 'JSON') {
        try {
          parsedRows = parseHolidayImportRowsFromJson({
            jsonText: req.body?.jsonText !== undefined ? String(req.body.jsonText) : undefined,
            jsonItems: Array.isArray(req.body?.jsonItems) ? req.body.jsonItems : undefined,
          });
        } catch (err) {
          res.status(400).json({
            error: 'VALIDATION_ERROR',
            message: (err as Error).message,
            requestId: req.requestId,
          });
          return;
        }
        const hashPayload =
          req.body?.jsonText !== undefined
            ? String(req.body.jsonText)
            : JSON.stringify(req.body?.jsonItems || []);
        sourceHash = crypto.createHash('sha256').update(hashPayload, 'utf8').digest('hex');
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
      const normalizedSourceType =
        mode === 'GOV_WEB_SYNC'
          ? 'GOV_WEB_SYNC'
          : mode === 'XLSX'
            ? 'XLSX'
            : mode === 'JSON'
              ? 'JSON'
              : 'CSV';

      // Persist staging batch + items
      const batchId = await dbTransaction(async (tx: DbTransactionContext) => {
        const ins = await tx.execute(
          `INSERT INTO holiday_import_batches (
            source_type, source_name, source_url, announcement_ref, published_date,
            retrieved_date, target_year_ce, source_hash, status,
            total_items, new_count, changed_count, cancelled_count, duplicate_count, conflict_count, invalid_count,
            created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            normalizedSourceType,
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
            diffResult.summary.cancelledCount,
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

      const previewDigest = computeHolidayBatchPreviewDigest(batchId, diffResult.items);

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'HOLIDAY_IMPORT_PREVIEW_CREATED',
        targetType: 'HOLIDAY_IMPORT_BATCH',
        targetId: String(batchId),
        result: 'SUCCESS',
        detail: {
          batchId,
          sourceType: normalizedSourceType,
          sourceName,
          totalItems: diffResult.summary.total,
          newCount: diffResult.summary.newCount,
          changedCount: diffResult.summary.changedCount,
          duplicateCount: diffResult.summary.duplicateCount,
          manualProtectedCount: diffResult.items.filter((i) => i.isManualProtected).length,
        },
      });

      res.status(201).json({
        status: 'PENDING_APPROVAL',
        batchId,
        sourceType: normalizedSourceType,
        sourceName,
        sourceUrl,
        announcementRef,
        publishedDate,
        retrievedDate,
        sourceHash,
        previewDigest,
        manualProtectedCount: diffResult.items.filter((i) => i.isManualProtected).length,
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

      const selectedItemIds: number[] | null = Array.isArray(req.body?.itemIds)
        ? req.body.itemIds.map((x: unknown) => Number(x)).filter((n: number) => n > 0)
        : null;
      const expectedSourceHash =
        req.body?.expectedSourceHash !== undefined && req.body?.expectedSourceHash !== null
          ? String(req.body.expectedSourceHash).trim()
          : null;
      const expectedPreviewDigest =
        req.body?.previewDigest !== undefined && req.body?.previewDigest !== null
          ? String(req.body.previewDigest).trim()
          : null;
      const allowOverwriteManual = req.body?.allowOverwriteManual === true;

      const applied = await dbTransaction(async (tx: DbTransactionContext) => {
        const batches = await tx.query<{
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
          throw new HolidaySyncHttpError(404, 'BATCH_NOT_FOUND', 'ไม่พบชุดรายการนำเข้าวันหยุด');
        }
        const batch = batches[0];

        if (batch.status === 'REJECTED' || batch.status === 'APPROVED') {
          throw new HolidaySyncHttpError(
            409,
            'BATCH_ALREADY_FINALIZED',
            `ชุดรายการนำเข้านี้ถูกปิดสถานะ (${batch.status}) ไปแล้ว ไม่สามารถอนุมัติซ้ำได้`
          );
        }

        if (expectedSourceHash && batch.source_hash !== expectedSourceHash) {
          throw new HolidaySyncHttpError(
            409,
            'STALE_PREVIEW',
            'ข้อมูลพรีวิวต้นทางมีการเปลี่ยนแปลง กรุณาพรีวิวใหม่อีกครั้งก่อนอนุมัติ'
          );
        }

        const allItems = await tx.query<{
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

        if (expectedPreviewDigest) {
          const actualDigest = computeHolidayBatchPreviewDigest(batchId, allItems);
          if (actualDigest !== expectedPreviewDigest) {
            throw new HolidaySyncHttpError(
              409,
              'STALE_PREVIEW',
              'รายการพรีวิววันหยุดไม่ตรงกับข้อมูลล่าสุดในฐานข้อมูล กรุณาพรีวิวใหม่ก่อนอนุมัติ'
            );
          }
        }

        const requestedItems =
          selectedItemIds && selectedItemIds.length > 0
            ? allItems.filter((item) => selectedItemIds.includes(Number(item.id)))
            : allItems;

        if (
          selectedItemIds &&
          selectedItemIds.length > 0 &&
          requestedItems.some((item) => item.approval_status === 'APPROVED' || item.approval_status === 'REJECTED')
        ) {
          throw new HolidaySyncHttpError(
            409,
            'CONCURRENT_MODIFICATION',
            'บางรายการที่เลือกถูกอนุมัติหรือปฏิเสธไปแล้วโดยคำขออื่น'
          );
        }

        const targetItems = requestedItems.filter((item) => {
          if (item.approval_status !== 'PENDING') return false;
          if (
            item.diff_status === 'INVALID' ||
            item.diff_status === 'DUPLICATE' ||
            item.diff_status === 'CANCELLED'
          ) {
            return false;
          }
          return true;
        });

        if (targetItems.length === 0) {
          throw new HolidaySyncHttpError(
            400,
            'NO_APPROVABLE_ITEMS',
            'ไม่มีรายการวันหยุดที่สามารถอนุมัติได้ในชุดนี้'
          );
        }

        for (const item of targetItems) {
          const ymd = normalizeHolidayDateYmd(item.holiday_date);
          if (!isValidCalendarYmd(ymd)) {
            throw new HolidaySyncHttpError(400, 'INVALID_DATE', `วันที่ ${item.holiday_date} ไม่ถูกต้อง`);
          }
          const lock = await isPeriodClosed(ymd, tx);
          if (lock.closed) {
            throw new HolidaySyncHttpError(
              409,
              'PERIOD_CLOSED',
              `ไม่สามารถอนุมัติวันหยุด ${ymd} ได้เนื่องจากงวดเดือน ${lock.periodYm} ปิดรอบแล้ว`,
              { periodYm: lock.periodYm }
            );
          }
        }

        let appliedCount = 0;
        let skippedManualProtectedCount = 0;
        for (const item of targetItems) {
          const ymd = normalizeHolidayDateYmd(item.holiday_date);
          const refText = item.announcement_ref || batch.announcement_ref;
          const existing = await tx.query<{ id: number; import_batch_id: number | null; holiday_name: string }>(
            `SELECT id, import_batch_id, holiday_name FROM hospital_holidays
             WHERE holiday_date = ? AND scope_type = ?
               AND COALESCE(department_name, '') = COALESCE(?, '')
               AND COALESCE(person_id, '') = COALESCE(?, '')
             LIMIT 1`,
            [ymd, item.scope_type, item.department_name, item.person_id]
          );

          const isManualExisting =
            existing.length > 0 &&
            (existing[0].import_batch_id === null || existing[0].import_batch_id === undefined);

          if (isManualExisting && !allowOverwriteManual) {
            if (selectedItemIds && selectedItemIds.length > 0) {
              throw new HolidaySyncHttpError(
                409,
                'MANUAL_HOLIDAY_PROTECTED',
                `วันหยุดวันที่ ${ymd} ("${existing[0].holiday_name}") เป็นรายการที่บันทึกและอนุมัติด้วยตนเอง ระบบป้องกันการเขียนทับอัตโนมัติ (กรุณายืนยัน allowOverwriteManual หากต้องการแก้ไขทับ)`,
                { holidayDate: ymd, existingHolidayName: existing[0].holiday_name }
              );
            }
            skippedManualProtectedCount++;
            continue;
          }

          const claim = await tx.execute(
            "UPDATE holiday_import_items SET approval_status = 'APPROVED' WHERE id = ? AND batch_id = ? AND approval_status = 'PENDING'",
            [item.id, batchId]
          );
          if (Number(claim.affectedRows || 0) !== 1) {
            throw new HolidaySyncHttpError(
              409,
              'CONCURRENT_MODIFICATION',
              'รายการนำเข้าวันหยุดถูกเปลี่ยนแปลงสถานะพร้อมกันจากคำขออื่น กรุณาโหลดข้อมูลใหม่'
            );
          }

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

          appliedCount++;
        }

        if (appliedCount === 0 && skippedManualProtectedCount > 0) {
          throw new HolidaySyncHttpError(
            409,
            'MANUAL_HOLIDAY_PROTECTED',
            `ข้ามการนำเข้า ${skippedManualProtectedCount} รายการเนื่องจากตรงกับวันหยุดที่บันทึกและอนุมัติด้วยตนเอง (ระบบไม่เขียนทับอัตโนมัติ)`,
            { skippedManualProtectedCount }
          );
        }

        const remainingPending = await tx.query<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM holiday_import_items
           WHERE batch_id = ? AND approval_status = 'PENDING'
             AND diff_status NOT IN ('INVALID', 'DUPLICATE', 'CANCELLED')`,
          [batchId]
        );
        const nextStatus = Number(remainingPending[0]?.cnt || 0) === 0 ? 'APPROVED' : 'PARTIAL_APPROVED';
        const batchUpd = await tx.execute(
          `UPDATE holiday_import_batches
           SET status = ?, approved_by = ?, approved_at = CURRENT_TIMESTAMP
           WHERE id = ? AND status IN ('PENDING_APPROVAL', 'PARTIAL_APPROVED')`,
          [nextStatus, req.user!.username, batchId]
        );
        if (Number(batchUpd.affectedRows || 0) !== 1) {
          throw new HolidaySyncHttpError(
            409,
            'CONCURRENT_MODIFICATION',
            'สถานะชุดรายการนำเข้าวันหยุดถูกเปลี่ยนแปลงพร้อมกันจากคำขออื่น'
          );
        }
        return { appliedCount, skippedManualProtectedCount, batchStatus: nextStatus };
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
          skippedManualProtectedCount: applied.skippedManualProtectedCount,
          allowOverwriteManual,
          batchStatus: applied.batchStatus,
          existingShiftAssignmentsPreserved: true,
          historicalAttendanceAutoRecalculated: false,
        },
      });

      res.json({
        status: applied.batchStatus,
        batchId,
        appliedCount: applied.appliedCount,
        skippedManualProtectedCount: applied.skippedManualProtectedCount,
        historicalAttendanceAutoRecalculated: false,
        message:
          applied.skippedManualProtectedCount > 0
            ? `อนุมัติและนำเข้าวันหยุดเรียบร้อยแล้ว ${applied.appliedCount} รายการ (คงสิทธิ์คุ้มครองวันหยุดอนุมัติด้วยตนเอง ${applied.skippedManualProtectedCount} รายการ และคงเวรเดิมทั้งหมด)`
            : `อนุมัติและนำเข้าวันหยุดเรียบร้อยแล้ว ${applied.appliedCount} รายการ (คงเวรที่จัดไว้แล้วเดิมทั้งหมด และไม่คำนวณเวลาเก่าอัตโนมัติ)`,
        requestId: req.requestId,
      });
    } catch (err) {
      if (err instanceof HolidaySyncHttpError) {
        res.status(err.statusCode).json({
          error: err.code,
          message: err.message,
          ...(err.extra || {}),
          requestId: req.requestId,
        });
        return;
      }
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
      if (!Number.isInteger(batchId) || batchId <= 0) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: 'รหัสชุดนำเข้าไม่ถูกต้อง' });
        return;
      }
      const reason = String(req.body?.reason || 'ปฏิเสธการนำเข้าวันหยุด').trim();

      await dbTransaction(async (tx) => {
        const existing = await tx.query<{ id: number; status: string }>(
          'SELECT id, status FROM holiday_import_batches WHERE id = ? LIMIT 1',
          [batchId]
        );
        if (existing.length === 0) {
          throw new HolidaySyncHttpError(404, 'BATCH_NOT_FOUND', 'ไม่พบชุดรายการนำเข้าวันหยุด');
        }
        const batchUpd = await tx.execute(
          `UPDATE holiday_import_batches
           SET status = 'REJECTED', approved_by = ?, approved_at = CURRENT_TIMESTAMP, rejection_reason = ?
           WHERE id = ? AND status = 'PENDING_APPROVAL'`,
          [req.user!.username, reason, batchId]
        );
        if (Number(batchUpd.affectedRows || 0) !== 1) {
          throw new HolidaySyncHttpError(
            409,
            'BATCH_ALREADY_FINALIZED',
            `ไม่สามารถปฏิเสธชุดรายการนำเข้าที่มีสถานะ ${existing[0].status} แล้วได้`
          );
        }
        await tx.execute(
          "UPDATE holiday_import_items SET approval_status = 'REJECTED' WHERE batch_id = ? AND approval_status = 'PENDING'",
          [batchId]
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
      if (err instanceof HolidaySyncHttpError) {
        res.status(err.statusCode).json({
          error: err.code,
          message: err.message,
          ...(err.extra || {}),
          requestId: req.requestId,
        });
        return;
      }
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
    const previewDigest = computeHolidayBatchPreviewDigest(
      batchId,
      items as Array<Record<string, unknown>>
    );
    res.json({ batch: batches[0], items, previewDigest });
  } catch (err) {
    next(err);
  }
});

holidaySyncRouter.get('/holidays/sync-settings', requireAuth, async (_req, res, next) => {
  try {
    const bkk = getCurrentBangkokDateParts();
    const currentBeYear = Number(bkk.currentYear) + 543;
    const [rows, runs, latestBatches] = await Promise.all([
      dbQuery<Record<string, unknown>>(
        'SELECT * FROM holiday_sync_settings WHERE id = 1 LIMIT 1'
      ),
      dbQuery<Record<string, unknown>>(
        'SELECT * FROM holiday_sync_runs ORDER BY id DESC LIMIT 15'
      ),
      dbQuery<Record<string, unknown>>(
        'SELECT * FROM holiday_import_batches ORDER BY id DESC LIMIT 1'
      ),
    ]);
    const rawSettings = rows[0] || {
      id: 1,
      is_enabled: 0,
      frequency: 'MANUAL',
      official_source_url: null,
      source_name: 'แหล่งข้อมูลวันหยุดราชการ (ยังไม่ได้ตั้งค่า Endpoint)',
      is_running: 0,
      last_run_at: null,
      last_status: 'SOURCE_NOT_CONFIGURED',
      last_message: 'ยังไม่ได้ตั้งค่า Endpoint ข้อมูลวันหยุดราชการ (ซิงค์อัตโนมัติปิดอยู่เป็นค่าเริ่มต้น)',
    };
    const storedUrl = rawSettings.official_source_url
      ? String(rawSettings.official_source_url).trim()
      : '';
    const isUnconfiguredOrBareHomepage = !storedUrl || isBareOfficialHomepageUrl(storedUrl);
    const sanitizedSettings = {
      ...rawSettings,
      official_source_url: isUnconfiguredOrBareHomepage ? null : storedUrl,
      source_status: isUnconfiguredOrBareHomepage ? 'SOURCE_NOT_CONFIGURED' : 'CONFIGURED',
    };

    const latestRun = runs[0] || null;
    const latestBatch = latestBatches[0] || null;
    res.json({
      settings: sanitizedSettings,
      sourceStatus: sanitizedSettings.source_status,
      autoSyncSupported: false,
      allowedDomains: OFFICIAL_HOLIDAY_ALLOWED_DOMAINS,
      kapookDefaultSource: {
        adapter: 'KAPOOK_HOLIDAY_CALENDAR',
        sourceName: KAPOOK_SOURCE_NAME,
        sourceType: KAPOOK_SOURCE_TYPE,
        classification: KAPOOK_SOURCE_CLASSIFICATION,
        allowedHostname: KAPOOK_ALLOWED_HOSTNAME,
        defaultTargetYearCe: Number(bkk.currentYear),
        defaultTargetYearBe: currentBeYear,
        defaultUrl: buildKapookHolidayUrl(currentBeYear),
        urlTemplate: `https://${KAPOOK_ALLOWED_HOSTNAME}/{BE_YEAR}/holiday`,
        disclaimerThai: KAPOOK_DISCLAIMER_THAI,
      },
      latestRunStats: latestRun
        ? {
            id: Number(latestRun.id),
            sourceUrl: latestRun.source_url,
            status: latestRun.status,
            reasonCode: latestRun.reason_code,
            itemsFound: Number(latestRun.items_found || 0),
            batchId: latestRun.batch_id ? Number(latestRun.batch_id) : null,
            createdAt: latestRun.created_at,
            message: latestRun.message,
          }
        : null,
      latestBatchSummary: latestBatch
        ? {
            batchId: Number(latestBatch.id),
            sourceName: latestBatch.source_name,
            sourceUrl: latestBatch.source_url,
            targetYearCe: Number(latestBatch.target_year_ce || bkk.currentYear),
            status: latestBatch.status,
            totalItems: Number(latestBatch.total_items || 0),
            newCount: Number(latestBatch.new_count || 0),
            changedCount: Number(latestBatch.changed_count || 0),
            cancelledCount: Number(latestBatch.cancelled_count || 0),
            duplicateCount: Number(latestBatch.duplicate_count || 0),
            conflictCount: Number(latestBatch.conflict_count || 0),
            invalidCount: Number(latestBatch.invalid_count || 0),
          }
        : null,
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

      if (isEnabled === 1 && !officialSourceUrl) {
        res.status(400).json({
          error: 'SOURCE_NOT_CONFIGURED',
          message:
            'ไม่สามารถเปิดใช้งานซิงค์อัตโนมัติได้เนื่องจากยังไม่ได้ตั้งค่า Endpoint ข้อมูล JSON/CSV ที่ผ่านการตรวจสอบ',
          requestId: req.requestId,
        });
        return;
      }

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
        sourceStatus: officialSourceUrl ? 'CONFIGURED' : 'SOURCE_NOT_CONFIGURED',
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
      const bkk = getCurrentBangkokDateParts();
      const rawYearBe =
        req.body?.targetYearBe !== undefined && req.body?.targetYearBe !== null
          ? Number(req.body.targetYearBe)
          : null;
      const targetYearCe =
        rawYearBe !== null && Number.isInteger(rawYearBe) && rawYearBe > 2400
          ? rawYearBe - 543
          : Number(req.body?.targetYearCe || bkk.currentYear);

      const requestedAdapter = String(req.body?.sourceAdapter || '')
        .trim()
        .toUpperCase();
      const explicitSourceUrl = req.body?.sourceUrl ? String(req.body.sourceUrl).trim() : '';

      let explicitHostIsKapook = false;
      if (explicitSourceUrl) {
        try {
          const parsedExplicit = new URL(explicitSourceUrl);
          explicitHostIsKapook = isKapookRelatedHostname(parsedExplicit.hostname);
        } catch {
          explicitHostIsKapook = false;
        }
      }

      const useKapookAdapter =
        requestedAdapter === 'KAPOOK_HOLIDAY_CALENDAR' ||
        (requestedAdapter !== 'CUSTOM_OFFICIAL_URL' &&
          explicitSourceUrl !== '' &&
          (isKapookHolidayUrl(explicitSourceUrl) || explicitHostIsKapook));

      const settingsRows = await dbQuery<{
        id: number;
        is_enabled: number;
        official_source_url: string | null;
        source_name: string;
        is_running: number;
      }>('SELECT * FROM holiday_sync_settings WHERE id = 1 LIMIT 1');

      if (settingsRows.length === 0) {
        await dbExecute(
          `INSERT INTO holiday_sync_settings (id, is_enabled, frequency, official_source_url, source_name, is_running)
           VALUES (1, 0, 'MANUAL', NULL, 'แหล่งข้อมูลวันหยุดราชการ (ยังไม่ได้ตั้งค่า Endpoint)', 0)`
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

      if (useKapookAdapter) {
        const kapookName = String(req.body?.sourceName || KAPOOK_SOURCE_NAME).trim() || KAPOOK_SOURCE_NAME;
        const kapookFetchRes = await fetchKapookHolidaySource({
          targetYearCe,
          sourceUrl: explicitSourceUrl || undefined,
        });

        if (!kapookFetchRes.ok) {
          await dbExecute(
            `INSERT INTO holiday_sync_runs (
              trigger_mode, source_url, status, reason_code, http_status, message, items_found, triggered_by, created_at
            ) VALUES ('MANUAL', ?, 'UNAVAILABLE', ?, ?, ?, 0, ?, ?)`,
            [
              kapookFetchRes.sourceUrl,
              kapookFetchRes.reasonCode,
              kapookFetchRes.httpStatus,
              kapookFetchRes.message.slice(0, 480),
              req.user!.username,
              bkk.nowDateTimeBkk,
            ]
          );
          await dbExecute(
            `UPDATE holiday_sync_settings
             SET last_run_at = ?, last_status = ?, last_message = ?
             WHERE id = 1`,
            [bkk.nowDateTimeBkk, kapookFetchRes.reasonCode, kapookFetchRes.message.slice(0, 480)]
          );
          await writeAuditLog({
            requestId: req.requestId,
            actorUsername: req.user!.username,
            actorRole: req.user!.role,
            ipAddress: req.ip || '127.0.0.1',
            action: 'HOLIDAY_SYNC_FETCH_FAILED',
            targetType: 'HOLIDAY_SYNC_SETTINGS',
            targetId: '1',
            result: 'FAILURE',
            detail: {
              sourceAdapter: 'KAPOOK_HOLIDAY_CALENDAR',
              sourceClassification: KAPOOK_SOURCE_CLASSIFICATION,
              sourceUrl: kapookFetchRes.sourceUrl,
              reasonCode: kapookFetchRes.reasonCode,
              detailCode: kapookFetchRes.detailCode || null,
              httpStatus: kapookFetchRes.httpStatus,
            },
          });

          const isClientBlocked =
            kapookFetchRes.reasonCode === 'SOURCE_NOT_ALLOWED' ||
            kapookFetchRes.reasonCode.startsWith('SSRF') ||
            kapookFetchRes.reasonCode === 'INVALID_URL';
          res.status(isClientBlocked ? 400 : 422).json({
            error: kapookFetchRes.reasonCode,
            detailCode: kapookFetchRes.detailCode || null,
            sourceAdapter: 'KAPOOK_HOLIDAY_CALENDAR',
            sourceClassification: KAPOOK_SOURCE_CLASSIFICATION,
            sourceUrl: kapookFetchRes.sourceUrl,
            message: kapookFetchRes.message,
            requestId: req.requestId,
          });
          return;
        }

        const diffResult = await evaluateHolidayImportDiff(dbQuery, kapookFetchRes.rows, {
          targetYearCe: kapookFetchRes.targetYearCe,
          detectMissingFromSource: true,
        });
        const retrievedDate = bkk.todayYmd;
        const announcementRef = `อ้างอิง ${KAPOOK_SOURCE_NAME} (${KAPOOK_SOURCE_CLASSIFICATION}) พ.ศ. ${kapookFetchRes.targetYearBe}`;

        const batchId = await dbTransaction(async (tx: DbTransactionContext) => {
          const ins = await tx.execute(
            `INSERT INTO holiday_import_batches (
              source_type, source_name, source_url, announcement_ref, retrieved_date, target_year_ce,
              source_hash, status, total_items, new_count, changed_count, cancelled_count,
              duplicate_count, conflict_count, invalid_count, created_by
            ) VALUES ('GOV_WEB_SYNC', ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              kapookName,
              kapookFetchRes.sourceUrl,
              announcementRef,
              retrievedDate,
              kapookFetchRes.targetYearCe,
              kapookFetchRes.sourceHash,
              diffResult.summary.total,
              diffResult.summary.newCount,
              diffResult.summary.changedCount,
              diffResult.summary.cancelledCount,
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

        const statusMsg = `ดึงวันหยุดราชการจาก Kapook ปี พ.ศ. ${kapookFetchRes.targetYearBe} สำเร็จ ${kapookFetchRes.govHolidaysCount} วัน (คัดกรองวันหยุดธนาคารออก ${kapookFetchRes.bankOnlyExcludedCount} วัน · รอ HR อนุมัติก่อนนำเข้าจริง)`;
        await dbExecute(
          `INSERT INTO holiday_sync_runs (
            trigger_mode, source_url, status, reason_code, http_status, message,
            items_found, batch_id, triggered_by, created_at
          ) VALUES ('MANUAL', ?, 'STAGED_PENDING_APPROVAL', 'OK', ?, ?, ?, ?, ?, ?)`,
          [
            kapookFetchRes.sourceUrl,
            kapookFetchRes.httpStatus,
            statusMsg.slice(0, 480),
            kapookFetchRes.govHolidaysCount,
            batchId,
            req.user!.username,
            bkk.nowDateTimeBkk,
          ]
        );
        await dbExecute(
          `UPDATE holiday_sync_settings
           SET last_run_at = ?, last_status = 'STAGED_PENDING_APPROVAL', last_message = ?
           WHERE id = 1`,
          [bkk.nowDateTimeBkk, statusMsg.slice(0, 480)]
        );
        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'HOLIDAY_SYNC_FETCH_PREVIEW',
          targetType: 'HOLIDAY_IMPORT_BATCH',
          targetId: String(batchId),
          result: 'SUCCESS',
          detail: {
            batchId,
            sourceAdapter: 'KAPOOK_HOLIDAY_CALENDAR',
            sourceClassification: KAPOOK_SOURCE_CLASSIFICATION,
            sourceUrl: kapookFetchRes.sourceUrl,
            targetYearCe: kapookFetchRes.targetYearCe,
            targetYearBe: kapookFetchRes.targetYearBe,
            itemsFound: kapookFetchRes.govHolidaysCount,
            excludedBankOnlyCount: kapookFetchRes.bankOnlyExcludedCount,
            summary: diffResult.summary,
          },
        });

        res.json({
          status: 'STAGED_PENDING_APPROVAL',
          sourceAdapter: 'KAPOOK_HOLIDAY_CALENDAR',
          sourceName: kapookName,
          sourceType: KAPOOK_SOURCE_TYPE,
          sourceClassification: KAPOOK_SOURCE_CLASSIFICATION,
          sourceUrl: kapookFetchRes.sourceUrl,
          targetYearCe: kapookFetchRes.targetYearCe,
          targetYearBe: kapookFetchRes.targetYearBe,
          batchId,
          itemsFound: kapookFetchRes.govHolidaysCount,
          excludedBankOnlyCount: kapookFetchRes.bankOnlyExcludedCount,
          summary: diffResult.summary,
          duplicateCheck: {
            newCount: diffResult.summary.newCount,
            changedCount: diffResult.summary.changedCount,
            duplicateCount: diffResult.summary.duplicateCount,
            conflictCount: diffResult.summary.conflictCount,
            cancelledCount: diffResult.summary.cancelledCount,
            invalidCount: diffResult.summary.invalidCount,
          },
          disclaimerThai: KAPOOK_DISCLAIMER_THAI,
          message: statusMsg,
          requestId: req.requestId,
        });
        return;
      }

      const savedSourceUrl = settingsRows[0]?.official_source_url
        ? String(settingsRows[0].official_source_url).trim()
        : '';
      const sourceUrl =
        explicitSourceUrl ||
        (savedSourceUrl && !isBareOfficialHomepageUrl(savedSourceUrl) ? savedSourceUrl : '');
      const sourceName = String(
        req.body?.sourceName || settingsRows[0]?.source_name || 'แหล่งข้อมูลราชการ (HTTPS)'
      ).trim();

      if (!sourceUrl) {
        const msg = 'ยังไม่ได้ตั้งค่า Endpoint ข้อมูลวันหยุดราชการ (HTTPS JSON/CSV) — กรุณาระบุ URL ไฟล์ข้อมูลหรือนำเข้าผ่าน CSV/XLSX';
        await dbExecute(
          `INSERT INTO holiday_sync_runs (
            trigger_mode, source_url, status, reason_code, message, items_found, triggered_by, created_at
          ) VALUES ('MANUAL', '', 'UNAVAILABLE', 'SOURCE_NOT_CONFIGURED', ?, 0, ?, ?)`,
          [msg, req.user!.username, bkk.nowDateTimeBkk]
        );
        res.status(400).json({
          error: 'SOURCE_NOT_CONFIGURED',
          message: msg,
          requestId: req.requestId,
        });
        return;
      }

      if (isBareOfficialHomepageUrl(sourceUrl)) {
        const msg =
          'URL ที่ระบุเป็นเพียงหน้าแรกของเว็บไซต์ราชการ ไม่ใช่ Endpoint ข้อมูล JSON/CSV — กรุณาระบุ URL ไฟล์ข้อมูลโดยตรง หรือนำเข้าผ่าน CSV / Excel (.xlsx)';
        await dbExecute(
          `INSERT INTO holiday_sync_runs (
            trigger_mode, source_url, status, reason_code, message, items_found, triggered_by, created_at
          ) VALUES ('MANUAL', ?, 'UNAVAILABLE', 'INVALID_HOMEPAGE_ENDPOINT', ?, 0, ?, ?)`,
          [sourceUrl, msg, req.user!.username, bkk.nowDateTimeBkk]
        );
        res.status(400).json({
          error: 'INVALID_HOMEPAGE_ENDPOINT',
          message: msg,
          requestId: req.requestId,
        });
        return;
      }

      const fetchRes = await fetchOfficialHolidaySource({ sourceUrl, targetYearCe });
      if (!fetchRes.ok) {
        await dbExecute(
          `INSERT INTO holiday_sync_runs (
            trigger_mode, source_url, status, reason_code, http_status, message, items_found, triggered_by, created_at
          ) VALUES ('MANUAL', ?, 'UNAVAILABLE', ?, ?, ?, 0, ?, ?)`,
          [
            sourceUrl,
            fetchRes.reasonCode,
            fetchRes.httpStatus,
            fetchRes.message,
            req.user!.username,
            bkk.nowDateTimeBkk,
          ]
        );
        await dbExecute(
          `UPDATE holiday_sync_settings
           SET last_run_at = ?, last_status = 'UNAVAILABLE', last_message = ?
           WHERE id = 1`,
          [bkk.nowDateTimeBkk, fetchRes.message.slice(0, 480)]
        );
        const isClientBlocked =
          fetchRes.reasonCode.startsWith('SSRF') ||
          fetchRes.reasonCode === 'INVALID_URL' ||
          fetchRes.reasonCode === 'INVALID_HOMEPAGE_ENDPOINT' ||
          fetchRes.reasonCode === 'SOURCE_NOT_CONFIGURED';
        res.status(isClientBlocked ? 400 : 422).json({
          error: fetchRes.reasonCode,
          message: fetchRes.message,
          honestLimitation: fetchRes.reasonCode === 'HONEST_UPSTREAM_LIMITATION',
          requestId: req.requestId,
        });
        return;
      }

      const diffResult = await evaluateHolidayImportDiff(dbQuery, fetchRes.rows, { targetYearCe });
      const retrievedDate = bkk.todayYmd;

      const batchId = await dbTransaction(async (tx: DbTransactionContext) => {
        const ins = await tx.execute(
          `INSERT INTO holiday_import_batches (
            source_type, source_name, source_url, retrieved_date, target_year_ce,
            source_hash, status, total_items, new_count, changed_count, cancelled_count,
            duplicate_count, conflict_count, invalid_count, created_by
          ) VALUES ('GOV_WEB_SYNC', ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            sourceName,
            sourceUrl,
            retrievedDate,
            targetYearCe,
            fetchRes.sourceHash,
            diffResult.summary.total,
            diffResult.summary.newCount,
            diffResult.summary.changedCount,
            diffResult.summary.cancelledCount,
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
          items_found, batch_id, triggered_by, created_at
        ) VALUES ('MANUAL', ?, 'STAGED_PENDING_APPROVAL', 'OK', ?, 'ดึงรายการวันหยุดสำเร็จ (รอ HR ตรวจสอบและอนุมัติ)', ?, ?, ?, ?)`,
        [
          sourceUrl,
          fetchRes.httpStatus,
          diffResult.summary.total,
          batchId,
          req.user!.username,
          bkk.nowDateTimeBkk,
        ]
      );
      await dbExecute(
        `UPDATE holiday_sync_settings
         SET last_run_at = ?, last_status = 'STAGED_PENDING_APPROVAL',
             last_message = 'ดึงข้อมูลสำเร็จ — รอ HR อนุมัติก่อนนำเข้าจริง'
         WHERE id = 1`,
        [bkk.nowDateTimeBkk]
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
