/**
 * ============================================================================
 * หน้าจัดการเครื่องสแกนและตรวจสอบข้อมูลสแกนต้นฉบับ 6 ฟิลด์ (Scanners & Immutable Raw Scans)
 * ไฟล์: frontend/src/pages/RawScansView.tsx
 * ============================================================================
 */
import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  RefreshCw,
  Upload,
  Plus,
  PanelRightOpen,
  CheckCircle2,
  AlertTriangle,
  Radio,
  Search,
  Eye,
  CalendarClock,
  Info,
  Clock,
  History,
  ChevronDown,
  ChevronUp,
  Wrench,
  RotateCcw,
  ShieldCheck,
  Lock,
  Loader2,
  Cpu,
  X,
} from 'lucide-react';
import { apiRequest, ApiClientError, type AuthUser } from '../services/api.ts';
import { ErrorBanner } from '../components/StatusText.tsx';
import {
  PageHeader,
  SectionHeader,
  AnimatedMetricCard,
  LiveStatusIndicator,
  WorkflowPipeline,
  DeviceCard,
  StatusBadge,
  TabBar,
  CenteredModal,
  SortableHeader,
  TablePaginationBar,
  TableEmptyState,
  TableLoadingSkeleton,
  RequiredMark,
  SharedModal,
  ConfirmDialog,
  ProgressDialog,
  SearchableComboBox,
  IconActionButton,
  ActiveFilterChips,
  QuickPreviewPopover,
  type FilterChipItem,
  type PageSizeOption,
  type WorkflowStageItem,
} from '../components/common/SharedComponents.tsx';
import { useToast } from '../components/common/ToastContext.tsx';
import { PageHelpAction } from '../components/common/ContextualHelp.tsx';
import type { NavViewKey } from '../components/layout/Sidebar.tsx';
import { useDebouncedValue, isAbortError } from '../hooks/useAsyncRequest.ts';
import { useEffectiveDatePolicy } from '../hooks/useEffectiveDatePolicy.ts';
import {
  formatThaiDate,
  formatThaiDateTime,
  getCurrentBangkokDateParts,
  getFiscalYearBeForDate,
  resolveFiscalYearRange,
} from '../utils/thaiFormat.ts';
import { ScannerTimeManagementPanel } from '../components/scanners/ScannerTimeManagementPanel.tsx';

type SyncHistoryPeriod = 'TODAY' | '7D' | '30D' | 'FISCAL_YEAR' | 'CUSTOM' | 'ALL';
type ScannerSyncMode = 'TODAY' | 'DATE_RANGE' | 'ALL_RECORDS';
type ScannerTabKey = 'SYNC' | 'DEVICES' | 'SCHEDULES' | 'HISTORY' | 'TIME_MANAGEMENT';

const THAI_MONTH_NAMES = [
  'มกราคม',
  'กุมภาพันธ์',
  'มีนาคม',
  'เมษายน',
  'พฤษภาคม',
  'มิถุนายน',
  'กรกฎาคม',
  'สิงหาคม',
  'กันยายน',
  'ตุลาคม',
  'พฤศจิกายน',
  'ธันวาคม',
];

function formatThaiYearMonth(ym?: string | null): string {
  if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return ym || '-';
  const [y, m] = ym.split('-').map(Number);
  const name = THAI_MONTH_NAMES[m - 1] || String(m);
  return `${name} ${y + 543} (${ym})`;
}

