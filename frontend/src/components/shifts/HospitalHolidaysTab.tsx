import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarDays,
  List,
  Plus,
  Download,
  RefreshCw,
  Pencil,
  Trash2,
  Eye,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Lock,
  Upload,
  FileSpreadsheet,
  Globe,
  History,
  ShieldCheck,
  Check,
  XCircle,
  Info,
} from 'lucide-react';
import {
  apiRequest,
  ApiClientError,
  downloadHolidaysCsv,
  downloadHolidaysXlsx,
  downloadHolidayImportTemplateXlsx,
} from '../../services/api.ts';
import {
  SectionHeader,
  StatusBadge,
  SharedModal,
  ConfirmDialog,
  TableEmptyState,
  TableLoadingSkeleton,
  RequiredMark,
} from '../common/SharedComponents.tsx';
import { useToast } from '../common/ToastContext.tsx';
import { ErrorBanner } from '../StatusText.tsx';
import { formatThaiDate, formatThaiDateTime, getCurrentBangkokDateParts, THAI_MONTHS } from '../../utils/thaiFormat.ts';
import { invalidateHolidayCalendarCache } from '../../hooks/useHolidayCalendar.ts';

const THAI_WEEKDAYS_SHORT = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];

const CATEGORY_LABELS: Record<string, string> = {
  NATIONAL: 'วันหยุดราชการ / นักขัตฤกษ์',
  COMPENSATORY: 'วันหยุดชดเชย',
  SPECIAL: 'วันหยุดพิเศษ / ประกาศโรงพยาบาล',
  WEEKLY: 'วันหยุดประจำสัปดาห์',
  HOSPITAL_ANNOUNCED: 'วันหยุดประกาศโรงพยาบาล',
  SUBSTITUTE: 'วันหยุดชดเชย',
  SPECIAL_POLICY: 'นโยบายพิเศษ',
};

const FORM_CATEGORIES: Array<{ value: string; label: string }> = [
  { value: 'NATIONAL', label: 'วันหยุดราชการ / นักขัตฤกษ์ (NATIONAL)' },
  { value: 'COMPENSATORY', label: 'วันหยุดชดเชย (COMPENSATORY)' },
  { value: 'SPECIAL', label: 'วันหยุดพิเศษ / ประกาศโรงพยาบาล (SPECIAL)' },
  { value: 'WEEKLY', label: 'วันหยุดประจำสัปดาห์ (WEEKLY)' },
];

const SCOPE_LABELS: Record<string, string> = {
  ALL: 'ทั้งโรงพยาบาล',
  DEPARTMENT: 'เฉพาะหน่วยงาน',
  PERSON: 'เฉพาะบุคลากร',
};

const POLICY_LABELS: Record<string, string> = {
  EXEMPT: 'ยกเว้นเวรอัตโนมัติ (หยุด)',
  WORK_WITH_OT: 'ปฏิบัติงานปกติ / คิดค่าล่วงเวลา',
  MANDATORY_SHIFT: 'ต้องปฏิบัติงานตามตารางเวร',
};

type HolidaySubTab = 'CALENDAR' | 'IMPORT_DIFF' | 'SYNC_HISTORY';

interface NormalizedDiffItem {
  id: number;
  rowNumber: number | null;
  holidayDate: string;
  holidayName: string;
  category: string;
  scopeType: string;
  departmentName: string | null;
  personId: string | null;
  overridePolicy: string;
  announcementRef: string | null;
  notes: string | null;
  diffStatus: string;
  existingHolidayId: number | null;
  hasShiftConflict: boolean;
  shiftConflictCount: number;
  attendanceConflictCount: number;
  periodClosed: boolean;
  errorMessage: string | null;
  approvalStatus: string;
  canApprove: boolean;
  isManualProtected?: boolean;
}

function normalizeBatchItem(raw: any, index: number): NormalizedDiffItem {
  const diffStatus = String(raw.diffStatus || raw.diff_status || 'NEW').toUpperCase();
  const approvalStatus = String(raw.approvalStatus || raw.approval_status || 'PENDING').toUpperCase();
  const errorMessage = raw.errorMessage ?? raw.conflict_detail ?? null;
  const periodClosed =
    raw.periodClosed !== undefined
      ? Boolean(raw.periodClosed)
      : String(errorMessage || '').includes('ปิดรอบบัญชีแล้ว');
  const computedCanApprove =
    raw.canApprove !== undefined
      ? Boolean(raw.canApprove)
      : approvalStatus !== 'APPROVED' &&
        approvalStatus !== 'REJECTED' &&
        diffStatus !== 'INVALID' &&
        diffStatus !== 'DUPLICATE' &&
        diffStatus !== 'CANCELLED' &&
        !periodClosed;

  return {
    id: Number(raw.id),
    rowNumber: raw.rowNumber !== undefined ? Number(raw.rowNumber) : index + 1,
    holidayDate: String(raw.holidayDate || raw.holiday_date || '').slice(0, 10),
    holidayName: String(raw.holidayName || raw.holiday_name || ''),
    category: String(raw.category || 'NATIONAL'),
    scopeType: String(raw.scopeType || raw.scope_type || 'ALL'),
    departmentName: raw.departmentName ?? raw.department_name ?? null,
    personId: raw.personId ?? raw.person_id ?? null,
    overridePolicy: String(raw.overridePolicy || raw.override_policy || 'EXEMPT'),
    announcementRef: raw.announcementRef ?? raw.announcement_ref ?? null,
    notes: raw.notes ?? null,
    diffStatus,
    existingHolidayId:
      raw.existingHolidayId !== undefined
        ? raw.existingHolidayId
        : raw.existing_holiday_id ?? null,
    hasShiftConflict: Boolean(raw.hasShiftConflict ?? raw.has_shift_conflict),
    shiftConflictCount: Number(raw.shiftConflictCount ?? 0),
    attendanceConflictCount: Number(raw.attendanceConflictCount ?? 0),
    periodClosed,
    errorMessage,
    approvalStatus,
    canApprove: computedCanApprove,
    isManualProtected: Boolean(raw.isManualProtected ?? raw.is_manual_protected ?? false),
  };
}

function diffStatusBadgeProps(status: string): {
  tone: 'success' | 'info' | 'warning' | 'danger' | 'neutral';
  label: string;
} {
  switch (status) {
    case 'NEW':
      return { tone: 'success', label: 'รายการใหม่ (NEW)' };
    case 'CHANGED':
      return { tone: 'info', label: 'เปลี่ยนแปลง (CHANGED)' };
    case 'CANCELLED':
      return { tone: 'warning', label: 'หายไปจากต้นทาง (CANCELLED)' };
    case 'CONFLICT':
      return { tone: 'warning', label: 'มีเวร/ปิดงวด (CONFLICT)' };
    case 'DUPLICATE':
      return { tone: 'neutral', label: 'ซ้ำเดิม (DUPLICATE)' };
    case 'INVALID':
      return { tone: 'danger', label: 'ไม่ถูกต้อง (INVALID)' };
    default:
      return { tone: 'neutral', label: status };
  }
}

function batchStatusBadgeProps(status: string): {
  tone: 'success' | 'info' | 'warning' | 'danger' | 'neutral';
  label: string;
} {
  switch (status) {
    case 'APPROVED':
      return { tone: 'success', label: 'อนุมัติครบถ้วน' };
    case 'PARTIAL_APPROVED':
      return { tone: 'info', label: 'อนุมัติบางส่วน' };
    case 'PENDING_APPROVAL':
      return { tone: 'warning', label: 'รอ HR อนุมัติ' };
    case 'REJECTED':
      return { tone: 'danger', label: 'ปฏิเสธทั้งชุด' };
    default:
      return { tone: 'neutral', label: status };
  }
}

export const KAPOOK_HOLIDAY_SOURCE_NAME = 'Kapook Holiday Calendar';
export const KAPOOK_HOLIDAY_CLASSIFICATION = 'THIRD_PARTY_REFERENCE';

export function buildKapookHolidayUrlForYearCe(yearCe: number | string): string {
  const numericCe = Math.trunc(Number(yearCe));
  const beYear = Number.isInteger(numericCe) && numericCe > 2000 ? numericCe + 543 : 2569;
  return `https://calendar.kapook.com/${beYear}/holiday`;
}

export interface HolidaySourceUrlDiagnostic {
  ready: boolean;
  code: string;
  badgeLabel: string;
  tone: 'success' | 'warning' | 'danger';
  title: string;
  message: string;
  remediation: string;
  isUnconfigured: boolean;
  isClientSecurityBlock: boolean;
}

export function diagnoseHolidaySourceUrl(
  rawUrl: string,
  allowedDomains: string[] = ['soc.go.th', 'thaigov.go.th', 'ratchakitcha.soc.go.th', 'data.go.th']
): HolidaySourceUrlDiagnostic {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return {
      ready: false,
      code: 'SOURCE_NOT_CONFIGURED',
      badgeLabel: 'ยังไม่ได้ตั้งค่า Endpoint',
      tone: 'warning',
      title: 'ยังไม่ได้ตั้งค่า URL แหล่งข้อมูลวันหยุดราชการ (SOURCE_NOT_CONFIGURED)',
      message:
        'ระบบยังไม่มี URL ไฟล์ JSON หรือ CSV จากโดเมนราชการ จึงยังไม่ได้ดึงข้อมูลอัตโนมัติ (ปลอดภัยตามค่าเริ่มต้น)',
      remediation:
        'กรอก URL ไฟล์ JSON/CSV แบบ HTTPS จากโดเมนที่อนุญาตด้านล่าง แล้วกด "ซิงค์และสร้างชุดตรวจสอบตอนนี้" เพื่อตรวจ Diff ก่อนอนุมัติ หรือใช้วิธีนำเข้าผ่านไฟล์ Excel (.xlsx) / CSV',
      isUnconfigured: true,
      isClientSecurityBlock: false,
    };
  }

  if (/[\x00-\x1f\x7f\s]/.test(trimmed)) {
    return {
      ready: false,
      code: 'INVALID_URL',
      badgeLabel: 'รูปแบบ URL ไม่ถูกต้อง',
      tone: 'danger',
      title: 'รูปแบบ URL ไม่ถูกต้อง',
      message: 'URL มีช่องว่างหรืออักขระควบคุมที่ไม่อนุญาต',
      remediation: 'ตรวจสอบ URL ไม่ให้มีช่องว่าง และต้องขึ้นต้นด้วย https://',
      isUnconfigured: false,
      isClientSecurityBlock: true,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ready: false,
      code: 'INVALID_URL',
      badgeLabel: 'รูปแบบ URL ไม่ถูกต้อง',
      tone: 'danger',
      title: 'รูปแบบ URL ไม่ถูกต้อง (INVALID_URL)',
      message: 'ไม่สามารถอ่านค่า URL นี้ได้ กรุณาระบุ URL ให้ครบถ้วน เช่น https://data.go.th/dataset/.../holidays.json',
      remediation: 'ตรวจสอบให้ URL ขึ้นต้นด้วย https:// และชี้ไปยังไฟล์ข้อมูล JSON หรือ CSV โดยตรง',
      isUnconfigured: false,
      isClientSecurityBlock: true,
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      ready: false,
      code: 'SSRF_HTTPS_REQUIRED',
      badgeLabel: 'ต้องใช้ HTTPS เท่านั้น',
      tone: 'danger',
      title: 'ปฏิเสธการเชื่อมต่อแบบไม่เข้ารหัส (SSRF_HTTPS_REQUIRED)',
      message: 'อนุญาตเฉพาะ URL แบบ https:// เท่านั้น ไม่อนุญาต http:// หรือโปรโตคอลอื่น',
      remediation: 'เปลี่ยนโปรโตคอลเป็น https:// จากโดเมนราชการที่อนุญาต',
      isUnconfigured: false,
      isClientSecurityBlock: true,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ready: false,
      code: 'SSRF_CREDENTIALS_FORBIDDEN',
      badgeLabel: 'ห้ามฝังรหัสผ่านใน URL',
      tone: 'danger',
      title: 'ไม่อนุญาตให้ฝัง Username/Password ใน URL (SSRF_CREDENTIALS_FORBIDDEN)',
      message: 'URL แหล่งข้อมูลสาธารณะต้องไม่มีข้อมูลรับรองตัวตนฝังอยู่',
      remediation: 'ลบส่วน user:pass@ ออกจาก URL แล้วลองอีกครั้ง',
      isUnconfigured: false,
      isClientSecurityBlock: true,
    };
  }

  if (parsed.port && parsed.port !== '443') {
    return {
      ready: false,
      code: 'SSRF_PORT_FORBIDDEN',
      badgeLabel: 'พอร์ตไม่ถูกต้อง',
      tone: 'danger',
      title: 'อนุญาตเฉพาะพอร์ต HTTPS มาตรฐาน 443 (SSRF_PORT_FORBIDDEN)',
      message: `ตรวจพบการระบุพอร์ต :${parsed.port} ซึ่งถูกบล็อกตามนโยบายป้องกัน SSRF`,
      remediation: 'ลบหมายเลขพอร์ตที่ไม่ใช่ 443 ออกจาก URL',
      isUnconfigured: false,
      isClientSecurityBlock: true,
    };
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  const isIpv4Literal = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const isIpv6Literal = host.includes(':');
  if (!host || isIpv4Literal || isIpv6Literal) {
    return {
      ready: false,
      code: 'SSRF_IP_FORBIDDEN',
      badgeLabel: 'ห้ามใช้ IP Address',
      tone: 'danger',
      title: 'ไม่อนุญาตให้ใช้ IP Address โดยตรง (SSRF_IP_FORBIDDEN)',
      message: `ตรวจพบโฮสต์ "${host || parsed.hostname}" ซึ่งเป็น IP Address — ถูกบล็อกตามนโยบายป้องกัน SSRF`,
      remediation: `เปลี่ยนมาใช้ชื่อโดเมนราชการที่อนุญาต (${allowedDomains.join(', ')})`,
      isUnconfigured: false,
      isClientSecurityBlock: true,
    };
  }

  const allowMatch = allowedDomains.some((dom) => {
    const d = dom.toLowerCase();
    return host === d || host.endsWith(`.${d}`);
  });
  if (!allowMatch) {
    return {
      ready: false,
      code: 'SSRF_DOMAIN_NOT_ALLOWED',
      badgeLabel: 'โดเมนไม่อยู่ใน Allowlist',
      tone: 'danger',
      title: 'โดเมนไม่อยู่ในรายการที่อนุญาต (SSRF_DOMAIN_NOT_ALLOWED)',
      message: `โดเมน "${host}" ไม่อยู่ใน Allowlist ภาครัฐ (${allowedDomains.join(', ')})`,
      remediation: 'ใช้เฉพาะ URL ภายใต้โดเมนราชการที่อนุญาต หรือดาวน์โหลดไฟล์แล้วนำเข้าผ่านแท็บ Excel / CSV',
      isUnconfigured: false,
      isClientSecurityBlock: true,
    };
  }

  if ((parsed.pathname === '' || parsed.pathname === '/') && !parsed.search) {
    return {
      ready: false,
      code: 'INVALID_HOMEPAGE_ENDPOINT',
      badgeLabel: 'เป็น URL หน้าแรกเว็บไซต์',
      tone: 'warning',
      title: 'URL นี้เป็นเพียงหน้าแรกของเว็บไซต์ (INVALID_HOMEPAGE_ENDPOINT)',
      message: 'หน้าแรกของเว็บไซต์ราชการส่งกลับเป็นหน้าเว็บ HTML ไม่ใช่ข้อมูลวันหยุดแบบ JSON/CSV',
      remediation:
        'ระบุ URL พาธของไฟล์ JSON หรือ CSV โดยตรง (เช่น .../holidays-2026.json) หรือนำเข้าผ่านไฟล์ Excel / CSV',
      isUnconfigured: false,
      isClientSecurityBlock: true,
    };
  }

  return {
    ready: true,
    code: 'READY',
    badgeLabel: 'URL ผ่านเกณฑ์ Allowlist',
    tone: 'success',
    title: 'พร้อมตรวจสอบจากแหล่งข้อมูลราชการ (HTTPS Allowlist Verified)',
    message: `URL ตรงตามเงื่อนไข HTTPS + Allowlist (${host}) — ระบบจะดึงข้อมูลมาแสดง Diff เพื่อรอ HR อนุมัติก่อนบันทึกจริง`,
    remediation: 'กดปุ่ม "ซิงค์และสร้างชุดตรวจสอบตอนนี้" เพื่อตรวจสอบรายการวันหยุดและผลกระทบต่อตารางเวร',
    isUnconfigured: false,
    isClientSecurityBlock: false,
  };
}

