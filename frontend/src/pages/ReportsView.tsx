/**
 * ============================================================================
 * ไฟล์: frontend/src/pages/ReportsView.tsx
 * หน้าที่: หน้าจอรายงานสถิติการมาสาย (Lateness Report) และการส่งข้อมูลเข้า HOSOffice (Direct Push)
 * ============================================================================
 */

import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  Download,
  Eye,
  Send,
  FileText,
  Search,
  Lock,
  CheckCircle2,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Clock,
  Users,
  BarChart3,
  FileSpreadsheet,
  Printer,
  X,
} from 'lucide-react';
import {
  apiRequest,
  downloadReportCenterXlsx,
  downloadReportCenterCsv,
  ApiClientError,
  type UserRole,
} from '../services/api.ts';
import {
  ErrorBanner,
  ReviewStatusLabel,
  getAttendanceStatusMeta,
  isKnownAttendanceStatus,
} from '../components/StatusText.tsx';
import {
  PageHeader,
  SectionHeader,
  MetricStrip,
  StatusBadge,
  PeriodFilterBar,
  TablePaginationBar,
  SharedModal,
  TableEmptyState,
  TableLoadingSkeleton,
  ConfirmDialog,
  ProgressDialog,
  SearchableComboBox,
  WorkDateHolidayCell,
  ActiveFilterChips,
  AttendanceAnalyticsHeatmap,
  type FilterChipItem,
  type AnalyticsHeatmapRow,
  type NavViewFilter,
  type PageSizeOption,
  type MetricStripItem,
} from '../components/common/SharedComponents.tsx';
import { useToast } from '../components/common/ToastContext.tsx';
import { PageHelpAction } from '../components/common/ContextualHelp.tsx';
import type { NavViewKey } from '../components/layout/Sidebar.tsx';
import { useDebouncedValue, isAbortError } from '../hooks/useAsyncRequest.ts';
import { useEffectiveDatePolicy } from '../hooks/useEffectiveDatePolicy.ts';
import {
  formatThaiDate,
  formatThaiDateTime,
  resolvePeriodRange,
  getCurrentBangkokDateParts,
  getFiscalYearBeForDate,
  type PeriodMode,
} from '../utils/thaiFormat.ts';

type ReportColumnKind = 'text' | 'code' | 'number' | 'status';

interface ReportColumnMeta {
  kind: ReportColumnKind;
  align: 'left' | 'center' | 'right';
  isAdditive: boolean;
  isNonAdditiveStat: boolean;
  riskTone: 'none' | 'warning' | 'danger';
  decimals: number;
}

const ADDITIVE_NUMERIC_HEADERS = new Set([
  'จำนวนเวร',
  'จำนวนเวรทั้งหมด',
  'เวรทั้งหมด',
  'ครั้งที่สาย',
  'จำนวนครั้งที่มาสาย',
  'ครั้งที่สายรวม',
  'นาทีสายรวม',
  'มาสาย (นาที)',
  'สาย (นาที)',
  'ออกก่อน (นาที)',
  'ไม่สแกน (NO_SCAN)',
  'จำนวน NO_SCAN',
]);

const NON_ADDITIVE_STAT_HEADERS = new Set([
  'จำนวนคนสาย',
  'จำนวนคนที่สาย',
  'นาทีสายเฉลี่ย/ครั้ง',
]);

const CODE_CENTER_HEADERS = new Set([
  'วันที่',
  'วันที่เวร',
  'รหัสบุคลากร',
  'รหัสกะ',
  'กะ',
  'เวลาเข้า',
  'เวลาออก',
  'สแกนเข้า',
  'สแกนออก',
  'ช่วงเวลา',
]);

const STATUS_HEADERS = new Set([
  'สถานะ',
  'สถานะเดิม',
  'สถานะใหม่',
  'สถานะตรวจ HR',
  'ผลตรวจ HR',
]);

function classifyReportColumn(
  header: string,
  sampleRows: Array<Array<string | number>>,
  colIdx: number
): ReportColumnMeta {
  const h = header.trim();

  if (STATUS_HEADERS.has(h)) {
    return {
      kind: 'status',
      align: 'left',
      isAdditive: false,
      isNonAdditiveStat: false,
      riskTone: 'none',
      decimals: 0,
    };
  }

  if (CODE_CENTER_HEADERS.has(h)) {
    return {
      kind: 'code',
      align: 'center',
      isAdditive: false,
      isNonAdditiveStat: false,
      riskTone: 'none',
      decimals: 0,
    };
  }

  const isAdditive = ADDITIVE_NUMERIC_HEADERS.has(h);
  const isNonAdditiveStat = NON_ADDITIVE_STAT_HEADERS.has(h);
  const hasNumericSample = sampleRows.some((r) => typeof r[colIdx] === 'number');

  if (isAdditive || isNonAdditiveStat || hasNumericSample) {
    const riskTone: 'none' | 'warning' | 'danger' = h.includes('NO_SCAN') || h.includes('ไม่สแกน')
      ? 'danger'
      : h.includes('สาย') || h.includes('ออกก่อน')
        ? 'warning'
        : 'none';
    const decimals = h.includes('เฉลี่ย') ? 2 : 0;
    return {
      kind: 'number',
      align: 'right',
      isAdditive,
      isNonAdditiveStat,
      riskTone,
      decimals,
    };
  }

  return {
    kind: 'text',
    align: 'left',
    isAdditive: false,
    isNonAdditiveStat: false,
    riskTone: 'none',
    decimals: 0,
  };
}

export type ReportSemanticTone = 'brand' | 'success' | 'warning' | 'danger';

export interface ReportSummaryCardSpec {
  id: string;
  label: string;
  value: number | string;
  unit: string;
  tone: ReportSemanticTone;
}

export function resolveSummaryMetricTone(metric: string, _idx = 0): ReportSemanticTone {
  const m = metric.toUpperCase();
  if (
    m.includes('NO_SCAN') ||
    m.includes('MISSING_') ||
    m.includes('ขาดสแกน') ||
    m.includes('ไม่สแกน') ||
    m.includes('ไม่พบ') ||
    m.includes('ข้อผิดพลาด') ||
    m.includes('ผิดพลาด') ||
    m.includes('ERROR')
  ) {
    return 'danger';
  }
  if (
    m.includes('สาย') ||
    m.includes('ออกก่อน') ||
    m.includes('รอ HR') ||
    m.includes('รอตรวจ') ||
    m.includes('เฝ้าระวัง') ||
    m.includes('ลาครึ่งวัน') ||
    m.includes('PENDING')
  ) {
    return 'warning';
  }
  if (m.includes('ปกติ') || m.includes('ตรงเวลา') || m.includes('ครบถ้วน') || m.includes('NORMAL')) {
    return 'success';
  }
  return 'brand';
}

export function normalizeReportSummaryCards(
  _reportType: string,
  summaryRows: Array<{ metric: string; value: number | string; unit: string }>
): ReportSummaryCardSpec[] {
  if (!Array.isArray(summaryRows) || summaryRows.length === 0) return [];
  const byMetric = new Map(summaryRows.map((row) => [row.metric.trim(), row]));

  const hasOverviewMetrics =
    byMetric.has('เวรทั้งหมดในช่วงเวลา') || byMetric.has('จำนวนเวรทั้งหมด');

  if (hasOverviewMetrics) {
    const pick = (keys: string[], fallbackUnit: string) => {
      for (const k of keys) {
        const found = byMetric.get(k);
        if (found) return found;
      }
      return { metric: keys[0], value: 0, unit: fallbackUnit };
    };

    const totalShifts = pick(['เวรทั้งหมดในช่วงเวลา', 'จำนวนเวรทั้งหมด'], 'เวร');
    const normalRow = pick(['ลงเวลาปกติ', 'ปกติ (NORMAL)'], 'เวร');
    const lateOccRow = pick(['จำนวนครั้งที่มาสาย', 'มาสายรวม', 'มาสาย'], 'ครั้ง');
    const latePeopleRow = pick(['บุคลากรที่มาสาย'], 'คน');
    const lateMinsRow = pick(['นาทีสายรวม'], 'นาที');
    const missingRow = pick(
      ['ไม่พบ / ขาดสแกน', 'ไม่พบ/ขาดสแกน', 'ไม่สแกน / ขาดสแกนเข้า-ออก'],
      'เวร'
    );

    return [
      {
        id: 'overview-total-shifts',
        label: 'เวรทั้งหมดในช่วงเวลา',
        value: totalShifts.value,
        unit: totalShifts.unit || 'เวร',
        tone: 'brand',
      },
      {
        id: 'overview-normal',
        label: 'ลงเวลาปกติ',
        value: normalRow.value,
        unit: normalRow.unit || 'เวร',
        tone: 'success',
      },
      {
        id: 'overview-late-count',
        label: 'จำนวนครั้งที่มาสาย',
        value: lateOccRow.value,
        unit: lateOccRow.unit || 'ครั้ง',
        tone: 'warning',
      },
      {
        id: 'overview-late-people',
        label: 'บุคลากรที่มาสาย',
        value: latePeopleRow.value,
        unit: latePeopleRow.unit || 'คน',
        tone: 'warning',
      },
      {
        id: 'overview-late-minutes',
        label: 'นาทีสายรวม',
        value: lateMinsRow.value,
        unit: lateMinsRow.unit || 'นาที',
        tone: 'warning',
      },
      {
        id: 'overview-missing-scans',
        label: 'ไม่พบ / ขาดสแกน',
        value: missingRow.value,
        unit: missingRow.unit || 'เวร',
        tone: 'danger',
      },
    ];
  }

  return summaryRows.slice(0, 6).map((row, idx) => ({
    id: `metric-${idx}`,
    label: row.metric,
    value: row.value,
    unit: row.unit,
    tone: resolveSummaryMetricTone(row.metric, idx),
  }));
}