function formatDurationMs(ms?: number | null): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '-';
  if (ms < 1000) return `${ms.toLocaleString('th-TH')} มิลลิวินาที`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)} วินาที`;
  const mins = Math.floor(sec / 60);
  const remSec = Math.round(sec % 60);
  return `${mins} นาที ${remSec} วินาที`;
}

function formatJobStageLabel(stage?: string | null): string | null {
  switch (String(stage || '').toUpperCase()) {
    case 'READING_SCANNER':
      return 'ขั้นที่ 1/4 อ่านข้อมูลจากเครื่องสแกน';
    case 'DEDUPLICATING':
      return 'ขั้นที่ 2/4 คัดกรองและตรวจสอบรายการซ้ำ';
    case 'MAPPING':
      return 'ขั้นที่ 3/4 จับคู่รหัสสแกนกับทะเบียนบุคลากร';
    case 'PROCESSING_ATTENDANCE':
      return 'ขั้นที่ 4/4 ประมวลผลเวลาปฏิบัติงานและตารางเวร';
    case 'PARTIAL_SUCCESS':
      return 'เสร็จสิ้นบางส่วน (บางเครื่องเชื่อมต่อไม่ได้)';
    case 'COMPLETED':
      return 'ดำเนินการเสร็จสมบูรณ์';
    case 'FAILED':
      return 'ดำเนินการไม่สำเร็จ';
    default:
      return null;
  }
}

function shiftYmdDays(baseYmd: string, deltaDays: number): string {
  const [y, m, d] = baseYmd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
}

function diffYmdDays(startYmd: string, endYmd: string): number {
  const [sy, sm, sd] = startYmd.split('-').map(Number);
  const [ey, em, ed] = endYmd.split('-').map(Number);
  return Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(sy, sm - 1, sd)) / 86_400_000);
}

function isValidCalendarYmd(ymd: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() + 1 === month &&
    dt.getUTCDate() === day
  );
}

function formatSyncScopeLabel(scopeMode?: string | null): string {
  const mode = String(scopeMode || 'ALL_RECORDS').toUpperCase();
  if (mode === 'TODAY') return 'วันนี้';
  if (mode === 'DATE_RANGE' || mode === 'CUSTOM_RANGE') return 'เลือกช่วงวันที่';
  if (
    mode === 'ALL_RECORDS' ||
    mode === 'FULL_HISTORICAL' ||
    mode === 'ALL' ||
    mode === 'ALL_SUPPORTED'
  ) {
    return 'ดึงข้อมูลทั้งหมด (Admin)';
  }
  if (mode === 'THIS_MONTH') return 'เดือนนี้ (ประวัติเดิม)';
  if (mode === 'PREVIOUS_MONTH') return 'เดือนที่แล้ว (ประวัติเดิม)';
  if (mode === 'MONTHLY') return 'รายเดือน (ประวัติเดิม)';
  return 'ดึงข้อมูลทั้งหมด';
}

function formatFilterStrategyLabel(strategy?: string | null): string {
  if (strategy === 'BACKEND_POST_READ_FILTER') {
    return 'อ่านจากโปรแกรมเครื่องสแกน แล้วคัดกรองช่วงเวลาบน Backend ก่อนบันทึก';
  }
  if (strategy === 'EXE_DAYS_WINDOW_NO_POST_FILTER') {
    return 'อ่านจากโปรแกรม ScannerSyncCli.exe ตามจำนวนวันสูงสุดโดยไม่ตัดช่วงเวลาย่อย';
  }
  if (strategy === 'ALL_DEVICE_EVENTS_NO_POST_FILTER') {
    return 'อ่านข้อมูลทั้งหมดจากโปรแกรมเครื่องสแกนโดยไม่ตัดช่วงเวลาย่อย';
  }
  return 'ดึงข้อมูลตามรอบปกติ';
}

function renderUsageStatus(rs: any) {
  if (!rs.matched_person_id) {
    return (
      <div className="space-y-1">
        <StatusBadge
          tone="danger"
          label={`ยังไม่ถูกจับคู่ (${rs.mapping_state || 'UNMATCHED'})`}
          compact
        />
        {rs.unmatched_reason_thai && (
          <div className="text-[12px] text-[var(--iw-danger-fg)] leading-snug font-medium">
            สาเหตุ: {rs.unmatched_reason_thai}
          </div>
        )}
      </div>
    );
  }
  if (rs.usage_role === 'CHECK_IN') {
    return (
      <StatusBadge
        tone="success"
        label={`ใช้เป็น IN (${rs.used_shift_code || `เวร #${rs.used_attendance_id}`})`}
        compact
      />
    );
  }
  if (rs.usage_role === 'CHECK_OUT') {
    return (
      <StatusBadge
        tone="info"
        label={`ใช้เป็น OUT (${rs.used_shift_code || `เวร #${rs.used_attendance_id}`})`}
        compact
      />
    );
  }
  return <StatusBadge tone="neutral" label="สแกนเพิ่มเติม" icon={null} compact />;
}

export function RawScansView({
  mode,
  user,
  onNavigate,
  embedded = false,
  accessScope,
}: {
  mode: 'rawScans' | 'scanners';
  user: AuthUser;
  onNavigate?: (view: NavViewKey) => void;
  embedded?: boolean;
  accessScope?: 'operational' | 'admin_config';
}) {
  const effectiveScope: 'operational' | 'admin_config' =
    user.role === 'ADMIN' && accessScope !== 'operational' ? 'admin_config' : 'operational';
  const isAdminConfigScope = effectiveScope === 'admin_config';
  const initialBkk = useMemo(() => getCurrentBangkokDateParts(), []);
  const [workspaceMode, setWorkspaceMode] = useState<'rawScans' | 'scanners'>(mode);
  const [activeScannerTab, setActiveScannerTab] = useState<ScannerTabKey>('SYNC');
  const [showAdvancedTools, setShowAdvancedTools] = useState(false);

  useEffect(() => {
    setWorkspaceMode(mode);
  }, [mode]);

  const [rawScans, setRawScans] = useState<any[]>([]);
  const [rawTotalCount, setRawTotalCount] = useState(0);
  const [rawUnmatchedCount, setRawUnmatchedCount] = useState(0);
  const [scannerData, setScannerData] = useState<any>(null);
  const [search, setSearch] = useState('');
  const [machineFilter, setMachineFilter] = useState('');
  const [mappingState, setMappingState] = useState('');
  const [scanDateFrom, setScanDateFrom] = useState('');
  const [scanDateTo, setScanDateTo] = useState('');
  const [onlyMultiScan, setOnlyMultiScan] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Sync Runs History Filters & Pagination
  const [historyPeriod, setHistoryPeriod] = useState<SyncHistoryPeriod>('30D');
  const [historyDateFrom, setHistoryDateFrom] = useState(initialBkk.monthStartYmd);
  const [historyDateTo, setHistoryDateTo] = useState(initialBkk.todayYmd);
  const [historyMachineNo, setHistoryMachineNo] = useState('');
  const [historyStatus, setHistoryStatus] = useState('ALL');
  const [historyItems, setHistoryItems] = useState<any[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyPageSize, setHistoryPageSize] = useState<PageSizeOption>(25);
  const [selectedSyncRunDetail, setSelectedSyncRunDetail] = useState<any | null>(null);

  // Immediate Scanner Sync Controls (3 modes: TODAY, DATE_RANGE, ALL_RECORDS)
  const [syncMode, setSyncMode] = useState<ScannerSyncMode>('TODAY');
  const [syncDateFrom, setSyncDateFrom] = useState(initialBkk.todayYmd);
  const [syncTimeFrom, setSyncTimeFrom] = useState('00:00');
  const [syncDateTo, setSyncDateTo] = useState(initialBkk.todayYmd);
  const [syncTimeTo, setSyncTimeTo] = useState('23:59');
  const [syncMachineNo, setSyncMachineNo] = useState('');
  const [lastSyncResult, setLastSyncResult] = useState<any | null>(null);
  const [processingHistorical, setProcessingHistorical] = useState(false);
  const [lastHistoricalProcessResult, setLastHistoricalProcessResult] = useState<any | null>(null);
  const [confirmSyncOpen, setConfirmSyncOpen] = useState(false);
  const [reauthActionMode, setReauthActionMode] = useState<'SCANNER_SYNC' | 'EXISTING_RAW_REPROCESS'>(
    'SCANNER_SYNC'
  );
  const [pendingRetryBatches, setPendingRetryBatches] = useState<Array<{
    dateFrom: string;
    dateTo: string;
  }> | null>(null);
  const [existingRawPreview, setExistingRawPreview] = useState<any | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [impactAcknowledged, setImpactAcknowledged] = useState(false);
  const [confirmPassword, setConfirmPassword] = useState('');
  const [reauthError, setReauthError] = useState<string | null>(null);
  const [historicalConfirmData, setHistoricalConfirmData] = useState<{
    source: 'SCANNER_SYNC' | 'EXISTING_RAW';
    confirmationToken: string;
    summary: any;
  } | null>(null);
  const [historicalConfirmChecked, setHistoricalConfirmChecked] = useState(false);
  const [historicalConfirmSubmitting, setHistoricalConfirmSubmitting] = useState(false);
  const [historicalConfirmError, setHistoricalConfirmError] = useState<string | null>(null);
  const [syncingHardware, setSyncingHardware] = useState(false);
  const [syncProgressOpen, setSyncProgressOpen] = useState(false);
  const [syncStepLabel, setSyncStepLabel] = useState('กำลังเชื่อมต่อเครื่องสแกนลายนิ้วมือ...');
  const [syncStageLabel, setSyncStageLabel] = useState<string | null>(null);
  const [syncPercent, setSyncPercent] = useState<number | null>(null);
  const [syncStatus, setSyncStatus] = useState<'RUNNING' | 'SUCCESS' | 'PARTIAL_SUCCESS' | 'FAILED'>(
    'RUNNING'
  );
  const [syncSummaryText, setSyncSummaryText] = useState<string | null>(null);
  const [syncErrorText, setSyncErrorText] = useState<string | null>(null);

  // Sorting & Pagination for Raw Scans
  const [sortKey, setSortKey] = useState('canonical_bkk_time');
  const [sortDir, setSortDir] = useState<'ASC' | 'DESC'>('DESC');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSizeOption>(25);
  const [rawDisplayLimit, setRawDisplayLimit] = useState(100);

  // Raw Scan Payload & Device Inspector Modals
  const [selectedScanModal, setSelectedScanModal] = useState<any | null>(null);
  const [selectedDeviceDetail, setSelectedDeviceDetail] = useState<any | null>(null);

  // New Scanner Device form (ADMIN only)
  const [machineNo, setMachineNo] = useState(4);
  const [deviceName, setDeviceName] = useState('');
  const [ipAddress, setIpAddress] = useState('');
  const [locationName, setLocationName] = useState('');

  // New Schedule form (ADMIN only)
  const [scheduleLabel, setScheduleLabel] = useState('');
  const [cronTime, setCronTime] = useState('12:30');

  // 6-Field EXE Contract Payload Ingestion (ADMIN only)
  const [jsonPayloadText, setJsonPayloadText] = useState(() =>
    JSON.stringify(
      [
        {
          machineNo: 1,
          enrollNumber: '1001',
          scanDateTime: `${initialBkk.todayYmd} 07:48:00`,
          verifyMode: 1,
          inOutMode: 0,
          workCode: 0,
        },
        {
          machineNo: 1,
          enrollNumber: '1001',
          scanDateTime: `${initialBkk.todayYmd} 16:04:00`,
          verifyMode: 1,
          inOutMode: 1,
          workCode: 0,
        },
      ],
      null,
      2
    )
  );

  const debouncedSearch = useDebouncedValue(search, 280);
  const rawAbortRef = useRef<AbortController | null>(null);
  const rawSeqRef = useRef(0);
  const historyAbortRef = useRef<AbortController | null>(null);
  const historySeqRef = useRef(0);

  const loadScannersOnly = useCallback(async () => {
    try {
      const scRes = await apiRequest('/scanners');
      setScannerData(scRes);
    } catch {
      // handled on main loadData when needed
    }
  }, []);

  const effectivePolicy = useEffectiveDatePolicy();
  const activeFyBe = Math.max(
    effectivePolicy.initialFiscalYearBe,
    getFiscalYearBeForDate(getCurrentBangkokDateParts().todayYmd)
  );
  const activeFyRange = useMemo(() => resolveFiscalYearRange(activeFyBe), [activeFyBe]);

  const loadSyncHistory = useCallback(async () => {
    historyAbortRef.current?.abort();
    const controller = new AbortController();
    historyAbortRef.current = controller;
    const seq = ++historySeqRef.current;
    try {
      const qs = new URLSearchParams({
        period: historyPeriod === 'FISCAL_YEAR' ? 'CUSTOM' : historyPeriod,
        status: historyStatus,
        page: String(historyPageSize === 'ALL' ? 1 : historyPage),
        pageSize: historyPageSize === 'ALL' ? 'ALL' : String(historyPageSize),
        ...(historyPeriod === 'CUSTOM'
          ? { dateFrom: historyDateFrom, dateTo: historyDateTo }
          : historyPeriod === 'FISCAL_YEAR'
            ? { dateFrom: activeFyRange.dateFrom, dateTo: activeFyRange.dateTo }
            : {}),
        ...(historyMachineNo ? { machineNo: historyMachineNo } : {}),
      });
      const res = await apiRequest(`/sync-runs?${qs.toString()}`, { signal: controller.signal });
      if (controller.signal.aborted || seq !== historySeqRef.current) return;
      setHistoryItems(res.items || []);
      setHistoryTotal(Number(res.total || (res.items || []).length));
    } catch {
      // fallback silently
    }
  }, [
    historyPeriod,
    historyStatus,
    historyPage,
    historyPageSize,
    historyDateFrom,
    historyDateTo,
    historyMachineNo,
    activeFyRange.dateFrom,
    activeFyRange.dateTo,
  ]);

  const loadData = useCallback(
    async (clearError = true) => {
      rawAbortRef.current?.abort();
      const controller = new AbortController();
      rawAbortRef.current = controller;
      const seq = ++rawSeqRef.current;

      setLoading(true);
      if (clearError) {
        setError(null);
      }
      try {
        const effectivePageSize = pageSize === 'ALL' ? 'ALL' : pageSize;
        const qs = new URLSearchParams({
          page: String(pageSize === 'ALL' ? 1 : page),
          pageSize: String(effectivePageSize),
          sortBy: sortKey,
          sortDir,
          ...(debouncedSearch ? { search: debouncedSearch } : {}),
          ...(machineFilter ? { machineNo: machineFilter } : {}),
          ...(mappingState ? { mappingState } : {}),
          ...(scanDateFrom ? { dateFrom: scanDateFrom } : {}),
          ...(scanDateTo ? { dateTo: scanDateTo } : {}),
          ...(onlyMultiScan ? { onlyMultiScan: '1' } : {}),
        });
        const rsRes = await apiRequest(`/raw-scans?${qs.toString()}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted || seq !== rawSeqRef.current) return;
        const items = rsRes.items || [];
        setRawScans(items);
        setRawTotalCount(Number(rsRes.totalCount ?? items.length));
        setRawUnmatchedCount(
          Number(rsRes.unmatchedCount ?? items.filter((r: any) => !r.matched_person_id).length)
        );
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted || seq !== rawSeqRef.current) return;
        if (err instanceof ApiClientError) {
          setError({ code: err.code, message: err.message });
        } else {
          setError({ message: 'ไม่สามารถดึงข้อมูลสแกนต้นฉบับหรือเครื่องสแกนได้' });
        }
      } finally {
        if (seq === rawSeqRef.current && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [
      page,
      pageSize,
      sortKey,
      sortDir,
      debouncedSearch,
      machineFilter,
      mappingState,
      scanDateFrom,
      scanDateTo,
      onlyMultiScan,
    ]
  );

  useEffect(() => {
    void loadScannersOnly();
  }, [loadScannersOnly]);

  useEffect(() => {
    void loadData();
    return () => {
      rawAbortRef.current?.abort();
    };
  }, [loadData]);

  useEffect(() => {
    void loadSyncHistory();
    return () => {
      historyAbortRef.current?.abort();
    };
  }, [loadSyncHistory]);

  // กู้คืนสถานะการซิงก์เครื่องสแกนหากรีเฟรชหน้าจอระหว่างทำงาน
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    async function checkActiveScannerJob() {
      try {
        const res = await apiRequest('/jobs/active?type=SCANNER_MANUAL_SYNC');
        if (res?.inProgress && res?.activeJob) {
          setSyncingHardware(true);
          setSyncProgressOpen(true);
          setSyncStatus('RUNNING');
          setSyncStepLabel(res.activeJob.currentStep || 'กำลังดึงข้อมูลจากเครื่องสแกน...');
          setSyncStageLabel(formatJobStageLabel(res.activeJob.stage));
          setSyncPercent(
            typeof res.activeJob.progressPercent === 'number'
              ? Math.min(99, res.activeJob.progressPercent)
              : null
          );
        } else if (syncingHardware && res?.latestJob && res.latestJob.status !== 'RUNNING') {
          setSyncingHardware(false);
          const latestStatus =
            res.latestJob.status === 'SUCCESS'
              ? 'SUCCESS'
              : res.latestJob.status === 'PARTIAL_SUCCESS'
                ? 'PARTIAL_SUCCESS'
                : 'FAILED';
          setSyncPercent(latestStatus === 'FAILED' ? null : 100);
          setSyncStatus(latestStatus);
          setSyncStageLabel(formatJobStageLabel(res.latestJob.stage || latestStatus));
          setSyncStepLabel(res.latestJob.currentStep || 'ดำเนินการเสร็จสิ้น');
          await loadData(false);
          await loadSyncHistory();
        }
      } catch {
        // ignore
      }
    }
    checkActiveScannerJob();
    if (syncingHardware) {
      timer = setInterval(checkActiveScannerJob, 1500);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [syncingHardware, loadData, loadSyncHistory]);

  function handleSort(key: string) {
    if (sortKey === key) {
      setSortDir((d) => (d === 'ASC' ? 'DESC' : 'ASC'));
    } else {
      setSortKey(key);
      setSortDir('DESC');
    }
    setPage(1);
  }

  const pagedScans = rawScans;
  const visibleScans = useMemo(() => {
    if (pageSize === 'ALL' && pagedScans.length > rawDisplayLimit) {
      return pagedScans.slice(0, rawDisplayLimit);
    }
    return pagedScans;
  }, [pagedScans, pageSize, rawDisplayLimit]);

  useEffect(() => {
    setRawDisplayLimit(100);
  }, [pageSize, page, debouncedSearch, machineFilter, mappingState, scanDateFrom, scanDateTo, onlyMultiScan]);

  const devices: any[] = scannerData?.devices || [];
  const schedules: any[] = scannerData?.schedules || [];
  const activeDevicesCount = devices.filter((d) => Number(d.is_enabled) === 1).length;
  const activeSchedulesCount = schedules.filter((s) => Number(s.is_enabled) === 1).length;
  const unmatchedRawCount = rawUnmatchedCount;

  const hasActiveRawScanFilters = Boolean(
    search || machineFilter || mappingState || scanDateFrom || scanDateTo || onlyMultiScan
  );

  const isAdmin = user.role === 'ADMIN';
  const requiresReauth = syncMode === 'DATE_RANGE' || syncMode === 'ALL_RECORDS';

  const syncRangeValidation = useMemo(() => {
    if (syncMode === 'TODAY') {
      return { valid: true, message: null as string | null, spanDays: 1 };
    }
    if (syncMode === 'ALL_RECORDS') {
      if (!isAdmin) {
        return {
          valid: false,
          message: 'โหมดดึงข้อมูลทั้งหมดสงวนสิทธิ์เฉพาะผู้ดูแลระบบ (ADMIN) เท่านั้น',
          spanDays: null,
        };
      }
      return { valid: true, message: null as string | null, spanDays: null };
    }
    // DATE_RANGE (Admin & RESPONSIBLE_STAFF, NO 90-day limit, supports cross-month & cross-year)
    if (!syncDateFrom || !syncDateTo) {
      return {
        valid: false,
        message: 'กรุณาระบุทั้ง "ตั้งแต่วันที่" และ "ถึงวันที่"',
        spanDays: null,
      };
    }
    if (!isValidCalendarYmd(syncDateFrom) || !isValidCalendarYmd(syncDateTo)) {
      return {
        valid: false,
        message: 'รูปแบบวันที่ไม่ถูกต้องตามปฏิทิน กรุณาเลือกวันที่ใหม่',
        spanDays: null,
      };
    }
    if (
      !/^\d{2}:\d{2}(:\d{2})?$/.test(syncTimeFrom) ||
      !/^\d{2}:\d{2}(:\d{2})?$/.test(syncTimeTo)
    ) {
      return {
        valid: false,
        message: 'รูปแบบเวลาเริ่มต้นหรือเวลาสิ้นสุดไม่ถูกต้อง (ต้องเป็น HH:mm)',
        spanDays: null,
      };
    }
    const startKey = `${syncDateFrom} ${syncTimeFrom.slice(0, 5)}:00`;
    const endKey = `${syncDateTo} ${syncTimeTo.slice(0, 5)}:00`;
    if (startKey > endKey) {
      return {
        valid: false,
        message: `วันและเวลาเริ่มต้น (${formatThaiDate(syncDateFrom)} ${syncTimeFrom} น.) ต้องไม่มากกว่าวันและเวลาสิ้นสุด (${formatThaiDate(syncDateTo)} ${syncTimeTo} น.)`,
        spanDays: null,
      };
    }
    const spanDays = diffYmdDays(syncDateFrom, syncDateTo) + 1;
    return { valid: true, message: null as string | null, spanDays };
  }, [syncMode, isAdmin, syncDateFrom, syncTimeFrom, syncDateTo, syncTimeTo]);

  const syncScopeDescription = useMemo(() => {
    const machineText = syncMachineNo
      ? `เครื่องสแกนหมายเลข #${syncMachineNo}`
      : 'ทุกเครื่องสแกนที่เปิดใช้งาน';
    if (syncMode === 'TODAY') {
      return `โหมดวันนี้ (${formatThaiDate(initialBkk.todayYmd)} เวลา 00:00 – 23:59 น. · Asia/Bangkok) · เป้าหมาย: ${machineText}`;
    }
    if (syncMode === 'DATE_RANGE') {
      return `โหมดเลือกช่วงวันที่ (${isAdmin ? 'Admin' : 'เจ้าหน้าที่ HR'}): ${formatThaiDate(syncDateFrom)} ${syncTimeFrom} น. ถึง ${formatThaiDate(syncDateTo)} ${syncTimeTo} น. (${(syncRangeValidation.spanDays || 1).toLocaleString('th-TH')} วัน · Asia/Bangkok) · เป้าหมาย: ${machineText}`;
    }
    return `โหมดดึงข้อมูลทั้งหมด (Admin): อ่านข้อมูลทั้งหมดที่เก็บอยู่บนเครื่องสแกนที่เลือก และจับคู่/ประมวลผล RAW ทั้งหมดในฐานข้อมูลแบบ Batch · เป้าหมาย: ${machineText}`;
  }, [
    syncMode,
    isAdmin,
    syncMachineNo,
    initialBkk.todayYmd,
    syncDateFrom,
    syncTimeFrom,
    syncDateTo,
    syncTimeTo,
    syncRangeValidation.spanDays,
  ]);

  function handleRequestOpenSyncConfirm() {
    if (syncingHardware || processingHistorical || loadingPreview) return;
    if (!syncRangeValidation.valid) {
      setError({
        code: 'INVALID_DATE_TIME_RANGE',
        message: syncRangeValidation.message || 'ช่วงวันที่และเวลาที่เลือกไม่ถูกต้อง',
      });
      return;
    }
    setError(null);
    setReauthError(null);
    setReauthActionMode('SCANNER_SYNC');
    setPendingRetryBatches(null);
    setExistingRawPreview(null);
    setImpactAcknowledged(false);
    setConfirmPassword('');
    setConfirmSyncOpen(true);
  }

  function handleCloseSyncConfirm() {
    setConfirmSyncOpen(false);
    setImpactAcknowledged(false);
    setConfirmPassword('');
    setReauthError(null);
    setPendingRetryBatches(null);
    setExistingRawPreview(null);
  }

  async function executeExistingRawReprocess(
    passwordToSend?: string,
    ack?: boolean,
    retryFailedBatches?: Array<{ dateFrom: string; dateTo: string }>
  ) {
    setProcessingHistorical(true);
    setError(null);
    setNotice(null);
    setReauthError(null);

    try {
      const payload: Record<string, unknown> = {
        dateMode: syncMode,
        chunkDays: 14,
      };
      if (syncMachineNo) {
        payload.machineNo = Number(syncMachineNo);
      }
      if (syncMode === 'DATE_RANGE') {
        payload.dateFrom = syncDateFrom;
        payload.dateTo = syncDateTo;
      }
      if (retryFailedBatches && retryFailedBatches.length > 0) {
        payload.retryBatches = retryFailedBatches;
      }
      if (requiresReauth) {
        payload.impactAcknowledged = Boolean(ack);
        payload.confirmPassword = passwordToSend || '';
      }

      setConfirmPassword('');

      const res = await apiRequest('/attendance/process-historical', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      setConfirmSyncOpen(false);
      setImpactAcknowledged(false);
      setPendingRetryBatches(null);
      setExistingRawPreview(null);

      if (res.status === 'AWAITING_CONFIRMATION' && res.confirmationToken) {
        setHistoricalConfirmChecked(false);
        setHistoricalConfirmError(null);
        setHistoricalConfirmData({
          source: 'EXISTING_RAW',
          confirmationToken: String(res.confirmationToken),
          summary: res.confirmationSummary || {
            machineNo: syncMachineNo ? Number(syncMachineNo) : null,
            dateFrom: res.dateFrom || syncDateFrom,
            dateTo: res.dateTo || syncDateTo,
            totalRawInScope: res.totalRawInScope ?? 0,
            newInserted: 0,
            existingRawInScopeCount: res.existingRawInScopeCount ?? res.totalRawInScope ?? 0,
            normalMappedCount: res.normalMappedCount ?? 0,
            historicalEligibleCount: res.historicalEligibleRemainingCount ?? 0,
            unmatchedCount: res.unmatchedCount ?? 0,
            conflictCount: res.conflictScansCount ?? 0,
            protectedAttendanceCount: 0,
            samples: [],
          },
        });
        toast.showInfo(
          'พบข้อมูลสแกนย้อนหลังที่ต้องยืนยัน',
          'กรุณาตรวจสอบสรุปข้อมูลและยืนยันการจับคู่ย้อนหลังก่อนประมวลผลเวลาปฏิบัติงาน'
        );
        await loadData(false);
        return;
      }

      setLastHistoricalProcessResult(res);
      setLastSyncResult(null);
      const summaryObj = res.attendanceProcessingSummary || res;
      const attChanged =
        Number(summaryObj.attendanceCreatedCount ?? res.createdCount ?? 0) +
        Number(summaryObj.attendanceUpdatedCount ?? res.updatedCount ?? 0);
      const histMapped = Number(res.historicalMappedCount ?? res.mappingSummary?.historicalMappedCount ?? 0);
      const normalMapped = Number(res.normalMappedCount ?? res.mappingSummary?.normalMappedCount ?? 0);
      const closedSkipped = Array.isArray(res.closedPeriodsSkipped)
        ? res.closedPeriodsSkipped.length
        : Number(res.closedPeriodSkippedCount ?? 0);
      const summaryNotice = `ประมวลผลจาก RAW ในฐานข้อมูลเสร็จสิ้น (ไม่เรียกเครื่องสแกน · ${res.dateFrom || '-'} ถึง ${res.dateTo || '-'}): จับคู่ปกติ ${normalMapped.toLocaleString('th-TH')} · จับคู่ย้อนหลัง ${histMapped.toLocaleString('th-TH')} · สร้าง/อัปเดตเวร ${attChanged.toLocaleString('th-TH')} รายการ${
        closedSkipped > 0 ? ` · ข้ามเดือนปิดงวด ${closedSkipped} เดือน` : ''
      }`;
      setNotice(res.warningMessage ? `${summaryNotice} — ${res.warningMessage}` : summaryNotice);
      toast.showSuccess('ประมวลผลจาก RAW ในฐานข้อมูลสำเร็จ', summaryNotice);
      await loadData(false);
    } catch (err) {
      setConfirmPassword('');
      const errCode = err instanceof ApiClientError ? err.code : undefined;
      const msg =
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'ไม่สามารถประมวลผลเวลาปฏิบัติงานย้อนหลังจากฐานข้อมูลได้';

      const isReauthOrPolicyError =
        requiresReauth &&
        err instanceof ApiClientError &&
        (err.status === 400 ||
          err.status === 401 ||
          err.status === 403 ||
          err.status === 429 ||
          errCode === 'INVALID_CONFIRM_PASSWORD' ||
          errCode === 'PASSWORD_CONFIRMATION_REQUIRED' ||
          errCode === 'IMPACT_CONFIRMATION_REQUIRED' ||
          errCode === 'REAUTH_PASSWORD_REQUIRED' ||
          errCode === 'IMPACT_ACK_REQUIRED' ||
          errCode === 'REAUTH_RATE_LIMITED' ||
          errCode === 'DATE_RANGE_ADMIN_ONLY' ||
          errCode === 'FULL_HISTORICAL_ADMIN_ONLY');

      if (isReauthOrPolicyError) {
        setReauthError(msg);
      } else {
        setConfirmSyncOpen(false);
        setError({
          code: errCode,
          message: msg,
        });
        toast.showError('ประมวลผลจาก RAW ในฐานข้อมูลไม่สำเร็จ', msg);
      }
    } finally {
      setProcessingHistorical(false);
    }
  }

  async function handleConfirmTriggerHardwareSync() {
    if (!pendingRetryBatches && !syncRangeValidation.valid) {
      handleCloseSyncConfirm();
      setError({
        code: 'INVALID_DATE_TIME_RANGE',
        message: syncRangeValidation.message || 'ช่วงวันที่และเวลาที่เลือกไม่ถูกต้อง',
      });
      return;
    }

    if (requiresReauth) {
      if (!impactAcknowledged) {
        setReauthError('กรุณาทำเครื่องหมายรับทราบผลกระทบก่อนดำเนินการ');
        return;
      }
      if (!confirmPassword.trim()) {
        setReauthError('กรุณากรอกรหัสผ่านบัญชีปัจจุบันของคุณเพื่อยืนยันตัวตน');
        return;
      }
    }

    if (reauthActionMode === 'EXISTING_RAW_REPROCESS') {
      await executeExistingRawReprocess(
        confirmPassword,
        impactAcknowledged,
        pendingRetryBatches || undefined
      );
      return;
    }

    const passwordToSend = confirmPassword;
    setReauthError(null);
    setError(null);
    setNotice(null);

    if (!requiresReauth) {
      setConfirmSyncOpen(false);
      setSyncProgressOpen(true);
    }
    setSyncingHardware(true);
    setSyncStatus('RUNNING');
    setSyncStageLabel('ขั้นที่ 1/4 อ่านข้อมูลจากเครื่องสแกน');
    setSyncStepLabel('กำลังเชื่อมต่อเครื่องสแกนและอ่านข้อมูลสแกน 6 ฟิลด์...');
    setSyncPercent(null);
    setSyncSummaryText(null);
    setSyncErrorText(null);

    try {
      const payload: Record<string, unknown> = {
        syncMode,
      };
      if (syncMachineNo) {
        payload.machineNo = Number(syncMachineNo);
      }
      if (syncMode === 'DATE_RANGE') {
        payload.dateFrom = syncDateFrom;
        payload.timeFrom = syncTimeFrom;
        payload.dateTo = syncDateTo;
        payload.timeTo = syncTimeTo;
      }
      if (requiresReauth) {
        payload.impactAcknowledged = impactAcknowledged;
        payload.confirmPassword = passwordToSend;
      }

      // เคลียร์รหัสผ่านออกจาก state ทันทีหลังเตรียม payload (ห้ามบันทึกลง log)
      setConfirmPassword('');

      const res = await apiRequest('/scanners/sync', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      setConfirmSyncOpen(false);
      setImpactAcknowledged(false);

      if (res.status === 'AWAITING_CONFIRMATION' && res.confirmationToken) {
        setSyncProgressOpen(false);
        setSyncStatus('SUCCESS');
        setHistoricalConfirmChecked(false);
        setHistoricalConfirmError(null);
        setHistoricalConfirmData({
          source: 'SCANNER_SYNC',
          confirmationToken: String(res.confirmationToken),
          summary: res.confirmationSummary || {
            machineNo: syncMachineNo ? Number(syncMachineNo) : null,
            dateFrom: res.filterFromBkk ? String(res.filterFromBkk).slice(0, 10) : syncDateFrom,
            dateTo: res.filterToBkk ? String(res.filterToBkk).slice(0, 10) : syncDateTo,
            totalRawInScope: res.totalRawInScope ?? 0,
            totalReadFromDevice: res.totalReadFromDevice ?? res.totalRead ?? 0,
            newInserted: res.newInserted ?? 0,
            existingRawInScopeCount: res.existingRawInScopeCount ?? 0,
            duplicatesSkipped: res.duplicatesSkipped ?? 0,
            normalMappedCount: res.normalMappedCount ?? 0,
            historicalEligibleCount: res.historicalEligibleRemainingCount ?? 0,
            unmatchedCount: res.unmatchedCount ?? 0,
            conflictCount: res.conflictScansCount ?? 0,
            protectedAttendanceCount: 0,
            samples: [],
          },
        });
        toast.showInfo(
          'พบข้อมูลสแกนย้อนหลังที่ต้องยืนยัน',
          'กรุณาตรวจสอบสรุปข้อมูลและเลือกยืนยันหรือยังไม่ Mapping ก่อนคำนวณเวลาปฏิบัติงาน'
        );
        await loadData(false);
        await loadSyncHistory();
        return;
      }

      setSyncProgressOpen(true);

      const readDevice = Number(res.totalReadFromDevice ?? res.totalRead ?? 0);
      const newInserted = Number(res.newInserted ?? 0);
      const dupSkipped = Number(res.duplicatesSkipped ?? 0);
      const existingReprocessed = Number(res.existingRawReprocessedCount ?? 0);
      const matchedScansCount = Number(res.matchedScansCount ?? 0);
      const unmappedCount = Number(res.unmatchedCount ?? 0);
      const attCreated = Number(res.attendanceCreatedCount ?? 0);
      const attUpdated = Number(res.attendanceUpdatedCount ?? 0);
      const errorCount = Number(res.errorCount ?? res.failedCount ?? 0);
      const isFailed = res.status === 'FAILED';
      const isPartial = res.status === 'PARTIAL_SUCCESS';

      const basePrefix = isFailed
        ? 'การประมวลผลไม่สำเร็จ'
        : isPartial
          ? 'ดึงข้อมูลสำเร็จบางส่วน'
          : 'ดึงข้อมูลและประมวลผลสำเร็จ';
      const summary = `${basePrefix}: อ่านจากเครื่อง ${readDevice.toLocaleString('th-TH')} · RAW ใหม่ ${newInserted.toLocaleString('th-TH')} · RAW ซ้ำ ${dupSkipped.toLocaleString('th-TH')} · RAW เก่าประมวลผลซ้ำ ${existingReprocessed.toLocaleString('th-TH')} · จับคู่ได้ ${matchedScansCount.toLocaleString('th-TH')} · ค้างจับคู่ ${unmappedCount.toLocaleString('th-TH')} · สร้าง/อัปเดตเวร ${(attCreated + attUpdated).toLocaleString('th-TH')}${errorCount > 0 ? ` · ข้อผิดพลาด ${errorCount.toLocaleString('th-TH')}` : ''}`;

      setLastSyncResult(res);
      setLastHistoricalProcessResult(null);
      if (isFailed) {
        setSyncPercent(null);
        setSyncStatus('FAILED');
        setSyncStageLabel(formatJobStageLabel('FAILED'));
        setSyncStepLabel('ขั้นตอนจับคู่บุคลากรหรือประมวลผลเวลาปฏิบัติงานไม่สำเร็จ (RAW ดิบถูกเก็บอย่างปลอดภัยแล้ว)');
        setSyncErrorText(res.warningMessage || summary);
        setError({
          code: res.mappingSummary?.errorCode || res.attendanceProcessingSummary?.errorCode || 'PIPELINE_FAILED',
          message: res.warningMessage || summary,
        });
      } else {
        setSyncPercent(100);
        setSyncStatus(isPartial ? 'PARTIAL_SUCCESS' : 'SUCCESS');
        setSyncStageLabel(formatJobStageLabel(isPartial ? 'PARTIAL_SUCCESS' : 'COMPLETED'));
        setSyncStepLabel(
          isPartial
            ? 'ดึงข้อมูลสำเร็จบางส่วน (บางเครื่องหรือบางช่วงเวลาไม่สำเร็จ กรุณาตรวจสอบรายละเอียด)'
            : 'ดึงข้อมูลจากเครื่องสแกน จับคู่บุคลากร และคำนวณเวลาเสร็จสมบูรณ์'
        );
        setSyncSummaryText(res.warningMessage ? `${summary} — ${res.warningMessage}` : summary);
        setNotice(res.warningMessage ? `${summary} (${res.warningMessage})` : summary);
      }
      await loadData(false);
      await loadSyncHistory();
    } catch (err) {
      setConfirmPassword('');
      const errCode = err instanceof ApiClientError ? err.code : undefined;
      const errMsg =
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'ไม่สามารถดึงข้อมูลจากเครื่องสแกนได้';

      const isReauthOrPolicyError =
        requiresReauth &&
        err instanceof ApiClientError &&
        (err.status === 400 ||
          err.status === 401 ||
          err.status === 403 ||
          err.status === 429 ||
          errCode === 'INVALID_CONFIRM_PASSWORD' ||
          errCode === 'PASSWORD_CONFIRMATION_REQUIRED' ||
          errCode === 'IMPACT_CONFIRMATION_REQUIRED' ||
          errCode === 'REAUTH_PASSWORD_REQUIRED' ||
          errCode === 'IMPACT_ACK_REQUIRED' ||
          errCode === 'REAUTH_RATE_LIMITED' ||
          errCode === 'DATE_RANGE_ADMIN_ONLY' ||
          errCode === 'FULL_HISTORICAL_ADMIN_ONLY');

      if (isReauthOrPolicyError) {
        // คง Modal ยืนยันตัวตนเปิดไว้และแจ้งเตือนภายใน Modal
        setReauthError(errMsg);
        setSyncProgressOpen(false);
      } else {
        setConfirmSyncOpen(false);
        setSyncProgressOpen(true);
        setSyncPercent(null);
        setSyncStatus('FAILED');
        setSyncStageLabel(formatJobStageLabel('FAILED'));
        setSyncStepLabel('ดึงข้อมูลจากเครื่องสแกนไม่สำเร็จ');
        setSyncErrorText(errMsg);
        if (err instanceof ApiClientError) {
          setError({ code: err.code, message: err.message });
        } else {
          setError({ message: errMsg });
        }
        await loadData(false);
        await loadSyncHistory();
      }
    } finally {
      setSyncingHardware(false);
    }
  }

  async function handleStandaloneHistoricalProcess(
    retryFailedBatches?: Array<{ dateFrom: string; dateTo: string }>
  ) {
    if (syncingHardware || processingHistorical || loadingPreview) return;
    if (!retryFailedBatches && !syncRangeValidation.valid) {
      setError({
        code: 'INVALID_DATE_TIME_RANGE',
        message: syncRangeValidation.message || 'ช่วงวันที่และเวลาที่เลือกไม่ถูกต้อง',
      });
      return;
    }

    if (!requiresReauth && !retryFailedBatches) {
      await executeExistingRawReprocess();
      return;
    }

    // สำหรับ DATE_RANGE / ALL_RECORDS เรียก Preview (Read-Only, ไม่ดึงเครื่องสแกน) แล้วเปิดหน้าต่างยืนยัน
    setLoadingPreview(true);
    setError(null);
    setReauthError(null);
    try {
      const previewPayload: Record<string, unknown> = {
        dateMode: syncMode,
      };
      if (syncMachineNo) {
        previewPayload.machineNo = Number(syncMachineNo);
      }
      if (syncMode === 'DATE_RANGE') {
        previewPayload.dateFrom = syncDateFrom;
        previewPayload.dateTo = syncDateTo;
      }
      const previewRes = await apiRequest('/attendance/process-historical/preview', {
        method: 'POST',
        body: JSON.stringify(previewPayload),
      });

      setExistingRawPreview(previewRes);
      setReauthActionMode('EXISTING_RAW_REPROCESS');
      setPendingRetryBatches(retryFailedBatches || null);
      setImpactAcknowledged(false);
      setConfirmPassword('');
      setConfirmSyncOpen(true);
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'ไม่สามารถตรวจสอบขอบเขตข้อมูล RAW เดิมได้';
      setError({
        code: err instanceof ApiClientError ? err.code : undefined,
        message: msg,
      });
      toast.showError('ตรวจสอบขอบเขตข้อมูล RAW เดิมไม่สำเร็จ', msg);
    } finally {
      setLoadingPreview(false);
    }
  }

  async function handleSubmitHistoricalConfirmation(action: 'CONFIRM' | 'DECLINE') {
    if (!historicalConfirmData || historicalConfirmSubmitting) return;
    if (action === 'CONFIRM' && !historicalConfirmChecked) {
      setHistoricalConfirmError('กรุณาทำเครื่องหมายยืนยันการจับคู่ข้อมูลย้อนหลังตามช่วงวันที่ที่เลือกก่อน');
      return;
    }
    setHistoricalConfirmSubmitting(true);
    setHistoricalConfirmError(null);
    setError(null);

    try {
      const endpoint =
        historicalConfirmData.source === 'SCANNER_SYNC'
          ? '/scanners/sync/historical-confirm'
          : '/attendance/process-historical/historical-confirm';

      const payload: Record<string, unknown> = {
        confirmationToken: historicalConfirmData.confirmationToken,
        action,
        confirmedCheckbox: action === 'CONFIRM',
      };
      if (historicalConfirmData.summary?.dateFrom) {
        payload.dateFrom = historicalConfirmData.summary.dateFrom;
      }
      if (historicalConfirmData.summary?.dateTo) {
        payload.dateTo = historicalConfirmData.summary.dateTo;
      }
      if (historicalConfirmData.summary?.machineNo) {
        payload.machineNo = Number(historicalConfirmData.summary.machineNo);
      }

      const res = await apiRequest(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      const wasScannerSync = historicalConfirmData.source === 'SCANNER_SYNC';
      setHistoricalConfirmData(null);
      setHistoricalConfirmChecked(false);

      if (wasScannerSync) {
        setLastSyncResult(res);
        setLastHistoricalProcessResult(null);
      } else {
        setLastHistoricalProcessResult(res);
        setLastSyncResult(null);
      }

      const attTotal =
        Number(res.attendanceCreatedCount ?? res.createdCount ?? 0) +
        Number(res.attendanceUpdatedCount ?? res.updatedCount ?? 0);
      const histCount = Number(res.historicalMappedCount ?? 0);
      const normCount = Number(res.normalMappedCount ?? 0);
      const actionMsg =
        action === 'CONFIRM'
          ? `ยืนยันจับคู่ข้อมูลย้อนหลังสำเร็จ: จับคู่ปกติ ${normCount.toLocaleString('th-TH')} · จับคู่ย้อนหลัง ${histCount.toLocaleString('th-TH')} · อัปเดตเวร ${attTotal.toLocaleString('th-TH')} รายการ`
          : `เลือกยังไม่ Mapping ย้อนหลัง: จับคู่เฉพาะช่วงปกติ ${normCount.toLocaleString('th-TH')} · ค้างจับคู่ ${Number(res.unmatchedCount ?? 0).toLocaleString('th-TH')} รายการ`;

      setNotice(actionMsg);
      toast.showSuccess(
        action === 'CONFIRM' ? 'จับคู่ข้อมูลย้อนหลังสำเร็จ' : 'ดำเนินการเฉพาะข้อมูลปกติสำเร็จ',
        actionMsg
      );
      await loadData(false);
      await loadSyncHistory();
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'ไม่สามารถยืนยันการจับคู่ข้อมูลย้อนหลังได้';
      setHistoricalConfirmError(msg);
      toast.showError('ดำเนินการยืนยันไม่สำเร็จ', msg);
    } finally {
      setHistoricalConfirmSubmitting(false);
    }
  }

  async function handleInspectSyncRun(runItem: any) {
    try {
      const res = await apiRequest(`/sync-runs/${runItem.id}`);
      setSelectedSyncRunDetail(res.item || runItem);
    } catch {
      setSelectedSyncRunDetail(runItem);
    }
  }

  const toast = useToast();
  const [addScannerModalOpen, setAddScannerModalOpen] = useState(false);
  const [savingScanner, setSavingScanner] = useState(false);
  const [scannerModalError, setScannerModalError] = useState<string | null>(null);
  const [confirmToggleScannerTarget, setConfirmToggleScannerTarget] = useState<any | null>(null);
  const [togglingScanner, setTogglingScanner] = useState(false);

  const [addScheduleModalOpen, setAddScheduleModalOpen] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [scheduleModalError, setScheduleModalError] = useState<string | null>(null);
  const [confirmToggleScheduleTarget, setConfirmToggleScheduleTarget] = useState<any | null>(null);
  const [togglingSchedule, setTogglingSchedule] = useState(false);
  const [savingAutoSyncConfig, setSavingAutoSyncConfig] = useState(false);

  const schedulerStatus = scannerData?.schedulerStatus || null;
  const autoSyncEnabled = Boolean(schedulerStatus?.autoSyncEnabled ?? true);
  const autoSyncIntervalMinutes = Number(schedulerStatus?.intervalMinutes ?? 60);

  async function handleUpdateAutoSyncConfig(nextEnabled: boolean, nextInterval: number) {
    setSavingAutoSyncConfig(true);
    setError(null);
    try {
      const res = await apiRequest('/scanners/scheduler/config', {
        method: 'PUT',
        body: JSON.stringify({
          autoSyncEnabled: nextEnabled,
          intervalMinutes: nextInterval,
        }),
      });
      setScannerData((prev: any) =>
        prev
          ? {
              ...prev,
              schedulerStatus: res.schedulerStatus || prev.schedulerStatus,
            }
          : prev
      );
      toast.showSuccess(
        'บันทึกตั้งค่าซิงก์เครื่องสแกนอัตโนมัติแล้ว',
        nextEnabled
          ? `เปิดซิงก์และประมวลผลอัตโนมัติทุก ${nextInterval} นาที`
          : 'ปิดการซิงก์ตามรอบเวลาชั่วคราว'
      );
      await loadData(false);
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถบันทึกการตั้งค่ารอบซิงก์อัตโนมัติได้';
      setError({ code: err instanceof ApiClientError ? err.code : undefined, message: msg });
      toast.showError('บันทึกตั้งค่าซิงก์อัตโนมัติไม่สำเร็จ', msg);
    } finally {
      setSavingAutoSyncConfig(false);
    }
  }

  async function handleIngestContractJson(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const parsed = JSON.parse(jsonPayloadText);
      const res = await apiRequest('/scanners/ingest', {
        method: 'POST',
        body: JSON.stringify({ events: Array.isArray(parsed) ? parsed : [parsed] }),
      });
      const msg = `นำเข้าข้อมูล JSON 6 ฟิลด์สำเร็จ: อ่าน ${res.totalRead} · เพิ่มใหม่ ${res.newInserted} · ข้ามซ้ำ ${res.duplicatesSkipped} รายการ`;
      toast.showSuccess('นำเข้าข้อมูลสแกน JSON สำเร็จ', msg);
      await loadData(false);
      await loadSyncHistory();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
        toast.showError('นำเข้าข้อมูลไม่สำเร็จ', err.message);
      } else if (err instanceof Error) {
        setError({ code: 'JSON_PARSE_ERROR', message: err.message });
        toast.showError('รูปแบบ JSON ไม่ถูกต้อง', err.message);
      }
    }
  }

  async function handleAddScanner(e: React.FormEvent) {
    e.preventDefault();
    setScannerModalError(null);
    setError(null);
    if (!deviceName.trim() || !ipAddress.trim() || !locationName.trim()) {
      setScannerModalError('กรุณากรอกข้อมูลเครื่องสแกนให้ครบทุกช่อง');
      return;
    }
    setSavingScanner(true);
    try {
      await apiRequest('/scanners', {
        method: 'POST',
        body: JSON.stringify({
          machineNo: Number(machineNo),
          deviceName: deviceName.trim(),
          ipAddress: ipAddress.trim(),
          devicePort: 4370,
          locationName: locationName.trim(),
        }),
      });
      const addedNo = machineNo;
      setDeviceName('');
      setLocationName('');
      setAddScannerModalOpen(false);
      toast.showSuccess('ลงทะเบียนเครื่องสแกนแล้ว', `เพิ่มเครื่องสแกนหมายเลข #${addedNo} เข้าสู่ระบบเรียบร้อย`);
      await loadData(false);
    } catch (err) {
      const msg =
        err instanceof ApiClientError ? err.message : 'ไม่สามารถลงทะเบียนเครื่องสแกนได้';
      setScannerModalError(msg);
      toast.showError('ลงทะเบียนเครื่องสแกนไม่สำเร็จ', msg);
    } finally {
      setSavingScanner(false);
    }
  }

  async function handleConfirmToggleScanner() {
    if (!confirmToggleScannerTarget) return;
    setTogglingScanner(true);
    setError(null);
    const nextEnabled = Number(confirmToggleScannerTarget.is_enabled) !== 1;
    try {
      await apiRequest(`/scanners/${confirmToggleScannerTarget.id}/enabled`, {
        method: 'PATCH',
        body: JSON.stringify({ isEnabled: nextEnabled }),
      });
      toast.showSuccess(
        nextEnabled ? 'เปิดใช้งานเครื่องสแกนแล้ว' : 'ปิดใช้งานเครื่องสแกนชั่วคราวแล้ว',
        `เครื่อง #${confirmToggleScannerTarget.machine_no} (${confirmToggleScannerTarget.device_name})`
      );
      setConfirmToggleScannerTarget(null);
      await loadData(false);
    } catch (err) {
      const msg =
        err instanceof ApiClientError ? err.message : 'ไม่สามารถปรับสถานะเครื่องสแกนได้';
      setError({ code: err instanceof ApiClientError ? err.code : undefined, message: msg });
      toast.showError('ปรับสถานะเครื่องสแกนไม่สำเร็จ', msg);
    } finally {
      setTogglingScanner(false);
    }
  }

  async function handleAddSchedule(e: React.FormEvent) {
    e.preventDefault();
    setScheduleModalError(null);
    setError(null);
    if (!scheduleLabel.trim() || !cronTime) {
      setScheduleModalError('กรุณาระบุชื่อรอบและเวลาดึงข้อมูลอัตโนมัติให้ครบถ้วน');
      return;
    }
    setSavingSchedule(true);
    try {
      await apiRequest('/sync-schedules', {
        method: 'POST',
        body: JSON.stringify({ scheduleLabel: scheduleLabel.trim(), cronTime }),
      });
      const addedTime = cronTime;
      setScheduleLabel('');
      setAddScheduleModalOpen(false);
      toast.showSuccess('เพิ่มรอบดึงข้อมูลอัตโนมัติแล้ว', `ตั้งเวลาทำงานอัตโนมัติทุกวันเวลา ${addedTime} น.`);
      await loadData(false);
    } catch (err) {
      const msg =
        err instanceof ApiClientError ? err.message : 'ไม่สามารถเพิ่มรอบดึงข้อมูลอัตโนมัติได้';
      setScheduleModalError(msg);
      toast.showError('เพิ่มรอบซิงก์ไม่สำเร็จ', msg);
    } finally {
      setSavingSchedule(false);
    }
  }

  async function handleConfirmToggleSchedule() {
    if (!confirmToggleScheduleTarget) return;
    setTogglingSchedule(true);
    setError(null);
    const nextEnabled = Number(confirmToggleScheduleTarget.is_enabled) !== 1;
    try {
      await apiRequest(`/sync-schedules/${confirmToggleScheduleTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isEnabled: nextEnabled }),
      });
      toast.showSuccess(
        nextEnabled ? 'เปิดรอบดึงข้อมูลอัตโนมัติแล้ว' : 'ปิดรอบดึงข้อมูลชั่วคราวแล้ว',
        `${confirmToggleScheduleTarget.schedule_label} (${confirmToggleScheduleTarget.cron_time} น.)`
      );
      setConfirmToggleScheduleTarget(null);
      await loadData(false);
    } catch (err) {
      const msg =
        err instanceof ApiClientError ? err.message : 'ไม่สามารถปรับสถานะรอบซิงก์อัตโนมัติได้';
      setError({ code: err instanceof ApiClientError ? err.code : undefined, message: msg });
      toast.showError('ปรับสถานะรอบซิงก์ไม่สำเร็จ', msg);
    } finally {
      setTogglingSchedule(false);
    }
  }

  return (
    <div className="space-y-6">
      {!embedded && (
        <PageHeader
          category="เครื่องสแกนและข้อมูลต้นฉบับ"
          title={
            workspaceMode === 'rawScans'
              ? 'ข้อมูลสแกนลายนิ้วมือต้นฉบับ (Raw Scans)'
              : 'เครื่องสแกนและการดึงข้อมูล'
          }
          subtitle="รับข้อมูลเหตุการณ์สแกน 6 ฟิลด์จากโปรแกรมอ่านเครื่องสแกนของโรงพยาบาล ข้อมูลต้นฉบับถูกคุ้มครองแบบห้ามแก้ไขหรือลบ (Immutable)"
          meta={
            workspaceMode === 'rawScans' ? (
              <>
                <span className="inline-flex items-center gap-1.5 text-[var(--iw-primary-deep)] font-semibold">
                  <ShieldCheck className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                  คุ้มครองข้อมูลต้นฉบับ (Read-Only Immutable)
                </span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">
                  รอเชื่อมโยงรหัสสแกน: <strong className={unmatchedRawCount > 0 ? 'text-[var(--iw-danger-fg)]' : 'text-[var(--iw-text)]'}>{unmatchedRawCount.toLocaleString('th-TH')} รายการ</strong>
                </span>
              </>
            ) : undefined
          }
          actions={
            <>
              <PageHelpAction
                guideKey={workspaceMode === 'scanners' ? 'scanners' : 'rawScans'}
                activeTabKey={workspaceMode === 'scanners' ? activeScannerTab : undefined}
                userRole={user.role}
                onNavigate={onNavigate}
              />
              <button
                type="button"
                disabled={syncingHardware || (workspaceMode === 'scanners' && !syncRangeValidation.valid)}
                onClick={handleRequestOpenSyncConfirm}
                className="ent-btn-primary"
              >
                <RefreshCw className={`w-4 h-4 ${syncingHardware ? 'animate-spin' : ''}`} />
                <span>
                  {syncingHardware
                    ? 'กำลังดึงข้อมูลจากเครื่องสแกน...'
                    : 'สั่งดึงข้อมูลจากเครื่องสแกนทันที'}
                </span>
              </button>
            </>
          }
        />
      )}

      <div
        data-testid="workspace-c-tabs"
        role="tablist"
        aria-label="ศูนย์เครื่องสแกนและข้อมูลสแกนต้นฉบับ"
        className="ent-tab-bar"
      >
        <button
          type="button"
          role="tab"
          aria-selected={workspaceMode === 'scanners'}
          onClick={() => setWorkspaceMode('scanners')}
          className={`ent-tab-btn whitespace-nowrap ${
            workspaceMode === 'scanners' ? 'ent-tab-btn-active' : ''
          }`}
        >
          1. ศูนย์เครื่องสแกนและรอบดึงข้อมูล
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={workspaceMode === 'rawScans'}
          onClick={() => setWorkspaceMode('rawScans')}
          className={`ent-tab-btn whitespace-nowrap ${
            workspaceMode === 'rawScans' ? 'ent-tab-btn-active' : ''
          }`}
        >
          2. ข้อมูลสแกนต้นฉบับ (RAW Scan 6 ฟิลด์)
        </button>
      </div>

      <ErrorBanner error={error} onRetry={() => loadData(true)} />
      {notice && (
        <div className="px-4 py-3 rounded-xl bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/25 text-[13.5px] text-[var(--iw-success-fg)] flex items-center justify-between gap-3">
          <span className="font-medium">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-[12.5px] font-semibold underline shrink-0 cursor-pointer"
          >
            ปิด
          </button>
        </div>
      )}

      {workspaceMode === 'scanners' ? (
        <div className="space-y-5">
          {/* 5 Prominent Scanner Command Center KPI MetricCards (never confusing registered/enabled with online, never hardcoding port 4370) */}
          {(() => {
            const onlineOrSuccessCount = devices.filter(
              (d) =>
                Number(d.is_enabled) === 1 &&
                String(d.last_sync_status || '').toUpperCase() === 'SUCCESS'
            ).length;
            const offlineOrFailedCount = devices.filter(
              (d) =>
                Number(d.is_enabled) === 1 &&
                ['FAILED', 'ERROR', 'UNREACHABLE', 'TIMEOUT'].includes(
                  String(d.last_sync_status || '').toUpperCase()
                )
            ).length;
            const uncheckedDeviceCount = devices.filter(
              (d) =>
                Number(d.is_enabled) === 1 &&
                !d.last_success_at &&
                !['SUCCESS', 'FAILED', 'ERROR', 'UNREACHABLE', 'TIMEOUT'].includes(
                  String(d.last_sync_status || '').toUpperCase()
                )
            ).length;
            const uniquePorts = isAdminConfigScope
              ? Array.from(
                  new Set(devices.map((d) => d.device_port).filter((p) => p !== null && p !== undefined))
                )
              : [];
            const portSummary =
              isAdminConfigScope && uniquePorts.length > 0
                ? `พอร์ตจริงในระบบ: ${uniquePorts.join(', ')}`
                : isAdminConfigScope
                  ? 'อ้างอิงตาม IP:Port ของแต่ละเครื่อง'
                  : 'เลือกดูสถานะหรือสั่งดึงข้อมูลรายเครื่องได้';

            const lastSuccessDeviceTs = devices
              .map((d) => d.last_success_at)
              .filter(Boolean)
              .sort()
              .reverse()[0];

            return (
              <div className="space-y-4">
                <div className="iw-surface-layered px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <LiveStatusIndicator
                      state={
                        syncingHardware
                          ? 'active'
                          : offlineOrFailedCount > 0
                            ? 'error'
                            : onlineOrSuccessCount > 0
                              ? 'live'
                              : 'idle'
                      }
                      label={
                        syncingHardware
                          ? 'กำลังดึงข้อมูลจากเครื่องสแกน'
                          : offlineOrFailedCount > 0
                            ? `พบเครื่องขัดข้อง ${offlineOrFailedCount} เครื่อง`
                            : onlineOrSuccessCount > 0
                              ? `ออนไลน์ล่าสุด ${onlineOrSuccessCount}/${activeDevicesCount} เครื่อง`
                              : 'รอการซิงก์ครั้งแรก'
                      }
                      detail={
                        schedulerStatus?.nextSyncAt
                          ? `รอบอัตโนมัติถัดไป ${formatThaiDateTime(schedulerStatus.nextSyncAt)}`
                          : undefined
                      }
                      testId="scanner-command-live-indicator"
                    />
                    <span className="text-[12px] text-[var(--iw-text-secondary)]">
                      ซิงก์สำเร็จล่าสุด:{' '}
                      <strong className="font-mono text-[var(--iw-text)]">
                        {lastSuccessDeviceTs ? formatThaiDateTime(lastSuccessDeviceTs) : 'ยังไม่มีประวัติ'}
                      </strong>
                    </span>
                  </div>
                  <StatusBadge
                    tone="info"
                    compact
                    label={
                      isAdminConfigScope
                        ? 'Read-Only Clock Drift Check · ห้ามปรับเวลาอัตโนมัติ'
                        : 'Operational Sync · HR ดึงและตรวจข้อมูลสแกนเท่านั้น'
                    }
                  />
                </div>

                <section
                  aria-label="ตัวชี้วัดศูนย์ควบคุมเครื่องสแกน"
                  data-testid="scanner-command-kpis"
                  className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4"
                >
                  <AnimatedMetricCard
                    label="เครื่องที่ลงทะเบียน (เปิดใช้งาน)"
                    numericValue={activeDevicesCount}
                    unit={`/ ${devices.length} เครื่อง`}
                    subtitle={portSummary}
                    tone="brand"
                    icon={<Radio className="w-4.5 h-4.5" />}
                    active={activeScannerTab === 'DEVICES'}
                    onClick={() => setActiveScannerTab('DEVICES')}
                    actionLabel="ดูเครื่องทั้งหมด"
                  />
                  <AnimatedMetricCard
                    label="ซิงก์สำเร็จล่าสุด (Online)"
                    numericValue={onlineOrSuccessCount}
                    unit="เครื่อง"
                    subtitle="ยืนยันจากผลเชื่อมต่อครั้งล่าสุด"
                    tone={onlineOrSuccessCount > 0 ? 'success' : 'default'}
                    icon={<CheckCircle2 className="w-4.5 h-4.5" />}
                    active={activeScannerTab === 'DEVICES'}
                    onClick={() => setActiveScannerTab('DEVICES')}
                  />
                  <AnimatedMetricCard
                    label="เชื่อมต่อขัดข้อง / ออฟไลน์"
                    numericValue={offlineOrFailedCount}
                    unit="เครื่อง"
                    subtitle={`ยังไม่เคยซิงก์ ${uncheckedDeviceCount} เครื่อง`}
                    tone={offlineOrFailedCount > 0 ? 'danger' : 'default'}
                    icon={<AlertTriangle className="w-4.5 h-4.5" />}
                    active={isAdminConfigScope ? activeScannerTab === 'TIME_MANAGEMENT' : activeScannerTab === 'HISTORY'}
                    onClick={() =>
                      setActiveScannerTab(isAdminConfigScope ? 'TIME_MANAGEMENT' : 'HISTORY')
                    }
                    actionLabel={isAdminConfigScope ? 'ตรวจเวลา/เครือข่าย' : 'ดูประวัติซิงก์'}
                  />
                  <AnimatedMetricCard
                    label="ซิงก์อัตโนมัติตามช่วงเวลา"
                    value={autoSyncEnabled ? `ทุก ${autoSyncIntervalMinutes}` : 'ปิดชั่วคราว'}
                    unit={autoSyncEnabled ? 'นาที' : undefined}
                    subtitle={
                      schedulerStatus?.nextSyncAt
                        ? `รอบถัดไป: ${formatThaiDateTime(schedulerStatus.nextSyncAt)}`
                        : `รอบคงที่ ${activeSchedulesCount} รอบ/วัน`
                    }
                    tone="info"
                    icon={<Clock className="w-4.5 h-4.5" />}
                    active={isAdminConfigScope ? activeScannerTab === 'SCHEDULES' : undefined}
                    onClick={isAdminConfigScope ? () => setActiveScannerTab('SCHEDULES') : undefined}
                    actionLabel={isAdminConfigScope ? 'ตั้งค่ารอบ' : undefined}
                  />
                  <AnimatedMetricCard
                    label="สแกนที่ยังไม่จับคู่บุคลากร"
                    numericValue={unmatchedRawCount}
                    unit="รายการ"
                    subtitle={
                      historyItems[0]?.started_at
                        ? `รันล่าสุด: ${formatThaiDateTime(historyItems[0].started_at)}`
                        : 'ยังไม่มีประวัติการซิงก์'
                    }
                    tone={unmatchedRawCount > 0 ? 'warning' : 'default'}
                    icon={<History className="w-4.5 h-4.5" />}
                    onClick={() => setWorkspaceMode('rawScans')}
                    actionLabel="ตรวจสอบ"
                  />
                </section>
              </div>
            );
          })()}

          {/* 5-Stage Scanner Data Flow Monitor (Phase 3.9 — animates ONLY while real sync is running) */}
          {(() => {
            const latestStatus = String(historyItems[0]?.status || '').toUpperCase();
            const isRunning = syncingHardware;
            const stageText = String(syncStageLabel || '').toLowerCase();
            const activeIdx = isRunning
              ? stageText.includes('4/4') || stageText.includes('ประมวลผล')
                ? 4
                : stageText.includes('3/4') || stageText.includes('จับคู่')
                  ? 3
                  : stageText.includes('2/4') || stageText.includes('ซ้ำ')
                    ? 2
                    : stageText.includes('1/4')
                      ? 1
                      : 0
              : -1;

            const flowStages: WorkflowStageItem[] = [
              { id: 'devices', title: '1. Scanner Devices', description: 'เครื่องสแกนลายนิ้วมือ' },
              { id: 'cli', title: '2. ScannerSyncCli', description: 'อ่านสแกนผ่าน Binary แยก' },
              { id: 'dedup', title: '3. Deduplication', description: 'คัดกรองรายการสแกนซ้ำ' },
              { id: 'raw', title: '4. Raw Scan Storage', description: 'จัดเก็บต้นฉบับ Immutable' },
              { id: 'att', title: '5. Attendance Engine', description: 'จับคู่กะและคำนวณเวลา' },
            ].map((s, idx) => {
              let status: WorkflowStageItem['status'] = 'idle';
              if (isRunning) {
                status = idx < activeIdx ? 'completed' : idx === activeIdx ? 'active' : 'pending';
              } else if (latestStatus === 'SUCCESS') {
                status = 'completed';
              } else if (latestStatus === 'FAILED') {
                status = idx === 0 ? 'failed' : 'idle';
              } else if (latestStatus === 'PARTIAL_SUCCESS') {
                status = idx < 4 ? 'completed' : 'pending';
              }
              return { ...s, status };
            });

            return (
              <WorkflowPipeline
                title="Scanner Data Flow Monitor — เส้นทางข้อมูลจากเครื่องสแกนถึงผลเวลาปฏิบัติงาน"
                subtitle={
                  isRunning
                    ? `กำลังดึงข้อมูลจริง: ${syncStepLabel || 'กำลังประมวลผล...'}`
                    : historyItems[0]
                      ? `ผลรอบล่าสุด (${historyItems[0].status}) เมื่อ ${formatThaiDateTime(historyItems[0].started_at)}`
                      : 'พร้อมรับข้อมูลจากเครื่องสแกน (Idle — ไม่มีการจำลองความเคลื่อนไหวเมื่อไม่ได้รัน)'
                }
                stages={flowStages}
                statusBadge={
                  isRunning ? (
                    <StatusBadge tone="brand" label="กำลังซิงก์ (RUNNING)" compact />
                  ) : latestStatus === 'SUCCESS' ? (
                    <StatusBadge tone="success" label="รอบล่าสุดสำเร็จ" compact />
                  ) : latestStatus === 'PARTIAL_SUCCESS' ? (
                    <StatusBadge tone="warning" label="สำเร็จบางส่วน" compact />
                  ) : latestStatus === 'FAILED' ? (
                    <StatusBadge tone="danger" label="รอบล่าสุดขัดข้อง" compact />
                  ) : (
                    <StatusBadge tone="neutral" label="พร้อมทำงาน (IDLE)" compact />
                  )
                }
                testId="scanner-data-flow-monitor"
              />
            );
          })()}

          {/* Phase 4: 4-Dimension Scanner Command Strip */}
          <section
            aria-label="สรุปคำสั่งและสถานะเครื่องสแกน 4 มิติ"
            className="his-surface px-4 py-3 bg-[var(--iw-surface-subtle)] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-[12.5px]"
          >
            <div className="flex items-center justify-between gap-2 lg:border-r lg:border-[var(--iw-border)] lg:pr-3">
              <div>
                <div className="text-[11px] font-semibold text-[var(--iw-text-muted)]">1. สถานะเปิดใช้งานซิงก์</div>
                <div className="font-bold text-[var(--iw-text)] font-mono tabular-nums">
                  {activeDevicesCount} / {devices.length} เครื่องเปิดใช้งาน
                </div>
              </div>
              <StatusBadge
                tone={activeDevicesCount > 0 ? 'success' : 'warning'}
                compact
                label={activeDevicesCount > 0 ? 'ACTIVE' : 'OFF'}
              />
            </div>
            <div className="flex items-center justify-between gap-2 lg:border-r lg:border-[var(--iw-border)] lg:pr-3">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold text-[var(--iw-text-muted)]">2. ผลเชื่อมต่อ/รันล่าสุด</div>
                <div className="font-bold text-[var(--iw-text)] truncate">
                  {historyItems[0]
                    ? `${historyItems[0].status} (${formatThaiDateTime(historyItems[0].started_at)})`
                    : 'ยังไม่มีประวัติการรัน'}
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 lg:border-r lg:border-[var(--iw-border)] lg:pr-3">
              <div>
                <div className="text-[11px] font-semibold text-[var(--iw-text-muted)]">3. ตารางเวลารอบอัตโนมัติ</div>
                <div className="font-bold text-[var(--iw-text)]">
                  {autoSyncEnabled
                    ? `อัตโนมัติทุก ${autoSyncIntervalMinutes} นาที`
                    : `กำหนดเวลาคงที่ ${activeSchedulesCount} รอบ/วัน`}
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-[11px] font-semibold text-[var(--iw-text-muted)]">
                  {isAdminConfigScope ? '4. นาฬิกาเครื่อง & อัตโนมัติ' : '4. การปฏิบัติการสแกน (HR)'}
                </div>
                <div className="flex flex-wrap items-center gap-2 mt-0.5">
                  {isAdminConfigScope ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setActiveScannerTab('TIME_MANAGEMENT')}
                        className="text-[12px] font-semibold text-[var(--iw-primary-deep)] hover:underline cursor-pointer"
                      >
                        ตรวจเวลาเครื่อง
                      </button>
                      {onNavigate && (
                        <>
                          <span className="text-[var(--iw-border-strong)]" aria-hidden="true">·</span>
                          <button
                            type="button"
                            onClick={() => onNavigate('automation')}
                            className="text-[12px] font-semibold text-[var(--iw-primary)] hover:text-[var(--iw-primary-deep)] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Cpu className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>ศูนย์อัตโนมัติ</span>
                          </button>
                        </>
                      )}
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setWorkspaceMode('rawScans')}
                      className="text-[12px] font-semibold text-[var(--iw-primary-deep)] hover:underline cursor-pointer"
                    >
                      ดูข้อมูลสแกนต้นฉบับ (RAW)
                    </button>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* Underline Navigation Workspace */}
          <div className="his-surface overflow-hidden">
            <div className="px-4 sm:px-6 bg-[var(--iw-surface)]">
              <TabBar<ScannerTabKey>
                variant="underline"
                activeKey={activeScannerTab}
                onChange={setActiveScannerTab}
                tabs={
                  isAdminConfigScope
                    ? [
                        {
                          key: 'DEVICES',
                          label: 'จัดการเครื่องสแกน',
                          icon: <Radio className="w-4 h-4" />,
                          badge: devices.length,
                        },
                        {
                          key: 'SYNC',
                          label: 'ดึงข้อมูลและซิงก์อัตโนมัติ',
                          icon: <CalendarClock className="w-4 h-4" />,
                        },
                        {
                          key: 'TIME_MANAGEMENT',
                          label: 'ตรวจสอบและปรับเวลาเครื่องสแกน',
                          icon: <Wrench className="w-4 h-4" />,
                          badge: devices.length,
                        },
                        {
                          key: 'SCHEDULES',
                          label: 'รอบอัตโนมัติ',
                          icon: <Clock className="w-4 h-4" />,
                          badge: schedules.length,
                        },
                        {
                          key: 'HISTORY',
                          label: 'ประวัติการดึงข้อมูล',
                          icon: <History className="w-4 h-4" />,
                          badge: historyTotal,
                        },
                      ]
                    : [
                        {
                          key: 'SYNC',
                          label: 'ดึงข้อมูลจากเครื่องสแกน',
                          icon: <CalendarClock className="w-4 h-4" />,
                        },
                        {
                          key: 'DEVICES',
                          label: 'สถานะเครื่องสแกน',
                          icon: <Radio className="w-4 h-4" />,
                          badge: devices.length,
                        },
                        {
                          key: 'HISTORY',
                          label: 'ประวัติการดึงข้อมูล',
                          icon: <History className="w-4 h-4" />,
                          badge: historyTotal,
                        },
                      ]
                }
              />
            </div>

            {/* =================================================================
                แท็บ 1: ดึงข้อมูลสแกน (Step-by-step Sync Workspace)
               ================================================================= */}
            {activeScannerTab === 'SYNC' && (
              <div className="divide-y divide-[var(--iw-border)]">
                {/* Step 1: Select Sync Mode (3 Simplified Modes: TODAY, DATE_RANGE, ALL_RECORDS) */}
                <div className="p-5 sm:p-6 space-y-4">
                  <SectionHeader
                    kicker="ขั้นตอนที่ 1"
                    title="เลือกโหมดการดึงข้อมูลจากเครื่องสแกน"
                    subtitle="ทุกโหมดทำงานผ่านขั้นตอนเดียวกัน: อ่านจากเครื่อง → ตรวจสอบซ้ำ → บันทึก RAW → จับคู่บุคลากร (รวม RAW เดิมที่ค้าง) → ประมวลผลเวลาปฏิบัติงานแบบ Batch"
                    actions={
                      <span className="text-[12.5px] font-mono text-[var(--iw-text-muted)]">
                        Asia/Bangkok (UTC+07:00) · ไม่จำกัด 90 วัน
                      </span>
                    }
                  />

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {(
                      [
                        {
                          key: 'TODAY',
                          title: 'วันนี้',
                          desc: `ดึงเฉพาะข้อมูลวันนี้ (${formatThaiDate(initialBkk.todayYmd)} 00:00 – 23:59 น.) ใช้สิทธิ์ซิงก์ปกติ ไม่ต้องยืนยันรหัสผ่าน`,
                          badge: 'Admin & เจ้าหน้าที่ · ไม่ต้องใส่รหัสผ่าน',
                          adminOnly: false,
                        },
                        {
                          key: 'DATE_RANGE',
                          title: 'เลือกช่วงวันที่',
                          desc: 'เลือกวันที่เริ่มต้นและวันที่สิ้นสุด รองรับข้ามเดือนและข้ามปี (ไม่จำกัด 90 วัน) พร้อมจับคู่และคำนวณเวรครบทั้งช่วง',
                          badge: isAdmin
                            ? 'Admin & เจ้าหน้าที่ · ต้องยืนยันรหัสผ่าน'
                            : 'เจ้าหน้าที่ (HR) · ยืนยันรหัสผ่าน + ยืนยันจับคู่ย้อนหลัง',
                          adminOnly: false,
                        },
                        {
                          key: 'ALL_RECORDS',
                          title: 'ดึงข้อมูลทั้งหมด',
                          desc: 'ดึงข้อมูลสแกนทั้งหมดที่มีอยู่บนเครื่องที่เลือก และจับคู่/ประมวลผล RAW ทั้งหมดในฐานข้อมูลแบบแบ่ง Batch',
                          badge: 'เฉพาะ Admin · ต้องยืนยันรหัสผ่าน',
                          adminOnly: true,
                        },
                      ] as Array<{
                        key: ScannerSyncMode;
                        title: string;
                        desc: string;
                        badge: string;
                        adminOnly: boolean;
                      }>
                    ).map((opt) => {
                      const selected = syncMode === opt.key;
                      const lockedByRole = opt.adminOnly && !isAdmin;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          disabled={syncingHardware || processingHistorical || lockedByRole}
                          onClick={() => {
                            if (lockedByRole) return;
                            setSyncMode(opt.key);
                            setError(null);
                          }}
                          className={`p-4 rounded-xl border text-left transition-colors disabled:opacity-60 flex flex-col justify-between gap-2.5 ${
                            lockedByRole
                              ? 'bg-[var(--iw-surface-subtle)] border-[var(--iw-border)] cursor-not-allowed'
                              : selected
                                ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] cursor-pointer'
                                : 'bg-[var(--iw-surface)] border-[var(--iw-border)] hover:border-[var(--iw-primary)]/50 hover:bg-[var(--iw-surface-hover)] cursor-pointer'
                          }`}
                        >
                          <div>
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`text-[15px] font-bold ${
                                  selected ? 'text-[var(--iw-primary-deep)]' : 'text-[var(--iw-text)]'
                                }`}
                              >
                                {opt.title}
                              </span>
                              <span
                                className={`w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 ${
                                  selected
                                    ? 'border-[var(--iw-primary)] bg-[var(--iw-primary)]'
                                    : 'border-[var(--iw-border-strong)] bg-[var(--iw-surface)]'
                                }`}
                              >
                                {selected && <span className="w-1.5 h-1.5 rounded-full bg-white" />}
                              </span>
                            </div>
                            <p className="text-[12.5px] text-[var(--iw-text-muted)] mt-1.5 leading-snug">
                              {opt.desc}
                            </p>
                          </div>
                          <div
                            className={`inline-flex items-center gap-1.5 text-[11.5px] font-semibold ${
                              opt.adminOnly || opt.key === 'DATE_RANGE'
                                ? 'text-[var(--iw-warning-fg)]'
                                : 'text-[var(--iw-primary-deep)]'
                            }`}
                          >
                            {opt.adminOnly || opt.key === 'DATE_RANGE' ? (
                              <Lock className="w-3.5 h-3.5 shrink-0" />
                            ) : (
                              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                            )}
                            <span>
                              {lockedByRole
                                ? 'จำกัดสิทธิ์เฉพาะผู้ดูแลระบบ (ADMIN)'
                                : opt.badge}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* DATE_RANGE Inputs (Admin & RESPONSIBLE_STAFF, cross-month & cross-year, NO 90-day cap) */}
                  {syncMode === 'DATE_RANGE' && (
                    <div className="p-4 sm:p-5 rounded-xl bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[13.5px] font-bold text-[var(--iw-text)]">
                          กำหนดช่วงวันที่และเวลาที่ต้องการดึงข้อมูล (Asia/Bangkok · รองรับข้ามเดือนและข้ามปี)
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
                          <span className="text-[var(--iw-text-muted)] mr-1">เลือกด่วน:</span>
                          {[
                            {
                              label: 'เมื่อวาน',
                              from: initialBkk.yesterdayYmd,
                              to: initialBkk.yesterdayYmd,
                            },
                            {
                              label: 'ย้อนหลัง 7 วัน',
                              from: shiftYmdDays(initialBkk.todayYmd, -6),
                              to: initialBkk.todayYmd,
                            },
                            {
                              label: 'ย้อนหลัง 30 วัน',
                              from: shiftYmdDays(initialBkk.todayYmd, -29),
                              to: initialBkk.todayYmd,
                            },
                            {
                              label: 'ย้อนหลัง 6 เดือน',
                              from: shiftYmdDays(initialBkk.todayYmd, -179),
                              to: initialBkk.todayYmd,
                            },
                            {
                              label: 'ตั้งแต่ต้นปีนี้',
                              from: `${initialBkk.todayYmd.slice(0, 4)}-01-01`,
                              to: initialBkk.todayYmd,
                            },
                          ].map((preset) => (
                            <button
                              key={preset.label}
                              type="button"
                              disabled={syncingHardware}
                              onClick={() => {
                                setSyncDateFrom(preset.from);
                                setSyncTimeFrom('00:00');
                                setSyncDateTo(preset.to);
                                setSyncTimeTo('23:59');
                              }}
                              className="px-2.5 py-1 rounded-md bg-[var(--iw-surface)] border border-[var(--iw-border)] hover:bg-[var(--iw-primary-soft)] hover:border-[var(--iw-primary)]/40 text-[var(--iw-text)] font-medium transition-colors cursor-pointer"
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                        <div>
                          <label htmlFor="sync-date-from" className="ent-label">
                            ตั้งแต่วันที่ <RequiredMark />
                          </label>
                          <input
                            id="sync-date-from"
                            type="date"
                            disabled={syncingHardware}
                            value={syncDateFrom}
                            onChange={(e) => setSyncDateFrom(e.target.value)}
                            className="ent-input w-full font-mono"
                          />
                        </div>
                        <div>
                          <label htmlFor="sync-time-from" className="ent-label">
                            เวลาเริ่มต้น <RequiredMark />
                          </label>
                          <input
                            id="sync-time-from"
                            type="time"
                            disabled={syncingHardware}
                            value={syncTimeFrom}
                            onChange={(e) => setSyncTimeFrom(e.target.value)}
                            className="ent-input w-full font-mono"
                          />
                        </div>
                        <div>
                          <label htmlFor="sync-date-to" className="ent-label">
                            ถึงวันที่ <RequiredMark />
                          </label>
                          <input
                            id="sync-date-to"
                            type="date"
                            disabled={syncingHardware}
                            value={syncDateTo}
                            onChange={(e) => setSyncDateTo(e.target.value)}
                            className="ent-input w-full font-mono"
                          />
                        </div>
                        <div>
                          <label htmlFor="sync-time-to" className="ent-label">
                            เวลาสิ้นสุด <RequiredMark />
                          </label>
                          <input
                            id="sync-time-to"
                            type="time"
                            disabled={syncingHardware}
                            value={syncTimeTo}
                            onChange={(e) => setSyncTimeTo(e.target.value)}
                            className="ent-input w-full font-mono"
                          />
                        </div>
                      </div>

                      <div className="text-[12.5px] text-[var(--iw-text-muted)] flex items-start gap-2">
                        <Lock className="w-4 h-4 text-[var(--iw-warning-fg)] shrink-0 mt-0.5" />
                        <span>
                          {isAdmin
                            ? 'โหมดเลือกช่วงวันที่ไม่จำกัด 90 วันและจะจับคู่บุคลากรทั้ง RAW ใหม่และ RAW เดิมในช่วงนี้โดยอัตโนมัติ (ต้องยืนยันรหัสผ่านก่อนเริ่มทำงาน)'
                            : 'โหมดเลือกช่วงวันที่อนุญาตให้เจ้าหน้าที่ HR ตรวจสอบและจับคู่ข้อมูลในช่วงวันที่ที่เลือก (ต้องยืนยันรหัสผ่าน และหากมีข้อมูลสแกนก่อนวันเริ่มมีผลรหัสสแกน ระบบจะแสดงหน้าต่างให้ตรวจสอบและยืนยันก่อน Mapping ย้อนหลัง)'}
                        </span>
                      </div>

                      {!syncRangeValidation.valid && syncRangeValidation.message && (
                        <div
                          role="alert"
                          className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 text-[var(--iw-danger-fg)] text-[13px] font-medium flex items-start gap-2"
                        >
                          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                          <span>{syncRangeValidation.message}</span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ALL_RECORDS Warning & Honest SDK/EXE Notice (Admin only) */}
                  {syncMode === 'ALL_RECORDS' && isAdmin && (
                    <div className="p-4 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/30 text-[13px] text-[var(--iw-text)] space-y-2">
                      <div className="font-bold text-[var(--iw-warning-fg)] flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>คำเตือนระยะเวลาการประมวลผลและข้อจำกัดของเครื่องสแกน (ScannerSyncCli.exe)</span>
                      </div>
                      <ul className="list-disc pl-5 space-y-1 text-[12.5px] leading-relaxed">
                        <li>
                          <strong>อาจใช้เวลาประมวลผลนาน:</strong> ระบบจะอ่านข้อมูลสแกนทั้งหมดที่เก็บอยู่บนเครื่องที่เลือก คัดกรองรายการซ้ำ จับคู่รหัสสแกนกับทะเบียนบุคลากร (รวม RAW เดิมที่ค้าง) และประมวลผลตารางเวรแบบแบ่ง Batch ทีละช่วง
                        </li>
                        <li>
                          <strong>ข้อจำกัดของโปรแกรมอ่านเครื่องสแกน (SDK/EXE):</strong> ไฟล์ <code className="font-mono">ScannerSyncCli.exe</code> เดิมไม่รองรับ native pagination/streaming ปริมาณข้อมูลย้อนหลังที่ดึงได้จากเครื่องจริงจึงขึ้นอยู่กับความจุหน่วยความจำของเครื่องสแกนแต่ละเครื่องและขีดจำกัด Buffer ที่ปลอดภัย
                        </li>
                        <li>
                          <strong>ความปลอดภัยของข้อมูล:</strong> ระบบจะไม่ลบ Log บนเครื่องสแกน ไม่ปรับนาฬิกาเครื่องสแกน ไม่ลบ RAW เดิม และจะคงการแก้ไข/อนุมัติของ HR ไว้ครบถ้วน (ต้องยืนยันรหัสผ่านผู้ดูแลระบบก่อนเริ่มทำงาน)
                        </li>
                      </ul>
                    </div>
                  )}
                </div>

                {/* Step 2: Target Device & Execute Action */}
                <div className="p-5 sm:p-6 bg-[var(--iw-surface-subtle)]/60 space-y-4">
                  <SectionHeader
                    kicker="ขั้นตอนที่ 2"
                    title="เลือกเครื่องสแกนเป้าหมายและเริ่มดึงข้อมูล"
                    subtitle={syncScopeDescription}
                  />

                  <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
                    <div className="w-full md:w-96">
                      <label htmlFor="sync-target-machine" className="ent-label">
                        เครื่องสแกนเป้าหมาย
                      </label>
                      <select
                        id="sync-target-machine"
                        disabled={syncingHardware}
                        value={syncMachineNo}
                        onChange={(e) => setSyncMachineNo(e.target.value)}
                        className="ent-input w-full"
                      >
                        <option value="">ทุกเครื่องสแกนที่เปิดใช้งาน</option>
                        {devices.map((d: any) => (
                          <option key={d.id} value={String(d.machine_no)}>
                            เครื่อง #{d.machine_no} — {d.device_name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 w-full md:w-auto">
                      <button
                        type="button"
                        disabled={syncingHardware || processingHistorical || loadingPreview || !syncRangeValidation.valid}
                        onClick={() => handleStandaloneHistoricalProcess()}
                        className="ent-btn-secondary w-full md:w-auto h-10 px-4"
                      >
                        {processingHistorical || loadingPreview ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <RotateCcw className="w-4 h-4 text-[var(--iw-primary-deep)]" />
                        )}
                        <span>
                          {loadingPreview
                            ? 'กำลังตรวจสอบข้อมูล RAW ในฐานข้อมูล...'
                            : processingHistorical
                              ? 'กำลังประมวลผลจากฐานข้อมูล...'
                              : 'ประมวลผลจาก RAW ในฐานข้อมูล (ไม่ดึงเครื่อง)'}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={syncingHardware || processingHistorical || loadingPreview || !syncRangeValidation.valid}
                        onClick={handleRequestOpenSyncConfirm}
                        className="ent-btn-primary w-full md:w-auto h-10 px-5"
                      >
                        <RefreshCw className={`w-4 h-4 ${syncingHardware ? 'animate-spin' : ''}`} />
                        <span>
                          {syncingHardware
                            ? 'กำลังดึงข้อมูลจากเครื่องสแกน...'
                            : syncMode === 'TODAY'
                              ? 'ดึงข้อมูลวันนี้จากเครื่องสแกน'
                              : syncMode === 'DATE_RANGE'
                                ? 'ดึงข้อมูลตามช่วงวันที่ที่เลือก'
                                : 'ดึงข้อมูลทั้งหมดจากเครื่องสแกน (Admin)'}
                        </span>
                      </button>
                    </div>
                  </div>

                  {/* Subtle Explanation Footer */}
                  <div className="flex items-start gap-2 text-[12.5px] text-[var(--iw-text-muted)] pt-1">
                    <Info className="w-4 h-4 text-[var(--iw-primary)] shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      {scannerData?.syncRangeCapabilities?.explanationTh ||
                        `ระบบอ่านข้อมูลจากโปรแกรมเครื่องสแกนเดิมของโรงพยาบาล คัดกรองตามเขตเวลา Asia/Bangkok ตรวจสอบรายการซ้ำ จับคู่บุคลากรทั้ง RAW ใหม่และ RAW เดิมที่ค้าง และประมวลผลตารางเวรแบบ Batch`}
                    </span>
                  </div>
                </div>

                {/* Unified Pipeline Result Summary Panel (SUCCESS / PARTIAL_SUCCESS / FAILED + Full Metrics) */}
                {(lastSyncResult || lastHistoricalProcessResult) && (() => {
                  const scanImport = lastSyncResult?.scannerImportSummary || lastSyncResult || null;
                  const mapProc =
                    lastSyncResult?.mappingSummary ||
                    lastHistoricalProcessResult?.mappingSummary ||
                    null;
                  const activeRes = lastSyncResult || lastHistoricalProcessResult;
                  const attProc =
                    lastHistoricalProcessResult?.attendanceProcessingSummary ||
                    lastSyncResult?.attendanceProcessingSummary ||
                    (lastHistoricalProcessResult
                      ? {
                          status: lastHistoricalProcessResult.status || 'SUCCESS',
                          dateFrom: lastHistoricalProcessResult.dateFrom,
                          dateTo: lastHistoricalProcessResult.dateTo,
                          insertedCount: lastHistoricalProcessResult.createdCount ?? 0,
                          updatedCount: lastHistoricalProcessResult.updatedCount ?? 0,
                          unchangedCount: lastHistoricalProcessResult.unchangedCount ?? 0,
                          manualEditsPreservedCount:
                            lastHistoricalProcessResult.manualEditsPreservedCount ?? 0,
                          closedPeriodsSkipped: lastHistoricalProcessResult.closedPeriodsSkipped || [],
                          batchesTotal: lastHistoricalProcessResult.batchesTotal ?? 1,
                          batchesCompleted: lastHistoricalProcessResult.batchesCompleted ?? 1,
                          batchesFailed: lastHistoricalProcessResult.batchesFailed ?? 0,
                          failedBatches: lastHistoricalProcessResult.failedBatches || [],
                        }
                      : null);

                  const failedBatches: Array<{ dateFrom: string; dateTo: string; errorMessage?: string }> =
                    Array.isArray(attProc?.failedBatches) ? attProc.failedBatches : [];
                  const closedSkipped: string[] = Array.isArray(attProc?.closedPeriodsSkipped)
                    ? attProc.closedPeriodsSkipped
                    : [];
                  const unmatchedReasons =
                    mapProc?.unmatchedReasons || activeRes?.unmatchedReasons || null;
                  const hasFailed =
                    lastSyncResult?.status === 'FAILED' ||
                    mapProc?.status === 'FAILED' ||
                    attProc?.status === 'FAILED';
                  const hasPartial =
                    !hasFailed &&
                    (lastSyncResult?.status === 'PARTIAL_SUCCESS' ||
                      attProc?.status === 'PARTIAL_SUCCESS' ||
                      failedBatches.length > 0);
                  const overallStatusLabel = hasFailed
                    ? 'ไม่สำเร็จ (FAILED)'
                    : hasPartial
                      ? 'สำเร็จบางส่วน (PARTIAL_SUCCESS)'
                      : 'สำเร็จสมบูรณ์ (SUCCESS)';
                  const overallTone: 'danger' | 'warning' | 'success' = hasFailed
                    ? 'danger'
                    : hasPartial
                      ? 'warning'
                      : 'success';

                  return (
                    <div
                      className={`p-5 sm:p-6 space-y-4 ${
                        hasFailed
                          ? 'bg-[var(--iw-danger-soft)]/75'
                          : hasPartial
                            ? 'bg-[var(--iw-warning-soft)]/80'
                            : 'bg-[var(--iw-success-soft)]/70'
                      }`}
                    >
                      {lastSyncResult && scanImport && (
                        <div className="space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div
                              className={`inline-flex items-center gap-2 font-bold text-[14.5px] ${
                                hasFailed
                                  ? 'text-[var(--iw-danger-fg)]'
                                  : hasPartial
                                    ? 'text-[var(--iw-warning-fg)]'
                                    : 'text-[var(--iw-success-fg)]'
                              }`}
                            >
                              {hasFailed || hasPartial ? (
                                <AlertTriangle className="w-4.5 h-4.5 shrink-0" />
                              ) : (
                                <CheckCircle2 className="w-4.5 h-4.5 shrink-0" />
                              )}
                              <span>
                                1) ผลการอ่านเครื่องและจัดเก็บ RAW (#{lastSyncResult.syncRunId} ·{' '}
                                {formatSyncScopeLabel(lastSyncResult.syncMode)})
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <StatusBadge tone={overallTone} label={overallStatusLabel} compact />
                              {typeof lastSyncResult.durationMs === 'number' && (
                                <span className="font-mono text-[12px] text-[var(--iw-text-muted)] tabular-nums">
                                  ระยะเวลา: {formatDurationMs(lastSyncResult.durationMs)}
                                </span>
                              )}
                            </div>
                          </div>

                          {lastSyncResult.filterFromBkk && lastSyncResult.filterToBkk && (
                            <div className="font-mono text-[12px] text-[var(--iw-text-muted)] tabular-nums">
                              ขอบเขตเวลา (Asia/Bangkok): {lastSyncResult.filterFromBkk} ถึง{' '}
                              {lastSyncResult.filterToBkk}
                            </div>
                          )}

                          <div className="his-surface grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-[var(--iw-border)]">
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">อ่านจากเครื่อง</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-text)] tabular-nums mt-0.5">
                                {Number(scanImport.totalReadFromDevice ?? scanImport.totalRead ?? 0).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">RAW ใหม่</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-success-fg)] tabular-nums mt-0.5">
                                {Number(scanImport.newInserted ?? 0).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">RAW ซ้ำที่มีอยู่แล้ว</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-text-muted)] tabular-nums mt-0.5">
                                {Number(scanImport.duplicatesSkipped ?? 0).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">RAW เก่าประมวลผลซ้ำ</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-primary-deep)] tabular-nums mt-0.5">
                                {Number(
                                  mapProc?.existingRawReprocessedCount ??
                                    lastSyncResult.existingRawReprocessedCount ??
                                    0
                                ).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">ข้อผิดพลาด</div>
                              <div
                                className={`font-mono font-bold text-[18px] tabular-nums mt-0.5 ${
                                  Number(lastSyncResult.errorCount ?? scanImport.failedCount ?? 0) > 0
                                    ? 'text-[var(--iw-danger-fg)]'
                                    : 'text-[var(--iw-text-muted)]'
                                }`}
                              >
                                {Number(lastSyncResult.errorCount ?? scanImport.failedCount ?? 0).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">ระยะเวลา</div>
                              <div className="font-mono font-bold text-[15px] text-[var(--iw-text)] tabular-nums mt-1">
                                {formatDurationMs(lastSyncResult.durationMs)}
                              </div>
                            </div>
                          </div>

                          {Array.isArray(lastSyncResult.machineResults) &&
                            lastSyncResult.machineResults.length > 0 && (
                              <div className="flex flex-wrap gap-2">
                                {lastSyncResult.machineResults.map((mr: any, idx: number) => (
                                  <StatusBadge
                                    key={`${mr.machineNo}-${idx}`}
                                    tone={
                                      String(mr.status || '').toUpperCase() === 'OK'
                                        ? 'success'
                                        : 'danger'
                                    }
                                    label={`เครื่อง #${mr.machineNo}: ${mr.status}${typeof mr.eventsRead === 'number' ? ` (${mr.eventsRead.toLocaleString('th-TH')} รายการ)` : ''}${mr.message ? ` — ${mr.message}` : ''}`}
                                    compact
                                  />
                                ))}
                              </div>
                            )}
                        </div>
                      )}

                      {(attProc || mapProc) && (
                        <div className="space-y-2.5 pt-2 border-t border-[var(--iw-border)]">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="inline-flex items-center gap-2 font-bold text-[14.5px] text-[var(--iw-primary-deep)]">
                              <ShieldCheck className="w-4.5 h-4.5 shrink-0" />
                              <span>
                                {lastSyncResult ? '2) ' : ''}ผลการจับคู่บุคลากรและประมวลผลเวลาปฏิบัติงาน (Mapping & Attendance)
                              </span>
                            </div>
                            {attProc?.dateFrom && attProc?.dateTo && (
                              <span className="font-mono text-[12.5px] text-[var(--iw-text)] tabular-nums">
                                ช่วงประมวลผล: {attProc.dateFrom} ถึง {attProc.dateTo} · Batch{' '}
                                {attProc.batchesCompleted ?? 1}/{attProc.batchesTotal ?? 1}
                              </span>
                            )}
                          </div>

                          <div className="his-surface grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 divide-y sm:divide-y-0 sm:divide-x divide-[var(--iw-border)]">
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">RAW ในช่วง</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-text)] tabular-nums mt-0.5">
                                {Number(
                                  activeRes?.totalRawInScope ??
                                    mapProc?.totalEvaluated ??
                                    0
                                ).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">จับคู่ปกติ</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-success-fg)] tabular-nums mt-0.5">
                                {Number(
                                  mapProc?.normalMappedCount ??
                                    activeRes?.normalMappedCount ??
                                    mapProc?.matchedCount ??
                                    activeRes?.matchedScansCount ??
                                    0
                                ).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">จับคู่ย้อนหลัง</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-primary-deep)] tabular-nums mt-0.5">
                                {Number(
                                  mapProc?.historicalMappedCount ??
                                    activeRes?.historicalMappedCount ??
                                    0
                                ).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">Unmapped (รอตรวจสอบ)</div>
                              <div
                                className={`font-mono font-bold text-[18px] tabular-nums mt-0.5 ${
                                  Number(
                                    mapProc?.unmatchedCount ??
                                      activeRes?.unmatchedCount ??
                                      attProc?.unmappedCount ??
                                      0
                                  ) > 0
                                    ? 'text-[var(--iw-warning-fg)]'
                                    : 'text-[var(--iw-text-muted)]'
                                }`}
                              >
                                {Number(
                                  mapProc?.unmatchedCount ??
                                    activeRes?.unmatchedCount ??
                                    attProc?.unmappedCount ??
                                    0
                                ).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">สร้างเวรใหม่</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-primary-deep)] tabular-nums mt-0.5">
                                {Number(
                                  attProc?.insertedCount ??
                                    attProc?.attendanceCreatedCount ??
                                    activeRes?.attendanceCreatedCount ??
                                    0
                                ).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">อัปเดตเวร</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-primary-deep)] tabular-nums mt-0.5">
                                {Number(
                                  attProc?.updatedCount ??
                                    attProc?.attendanceUpdatedCount ??
                                    activeRes?.attendanceUpdatedCount ??
                                    0
                                ).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">คงการแก้ไข HR</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-success-fg)] tabular-nums mt-0.5">
                                {Number(
                                  attProc?.manualEditsPreservedCount ??
                                    activeRes?.manualEditsPreservedCount ??
                                    0
                                ).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">ซ้ำซ้อน / ล้มเหลว</div>
                              <div
                                className={`font-mono font-bold text-[18px] tabular-nums mt-0.5 ${
                                  failedBatches.length > 0 ||
                                  mapProc?.status === 'FAILED' ||
                                  Number(mapProc?.conflictCount ?? activeRes?.conflictScansCount ?? 0) > 0
                                    ? 'text-[var(--iw-danger-fg)]'
                                    : 'text-[var(--iw-success-fg)]'
                                }`}
                              >
                                {(
                                  Number(mapProc?.conflictCount ?? activeRes?.conflictScansCount ?? 0) +
                                  failedBatches.length +
                                  (mapProc?.status === 'FAILED' ? 1 : 0)
                                ).toLocaleString('th-TH')}
                              </div>
                            </div>
                          </div>

                          {unmatchedReasons &&
                            (unmatchedReasons.NO_FINGERPRINT_MAPPING > 0 ||
                              unmatchedReasons.BEFORE_EFFECTIVE_FROM > 0 ||
                              unmatchedReasons.AFTER_EFFECTIVE_TO > 0 ||
                              unmatchedReasons.DUPLICATE_CONFLICT > 0) && (
                              <div className="p-3 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)] text-[12.5px] space-y-1">
                                <div className="font-semibold text-[var(--iw-text)]">
                                  สาเหตุรายการที่ยังไม่ถูกจับคู่บุคลากร (Unmapped — ระบบไม่เดาชื่ออัตโนมัติ):
                                </div>
                                <div className="flex flex-wrap gap-2">
                                  {unmatchedReasons.NO_FINGERPRINT_MAPPING > 0 && (
                                    <StatusBadge
                                      tone="warning"
                                      compact
                                      label={`ไม่พบรหัสสแกนในทะเบียน: ${unmatchedReasons.NO_FINGERPRINT_MAPPING.toLocaleString('th-TH')} รายการ`}
                                    />
                                  )}
                                  {unmatchedReasons.BEFORE_EFFECTIVE_FROM > 0 && (
                                    <StatusBadge
                                      tone="warning"
                                      compact
                                      label={`วันสแกนก่อนวันเริ่มมีผลรหัสสแกน: ${unmatchedReasons.BEFORE_EFFECTIVE_FROM.toLocaleString('th-TH')} รายการ`}
                                    />
                                  )}
                                  {unmatchedReasons.AFTER_EFFECTIVE_TO > 0 && (
                                    <StatusBadge
                                      tone="warning"
                                      compact
                                      label={`วันสแกนหลังวันสิ้นสุดรหัสสแกน: ${unmatchedReasons.AFTER_EFFECTIVE_TO.toLocaleString('th-TH')} รายการ`}
                                    />
                                  )}
                                  {unmatchedReasons.DUPLICATE_CONFLICT > 0 && (
                                    <StatusBadge
                                      tone="danger"
                                      compact
                                      label={`รหัสสแกนซ้ำซ้อนเกิน 1 บุคลากร: ${unmatchedReasons.DUPLICATE_CONFLICT.toLocaleString('th-TH')} รายการ`}
                                    />
                                  )}
                                </div>
                              </div>
                            )}

                          {closedSkipped.length > 0 && (
                            <p className="text-[12.5px] font-medium text-[var(--iw-warning-fg)]">
                              ข้ามเดือนที่ปิดงวดแล้ว (Closed Periods Skipped): {closedSkipped.join(', ')}
                            </p>
                          )}

                          {failedBatches.length > 0 && (
                            <div className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 flex flex-wrap items-center justify-between gap-2">
                              <div className="text-[12.5px] text-[var(--iw-danger-fg)] font-medium">
                                พบ Batch ที่ประมวลผลไม่สำเร็จ {failedBatches.length} ช่วง:{' '}
                                {failedBatches.map((b) => `${b.dateFrom}..${b.dateTo}`).join(', ')}
                              </div>
                              <button
                                type="button"
                                disabled={processingHistorical || syncingHardware}
                                onClick={() =>
                                  handleStandaloneHistoricalProcess(
                                    failedBatches.map((b) => ({
                                      dateFrom: b.dateFrom,
                                      dateTo: b.dateTo,
                                    }))
                                  )
                                }
                                className="ent-btn-secondary h-8 px-3 text-[12.5px]"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>ลองประมวลผล Batch ที่ล้มเหลวใหม่</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {lastSyncResult?.warningMessage && (
                        <p
                          className={`text-[12.5px] font-medium ${
                            hasFailed ? 'text-[var(--iw-danger-fg)]' : 'text-[var(--iw-warning-fg)]'
                          }`}
                        >
                          {lastSyncResult.warningMessage}
                        </p>
                      )}

                      {lastSyncResult?.exeLimitationWarning && (
                        <p className="text-[12.5px] text-[var(--iw-text-muted)]">
                          {lastSyncResult.exeLimitationWarning}
                        </p>
                      )}

                      {lastSyncResult?.filterModeNotice && (
                        <p className="text-[12.5px] text-[var(--iw-text)]">
                          {lastSyncResult.filterModeNotice}
                        </p>
                      )}
                    </div>
                  );
                })()}

                {/* ADMIN-only Collapsible Advanced Tools (6-Field JSON Ingest) */}
                {user.role === 'ADMIN' && (
                  <div className="bg-[var(--iw-surface)]">
                    <button
                      type="button"
                      aria-expanded={showAdvancedTools}
                      onClick={() => setShowAdvancedTools((prev) => !prev)}
                      className="w-full px-5 sm:px-6 py-4 flex items-center justify-between gap-3 hover:bg-[var(--iw-surface-hover)] transition-colors text-left cursor-pointer"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <Wrench className="w-4.5 h-4.5 text-[var(--iw-primary)] shrink-0" />
                        <div className="min-w-0">
                          <div className="text-[14.5px] font-bold text-[var(--iw-text)]">
                            เครื่องมือขั้นสูง (สำหรับผู้ดูแลระบบ)
                          </div>
                          <div className="text-[12.5px] text-[var(--iw-text-muted)]">
                            นำเข้าข้อมูลสแกนตามสัญญา 6 ฟิลด์ด้วยชุดข้อมูล JSON (JSON Ingest จาก ScannerReader.exe)
                          </div>
                        </div>
                      </div>
                      <div className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--iw-primary-deep)] shrink-0">
                        <span>{showAdvancedTools ? 'ซ่อนเครื่องมือ' : 'เปิดใช้งาน'}</span>
                        {showAdvancedTools ? (
                          <ChevronUp className="w-4 h-4" />
                        ) : (
                          <ChevronDown className="w-4 h-4" />
                        )}
                      </div>
                    </button>

                    {showAdvancedTools && (
                      <form
                        onSubmit={handleIngestContractJson}
                        className="px-5 sm:px-6 pb-6 pt-2 space-y-4 border-t border-[var(--iw-border)] bg-[var(--iw-surface-subtle)]/40"
                      >
                        <div className="pt-2">
                          <h3 className="text-[15px] font-bold text-[var(--iw-text)]">
                            นำเข้าข้อมูลสแกนตามสัญญา 6 ฟิลด์ (JSON Ingest)
                          </h3>
                          <p className="text-[13px] text-[var(--iw-text-muted)] mt-0.5">
                            รองรับการส่งชุดข้อมูลจาก ScannerReader.exe พร้อมตรวจสอบโครงสร้างและคัดกรองรายการซ้ำอัตโนมัติ
                          </p>
                        </div>
                        <textarea
                          rows={7}
                          aria-label="ข้อมูล JSON 6 ฟิลด์ตามสัญญาโปรแกรมอ่านสแกน"
                          value={jsonPayloadText}
                          onChange={(e) => setJsonPayloadText(e.target.value)}
                          className="w-full p-3.5 text-[13px] font-mono border border-[var(--iw-border-strong)] rounded-xl bg-[var(--iw-surface)] text-[var(--iw-text)] focus:outline-none focus:border-[var(--iw-primary)] focus:ring-2 focus:ring-[var(--iw-primary)]/15"
                        />
                        <button type="submit" className="ent-btn-primary w-full sm:w-auto">
                          <Upload className="w-4 h-4" />
                          <span>นำเข้าข้อมูลสแกนและตรวจสอบรายการซ้ำ</span>
                        </button>
                      </form>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* =================================================================
                แท็บ 2: เครื่องสแกน (Clean Hospital Device Directory + Modal Add)
               ================================================================= */}
            {activeScannerTab === 'DEVICES' && (
              <div className="divide-y divide-[var(--iw-border)]">
                <div className="px-5 sm:px-6 py-4 bg-[var(--iw-surface)]">
                  <SectionHeader
                    title={
                      isAdminConfigScope
                        ? `ทะเบียนเครื่องสแกนลายนิ้วมือ (${devices.length} เครื่อง)`
                        : `สถานะเครื่องสแกนลายนิ้วมือ (${devices.length} เครื่อง)`
                    }
                    subtitle={
                      isAdminConfigScope
                        ? 'ตรวจสอบที่อยู่เครือข่าย สถานะการซิงก์ล่าสุด และเปิด-ปิดการใช้งานรายเครื่อง'
                        : 'ดูสถานะการทำงานและผลการดึงข้อมูลล่าสุดของแต่ละเครื่องสแกน (ตั้งค่า IP/พอร์ตจำกัดเฉพาะผู้ดูแลระบบ)'
                    }
                    actions={
                      isAdminConfigScope ? (
                        <button
                          type="button"
                          onClick={() => {
                            setScannerModalError(null);
                            setAddScannerModalOpen(true);
                          }}
                          className="ent-btn-primary"
                        >
                          <Plus className="w-4 h-4" />
                          <span>เพิ่มเครื่องสแกน</span>
                        </button>
                      ) : undefined
                    }
                  />
                </div>

                {loading && devices.length === 0 ? (
                  <div className="p-5">
                    <TableLoadingSkeleton rows={3} cols={5} />
                  </div>
                ) : (
                  <>
                    {/* Enterprise DeviceCard Grid */}
                    {devices.length === 0 ? (
                      <div className="p-10 text-center text-[14px] text-[var(--iw-text-secondary)]">
                        ยังไม่มีข้อมูลเครื่องสแกนที่ลงทะเบียนในระบบ
                      </div>
                    ) : (
                      <div
                        className="p-5 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4"
                        data-testid="scanner-device-card-grid"
                      >
                        {devices.map((d: any) => {
                          const isEnabled = Number(d.is_enabled) === 1;
                          const syncStatusUpper = String(d.last_sync_status || '').toUpperCase();
                          const networkStatus: 'online' | 'offline' | 'unknown' | 'disabled' = !isEnabled
                            ? 'disabled'
                            : syncStatusUpper === 'SUCCESS'
                              ? 'online'
                              : ['FAILED', 'ERROR', 'UNREACHABLE', 'TIMEOUT'].includes(syncStatusUpper)
                                ? 'offline'
                                : 'unknown';

                          return (
                            <DeviceCard
                              key={d.id}
                              onInspect={() => setSelectedDeviceDetail(d)}
                              device={{
                                id: d.id,
                                machineNo: d.machine_no,
                                deviceName: d.device_name,
                                locationName: d.location_name,
                                ipAddress: isAdminConfigScope ? d.ip_address : undefined,
                                devicePort: isAdminConfigScope ? d.device_port : undefined,
                                hideNetworkAddress: !isAdminConfigScope,
                                isEnabled,
                                networkStatus,
                                lastSyncAt: d.last_success_at
                                  ? formatThaiDateTime(d.last_success_at)
                                  : d.last_sync_status || null,
                                actions: isAdminConfigScope ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setActiveScannerTab('TIME_MANAGEMENT');
                                      }}
                                      className="ent-btn-secondary h-8 px-2.5 text-[12px]"
                                    >
                                      <Clock className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                                      <span>ตรวจเวลาเครื่อง</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setConfirmToggleScannerTarget(d);
                                      }}
                                      className="ent-btn-secondary h-8 px-2.5 text-[12px]"
                                    >
                                      {isEnabled ? 'ปิดใช้งาน' : 'เปิดใช้งาน'}
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSyncMachineNo(String(d.machine_no));
                                      setActiveScannerTab('SYNC');
                                    }}
                                    className="ent-btn-secondary h-8 px-2.5 text-[12px]"
                                  >
                                    <RefreshCw className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                                    <span>เลือกดึงเครื่องนี้</span>
                                  </button>
                                ),
                              }}
                            />
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* =================================================================
                แท็บ 3: รอบอัตโนมัติ (Automated Sync Schedules + 60-Min Interval Config)
               ================================================================= */}
            {isAdminConfigScope && activeScannerTab === 'SCHEDULES' && (
              <div className="divide-y divide-[var(--iw-border)]">
                {/* PHASE 4: Interval-Based Automatic Scanner Sync Configuration (Default 60 Minutes) */}
                <div className="px-5 sm:px-6 py-5 bg-[var(--iw-surface-subtle)] space-y-4">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[12px] font-bold uppercase tracking-wider text-[var(--iw-primary-deep)]">
                          ระบบซิงก์และประมวลผลอัตโนมัติ (Automatic Interval Sync)
                        </span>
                        <StatusBadge
                          tone={autoSyncEnabled ? 'success' : 'neutral'}
                          label={
                            autoSyncEnabled
                              ? `เปิดทำงานอัตโนมัติ (ทุก ${autoSyncIntervalMinutes} นาที)`
                              : 'ปิดการทำงานอัตโนมัติชั่วคราว'
                          }
                          compact
                        />
                      </div>
                      <h3 className="text-[15.5px] font-bold text-[var(--iw-text)]">
                        ดึงข้อมูลจากเครื่องสแกน จับคู่บุคลากร และคำนวณเวลาปฏิบัติงานอัตโนมัติ
                      </h3>
                      <p className="text-[13px] text-[var(--iw-text-muted)]">
                        ซิงก์สำเร็จล่าสุด:{' '}
                        <strong className="font-mono text-[var(--iw-text)]">
                          {schedulerStatus?.lastSuccessAt
                            ? formatThaiDateTime(schedulerStatus.lastSuccessAt)
                            : 'รอการทำงานรอบแรก'}
                        </strong>{' '}
                        · รอบซิงก์อัตโนมัติถัดไป:{' '}
                        <strong className="font-mono text-[var(--iw-primary-deep)]">
                          {autoSyncEnabled && schedulerStatus?.nextSyncAt
                            ? formatThaiDateTime(schedulerStatus.nextSyncAt)
                            : '—'}
                        </strong>
                      </p>
                    </div>

                    {user.role === 'ADMIN' && (
                      <div className="flex flex-wrap items-center gap-2.5">
                        <div className="inline-flex items-center p-1 bg-[var(--iw-surface)] border border-[var(--iw-border-strong)] rounded-lg">
                          {[30, 60, 120, 240].map((mins) => (
                            <button
                              key={mins}
                              type="button"
                              disabled={savingAutoSyncConfig}
                              onClick={() => handleUpdateAutoSyncConfig(true, mins)}
                              className={`px-3 py-1.5 rounded-md text-[12.5px] font-semibold font-mono transition-colors cursor-pointer ${
                                autoSyncEnabled && autoSyncIntervalMinutes === mins
                                  ? 'bg-[var(--iw-primary)] text-white'
                                  : 'text-[var(--iw-text)] hover:bg-[var(--iw-primary-soft)]'
                              }`}
                            >
                              ทุก {mins} นาที
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          disabled={savingAutoSyncConfig}
                          onClick={() =>
                            handleUpdateAutoSyncConfig(!autoSyncEnabled, autoSyncIntervalMinutes)
                          }
                          className="ent-btn-secondary h-9 px-3 text-[12.5px]"
                        >
                          {autoSyncEnabled ? 'ปิดซิงก์ตามช่วงเวลา' : 'เปิดซิงก์ตามช่วงเวลา'}
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="px-5 sm:px-6 py-4 bg-[var(--iw-surface)]">
                  <SectionHeader
                    title={`ตารางเวลาดึงข้อมูลประจำวัน (${schedules.length} รอบ/วัน)`}
                    subtitle="รอบเวลาคงที่เพิ่มเติมที่ทำงานควบคู่กับการซิงก์ตามช่วงเวลา (Interval Sync)"
                    actions={
                      user.role === 'ADMIN' ? (
                        <button
                          type="button"
                          onClick={() => {
                            setScheduleModalError(null);
                            setAddScheduleModalOpen(true);
                          }}
                          className="ent-btn-primary"
                        >
                          <Plus className="w-4 h-4" />
                          <span>เพิ่มรอบซิงก์อัตโนมัติ</span>
                        </button>
                      ) : undefined
                    }
                  />
                </div>

                <div className="overflow-x-auto">
                  <table className="his-table">
                    <thead>
                      <tr>
                        <th>เวลาทำงาน</th>
                        <th>ชื่อรอบการซิงก์</th>
                        <th className="text-right">สถานะ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {schedules.length === 0 ? (
                        <TableEmptyState
                          colSpan={3}
                          title="ยังไม่มีรอบเวลาดึงข้อมูลอัตโนมัติในระบบ"
                        />
                      ) : (
                        schedules.map((s: any) => {
                          const enabled = Number(s.is_enabled) === 1;
                          return (
                            <tr key={s.id}>
                              <td className="font-mono font-bold text-[var(--iw-primary-deep)] tabular-nums whitespace-nowrap">
                                {s.cron_time} น.
                              </td>
                              <td className="font-medium text-[var(--iw-text)]">{s.schedule_label}</td>
                              <td className="text-right">
                                {user.role === 'ADMIN' ? (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmToggleScheduleTarget(s)}
                                    className={`text-[12.5px] font-semibold px-3 py-1 rounded-md border whitespace-nowrap transition-colors cursor-pointer ${
                                      enabled
                                        ? 'text-[var(--iw-success-fg)] border-[var(--iw-success)]/25 bg-[var(--iw-success-soft)] hover:bg-[var(--iw-success)]/15'
                                        : 'text-[var(--iw-text-muted)] border-[var(--iw-border)] bg-[var(--iw-surface)] hover:bg-[var(--iw-surface-hover)]'
                                    }`}
                                  >
                                    {enabled ? 'เปิดใช้งาน' : 'ปิดชั่วคราว'}
                                  </button>
                                ) : (
                                  <StatusBadge
                                    tone={enabled ? 'success' : 'neutral'}
                                    label={enabled ? 'เปิดใช้งาน' : 'ปิดชั่วคราว'}
                                    compact
                                  />
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* =================================================================
                แท็บ 4: ประวัติการดึงข้อมูล (Sync History)
               ================================================================= */}
            {activeScannerTab === 'HISTORY' && (
              <div>
                <div className="px-5 py-4 border-b border-[var(--iw-border)] bg-[var(--iw-surface-subtle)]/60 flex flex-col xl:flex-row xl:items-center justify-between gap-3.5">
                  <SectionHeader
                    title="ประวัติการดึงข้อมูลจากเครื่องสแกน"
                    subtitle="กรองตามช่วงเวลา เครื่องสแกน หรือสถานะ แล้วคลิกแต่ละแถวเพื่อดูรายละเอียดเชิงลึก"
                  />

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex flex-wrap items-center p-1 bg-[var(--iw-surface)] border border-[var(--iw-border)] rounded-lg">
                      {(
                        [
                          { key: 'TODAY', label: 'วันนี้' },
                          { key: '7D', label: '7 วัน' },
                          { key: '30D', label: '30 วัน' },
                          { key: 'FISCAL_YEAR', label: `ปีงบ ${activeFyBe}` },
                          { key: 'CUSTOM', label: 'เลือกช่วงวันที่' },
                          { key: 'ALL', label: 'ทั้งหมด' },
                        ] as Array<{ key: SyncHistoryPeriod; label: string }>
                      ).map((p) => (
                        <button
                          key={p.key}
                          type="button"
                          onClick={() => {
                            setHistoryPeriod(p.key);
                            setHistoryPage(1);
                          }}
                          className={`px-2.5 py-1 rounded-md text-[12.5px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                            historyPeriod === p.key
                              ? 'bg-[var(--iw-primary)] text-white'
                              : 'text-[var(--iw-text-muted)] hover:text-[var(--iw-text)]'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>

                    {historyPeriod === 'CUSTOM' && (
                      <div className="flex items-center gap-1.5">
                        <input
                          type="date"
                          aria-label="ตั้งแต่วันที่ประวัติซิงก์"
                          value={historyDateFrom}
                          onChange={(e) => {
                            setHistoryDateFrom(e.target.value);
                            setHistoryPage(1);
                          }}
                          className="ent-input font-mono text-[13px]"
                        />
                        <span className="text-[12.5px] text-[var(--iw-text-muted)]">ถึง</span>
                        <input
                          type="date"
                          aria-label="ถึงวันที่ประวัติซิงก์"
                          value={historyDateTo}
                          onChange={(e) => {
                            setHistoryDateTo(e.target.value);
                            setHistoryPage(1);
                          }}
                          className="ent-input font-mono text-[13px]"
                        />
                      </div>
                    )}

                    <select
                      aria-label="กรองประวัติตามเครื่องสแกน"
                      value={historyMachineNo}
                      onChange={(e) => {
                        setHistoryMachineNo(e.target.value);
                        setHistoryPage(1);
                      }}
                      className="ent-input text-[13px]"
                    >
                      <option value="">ทุกเครื่องสแกน</option>
                      {devices.map((d: any) => (
                        <option key={d.id} value={String(d.machine_no)}>
                          เครื่อง #{d.machine_no} ({d.device_name})
                        </option>
                      ))}
                    </select>

                    <select
                      aria-label="กรองประวัติตามสถานะ"
                      value={historyStatus}
                      onChange={(e) => {
                        setHistoryStatus(e.target.value);
                        setHistoryPage(1);
                      }}
                      className="ent-input text-[13px]"
                    >
                      <option value="ALL">ทุกสถานะ</option>
                      <option value="SUCCESS">สำเร็จ (SUCCESS)</option>
                      <option value="PARTIAL_SUCCESS">สำเร็จบางส่วน (PARTIAL_SUCCESS)</option>
                      <option value="FAILED">ไม่สำเร็จ (FAILED)</option>
                    </select>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="his-table">
                    <thead>
                      <tr>
                        <th>รหัสรอบ · วันและเวลา</th>
                        <th>ช่องทาง · ช่วงเวลาที่เลือก</th>
                        <th>สถานะ</th>
                        <th className="text-right">อ่าน / ตรงช่วง</th>
                        <th className="text-right">บันทึกใหม่</th>
                        <th className="text-right">ข้ามซ้ำ / ไม่สำเร็จ</th>
                        <th>หมายเหตุ / ข้อผิดพลาด</th>
                        <th className="text-right">รายละเอียด</th>
                      </tr>
                    </thead>
                    <tbody>
                      {historyItems.length === 0 ? (
                        <TableEmptyState
                          colSpan={8}
                          title="ไม่พบประวัติการดึงข้อมูลจากเครื่องสแกนตามเงื่อนไขที่เลือก"
                        />
                      ) : (
                        historyItems.map((r: any) => (
                          <tr
                            key={r.id}
                            onClick={() => handleInspectSyncRun(r)}
                            className="cursor-pointer"
                          >
                            <td className="font-mono tabular-nums whitespace-nowrap">
                              <span className="font-semibold text-[var(--iw-primary-deep)]">#{r.id}</span> ·{' '}
                              {formatThaiDateTime(r.started_at)}
                            </td>
                            <td>
                              <div className="font-mono text-[13px] text-[var(--iw-text)] font-semibold">
                                {r.trigger_mode} · {formatSyncScopeLabel(r.sync_scope_mode)}
                                {r.import_year_month ? ` (${r.import_year_month})` : ''}
                              </div>
                              {r.filter_from_bkk && r.filter_to_bkk ? (
                                <div className="font-mono text-[12px] text-[var(--iw-primary)] mt-0.5 tabular-nums">
                                  {r.filter_from_bkk} – {r.filter_to_bkk}
                                </div>
                              ) : (
                                <div className="text-[12px] text-[var(--iw-text-muted)] mt-0.5">
                                  ไม่จำกัดช่วงเวลาย่อย
                                </div>
                              )}
                            </td>
                            <td className="whitespace-nowrap">
                              <StatusBadge
                                tone={
                                  r.status === 'SUCCESS'
                                    ? 'success'
                                    : r.status === 'PARTIAL_SUCCESS' || r.status === 'AWAITING_CONFIRMATION'
                                      ? 'warning'
                                      : 'danger'
                                }
                                label={
                                  r.status === 'SUCCESS'
                                    ? 'สำเร็จ'
                                    : r.status === 'PARTIAL_SUCCESS'
                                      ? 'สำเร็จบางส่วน'
                                      : r.status === 'AWAITING_CONFIRMATION'
                                        ? 'รอยืนยันจับคู่ย้อนหลัง'
                                        : 'ขัดข้อง'
                                }
                                compact
                              />
                            </td>
                            <td className="text-right font-mono tabular-nums whitespace-nowrap">
                              <span className="font-semibold text-[var(--iw-text)]">
                                {Number(r.total_events_read ?? 0).toLocaleString('th-TH')}
                              </span>
                              {Number(r.filtered_out_count || 0) > 0 && (
                                <div className="text-[11.5px] text-[var(--iw-primary)]">
                                  ตรงช่วง {Number(r.matched_in_range_count ?? r.total_events_read ?? 0).toLocaleString('th-TH')}
                                </div>
                              )}
                            </td>
                            <td className="text-right font-mono tabular-nums font-bold text-[var(--iw-success-fg)]">
                              {Number(r.new_scans_inserted ?? 0).toLocaleString('th-TH')}
                              {(Number(r.attendance_created_count || 0) > 0 ||
                                Number(r.attendance_updated_count || 0) > 0) && (
                                <div className="text-[11px] font-normal text-[var(--iw-primary-deep)]">
                                  เวร +
                                  {(Number(r.attendance_created_count || 0) +
                                    Number(r.attendance_updated_count || 0)).toLocaleString('th-TH')}
                                </div>
                              )}
                            </td>
                            <td className="text-right font-mono tabular-nums text-[var(--iw-text-muted)] whitespace-nowrap">
                              <span>{Number(r.duplicate_scans_skipped ?? 0).toLocaleString('th-TH')}</span>
                              {Number(r.failed_events_count || 0) > 0 && (
                                <span className="text-[var(--iw-danger-fg)] font-semibold">
                                  {' '}
                                  / {Number(r.failed_events_count).toLocaleString('th-TH')}
                                </span>
                              )}
                            </td>
                            <td className="text-[var(--iw-text-muted)] text-[13px]">
                              {r.error_code
                                ? `${r.error_code}: ${r.error_message}`
                                : r.error_message || 'ทำงานปกติ'}
                            </td>
                            <td className="text-right">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleInspectSyncRun(r);
                                }}
                                className="ent-btn-secondary h-8 px-3 text-[12.5px] whitespace-nowrap"
                              >
                                <Eye className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                                <span>รายละเอียด</span>
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                <TablePaginationBar
                  totalItems={historyTotal}
                  currentPage={historyPage}
                  pageSize={historyPageSize}
                  onPageChange={setHistoryPage}
                  onPageSizeChange={setHistoryPageSize}
                />
              </div>
            )}

            {/* =================================================================
                แท็บ: ตรวจสอบและปรับเวลาเครื่องสแกน (HOTFIX #24: ScannerTimeCli.exe)
               ================================================================= */}
            {isAdminConfigScope && activeScannerTab === 'TIME_MANAGEMENT' && (
              <ScannerTimeManagementPanel
                userRole={user.role}
                externalSyncBusy={syncingHardware}
              />
            )}
          </div>
        </div>
      ) : (
        /* =================================================================
            โหมด 'rawScans': ข้อมูลสแกนลายนิ้วมือต้นฉบับ (Immutable Raw Scans)
           ================================================================= */
        <div className="space-y-5">
          <div className="his-surface p-4 sm:p-5 space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3">
              <div className="relative lg:col-span-4">
                <Search
                  className="w-4 h-4 text-[var(--iw-text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  aria-label="ค้นหาข้อมูลสแกนต้นฉบับ"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="ค้นหารหัสสแกน, รหัสบุคลากร หรือชื่อ..."
                  className="ent-input ent-input-with-icon pr-9 w-full"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearch('');
                      setPage(1);
                    }}
                    aria-label="ล้างคำค้นหาข้อมูลสแกนต้นฉบับ"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded text-[var(--iw-text-muted)] hover:text-[var(--iw-text)] hover:bg-[var(--iw-surface-hover)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              <div className="lg:col-span-2">
                <input
                  type="date"
                  aria-label="ตั้งแต่วันที่สแกน"
                  value={scanDateFrom}
                  onChange={(e) => {
                    setScanDateFrom(e.target.value);
                    setPage(1);
                  }}
                  className="ent-input w-full font-mono text-[13.5px]"
                  title="ตั้งแต่วันที่สแกน"
                />
              </div>

              <div className="lg:col-span-2">
                <input
                  type="date"
                  aria-label="ถึงวันที่สแกน"
                  value={scanDateTo}
                  onChange={(e) => {
                    setScanDateTo(e.target.value);
                    setPage(1);
                  }}
                  className="ent-input w-full font-mono text-[13.5px]"
                  title="ถึงวันที่สแกน"
                />
              </div>

              <div className="lg:col-span-2">
                <SearchableComboBox
                  ariaLabel="กรองตามหมายเลขเครื่องสแกน"
                  value={machineFilter}
                  onChange={(val) => {
                    setMachineFilter(val);
                    setPage(1);
                  }}
                  placeholder="ทุกเครื่องสแกน"
                  searchPlaceholder="พิมพ์ค้นหาเครื่องสแกน..."
                  options={[
                    { value: '', label: 'ทุกเครื่องสแกน' },
                    ...devices.map((d: any) => ({
                      value: String(d.machine_no),
                      label: `เครื่อง #${d.machine_no} (${d.device_name})`,
                      subLabel: d.location_name,
                      badge: `#${d.machine_no}`,
                    })),
                  ]}
                />
              </div>

              <div className="lg:col-span-2">
                <SearchableComboBox
                  ariaLabel="กรองตามสถานะการเชื่อมโยงบุคลากร"
                  value={mappingState}
                  onChange={(val) => {
                    setMappingState(val);
                    setPage(1);
                  }}
                  placeholder="ทุกสถานะการเชื่อมโยง"
                  searchPlaceholder="พิมพ์ค้นหาสถานะ..."
                  options={[
                    { value: '', label: 'ทุกสถานะการเชื่อมโยง' },
                    { value: 'MATCHED', label: 'เชื่อมโยงบุคลากรสำเร็จ' },
                    { value: 'UNMATCHED', label: 'ยังไม่พบรหัสสแกนในทะเบียน' },
                    { value: 'CONFLICT', label: 'รหัสสแกนซ้ำซ้อน' },
                  ]}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[var(--iw-border)]">
              <label className="inline-flex items-center gap-2.5 text-[13.5px] text-[var(--iw-text)] cursor-pointer select-none font-medium">
                <input
                  type="checkbox"
                  checked={onlyMultiScan}
                  onChange={(e) => {
                    setOnlyMultiScan(e.target.checked);
                    setPage(1);
                  }}
                  className="w-4 h-4 rounded-xs border-[var(--iw-border-strong)] accent-[var(--iw-primary)]"
                />
                <span>แสดงเฉพาะผู้ที่สแกนมากกว่า 1 ครั้งในวันเดียวกัน</span>
              </label>

              <div className="flex items-center gap-3 text-[13px] text-[var(--iw-text-muted)]">
                <span className="tabular-nums">
                  พบ <strong className="text-[var(--iw-text)] font-mono">{rawTotalCount.toLocaleString('th-TH')}</strong> รายการ
                </span>
                {hasActiveRawScanFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearch('');
                      setMachineFilter('');
                      setMappingState('');
                      setScanDateFrom('');
                      setScanDateTo('');
                      setOnlyMultiScan(false);
                      setPage(1);
                    }}
                    className="inline-flex items-center gap-1 text-[var(--iw-primary)] hover:text-[var(--iw-primary-deep)] font-semibold cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>ล้างตัวกรอง</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {(() => {
            const chips: FilterChipItem[] = [];
            if (search.trim()) {
              chips.push({
                id: 'search',
                label: 'คำค้นหา',
                value: search.trim(),
                onRemove: () => {
                  setSearch('');
                  setPage(1);
                },
              });
            }
            if (scanDateFrom || scanDateTo) {
              chips.push({
                id: 'dates',
                label: 'ช่วงวันที่สแกน',
                value: `${scanDateFrom || '...'} ถึง ${scanDateTo || '...'}`,
                onRemove: () => {
                  setScanDateFrom('');
                  setScanDateTo('');
                  setPage(1);
                },
              });
            }
            if (machineFilter) {
              chips.push({
                id: 'machine',
                label: 'เครื่องสแกน',
                value: `#${machineFilter}`,
                onRemove: () => {
                  setMachineFilter('');
                  setPage(1);
                },
              });
            }
            if (mappingState) {
              chips.push({
                id: 'mapping',
                label: 'สถานะเชื่อมโยง',
                value: mappingState,
                onRemove: () => {
                  setMappingState('');
                  setPage(1);
                },
              });
            }
            if (onlyMultiScan) {
              chips.push({
                id: 'multi',
                label: 'เงื่อนไข',
                value: 'สแกนซ้ำ > 1 ครั้ง/วัน',
                onRemove: () => {
                  setOnlyMultiScan(false);
                  setPage(1);
                },
              });
            }
            return (
              <ActiveFilterChips
                chips={chips}
                resultCount={rawTotalCount}
                resultLabel="รายการ"
                onClearAll={() => {
                  setSearch('');
                  setMachineFilter('');
                  setMappingState('');
                  setScanDateFrom('');
                  setScanDateTo('');
                  setOnlyMultiScan(false);
                  setPage(1);
                }}
              />
            );
          })()}

          <div className="ent-table-wrapper">
            {/* Mobile View */}
            <div className="md:hidden divide-y divide-[var(--iw-border)]">
              {loading ? (
                <div className="p-4">
                  <TableLoadingSkeleton rows={4} cols={2} />
                </div>
              ) : visibleScans.length === 0 ? (
                <div className="py-10 px-4 text-center text-[14px] text-[var(--iw-text-muted)]">
                  ไม่พบข้อมูลสแกนต้นฉบับตามตัวกรองที่เลือก
                </div>
              ) : (
                visibleScans.map((rs) => (
                  <div
                    key={rs.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedScanModal(rs)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedScanModal(rs);
                      }
                    }}
                    className="p-4 space-y-2.5 bg-[var(--iw-surface)] cursor-pointer transition-colors hover:bg-[var(--iw-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--iw-primary)]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-mono text-[12.5px] font-semibold text-[var(--iw-text-muted)] tabular-nums">
                          ลำดับสแกน #{rs.id} · เครื่อง #{rs.machine_no}
                        </div>
                        <div className="font-bold text-[15px] text-[var(--iw-text)] tabular-nums mt-0.5">
                          {formatThaiDateTime(rs.canonical_bkk_time)}
                        </div>
                      </div>
                      <span className="font-mono text-[13.5px] font-bold text-[var(--iw-primary-deep)] tabular-nums shrink-0">
                        {rs.enroll_number}
                      </span>
                    </div>

                    <div className="space-y-1 text-[13px]">
                      <div className="text-[var(--iw-text)]">
                        {rs.matched_person_id ? (
                          <span className="font-semibold text-[var(--iw-success-fg)]">
                            {rs.full_name} ({rs.matched_person_id})
                          </span>
                        ) : (
                          <span className="font-semibold text-[var(--iw-danger-fg)]">
                            ยังไม่พบผู้ถือรหัสนี้ ({rs.mapping_state})
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[var(--iw-text-muted)]">
                          {rs.in_out_mode === 0 ? 'สแกนเข้างาน (0)' : 'สแกนออกงาน (1)'}
                        </span>
                        {renderUsageStatus(rs)}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedScanModal(rs);
                      }}
                      className="ent-btn-secondary w-full h-9 text-[13px]"
                    >
                      <PanelRightOpen className="w-4 h-4 text-[var(--iw-primary)]" />
                      <span>เปิดดูข้อมูล JSON 6 ฟิลด์ต้นฉบับ</span>
                    </button>
                  </div>
                ))
              )}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              {loading ? (
                <div className="p-5">
                  <TableLoadingSkeleton rows={6} cols={7} />
                </div>
              ) : (
                <table className="his-table">
                  <thead>
                    <tr>
                      <SortableHeader
                        label="#"
                        sortKey="id"
                        activeSortKey={sortKey}
                        sortDir={sortDir}
                        onSort={handleSort}
                      />
                      <SortableHeader
                        label="เวลาสแกน"
                        sortKey="canonical_bkk_time"
                        activeSortKey={sortKey}
                        sortDir={sortDir}
                        onSort={handleSort}
                      />
                      <SortableHeader
                        label="เครื่อง"
                        sortKey="machine_no"
                        activeSortKey={sortKey}
                        sortDir={sortDir}
                        onSort={handleSort}
                      />
                      <SortableHeader
                        label="enrollNumber"
                        sortKey="enroll_number"
                        activeSortKey={sortKey}
                        sortDir={sortDir}
                        onSort={handleSort}
                      />
                      <th>โหมด</th>
                      <th>บุคลากร / สถานะ</th>
                      <th className="text-right">ต้นฉบับ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleScans.length === 0 ? (
                      <TableEmptyState
                        colSpan={7}
                        title="ไม่พบข้อมูลสแกนต้นฉบับตามตัวกรองที่เลือก"
                      />
                    ) : (
                      visibleScans.map((rs) => (
                        <tr key={rs.id}>
                          <td className="font-mono tabular-nums font-semibold text-[var(--iw-text-muted)]">
                            #{rs.id}
                          </td>
                          <td>
                            <div className="font-semibold text-[var(--iw-text)] tabular-nums">
                              {formatThaiDateTime(rs.canonical_bkk_time)}
                            </div>
                            <div className="text-[11.5px] font-mono text-[var(--iw-text-muted)] tabular-nums">
                              {rs.canonical_bkk_time}
                            </div>
                          </td>
                          <td className="font-mono tabular-nums font-semibold text-[var(--iw-text)] whitespace-nowrap">
                            #{rs.machine_no}
                          </td>
                          <td className="font-mono tabular-nums font-semibold text-[var(--iw-primary-deep)]">
                            {rs.enroll_number}
                          </td>
                          <td>
                            <div className="font-medium text-[var(--iw-text)]">
                              {rs.in_out_mode === 0 ? 'เข้า (0)' : 'ออก (1)'}
                            </div>
                            <div className="text-[11.5px] font-mono text-[var(--iw-text-muted)]">
                              v={rs.verify_mode} · w={rs.work_code}
                            </div>
                          </td>
                          <td>
                            {rs.matched_person_id ? (
                              <div className="space-y-0.5">
                                <div className="font-semibold text-[var(--iw-text)]">
                                  {rs.full_name}{' '}
                                  <span className="text-[11.5px] font-mono font-normal text-[var(--iw-text-muted)]">
                                    ({rs.matched_person_id})
                                  </span>
                                </div>
                                <div>{renderUsageStatus(rs)}</div>
                              </div>
                            ) : (
                              renderUsageStatus(rs)
                            )}
                          </td>
                          <td className="text-right">
                            <div className="inline-flex items-center justify-end gap-1">
                              <QuickPreviewPopover
                                title={`Raw Scan #${rs.id}`}
                                items={[
                                  { label: 'เวลาสแกน (BKK)', value: formatThaiDateTime(rs.canonical_bkk_time) },
                                  { label: 'เครื่องสแกน', value: `#${rs.machine_no}` },
                                  { label: 'Enroll / FINGLE', value: rs.enroll_number },
                                  { label: 'โหมดเข้า/ออก', value: rs.in_out_mode === 0 ? 'เข้า (0)' : 'ออก (1)' },
                                  { label: 'บุคลากร', value: rs.matched_person_id ? `${rs.full_name} (${rs.matched_person_id})` : 'ยังไม่เชื่อมโยง' },
                                  { label: 'สถานะ', value: rs.mapping_state },
                                ]}
                                openFullDetailLabel="ดู JSON 6 ฟิลด์เต็ม"
                                onOpenFullDetail={() => setSelectedScanModal(rs)}
                              />
                              <IconActionButton
                                icon={<PanelRightOpen className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />}
                                label="ดูข้อมูล JSON 6 ฟิลด์ต้นฉบับ"
                                onClick={() => setSelectedScanModal(rs)}
                              />
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              )}
            </div>

            {pageSize === 'ALL' && pagedScans.length > visibleScans.length && (
              <div className="px-4 py-3 border-t border-[var(--iw-border)] bg-[var(--iw-surface-subtle)] flex flex-wrap items-center justify-between gap-2 text-[13px]">
                <span className="text-[var(--iw-text-secondary)]">
                  กำลังแสดง {visibleScans.length.toLocaleString('th-TH')} จากทั้งหมด{' '}
                  {pagedScans.length.toLocaleString('th-TH')} รายการ (โหมดทั้งหมด)
                </span>
                <button
                  type="button"
                  onClick={() => setRawDisplayLimit((prev) => prev + 100)}
                  className="ent-btn-secondary h-8 px-3 text-[12.5px]"
                >
                  โหลดเพิ่มอีก 100 รายการ
                </button>
              </div>
            )}

            <TablePaginationBar
              totalItems={rawTotalCount}
              currentPage={page}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={(next) => {
                setPageSize(next);
                setPage(1);
              }}
            />
          </div>
        </div>
      )}

      {/* Raw Scan 6-Field Contract Inspector Modal */}
      <CenteredModal
        open={Boolean(selectedScanModal)}
        onClose={() => setSelectedScanModal(null)}
        size="lg"
        testId="raw-scan-inspector-modal"
        kickerText="ข้อมูลสแกนต้นฉบับจากเครื่องสแกน (ห้ามแก้ไขหรือลบ)"
        title={
          selectedScanModal
            ? `รายการสแกน #${selectedScanModal.id} · เครื่อง #${selectedScanModal.machine_no}`
            : ''
        }
        subtitle={
          selectedScanModal
            ? `เวลาสแกน: ${formatThaiDateTime(selectedScanModal.canonical_bkk_time)}`
            : ''
        }
      >
        {selectedScanModal && (
          <div className="space-y-5">
            <div className="his-surface divide-y divide-[var(--iw-border)]">
              <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <div className="text-[12.5px] text-[var(--iw-text-muted)]">รหัสลายนิ้วมือ (enrollNumber)</div>
                  <div className="font-mono font-bold text-[16px] text-[var(--iw-primary-deep)] mt-0.5 tabular-nums">
                    {selectedScanModal.enroll_number}
                  </div>
                </div>
                <div>
                  <div className="text-[12.5px] text-[var(--iw-text-muted)]">เวลาสแกนมาตรฐาน (Asia/Bangkok)</div>
                  <div className="font-mono font-semibold text-[15px] text-[var(--iw-text)] mt-0.5 tabular-nums">
                    {selectedScanModal.canonical_bkk_time}
                  </div>
                </div>
              </div>
              <div className="p-4">
                <div className="text-[12.5px] text-[var(--iw-text-muted)]">บุคลากรที่เชื่อมโยง</div>
                <div className="font-semibold text-[var(--iw-text)] mt-0.5">
                  {selectedScanModal.matched_person_id
                    ? `${selectedScanModal.full_name} (${selectedScanModal.matched_person_id})`
                    : `ยังไม่เชื่อมโยงบุคลากร (${selectedScanModal.mapping_state})`}
                </div>
              </div>
              <div className="p-4">
                <div className="text-[12.5px] text-[var(--iw-text-muted)]">สถานะการใช้จับคู่เวร</div>
                <div className="mt-1">{renderUsageStatus(selectedScanModal)}</div>
              </div>
              <div className="p-4">
                <div className="text-[12.5px] text-[var(--iw-text-muted)]">
                  รหัสป้องกันข้อมูลซ้ำ (SHA-256 Event Key)
                </div>
                <div className="font-mono text-[12px] text-[var(--iw-text-muted)] break-all mt-0.5">
                  {selectedScanModal.unique_event_key}
                </div>
              </div>
            </div>

            <div>
              <div className="text-[14px] font-bold text-[var(--iw-text)] mb-2">
                ข้อมูล JSON 6 ฟิลด์ตามสัญญาจากโปรแกรม ScannerReader.exe
              </div>
              <pre className="p-4 bg-slate-950 text-slate-100 border border-[var(--iw-border)] rounded-xl font-mono text-[12.5px] overflow-x-auto leading-relaxed">
                {selectedScanModal.raw_payload_json}
              </pre>
            </div>
          </div>
        )}
      </CenteredModal>

      {/* Modal แสดงรายละเอียดเครื่องสแกน */}
      <CenteredModal
        open={Boolean(selectedDeviceDetail)}
        onClose={() => setSelectedDeviceDetail(null)}
        size="md"
        testId="scanner-device-detail-modal"
        kickerText="ข้อมูลเครื่องสแกนลายนิ้วมือ"
        title={
          selectedDeviceDetail
            ? `เครื่อง #${selectedDeviceDetail.machine_no} · ${selectedDeviceDetail.device_name}`
            : ''
        }
        subtitle={selectedDeviceDetail?.location_name || 'ไม่ระบุสถานที่ติดตั้ง'}
      >
        {selectedDeviceDetail && (
          <dl className="his-surface divide-y divide-[var(--iw-border)] text-[13.5px]">
            {isAdminConfigScope && (
              <div className="p-3.5 flex justify-between gap-4">
                <dt className="text-[var(--iw-text-muted)]">IP / Port</dt>
                <dd className="font-mono font-semibold text-[var(--iw-text)] tabular-nums">
                  {selectedDeviceDetail.ip_address}:{selectedDeviceDetail.device_port || 4370}
                </dd>
              </div>
            )}
            <div className="p-3.5 flex justify-between gap-4">
              <dt className="text-[var(--iw-text-muted)]">สถานะการเปิดใช้งาน</dt>
              <dd>
                <StatusBadge
                  compact
                  tone={Number(selectedDeviceDetail.is_enabled) === 1 ? 'success' : 'neutral'}
                  label={Number(selectedDeviceDetail.is_enabled) === 1 ? 'เปิดใช้งาน' : 'ปิดใช้งาน'}
                />
              </dd>
            </div>
            <div className="p-3.5 flex justify-between gap-4">
              <dt className="text-[var(--iw-text-muted)]">สถานะซิงก์ล่าสุด</dt>
              <dd className="font-mono font-semibold text-[var(--iw-text)]">
                {selectedDeviceDetail.last_sync_status || 'ยังไม่เคยซิงก์'}
              </dd>
            </div>
            <div className="p-3.5 flex justify-between gap-4">
              <dt className="text-[var(--iw-text-muted)]">ซิงก์สำเร็จล่าสุด</dt>
              <dd className="font-mono text-[var(--iw-text-secondary)] tabular-nums">
                {selectedDeviceDetail.last_success_at
                  ? formatThaiDateTime(selectedDeviceDetail.last_success_at)
                  : '—'}
              </dd>
            </div>
          </dl>
        )}
      </CenteredModal>

      {/* Modal แสดงรายละเอียดของรอบการดึงข้อมูลจากเครื่องสแกน */}
      <SharedModal
        open={Boolean(selectedSyncRunDetail)}
        onClose={() => setSelectedSyncRunDetail(null)}
        kickerText="รายละเอียดรอบการดึงข้อมูลจากเครื่องสแกน"
        title={
          selectedSyncRunDetail
            ? `รอบการดึงข้อมูล #${selectedSyncRunDetail.id}`
            : 'รายละเอียดรอบการดึงข้อมูล'
        }
        maxWidthClass="max-w-lg"
      >
        {selectedSyncRunDetail && (
          <div className="his-surface divide-y divide-[var(--iw-border)] text-[13.5px]">
            <div className="p-4 space-y-2">
              <div className="flex justify-between gap-3">
                <span className="text-[var(--iw-text-muted)]">วันและเวลาที่เริ่ม:</span>
                <span className="font-mono font-bold text-[var(--iw-text)] tabular-nums">
                  {formatThaiDateTime(selectedSyncRunDetail.started_at)}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[var(--iw-text-muted)]">ช่องทางการสั่งซิงก์:</span>
                <span className="font-mono text-[var(--iw-text)]">{selectedSyncRunDetail.trigger_mode}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[var(--iw-text-muted)]">โหมดการดึงข้อมูล:</span>
                <span className="font-semibold text-[var(--iw-primary-deep)]">
                  {formatSyncScopeLabel(selectedSyncRunDetail.sync_scope_mode)}
                  {selectedSyncRunDetail.import_year_month
                    ? ` · ${formatThaiYearMonth(selectedSyncRunDetail.import_year_month)}`
                    : ''}
                </span>
              </div>
              {selectedSyncRunDetail.filter_from_bkk && selectedSyncRunDetail.filter_to_bkk && (
                <div className="flex justify-between gap-3">
                  <span className="text-[var(--iw-text-muted)]">ช่วงเวลาที่เลือก (Asia/Bangkok):</span>
                  <span className="font-mono font-semibold text-[var(--iw-text)] text-right tabular-nums">
                    {selectedSyncRunDetail.filter_from_bkk} ถึง{' '}
                    {selectedSyncRunDetail.filter_to_bkk}
                  </span>
                </div>
              )}
              <div className="flex justify-between gap-3">
                <span className="text-[var(--iw-text-muted)]">กลไกการคัดกรอง:</span>
                <span className="text-[var(--iw-text)] text-right text-[13px]">
                  {formatFilterStrategyLabel(selectedSyncRunDetail.filter_strategy)}
                </span>
              </div>
              <div className="flex justify-between items-center gap-3">
                <span className="text-[var(--iw-text-muted)]">สถานะ:</span>
                <StatusBadge
                  tone={
                    selectedSyncRunDetail.status === 'SUCCESS'
                      ? 'success'
                      : selectedSyncRunDetail.status === 'PARTIAL_SUCCESS' ||
                          selectedSyncRunDetail.status === 'AWAITING_CONFIRMATION'
                        ? 'warning'
                        : 'danger'
                  }
                  label={
                    selectedSyncRunDetail.status === 'SUCCESS'
                      ? 'สำเร็จ (SUCCESS)'
                      : selectedSyncRunDetail.status === 'PARTIAL_SUCCESS'
                        ? 'สำเร็จบางส่วน (PARTIAL_SUCCESS)'
                        : selectedSyncRunDetail.status === 'AWAITING_CONFIRMATION'
                          ? 'รอยืนยันจับคู่ย้อนหลัง (AWAITING_CONFIRMATION)'
                          : 'ขัดข้อง (FAILED)'
                  }
                  compact
                />
              </div>
            </div>

            <div className="p-4 space-y-1.5">
              <div className="flex justify-between">
                <span className="text-[var(--iw-text-muted)]">จำนวนข้อมูลที่อ่านจากเครื่องทั้งหมด:</span>
                <span className="font-mono font-bold text-[var(--iw-text)] tabular-nums">
                  {Number(selectedSyncRunDetail.total_events_read || 0).toLocaleString('th-TH')} รายการ
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--iw-text-muted)]">รายการที่ตรงช่วงเวลาที่เลือก:</span>
                <span className="font-mono font-bold text-[var(--iw-primary-deep)] tabular-nums">
                  {Number(
                    selectedSyncRunDetail.matched_in_range_count ??
                      selectedSyncRunDetail.total_events_read ??
                      0
                  ).toLocaleString('th-TH')}{' '}
                  รายการ
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--iw-text-muted)]">รายการนอกช่วงที่กรองออก (ไม่บันทึก):</span>
                <span className="font-mono text-[var(--iw-text-muted)] tabular-nums">
                  {Number(selectedSyncRunDetail.filtered_out_count ?? 0).toLocaleString('th-TH')} รายการ
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--iw-text-muted)]">บันทึกสแกนใหม่สำเร็จ:</span>
                <span className="font-mono font-bold text-[var(--iw-success-fg)] tabular-nums">
                  {Number(selectedSyncRunDetail.new_scans_inserted || 0).toLocaleString('th-TH')} รายการ
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--iw-text-muted)]">ข้ามรายการซ้ำ:</span>
                <span className="font-mono text-[var(--iw-text-muted)] tabular-nums">
                  {Number(selectedSyncRunDetail.duplicate_scans_skipped || 0).toLocaleString('th-TH')} รายการ
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--iw-text-muted)]">จับคู่บุคลากรสำเร็จ / ซ้ำซ้อน:</span>
                <span className="font-mono text-[var(--iw-text)] tabular-nums">
                  {Number(selectedSyncRunDetail.matched_scans_count ?? 0).toLocaleString('th-TH')} /{' '}
                  {Number(selectedSyncRunDetail.conflict_scans_count ?? 0).toLocaleString('th-TH')} รายการ
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--iw-text-muted)]">อัปเดตตารางเวร (สร้างใหม่ / อัปเดต):</span>
                <span className="font-mono text-[var(--iw-primary-deep)] tabular-nums">
                  {Number(selectedSyncRunDetail.attendance_created_count ?? 0).toLocaleString('th-TH')} /{' '}
                  {Number(selectedSyncRunDetail.attendance_updated_count ?? 0).toLocaleString('th-TH')} รายการ
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--iw-text-muted)]">นำเข้าไม่สำเร็จ / ข้อมูลผิดรูปแบบ:</span>
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    Number(selectedSyncRunDetail.failed_events_count || 0) > 0
                      ? 'text-[var(--iw-danger-fg)]'
                      : 'text-[var(--iw-text-muted)]'
                  }`}
                >
                  {Number(selectedSyncRunDetail.failed_events_count ?? 0).toLocaleString('th-TH')} รายการ
                </span>
              </div>
            </div>

            {selectedSyncRunDetail.machine_results_json && (() => {
              try {
                const parsed = JSON.parse(selectedSyncRunDetail.machine_results_json);
                if (!Array.isArray(parsed) || parsed.length === 0) return null;
                return (
                  <div className="p-4 space-y-2">
                    <div className="text-[var(--iw-text-muted)] font-semibold">สถานะรายเครื่องสแกน:</div>
                    <div className="space-y-1.5">
                      {parsed.map((mr: any, idx: number) => (
                        <div
                          key={`${mr.machineNo}-${idx}`}
                          className="flex items-center justify-between gap-2 text-[12.5px] bg-[var(--iw-surface-2)] px-3 py-1.5 rounded-lg"
                        >
                          <span className="font-mono font-semibold text-[var(--iw-text)]">
                            เครื่อง #{mr.machineNo}
                          </span>
                          <span
                            className={
                              String(mr.status || '').toUpperCase() === 'OK'
                                ? 'text-[var(--iw-success-fg)] font-semibold'
                                : 'text-[var(--iw-danger-fg)] font-semibold'
                            }
                          >
                            {mr.status}
                            {typeof mr.eventsRead === 'number'
                              ? ` (${mr.eventsRead.toLocaleString('th-TH')} รายการ)`
                              : ''}
                            {mr.message ? ` — ${mr.message}` : ''}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              } catch {
                return null;
              }
            })()}

            <div className="p-4">
              <div className="text-[var(--iw-text-muted)] mb-1">หมายเหตุ / ข้อผิดพลาด:</div>
              <div className="font-mono text-[13px] text-[var(--iw-text)]">
                {selectedSyncRunDetail.error_code
                  ? `${selectedSyncRunDetail.error_code}: ${selectedSyncRunDetail.error_message}`
                  : selectedSyncRunDetail.error_message || 'ดึงข้อมูลและประมวลผลตามปกติ'}
              </div>
            </div>
          </div>
        )}
      </SharedModal>

      {/* Regular ConfirmDialog สำหรับโหมด TODAY เท่านั้น (ไม่ต้องใส่รหัสผ่าน) */}
      {!requiresReauth && (
        <ConfirmDialog
          open={confirmSyncOpen}
          title="ยืนยันการดึงข้อมูลวันนี้จากเครื่องสแกนลายนิ้วมือ"
          description={`${syncScopeDescription} — ระบบจะเชื่อมต่อโปรแกรมอ่านเครื่องสแกนเดิม คัดกรองเฉพาะรายการวันนี้ (Asia/Bangkok) ตรวจสอบรายการซ้ำ จับคู่บุคลากร (รวม RAW เดิมที่ค้าง) และคำนวณเวลาปฏิบัติงานให้อัตโนมัติ`}
          confirmLabel="เริ่มดึงข้อมูลวันนี้"
          loading={syncingHardware}
          onConfirm={handleConfirmTriggerHardwareSync}
          onCancel={handleCloseSyncConfirm}
        />
      )}

      {/* Password Reauthentication Modal สำหรับ DATE_RANGE และ ALL_RECORDS (ทั้งดึงเครื่องและประมวลผล RAW เดิม) */}
      {requiresReauth && (
        <SharedModal
          open={confirmSyncOpen}
          onClose={handleCloseSyncConfirm}
          kickerText={
            reauthActionMode === 'EXISTING_RAW_REPROCESS'
              ? 'ยืนยันการประมวลผลข้อมูลเดิมในฐานข้อมูล (ไม่เรียกเครื่องสแกน)'
              : 'ยืนยันสิทธิ์และยืนยันตัวตนด้วยรหัสผ่าน'
          }
          title={
            reauthActionMode === 'EXISTING_RAW_REPROCESS'
              ? syncMode === 'ALL_RECORDS'
                ? 'ยืนยันประมวลผล RAW เดิมทั้งหมดในฐานข้อมูล (Admin เท่านั้น)'
                : 'ยืนยันประมวลผล RAW เดิมตามช่วงวันที่ (ไม่ดึงเครื่องสแกน)'
              : syncMode === 'ALL_RECORDS'
                ? 'ยืนยันการดึงข้อมูลทั้งหมดจากเครื่องสแกน (Admin เท่านั้น)'
                : 'ยืนยันการดึงข้อมูลตามช่วงวันที่'
          }
          maxWidthClass="max-w-xl"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleConfirmTriggerHardwareSync();
            }}
            className="space-y-4"
          >
            <div className="p-3.5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] text-[13.5px] space-y-1.5">
              <div className="font-bold text-[var(--iw-primary-deep)]">ขอบเขตการดำเนินการ</div>
              <p className="text-[var(--iw-text)] leading-relaxed">{syncScopeDescription}</p>
              {reauthActionMode === 'EXISTING_RAW_REPROCESS' && (
                <div className="pt-1.5 text-[12.5px] font-semibold text-[var(--iw-success-fg)]">
                  โหมดประมวลผลจากฐานข้อมูลเท่านั้น — ระบบจะไม่เชื่อมต่อหรือเรียกโปรแกรมเครื่องสแกน (ScannerSyncCli.exe)
                </div>
              )}
            </div>

            {reauthActionMode === 'EXISTING_RAW_REPROCESS' && existingRawPreview && (
              <div className="p-3.5 rounded-xl bg-[var(--iw-primary-soft)]/60 border border-[var(--iw-primary)]/30 text-[13px] space-y-2">
                <div className="font-bold text-[var(--iw-primary-deep)]">
                  สรุปผลสำรวจข้อมูล RAW เดิมในช่วงที่เลือก (Read-Only Preview)
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[12.5px]">
                  <div className="p-2 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                    <div className="text-[var(--iw-text-muted)]">RAW ในช่วง</div>
                    <div className="font-mono font-bold text-[15px] text-[var(--iw-text)] tabular-nums">
                      {Number(existingRawPreview.totalRawInScope ?? 0).toLocaleString('th-TH')}
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                    <div className="text-[var(--iw-text-muted)]">จับคู่ปกติได้</div>
                    <div className="font-mono font-bold text-[15px] text-[var(--iw-success-fg)] tabular-nums">
                      {Number(existingRawPreview.normalEligibleCount ?? 0).toLocaleString('th-TH')}
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                    <div className="text-[var(--iw-text-muted)]">เข้าข่ายย้อนหลัง</div>
                    <div className="font-mono font-bold text-[15px] text-[var(--iw-warning-fg)] tabular-nums">
                      {Number(existingRawPreview.historicalEligibleCount ?? 0).toLocaleString('th-TH')}
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                    <div className="text-[var(--iw-text-muted)]">เวรที่ HR อนุมัติแล้ว</div>
                    <div className="font-mono font-bold text-[15px] text-[var(--iw-primary-deep)] tabular-nums">
                      {Number(existingRawPreview.protectedAttendanceCount ?? 0).toLocaleString('th-TH')}
                    </div>
                  </div>
                </div>
              </div>
            )}

            <div className="p-3.5 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/30 text-[13px] text-[var(--iw-text)] space-y-1.5">
              <div className="font-bold text-[var(--iw-warning-fg)] flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>ผลกระทบและข้อควรรับทราบก่อนดำเนินการ</span>
              </div>
              <ul className="list-disc pl-5 space-y-1 text-[12.5px] leading-relaxed">
                <li>
                  ระบบจะตรวจสอบและจับคู่รหัสสแกนกับทะเบียนบุคลากรและคำนวณตารางเวรแบบ Batch โดยไม่แก้ไขหรือลบข้อมูลสแกนต้นฉบับ (raw_scans)
                </li>
                <li>
                  วันเริ่มต้นมีผลของรหัสสแกน (effective_from) ในทะเบียนบุคลากรจะไม่ถูกแก้ไขถาวร หากเป็นการจับคู่ย้อนหลังจะมีผลเฉพาะรายการในช่วงที่ยืนยันเท่านั้น
                </li>
                <li>
                  การแก้ไข/อนุมัติของ HR, หมายเหตุ HR, ข้อมูลการลา และงวดที่ปิดรอบแล้วจะได้รับการคุ้มครองครบถ้วน
                </li>
                {reauthActionMode === 'SCANNER_SYNC' && syncMode === 'ALL_RECORDS' && (
                  <li>
                    โปรแกรม <code className="font-mono">ScannerSyncCli.exe</code> เดิมไม่รองรับ native pagination/streaming ปริมาณข้อมูลย้อนหลังที่ดึงได้จากตัวเครื่องจึงขึ้นอยู่กับความจุหน่วยความจำของเครื่องสแกนและขีดจำกัด Buffer ที่ปลอดภัย
                  </li>
                )}
              </ul>
            </div>

            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-[var(--iw-border-strong)] bg-[var(--iw-surface)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={impactAcknowledged}
                onChange={(e) => {
                  setImpactAcknowledged(e.target.checked);
                  if (reauthError) setReauthError(null);
                }}
                className="w-4 h-4 mt-0.5 rounded-xs accent-[var(--iw-primary)]"
              />
              <span className="text-[13.5px] font-medium text-[var(--iw-text)] leading-snug">
                ข้าพเจ้ารับทราบขอบเขตและผลกระทบของการดำเนินการและการประมวลผลเวลาปฏิบัติงานนี้แล้ว
              </span>
            </label>

            <div>
              <label htmlFor="sync-reauth-password" className="ent-label">
                ยืนยันรหัสผ่านบัญชีปัจจุบัน ({user.username}) <RequiredMark />
              </label>
              <input
                id="sync-reauth-password"
                type="password"
                autoComplete="current-password"
                disabled={syncingHardware || processingHistorical}
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (reauthError) setReauthError(null);
                }}
                placeholder="กรอกรหัสผ่านของบัญชีที่เข้าสู่ระบบอยู่..."
                className="ent-input w-full"
              />
              <p className="text-[12px] text-[var(--iw-text-muted)] mt-1">
                ระบบตรวจสอบรหัสผ่านกับบัญชีปัจจุบันของคุณบนเซิร์ฟเวอร์เท่านั้น และจะไม่บันทึกรหัสผ่านไว้ใน Log
              </p>
            </div>

            {reauthError && (
              <div
                role="alert"
                className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 text-[var(--iw-danger-fg)] text-[13px] font-medium flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{reauthError}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-[var(--iw-border)]">
              <button
                type="button"
                disabled={syncingHardware || processingHistorical}
                onClick={handleCloseSyncConfirm}
                className="ent-btn-secondary"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                disabled={
                  syncingHardware ||
                  processingHistorical ||
                  !impactAcknowledged ||
                  !confirmPassword.trim()
                }
                className="ent-btn-primary"
              >
                <Lock className="w-4 h-4" />
                <span>
                  {syncingHardware || processingHistorical
                    ? 'กำลังตรวจสอบและดำเนินการ...'
                    : reauthActionMode === 'EXISTING_RAW_REPROCESS'
                      ? 'ยืนยันและประมวลผลจากฐานข้อมูล'
                      : 'ยืนยันและเริ่มดึงข้อมูล'}
                </span>
              </button>
            </div>
          </form>
        </SharedModal>
      )}

      {/* HR Confirmation Dialog เมื่อพบข้อมูลสแกนย้อนหลังก่อน effective_from */}
      <SharedModal
        open={Boolean(historicalConfirmData)}
        onClose={() => {
          if (!historicalConfirmSubmitting) {
            handleSubmitHistoricalConfirmation('DECLINE');
          }
        }}
        kickerText="ขั้นตอนยืนยันการจับคู่ข้อมูลสแกนย้อนหลัง (HR Authorization)"
        title="พบข้อมูลสแกนที่เกิดก่อนวันเริ่มมีผลของรหัสสแกน (effective_from)"
        maxWidthClass="max-w-2xl"
      >
        {historicalConfirmData && (() => {
          const s = historicalConfirmData.summary || {};
          const samples: any[] = Array.isArray(s.samples) ? s.samples : [];
          return (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] text-[13px] space-y-1.5">
                <div className="font-bold text-[var(--iw-primary-deep)]">
                  ขอบเขตข้อมูลที่ตรวจสอบพบ
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[var(--iw-text)]">
                  <span>
                    ช่วงวันที่:{' '}
                    <strong className="font-mono">
                      {s.dateFrom || '-'} ถึง {s.dateTo || '-'}
                    </strong>
                  </span>
                  <span>
                    เครื่องสแกน:{' '}
                    <strong className="font-mono">
                      {s.machineNo ? `เครื่อง #${s.machineNo}` : 'ทุกเครื่องที่เปิดใช้งาน'}
                    </strong>
                  </span>
                </div>
                <p className="text-[12.5px] text-[var(--iw-text-muted)] leading-relaxed">
                  ข้อมูลสแกนในช่วงวันที่นี้มีบางรายการที่เกิดก่อนวันเริ่มมีผลรหัสสแกน (effective_from) ของบุคลากร ระบบจะไม่แก้ไขค่า effective_from ถาวร และจะจับคู่ย้อนหลังเฉพาะรายการที่อยู่ในขอบเขตนี้เมื่อท่านกดยืนยัน
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-[12.5px]">
                <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                  <div className="text-[var(--iw-text-muted)]">RAW เดิมในฐานข้อมูล (ช่วงนี้)</div>
                  <div className="font-mono font-bold text-[16px] text-[var(--iw-text)] tabular-nums">
                    {Number(s.existingRawInScopeCount ?? 0).toLocaleString('th-TH')} รายการ
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                  <div className="text-[var(--iw-text-muted)]">RAW ใหม่ที่บันทึกเพิ่ม</div>
                  <div className="font-mono font-bold text-[16px] text-[var(--iw-primary-deep)] tabular-nums">
                    {Number(s.newInserted ?? 0).toLocaleString('th-TH')} รายการ
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                  <div className="text-[var(--iw-text-muted)]">จับคู่ปกติได้ทันที</div>
                  <div className="font-mono font-bold text-[16px] text-[var(--iw-success-fg)] tabular-nums">
                    {Number(s.normalMappedCount ?? 0).toLocaleString('th-TH')} รายการ
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/35">
                  <div className="text-[var(--iw-warning-fg)] font-semibold">เข้าข่ายจับคู่ย้อนหลัง</div>
                  <div className="font-mono font-bold text-[16px] text-[var(--iw-warning-fg)] tabular-nums">
                    {Number(s.historicalEligibleCount ?? 0).toLocaleString('th-TH')} รายการ
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                  <div className="text-[var(--iw-text-muted)]">ไม่พบ/รหัสซ้ำซ้อน</div>
                  <div className="font-mono font-bold text-[16px] text-[var(--iw-text)] tabular-nums">
                    {Number(s.unmatchedCount ?? 0).toLocaleString('th-TH')} /{' '}
                    {Number(s.conflictCount ?? 0).toLocaleString('th-TH')}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                  <div className="text-[var(--iw-text-muted)]">เวรอนุมัติแล้ว (คุ้มครอง)</div>
                  <div className="font-mono font-bold text-[16px] text-[var(--iw-primary-deep)] tabular-nums">
                    {Number(s.protectedAttendanceCount ?? 0).toLocaleString('th-TH')} รายการ
                  </div>
                </div>
              </div>

              {samples.length > 0 && (
                <div className="p-3 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)] space-y-1.5">
                  <div className="text-[12.5px] font-bold text-[var(--iw-text)]">
                    ตัวอย่างรายการที่เข้าข่ายจับคู่ย้อนหลัง (แสดงสูงสุด {samples.length} รายการ)
                  </div>
                  <div className="max-h-32 overflow-y-auto divide-y divide-[var(--iw-border)] text-[12px]">
                    {samples.map((sp: any, i: number) => (
                      <div key={`${sp.rawScanId ?? i}`} className="py-1 flex flex-wrap justify-between gap-2">
                        <span className="font-medium text-[var(--iw-text)]">
                          {sp.fullName ? `${sp.fullName} (${sp.personId})` : sp.personId} · FINGLE_ID:{' '}
                          <span className="font-mono">{sp.fingleId}</span>
                        </span>
                        <span className="font-mono text-[var(--iw-text-muted)]">
                          สแกน {sp.scanDate} (effective_from: {sp.effectiveFrom})
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <label className="flex items-start gap-2.5 p-3 rounded-xl border border-[var(--iw-border-strong)] bg-[var(--iw-surface)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={historicalConfirmChecked}
                  onChange={(e) => {
                    setHistoricalConfirmChecked(e.target.checked);
                    if (historicalConfirmError) setHistoricalConfirmError(null);
                  }}
                  className="w-4 h-4 mt-0.5 rounded-xs accent-[var(--iw-primary)]"
                />
                <span className="text-[13.5px] font-medium text-[var(--iw-text)] leading-snug">
                  ข้าพเจ้าตรวจสอบและยืนยันการจับคู่ข้อมูลย้อนหลังตามช่วงวันที่ที่เลือก
                </span>
              </label>

              {historicalConfirmError && (
                <div
                  role="alert"
                  className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 text-[var(--iw-danger-fg)] text-[13px] font-medium flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{historicalConfirmError}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-[var(--iw-border)]">
                <button
                  type="button"
                  disabled={historicalConfirmSubmitting}
                  onClick={() => handleSubmitHistoricalConfirmation('DECLINE')}
                  className="ent-btn-secondary"
                >
                  ยังไม่ Mapping
                </button>
                <button
                  type="button"
                  disabled={historicalConfirmSubmitting || !historicalConfirmChecked}
                  onClick={() => handleSubmitHistoricalConfirmation('CONFIRM')}
                  className="ent-btn-primary"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>
                    {historicalConfirmSubmitting ? 'กำลังจับคู่และประมวลผล...' : 'ยืนยัน Mapping'}
                  </span>
                </button>
              </div>
            </div>
          );
        })()}
      </SharedModal>

      <ProgressDialog
        open={syncProgressOpen}
        title="ดึงข้อมูลจากเครื่องสแกนลายนิ้วมือ"
        stepLabel={syncStepLabel}
        stageLabel={syncStageLabel}
        percent={syncPercent}
        status={syncStatus}
        summaryText={syncSummaryText}
        errorMessage={syncErrorText}
        onClose={() => setSyncProgressOpen(false)}
      />

      {/* Modal: ลงทะเบียนเครื่องสแกนใหม่ (ADMIN) */}
      <SharedModal
        open={addScannerModalOpen}
        onClose={() => !savingScanner && setAddScannerModalOpen(false)}
        kickerText="ทะเบียนเครื่องสแกนลายนิ้วมือ"
        title="ลงทะเบียนเครื่องสแกนใหม่"
        subtitle="ระบุหมายเลขเครื่องและ IP ในเครือข่ายโรงพยาบาล (พอร์ตมาตรฐาน 4370)"
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleAddScanner} className="space-y-4">
          {scannerModalError && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 text-[var(--iw-danger-fg)] text-[13px] font-medium"
            >
              {scannerModalError}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="ent-label">
                หมายเลขเครื่อง (Machine No) <RequiredMark />
              </label>
              <input
                type="number"
                required
                disabled={savingScanner}
                value={machineNo}
                onChange={(e) => setMachineNo(Number(e.target.value))}
                className="ent-input w-full font-mono"
              />
            </div>
            <div>
              <label className="ent-label">
                IP Address <RequiredMark />
              </label>
              <input
                type="text"
                required
                disabled={savingScanner}
                value={ipAddress}
                onChange={(e) => setIpAddress(e.target.value)}
                placeholder="เช่น 192.0.2.10"
                className="ent-input w-full font-mono"
              />
            </div>
            <div>
              <label className="ent-label">
                ชื่อเรียกเครื่องสแกน <RequiredMark />
              </label>
              <input
                type="text"
                required
                disabled={savingScanner}
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="เช่น เครื่องสแกนอาคารผู้ป่วยนอก"
                className="ent-input w-full"
              />
            </div>
            <div>
              <label className="ent-label">
                สถานที่ติดตั้ง <RequiredMark />
              </label>
              <input
                type="text"
                required
                disabled={savingScanner}
                value={locationName}
                onChange={(e) => setLocationName(e.target.value)}
                placeholder="เช่น ชั้น 1 โถงต้อนรับ"
                className="ent-input w-full"
              />
            </div>
          </div>
          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 pt-3 border-t border-[var(--iw-border)]">
            <button
              type="button"
              disabled={savingScanner}
              onClick={() => setAddScannerModalOpen(false)}
              className="ent-btn-secondary w-full sm:w-auto"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={savingScanner}
              className="ent-btn-primary w-full sm:w-auto"
            >
              {savingScanner ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Plus className="w-4 h-4" aria-hidden="true" />
              )}
              <span>{savingScanner ? 'กำลังบันทึก...' : 'เพิ่มเครื่องสแกน'}</span>
            </button>
          </div>
        </form>
      </SharedModal>

      {/* Modal: เพิ่มรอบดึงข้อมูลอัตโนมัติ (ADMIN) */}
      <SharedModal
        open={addScheduleModalOpen}
        onClose={() => !savingSchedule && setAddScheduleModalOpen(false)}
        kickerText="รอบเวลาดึงข้อมูลอัตโนมัติ"
        title="เพิ่มรอบดึงข้อมูลอัตโนมัติ"
        subtitle="ระบบจะดึงข้อมูลจากเครื่องสแกนที่เปิดใช้งานทุกวันตามเวลาที่กำหนด"
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleAddSchedule} className="space-y-4">
          {scheduleModalError && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 text-[var(--iw-danger-fg)] text-[13px] font-medium"
            >
              {scheduleModalError}
            </div>
          )}
          <div>
            <label className="ent-label">
              ชื่อรอบดึงข้อมูล <RequiredMark />
            </label>
            <input
              type="text"
              required
              disabled={savingSchedule}
              value={scheduleLabel}
              onChange={(e) => setScheduleLabel(e.target.value)}
              placeholder="เช่น หลังเข้าเวรเช้า 09:00 น."
              className="ent-input w-full"
            />
          </div>
          <div>
            <label className="ent-label">
              เวลาดึงข้อมูล (Asia/Bangkok) <RequiredMark />
            </label>
            <input
              type="time"
              required
              disabled={savingSchedule}
              value={cronTime}
              onChange={(e) => setCronTime(e.target.value)}
              className="ent-input font-mono w-full sm:w-48"
            />
          </div>
          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 pt-3 border-t border-[var(--iw-border)]">
            <button
              type="button"
              disabled={savingSchedule}
              onClick={() => setAddScheduleModalOpen(false)}
              className="ent-btn-secondary w-full sm:w-auto"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={savingSchedule}
              className="ent-btn-primary w-full sm:w-auto"
            >
              {savingSchedule ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Plus className="w-4 h-4" aria-hidden="true" />
              )}
              <span>{savingSchedule ? 'กำลังบันทึก...' : 'เพิ่มรอบซิงก์'}</span>
            </button>
          </div>
        </form>
      </SharedModal>

      <ConfirmDialog
        open={Boolean(confirmToggleScannerTarget)}
        onCancel={() => !togglingScanner && setConfirmToggleScannerTarget(null)}
        onConfirm={handleConfirmToggleScanner}
        title={
          Number(confirmToggleScannerTarget?.is_enabled) === 1
            ? 'ยืนยันการปิดใช้งานเครื่องสแกนชั่วคราว'
            : 'ยืนยันการเปิดใช้งานเครื่องสแกน'
        }
        description={
          confirmToggleScannerTarget
            ? `เครื่อง #${confirmToggleScannerTarget.machine_no} — ${confirmToggleScannerTarget.device_name}${
                isAdminConfigScope && confirmToggleScannerTarget.ip_address
                  ? ` (${confirmToggleScannerTarget.ip_address})`
                  : ''
              }`
            : ''
        }
        confirmLabel={
          Number(confirmToggleScannerTarget?.is_enabled) === 1
            ? 'ปิดใช้งานชั่วคราว'
            : 'เปิดใช้งานเครื่องนี้'
        }
        variant={Number(confirmToggleScannerTarget?.is_enabled) === 1 ? 'danger' : 'primary'}
        loading={togglingScanner}
      />

      <ConfirmDialog
        open={Boolean(confirmToggleScheduleTarget)}
        onCancel={() => !togglingSchedule && setConfirmToggleScheduleTarget(null)}
        onConfirm={handleConfirmToggleSchedule}
        title={
          Number(confirmToggleScheduleTarget?.is_enabled) === 1
            ? 'ยืนยันการปิดรอบดึงข้อมูลอัตโนมัติ'
            : 'ยืนยันการเปิดรอบดึงข้อมูลอัตโนมัติ'
        }
        description={
          confirmToggleScheduleTarget
            ? `รอบ "${confirmToggleScheduleTarget.schedule_label}" เวลา ${confirmToggleScheduleTarget.cron_time} น.`
            : ''
        }
        confirmLabel={
          Number(confirmToggleScheduleTarget?.is_enabled) === 1 ? 'ปิดรอบนี้ชั่วคราว' : 'เปิดใช้งานรอบนี้'
        }
        variant={Number(confirmToggleScheduleTarget?.is_enabled) === 1 ? 'danger' : 'primary'}
        loading={togglingSchedule}
      />
    </div>
  );
}