export interface HospitalHolidaysTabProps {
  canEdit: boolean;
  isAdmin?: boolean;
  departments: string[];
  personnel: Array<{ person_id: string; full_name: string; department_name?: string }>;
  onHolidaysChanged?: () => void;
}

export function HospitalHolidaysTab({
  canEdit,
  isAdmin = false,
  departments,
  personnel,
  onHolidaysChanged,
}: HospitalHolidaysTabProps) {
  const initialBkk = useMemo(() => getCurrentBangkokDateParts(), []);
  const toast = useToast();

  const [subTab, setSubTab] = useState<HolidaySubTab>('CALENDAR');

  const [yearFilter, setYearFilter] = useState(initialBkk.currentYear);
  const [categoryFilter, setCategoryFilter] = useState('');
  const [scopeFilter, setScopeFilter] = useState('');
  const [displayMode, setDisplayMode] = useState<'table' | 'calendar'>('table');
  const [calendarMonth, setCalendarMonth] = useState(initialBkk.currentYearMonth);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [holidays, setHolidays] = useState<any[]>([]);

  // Create / Edit Modal
  const [formModalOpen, setFormModalOpen] = useState(false);
  const [editingHoliday, setEditingHoliday] = useState<any | null>(null);
  const [holidayDate, setHolidayDate] = useState(initialBkk.todayYmd);
  const [holidayName, setHolidayName] = useState('');
  const [category, setCategory] = useState('NATIONAL');
  const [scopeType, setScopeType] = useState<'ALL' | 'DEPARTMENT' | 'PERSON'>('ALL');
  const [departmentName, setDepartmentName] = useState('');
  const [personId, setPersonId] = useState('');
  const [overridePolicy, setOverridePolicy] = useState<'EXEMPT' | 'WORK_WITH_OT' | 'MANDATORY_SHIFT'>('EXEMPT');
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Deactivate confirm
  const [deactivateTarget, setDeactivateTarget] = useState<any | null>(null);
  const [deactivating, setDeactivating] = useState(false);

  // Impact Preview & Reprocess Modal
  const [impactTarget, setImpactTarget] = useState<any | null>(null);
  const [impactLoading, setImpactLoading] = useState(false);
  const [impactData, setImpactData] = useState<any | null>(null);
  const [impactError, setImpactError] = useState<string | null>(null);
  const [reprocessing, setReprocessing] = useState(false);

  // Import Diff & Batch Approval State
  const [importMode, setImportMode] = useState<'XLSX' | 'CSV' | 'JSON'>('XLSX');
  const [importTargetYearCe, setImportTargetYearCe] = useState(initialBkk.currentYear);
  const [importSourceName, setImportSourceName] = useState('ประกาศสำนักนายกรัฐมนตรี / มติ ครม.');
  const [importAnnouncementRef, setImportAnnouncementRef] = useState('');
  const [importPublishedDate, setImportPublishedDate] = useState('');
  const [importFileName, setImportFileName] = useState('');
  const [importFileBase64, setImportFileBase64] = useState('');
  const [importCsvText, setImportCsvText] = useState('');
  const [importJsonText, setImportJsonText] = useState('');
  const [allowOverwriteManual, setAllowOverwriteManual] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const [activeBatch, setActiveBatch] = useState<{
    batchId: number;
    status: string;
    sourceName: string;
    sourceUrl?: string | null;
    announcementRef?: string | null;
    publishedDate?: string | null;
    retrievedDate?: string | null;
    summary: {
      total: number;
      newCount: number;
      changedCount: number;
      cancelledCount: number;
      duplicateCount: number;
      conflictCount: number;
      invalidCount: number;
    };
    previewDigest?: string;
    items: NormalizedDiffItem[];
  } | null>(null);
  const [selectedBatchItemIds, setSelectedBatchItemIds] = useState<number[]>([]);
  const [approvingBatch, setApprovingBatch] = useState(false);
  const [rejectModalOpen, setRejectModalOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectingBatch, setRejectingBatch] = useState(false);

  // Official Gov & Kapook Sync Settings & Audit History State
  const [syncLoading, setSyncLoading] = useState(false);
  const [syncSourceAdapter, setSyncSourceAdapter] = useState<
    'KAPOOK_HOLIDAY_CALENDAR' | 'CUSTOM_OFFICIAL_URL'
  >('KAPOOK_HOLIDAY_CALENDAR');
  const [kapookDefaultMeta, setKapookDefaultMeta] = useState<{
    sourceName: string;
    sourceType: string;
    classification: string;
    allowedHostname: string;
    disclaimerThai: string;
  }>({
    sourceName: KAPOOK_HOLIDAY_SOURCE_NAME,
    sourceType: 'HTML',
    classification: KAPOOK_HOLIDAY_CLASSIFICATION,
    allowedHostname: 'calendar.kapook.com',
    disclaimerThai:
      'ข้อมูลนี้ดึงจากแหล่งอ้างอิงภายนอก (Kapook Holiday Calendar · Third-Party Reference) ไม่ใช่ประกาศราชกิจจานุเบกษาโดยตรง กรุณาตรวจสอบกับมติ ครม. / ประกาศโรงพยาบาลก่อนกดอนุมัติ',
  });
  const [syncAllowedDomains, setSyncAllowedDomains] = useState<string[]>([
    'soc.go.th',
    'thaigov.go.th',
    'ratchakitcha.soc.go.th',
    'data.go.th',
  ]);
  const [syncIsEnabled, setSyncIsEnabled] = useState(false);
  const [syncFrequency, setSyncFrequency] = useState<'MANUAL' | 'WEEKLY' | 'MONTHLY'>('MANUAL');
  const [syncSourceName, setSyncSourceName] = useState('แหล่งข้อมูลวันหยุดราชการ (ยังไม่ได้ตั้งค่า Endpoint)');
  const [syncSourceUrl, setSyncSourceUrl] = useState('');
  const [syncTargetYearCe, setSyncTargetYearCe] = useState(initialBkk.currentYear);
  const [syncLastInfo, setSyncLastInfo] = useState<{
    lastRunAt?: string | null;
    lastStatus?: string | null;
    lastReasonCode?: string | null;
    lastMessage?: string | null;
    itemsFound?: number | null;
    excludedBankOnlyCount?: number | null;
    duplicateCheck?: {
      newCount: number;
      changedCount: number;
      duplicateCount: number;
      conflictCount: number;
      cancelledCount: number;
    } | null;
  } | null>(null);
  const [savingSyncSettings, setSavingSyncSettings] = useState(false);
  const [runningSyncNow, setRunningSyncNow] = useState(false);
  const [syncNotice, setSyncNotice] = useState<{
    tone: 'info' | 'warning' | 'danger';
    title: string;
    message: string;
    honestLimitation?: boolean;
  } | null>(null);
  const syncUrlInputRef = useRef<HTMLInputElement | null>(null);

  const [batchesHistory, setBatchesHistory] = useState<any[]>([]);
  const [syncRunsHistory, setSyncRunsHistory] = useState<any[]>([]);

  const urlDiagnostic = useMemo(
    () => diagnoseHolidaySourceUrl(syncSourceUrl, syncAllowedDomains),
    [syncSourceUrl, syncAllowedDomains]
  );

  const kapookTargetYearBe = useMemo(
    () => (Number(syncTargetYearCe) || Number(initialBkk.currentYear)) + 543,
    [syncTargetYearCe, initialBkk.currentYear]
  );
  const kapookGeneratedUrl = useMemo(
    () => buildKapookHolidayUrlForYearCe(syncTargetYearCe || initialBkk.currentYear),
    [syncTargetYearCe, initialBkk.currentYear]
  );

  const loadHolidays = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        year: yearFilter,
        ...(categoryFilter ? { category: categoryFilter } : {}),
        ...(scopeFilter ? { scopeType: scopeFilter } : {}),
      });
      const res = await apiRequest<{ items: any[] }>(`/holidays?${qs.toString()}`);
      setHolidays(res.items || []);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? { code: err.code, message: err.message }
          : { message: 'ไม่สามารถโหลดข้อมูลปฏิทินวันหยุดโรงพยาบาลได้' }
      );
    } finally {
      setLoading(false);
    }
  }, [yearFilter, categoryFilter, scopeFilter]);

  const loadSyncAndHistory = useCallback(async () => {
    setSyncLoading(true);
    try {
      const [settingsRes, batchesRes] = await Promise.all([
        apiRequest<{
          settings: any;
          allowedDomains: string[];
          kapookDefaultSource?: {
            adapter: string;
            sourceName: string;
            sourceType: string;
            classification: string;
            allowedHostname: string;
            disclaimerThai: string;
          };
          latestRunStats?: {
            status?: string | null;
            reasonCode?: string | null;
            itemsFound?: number | null;
            createdAt?: string | null;
            message?: string | null;
          } | null;
          latestBatchSummary?: {
            newCount: number;
            changedCount: number;
            duplicateCount: number;
            conflictCount: number;
            cancelledCount: number;
          } | null;
          recentRuns: any[];
        }>('/holidays/sync-settings'),
        apiRequest<{ batches: any[]; syncRuns: any[] }>('/holidays/import-batches'),
      ]);

      if (Array.isArray(settingsRes.allowedDomains) && settingsRes.allowedDomains.length > 0) {
        setSyncAllowedDomains(settingsRes.allowedDomains);
      }
      if (settingsRes.kapookDefaultSource) {
        setKapookDefaultMeta({
          sourceName: settingsRes.kapookDefaultSource.sourceName || KAPOOK_HOLIDAY_SOURCE_NAME,
          sourceType: settingsRes.kapookDefaultSource.sourceType || 'HTML',
          classification:
            settingsRes.kapookDefaultSource.classification || KAPOOK_HOLIDAY_CLASSIFICATION,
          allowedHostname:
            settingsRes.kapookDefaultSource.allowedHostname || 'calendar.kapook.com',
          disclaimerThai: settingsRes.kapookDefaultSource.disclaimerThai || '',
        });
      }
      if (settingsRes.settings) {
        const s = settingsRes.settings;
        setSyncIsEnabled(Number(s.is_enabled ?? 0) === 1);
        setSyncFrequency(
          (['MANUAL', 'WEEKLY', 'MONTHLY'].includes(String(s.frequency || '').toUpperCase())
            ? String(s.frequency).toUpperCase()
            : 'MANUAL') as 'MANUAL' | 'WEEKLY' | 'MONTHLY'
        );
        if (s.source_name) setSyncSourceName(String(s.source_name));
        const configuredUrl = s.official_source_url ? String(s.official_source_url) : '';
        setSyncSourceUrl(configuredUrl);

        if (configuredUrl) {
          setSyncSourceAdapter('CUSTOM_OFFICIAL_URL');
        } else if (!settingsRes.kapookDefaultSource) {
          setSyncSourceAdapter('CUSTOM_OFFICIAL_URL');
        } else {
          setSyncSourceAdapter('KAPOOK_HOLIDAY_CALENDAR');
        }

        setSyncLastInfo((prev) => ({
          lastRunAt: settingsRes.latestRunStats?.createdAt || s.last_run_at || null,
          lastStatus: settingsRes.latestRunStats?.status || s.last_status || null,
          lastReasonCode: settingsRes.latestRunStats?.reasonCode || null,
          lastMessage: settingsRes.latestRunStats?.message || s.last_message || null,
          itemsFound:
            settingsRes.latestRunStats?.itemsFound !== undefined
              ? settingsRes.latestRunStats.itemsFound
              : prev?.itemsFound ?? null,
          excludedBankOnlyCount: prev?.excludedBankOnlyCount ?? null,
          duplicateCheck: settingsRes.latestBatchSummary
            ? {
                newCount: Number(settingsRes.latestBatchSummary.newCount || 0),
                changedCount: Number(settingsRes.latestBatchSummary.changedCount || 0),
                duplicateCount: Number(settingsRes.latestBatchSummary.duplicateCount || 0),
                conflictCount: Number(settingsRes.latestBatchSummary.conflictCount || 0),
                cancelledCount: Number(settingsRes.latestBatchSummary.cancelledCount || 0),
              }
            : prev?.duplicateCheck ?? null,
        }));
      }
      setBatchesHistory(batchesRes.batches || []);
      setSyncRunsHistory(batchesRes.syncRuns || settingsRes.recentRuns || []);
    } catch {
      // Non-fatal if sync metadata fails initially
    } finally {
      setSyncLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHolidays();
  }, [loadHolidays]);

  useEffect(() => {
    if (subTab === 'SYNC_HISTORY' || subTab === 'IMPORT_DIFF') {
      loadSyncAndHistory();
    }
  }, [subTab, loadSyncAndHistory]);

  function openCreateModal() {
    setEditingHoliday(null);
    setHolidayDate(`${yearFilter}-${initialBkk.todayYmd.slice(5)}`);
    setHolidayName('');
    setCategory('NATIONAL');
    setScopeType('ALL');
    setDepartmentName(departments[0] || '');
    setPersonId('');
    setOverridePolicy('EXEMPT');
    setNotes('');
    setFormError(null);
    setFormModalOpen(true);
  }

  function openEditModal(h: any) {
    setEditingHoliday(h);
    setHolidayDate(String(h.holiday_date || '').slice(0, 10));
    setHolidayName(String(h.holiday_name || ''));
    setCategory(String(h.category || 'NATIONAL'));
    setScopeType((h.scope_type || 'ALL') as 'ALL' | 'DEPARTMENT' | 'PERSON');
    setDepartmentName(String(h.department_name || ''));
    setPersonId(String(h.person_id || ''));
    setOverridePolicy(
      (h.override_policy === 'EXEMPT_ALL' ? 'EXEMPT' : h.override_policy || 'EXEMPT') as
        | 'EXEMPT'
        | 'WORK_WITH_OT'
        | 'MANDATORY_SHIFT'
    );
    setNotes(String(h.notes || ''));
    setFormError(null);
    setFormModalOpen(true);
  }

  async function handleSaveHoliday(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      const payload = {
        holidayDate,
        holidayName: holidayName.trim(),
        category,
        scopeType,
        departmentName: scopeType === 'DEPARTMENT' ? departmentName : null,
        personId: scopeType === 'PERSON' ? personId.trim() : null,
        overridePolicy,
        notes: notes.trim() || null,
      };
      if (editingHoliday && Number(editingHoliday.id) < 1_000_000) {
        await apiRequest(`/holidays/${editingHoliday.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        toast.showSuccess('อัปเดตวันหยุดโรงพยาบาลเรียบร้อยแล้ว');
      } else {
        await apiRequest('/holidays', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        toast.showSuccess('บันทึกวันหยุดโรงพยาบาลเรียบร้อยแล้ว');
      }
      setFormModalOpen(false);
      invalidateHolidayCalendarCache();
      await loadHolidays();
      onHolidaysChanged?.();
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'ไม่สามารถบันทึกวันหยุดได้';
      setFormError(msg);
      toast.showError('บันทึกวันหยุดไม่สำเร็จ', msg);
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDeactivate() {
    if (!deactivateTarget) return;
    setDeactivating(true);
    try {
      await apiRequest(`/holidays/${deactivateTarget.id}`, { method: 'DELETE' });
      toast.showSuccess('ปิดใช้งานวันหยุดเรียบร้อยแล้ว');
      setDeactivateTarget(null);
      invalidateHolidayCalendarCache();
      await loadHolidays();
      onHolidaysChanged?.();
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'ไม่สามารถปิดใช้งานวันหยุดได้';
      toast.showError('ปิดใช้งานวันหยุดไม่สำเร็จ', msg);
      setDeactivateTarget(null);
    } finally {
      setDeactivating(false);
    }
  }

  async function openImpactPreview(h: any) {
    setImpactTarget(h);
    setImpactData(null);
    setImpactError(null);
    setImpactLoading(true);
    try {
      const res = await apiRequest(`/holidays/${h.id}/impact-preview`, {
        method: 'POST',
        body: JSON.stringify({
          holidayDate: String(h.holiday_date).slice(0, 10),
          holidayName: h.holiday_name,
          scopeType: h.scope_type,
          departmentName: h.department_name,
          personId: h.person_id,
          overridePolicy: h.override_policy,
        }),
      });
      setImpactData(res);
    } catch (err) {
      setImpactError(err instanceof ApiClientError ? err.message : 'ไม่สามารถวิเคราะห์ผลกระทบวันหยุดได้');
    } finally {
      setImpactLoading(false);
    }
  }

  async function handleReprocessHoliday() {
    if (!impactTarget) return;
    setReprocessing(true);
    setImpactError(null);
    try {
      const res = await apiRequest(`/holidays/${impactTarget.id}/reprocess`, {
        method: 'POST',
        body: JSON.stringify({
          holidayDate: String(impactTarget.holiday_date).slice(0, 10),
          holidayName: impactTarget.holiday_name,
          scopeType: impactTarget.scope_type,
          departmentName: impactTarget.department_name,
          personId: impactTarget.person_id,
          overridePolicy: impactTarget.override_policy,
        }),
      });
      toast.showSuccess(
        'ประมวลผลเวลาตามวันหยุดเรียบร้อยแล้ว',
        `ประมวลผล ${res?.reprocessResult?.totalProcessed ?? 0} รายการ`
      );
      setImpactTarget(null);
      invalidateHolidayCalendarCache();
      onHolidaysChanged?.();
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'ไม่สามารถประมวลผลเวลาใหม่ได้';
      setImpactError(msg);
      toast.showError('ประมวลผลเวลาใหม่ไม่สำเร็จ', msg);
    } finally {
      setReprocessing(false);
    }
  }

  async function handleExportCsv() {
    try {
      await downloadHolidaysCsv({ year: yearFilter });
      toast.showSuccess('ส่งออกปฏิทินวันหยุด CSV เรียบร้อยแล้ว');
    } catch (err) {
      toast.showError(
        'ส่งออก CSV ไม่สำเร็จ',
        err instanceof ApiClientError ? err.message : undefined
      );
    }
  }

  async function handleExportXlsx() {
    try {
      await downloadHolidaysXlsx({ year: yearFilter });
      toast.showSuccess('ส่งออกปฏิทินวันหยุด Excel (.xlsx) เรียบร้อยแล้ว');
    } catch (err) {
      toast.showError(
        'ส่งออก Excel ไม่สำเร็จ',
        err instanceof ApiClientError ? err.message : undefined
      );
    }
  }

  async function handleDownloadTemplateXlsx() {
    try {
      await downloadHolidayImportTemplateXlsx();
      toast.showSuccess('ดาวน์โหลดไฟล์แม่แบบนำเข้าวันหยุด (.xlsx) เรียบร้อยแล้ว');
    } catch (err) {
      toast.showError(
        'ดาวน์โหลด Template ไม่สำเร็จ',
        err instanceof ApiClientError ? err.message : undefined
      );
    }
  }

  function handleSelectImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setImportError(null);
    if (!file) {
      setImportFileName('');
      setImportFileBase64('');
      return;
    }
    const lower = file.name.toLowerCase();
    setImportFileName(file.name);

    if (lower.endsWith('.xlsx')) {
      setImportMode('XLSX');
      const reader = new FileReader();
      reader.onload = () => {
        const buffer = reader.result as ArrayBuffer;
        const bytes = new Uint8Array(buffer);
        let binary = '';
        for (let i = 0; i < bytes.byteLength; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        setImportFileBase64(btoa(binary));
        setImportCsvText('');
        setImportJsonText('');
      };
      reader.readAsArrayBuffer(file);
    } else if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
      setImportMode('CSV');
      const reader = new FileReader();
      reader.onload = () => {
        setImportCsvText(String(reader.result || ''));
        setImportFileBase64('');
        setImportJsonText('');
      };
      reader.readAsText(file, 'UTF-8');
    } else if (lower.endsWith('.json')) {
      setImportMode('JSON');
      const reader = new FileReader();
      reader.onload = () => {
        setImportJsonText(String(reader.result || ''));
        setImportFileBase64('');
        setImportCsvText('');
      };
      reader.readAsText(file, 'UTF-8');
    } else {
      setImportError('รองรับเฉพาะไฟล์นามสกุล .xlsx, .csv หรือ .json เท่านั้น');
      setImportFileName('');
      setImportFileBase64('');
    }
  }

  function applyLoadedBatch(payload: {
    batchId: number;
    status: string;
    sourceName: string;
    sourceUrl?: string | null;
    announcementRef?: string | null;
    publishedDate?: string | null;
    retrievedDate?: string | null;
    previewDigest?: string;
    summary: any;
    items: any[];
  }) {
    const normalizedItems = (payload.items || []).map(normalizeBatchItem);
    setActiveBatch({
      batchId: Number(payload.batchId),
      status: String(payload.status || 'PENDING_APPROVAL'),
      sourceName: String(payload.sourceName || ''),
      sourceUrl: payload.sourceUrl ?? null,
      announcementRef: payload.announcementRef ?? null,
      publishedDate: payload.publishedDate ?? null,
      retrievedDate: payload.retrievedDate ?? null,
      previewDigest: payload.previewDigest,
      summary: {
        total: Number(payload.summary?.total ?? normalizedItems.length),
        newCount: Number(payload.summary?.newCount ?? 0),
        changedCount: Number(payload.summary?.changedCount ?? 0),
        cancelledCount: Number(payload.summary?.cancelledCount ?? 0),
        duplicateCount: Number(payload.summary?.duplicateCount ?? 0),
        conflictCount: Number(payload.summary?.conflictCount ?? 0),
        invalidCount: Number(payload.summary?.invalidCount ?? 0),
      },
      items: normalizedItems,
    });
    const autoSelected = normalizedItems.filter((i) => i.canApprove).map((i) => i.id);
    setSelectedBatchItemIds(autoSelected);
    setAllowOverwriteManual(false);
  }

  async function handlePreviewImport(e: React.FormEvent) {
    e.preventDefault();
    setImportError(null);
    if (importMode === 'XLSX' && !importFileBase64) {
      setImportError('กรุณาเลือกไฟล์ Excel (.xlsx) ก่อนตรวจสอบ Diff');
      return;
    }
    if (importMode === 'CSV' && !importCsvText.trim()) {
      setImportError('กรุณาเลือกไฟล์ CSV หรือวางข้อความ CSV ก่อนตรวจสอบ Diff');
      return;
    }
    if (importMode === 'JSON' && !importJsonText.trim()) {
      setImportError('กรุณาเลือกไฟล์ JSON หรือวางข้อความ JSON (9 ฟิลด์มาตรฐาน) ก่อนตรวจสอบ Diff');
      return;
    }

    setImportBusy(true);
    try {
      const res = await apiRequest('/holidays/import/preview', {
        method: 'POST',
        body: JSON.stringify({
          mode: importMode,
          targetYearCe: Number(importTargetYearCe) || Number(initialBkk.currentYear),
          sourceName: importSourceName.trim() || `นำเข้าไฟล์ ${importMode}`,
          announcementRef: importAnnouncementRef.trim() || null,
          publishedDate: importPublishedDate || null,
          ...(importMode === 'XLSX'
            ? { fileBase64: importFileBase64 }
            : importMode === 'JSON'
              ? { jsonText: importJsonText }
              : { csvText: importCsvText }),
        }),
      });
      applyLoadedBatch(res);
      toast.showSuccess(
        'สร้างรายการตรวจสอบ Diff สำเร็จ',
        `ทั้งหมด ${res.summary?.total ?? 0} รายการ (ใหม่ ${res.summary?.newCount ?? 0} · เปลี่ยนแปลง ${res.summary?.changedCount ?? 0})`
      );
      await loadSyncAndHistory();
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'ไม่สามารถตรวจสอบไฟล์นำเข้าวันหยุดได้';
      setImportError(msg);
      toast.showError('ตรวจสอบไฟล์นำเข้าไม่สำเร็จ', msg);
    } finally {
      setImportBusy(false);
    }
  }

  async function loadBatchDetails(batchId: number, switchToDiffTab = true) {
    setImportBusy(true);
    setImportError(null);
    try {
      const res = await apiRequest<{ batch: any; items: any[] }>(
        `/holidays/import-batches/${batchId}`
      );
      const b = res.batch;
      applyLoadedBatch({
        batchId: Number(b.id),
        status: String(b.status || 'PENDING_APPROVAL'),
        sourceName: String(b.source_name || ''),
        sourceUrl: b.source_url,
        announcementRef: b.announcement_ref,
        publishedDate: b.published_date,
        retrievedDate: b.retrieved_date,
        summary: {
          total: Number(b.total_items ?? res.items.length),
          newCount: Number(b.new_count ?? 0),
          changedCount: Number(b.changed_count ?? 0),
          cancelledCount: Number(b.cancelled_count ?? 0),
          duplicateCount: Number(b.duplicate_count ?? 0),
          conflictCount: Number(b.conflict_count ?? 0),
          invalidCount: Number(b.invalid_count ?? 0),
        },
        items: res.items || [],
      });
      if (switchToDiffTab) {
        setSubTab('IMPORT_DIFF');
      }
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'ไม่สามารถโหลดรายละเอียดชุดนำเข้าได้';
      setImportError(msg);
      toast.showError('โหลดข้อมูลชุดนำเข้าไม่สำเร็จ', msg);
    } finally {
      setImportBusy(false);
    }
  }

  async function handleApproveBatch(itemIds?: number[]) {
    if (!activeBatch) return;
    const idsToApprove =
      itemIds && itemIds.length > 0
        ? itemIds
        : selectedBatchItemIds.length > 0
          ? selectedBatchItemIds
          : [];
    if (idsToApprove.length === 0) {
      toast.showError('กรุณาเลือกรายการวันหยุดอย่างน้อย 1 รายการเพื่ออนุมัติ');
      return;
    }

    setApprovingBatch(true);
    setImportError(null);
    try {
      const res = await apiRequest(`/holidays/import/${activeBatch.batchId}/approve`, {
        method: 'POST',
        body: JSON.stringify({
          itemIds: idsToApprove,
          ...(activeBatch.previewDigest ? { previewDigest: activeBatch.previewDigest } : {}),
          ...(allowOverwriteManual ? { allowOverwriteManual: true } : {}),
        }),
      });
      toast.showSuccess('อนุมัติและนำเข้าวันหยุดสำเร็จ', res.message);
      invalidateHolidayCalendarCache();
      await Promise.all([
        loadBatchDetails(activeBatch.batchId, false),
        loadHolidays(),
        loadSyncAndHistory(),
      ]);
      onHolidaysChanged?.();
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'ไม่สามารถอนุมัติรายการนำเข้าวันหยุดได้';
      setImportError(msg);
      toast.showError('อนุมัติไม่สำเร็จ', msg);
    } finally {
      setApprovingBatch(false);
    }
  }

  async function handleRejectBatch(e: React.FormEvent) {
    e.preventDefault();
    if (!activeBatch) return;
    setRejectingBatch(true);
    setImportError(null);
    try {
      const res = await apiRequest(`/holidays/import/${activeBatch.batchId}/reject`, {
        method: 'POST',
        body: JSON.stringify({
          reason: rejectReason.trim() || 'ปฏิเสธการนำเข้าวันหยุดโดย HR',
        }),
      });
      toast.showSuccess('ปฏิเสธชุดนำเข้าวันหยุดเรียบร้อยแล้ว', res.message);
      setRejectModalOpen(false);
      setRejectReason('');
      await Promise.all([
        loadBatchDetails(activeBatch.batchId, false),
        loadSyncAndHistory(),
      ]);
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'ไม่สามารถปฏิเสธชุดนำเข้าได้';
      setImportError(msg);
      toast.showError('ปฏิเสธชุดนำเข้าไม่สำเร็จ', msg);
    } finally {
      setRejectingBatch(false);
    }
  }

  async function handleSaveSyncSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;
    setSavingSyncSettings(true);
    setSyncNotice(null);
    try {
      const res = await apiRequest('/holidays/sync-settings', {
        method: 'PUT',
        body: JSON.stringify({
          isEnabled: syncIsEnabled,
          frequency: syncFrequency,
          sourceName: syncSourceName.trim() || 'แหล่งข้อมูลวันหยุดราชการ (HTTPS)',
          officialSourceUrl: syncSourceUrl.trim() || null,
        }),
      });
      toast.showSuccess('บันทึกการตั้งค่าการซิงค์วันหยุดราชการสำเร็จ');
      if (res.settings) {
        setSyncLastInfo({
          lastRunAt: res.settings.last_run_at,
          lastStatus: res.settings.last_status,
          lastMessage: res.settings.last_message,
        });
      }
      await loadSyncAndHistory();
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'ไม่สามารถบันทึกการตั้งค่าการซิงค์ได้';
      setSyncNotice({
        tone: 'danger',
        title: 'บันทึกการตั้งค่าไม่สำเร็จ (ตรวจความปลอดภัย Allowlist/SSRF)',
        message: msg,
      });
      toast.showError('บันทึกการตั้งค่าซิงค์ไม่สำเร็จ', msg);
    } finally {
      setSavingSyncSettings(false);
    }
  }

  async function handleRunSyncNow() {
    if (syncSourceAdapter === 'KAPOOK_HOLIDAY_CALENDAR') {
      const targetYearCe = Number(syncTargetYearCe) || Number(initialBkk.currentYear);
      const targetYearBe = targetYearCe + 543;
      const targetUrl = buildKapookHolidayUrlForYearCe(targetYearCe);

      setRunningSyncNow(true);
      setSyncNotice(null);
      try {
        const res = await apiRequest<{
          status: string;
          batchId?: number;
          itemsFound?: number;
          excludedBankOnlyCount?: number;
          duplicateCheck?: {
            newCount: number;
            changedCount: number;
            duplicateCount: number;
            conflictCount: number;
            cancelledCount: number;
          };
          summary?: any;
          message?: string;
        }>('/holidays/sync-now', {
          method: 'POST',
          body: JSON.stringify({
            sourceAdapter: 'KAPOOK_HOLIDAY_CALENDAR',
            targetYearCe,
            targetYearBe,
            sourceUrl: targetUrl,
            sourceName: kapookDefaultMeta.sourceName || KAPOOK_HOLIDAY_SOURCE_NAME,
          }),
        });
        setSyncLastInfo({
          lastRunAt: getCurrentBangkokDateParts().nowDateTimeBkk,
          lastStatus: res.status || 'STAGED_PENDING_APPROVAL',
          lastReasonCode: 'OK',
          lastMessage: res.message || null,
          itemsFound: res.itemsFound ?? res.summary?.total ?? null,
          excludedBankOnlyCount: res.excludedBankOnlyCount ?? null,
          duplicateCheck: res.duplicateCheck || null,
        });
        setSyncNotice({
          tone: 'info',
          title: `ดึงข้อมูลวันหยุดจาก ${kapookDefaultMeta.sourceName} (พ.ศ. ${targetYearBe}) สำเร็จ — รอ HR อนุมัติ`,
          message:
            res.message ||
            'ระบบสร้างรายการตรวจสอบ Diff เรียบร้อยแล้ว กรุณาตรวจสอบและกดอนุมัติก่อนมีผลในปฏิทินจริง',
        });
        toast.showSuccess('ดึงข้อมูลวันหยุดจาก Kapook สำเร็จ', res.message);
        await loadSyncAndHistory();
        if (res.batchId) {
          await loadBatchDetails(res.batchId, true);
        }
      } catch (err) {
        if (err instanceof ApiClientError) {
          const isFallbackNeeded =
            err.code === 'FETCH_TIMEOUT' ||
            err.code === 'SOURCE_UNAVAILABLE' ||
            err.code === 'SOURCE_ACCESS_RESTRICTED' ||
            err.code === 'SOURCE_EMPTY' ||
            err.code === 'SOURCE_FORMAT_CHANGED' ||
            err.code === 'SOURCE_YEAR_NOT_AVAILABLE' ||
            err.code === 'SOURCE_VALIDATION_FAILED';
          setSyncLastInfo((prev) => ({
            ...(prev || {}),
            lastRunAt: getCurrentBangkokDateParts().nowDateTimeBkk,
            lastStatus: 'UNAVAILABLE',
            lastReasonCode: err.code,
            lastMessage: err.message,
          }));
          setSyncNotice({
            tone: isFallbackNeeded ? 'warning' : 'danger',
            title: `ไม่สามารถดึงข้อมูลจาก Kapook Holiday Calendar ได้ (${err.code})`,
            message: err.message,
            honestLimitation: isFallbackNeeded,
          });
          toast.showWarning('ไม่สามารถซิงค์ข้อมูลจาก Kapook ได้', err.message);
        } else {
          setSyncNotice({
            tone: 'danger',
            title: 'เกิดข้อผิดพลาดในการเชื่อมต่อ Kapook Holiday Calendar',
            message: 'กรุณาลองใหม่อีกครั้ง หรือใช้การนำเข้าผ่านไฟล์ Excel (.xlsx) / CSV แทน',
            honestLimitation: true,
          });
        }
        await loadSyncAndHistory();
      } finally {
        setRunningSyncNow(false);
      }
      return;
    }

    const diag = diagnoseHolidaySourceUrl(syncSourceUrl, syncAllowedDomains);
    if (!diag.ready) {
      setSyncNotice({
        tone: diag.isClientSecurityBlock ? 'danger' : 'warning',
        title: diag.title,
        message: `${diag.message} — ${diag.remediation}`,
        honestLimitation: true,
      });
      syncUrlInputRef.current?.focus();
      if (diag.isUnconfigured) {
        toast.showWarning('ยังไม่ได้ตั้งค่า URL แหล่งข้อมูลราชการ', 'กรุณากรอก URL HTTPS จากโดเมนที่อนุญาต หรือนำเข้าผ่าน Excel/CSV');
      } else {
        toast.showError('URL ไม่ผ่านเกณฑ์ความปลอดภัย/รูปแบบข้อมูล', diag.message);
      }
      return;
    }

    setRunningSyncNow(true);
    setSyncNotice(null);
    try {
      const res = await apiRequest<{
        status: string;
        batchId?: number;
        summary?: any;
        message?: string;
      }>('/holidays/sync-now', {
        method: 'POST',
        body: JSON.stringify({
          sourceAdapter: 'CUSTOM_OFFICIAL_URL',
          targetYearCe: Number(syncTargetYearCe) || Number(initialBkk.currentYear),
          sourceUrl: syncSourceUrl.trim(),
          sourceName: syncSourceName.trim() || 'แหล่งข้อมูลราชการ (HTTPS)',
        }),
      });
      toast.showSuccess('ตรวจสอบแหล่งข้อมูลวันหยุดสำเร็จ', res.message);
      await loadSyncAndHistory();
      if (res.batchId) {
        await loadBatchDetails(res.batchId, true);
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        const isLimitation =
          err.code === 'HONEST_UPSTREAM_LIMITATION' ||
          err.code === 'INVALID_HOMEPAGE_ENDPOINT' ||
          err.code === 'SOURCE_NOT_CONFIGURED' ||
          err.status === 422;
        setSyncNotice({
          tone: isLimitation ? 'warning' : 'danger',
          title:
            err.code === 'INVALID_HOMEPAGE_ENDPOINT'
              ? 'URL ที่ระบุเป็นเพียงหน้าแรกของเว็บไซต์ (ยังไม่ใช่ Endpoint ข้อมูล JSON/CSV)'
              : isLimitation
                ? 'แหล่งข้อมูลต้นทางยังไม่ส่งข้อมูลรูปแบบเครื่องอ่านได้โดยตรง (Honest Limitation)'
                : 'ไม่สามารถซิงค์ข้อมูลจาก URL ดังกล่าวได้',
          message: err.message,
          honestLimitation: isLimitation,
        });
      } else {
        setSyncNotice({
          tone: 'danger',
          title: 'เกิดข้อผิดพลาดในการเชื่อมต่อแหล่งข้อมูลราชการ',
          message: 'กรุณาตรวจสอบ URL หรือใช้การนำเข้าผ่านไฟล์ Excel (.xlsx) / CSV แทน',
        });
      }
      await loadSyncAndHistory();
    } finally {
      setRunningSyncNow(false);
    }
  }

  const calendarModel = useMemo(() => {
    const [yrStr, moStr] = calendarMonth.split('-');
    const yr = Number(yrStr) || Number(initialBkk.currentYear);
    const mo = Number(moStr) || 1;
    const firstWeekday = new Date(Date.UTC(yr, mo - 1, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(yr, mo, 0)).getUTCDate();

    const byDate = new Map<string, any[]>();
    for (const h of holidays) {
      const key = String(h.holiday_date || '').slice(0, 10);
      const list = byDate.get(key) || [];
      list.push(h);
      byDate.set(key, list);
    }

    const cells: Array<{ ymd: string | null; day: number | null; items: any[] }> = [];
    for (let i = 0; i < firstWeekday; i++) {
      cells.push({ ymd: null, day: null, items: [] });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const ymd = `${yr}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push({ ymd, day: d, items: byDate.get(ymd) || [] });
    }
    const thaiLabel = `${THAI_MONTHS[mo - 1] || ''} พ.ศ. ${yr + 543}`;
    return { yr, mo, thaiLabel, cells };
  }, [calendarMonth, holidays, initialBkk.currentYear]);

  function stepCalendarMonth(delta: number) {
    const dt = new Date(Date.UTC(calendarModel.yr, calendarModel.mo - 1 + delta, 1));
    setCalendarMonth(`${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`);
  }

  const approvableBatchItems = useMemo(
    () => (activeBatch?.items || []).filter((i) => i.canApprove),
    [activeBatch]
  );

  const selectedManualProtectedCount = useMemo(
    () =>
      (activeBatch?.items || []).filter(
        (i) => selectedBatchItemIds.includes(i.id) && i.isManualProtected
      ).length,
    [activeBatch, selectedBatchItemIds]
  );

  function fillSampleHolidayJson() {
    const sample = [
      {
        holiday_date: `${importTargetYearCe}-04-13`,
        holiday_name: 'วันสงกรานต์',
        category: 'NATIONAL',
        scope_type: 'ALL',
        department_name: null,
        person_id: null,
        override_policy: 'EXEMPT',
        announcement_ref: `มติ ครม. ปี ${Number(importTargetYearCe) + 543}`,
        notes: 'วันหยุดราชการประจำปี',
      },
    ];
    setImportJsonText(JSON.stringify(sample, null, 2));
  }

  return (
    <div className="space-y-5">
      {/* Header + Sub-Tab Switcher + Global Holiday Export/Template Actions */}
      <div className="his-surface p-4 sm:p-5 space-y-4">
        <SectionHeader
          title="ปฏิทินวันหยุดโรงพยาบาล ข้อยกเว้นรายหน่วยงาน และการนำเข้าวันหยุดราชการ"
          subtitle="ลำดับการมีผล: เฉพาะบุคลากร (PERSON) > เฉพาะหน่วยงาน (DEPARTMENT) > ทั้งโรงพยาบาล (ALL) — ใช้เฉพาะโหมดเวลาคงที่ (FIXED) และไม่ทับเวรที่จัดไว้แล้ว"
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {canEdit && (
                <>
                  <button
                    type="button"
                    onClick={handleDownloadTemplateXlsx}
                    className="ent-btn-secondary whitespace-nowrap"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                    <span>Template (.xlsx)</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportXlsx}
                    className="ent-btn-secondary whitespace-nowrap"
                  >
                    <Download className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                    <span>ส่งออก Excel</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportCsv}
                    className="ent-btn-secondary whitespace-nowrap"
                  >
                    <Download className="w-4 h-4 text-[var(--iw-text-secondary)]" aria-hidden="true" />
                    <span>ส่งออก CSV</span>
                  </button>
                  <button
                    type="button"
                    onClick={openCreateModal}
                    className="ent-btn-primary whitespace-nowrap"
                  >
                    <Plus className="w-4 h-4" aria-hidden="true" />
                    <span>เพิ่มวันหยุดโรงพยาบาล</span>
                  </button>
                </>
              )}
            </div>
          }
        />

        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[var(--iw-border)]">
          <div className="ent-tab-bar">
            <button
              type="button"
              onClick={() => setSubTab('CALENDAR')}
              className={`ent-tab-btn inline-flex items-center gap-1.5 ${
                subTab === 'CALENDAR' ? 'ent-tab-btn-active' : ''
              }`}
            >
              <CalendarDays className="w-3.5 h-3.5" aria-hidden="true" />
              <span>ปฏิทินวันหยุด ({holidays.length.toLocaleString('th-TH')})</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('IMPORT_DIFF')}
              className={`ent-tab-btn inline-flex items-center gap-1.5 ${
                subTab === 'IMPORT_DIFF' ? 'ent-tab-btn-active' : ''
              }`}
            >
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              <span>นำเข้า CSV / Excel &amp; ตรวจสอบ Diff</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab('SYNC_HISTORY')}
              className={`ent-tab-btn inline-flex items-center gap-1.5 ${
                subTab === 'SYNC_HISTORY' ? 'ent-tab-btn-active' : ''
              }`}
            >
              <Globe className="w-3.5 h-3.5" aria-hidden="true" />
              <span>ซิงค์ราชการ (HTTPS) &amp; ประวัติ</span>
            </button>
          </div>
        </div>
      </div>

      {/* =====================================================================
          SUB-TAB 1: ปฏิทินวันหยุด (Table + Calendar Views + Provenance)
         ===================================================================== */}
      {subTab === 'CALENDAR' && (
        <>
          <div className="his-surface p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                aria-label="ปี ค.ศ./พ.ศ."
                value={yearFilter}
                onChange={(e) => {
                  setYearFilter(e.target.value);
                  setCalendarMonth(`${e.target.value}-${calendarMonth.slice(5)}`);
                }}
                className="ent-input w-auto"
              >
                {[
                  String(Number(initialBkk.currentYear) - 1),
                  initialBkk.currentYear,
                  String(Number(initialBkk.currentYear) + 1),
                ].map((y) => (
                  <option key={y} value={y}>
                    พ.ศ. {Number(y) + 543} ({y})
                  </option>
                ))}
              </select>

              <select
                aria-label="กรองตามประเภทวันหยุด"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="ent-input w-auto"
              >
                <option value="">ทุกประเภทวันหยุด</option>
                {FORM_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>

              <select
                aria-label="กรองตามขอบเขตผลบังคับ"
                value={scopeFilter}
                onChange={(e) => setScopeFilter(e.target.value)}
                className="ent-input w-auto"
              >
                <option value="">ทุกขอบเขต</option>
                {Object.entries(SCOPE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>

              <button type="button" onClick={loadHolidays} className="ent-btn-secondary">
                <RefreshCw className="w-4 h-4 text-[var(--iw-text-secondary)]" aria-hidden="true" />
                <span>รีเฟรช</span>
              </button>
            </div>

            <div className="ent-tab-bar self-start">
              <button
                type="button"
                onClick={() => setDisplayMode('table')}
                className={`ent-tab-btn inline-flex items-center gap-1.5 ${
                  displayMode === 'table' ? 'ent-tab-btn-active' : ''
                }`}
              >
                <List className="w-3.5 h-3.5" aria-hidden="true" />
                <span>ตารางรายการ</span>
              </button>
              <button
                type="button"
                onClick={() => setDisplayMode('calendar')}
                className={`ent-tab-btn inline-flex items-center gap-1.5 ${
                  displayMode === 'calendar' ? 'ent-tab-btn-active' : ''
                }`}
              >
                <CalendarDays className="w-3.5 h-3.5" aria-hidden="true" />
                <span>ปฏิทินรายเดือน</span>
              </button>
            </div>
          </div>

          <ErrorBanner error={error} onRetry={loadHolidays} />

          {loading ? (
            <div className="his-surface overflow-hidden">
              <TableLoadingSkeleton rows={5} cols={7} />
            </div>
          ) : displayMode === 'calendar' ? (
            <div className="his-surface p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => stepCalendarMonth(-1)}
                  className="ent-btn-secondary h-9 px-3 text-[13px]"
                >
                  <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                  <span>เดือนก่อน</span>
                </button>
                <div className="text-[16px] font-bold text-[var(--iw-text)]">{calendarModel.thaiLabel}</div>
                <button
                  type="button"
                  onClick={() => stepCalendarMonth(1)}
                  className="ent-btn-secondary h-9 px-3 text-[13px]"
                >
                  <span>เดือนถัดไป</span>
                  <ChevronRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>

              <div className="overflow-x-auto">
                <div className="min-w-[680px]">
                  <div className="grid grid-cols-7 border-t border-l border-[var(--iw-border)] bg-[var(--iw-surface-2)]">
                    {THAI_WEEKDAYS_SHORT.map((d, i) => (
                      <div
                        key={d}
                        className={`py-2 px-2 text-center text-[12.5px] font-bold border-r border-b border-[var(--iw-border)] ${
                          i === 0 || i === 6 ? 'text-[var(--iw-primary)]' : 'text-[var(--iw-primary-deep)]'
                        }`}
                      >
                        {d}
                      </div>
                    ))}
                  </div>
                  <div className="grid grid-cols-7 border-l border-[var(--iw-border)]">
                    {calendarModel.cells.map((cell, idx) => (
                      <div
                        key={cell.ymd || `blank-${idx}`}
                        className={`min-h-[96px] p-2 border-r border-b border-[var(--iw-border)] ${
                          cell.ymd ? 'bg-[var(--iw-surface)]' : 'bg-[var(--iw-surface-2)]/60'
                        }`}
                      >
                        {cell.day !== null && (
                          <>
                            <div className="text-[12px] font-mono font-bold text-[var(--iw-text-secondary)] tabular-nums mb-1.5">
                              {cell.day}
                            </div>
                            <div className="space-y-1">
                              {cell.items.map((h) => (
                                <button
                                  key={h.id}
                                  type="button"
                                  onClick={() => canEdit && openEditModal(h)}
                                  className="w-full text-left px-2 py-1 rounded-md bg-[var(--iw-primary-soft)] border border-[var(--iw-primary)]/25 hover:border-[var(--iw-primary)] text-[11.5px] leading-tight cursor-pointer transition-colors"
                                >
                                  <div className="font-bold text-[var(--iw-primary-deep)] truncate">{h.holiday_name}</div>
                                  <div className="text-[10.5px] text-[var(--iw-text-secondary)] truncate">
                                    {SCOPE_LABELS[h.scope_type] || h.scope_type} · {h.override_policy}
                                  </div>
                                </button>
                              ))}
                            </div>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="his-surface overflow-hidden">
              <div className="overflow-x-auto">
                <table className="his-table">
                  <thead>
                    <tr>
                      <th>วันที่</th>
                      <th>ชื่อวันหยุด</th>
                      <th>ประเภท</th>
                      <th>ขอบเขตผลบังคับ</th>
                      <th>นโยบายจัดเวร</th>
                      <th>แหล่งที่มา / อ้างอิงประกาศ</th>
                      <th>หมายเหตุ</th>
                      {canEdit && <th className="text-right">จัดการ</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {holidays.length === 0 ? (
                      <TableEmptyState
                        colSpan={canEdit ? 8 : 7}
                        title="ยังไม่มีรายการวันหยุดโรงพยาบาลในปีที่เลือก"
                      />
                    ) : (
                      holidays.map((h) => {
                        const isLegacy = Number(h.id) >= 1_000_000;
                        return (
                          <tr key={h.id}>
                            <td className="whitespace-nowrap">
                              <div className="font-semibold text-[var(--iw-text)]">
                                {formatThaiDate(h.holiday_date)}
                              </div>
                              <div className="font-mono text-[12px] text-[var(--iw-text-secondary)] tabular-nums">
                                {String(h.holiday_date).slice(0, 10)}
                              </div>
                            </td>
                            <td className="font-semibold text-[var(--iw-text)]">{h.holiday_name}</td>
                            <td className="text-[13px] text-[var(--iw-text)]">
                              {CATEGORY_LABELS[h.category] || h.category}
                            </td>
                            <td className="text-[13px]">
                              <div className="font-semibold text-[var(--iw-primary-deep)]">
                                {SCOPE_LABELS[h.scope_type] || h.scope_type}
                              </div>
                              {h.scope_type === 'DEPARTMENT' && h.department_name && (
                                <div className="text-[12px] text-[var(--iw-text-secondary)]">{h.department_name}</div>
                              )}
                              {h.scope_type === 'PERSON' && h.person_id && (
                                <div className="font-mono text-[12px] text-[var(--iw-text-secondary)]">{h.person_id}</div>
                              )}
                            </td>
                            <td>
                              <StatusBadge
                                tone={
                                  h.override_policy === 'EXEMPT' || h.override_policy === 'EXEMPT_ALL'
                                    ? 'brand'
                                    : h.override_policy === 'WORK_WITH_OT'
                                      ? 'warning'
                                      : 'info'
                                }
                                label={POLICY_LABELS[h.override_policy] || h.override_policy}
                                compact
                              />
                            </td>
                            <td className="text-[12px] text-[var(--iw-text-secondary)]">
                              <div className="font-medium text-[var(--iw-text)]">
                                {h.source_name || (isLegacy ? 'ข้อมูลระบบเดิม' : 'บันทึกโดย HR')}
                              </div>
                              {h.announcement_ref && (
                                <div className="text-[11.5px] text-[var(--iw-text-secondary)] truncate max-w-[200px]">
                                  อ้างอิง: {h.announcement_ref}
                                </div>
                              )}
                              {h.approval_status && (
                                <span className="inline-block mt-0.5 text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)] border border-[var(--iw-success)]/25">
                                  {h.approval_status}
                                </span>
                              )}
                            </td>
                            <td className="text-[12.5px] text-[var(--iw-text-secondary)] max-w-[200px] truncate">
                              {h.notes || '—'}
                            </td>
                            {canEdit && (
                              <td className="text-right whitespace-nowrap space-x-1.5">
                                <button
                                  type="button"
                                  onClick={() => openImpactPreview(h)}
                                  className="ent-btn-secondary !min-h-8 !h-8 !px-2.5 !text-[12px]"
                                  title="วิเคราะห์ผลกระทบและประมวลผลใหม่"
                                >
                                  <Eye className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                                  <span>ผลกระทบ</span>
                                </button>
                                {!isLegacy && (
                                  <button
                                    type="button"
                                    onClick={() => openEditModal(h)}
                                    className="ent-btn-secondary !min-h-8 !h-8 !px-2.5 !text-[12px]"
                                    title="แก้ไขวันหยุด"
                                  >
                                    <Pencil className="w-3.5 h-3.5 text-[var(--iw-primary-deep)]" aria-hidden="true" />
                                    <span>แก้ไข</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setDeactivateTarget(h)}
                                  className="h-8 px-2.5 rounded-md border border-[var(--iw-danger)]/30 bg-[var(--iw-danger-soft)] hover:opacity-90 text-[var(--iw-danger-fg)] text-[12px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-opacity"
                                >
                                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>ปิดใช้</span>
                                </button>
                              </td>
                            )}
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* =====================================================================
          SUB-TAB 2: นำเข้า CSV / Excel & ตรวจสอบ Diff ก่อนอนุมัติ
         ===================================================================== */}
      {subTab === 'IMPORT_DIFF' && (
        <div className="space-y-5">
          <div className="his-surface p-4 sm:p-5 space-y-4">
            <SectionHeader
              title="นำเข้าวันหยุดจาก Excel (.xlsx) หรือ CSV พร้อมตารางตรวจสอบ Diff ก่อนอนุมัติ"
              subtitle="ระบบจะสร้างชุดรายการรอตรวจสอบ (Staging Batch) เพื่อจำแนกรายการใหม่/เปลี่ยนแปลง/ซ้ำเดิม/ติดเวรที่จัดไว้แล้ว ก่อนให้ HR ยืนยันอนุมัติจริง"
              actions={
                <button
                  type="button"
                  onClick={handleDownloadTemplateXlsx}
                  className="ent-btn-secondary whitespace-nowrap"
                >
                  <Download className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                  <span>ดาวน์โหลด Template (.xlsx)</span>
                </button>
              }
            />

            {!canEdit ? (
              <div className="p-3 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)] text-[13px] text-[var(--iw-text-secondary)]">
                บัญชีของคุณมีสิทธิ์ดูข้อมูลเท่านั้น ไม่สามารถนำเข้าหรืออนุมัติวันหยุดได้
              </div>
            ) : (
              <form onSubmit={handlePreviewImport} className="space-y-4 pt-3 border-t border-[var(--iw-border)]">
                {importError && (
                  <div className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/30 text-[13px] text-[var(--iw-danger-fg)] flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{importError}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                      รูปแบบการนำเข้า
                    </label>
                    <select
                      value={importMode}
                      onChange={(e) => setImportMode(e.target.value as 'XLSX' | 'CSV' | 'JSON')}
                      className="ent-input w-full"
                    >
                      <option value="XLSX">อัปโหลดไฟล์ Excel (.xlsx)</option>
                      <option value="CSV">อัปโหลด / วางข้อความ CSV</option>
                      <option value="JSON">อัปโหลด / วางข้อความ JSON (9 ฟิลด์มาตรฐาน)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                      ปีเป้าหมาย (พ.ศ. / ค.ศ.)
                    </label>
                    <select
                      value={importTargetYearCe}
                      onChange={(e) => setImportTargetYearCe(e.target.value)}
                      className="ent-input w-full"
                    >
                      {[
                        String(Number(initialBkk.currentYear) - 1),
                        initialBkk.currentYear,
                        String(Number(initialBkk.currentYear) + 1),
                      ].map((y) => (
                        <option key={y} value={y}>
                          พ.ศ. {Number(y) + 543} ({y})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                      แหล่งที่มาข้อมูล (Source Name) <RequiredMark />
                    </label>
                    <input
                      type="text"
                      required
                      value={importSourceName}
                      onChange={(e) => setImportSourceName(e.target.value)}
                      placeholder="เช่น มติ ครม. / ประกาศ รพ."
                      className="ent-input w-full"
                    />
                  </div>

                  <div>
                    <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                      เลขอ้างอิงประกาศ / วันที่ประกาศ
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      <input
                        type="text"
                        value={importAnnouncementRef}
                        onChange={(e) => setImportAnnouncementRef(e.target.value)}
                        placeholder="เลขที่ประกาศ..."
                        className="ent-input w-full text-[12.5px]"
                      />
                      <input
                        type="date"
                        value={importPublishedDate}
                        onChange={(e) => setImportPublishedDate(e.target.value)}
                        className="ent-input w-full text-[12px] font-mono"
                        title="วันที่ประกาศ"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5 items-start">
                  <div>
                    <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                      เลือกไฟล์ (.xlsx, .csv หรือ .json)
                    </label>
                    <input
                      type="file"
                      accept=".xlsx,.csv,.txt,.json"
                      onChange={handleSelectImportFile}
                      className="w-full text-[13px] text-[var(--iw-text-secondary)] file:mr-3 file:py-2 file:px-3.5 file:rounded-lg file:border file:border-[var(--iw-primary)]/20 file:text-[12.5px] file:font-semibold file:bg-[var(--iw-primary-soft)] file:text-[var(--iw-primary-deep)] hover:file:opacity-90 file:cursor-pointer"
                    />
                    {importFileName && (
                      <div className="text-[12px] text-[var(--iw-success-fg)] font-medium mt-1">
                        ไฟล์ที่เลือก: {importFileName}
                      </div>
                    )}
                  </div>

                  {importMode === 'CSV' && (
                    <div>
                      <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                        หรือวางข้อความ CSV โดยตรง (หัวตาราง: holiday_date, holiday_name, category, scope_type, override_policy)
                      </label>
                      <textarea
                        rows={4}
                        value={importCsvText}
                        onChange={(e) => setImportCsvText(e.target.value)}
                        placeholder={`holiday_date,holiday_name,category,scope_type,override_policy\n${importTargetYearCe}-04-13,วันสงกรานต์,NATIONAL,ALL,EXEMPT`}
                        className="ent-input w-full py-2 font-mono text-[12px]"
                      />
                    </div>
                  )}

                  {importMode === 'JSON' && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label className="block text-[12.5px] font-semibold text-[var(--iw-text)]">
                          หรือวาง JSON Array (9 ฟิลด์มาตรฐาน)
                        </label>
                        <button
                          type="button"
                          onClick={fillSampleHolidayJson}
                          className="text-[12px] font-semibold text-[var(--iw-primary)] hover:text-[var(--iw-primary-deep)] underline cursor-pointer"
                        >
                          ใส่ตัวอย่าง JSON 9 ฟิลด์
                        </button>
                      </div>
                      <textarea
                        rows={5}
                        value={importJsonText}
                        onChange={(e) => setImportJsonText(e.target.value)}
                        placeholder={`[{"holiday_date":"${importTargetYearCe}-04-13","holiday_name":"วันสงกรานต์","category":"NATIONAL","scope_type":"ALL","department_name":null,"person_id":null,"override_policy":"EXEMPT","announcement_ref":"มติ ครม.","notes":""}]`}
                        className="ent-input w-full py-2 font-mono text-[12px]"
                      />
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--iw-border)]">
                  <span className="text-[12px] text-[var(--iw-text-secondary)]">
                    คอลัมน์ที่รองรับ: holiday_date, holiday_name, category, scope_type, department_name, person_id, override_policy, announcement_ref, notes
                  </span>
                  <button
                    type="submit"
                    disabled={importBusy}
                    className="ent-btn-primary whitespace-nowrap"
                  >
                    <Upload className="w-4 h-4" aria-hidden="true" />
                    <span>{importBusy ? 'กำลังวิเคราะห์ Diff...' : 'ตรวจสอบ Diff ก่อนนำเข้า'}</span>
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* Active Batch Diff Preview & Approval Table */}
          {activeBatch && (
            <div className="his-surface overflow-hidden">
              <div className="p-4 sm:p-5 bg-[var(--iw-surface-2)] border-b border-[var(--iw-border)] space-y-3">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-[16px] font-bold text-[var(--iw-text)]">
                        ชุดตรวจสอบวันหยุด #{activeBatch.batchId} · {activeBatch.sourceName}
                      </h3>
                      <StatusBadge
                        {...batchStatusBadgeProps(activeBatch.status)}
                        compact
                      />
                    </div>
                    <div className="text-[12.5px] text-[var(--iw-text-secondary)] mt-1 flex flex-wrap items-center gap-2">
                      {activeBatch.announcementRef && (
                        <span>อ้างอิง: {activeBatch.announcementRef}</span>
                      )}
                      {activeBatch.retrievedDate && (
                        <span>· วันที่ดึงข้อมูล: {formatThaiDate(activeBatch.retrievedDate)}</span>
                      )}
                      {activeBatch.sourceUrl && (
                        <span className="font-mono text-[11.5px] truncate max-w-md">
                          · {activeBatch.sourceUrl}
                        </span>
                      )}
                    </div>
                  </div>

                  {canEdit &&
                    (activeBatch.status === 'PENDING_APPROVAL' ||
                      activeBatch.status === 'PARTIAL_APPROVED') && (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={approvingBatch || rejectingBatch}
                          onClick={() => setRejectModalOpen(true)}
                          className="h-9 px-3 rounded-lg border border-[var(--iw-danger)]/30 bg-[var(--iw-danger-soft)] hover:opacity-90 text-[var(--iw-danger-fg)] text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-opacity"
                        >
                          <XCircle className="w-4 h-4" aria-hidden="true" />
                          <span>ปฏิเสธชุดนี้</span>
                        </button>
                        <button
                          type="button"
                          disabled={approvingBatch || selectedBatchItemIds.length === 0}
                          onClick={() => handleApproveBatch(selectedBatchItemIds)}
                          className="ent-btn-primary !min-h-9 !h-9 !px-3.5 !text-[12.5px] whitespace-nowrap"
                        >
                          <Check className="w-4 h-4" aria-hidden="true" />
                          <span>
                            {approvingBatch
                              ? 'กำลังอนุมัติ...'
                              : `อนุมัติที่เลือก (${selectedBatchItemIds.length.toLocaleString('th-TH')})`}
                          </span>
                        </button>
                      </div>
                    )}
                </div>

                {/* Diff Summary Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2.5">
                  <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                    <div className="text-[11px] text-[var(--iw-text-secondary)]">ทั้งหมด</div>
                    <div className="font-mono font-bold text-[16px] text-[var(--iw-text)] tabular-nums">
                      {Number(activeBatch.summary?.total ?? 0).toLocaleString('th-TH')}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-success)]/30">
                    <div className="text-[11px] text-[var(--iw-success-fg)]">ใหม่ (NEW)</div>
                    <div className="font-mono font-bold text-[16px] text-[var(--iw-success-fg)] tabular-nums">
                      {Number(activeBatch.summary?.newCount ?? 0).toLocaleString('th-TH')}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-primary)]/30">
                    <div className="text-[11px] text-[var(--iw-primary-deep)]">เปลี่ยน (CHANGED)</div>
                    <div className="font-mono font-bold text-[16px] text-[var(--iw-primary-deep)] tabular-nums">
                      {Number(activeBatch.summary?.changedCount ?? 0).toLocaleString('th-TH')}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-warning)]/35">
                    <div className="text-[11px] text-[var(--iw-warning-fg)]">ติดเวร/งวด (CONFLICT)</div>
                    <div className="font-mono font-bold text-[16px] text-[var(--iw-warning-fg)] tabular-nums">
                      {Number(activeBatch.summary?.conflictCount ?? 0).toLocaleString('th-TH')}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-warning)]/30">
                    <div className="text-[11px] text-[var(--iw-warning-fg)]">หายจากต้นทาง (คงเดิม)</div>
                    <div className="font-mono font-bold text-[16px] text-[var(--iw-warning-fg)] tabular-nums">
                      {Number(activeBatch.summary?.cancelledCount ?? 0).toLocaleString('th-TH')}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                    <div className="text-[11px] text-[var(--iw-text-secondary)]">ซ้ำเดิม</div>
                    <div className="font-mono font-bold text-[16px] text-[var(--iw-text-secondary)] tabular-nums">
                      {Number(activeBatch.summary?.duplicateCount ?? 0).toLocaleString('th-TH')}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-danger)]/30">
                    <div className="text-[11px] text-[var(--iw-danger-fg)]">ไม่ถูกต้อง</div>
                    <div className="font-mono font-bold text-[16px] text-[var(--iw-danger-fg)] tabular-nums">
                      {Number(activeBatch.summary?.invalidCount ?? 0).toLocaleString('th-TH')}
                    </div>
                  </div>
                </div>

                {selectedManualProtectedCount > 0 && (
                  <div className="p-3 rounded-lg bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[12.5px] text-[var(--iw-warning-fg)]">
                    <div className="flex items-start gap-2">
                      <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-[var(--iw-warning)]" aria-hidden="true" />
                      <span>
                        มี <strong>{selectedManualProtectedCount.toLocaleString('th-TH')}</strong> รายการที่ตรงกับวันหยุดซึ่ง HR เพิ่มหรืออนุมัติไว้ด้วยตนเอง — ระบบจะไม่เขียนทับโดยอัตโนมัติและจะไม่คำนวณเวรย้อนหลังเอง
                      </span>
                    </div>
                    <label className="inline-flex items-center gap-2 font-semibold text-[var(--iw-text)] shrink-0 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowOverwriteManual}
                        onChange={(e) => setAllowOverwriteManual(e.target.checked)}
                        className="w-4 h-4 rounded border-[var(--iw-border-strong)] accent-[var(--iw-primary)]"
                      />
                      <span>ยืนยันอนุญาตให้เขียนทับวันหยุดที่เพิ่มด้วยตนเอง</span>
                    </label>
                  </div>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="his-table">
                  <thead>
                    <tr>
                      <th className="w-10 text-center">
                        <input
                          type="checkbox"
                          aria-label="เลือกทุกรายการที่อนุมัติได้"
                          disabled={approvableBatchItems.length === 0}
                          checked={
                            approvableBatchItems.length > 0 &&
                            approvableBatchItems.every((i) => selectedBatchItemIds.includes(i.id))
                          }
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedBatchItemIds(approvableBatchItems.map((i) => i.id));
                            } else {
                              setSelectedBatchItemIds([]);
                            }
                          }}
                          className="w-4 h-4 rounded border-[var(--iw-border-strong)] accent-[var(--iw-primary)]"
                        />
                      </th>
                      <th>วันที่</th>
                      <th>ชื่อวันหยุด</th>
                      <th>ประเภท / ขอบเขต / นโยบาย</th>
                      <th>สถานะ Diff</th>
                      <th>รายละเอียด / ความขัดแย้ง</th>
                      <th>สถานะอนุมัติ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeBatch.items.map((item) => {
                      const badge = diffStatusBadgeProps(item.diffStatus);
                      const checked = selectedBatchItemIds.includes(item.id);
                      return (
                        <tr key={item.id}>
                          <td className="text-center">
                            <input
                              type="checkbox"
                              disabled={!item.canApprove || approvingBatch}
                              checked={checked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setSelectedBatchItemIds((prev) => [...prev, item.id]);
                                } else {
                                  setSelectedBatchItemIds((prev) =>
                                    prev.filter((id) => id !== item.id)
                                  );
                                }
                              }}
                              className="w-4 h-4 rounded border-[var(--iw-border-strong)] accent-[var(--iw-primary)] disabled:opacity-40"
                            />
                          </td>
                          <td className="whitespace-nowrap">
                            <div className="font-semibold text-[var(--iw-text)]">
                              {item.holidayDate ? formatThaiDate(item.holidayDate) : '—'}
                            </div>
                            <div className="font-mono text-[11.5px] text-[var(--iw-text-secondary)] tabular-nums">
                              {item.holidayDate || '—'}
                            </div>
                          </td>
                          <td className="font-semibold text-[var(--iw-text)]">{item.holidayName || '—'}</td>
                          <td className="text-[12.5px] text-[var(--iw-text-secondary)]">
                            <div>
                              {item.category} · {SCOPE_LABELS[item.scopeType] || item.scopeType}
                              {item.departmentName ? ` (${item.departmentName})` : ''}
                              {item.personId ? ` (${item.personId})` : ''}
                            </div>
                            <div className="font-mono text-[11.5px] text-[var(--iw-primary-deep)]">
                              {item.overridePolicy}
                            </div>
                          </td>
                          <td>
                            <StatusBadge tone={badge.tone} label={badge.label} compact />
                          </td>
                          <td className="text-[12.5px] text-[var(--iw-text-secondary)] max-w-[260px]">
                            <div className="space-y-1">
                              {item.isManualProtected && (
                                <StatusBadge
                                  tone="warning"
                                  label="คุ้มครองรายการ Manual"
                                  compact
                                />
                              )}
                              <div>
                                {item.errorMessage ? (
                                  <span
                                    className={
                                      item.periodClosed || item.diffStatus === 'INVALID'
                                        ? 'text-[var(--iw-danger-fg)] font-medium'
                                        : 'text-[var(--iw-warning-fg)] font-medium'
                                    }
                                  >
                                    {item.errorMessage}
                                  </span>
                                ) : (
                                  'พร้อมนำเข้า'
                                )}
                              </div>
                            </div>
                          </td>
                          <td>
                            <StatusBadge
                              tone={
                                item.approvalStatus === 'APPROVED'
                                  ? 'success'
                                  : item.approvalStatus === 'REJECTED'
                                    ? 'danger'
                                    : 'warning'
                              }
                              label={
                                item.approvalStatus === 'APPROVED'
                                  ? 'อนุมัติแล้ว'
                                  : item.approvalStatus === 'REJECTED'
                                    ? 'ปฏิเสธแล้ว'
                                    : 'รออนุมัติ'
                              }
                              compact
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          SUB-TAB 3: ซิงค์วันหยุดราชการ (HTTPS Allowlist) & ประวัติการนำเข้า
         ===================================================================== */}
      {subTab === 'SYNC_HISTORY' && (
        <div className="space-y-5">
          {/* Official Gov / Kapook HTTPS Sync Card */}
          <div className="his-surface p-4 sm:p-5 space-y-4">
            <SectionHeader
              title="การซิงค์วันหยุดราชการ (Kapook Holiday Calendar / HTTPS Allowlist)"
              subtitle="ดึงข้อมูลเพื่อตรวจสอบ Diff และรออนุมัติจาก HR เสมอ — ไม่เขียนทับปฏิทินวันหยุดหรือตารางเวรที่จัดไว้แล้วโดยอัตโนมัติ"
              actions={
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={loadSyncAndHistory}
                    disabled={syncLoading}
                    className="ent-btn-secondary"
                  >
                    <RefreshCw
                      className={`w-4 h-4 text-[var(--iw-text-secondary)] ${syncLoading ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>รีเฟรชประวัติ</span>
                  </button>
                  {canEdit && (
                    <button
                      type="button"
                      data-testid="holiday-sync-run-btn"
                      disabled={runningSyncNow}
                      onClick={handleRunSyncNow}
                      className="ent-btn-primary whitespace-nowrap"
                    >
                      <Globe className="w-4 h-4" aria-hidden="true" />
                      <span>
                        {runningSyncNow
                          ? 'กำลังดึงและตรวจสอบ...'
                          : syncSourceAdapter === 'KAPOOK_HOLIDAY_CALENDAR'
                            ? `ซิงค์วันหยุด Kapook (พ.ศ. ${kapookTargetYearBe})`
                            : urlDiagnostic.ready
                              ? 'ซิงค์และสร้างชุดตรวจสอบตอนนี้'
                              : 'ตรวจสอบ / ซิงค์วันหยุด (ต้องตั้งค่า URL ก่อน)'}
                      </span>
                    </button>
                  )}
                </div>
              }
            />

            {/* Source Adapter Switcher */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                data-testid="holiday-sync-source-kapook"
                onClick={() => {
                  setSyncSourceAdapter('KAPOOK_HOLIDAY_CALENDAR');
                  setSyncNotice(null);
                }}
                className={`h-9 px-3.5 rounded-lg text-[13px] font-semibold border transition-colors cursor-pointer ${
                  syncSourceAdapter === 'KAPOOK_HOLIDAY_CALENDAR'
                    ? 'bg-[var(--iw-primary)] text-white border-[var(--iw-primary)]'
                    : 'bg-[var(--iw-surface)] text-[var(--iw-primary-deep)] border-[var(--iw-border-strong)] hover:bg-[var(--iw-surface-hover)]'
                }`}
              >
                Kapook Holiday Calendar (ค่าเริ่มต้น · ปี พ.ศ. อัตโนมัติ)
              </button>
              <button
                type="button"
                data-testid="holiday-sync-source-custom"
                onClick={() => {
                  setSyncSourceAdapter('CUSTOM_OFFICIAL_URL');
                  setSyncNotice(null);
                }}
                className={`h-9 px-3.5 rounded-lg text-[13px] font-semibold border transition-colors cursor-pointer ${
                  syncSourceAdapter === 'CUSTOM_OFFICIAL_URL'
                    ? 'bg-[var(--iw-primary)] text-white border-[var(--iw-primary)]'
                    : 'bg-[var(--iw-surface)] text-[var(--iw-primary-deep)] border-[var(--iw-border-strong)] hover:bg-[var(--iw-surface-hover)]'
                }`}
              >
                URL ราชการกำหนดเอง (JSON / CSV HTTPS)
              </button>
            </div>

            {syncSourceAdapter === 'KAPOOK_HOLIDAY_CALENDAR' ? (
              <div className="space-y-4">
                {/* Kapook Source Status & Auto-Generated BE URL */}
                <div
                  data-testid="holiday-kapook-source-panel"
                  className="p-4 rounded-xl border border-[var(--iw-border)] bg-[var(--iw-surface-2)] space-y-3"
                >
                  <div
                    data-testid="holiday-sync-status-card"
                    className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--iw-border)]"
                  >
                    <div className="space-y-0.5">
                      <div className="text-[14px] font-bold text-[var(--iw-text)] flex flex-wrap items-center gap-2">
                        <span>แหล่งข้อมูล: {kapookDefaultMeta.sourceName}</span>
                        <StatusBadge
                          tone="info"
                          label={`${kapookDefaultMeta.classification} (${kapookDefaultMeta.sourceType})`}
                          compact
                        />
                      </div>
                      <div className="text-[12px] text-[var(--iw-text-secondary)]">
                        ดึงเฉพาะวันหยุดราชการ (คัดกรองวันหยุดธนาคารอย่างเดียวออกอัตโนมัติ) และส่งเข้าตาราง Diff เพื่อรอ HR อนุมัติ
                      </div>
                    </div>
                    <StatusBadge
                      tone={
                        syncLastInfo?.lastStatus === 'UNAVAILABLE'
                          ? 'warning'
                          : syncLastInfo?.lastStatus === 'STAGED_PENDING_APPROVAL'
                            ? 'success'
                            : 'info'
                      }
                      label={
                        syncLastInfo?.lastStatus === 'STAGED_PENDING_APPROVAL'
                          ? 'เชื่อมต่อได้ · รอ HR อนุมัติ'
                          : syncLastInfo?.lastStatus === 'UNAVAILABLE'
                            ? `ขัดข้อง (${syncLastInfo.lastReasonCode || 'UNAVAILABLE'})`
                            : 'พร้อมดึงข้อมูลจาก Kapook'
                      }
                      compact
                    />
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div>
                      <label
                        htmlFor="holiday-kapook-year-select"
                        className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1"
                      >
                        ปี พ.ศ. ที่ต้องการตรวจสอบ (สร้าง URL อัตโนมัติ)
                      </label>
                      <select
                        id="holiday-kapook-year-select"
                        data-testid="holiday-kapook-year-select"
                        value={syncTargetYearCe}
                        onChange={(e) => setSyncTargetYearCe(e.target.value)}
                        className="ent-input w-full"
                      >
                        {[
                          String(Number(initialBkk.currentYear) - 1),
                          initialBkk.currentYear,
                          String(Number(initialBkk.currentYear) + 1),
                          String(Number(initialBkk.currentYear) + 2),
                        ].map((y) => (
                          <option key={y} value={y}>
                            พ.ศ. {Number(y) + 543} ({y})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="md:col-span-2">
                      <label
                        htmlFor="holiday-kapook-generated-url"
                        className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1"
                      >
                        URL อ้างอิงสำหรับปี พ.ศ. {kapookTargetYearBe} (สร้างอัตโนมัติ · อนุญาตเฉพาะ {kapookDefaultMeta.allowedHostname})
                      </label>
                      <input
                        id="holiday-kapook-generated-url"
                        data-testid="holiday-kapook-generated-url"
                        type="text"
                        readOnly
                        value={kapookGeneratedUrl}
                        className="ent-input w-full font-mono text-[12.5px] text-[var(--iw-primary-deep)]"
                      />
                    </div>
                  </div>

                  {/* Connection Telemetry Summary */}
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1">
                    <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                      <div className="text-[11px] text-[var(--iw-text-secondary)]">วันที่ตรวจสอบล่าสุด</div>
                      <div className="text-[12.5px] font-semibold text-[var(--iw-text)] mt-0.5">
                        {syncLastInfo?.lastRunAt ? formatThaiDateTime(syncLastInfo.lastRunAt) : 'ยังไม่เคยตรวจสอบ'}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                      <div className="text-[11px] text-[var(--iw-text-secondary)]">วันหยุดราชการที่พบ</div>
                      <div className="font-mono font-bold text-[15px] text-[var(--iw-text)] tabular-nums mt-0.5">
                        {syncLastInfo?.itemsFound !== null && syncLastInfo?.itemsFound !== undefined
                          ? `${syncLastInfo.itemsFound.toLocaleString('th-TH')} วัน`
                          : '—'}
                      </div>
                      {syncLastInfo?.excludedBankOnlyCount !== null &&
                        syncLastInfo?.excludedBankOnlyCount !== undefined && (
                          <div className="text-[11px] text-[var(--iw-text-secondary)]">
                            คัดออก (เฉพาะธนาคาร): {syncLastInfo.excludedBankOnlyCount.toLocaleString('th-TH')} วัน
                          </div>
                        )}
                    </div>
                    <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)] col-span-2">
                      <div className="text-[11px] text-[var(--iw-text-secondary)]">ผลการตรวจรายการซ้ำและเปลี่ยนแปลง (ล่าสุด)</div>
                      {syncLastInfo?.duplicateCheck ? (
                        <div className="font-mono text-[12px] text-[var(--iw-text)] mt-0.5 tabular-nums">
                          ใหม่ {syncLastInfo.duplicateCheck.newCount} · เปลี่ยน{' '}
                          {syncLastInfo.duplicateCheck.changedCount} · ซ้ำเดิม{' '}
                          {syncLastInfo.duplicateCheck.duplicateCount} · ติดเวร{' '}
                          {syncLastInfo.duplicateCheck.conflictCount} · หายจากต้นทาง{' '}
                          {syncLastInfo.duplicateCheck.cancelledCount}
                        </div>
                      ) : (
                        <div className="text-[12.5px] text-[var(--iw-text-secondary)] mt-0.5">
                          กดปุ่มซิงค์เพื่อเปรียบเทียบกับปฏิทินโรงพยาบาล
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Mandatory External Reference Disclaimer */}
                <div
                  data-testid="holiday-kapook-disclaimer"
                  className="p-3.5 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/30 text-[12.5px] text-[var(--iw-warning-fg)] flex items-start gap-2.5"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[var(--iw-warning)]" aria-hidden="true" />
                  <div className="space-y-1">
                    <div className="font-bold">
                      แหล่งข้อมูลอ้างอิงภายนอก ({KAPOOK_HOLIDAY_CLASSIFICATION}) — ต้องให้ HR ตรวจสอบก่อนอนุมัติ
                    </div>
                    <p className="leading-relaxed">
                      {kapookDefaultMeta.disclaimerThai ||
                        'ข้อมูลจาก Kapook Holiday Calendar เป็นข้อมูลอ้างอิงภายนอก ไม่ใช่ประกาศราชกิจจานุเบกษาโดยตรง ระบบจะไม่บันทึกหรือแก้ไขปฏิทินวันหยุดโรงพยาบาลและตารางเวรจนกว่า HR จะตรวจสอบและกดอนุมัติ'}
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <>
                {/* Clear Sync Configuration Status & Remediation Guide */}
                <div
                  data-testid="holiday-sync-status-card"
                  className={`p-3.5 rounded-xl border text-[12.5px] space-y-2 ${
                    urlDiagnostic.tone === 'success'
                      ? 'bg-[var(--iw-success-soft)] border-[var(--iw-success)]/30 text-[var(--iw-success-fg)]'
                      : urlDiagnostic.tone === 'danger'
                        ? 'bg-[var(--iw-danger-soft)] border-[var(--iw-danger)]/30 text-[var(--iw-danger-fg)]'
                        : 'bg-[var(--iw-warning-soft)] border-[var(--iw-warning)]/30 text-[var(--iw-warning-fg)]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-[13.5px] flex items-center gap-2">
                      {urlDiagnostic.tone === 'success' ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                      ) : urlDiagnostic.tone === 'danger' ? (
                        <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                      ) : (
                        <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                      )}
                      <span>{urlDiagnostic.title}</span>
                    </div>
                    <StatusBadge tone={urlDiagnostic.tone} label={urlDiagnostic.badgeLabel} compact />
                  </div>
                  <p className="leading-relaxed">{urlDiagnostic.message}</p>
                  <div className="text-[12px] bg-[var(--iw-surface)]/90 rounded-lg px-3 py-2 border border-[var(--iw-border)] text-[var(--iw-text)] space-y-1">
                    <div>
                      <strong>แนวทางดำเนินการ:</strong> {urlDiagnostic.remediation}
                    </div>
                    {canEdit && !isAdmin && (
                      <div className="text-[var(--iw-primary-deep)]">
                        <strong>สิทธิ์เจ้าหน้าที่ HR (RESPONSIBLE_STAFF):</strong> สามารถกรอก URL ไฟล์ JSON/CSV แบบ HTTPS จากโดเมนราชการที่อนุญาตด้านล่าง แล้วกดปุ่มตรวจสอบเพื่อสร้างชุด Diff รออนุมัติได้ทันที (การบันทึก URL ค่าเริ่มต้นถาวรสงวนสิทธิ์เฉพาะผู้ดูแลระบบ ADMIN)
                      </div>
                    )}
                  </div>
                  {!urlDiagnostic.ready && (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={() => syncUrlInputRef.current?.focus()}
                        className="ent-btn-secondary !min-h-8 !h-8 !px-3 !text-[12px]"
                      >
                        <Globe className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>ไปกรอก URL แหล่งข้อมูลราชการ (HTTPS)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSubTab('IMPORT_DIFF')}
                        className="ent-btn-secondary !min-h-8 !h-8 !px-3 !text-[12px]"
                      >
                        <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>ไปยังหน้านำเข้าไฟล์ Excel / CSV เพื่อตรวจสอบ Diff</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Allowlist & Safety Policy Banner */}
                <div className="p-3 rounded-xl bg-[var(--iw-primary-soft)]/70 border border-[var(--iw-primary)]/25 text-[12.5px] text-[var(--iw-primary-deep)] flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-[var(--iw-primary)]" aria-hidden="true" />
                  <div className="space-y-1">
                    <div className="font-semibold">
                      โดเมนราชการที่อนุญาต (Strict HTTPS Allowlist &amp; Block Private IP):
                    </div>
                    <div className="font-mono text-[12px] text-[var(--iw-text)] flex flex-wrap gap-1.5">
                      {syncAllowedDomains.map((dom) => (
                        <span
                          key={dom}
                          className="px-2 py-0.5 rounded bg-[var(--iw-surface)] border border-[var(--iw-border)]"
                        >
                          {dom}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              </>
            )}

            {syncNotice && (
              <div
                data-testid="holiday-sync-notice"
                role="alert"
                className={`p-3.5 rounded-xl border text-[13px] flex items-start justify-between gap-3 ${
                  syncNotice.tone === 'warning'
                    ? 'bg-[var(--iw-warning-soft)] border-[var(--iw-warning)]/35 text-[var(--iw-warning-fg)]'
                    : syncNotice.tone === 'danger'
                      ? 'bg-[var(--iw-danger-soft)] border-[var(--iw-danger)]/30 text-[var(--iw-danger-fg)]'
                      : 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)]/25 text-[var(--iw-primary-deep)]'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  {syncNotice.tone === 'warning' ? (
                    <Info className="w-4 h-4 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  )}
                  <div>
                    <div className="font-bold">{syncNotice.title}</div>
                    <p className="mt-0.5">{syncNotice.message}</p>
                    {syncNotice.honestLimitation && (
                      <button
                        type="button"
                        onClick={() => setSubTab('IMPORT_DIFF')}
                        className="mt-2 ent-btn-secondary !min-h-8 !h-8 !px-3 !text-[12px]"
                      >
                        <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>ไปยังหน้านำเข้าไฟล์ Excel / CSV เพื่อตรวจสอบ Diff</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {syncSourceAdapter === 'CUSTOM_OFFICIAL_URL' && (
              <form onSubmit={handleSaveSyncSettings} className="space-y-3 pt-3 border-t border-[var(--iw-border)]">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                      ปีเป้าหมายสำหรับการดึงข้อมูล
                    </label>
                    <select
                      value={syncTargetYearCe}
                      onChange={(e) => setSyncTargetYearCe(e.target.value)}
                      className="ent-input w-full"
                    >
                      {[
                        String(Number(initialBkk.currentYear) - 1),
                        initialBkk.currentYear,
                        String(Number(initialBkk.currentYear) + 1),
                      ].map((y) => (
                        <option key={y} value={y}>
                          พ.ศ. {Number(y) + 543} ({y})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                      ชื่อแหล่งข้อมูล (Source Name)
                    </label>
                    <input
                      type="text"
                      value={syncSourceName}
                      onChange={(e) => setSyncSourceName(e.target.value)}
                      disabled={!isAdmin && !canEdit}
                      className="ent-input w-full"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label
                      htmlFor="holiday-sync-source-url"
                      className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1"
                    >
                      Official HTTPS Endpoint URL (เฉพาะ URL ไฟล์ JSON / CSV โดยตรง จากโดเมนที่อนุญาต)
                    </label>
                    <input
                      id="holiday-sync-source-url"
                      ref={syncUrlInputRef}
                      type="url"
                      value={syncSourceUrl}
                      onChange={(e) => setSyncSourceUrl(e.target.value)}
                      disabled={!canEdit && !isAdmin}
                      aria-describedby="holiday-sync-url-hint"
                      placeholder="https://data.go.th/dataset/.../holidays.json (ยังไม่ตั้งค่าค่าเริ่มต้น)"
                      className="ent-input w-full font-mono text-[12.5px]"
                    />
                    <div
                      id="holiday-sync-url-hint"
                      className={`mt-1 text-[11.5px] ${
                        urlDiagnostic.tone === 'danger'
                          ? 'text-[var(--iw-danger-fg)] font-medium'
                          : urlDiagnostic.tone === 'success'
                            ? 'text-[var(--iw-success-fg)] font-medium'
                            : 'text-[var(--iw-text-secondary)]'
                      }`}
                    >
                      {urlDiagnostic.ready
                        ? 'URL ถูกต้องตามเกณฑ์ HTTPS Allowlist — พร้อมกดปุ่ม "ซิงค์และสร้างชุดตรวจสอบตอนนี้"'
                        : `${urlDiagnostic.code}: ${urlDiagnostic.message}`}
                    </div>
                  </div>
                </div>

                {isAdmin && (
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--iw-border)]/70">
                    <div className="flex flex-wrap items-center gap-4">
                      <label className="inline-flex items-center gap-2 text-[13px] font-medium text-[var(--iw-text)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={syncIsEnabled}
                          onChange={(e) => setSyncIsEnabled(e.target.checked)}
                          className="w-4 h-4 rounded border-[var(--iw-border-strong)] accent-[var(--iw-primary)]"
                        />
                        <span>เปิดใช้งานการตั้งค่าแหล่งซิงค์ราชการ</span>
                      </label>

                      <select
                        aria-label="ความถี่การตรวจสอบ"
                        value={syncFrequency}
                        onChange={(e) =>
                          setSyncFrequency(e.target.value as 'MANUAL' | 'WEEKLY' | 'MONTHLY')
                        }
                        className="ent-input !min-h-9 h-9 w-auto text-[13px]"
                      >
                        <option value="MANUAL">ตรวจสอบด้วยตนเอง (MANUAL)</option>
                        <option value="WEEKLY">รายสัปดาห์ (WEEKLY)</option>
                        <option value="MONTHLY">รายเดือน (MONTHLY)</option>
                      </select>
                    </div>

                    <button
                      type="submit"
                      disabled={savingSyncSettings}
                      className="ent-btn-secondary !min-h-9 h-9 px-3.5 text-[13px]"
                    >
                      {savingSyncSettings ? 'กำลังบันทึก...' : 'บันทึกการตั้งค่าซิงค์ (Admin)'}
                    </button>
                  </div>
                )}

                {syncLastInfo?.lastMessage && (
                  <div className="text-[12px] text-[var(--iw-text-secondary)] pt-1">
                    สถานะล่าสุด:{' '}
                    <strong className="text-[var(--iw-text)]">{syncLastInfo.lastStatus || '—'}</strong> ·{' '}
                    {syncLastInfo.lastMessage}
                    {syncLastInfo.lastRunAt ? ` (${formatThaiDateTime(syncLastInfo.lastRunAt)})` : ''}
                  </div>
                )}
              </form>
            )}
          </div>

          {/* Import Batches History Table */}
          <div className="his-surface overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 bg-[var(--iw-surface-2)] border-b border-[var(--iw-border)] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                <h3 className="text-[15px] font-bold text-[var(--iw-text)]">
                  ประวัติชุดนำเข้าและตรวจสอบ Diff วันหยุด ({batchesHistory.length.toLocaleString('th-TH')})
                </h3>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="his-table">
                <thead>
                  <tr>
                    <th>ชุดที่</th>
                    <th>ช่องทาง / แหล่งที่มา</th>
                    <th>ปี ค.ศ.</th>
                    <th>สรุป Diff (ใหม่/เปลี่ยน/ติดเวร/ไม่ผ่าน)</th>
                    <th>สถานะอนุมัติ</th>
                    <th>ผู้สร้าง / ผู้อนุมัติ</th>
                    <th className="text-right">ตรวจสอบ</th>
                  </tr>
                </thead>
                <tbody>
                  {batchesHistory.length === 0 ? (
                    <TableEmptyState
                      colSpan={7}
                      title="ยังไม่มีประวัติการนำเข้าวันหยุดเป็นชุด"
                    />
                  ) : (
                    batchesHistory.map((b) => {
                      const sb = batchStatusBadgeProps(String(b.status || ''));
                      return (
                        <tr key={b.id}>
                          <td className="font-mono font-bold text-[var(--iw-primary-deep)]">#{b.id}</td>
                          <td>
                            <div className="font-semibold text-[var(--iw-text)]">{b.source_name}</div>
                            <div className="text-[11.5px] text-[var(--iw-text-secondary)]">
                              {b.source_type}
                              {b.announcement_ref ? ` · อ้างอิง: ${b.announcement_ref}` : ''}
                            </div>
                          </td>
                          <td className="font-mono tabular-nums">{b.target_year_ce}</td>
                          <td className="font-mono text-[12px] tabular-nums">
                            รวม {b.total_items} · ใหม่ {b.new_count} · เปลี่ยน {b.changed_count} ·
                            ติดเวร {b.conflict_count} · ไม่ผ่าน {b.invalid_count}
                          </td>
                          <td>
                            <StatusBadge tone={sb.tone} label={sb.label} compact />
                          </td>
                          <td className="text-[12px] text-[var(--iw-text-secondary)]">
                            <div>สร้าง: {b.created_by}</div>
                            {b.approved_by && <div>ดำเนินการ: {b.approved_by}</div>}
                          </td>
                          <td className="text-right">
                            <button
                              type="button"
                              onClick={() => loadBatchDetails(Number(b.id), true)}
                              className="ent-btn-secondary !min-h-8 h-8 !px-2.5 !text-[12px]"
                            >
                              <Eye className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                              <span>เปิดดู Diff</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Official Sync Run Logs */}
          <div className="his-surface overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 bg-[var(--iw-surface-2)] border-b border-[var(--iw-border)]">
              <h3 className="text-[15px] font-bold text-[var(--iw-text)]">
                บันทึกความพยายามเชื่อมต่อแหล่งข้อมูลราชการ ({syncRunsHistory.length.toLocaleString('th-TH')})
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="his-table">
                <thead>
                  <tr>
                    <th>เวลา</th>
                    <th>โหมด</th>
                    <th>URL เป้าหมาย</th>
                    <th>ผลลัพธ์ / Reason Code</th>
                    <th>ข้อความจากระบบ</th>
                  </tr>
                </thead>
                <tbody>
                  {syncRunsHistory.length === 0 ? (
                    <TableEmptyState
                      colSpan={5}
                      title="ยังไม่มีประวัติการสั่งซิงค์จากแหล่งข้อมูลราชการ"
                    />
                  ) : (
                    syncRunsHistory.map((r) => (
                      <tr key={r.id}>
                        <td className="text-[12px] text-[var(--iw-text-secondary)] whitespace-nowrap">
                          {r.created_at ? formatThaiDateTime(r.created_at) : '—'}
                        </td>
                        <td className="font-mono text-[12px]">{r.trigger_mode}</td>
                        <td className="font-mono text-[12px] max-w-[220px] truncate">
                          {r.source_url || '—'}
                        </td>
                        <td>
                          <StatusBadge
                            tone={
                              r.status === 'STAGED_PENDING_APPROVAL'
                                ? 'success'
                                : 'warning'
                            }
                            label={`${r.status}${r.reason_code ? ` (${r.reason_code})` : ''}`}
                            compact
                          />
                        </td>
                        <td className="text-[12.5px] text-[var(--iw-text-secondary)] max-w-[340px]">
                          {r.message}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Holiday Modal */}
      <SharedModal
        open={formModalOpen}
        onClose={() => !saving && setFormModalOpen(false)}
        kickerText="ปฏิทินวันหยุดโรงพยาบาล"
        title={editingHoliday ? 'แก้ไขข้อมูลวันหยุดโรงพยาบาล' : 'เพิ่มวันหยุดโรงพยาบาลใหม่'}
        maxWidthClass="max-w-lg"
        isDirty={
          editingHoliday
            ? Boolean(
                holidayName !== String(editingHoliday.holiday_name || '') ||
                  holidayDate !== String(editingHoliday.holiday_date || '').slice(0, 10) ||
                  notes !== String(editingHoliday.notes || '')
              )
            : Boolean(holidayName.trim() || notes.trim() || personId.trim())
        }
      >
        <form onSubmit={handleSaveHoliday} className="space-y-4">
          {formError && (
            <div className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/30 text-[13px] text-[var(--iw-danger-fg)] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
                วันที่ <RequiredMark />
              </label>
              <input
                type="date"
                required
                value={holidayDate}
                onChange={(e) => setHolidayDate(e.target.value)}
                className="ent-input w-full"
              />
            </div>
            <div>
              <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
                ประเภทวันหยุด <RequiredMark />
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="ent-input w-full"
              >
                {FORM_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
              ชื่อวันหยุด <RequiredMark />
            </label>
            <input
              type="text"
              required
              value={holidayName}
              onChange={(e) => setHolidayName(e.target.value)}
              placeholder="เช่น วันขึ้นปีใหม่, วันหยุดประกาศโรงพยาบาล"
              className="ent-input w-full"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
                ขอบเขตผลบังคับ <RequiredMark />
              </label>
              <select
                value={scopeType}
                onChange={(e) => setScopeType(e.target.value as 'ALL' | 'DEPARTMENT' | 'PERSON')}
                className="ent-input w-full"
              >
                <option value="ALL">ทั้งโรงพยาบาล (ALL)</option>
                <option value="DEPARTMENT">เฉพาะหน่วยงาน (DEPARTMENT)</option>
                <option value="PERSON">เฉพาะบุคลากร (PERSON)</option>
              </select>
            </div>

            <div>
              <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
                นโยบายการจัดเวร <RequiredMark />
              </label>
              <select
                value={overridePolicy}
                onChange={(e) =>
                  setOverridePolicy(e.target.value as 'EXEMPT' | 'WORK_WITH_OT' | 'MANDATORY_SHIFT')
                }
                className="ent-input w-full"
              >
                <option value="EXEMPT">ยกเว้นเวรอัตโนมัติ (EXEMPT)</option>
                <option value="WORK_WITH_OT">ปฏิบัติงาน/คิด OT (WORK_WITH_OT)</option>
                <option value="MANDATORY_SHIFT">ต้องขึ้นเวรตามปกติ (MANDATORY_SHIFT)</option>
              </select>
            </div>
          </div>

          {scopeType === 'DEPARTMENT' && (
            <div>
              <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
                เลือกกลุ่มงาน / หน่วยงาน <RequiredMark />
              </label>
              <select
                required
                value={departmentName}
                onChange={(e) => setDepartmentName(e.target.value)}
                className="ent-input w-full"
              >
                <option value="">-- เลือกหน่วยงาน --</option>
                {departments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
          )}

          {scopeType === 'PERSON' && (
            <div>
              <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
                เลือกบุคลากร <RequiredMark />
              </label>
              <select
                required
                value={personId}
                onChange={(e) => setPersonId(e.target.value)}
                className="ent-input w-full"
              >
                <option value="">-- เลือกบุคลากร --</option>
                {personnel.map((p) => (
                  <option key={p.person_id} value={p.person_id}>
                    {p.person_id} · {p.full_name} ({p.department_name || '-'})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
              หมายเหตุเพิ่มเติม
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="คำอธิบายหรือเลขที่คำสั่งโรงพยาบาล..."
              className="ent-input w-full py-2"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-[var(--iw-border)]">
            <button
              type="button"
              onClick={() => setFormModalOpen(false)}
              disabled={saving}
              className="ent-btn-secondary"
            >
              ยกเลิก
            </button>
            <button type="submit" disabled={saving} className="ent-btn-primary">
              {saving ? 'กำลังบันทึก...' : 'บันทึกวันหยุด'}
            </button>
          </div>
        </form>
      </SharedModal>

      {/* Reject Batch Modal */}
      <SharedModal
        open={rejectModalOpen}
        onClose={() => !rejectingBatch && setRejectModalOpen(false)}
        kickerText="ชุดตรวจสอบนำเข้าวันหยุด"
        title={`ปฏิเสธชุดนำเข้าวันหยุด #${activeBatch?.batchId || ''}`}
        maxWidthClass="max-w-md"
        isDirty={Boolean(rejectReason.trim())}
      >
        <form onSubmit={handleRejectBatch} className="space-y-4">
          <div>
            <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
              เหตุผลการปฏิเสธ <RequiredMark />
            </label>
            <textarea
              rows={3}
              required
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="ระบุเหตุผลที่ปฏิเสธชุดข้อมูลวันหยุดนี้..."
              className="ent-input w-full py-2"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-[var(--iw-border)]">
            <button
              type="button"
              onClick={() => setRejectModalOpen(false)}
              disabled={rejectingBatch}
              className="ent-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={rejectingBatch}
              className="ent-btn-danger"
            >
              {rejectingBatch ? 'กำลังปฏิเสธ...' : 'ยืนยันปฏิเสธชุดนี้'}
            </button>
          </div>
        </form>
      </SharedModal>

      {/* Impact Preview & Reprocess Modal */}
      <SharedModal
        open={Boolean(impactTarget)}
        onClose={() => !reprocessing && setImpactTarget(null)}
        kickerText="วิเคราะห์ผลกระทบวันหยุดต่อตารางเวรและเวลาปฏิบัติงาน"
        title={
          impactTarget
            ? `${impactTarget.holiday_name} (${formatThaiDate(impactTarget.holiday_date)})`
            : ''
        }
        maxWidthClass="max-w-xl"
      >
        <div className="space-y-4">
          {impactLoading ? (
            <TableLoadingSkeleton rows={3} cols={3} />
          ) : impactError ? (
            <div className="p-3.5 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/30 text-[13.5px] text-[var(--iw-danger-fg)] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{impactError}</span>
            </div>
          ) : impactData ? (
            <>
              {impactData.periodClosed && (
                <div className="p-3.5 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/30 text-[13px] text-[var(--iw-danger-fg)] flex items-start gap-2">
                  <Lock className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    งวดเดือน {impactData.periodYm} ปิดรอบบัญชีเวลาแล้ว จึงไม่สามารถสั่งประมวลผลเวลาใหม่ในวันนี้ได้
                  </span>
                </div>
              )}

              <div className="grid grid-cols-3 gap-3 border border-[var(--iw-border)] rounded-xl divide-x divide-[var(--iw-border)] bg-[var(--iw-surface-2)]">
                <div className="p-3.5">
                  <div className="text-[12px] text-[var(--iw-text-secondary)]">รายการลงเวลาที่เกี่ยวข้อง</div>
                  <div className="text-[20px] font-bold font-mono text-[var(--iw-text)] tabular-nums mt-0.5">
                    {Number(impactData.affectedAttendanceCount ?? 0).toLocaleString('th-TH')}
                  </div>
                </div>
                <div className="p-3.5">
                  <div className="text-[12px] text-[var(--iw-text-secondary)]">เวรที่จัดไว้แล้ว</div>
                  <div className="text-[20px] font-bold font-mono text-[var(--iw-primary-deep)] tabular-nums mt-0.5">
                    {Number(impactData.explicitShiftAssignmentCount ?? 0).toLocaleString('th-TH')}
                  </div>
                </div>
                <div className="p-3.5">
                  <div className="text-[12px] text-[var(--iw-text-secondary)]">HR ตรวจแล้ว</div>
                  <div className="text-[20px] font-bold font-mono text-[var(--iw-success-fg)] tabular-nums mt-0.5">
                    {Number(impactData.reviewedRecordsCount ?? 0).toLocaleString('th-TH')}
                  </div>
                </div>
              </div>

              {Array.isArray(impactData.sampleAffectedAttendance) &&
                impactData.sampleAffectedAttendance.length > 0 && (
                  <div className="border border-[var(--iw-border)] rounded-xl overflow-hidden max-h-60 overflow-y-auto">
                    <table className="his-table">
                      <thead>
                        <tr>
                          <th>บุคลากร</th>
                          <th>หน่วยงาน</th>
                          <th>กะ</th>
                          <th>สถานะ</th>
                        </tr>
                      </thead>
                      <tbody>
                        {impactData.sampleAffectedAttendance.map((a: any) => (
                          <tr key={a.id}>
                            <td className="font-medium text-[var(--iw-text)]">{a.full_name}</td>
                            <td className="text-[12.5px] text-[var(--iw-text-secondary)]">{a.department_name}</td>
                            <td className="font-mono text-[12.5px]">{a.shift_code || '—'}</td>
                            <td className="font-mono text-[12.5px]">{a.status}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

              <div className="flex justify-end gap-2 pt-2 border-t border-[var(--iw-border)]">
                <button
                  type="button"
                  onClick={() => setImpactTarget(null)}
                  disabled={reprocessing}
                  className="ent-btn-secondary"
                >
                  ปิดหน้าต่าง
                </button>
                <button
                  type="button"
                  disabled={!impactData.canReprocess || reprocessing}
                  onClick={handleReprocessHoliday}
                  className="ent-btn-primary"
                >
                  <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {reprocessing ? 'กำลังประมวลผลใหม่...' : 'ยืนยันประมวลผลเวลาใหม่ในวันนี้'}
                  </span>
                </button>
              </div>
            </>
          ) : null}
        </div>
      </SharedModal>

      <ConfirmDialog
        open={Boolean(deactivateTarget)}
        onCancel={() => !deactivating && setDeactivateTarget(null)}
        onConfirm={handleConfirmDeactivate}
        title="ยืนยันการปิดใช้งานวันหยุด"
        description={
          deactivateTarget
            ? `ต้องการปิดใช้งานวันหยุด "${deactivateTarget.holiday_name}" (${formatThaiDate(deactivateTarget.holiday_date)}) ใช่หรือไม่?`
            : ''
        }
        confirmLabel={deactivating ? 'กำลังดำเนินการ...' : 'ยืนยันปิดใช้งาน'}
        cancelLabel="ยกเลิก"
        variant="danger"
        loading={deactivating}
      />
    </div>
  );
}