export function splitReportTypeLabel(
  labelThai: string,
  fallbackIndex: number
): { orderCode: string; title: string } {
  const match = String(labelThai || '').match(/^\s*(\d+)\.\s*(.+)$/);
  if (match) {
    return {
      orderCode: match[1].padStart(2, '0'),
      title: match[2].trim(),
    };
  }
  return {
    orderCode: String(fallbackIndex + 1).padStart(2, '0'),
    title: String(labelThai || '').trim(),
  };
}

export function ReportsView({
  mode,
  userRole,
  onNavigate,
  initialFilter,
  embedded = false,
  hideModeSwitcher = false,
}: {
  mode: 'reports' | 'hosofficePush';
  userRole?: UserRole;
  onNavigate?: (view: NavViewKey) => void;
  initialFilter?: NavViewFilter;
  embedded?: boolean;
  hideModeSwitcher?: boolean;
}) {
  const initialBkk = useMemo(() => getCurrentBangkokDateParts(), []);
  const effectivePolicy = useEffectiveDatePolicy();
  const toast = useToast();

  const [workspaceMode, setWorkspaceMode] = useState<'reports' | 'hosofficePush'>(
    userRole === 'GENERAL_USER' ? 'reports' : mode
  );

  useEffect(() => {
    setWorkspaceMode(userRole === 'GENERAL_USER' ? 'reports' : mode);
  }, [mode, userRole]);

  const [periodMode, setPeriodMode] = useState<PeriodMode>('MONTHLY');
  const [dailyDate, setDailyDate] = useState(initialBkk.todayYmd);
  const [monthValue, setMonthValue] = useState(initialBkk.currentYearMonth);
  const [yearValue, setYearValue] = useState(initialBkk.currentYear);
  const [fiscalYear, setFiscalYear] = useState(() =>
    String(
      Math.max(
        effectivePolicy.initialFiscalYearBe,
        getFiscalYearBeForDate(initialBkk.todayYmd)
      )
    )
  );
  const [customFrom, setCustomFrom] = useState(initialBkk.monthStartYmd);
  const [customTo, setCustomTo] = useState(initialBkk.monthEndYmd);
  const [personnelType, setPersonnelType] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [rankSearch, setRankSearch] = useState('');
  const [reportType, setReportType] = useState<string>(
    userRole === 'GENERAL_USER' ? 'OWN_ATTENDANCE' : 'SUMMARY'
  );
  const [exportingFormat, setExportingFormat] = useState<'xlsx' | 'csv' | null>(null);
  const [filterOptions, setFilterOptions] = useState<{
    departments: string[];
    personnelTypes: Array<{ code: string; name: string }>;
  }>({ departments: [], personnelTypes: [] });

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);

  const [reportData, setReportData] = useState<any>(null);
  const [pushHistoryData, setPushHistoryData] = useState<any>(null);
  const [previewBatch, setPreviewBatch] = useState<any>(null);
  const [inspectPayloadModal, setInspectPayloadModal] = useState<any | null>(null);
  const [showTechnicalError, setShowTechnicalError] = useState(false);

  const [confirmPushOpen, setConfirmPushOpen] = useState(false);
  const [pushingLive, setPushingLive] = useState(false);
  const [pushProgressOpen, setPushProgressOpen] = useState(false);
  const [pushStepLabel, setPushStepLabel] = useState('กำลังเตรียมชุดข้อมูลส่งกลับ HOSOffice...');
  const [pushPercent, setPushPercent] = useState<number | null>(null);
  const [pushStatus, setPushStatus] = useState<'RUNNING' | 'SUCCESS' | 'FAILED'>('RUNNING');
  const [pushSummary, setPushSummary] = useState<string | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);

  const [sortColIdx, setSortColIdx] = useState<number | null>(null);
  const [sortDir, setSortDir] = useState<'ASC' | 'DESC'>('DESC');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSizeOption>(25);

  const [pushPage, setPushPage] = useState(1);
  const [pushPageSize, setPushPageSize] = useState<PageSizeOption>(25);

  function formatPushModeLabel(pushMode?: string): string {
    const m = String(pushMode || '').toUpperCase();
    if (m === 'LIVE' || m === 'LIVE_PUSH' || m === 'DIRECT_PUSH') return 'ส่งข้อมูลจริง (Live)';
    if (m === 'DRY_RUN' || m === 'DRY_RUN_PREVIEW' || m === 'PREVIEW') return 'จำลองตรวจข้อมูล (Dry-Run)';
    return pushMode || '—';
  }

  function formatPushStatusLabel(status?: string): string {
    const s = String(status || '').toUpperCase();
    if (s === 'SUCCESS' || s === 'PUSHED') return 'ส่งสำเร็จ';
    if (s === 'FAILED') return 'ไม่สำเร็จ';
    if (s === 'UNKNOWN') return 'รอตรวจสอบสถานะ';
    if (s === 'PREVIEW' || s === 'PREVIEW_READY' || s === 'DRY_RUN') return 'จำลองแล้ว';
    return status || '—';
  }

  const effectiveRange = useMemo(
    () =>
      resolvePeriodRange({
        mode: periodMode,
        dailyDate,
        monthValue,
        yearValue,
        fiscalYear,
        customFrom,
        customTo,
        effectiveDateGuard: {
          effectiveDate: effectivePolicy.effectiveDate,
          hidePreEffectiveData: effectivePolicy.hidePreEffectiveData,
        },
      }),
    [
      periodMode,
      dailyDate,
      monthValue,
      yearValue,
      fiscalYear,
      customFrom,
      customTo,
      effectivePolicy.effectiveDate,
      effectivePolicy.hidePreEffectiveData,
    ]
  );

  const debouncedRankSearch = useDebouncedValue(rankSearch, 280);
  const loadAbortRef = useRef<AbortController | null>(null);
  const loadSeqRef = useRef(0);

  useEffect(() => {
    if (userRole === 'GENERAL_USER') {
      setReportType('OWN_ATTENDANCE');
      setDepartmentFilter('');
      setPersonnelType('');
    }
  }, [userRole]);

  useEffect(() => {
    if (!initialFilter || workspaceMode !== 'reports') return;
    if (initialFilter.periodMode) setPeriodMode(initialFilter.periodMode);
    if (initialFilter.dailyDate) setDailyDate(initialFilter.dailyDate);
    if (initialFilter.monthValue) setMonthValue(initialFilter.monthValue);
    if (initialFilter.yearValue) setYearValue(initialFilter.yearValue);
    if (initialFilter.fiscalYear) setFiscalYear(initialFilter.fiscalYear);
    if (initialFilter.customFrom) setCustomFrom(initialFilter.customFrom);
    if (initialFilter.customTo) setCustomTo(initialFilter.customTo);
    if (initialFilter.department !== undefined && userRole !== 'GENERAL_USER') {
      setDepartmentFilter(initialFilter.department);
    }
    if (initialFilter.personnelType !== undefined && userRole !== 'GENERAL_USER') {
      setPersonnelType(initialFilter.personnelType);
    }
    if (initialFilter.tab && userRole !== 'GENERAL_USER') {
      setReportType(initialFilter.tab);
    }
    setPage(1);
  }, [initialFilter, workspaceMode, userRole]);

  const loadData = useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const seq = ++loadSeqRef.current;

    setLoading(true);
    setError(null);
    try {
      if (workspaceMode === 'reports') {
        const effectiveType = userRole === 'GENERAL_USER' ? 'OWN_ATTENDANCE' : reportType;
        const qs = new URLSearchParams({
          reportType: effectiveType,
          dateFrom: effectiveRange.dateFrom,
          dateTo: effectiveRange.dateTo,
          page: String(page),
          pageSize: String(pageSize),
          ...(userRole !== 'GENERAL_USER' && departmentFilter ? { department: departmentFilter } : {}),
          ...(userRole !== 'GENERAL_USER' && personnelType ? { personnelType } : {}),
          ...(debouncedRankSearch ? { search: debouncedRankSearch } : {}),
        });
        const res = await apiRequest(`/reports/center?${qs.toString()}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted || seq !== loadSeqRef.current) return;
        setReportData(res);
        if (Array.isArray(res.availableDepartments) || Array.isArray(res.availablePersonnelTypes)) {
          setFilterOptions({
            departments: res.availableDepartments || [],
            personnelTypes: res.availablePersonnelTypes || [],
          });
        }
      } else {
        const res = await apiRequest('/hosoffice/push-history', { signal: controller.signal });
        if (controller.signal.aborted || seq !== loadSeqRef.current) return;
        setPushHistoryData(res);
      }
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== loadSeqRef.current) return;
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถดึงข้อมูลรายงานได้' });
      }
    } finally {
      if (seq === loadSeqRef.current && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [
    workspaceMode,
    userRole,
    reportType,
    effectiveRange.dateFrom,
    effectiveRange.dateTo,
    departmentFilter,
    personnelType,
    page,
    pageSize,
    debouncedRankSearch,
  ]);

  useEffect(() => {
    void loadData();
    return () => {
      loadAbortRef.current?.abort();
    };
  }, [loadData]);

  useEffect(() => {
    if (workspaceMode !== 'hosofficePush') return;
    let timer: ReturnType<typeof setInterval> | null = null;
    async function checkActivePushJob() {
      try {
        const res = await apiRequest('/jobs/active?type=HOSOFFICE_LIVE_PUSH');
        if (res?.inProgress && res?.activeJob) {
          setPushingLive(true);
          setPushProgressOpen(true);
          setPushStatus('RUNNING');
          setPushStepLabel(res.activeJob.currentStep || 'กำลังส่งข้อมูลกลับ HOSOffice...');
          setPushPercent(
            typeof res.activeJob.progressPercent === 'number' ? res.activeJob.progressPercent : null
          );
        } else if (pushingLive && res?.latestJob && res.latestJob.status !== 'RUNNING') {
          setPushingLive(false);
          setPushPercent(res.latestJob.status === 'SUCCESS' ? 100 : null);
          setPushStatus(res.latestJob.status === 'SUCCESS' ? 'SUCCESS' : 'FAILED');
          setPushStepLabel(res.latestJob.currentStep || 'ดำเนินการเสร็จสิ้น');
          await loadData();
        }
      } catch {
        // ignore
      }
    }
    checkActivePushJob();
    if (pushingLive) {
      timer = setInterval(checkActivePushJob, 1500);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [workspaceMode, pushingLive, loadData]);

  function handleSortColumn(colIdx: number) {
    if (sortColIdx === colIdx) {
      setSortDir((prev) => (prev === 'ASC' ? 'DESC' : 'ASC'));
    } else {
      setSortColIdx(colIdx);
      setSortDir('DESC');
    }
    setPage(1);
  }

  async function handleExportReport(format: 'xlsx' | 'csv') {
    setError(null);
    setExportingFormat(format);
    const effectiveType = userRole === 'GENERAL_USER' ? 'OWN_ATTENDANCE' : reportType;
    try {
      if (format === 'xlsx') {
        await downloadReportCenterXlsx({
          reportType: effectiveType,
          dateFrom: effectiveRange.dateFrom,
          dateTo: effectiveRange.dateTo,
          department: userRole !== 'GENERAL_USER' ? departmentFilter || undefined : undefined,
          personnelType: userRole !== 'GENERAL_USER' ? personnelType || undefined : undefined,
        });
        toast.showSuccess('ส่งออกไฟล์ Excel (.xlsx) เรียบร้อยแล้ว');
      } else {
        await downloadReportCenterCsv({
          reportType: effectiveType,
          dateFrom: effectiveRange.dateFrom,
          dateTo: effectiveRange.dateTo,
          department: userRole !== 'GENERAL_USER' ? departmentFilter || undefined : undefined,
          personnelType: userRole !== 'GENERAL_USER' ? personnelType || undefined : undefined,
        });
        toast.showSuccess('ส่งออกไฟล์รายงาน CSV เรียบร้อยแล้ว');
      }
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : format === 'xlsx'
            ? 'ไม่สามารถส่งออกไฟล์ Excel (.xlsx) ได้'
            : 'ไม่สามารถส่งออกไฟล์รายงาน CSV ได้';
      setError({ code: err instanceof ApiClientError ? err.code : undefined, message: msg });
      toast.showError('ส่งออกรายงานไม่สำเร็จ', msg);
    } finally {
      setExportingFormat(null);
    }
  }

  function handleExportPdfPrint() {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  }

  async function handlePreviewHosOfficePush() {
    setError(null);
    setShowTechnicalError(false);
    try {
      const res = await apiRequest('/hosoffice/push/preview', {
        method: 'POST',
        body: JSON.stringify({
          dateFrom: effectiveRange.dateFrom,
          dateTo: effectiveRange.dateTo,
        }),
      });
      setPreviewBatch(res);
      toast.showSuccess(
        'จำลองชุดข้อมูลส่งกลับ HOSOffice สำเร็จ',
        `พร้อมส่ง ${res.validCount} รายการ · ไม่ผ่านเกณฑ์ ${res.invalidCount} รายการ (ยังไม่เขียนลง HOSOffice)`
      );
      await loadData();
    } catch (err) {
      const msg =
        err instanceof ApiClientError ? err.message : 'ไม่สามารถจำลองชุดข้อมูลส่งกลับ HOSOffice ได้';
      setError({ code: err instanceof ApiClientError ? err.code : undefined, message: msg });
      toast.showError('จำลองข้อมูลไม่สำเร็จ', msg);
    }
  }

  async function handleConfirmLiveHosOfficePush() {
    setConfirmPushOpen(false);
    setError(null);
    setShowTechnicalError(false);
    setPushingLive(true);
    setPushProgressOpen(true);
    setPushStatus('RUNNING');
    setPushStepLabel('กำลังตรวจสอบสิทธิ์และส่งข้อมูลสรุปเวลาปฏิบัติงานกลับ HOSOffice...');
    setPushPercent(null);
    setPushSummary(null);
    setPushError(null);

    try {
      const res = await apiRequest('/hosoffice/push', {
        method: 'POST',
        body: JSON.stringify({
          dateFrom: effectiveRange.dateFrom,
          dateTo: effectiveRange.dateTo,
          idempotencyKey:
            previewBatch?.idempotencyKey
              ? String(previewBatch.idempotencyKey).replace(/^PREVIEW-/, 'LIVE-')
              : `LIVE-${effectiveRange.dateFrom}-${effectiveRange.dateTo}`,
          ...(previewBatch?.previewId ? { previewId: previewBatch.previewId } : {}),
          ...(previewBatch?.dataHash ? { dataHash: previewBatch.dataHash } : {}),
        }),
      });
      const summaryMsg =
        res.message || `ส่งข้อมูลกลับ HOSOffice สำเร็จ (${res.pushedRecords ?? 0} รายการ)`;
      setPushPercent(100);
      setPushStatus('SUCCESS');
      setPushStepLabel('ส่งข้อมูลกลับ HOSOffice สำเร็จ');
      setPushSummary(summaryMsg);
      toast.showSuccess('ส่งข้อมูลกลับ HOSOffice สำเร็จ', summaryMsg);
      await loadData();
    } catch (err) {
      const errMsg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถส่งข้อมูลกลับ HOSOffice ได้';
      setPushPercent(null);
      setPushStatus('FAILED');
      setPushStepLabel('การส่งข้อมูลกลับ HOSOffice ไม่สำเร็จ');
      setPushError(errMsg);
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: errMsg });
      }
      toast.showError('ส่งข้อมูลกลับ HOSOffice ไม่สำเร็จ', errMsg);
      await loadData();
    } finally {
      setPushingLive(false);
    }
  }

  // =========================================================================
  // โหมด 'hosofficePush': ส่งข้อมูลกลับ HOSOffice แบบ 4 ขั้นตอน
  // =========================================================================
  if (workspaceMode === 'hosofficePush') {
    const livePushEnabled = Boolean(pushHistoryData?.livePushEnabled);
    const totalPreviewCount = previewBatch
      ? Number(previewBatch.validCount || 0) + Number(previewBatch.invalidCount || 0)
      : 0;

    return (
      <div className="space-y-6">
        {!embedded && (
          <PageHeader
            category="ระบบและผู้ดูแล"
            title="ส่งข้อมูลกลับ HOSOffice"
            subtitle="ตรวจสอบความสมบูรณ์ของข้อมูลด้วยโหมดจำลอง (Dry-Run Preview) ก่อนส่งข้อมูลจริงตามลำดับขั้นตอนอย่างปลอดภัย"
            actions={
              <PageHelpAction
                guideKey="hosofficePush"
                userRole={userRole}
                onNavigate={onNavigate}
              />
            }
          />
        )}

        {userRole !== 'GENERAL_USER' && !hideModeSwitcher && (
          <div
            data-testid="workspace-f-tabs"
            role="tablist"
            aria-label="ศูนย์รายงานและส่งข้อมูล HOSOffice"
            className="ent-tab-bar"
          >
            <button
              type="button"
              role="tab"
              aria-selected={false}
              onClick={() => setWorkspaceMode('reports')}
              className="ent-tab-btn whitespace-nowrap"
            >
              1. ศูนย์รายงานและสถิติ (11 รายงาน)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected
              onClick={() => setWorkspaceMode('hosofficePush')}
              className="ent-tab-btn ent-tab-btn-active whitespace-nowrap"
            >
              2. ส่งข้อมูลกลับ HOSOffice
            </button>
          </div>
        )}

        {/* Unified Single-Elevation 4-Step Horizontal Stepper */}
        <div className="his-surface grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[var(--iw-border)] overflow-hidden">
          {[
            { num: '1', title: 'เลือกช่วงข้อมูล', desc: effectiveRange.thaiPeriodLabel, active: true },
            {
              num: '2',
              title: 'ตรวจสอบ Preview',
              desc: previewBatch ? `พร้อมส่ง ${previewBatch.validCount} รายการ` : 'ยังไม่ได้สร้างชุดจำลอง',
              active: Boolean(previewBatch),
            },
            {
              num: '3',
              title: 'ยืนยันส่งจริง',
              desc: livePushEnabled ? 'พร้อมส่งเมื่อตรวจสอบครบ' : 'ล็อกเพื่อความปลอดภัย',
              active: livePushEnabled && Boolean(previewBatch),
            },
            {
              num: '4',
              title: 'ดูผลและประวัติ',
              desc: `${pushHistoryData?.items?.length || 0} รอบล่าสุด`,
              active: (pushHistoryData?.items?.length || 0) > 0,
            },
          ].map((step) => (
            <div
              key={step.num}
              className={`px-4 py-3.5 ${step.active ? 'bg-[var(--iw-primary-soft)]/70' : 'bg-[var(--iw-surface)]'}`}
            >
              <div className="flex items-center gap-2.5">
                <span
                  className={`w-6 h-6 rounded-full font-mono text-[12px] font-bold flex items-center justify-center shrink-0 tabular-nums ${
                    step.active
                      ? 'bg-[var(--iw-primary)] text-white'
                      : 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
                  }`}
                >
                  {step.num}
                </span>
                <span className="text-[13.5px] font-bold text-[var(--iw-text)]">{step.title}</span>
              </div>
              <div className="text-[12.5px] text-[var(--iw-text-secondary)] mt-1 pl-8.5 truncate">{step.desc}</div>
            </div>
          ))}
        </div>

        {/* Step 1: Select Date Range & Trigger Preview / Live Push */}
        <PeriodFilterBar
          mode={periodMode}
          onModeChange={setPeriodMode}
          dailyDate={dailyDate}
          onDailyDateChange={setDailyDate}
          monthValue={monthValue}
          onMonthValueChange={setMonthValue}
          yearValue={yearValue}
          onYearValueChange={setYearValue}
          fiscalYear={fiscalYear}
          onFiscalYearChange={setFiscalYear}
          customFrom={customFrom}
          onCustomFromChange={setCustomFrom}
          customTo={customTo}
          onCustomToChange={setCustomTo}
          extraFilters={
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={handlePreviewHosOfficePush}
                className="ent-btn-secondary w-full sm:w-auto"
              >
                <Eye className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                <span>ขั้นที่ 2: ตรวจสอบชุดข้อมูล (Preview)</span>
              </button>
              <button
                type="button"
                disabled={pushingLive || !livePushEnabled}
                onClick={() => setConfirmPushOpen(true)}
                className="ent-btn-primary w-full sm:w-auto"
                title={
                  livePushEnabled
                    ? 'ยืนยันส่งข้อมูลจริงไปยัง HOSOffice'
                    : 'ระบบปิดการส่งข้อมูลจริงไว้เพื่อความปลอดภัย'
                }
              >
                {livePushEnabled ? (
                  <Send className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Lock className="w-4 h-4" aria-hidden="true" />
                )}
                <span>
                  {livePushEnabled
                    ? 'ขั้นที่ 3: ส่งข้อมูลจริงไปยัง HOSOffice'
                    : 'ส่งข้อมูลจริง (ล็อกเพื่อความปลอดภัย)'}
                </span>
              </button>
            </div>
          }
        />

        {!loading && !livePushEnabled && (
          <div className="rounded-xl p-4 bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/25 flex items-start gap-3 text-[13.5px]">
            <Lock className="w-4.5 h-4.5 text-[var(--iw-warning-fg)] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-0.5">
              <div className="font-bold text-[var(--iw-warning-fg)]">
                การส่งข้อมูลจริง (Live Push) ถูกล็อกไว้เพื่อความปลอดภัยของฐานข้อมูล HOSOffice
              </div>
              <p className="text-[var(--iw-text)] leading-relaxed">
                ท่านยังสามารถกด <strong>“ตรวจสอบชุดข้อมูล (Preview)”</strong> เพื่อตรวจสอบความครบถ้วนของข้อมูลได้ตลอดเวลา
                โดยไม่กระทบฐานข้อมูลปลายทาง หากต้องการเปิดใช้งานส่งจริง โปรดประสานผู้ดูแลระบบส่วนกลาง
              </p>
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-[var(--iw-danger)]/25 bg-[var(--iw-danger-soft)] p-4 space-y-2 text-[13.5px]">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-4.5 h-4.5 text-[var(--iw-danger-fg)] shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <div className="font-bold text-[var(--iw-danger-fg)]">ไม่สามารถดำเนินการส่งข้อมูลได้</div>
                  <div className="text-[var(--iw-text)] mt-0.5">{error.message}</div>
                </div>
              </div>
              {error.code && (
                <button
                  type="button"
                  onClick={() => setShowTechnicalError((prev) => !prev)}
                  className="text-[12px] font-semibold text-[var(--iw-danger-fg)] hover:underline inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <span>รายละเอียดทางเทคนิค</span>
                  {showTechnicalError ? (
                    <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                </button>
              )}
            </div>
            {showTechnicalError && error.code && (
              <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-danger)]/20 font-mono text-[12px] text-[var(--iw-text-secondary)]">
                Error Code: {error.code}
              </div>
            )}
          </div>
        )}

        {previewBatch && (
          <div className="space-y-5">
            <MetricStrip
              columns={3}
              items={[
                {
                  id: 'total-preview',
                  label: 'จำนวนข้อมูลที่ตรวจสอบทั้งหมด',
                  value: Number(totalPreviewCount).toLocaleString('th-TH'),
                  unit: 'รายการ',
                  tone: 'default',
                },
                {
                  id: 'valid-preview',
                  label: 'พร้อมส่งกลับ HOSOffice',
                  value: Number(previewBatch.validCount || 0).toLocaleString('th-TH'),
                  unit: 'รายการ',
                  tone: 'success',
                  icon: <CheckCircle2 className="w-4 h-4 text-[var(--iw-success-fg)]" />,
                },
                {
                  id: 'invalid-preview',
                  label: 'ไม่พร้อมส่ง (ต้องตรวจสอบก่อน)',
                  value: Number(previewBatch.invalidCount || 0).toLocaleString('th-TH'),
                  unit: 'รายการ',
                  tone: Number(previewBatch.invalidCount) > 0 ? 'danger' : 'default',
                  icon: <AlertTriangle className="w-4 h-4 text-[var(--iw-danger-fg)]" />,
                },
              ]}
            />

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <div className="his-surface overflow-hidden flex flex-col">
                <div className="px-5 py-4 border-b border-[var(--iw-border)] flex items-center justify-between gap-3">
                  <SectionHeader
                    title={`รายการที่พร้อมส่ง (${Number(previewBatch.validCount || 0).toLocaleString('th-TH')} รายการ)`}
                  />
                  <button
                    type="button"
                    onClick={() => setInspectPayloadModal(previewBatch)}
                    className="ent-btn-secondary h-8 px-3 text-[12.5px] shrink-0"
                  >
                    <FileText className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                    <span>ดู JSON Payload</span>
                  </button>
                </div>
                {!previewBatch.validItems || previewBatch.validItems.length === 0 ? (
                  <div className="p-6 text-center text-[13.5px] text-[var(--iw-text-secondary)]">
                    ไม่มีรายการที่พร้อมส่งในช่วงวันที่ที่เลือก
                  </div>
                ) : (
                  <div className="overflow-x-auto max-h-72">
                    <table className="his-table his-table-compact">
                      <thead>
                        <tr>
                          <th>วันที่</th>
                          <th>บุคลากร</th>
                          <th className="text-center">เข้า–ออก</th>
                          <th className="text-right">สถานะ</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(previewBatch.previewItems || previewBatch.validItems).slice(0, 50).map((item: any, idx: number) => (
                          <tr key={item.attendanceId || item.PERSON_ID || item.personId || idx}>
                            <td className="whitespace-nowrap">
                              <WorkDateHolidayCell
                                workDate={item.workDate || item.work_date || item.WORK_DATE}
                                personId={item.personId || item.person_id || item.PERSON_ID}
                                departmentName={item.departmentName || item.department_name}
                                compact
                              />
                            </td>
                            <td>
                              <div className="font-semibold text-[var(--iw-text)]">
                                {item.fullName || item.full_name || item.PERSON_ID || item.personId || item.person_id}
                              </div>
                              <div className="text-[11.5px] font-mono text-[var(--iw-text-secondary)]">
                                {item.personId || item.person_id || item.PERSON_ID}
                              </div>
                            </td>
                            <td className="text-center font-mono tabular-nums whitespace-nowrap text-[var(--iw-text-secondary)]">
                              {String(item.checkInTime || item.check_in_time || item.CHECK_IN_DATETIME || '—').slice(11, 16) || '—'} –{' '}
                              {String(item.checkOutTime || item.check_out_time || item.CHECK_OUT_DATETIME || '—').slice(11, 16) || '—'}
                            </td>
                            <td className="text-right whitespace-nowrap">
                              <StatusBadge tone="success" compact>
                                {item.status || item.ATTENDANCE_STATUS || 'พร้อมส่ง'}
                              </StatusBadge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {previewBatch.validItems.length > 50 && (
                      <div className="px-4 py-2 text-[12px] text-[var(--iw-text-secondary)] bg-[var(--iw-surface-2)] border-t border-[var(--iw-border)]">
                        แสดง 50 รายการแรกจากทั้งหมด {previewBatch.validItems.length} รายการ (กดปุ่ม &ldquo;ดู JSON Payload&rdquo; เพื่อดูทั้งหมด)
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="his-surface overflow-hidden flex flex-col">
                <div className="px-5 py-4 border-b border-[var(--iw-border)]">
                  <SectionHeader
                    title={`รายการที่ไม่พร้อมส่งและเหตุผล (${Number(previewBatch.invalidCount || 0).toLocaleString('th-TH')} รายการ)`}
                  />
                </div>
                <div className="p-5 flex-1">
                  {previewBatch.invalidItems?.length === 0 ? (
                    <div className="p-4 rounded-xl bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/25 text-[13.5px] text-[var(--iw-success-fg)] font-medium">
                      ข้อมูลทุกรายการผ่านเกณฑ์ความสมบูรณ์ พร้อมสำหรับการส่งกลับ HOSOffice
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--iw-border)] text-[13.5px] max-h-72 overflow-y-auto -my-2">
                      {previewBatch.invalidItems?.map((inv: any) => (
                        <div key={inv.attendanceId} className="py-3">
                          <div className="font-semibold text-[var(--iw-text)]">
                            เวร #{inv.attendanceId} · {inv.fullName} ({inv.personId}) —{' '}
                            {formatThaiDate(inv.workDate)}
                          </div>
                          <div className="text-[var(--iw-danger-fg)] text-[13px] mt-0.5">{inv.reason}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Step 4: Push History Table */}
        <div className="ent-table-wrapper">
          <div className="px-5 py-4 border-b border-[var(--iw-border)] bg-[var(--iw-surface)]">
            <SectionHeader title="ขั้นที่ 4: ประวัติการตรวจสอบและส่งข้อมูลกลับ HOSOffice" />
          </div>
          {loading ? (
            <TableLoadingSkeleton rows={4} cols={6} />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="his-table">
                  <thead>
                    <tr>
                      <th>รหัสชุดข้อมูล</th>
                      <th>โหมด</th>
                      <th>ช่วงวันที่</th>
                      <th className="text-right">ทั้งหมด / ผ่าน / ไม่ผ่าน</th>
                      <th>สถานะ</th>
                      <th>ผู้ดำเนินการ · วันเวลา</th>
                    </tr>
                  </thead>
                  <tbody>
                    {!pushHistoryData?.items || pushHistoryData.items.length === 0 ? (
                      <TableEmptyState colSpan={6} title="ยังไม่มีประวัติการสร้างชุดข้อมูลส่งกลับ HOSOffice" />
                    ) : (
                      (pushPageSize === 'ALL'
                        ? pushHistoryData.items
                        : pushHistoryData.items.slice(
                            (pushPage - 1) * pushPageSize,
                            pushPage * pushPageSize
                          )
                      ).map((p: any) => (
                        <tr key={p.id}>
                          <td className="font-mono font-semibold text-[var(--iw-text)]">{p.idempotency_key}</td>
                          <td className="text-[var(--iw-text)] font-medium whitespace-nowrap">
                            {formatPushModeLabel(p.push_mode)}
                          </td>
                          <td className="font-mono tabular-nums whitespace-nowrap">
                            {formatThaiDate(p.date_from)} ถึง {formatThaiDate(p.date_to)}
                          </td>
                          <td className="text-right font-mono tabular-nums whitespace-nowrap">
                            {p.total_records} /{' '}
                            <span className="text-[var(--iw-success-fg)] font-bold">{p.valid_records}</span> /{' '}
                            <span className="text-[var(--iw-danger-fg)] font-bold">{p.invalid_records}</span>
                          </td>
                          <td>
                            <StatusBadge
                              tone={
                                p.status === 'SUCCESS' || p.status === 'PUSHED'
                                  ? 'success'
                                  : p.status === 'FAILED'
                                    ? 'danger'
                                    : 'brand'
                              }
                              label={formatPushStatusLabel(p.status)}
                              compact
                            />
                          </td>
                          <td className="font-mono tabular-nums text-[var(--iw-text-secondary)] whitespace-nowrap">
                            {p.initiated_by} · {formatThaiDateTime(p.created_at)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              <TablePaginationBar
                totalItems={pushHistoryData?.items?.length || 0}
                currentPage={pushPage}
                pageSize={pushPageSize}
                onPageChange={setPushPage}
                onPageSizeChange={setPushPageSize}
              />
            </>
          )}
        </div>

        <SharedModal
          open={Boolean(inspectPayloadModal)}
          onClose={() => setInspectPayloadModal(null)}
          title={`รายละเอียดชุดข้อมูลเตรียมส่ง HOSOffice (${inspectPayloadModal?.idempotencyKey || ''})`}
          maxWidthClass="max-w-3xl"
        >
          {inspectPayloadModal && (
            <div className="space-y-3 text-[14px]">
              <pre className="p-4 bg-slate-950 text-slate-100 rounded-xl font-mono text-[12.5px] overflow-x-auto max-h-96 border border-[var(--iw-border)]">
                {JSON.stringify(inspectPayloadModal, null, 2)}
              </pre>
            </div>
          )}
        </SharedModal>

        <ConfirmDialog
          open={confirmPushOpen}
          title="ยืนยันการส่งข้อมูลสรุปเวลาปฏิบัติงานกลับ HOSOffice"
          description={`ช่วงวันที่ ${formatThaiDate(effectiveRange.dateFrom)} ถึง ${formatThaiDate(effectiveRange.dateTo)}`}
          confirmLabel="ยืนยันส่งข้อมูลกลับ HOSOffice"
          loading={pushingLive}
          onConfirm={handleConfirmLiveHosOfficePush}
          onCancel={() => setConfirmPushOpen(false)}
        />

        <ProgressDialog
          open={pushProgressOpen}
          title="ส่งข้อมูลสรุปเวลาปฏิบัติงานกลับ HOSOffice"
          stepLabel={pushStepLabel}
          percent={pushPercent}
          status={pushStatus}
          summaryText={pushSummary}
          errorMessage={pushError}
          onClose={() => setPushProgressOpen(false)}
        />
      </div>
    );
  }

  // =========================================================================
  // โหมด 'reports': ศูนย์รายงานมาตรฐาน 11 ประเภท พร้อมส่งออก Excel (.xlsx) และ CSV
  // =========================================================================
  const availableReportTypes: Array<{ key: string; labelThai: string; adminOnlyOrg: boolean }> =
    reportData?.availableReportTypes || [
      ...(userRole === 'GENERAL_USER'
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

  const summaryRows: Array<{ metric: string; value: number | string; unit: string }> =
    reportData?.summaryRows || [];
  const normalizedSummaryCards = useMemo(
    () => normalizeReportSummaryCards(reportType, summaryRows),
    [reportType, summaryRows]
  );
  const headers: string[] = reportData?.headers || [];
  const rawRows: Array<Array<string | number>> = reportData?.rows || [];

  const serverPaginatedDetailTypes = new Set([
    'DAILY_ATTENDANCE',
    'OWN_ATTENDANCE',
    'EARLY_CHECKOUT',
    'MISSING_SCANS',
    'HOLIDAY_WORK',
  ]);
  const isServerPaginated = serverPaginatedDetailTypes.has(reportType) && pageSize !== 'ALL';
  const serverTotalRows = Number(reportData?.totalRows ?? rawRows.length);

  const filteredAndSortedRows = useMemo(() => {
    const q = rankSearch.trim().toLowerCase();
    let list = [...rawRows];
    if (q && !isServerPaginated) {
      list = list.filter((row) =>
        row.some((cell) => String(cell ?? '').toLowerCase().includes(q))
      );
    }
    if (sortColIdx !== null && sortColIdx >= 0 && sortColIdx < headers.length) {
      list.sort((a, b) => {
        const valA = a[sortColIdx];
        const valB = b[sortColIdx];
        const numA = typeof valA === 'number' ? valA : Number.NaN;
        const numB = typeof valB === 'number' ? valB : Number.NaN;
        if (!Number.isNaN(numA) && !Number.isNaN(numB)) {
          return sortDir === 'ASC' ? numA - numB : numB - numA;
        }
        return sortDir === 'ASC'
          ? String(valA ?? '').localeCompare(String(valB ?? ''), 'th')
          : String(valB ?? '').localeCompare(String(valA ?? ''), 'th');
      });
    }
    return list;
  }, [rawRows, rankSearch, isServerPaginated, sortColIdx, sortDir, headers.length]);

  const numericSize = pageSize === 'ALL' ? Math.max(1, filteredAndSortedRows.length) : pageSize;
  const pagedRows = isServerPaginated
    ? filteredAndSortedRows
    : filteredAndSortedRows.slice((page - 1) * numericSize, page * numericSize);
  const effectiveTotalRows = isServerPaginated ? serverTotalRows : filteredAndSortedRows.length;

  const columnMetas = useMemo(
    () => headers.map((header, idx) => classifyReportColumn(header, rawRows, idx)),
    [headers, rawRows]
  );

  const hasAdditiveColumns = useMemo(
    () => columnMetas.some((meta) => meta.isAdditive),
    [columnMetas]
  );

  const additiveTotals = useMemo(() => {
    if (!hasAdditiveColumns || filteredAndSortedRows.length === 0) return null;
    return columnMetas.map((meta, idx) => {
      if (!meta.isAdditive) return null;
      return filteredAndSortedRows.reduce((sum, row) => {
        const n = typeof row[idx] === 'number' ? Number(row[idx]) : Number(row[idx] ?? 0);
        return sum + (Number.isFinite(n) ? n : 0);
      }, 0);
    });
  }, [hasAdditiveColumns, filteredAndSortedRows, columnMetas]);

  return (
    <div className="space-y-6">
      {!embedded ? (
        <PageHeader
          category="บริหารเวลาปฏิบัติงาน"
          title="ศูนย์รายงานและส่งออก Excel"
          subtitle={
            userRole === 'GENERAL_USER'
              ? 'ดูพรีวิวและดาวน์โหลดรายงานเวลาปฏิบัติงานส่วนบุคคลเป็นไฟล์ Excel (.xlsx) หรือ CSV'
              : 'เลือกรายงานมาตรฐานโรงพยาบาล 11 ประเภท กรองตามงวดวันที่ หน่วยงาน ประเภทบุคลากร ดูพรีวิว และส่งออกไฟล์ Excel (.xlsx) แบบหลายชีตหรือ CSV'
          }
          actions={
            <>
              <PageHelpAction
                guideKey="reports"
                userRole={userRole}
                onNavigate={onNavigate}
              />
              <button
                type="button"
                disabled={loading || headers.length === 0}
                onClick={handleExportPdfPrint}
                data-testid="report-export-pdf-btn"
                className="ent-btn-secondary print:hidden"
              >
                <Printer className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                <span>ส่งออก PDF / พิมพ์</span>
              </button>
              <button
                type="button"
                disabled={exportingFormat !== null || loading}
                onClick={() => handleExportReport('csv')}
                data-testid="report-export-csv-btn"
                className="ent-btn-secondary print:hidden"
              >
                <Download className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                <span>{exportingFormat === 'csv' ? 'กำลังส่งออก CSV...' : 'ส่งออก CSV'}</span>
              </button>
              <button
                type="button"
                disabled={exportingFormat !== null || loading}
                onClick={() => handleExportReport('xlsx')}
                data-testid="report-export-xlsx-btn"
                className="ent-btn-primary print:hidden"
              >
                <FileSpreadsheet className="w-4 h-4" aria-hidden="true" />
                <span>
                  {exportingFormat === 'xlsx' ? 'กำลังสร้าง Excel...' : 'ดาวน์โหลด Excel (.xlsx)'}
                </span>
              </button>
            </>
          }
        />
      ) : (
        <div className="his-surface px-4 py-3 flex flex-wrap items-center justify-between gap-3 print:hidden">
          <div>
            <div className="text-[14px] font-bold text-[var(--iw-text)]">
              ศูนย์รายงานมาตรฐานโรงพยาบาล 11 ประเภท
            </div>
            <div className="text-[12px] text-[var(--iw-text-muted)]">
              ดูพรีวิวและส่งออกไฟล์ Excel (.xlsx), CSV หรือ PDF
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={loading || headers.length === 0}
              onClick={handleExportPdfPrint}
              data-testid="report-export-pdf-btn"
              className="ent-btn-secondary h-9 px-3 text-[13px]"
            >
              <Printer className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>ส่งออก PDF / พิมพ์</span>
            </button>
            <button
              type="button"
              disabled={exportingFormat !== null || loading}
              onClick={() => handleExportReport('csv')}
              data-testid="report-export-csv-btn"
              className="ent-btn-secondary h-9 px-3 text-[13px]"
            >
              <Download className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>{exportingFormat === 'csv' ? 'กำลังส่งออก CSV...' : 'ส่งออก CSV'}</span>
            </button>
            <button
              type="button"
              disabled={exportingFormat !== null || loading}
              onClick={() => handleExportReport('xlsx')}
              data-testid="report-export-xlsx-btn"
              className="ent-btn-primary h-9 px-3.5 text-[13px]"
            >
              <FileSpreadsheet className="w-4 h-4" aria-hidden="true" />
              <span>
                {exportingFormat === 'xlsx' ? 'กำลังสร้าง Excel...' : 'ดาวน์โหลด Excel (.xlsx)'}
              </span>
            </button>
          </div>
        </div>
      )}

      {userRole !== 'GENERAL_USER' && !hideModeSwitcher && (
        <div
          data-testid="workspace-f-tabs"
          role="tablist"
          aria-label="ศูนย์รายงานและส่งข้อมูล HOSOffice"
          className="ent-tab-bar"
        >
          <button
            type="button"
            role="tab"
            aria-selected
            onClick={() => setWorkspaceMode('reports')}
            className="ent-tab-btn ent-tab-btn-active whitespace-nowrap"
          >
            1. ศูนย์รายงานและสถิติ (11 รายงาน)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={false}
            onClick={() => setWorkspaceMode('hosofficePush')}
            className="ent-tab-btn whitespace-nowrap"
          >
            2. ส่งข้อมูลกลับ HOSOffice
          </button>
        </div>
      )}

      {/* Report Type Selector Card (Single Unified Responsive Grid — No Duplicate Dropdown) */}
      <section className="his-surface p-4 sm:p-5 space-y-3.5 print:hidden" data-testid="report-type-selector-section">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[12px] font-semibold text-[var(--iw-primary)]">
              เลือกประเภทรายงานมาตรฐาน
            </div>
            <h2 className="text-[16px] font-bold text-[var(--iw-text)] leading-snug break-words">
              {reportData?.titleThai ||
                availableReportTypes.find((t) => t.key === reportType)?.labelThai ||
                'รายงานเวลาปฏิบัติงาน'}
            </h2>
            {reportData?.subtitleThai && (
              <p className="text-[12.5px] text-[var(--iw-text-secondary)] mt-0.5 leading-relaxed break-words">
                {reportData.subtitleThai}
              </p>
            )}
          </div>
          <div className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] text-[12px] font-semibold self-start sm:self-center">
            <BarChart3 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>
              {userRole === 'GENERAL_USER'
                ? 'รายงานส่วนบุคคล'
                : `${availableReportTypes.length} รายงานมาตรฐาน`}
            </span>
          </div>
        </div>

        <div
          data-testid="report-type-selector-grid"
          className={`grid gap-2.5 auto-rows-fr items-stretch pt-3 border-t border-[var(--iw-border)] ${
            userRole === 'GENERAL_USER'
              ? 'grid-cols-1'
              : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4'
          }`}
        >
          {availableReportTypes.map((t, idx) => {
            const effectiveSelected = userRole === 'GENERAL_USER' ? 'OWN_ATTENDANCE' : reportType;
            const active = effectiveSelected === t.key;
            const { orderCode, title } = splitReportTypeLabel(t.labelThai, idx);
            return (
              <button
                key={t.key}
                type="button"
                data-testid={`report-type-btn-${t.key}`}
                aria-pressed={active}
                disabled={userRole === 'GENERAL_USER'}
                onClick={() => {
                  if (userRole === 'GENERAL_USER') return;
                  setReportType(t.key);
                  setSortColIdx(null);
                  setPage(1);
                }}
                className={`h-full w-full min-h-[54px] px-3.5 py-2.5 rounded-xl border text-left flex items-center gap-2.5 transition-all cursor-pointer disabled:cursor-default ${
                  active
                    ? 'bg-[#6D28D9] border-[#5B21B6] text-white shadow-[var(--iw-shadow-sm)] font-semibold dark:bg-[#6D28D9] dark:border-[#A78BFA]'
                    : 'bg-[var(--iw-surface-2)] border-[var(--iw-border)] text-[var(--iw-text)] hover:bg-[var(--iw-primary-subtle)] hover:border-[var(--iw-primary)]/45 hover:text-[var(--iw-primary-deep)] font-medium'
                }`}
              >
                <span
                  className={`w-7 h-7 rounded-lg font-mono text-[11.5px] font-bold inline-flex items-center justify-center shrink-0 tabular-nums ${
                    active
                      ? 'bg-white/20 text-white'
                      : 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
                  }`}
                >
                  {orderCode}
                </span>
                <span className="text-[13px] leading-snug break-words whitespace-normal flex-1 min-w-0">
                  {title}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <PeriodFilterBar
        mode={periodMode}
        onModeChange={(m) => {
          setPeriodMode(m);
          setPage(1);
        }}
        dailyDate={dailyDate}
        onDailyDateChange={(d) => {
          setDailyDate(d);
          setPage(1);
        }}
        monthValue={monthValue}
        onMonthValueChange={(m) => {
          setMonthValue(m);
          setPage(1);
        }}
        yearValue={yearValue}
        onYearValueChange={(y) => {
          setYearValue(y);
          setPage(1);
        }}
        fiscalYear={fiscalYear}
        onFiscalYearChange={(fy) => {
          setFiscalYear(fy);
          setPage(1);
        }}
        customFrom={customFrom}
        onCustomFromChange={(d) => {
          setCustomFrom(d);
          setPage(1);
        }}
        customTo={customTo}
        onCustomToChange={(d) => {
          setCustomTo(d);
          setPage(1);
        }}
        extraFilters={
          userRole !== 'GENERAL_USER' ? (
            <>
              <SearchableComboBox
                ariaLabel="กรองตามประเภทบุคลากร"
                value={personnelType}
                onChange={(val) => {
                  setPersonnelType(val);
                  setPage(1);
                }}
                placeholder="ทุกประเภทบุคลากร"
                searchPlaceholder="พิมพ์ค้นหาประเภทบุคลากร..."
                className="w-full sm:w-56"
                options={[
                  { value: '', label: 'ทุกประเภทบุคลากร' },
                  ...filterOptions.personnelTypes.map((pt) => ({
                    value: pt.code,
                    label: pt.name,
                    badge: pt.code,
                  })),
                ]}
              />

              <SearchableComboBox
                ariaLabel="กรองตามกลุ่มงาน"
                value={departmentFilter}
                onChange={(val) => {
                  setDepartmentFilter(val);
                  setPage(1);
                }}
                placeholder="ทุกกลุ่มงาน / หน่วยงาน"
                searchPlaceholder="พิมพ์ค้นหากลุ่มงาน..."
                className="w-full sm:w-56"
                options={[
                  { value: '', label: 'ทุกกลุ่มงาน / หน่วยงาน' },
                  ...filterOptions.departments.map((dept) => ({
                    value: dept,
                    label: dept,
                  })),
                ]}
              />
            </>
          ) : undefined
        }
      />

      {(() => {
        const chips: FilterChipItem[] = [];
        if (userRole !== 'GENERAL_USER' && departmentFilter) {
          chips.push({
            id: 'dept',
            label: 'กลุ่มงาน',
            value: departmentFilter,
            onRemove: () => {
              setDepartmentFilter('');
              setPage(1);
            },
          });
        }
        if (userRole !== 'GENERAL_USER' && personnelType) {
          const ptLabel =
            filterOptions.personnelTypes.find((pt) => pt.code === personnelType)?.name || personnelType;
          chips.push({
            id: 'ptype',
            label: 'ประเภทบุคลากร',
            value: ptLabel,
            onRemove: () => {
              setPersonnelType('');
              setPage(1);
            },
          });
        }
        if (rankSearch.trim()) {
          chips.push({
            id: 'search',
            label: 'ค้นหา',
            value: rankSearch.trim(),
            onRemove: () => {
              setRankSearch('');
              setPage(1);
            },
          });
        }
        return (
          <ActiveFilterChips
            chips={chips}
            resultCount={effectiveTotalRows}
            resultLabel="รายการ"
            onClearAll={() => {
              if (userRole !== 'GENERAL_USER') {
                setDepartmentFilter('');
                setPersonnelType('');
              }
              setRankSearch('');
              setPage(1);
            }}
          />
        );
      })()}

      <ErrorBanner error={error} onRetry={loadData} />

      {/* Standardized Responsive KPI Summary Cards across all 11 Report Types */}
      {normalizedSummaryCards.length > 0 && (
        <MetricStrip
          variant="cards"
          testId="reports-summary-kpi-grid"
          columns={
            normalizedSummaryCards.length >= 6
              ? 6
              : (Math.min(Math.max(normalizedSummaryCards.length, 1), 5) as 1 | 2 | 3 | 4 | 5)
          }
          items={normalizedSummaryCards.map((s) => {
            const iconColorClass =
              s.tone === 'danger'
                ? 'text-[var(--iw-danger-fg)]'
                : s.tone === 'warning'
                  ? 'text-[var(--iw-warning-fg)]'
                  : s.tone === 'success'
                    ? 'text-[var(--iw-success-fg)]'
                    : 'text-[var(--iw-primary-deep)]';
            const formattedVal =
              typeof s.value === 'number' && Number.isFinite(s.value)
                ? s.value.toLocaleString('th-TH', { maximumFractionDigits: 2 })
                : s.value;

            const resolveTargetReportType = (): string | undefined => {
              if (userRole === 'GENERAL_USER') return undefined;
              const label = String(s.label || '');
              if (label.includes('สาย')) return 'LATENESS';
              if (label.includes('ออกก่อน')) return 'EARLY_CHECKOUT';
              if (label.includes('ไม่สแกน') || label.includes('ขาด')) return 'MISSING_SCANS';
              if (label.includes('ระหว่างกะ') || label.includes('กำลังปฏิบัติงาน')) {
                return 'IN_PROGRESS_TODAY';
              }
              if (label.includes('วันหยุด')) return 'HOLIDAY_WORK';
              if (label.includes('ลาครึ่งวัน')) return 'HALF_DAY_LEAVE';
              return 'DAILY_ATTENDANCE';
            };
            const targetReportType = resolveTargetReportType();

            const cardIcon =
              s.tone === 'danger' ? (
                <AlertTriangle className={`w-4 h-4 ${iconColorClass}`} />
              ) : s.tone === 'warning' ? (
                s.label.includes('นาที') ? (
                  <Clock className={`w-4 h-4 ${iconColorClass}`} />
                ) : s.label.includes('บุคลากร') ? (
                  <Users className={`w-4 h-4 ${iconColorClass}`} />
                ) : (
                  <AlertTriangle className={`w-4 h-4 ${iconColorClass}`} />
                )
              ) : s.tone === 'success' ? (
                <CheckCircle2 className={`w-4 h-4 ${iconColorClass}`} />
              ) : (
                <BarChart3 className={`w-4 h-4 ${iconColorClass}`} />
              );

            return {
              id: s.id,
              label: s.label,
              value: formattedVal,
              unit: s.unit,
              tone: s.tone,
              active: targetReportType ? reportType === targetReportType : false,
              onClick: targetReportType
                ? () => {
                    setReportType(targetReportType);
                    setSortColIdx(null);
                    setPage(1);
                  }
                : undefined,
              icon: cardIcon,
            };
          })}
        />
      )}

      {reportType === 'DEPARTMENT_SUMMARY' && filteredAndSortedRows.length > 0 && (() => {
        const heatmapRows: AnalyticsHeatmapRow[] = filteredAndSortedRows.slice(0, 20).map((row) => {
          const deptName = String(row[0] ?? 'ไม่ระบุ');
          const totalShifts = Number(row[1] ?? 0);
          const lateOcc = Number(row[3] ?? 0);
          const noScan = Number(row[5] ?? 0);
          const onTime = Math.max(0, totalShifts - lateOcc - noScan);
          const safeTotal = Math.max(1, totalShifts);
          return {
            id: deptName,
            label: deptName,
            subtitle: `${totalShifts.toLocaleString('th-TH')} เวร · สาย ${Number(row[4] ?? 0).toLocaleString('th-TH')} น.`,
            cells: [
              {
                key: 'ontime',
                label: 'ปกติ',
                count: onTime,
                total: totalShifts,
                rate: Math.round((onTime / safeTotal) * 1000) / 10,
                tone: 'success',
                onClick: userRole !== 'GENERAL_USER' ? () => setDepartmentFilter((p) => (p === deptName ? '' : deptName)) : undefined,
              },
              {
                key: 'late',
                label: 'สาย',
                count: lateOcc,
                total: totalShifts,
                rate: Math.round((lateOcc / safeTotal) * 1000) / 10,
                tone: 'warning',
                onClick: userRole !== 'GENERAL_USER' ? () => setDepartmentFilter((p) => (p === deptName ? '' : deptName)) : undefined,
              },
              {
                key: 'noscan',
                label: 'ขาดสแกน',
                count: noScan,
                total: totalShifts,
                rate: Math.round((noScan / safeTotal) * 1000) / 10,
                tone: 'danger',
                onClick: userRole !== 'GENERAL_USER' ? () => setDepartmentFilter((p) => (p === deptName ? '' : deptName)) : undefined,
              },
            ],
          };
        });
        return (
          <AttendanceAnalyticsHeatmap
            title="แผนที่ความหนาแน่นสถิติการลงเวลารายกลุ่มงาน (Heatmap)"
            subtitle="เปรียบเทียบอัตราการลงเวลาปกติ มาสาย และขาดสแกนของแต่ละหน่วยงานจากข้อมูลจริง"
            columns={[
              { key: 'ontime', label: 'ลงเวลาปกติ' },
              { key: 'late', label: 'มาสาย' },
              { key: 'noscan', label: 'ขาดสแกน' },
            ]}
            rows={heatmapRows}
            testId="reports-department-heatmap"
          />
        );
      })()}

      {/* Preview Table */}
      <div className="ent-table-wrapper print:hidden">
        <div className="px-5 py-4 border-b border-[var(--iw-border)] bg-[var(--iw-surface)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <SectionHeader
            title={`พรีวิวข้อมูลรายงาน (${effectiveTotalRows.toLocaleString('th-TH')} รายการ)`}
            subtitle="ไฟล์ Excel (.xlsx) ที่ดาวน์โหลดจะแยกชีตสรุปภาพรวมและชีตรายละเอียดให้ครบถ้วนโดยป้องกันสูตรอันตรายอัตโนมัติ"
          />
          <div className="relative w-full sm:w-64">
            <Search
              className="w-4 h-4 text-[var(--iw-text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              aria-label="ค้นหาในพรีวิวรายงาน"
              value={rankSearch}
              onChange={(e) => {
                setRankSearch(e.target.value);
                setPage(1);
              }}
              placeholder="ค้นหาชื่อ รหัส หรือหน่วยงาน..."
              className="ent-input ent-input-with-icon pr-9 w-full"
            />
            {rankSearch && (
              <button
                type="button"
                onClick={() => {
                  setRankSearch('');
                  setPage(1);
                }}
                aria-label="ล้างคำค้นหาในพรีวิวรายงาน"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded text-[var(--iw-text-muted)] hover:text-[var(--iw-text)] hover:bg-[var(--iw-surface-hover)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {loading ? (
          <TableLoadingSkeleton rows={6} cols={Math.max(headers.length, 5)} />
        ) : (
          <div className="overflow-x-auto max-h-[68vh]">
            <table className="his-table">
              <thead>
                <tr>
                  <th scope="col" className="w-12 text-center">
                    #
                  </th>
                  {headers.map((header, idx) => {
                    const isActive = sortColIdx === idx;
                    const meta = columnMetas[idx];
                    const alignClass =
                      meta?.align === 'right'
                        ? 'text-right'
                        : meta?.align === 'center'
                          ? 'text-center'
                          : 'text-left';
                    const justifyClass =
                      meta?.align === 'right'
                        ? 'justify-end'
                        : meta?.align === 'center'
                          ? 'justify-center'
                          : 'justify-start';
                    return (
                      <th
                        key={`${header}-${idx}`}
                        scope="col"
                        aria-sort={isActive ? (sortDir === 'ASC' ? 'ascending' : 'descending') : 'none'}
                        onClick={() => handleSortColumn(idx)}
                        className={`cursor-pointer select-none hover:bg-[var(--iw-surface-hover)] whitespace-nowrap ${alignClass}`}
                      >
                        <div className={`inline-flex items-center gap-1 w-full ${justifyClass}`}>
                          <span
                            className={
                              isActive
                                ? 'text-[var(--iw-primary-deep)] font-bold'
                                : 'text-[var(--iw-text-secondary)]'
                            }
                          >
                            {header}
                          </span>
                          {isActive && (
                            <span className="text-[var(--iw-primary)] font-mono text-[11px] shrink-0">
                              {sortDir === 'ASC' ? '▲' : '▼'}
                            </span>
                          )}
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {pagedRows.length === 0 ? (
                  <TableEmptyState
                    colSpan={Math.max(headers.length + 1, 2)}
                    title="ไม่พบข้อมูลรายงานตามตัวกรองและช่วงวันที่ที่เลือก"
                  />
                ) : (
                  pagedRows.map((row, rIdx) => (
                    <tr key={`row-${(page - 1) * numericSize + rIdx}`}>
                      <td className="text-center font-mono tabular-nums text-[var(--iw-text-muted)] text-[12.5px]">
                        {((page - 1) * numericSize + rIdx + 1).toLocaleString('th-TH')}
                      </td>
                      {row.map((cell, cIdx) => {
                        const meta = columnMetas[cIdx];
                        const rawStr = cell === null || cell === undefined ? '' : String(cell).trim();

                        if (meta?.kind === 'status') {
                          const upper = rawStr.toUpperCase();
                          const headerName = headers[cIdx]?.trim() || '';
                          const isReviewCol =
                            headerName.includes('ตรวจ HR') ||
                            upper === 'PENDING' ||
                            upper === 'REVIEWED' ||
                            upper === 'VERIFIED_APPROVED' ||
                            upper === 'NEEDS_RE_REVIEW';

                          if (isReviewCol && rawStr) {
                            return (
                              <td key={`cell-${rIdx}-${cIdx}`} className="text-left whitespace-nowrap">
                                <ReviewStatusLabel status={upper} />
                              </td>
                            );
                          }
                          if (isKnownAttendanceStatus(upper)) {
                            const statusMeta = getAttendanceStatusMeta(upper);
                            const StatusIcon = statusMeta.icon;
                            return (
                              <td key={`cell-${rIdx}-${cIdx}`} className="text-left whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[11.5px] font-semibold whitespace-nowrap ${statusMeta.badgeClass}`}
                                >
                                  <StatusIcon
                                    className={`w-3 h-3 shrink-0 ${statusMeta.iconColor}`}
                                    aria-hidden="true"
                                  />
                                  <span>{statusMeta.thaiLabel}</span>
                                </span>
                              </td>
                            );
                          }
                          return (
                            <td key={`cell-${rIdx}-${cIdx}`} className="text-left text-[var(--iw-text)]">
                              {rawStr || '—'}
                            </td>
                          );
                        }

                        if (meta?.kind === 'number') {
                          const num = typeof cell === 'number' ? cell : Number(cell);
                          const isValid = cell !== null && cell !== undefined && cell !== '' && Number.isFinite(num);
                          const formatted = isValid
                            ? num.toLocaleString('th-TH', {
                                minimumFractionDigits: 0,
                                maximumFractionDigits: meta.decimals,
                              })
                            : '—';

                          const toneClass = !isValid
                            ? 'text-[var(--iw-text-muted)]'
                            : num === 0 && meta.riskTone !== 'none'
                              ? 'text-[var(--iw-text-muted)] font-normal'
                              : num > 0 && meta.riskTone === 'danger'
                                ? 'text-[var(--iw-danger-fg)] font-semibold'
                                : num > 0 && meta.riskTone === 'warning'
                                  ? 'text-[var(--iw-warning-fg)] font-semibold'
                                  : 'text-[var(--iw-text)] font-semibold';

                          return (
                            <td
                              key={`cell-${rIdx}-${cIdx}`}
                              className={`text-right font-mono tabular-nums whitespace-nowrap ${toneClass}`}
                            >
                              {formatted}
                            </td>
                          );
                        }

                        if (meta?.kind === 'code') {
                          const headerName = headers[cIdx]?.trim() || '';
                          const isWorkDateCol =
                            (headerName === 'วันที่' || headerName === 'วันที่เวร') &&
                            /^\d{4}-\d{2}-\d{2}/.test(rawStr);
                          if (isWorkDateCol) {
                            const personIdx = headers.findIndex((h) => h.trim() === 'รหัสบุคลากร');
                            const deptIdx = headers.findIndex((h) => h.trim() === 'หน่วยงาน');
                            return (
                              <td key={`cell-${rIdx}-${cIdx}`} className="text-left whitespace-nowrap">
                                <WorkDateHolidayCell
                                  workDate={rawStr}
                                  personId={personIdx >= 0 ? String(row[personIdx] || '') : undefined}
                                  departmentName={deptIdx >= 0 ? String(row[deptIdx] || '') : undefined}
                                  compact
                                />
                              </td>
                            );
                          }
                          const displayVal = rawStr && rawStr !== '-' ? rawStr : '—';
                          return (
                            <td
                              key={`cell-${rIdx}-${cIdx}`}
                              className={`text-center font-mono tabular-nums whitespace-nowrap ${
                                displayVal === '—'
                                  ? 'text-[var(--iw-text-muted)]'
                                  : 'text-[var(--iw-text)]'
                              }`}
                            >
                              {displayVal}
                            </td>
                          );
                        }

                        const displayText = rawStr && rawStr !== '-' ? rawStr : '—';
                        return (
                          <td
                            key={`cell-${rIdx}-${cIdx}`}
                            className={`text-left ${
                              displayText === '—'
                                ? 'text-[var(--iw-text-muted)]'
                                : cIdx === 0 || headers[cIdx]?.includes('ชื่อ-สกุล')
                                  ? 'font-medium text-[var(--iw-text)] min-w-[160px]'
                                  : 'text-[var(--iw-text)]'
                            }`}
                          >
                            {displayText}
                          </td>
                        );
                      })}
                    </tr>
                  ))
                )}
              </tbody>
              {additiveTotals && filteredAndSortedRows.length > 0 && (
                <tfoot>
                  <tr>
                    <td className="text-center font-mono text-[12px] text-[var(--iw-text-muted)]">
                      Σ
                    </td>
                    {headers.map((header, cIdx) => {
                      const meta = columnMetas[cIdx];
                      const sumVal = additiveTotals[cIdx];

                      if (cIdx === 0) {
                        return (
                          <td key={`total-${cIdx}`} className="text-left">
                            <span className="text-[var(--iw-primary-deep)] font-bold">
                              รวมคอลัมน์ที่บวกได้
                            </span>{' '}
                            <span className="text-[12px] font-normal text-[var(--iw-text-secondary)] font-mono tabular-nums">
                              ({filteredAndSortedRows.length.toLocaleString('th-TH')} รายการ)
                            </span>
                          </td>
                        );
                      }

                      if (meta?.isAdditive && typeof sumVal === 'number') {
                        const toneClass =
                          sumVal > 0 && meta.riskTone === 'danger'
                            ? 'text-[var(--iw-danger-fg)]'
                            : sumVal > 0 && meta.riskTone === 'warning'
                              ? 'text-[var(--iw-warning-fg)]'
                              : 'text-[var(--iw-text)]';
                        return (
                          <td
                            key={`total-${cIdx}`}
                            className={`text-right font-mono tabular-nums font-bold whitespace-nowrap ${toneClass}`}
                          >
                            {sumVal.toLocaleString('th-TH', {
                              maximumFractionDigits: meta.decimals,
                            })}
                          </td>
                        );
                      }

                      if (meta?.kind === 'number') {
                        return (
                          <td
                            key={`total-${cIdx}`}
                            className="text-right font-mono text-[var(--iw-text-muted)] font-normal"
                            title={`คอลัมน์ "${header}" ไม่นำมาบวกรวมข้ามแถวเพื่อป้องกันค่าบิดเบือน`}
                          >
                            —
                          </td>
                        );
                      }

                      return (
                        <td
                          key={`total-${cIdx}`}
                          className={`${meta?.align === 'center' ? 'text-center' : 'text-left'} text-[var(--iw-text-muted)]`}
                        />
                      );
                    })}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}

        <TablePaginationBar
          currentPage={page}
          pageSize={pageSize}
          totalItems={effectiveTotalRows}
          onPageChange={setPage}
          onPageSizeChange={(next) => {
            setPageSize(next);
            setPage(1);
          }}
        />
      </div>

      {/* Dedicated Print / PDF Report Sheet (isolated font & layout for @media print) */}
      <section
        data-testid="report-print-sheet"
        data-print-preserve="true"
        className="hidden print:block print-preserve-font text-slate-900 bg-white p-2 space-y-3"
      >
        <div className="border-b-2 border-slate-800 pb-2">
          <div className="text-[16px] font-bold">
            โรงพยาบาลสามชุก — {reportData?.titleThai || 'รายงานเวลาปฏิบัติงาน'}
          </div>
          <div className="text-[12px] text-slate-700 mt-0.5">
            {reportData?.subtitleThai || effectiveRange.thaiPeriodLabel}
          </div>
        </div>

        {normalizedSummaryCards.length > 0 && (
          <div
            className={`grid gap-2 text-[11.5px] ${
              normalizedSummaryCards.length >= 6
                ? 'grid-cols-3'
                : normalizedSummaryCards.length === 4
                  ? 'grid-cols-4'
                  : normalizedSummaryCards.length === 2
                    ? 'grid-cols-2'
                    : 'grid-cols-1'
            }`}
          >
            {normalizedSummaryCards.map((s) => (
              <div key={`print-${s.id}`} className="border border-slate-300 rounded px-2 py-1.5">
                <div className="text-slate-600">{s.label}</div>
                <div className="font-bold font-mono">
                  {typeof s.value === 'number' ? s.value.toLocaleString('th-TH') : s.value} {s.unit}
                </div>
              </div>
            ))}
          </div>
        )}

        <table className="w-full border-collapse text-[11.5px]">
          <thead>
            <tr className="bg-slate-100">
              <th className="border border-slate-400 px-2 py-1 text-center">#</th>
              {headers.map((h, i) => (
                <th key={`ph-${i}`} className="border border-slate-400 px-2 py-1 text-left">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filteredAndSortedRows.map((row, rIdx) => (
              <tr key={`pr-${rIdx}`}>
                <td className="border border-slate-300 px-2 py-1 text-center font-mono">
                  {(rIdx + 1).toLocaleString('th-TH')}
                </td>
                {row.map((cell, cIdx) => {
                  const meta = columnMetas[cIdx];
                  const val =
                    typeof cell === 'number' && Number.isFinite(cell)
                      ? cell.toLocaleString('th-TH', { maximumFractionDigits: meta?.decimals || 0 })
                      : String(cell ?? '—');
                  return (
                    <td
                      key={`pc-${rIdx}-${cIdx}`}
                      className={`border border-slate-300 px-2 py-1 ${
                        meta?.align === 'right'
                          ? 'text-right font-mono'
                          : meta?.align === 'center'
                            ? 'text-center font-mono'
                            : 'text-left'
                      }`}
                    >
                      {val}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
