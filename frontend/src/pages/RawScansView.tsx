/**
 * ============================================================================
 * หน้าจัดการเครื่องสแกนและตรวจสอบข้อมูลสแกนต้นฉบับ 6 ฟิลด์ (Scanners & Immutable Raw Scans)
 * ไฟล์: frontend/src/pages/RawScansView.tsx
 * ============================================================================
 */
import React, { useEffect, useState, useCallback, useMemo } from 'react';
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
  SlideOverDrawer,
  SortableHeader,
  TablePaginationBar,
  TableEmptyState,
  TableLoadingSkeleton,
  RequiredMark,
  SharedModal,
  ConfirmDialog,
  ProgressDialog,
  SearchableComboBox,
  type PageSizeOption,
  type WorkflowStageItem,
} from '../components/common/SharedComponents.tsx';
import { useToast } from '../components/common/ToastContext.tsx';
import { PageHelpAction } from '../components/common/ContextualHelp.tsx';
import type { NavViewKey } from '../components/layout/Sidebar.tsx';
import {
  formatThaiDate,
  formatThaiDateTime,
  getCurrentBangkokDateParts,
} from '../utils/thaiFormat.ts';
import { ScannerTimeManagementPanel } from '../components/scanners/ScannerTimeManagementPanel.tsx';

type SyncHistoryPeriod = 'TODAY' | '7D' | '30D' | 'CUSTOM' | 'ALL';
type ScannerSyncMode =
  | 'TODAY'
  | 'THIS_MONTH'
  | 'PREVIOUS_MONTH'
  | 'CUSTOM_RANGE'
  | 'MONTHLY'
  | 'FULL_HISTORICAL';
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

function getPreviousYearMonth(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  if (m === 1) return `${y - 1}-12`;
  return `${y}-${String(m - 1).padStart(2, '0')}`;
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
  const mode = String(scopeMode || 'ALL').toUpperCase();
  if (mode === 'TODAY') return 'ดึงข้อมูลวันนี้';
  if (mode === 'THIS_MONTH') return 'เดือนนี้';
  if (mode === 'PREVIOUS_MONTH') return 'เดือนที่แล้ว';
  if (mode === 'CUSTOM_RANGE') return 'กำหนดช่วงวันที่และเวลา';
  if (mode === 'MONTHLY') return 'ดึงข้อมูลรายเดือน';
  if (mode === 'FULL_HISTORICAL' || mode === 'ALL' || mode === 'ALL_SUPPORTED') {
    return 'ดึงข้อมูลย้อนหลังทั้งหมด (Admin)';
  }
  return 'ดึงข้อมูลทั้งหมดที่รองรับ';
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
}: {
  mode: 'rawScans' | 'scanners';
  user: AuthUser;
  onNavigate?: (view: NavViewKey) => void;
}) {
  const initialBkk = useMemo(() => getCurrentBangkokDateParts(), []);
  const [activeScannerTab, setActiveScannerTab] = useState<ScannerTabKey>('SYNC');
  const [showAdvancedTools, setShowAdvancedTools] = useState(false);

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

  // Immediate Scanner Sync Controls + Confirm & Reauth & Progress Dialog
  const [syncMode, setSyncMode] = useState<ScannerSyncMode>('TODAY');
  const [syncYearMonth, setSyncYearMonth] = useState(initialBkk.todayYmd.slice(0, 7));
  const [syncDateFrom, setSyncDateFrom] = useState(initialBkk.todayYmd);
  const [syncTimeFrom, setSyncTimeFrom] = useState('00:00');
  const [syncDateTo, setSyncDateTo] = useState(initialBkk.todayYmd);
  const [syncTimeTo, setSyncTimeTo] = useState('23:59');
  const [syncMachineNo, setSyncMachineNo] = useState('');
  const [lastSyncResult, setLastSyncResult] = useState<any | null>(null);
  const [processingHistorical, setProcessingHistorical] = useState(false);
  const [lastHistoricalProcessResult, setLastHistoricalProcessResult] = useState<any | null>(null);
  const [confirmSyncOpen, setConfirmSyncOpen] = useState(false);
  const [impactAcknowledged, setImpactAcknowledged] = useState(false);
  const [confirmPassword, setConfirmPassword] = useState('');
  const [reauthError, setReauthError] = useState<string | null>(null);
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

  // Raw Scan Payload Drawer
  const [selectedScanModal, setSelectedScanModal] = useState<any | null>(null);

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

  const loadSyncHistory = useCallback(async () => {
    try {
      const qs = new URLSearchParams({
        period: historyPeriod,
        status: historyStatus,
        page: String(historyPage),
        pageSize: String(historyPageSize === 'ALL' ? 200 : historyPageSize),
        ...(historyPeriod === 'CUSTOM'
          ? { dateFrom: historyDateFrom, dateTo: historyDateTo }
          : {}),
        ...(historyMachineNo ? { machineNo: historyMachineNo } : {}),
      });
      const res = await apiRequest(`/sync-runs?${qs.toString()}`);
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
  ]);

  const loadData = useCallback(
    async (clearError = true) => {
      setLoading(true);
      if (clearError) {
        setError(null);
      }
      try {
        const effectivePageSize = pageSize === 'ALL' ? 200 : pageSize;
        const qs = new URLSearchParams({
          page: String(page),
          pageSize: String(effectivePageSize),
          sortBy: sortKey,
          sortDir,
          ...(search ? { search } : {}),
          ...(machineFilter ? { machineNo: machineFilter } : {}),
          ...(mappingState ? { mappingState } : {}),
          ...(scanDateFrom ? { dateFrom: scanDateFrom } : {}),
          ...(scanDateTo ? { dateTo: scanDateTo } : {}),
          ...(onlyMultiScan ? { onlyMultiScan: '1' } : {}),
        });
        const [rsRes, scRes] = await Promise.all([
          apiRequest(`/raw-scans?${qs.toString()}`),
          apiRequest('/scanners'),
        ]);
        const items = rsRes.items || [];
        setRawScans(items);
        setRawTotalCount(Number(rsRes.totalCount ?? items.length));
        setRawUnmatchedCount(
          Number(rsRes.unmatchedCount ?? items.filter((r: any) => !r.matched_person_id).length)
        );
        setScannerData(scRes);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setError({ code: err.code, message: err.message });
        } else {
          setError({ message: 'ไม่สามารถดึงข้อมูลสแกนต้นฉบับหรือเครื่องสแกนได้' });
        }
      } finally {
        setLoading(false);
      }
    },
    [
      page,
      pageSize,
      sortKey,
      sortDir,
      search,
      machineFilter,
      mappingState,
      scanDateFrom,
      scanDateTo,
      onlyMultiScan,
    ]
  );

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    loadSyncHistory();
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

  const maxSyncRangeDays = Number(scannerData?.syncRangeCapabilities?.maxRangeDays || 90);
  const devices: any[] = scannerData?.devices || [];
  const schedules: any[] = scannerData?.schedules || [];
  const activeDevicesCount = devices.filter((d) => Number(d.is_enabled) === 1).length;
  const activeSchedulesCount = schedules.filter((s) => Number(s.is_enabled) === 1).length;
  const unmatchedRawCount = rawUnmatchedCount;

  const hasActiveRawScanFilters = Boolean(
    search || machineFilter || mappingState || scanDateFrom || scanDateTo || onlyMultiScan
  );

  const isAdmin = user.role === 'ADMIN';
  const defaultCurrentYm = initialBkk.todayYmd.slice(0, 7);
  const defaultPrevYm = getPreviousYearMonth(defaultCurrentYm);
  const roleSyncPolicy = scannerData?.roleSyncPolicy || {
    role: user.role,
    canFullHistorical: isAdmin,
    currentYearMonth: defaultCurrentYm,
    previousYearMonth: defaultPrevYm,
    allowedYearMonths: isAdmin ? null : [defaultCurrentYm, defaultPrevYm],
    earliestAllowedYmd: isAdmin ? null : `${defaultPrevYm}-01`,
    requiresImpactAndPasswordModes: ['MONTHLY', 'FULL_HISTORICAL', 'ALL'],
  };
  const requiresReauth =
    syncMode === 'MONTHLY' ||
    syncMode === 'THIS_MONTH' ||
    syncMode === 'PREVIOUS_MONTH' ||
    syncMode === 'FULL_HISTORICAL';

  const syncRangeValidation = useMemo(() => {
    if (syncMode === 'FULL_HISTORICAL') {
      if (!isAdmin) {
        return {
          valid: false,
          message: 'โหมดดึงข้อมูลย้อนหลังทั้งหมดสงวนสิทธิ์เฉพาะผู้ดูแลระบบ (ADMIN) เท่านั้น',
          spanDays: null,
        };
      }
      return { valid: true, message: null as string | null, spanDays: maxSyncRangeDays };
    }
    if (syncMode === 'THIS_MONTH' || syncMode === 'PREVIOUS_MONTH') {
      return { valid: true, message: null as string | null, spanDays: 31 };
    }
    if (syncMode === 'MONTHLY') {
      if (!/^\d{4}-\d{2}$/.test(syncYearMonth)) {
        return {
          valid: false,
          message: 'กรุณาเลือกเดือนที่ต้องการดึงข้อมูล (รูปแบบ YYYY-MM)',
          spanDays: null,
        };
      }
      if (
        !isAdmin &&
        Array.isArray(roleSyncPolicy.allowedYearMonths) &&
        !roleSyncPolicy.allowedYearMonths.includes(syncYearMonth)
      ) {
        return {
          valid: false,
          message: `สิทธิ์เจ้าหน้าที่ผู้รับผิดชอบ (RESPONSIBLE_STAFF) สามารถดึงข้อมูลย้อนหลังได้เฉพาะเดือนปัจจุบัน (${formatThaiYearMonth(roleSyncPolicy.currentYearMonth)}) และเดือนก่อนหน้า 1 เดือน (${formatThaiYearMonth(roleSyncPolicy.previousYearMonth)}) เท่านั้น`,
          spanDays: null,
        };
      }
      return { valid: true, message: null as string | null, spanDays: 31 };
    }
    if (syncMode !== 'CUSTOM_RANGE') {
      return {
        valid: true,
        message: null as string | null,
        spanDays: syncMode === 'TODAY' ? 1 : null,
      };
    }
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
      !isAdmin &&
      roleSyncPolicy.earliestAllowedYmd &&
      syncDateFrom < roleSyncPolicy.earliestAllowedYmd
    ) {
      return {
        valid: false,
        message: `สิทธิ์เจ้าหน้าที่ผู้รับผิดชอบดึงข้อมูลย้อนหลังได้ตั้งแต่วันที่ ${formatThaiDate(roleSyncPolicy.earliestAllowedYmd)} เป็นต้นไปเท่านั้น (เดือนปัจจุบันและเดือนก่อนหน้า 1 เดือน)`,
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
    if (spanDays > maxSyncRangeDays) {
      return {
        valid: false,
        message: `ช่วงวันที่ที่เลือก (${spanDays} วัน) เกินขีดจำกัดสูงสุดของระบบ (${maxSyncRangeDays} วันต่อรอบ) กรุณาลดช่วงวันที่ลง`,
        spanDays,
      };
    }
    return { valid: true, message: null as string | null, spanDays };
  }, [
    syncMode,
    isAdmin,
    syncYearMonth,
    roleSyncPolicy.allowedYearMonths,
    roleSyncPolicy.currentYearMonth,
    roleSyncPolicy.previousYearMonth,
    roleSyncPolicy.earliestAllowedYmd,
    syncDateFrom,
    syncTimeFrom,
    syncDateTo,
    syncTimeTo,
    maxSyncRangeDays,
  ]);

  const syncScopeDescription = useMemo(() => {
    const machineText = syncMachineNo
      ? `เครื่องสแกนหมายเลข #${syncMachineNo}`
      : 'ทุกเครื่องสแกนที่เปิดใช้งาน';
    if (syncMode === 'TODAY') {
      return `โหมดดึงข้อมูลวันนี้ (${formatThaiDate(initialBkk.todayYmd)} เวลา 00:00 – 23:59 น. เวลาประเทศไทย) · เป้าหมาย: ${machineText}`;
    }
    if (syncMode === 'THIS_MONTH') {
      return `โหมดเดือนนี้: ประจำเดือน ${formatThaiYearMonth(roleSyncPolicy.currentYearMonth)} (วันที่ 1 – สิ้นเดือน · Asia/Bangkok) · เป้าหมาย: ${machineText}`;
    }
    if (syncMode === 'PREVIOUS_MONTH') {
      return `โหมดเดือนที่แล้ว: ประจำเดือน ${formatThaiYearMonth(roleSyncPolicy.previousYearMonth)} (วันที่ 1 – สิ้นเดือน · Asia/Bangkok) · เป้าหมาย: ${machineText}`;
    }
    if (syncMode === 'MONTHLY') {
      return `โหมดดึงข้อมูลรายเดือน: ประจำเดือน ${formatThaiYearMonth(syncYearMonth)} (วันที่ 1 – สิ้นเดือน · Asia/Bangkok) · เป้าหมาย: ${machineText}`;
    }
    if (syncMode === 'CUSTOM_RANGE') {
      return `โหมดเลือกช่วงวันที่และเวลา: ${formatThaiDate(syncDateFrom)} ${syncTimeFrom} น. ถึง ${formatThaiDate(syncDateTo)} ${syncTimeTo} น. (${syncRangeValidation.spanDays || 1} วัน · เขตเวลา Asia/Bangkok) · เป้าหมาย: ${machineText}`;
    }
    return `โหมดดึงข้อมูลย้อนหลังทั้งหมด (Admin เท่านั้น · สูงสุด ${maxSyncRangeDays} วันจากเครื่องสแกน และประมวลผลย้อนหลังทั้งหมดในฐานข้อมูล) · เป้าหมาย: ${machineText}`;
  }, [
    syncMode,
    syncYearMonth,
    roleSyncPolicy.currentYearMonth,
    roleSyncPolicy.previousYearMonth,
    syncMachineNo,
    initialBkk.todayYmd,
    syncDateFrom,
    syncTimeFrom,
    syncDateTo,
    syncTimeTo,
    syncRangeValidation.spanDays,
    maxSyncRangeDays,
  ]);

  function handleRequestOpenSyncConfirm() {
    if (syncingHardware || processingHistorical) return;
    if (!syncRangeValidation.valid) {
      setError({
        code: 'INVALID_DATE_TIME_RANGE',
        message: syncRangeValidation.message || 'ช่วงวันที่และเวลาที่เลือกไม่ถูกต้อง',
      });
      return;
    }
    setError(null);
    setReauthError(null);
    setImpactAcknowledged(false);
    setConfirmPassword('');
    setConfirmSyncOpen(true);
  }

  function handleCloseSyncConfirm() {
    setConfirmSyncOpen(false);
    setImpactAcknowledged(false);
    setConfirmPassword('');
    setReauthError(null);
  }

  async function handleConfirmTriggerHardwareSync() {
    if (!syncRangeValidation.valid) {
      handleCloseSyncConfirm();
      setError({
        code: 'INVALID_DATE_TIME_RANGE',
        message: syncRangeValidation.message || 'ช่วงวันที่และเวลาที่เลือกไม่ถูกต้อง',
      });
      return;
    }

    if (requiresReauth) {
      if (!impactAcknowledged) {
        setReauthError('กรุณาทำเครื่องหมายรับทราบผลกระทบของการดึงข้อมูลย้อนหลังก่อนดำเนินการ');
        return;
      }
      if (!confirmPassword.trim()) {
        setReauthError('กรุณากรอกรหัสผ่านบัญชีปัจจุบันของคุณเพื่อยืนยันตัวตน');
        return;
      }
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
      if (syncMode === 'MONTHLY') {
        payload.yearMonth = syncYearMonth;
      } else if (syncMode === 'THIS_MONTH') {
        payload.yearMonth = roleSyncPolicy.currentYearMonth;
      } else if (syncMode === 'PREVIOUS_MONTH') {
        payload.yearMonth = roleSyncPolicy.previousYearMonth;
      } else if (syncMode === 'CUSTOM_RANGE') {
        payload.dateFrom = syncDateFrom;
        payload.timeFrom = syncTimeFrom;
        payload.dateTo = syncDateTo;
        payload.timeTo = syncTimeTo;
      }
      if (requiresReauth) {
        payload.impactAcknowledged = impactAcknowledged;
        payload.confirmPassword = passwordToSend;
      }

      // เคลียร์รหัสผ่านออกจาก state ทันทีหลังเตรียม payload
      setConfirmPassword('');

      const res = await apiRequest('/scanners/sync', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      setConfirmSyncOpen(false);
      setImpactAcknowledged(false);
      setSyncProgressOpen(true);

      const readDevice = Number(res.totalReadFromDevice ?? res.totalRead ?? 0);
      const matchedInRange = Number(res.matchedInRange ?? readDevice);
      const filteredOut = Number(res.filteredOutCount ?? 0);
      const newInserted = Number(res.newInserted ?? 0);
      const dupSkipped = Number(res.duplicatesSkipped ?? 0);
      const failedCount = Number(res.failedCount ?? 0);
      const matchedScansCount = Number(res.matchedScansCount ?? 0);
      const attUpdated = Number(res.attendanceUpdatedCount ?? 0);
      const attCreated = Number(res.attendanceCreatedCount ?? 0);
      const isPartial = res.status === 'PARTIAL_SUCCESS';

      const basePrefix = isPartial ? 'ดึงข้อมูลสำเร็จบางส่วน' : 'ดึงข้อมูลสำเร็จ';
      const summary =
        syncMode === 'FULL_HISTORICAL'
          ? `${basePrefix}: อ่านจากเครื่อง ${readDevice} · บันทึกใหม่ ${newInserted} · ข้ามซ้ำ ${dupSkipped} · จับคู่บุคลากร ${matchedScansCount} · อัปเดตเวร ${attCreated + attUpdated} รายการ${failedCount > 0 ? ` · ไม่สำเร็จ ${failedCount}` : ''}`
          : `${basePrefix}: อ่านจากเครื่อง ${readDevice} · ตรงช่วง ${matchedInRange} (กรองออก ${filteredOut}) · บันทึกใหม่ ${newInserted} · ข้ามซ้ำ ${dupSkipped} · จับคู่บุคลากร ${matchedScansCount} · อัปเดตเวร ${attCreated + attUpdated} รายการ`;

      setLastSyncResult(res);
      setLastHistoricalProcessResult(null);
      setSyncPercent(100);
      setSyncStatus(isPartial ? 'PARTIAL_SUCCESS' : 'SUCCESS');
      setSyncStageLabel(formatJobStageLabel(isPartial ? 'PARTIAL_SUCCESS' : 'COMPLETED'));
      setSyncStepLabel(
        isPartial
          ? 'ดึงข้อมูลสำเร็จบางส่วน (บางเครื่องเชื่อมต่อไม่สำเร็จ แต่บันทึกข้อมูลจากเครื่องที่ปกติเรียบร้อยแล้ว)'
          : 'ดึงข้อมูลจากเครื่องสแกน จับคู่บุคลากร และคำนวณเวลาเสร็จสมบูรณ์'
      );
      setSyncSummaryText(res.warningMessage ? `${summary} — ${res.warningMessage}` : summary);
      setNotice(res.warningMessage ? `${summary} (${res.warningMessage})` : summary);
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
          errCode === 'REAUTH_PASSWORD_REQUIRED' ||
          errCode === 'IMPACT_ACK_REQUIRED' ||
          errCode === 'REAUTH_RATE_LIMITED');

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
    if (syncingHardware || processingHistorical) return;
    if (!retryFailedBatches && !syncRangeValidation.valid) {
      setError({
        code: 'INVALID_DATE_TIME_RANGE',
        message: syncRangeValidation.message || 'ช่วงวันที่และเวลาที่เลือกไม่ถูกต้อง',
      });
      return;
    }

    setProcessingHistorical(true);
    setError(null);
    setNotice(null);

    try {
      const payload: Record<string, unknown> = {
        dateMode: syncMode,
        chunkDays: 14,
      };
      if (syncMode === 'MONTHLY') {
        payload.yearMonth = syncYearMonth;
      } else if (syncMode === 'THIS_MONTH') {
        payload.yearMonth = roleSyncPolicy.currentYearMonth;
      } else if (syncMode === 'PREVIOUS_MONTH') {
        payload.yearMonth = roleSyncPolicy.previousYearMonth;
      } else if (syncMode === 'CUSTOM_RANGE') {
        payload.dateFrom = syncDateFrom;
        payload.dateTo = syncDateTo;
      }
      if (retryFailedBatches && retryFailedBatches.length > 0) {
        payload.retryBatches = retryFailedBatches;
      }

      const res = await apiRequest('/attendance/process-historical', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      setLastHistoricalProcessResult(res);
      const summaryObj = res.attendanceProcessingSummary || res;
      const attChanged =
        Number(summaryObj.attendanceCreatedCount ?? res.createdCount ?? 0) +
        Number(summaryObj.attendanceUpdatedCount ?? res.updatedCount ?? 0);
      const closedSkipped = Array.isArray(res.closedPeriodsSkipped)
        ? res.closedPeriodsSkipped.length
        : Number(res.closedPeriodSkippedCount ?? 0);
      const summaryNotice = `ประมวลผลเวลาปฏิบัติงานจากข้อมูลสแกนดิบในฐานข้อมูลเสร็จสิ้น (${res.dateFrom || '-'} ถึง ${res.dateTo || '-'}): อัปเดตตารางเวร ${attChanged} รายการ${
        closedSkipped > 0 ? ` · ข้ามเดือนปิดงวด ${closedSkipped} เดือน` : ''
      }`;
      setNotice(res.warningMessage ? `${summaryNotice} — ${res.warningMessage}` : summaryNotice);
      toast.showSuccess('ประมวลผลย้อนหลังจากฐานข้อมูลสำเร็จ', summaryNotice);
      await loadData(false);
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'ไม่สามารถประมวลผลเวลาปฏิบัติงานย้อนหลังจากฐานข้อมูลได้';
      setError({
        code: err instanceof ApiClientError ? err.code : undefined,
        message: msg,
      });
      toast.showError('ประมวลผลย้อนหลังไม่สำเร็จ', msg);
    } finally {
      setProcessingHistorical(false);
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

  const lastResultUnmapped =
    lastSyncResult?.unmappedCount ??
    lastSyncResult?.unmatchedCount ??
    unmatchedRawCount;

  return (
    <div className="space-y-6">
      <PageHeader
        category="เครื่องสแกนและข้อมูลต้นฉบับ"
        title={
          mode === 'rawScans'
            ? 'ข้อมูลสแกนลายนิ้วมือต้นฉบับ (Raw Scans)'
            : 'เครื่องสแกนและการดึงข้อมูล'
        }
        subtitle="รับข้อมูลเหตุการณ์สแกน 6 ฟิลด์จากโปรแกรมอ่านเครื่องสแกนของโรงพยาบาล ข้อมูลต้นฉบับถูกคุ้มครองแบบห้ามแก้ไขหรือลบ (Immutable)"
        meta={
          mode === 'rawScans' ? (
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
              guideKey={mode === 'scanners' ? 'scanners' : 'rawScans'}
              activeTabKey={mode === 'scanners' ? activeScannerTab : undefined}
              userRole={user.role}
              onNavigate={onNavigate}
            />
            <button
              type="button"
              disabled={syncingHardware || (mode === 'scanners' && !syncRangeValidation.valid)}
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

      {mode === 'scanners' ? (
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
            const uniquePorts = Array.from(
              new Set(devices.map((d) => d.device_port).filter((p) => p !== null && p !== undefined))
            );
            const portSummary =
              uniquePorts.length > 0
                ? `พอร์ตจริงในระบบ: ${uniquePorts.join(', ')}`
                : 'อ้างอิงตาม IP:Port ของแต่ละเครื่อง';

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
                    label="Read-Only Clock Drift Check · ห้ามปรับเวลาอัตโนมัติ"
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
                    onClick={() => setActiveScannerTab('DEVICES')}
                  />
                  <AnimatedMetricCard
                    label="เชื่อมต่อขัดข้อง / ออฟไลน์"
                    numericValue={offlineOrFailedCount}
                    unit="เครื่อง"
                    subtitle={`ยังไม่เคยซิงก์ ${uncheckedDeviceCount} เครื่อง`}
                    tone={offlineOrFailedCount > 0 ? 'danger' : 'default'}
                    icon={<AlertTriangle className="w-4.5 h-4.5" />}
                    onClick={() => setActiveScannerTab('TIME_MANAGEMENT')}
                    actionLabel="ตรวจเวลา/เครือข่าย"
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
                    onClick={() => setActiveScannerTab('SCHEDULES')}
                    actionLabel="ตั้งค่ารอบ"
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
                    onClick={onNavigate ? () => onNavigate('rawScans') : undefined}
                    actionLabel={onNavigate ? 'ตรวจสอบ' : undefined}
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
                <div className="text-[11px] font-semibold text-[var(--iw-text-muted)]">4. นาฬิกาเครื่อง & อัตโนมัติ</div>
                <div className="flex flex-wrap items-center gap-2 mt-0.5">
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
                </div>
              </div>
            </div>
          </section>

          {/* 4-Tab Underline Navigation Workspace */}
          <div className="his-surface overflow-hidden">
            <div className="px-4 sm:px-6 bg-[var(--iw-surface)]">
              <TabBar<ScannerTabKey>
                variant="underline"
                activeKey={activeScannerTab}
                onChange={setActiveScannerTab}
                tabs={[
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
                ]}
              />
            </div>

            {/* =================================================================
                แท็บ 1: ดึงข้อมูลสแกน (Step-by-step Sync Workspace)
               ================================================================= */}
            {activeScannerTab === 'SYNC' && (
              <div className="divide-y divide-[var(--iw-border)]">
                {/* Step 1: Select Sync Mode */}
                <div className="p-5 sm:p-6 space-y-4">
                  <SectionHeader
                    kicker="ขั้นตอนที่ 1"
                    title="เลือกโหมดและช่วงเวลาที่ต้องการดึงข้อมูล"
                    subtitle="ระบบอ่านข้อมูลตามเวลาประเทศไทย (Asia/Bangkok) ตรวจสอบรายการซ้ำ และคำนวณเวลาปฏิบัติงานให้อัตโนมัติ"
                    actions={
                      <span className="text-[12.5px] font-mono text-[var(--iw-text-muted)]">
                        UTC+07:00 · สูงสุด {maxSyncRangeDays} วัน/รอบ
                      </span>
                    }
                  />

                  <div
                    className={`grid grid-cols-1 md:grid-cols-2 ${isAdmin ? 'xl:grid-cols-3' : 'xl:grid-cols-3'} gap-3`}
                  >
                    {(
                      [
                        {
                          key: 'TODAY',
                          title: 'วันนี้',
                          desc: `เฉพาะวันนี้ (${formatThaiDate(initialBkk.todayYmd)} 00:00 – 23:59 น.)`,
                          badge: null,
                        },
                        {
                          key: 'THIS_MONTH',
                          title: 'เดือนนี้',
                          desc: `ตลอดเดือน ${formatThaiYearMonth(roleSyncPolicy.currentYearMonth)} (ถึงปัจจุบัน)`,
                          badge: 'ต้องยืนยันรหัสผ่านเมื่อดึงเครื่อง',
                        },
                        {
                          key: 'PREVIOUS_MONTH',
                          title: 'เดือนที่แล้ว',
                          desc: `ตลอดเดือน ${formatThaiYearMonth(roleSyncPolicy.previousYearMonth)} (ข้อมูลย้อนหลัง 1 เดือน)`,
                          badge: 'ต้องยืนยันรหัสผ่านเมื่อดึงเครื่อง',
                        },
                        {
                          key: 'MONTHLY',
                          title: 'เลือกเดือน (Monthly)',
                          desc: isAdmin
                            ? 'เลือกเดือนปฏิทินย้อนหลังได้ทุกเดือนที่ต้องการ'
                            : 'เลือกได้เฉพาะเดือนปัจจุบันและเดือนก่อนหน้า 1 เดือน',
                          badge: 'ต้องยืนยันรหัสผ่านเมื่อดึงเครื่อง',
                        },
                        {
                          key: 'CUSTOM_RANGE',
                          title: 'เลือกช่วงวันที่และเวลา',
                          desc: isAdmin
                            ? 'ระบุวัน-เวลาเริ่มต้นและสิ้นสุดเอง (รองรับข้ามวัน/ข้ามเดือน)'
                            : `ระบุวัน-เวลาเองได้ตั้งแต่ ${formatThaiDate(roleSyncPolicy.earliestAllowedYmd || initialBkk.monthStartYmd)} เป็นต้นไป`,
                          badge: null,
                        },
                        ...(isAdmin
                          ? [
                              {
                                key: 'FULL_HISTORICAL' as ScannerSyncMode,
                                title: 'ข้อมูลย้อนหลังทั้งหมด (Admin)',
                                desc: `ดึงเครื่องสแกนสูงสุด ${maxSyncRangeDays} วัน และประมวลผลข้อมูลทั้งหมดในฐานข้อมูลแบบแบ่ง Batch`,
                                badge: 'เฉพาะ Admin · ยืนยันรหัสผ่าน',
                              },
                            ]
                          : []),
                      ] as Array<{
                        key: ScannerSyncMode;
                        title: string;
                        desc: string;
                        badge: string | null;
                      }>
                    ).map((opt) => {
                      const selected = syncMode === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          disabled={syncingHardware || processingHistorical}
                          onClick={() => {
                            setSyncMode(opt.key);
                            setError(null);
                          }}
                          className={`p-4 rounded-xl border text-left transition-colors disabled:opacity-60 cursor-pointer flex flex-col justify-between gap-2 ${
                            selected
                              ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)]'
                              : 'bg-[var(--iw-surface)] border-[var(--iw-border)] hover:border-[var(--iw-primary)]/50 hover:bg-[var(--iw-surface-hover)]'
                          }`}
                        >
                          <div>
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`text-[14.5px] font-bold ${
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
                            <p className="text-[12.5px] text-[var(--iw-text-muted)] mt-1 leading-snug">
                              {opt.desc}
                            </p>
                          </div>
                          {opt.badge && (
                            <div className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--iw-primary-deep)]">
                              <Lock className="w-3 h-3 shrink-0" />
                              <span>{opt.badge}</span>
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {/* Monthly Import Picker */}
                  {syncMode === 'MONTHLY' && (
                    <div className="p-4 sm:p-5 rounded-xl bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[13.5px] font-bold text-[var(--iw-text)]">
                          เลือกเดือนที่ต้องการดึงข้อมูลจากเครื่องสแกน (Asia/Bangkok)
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
                          <button
                            type="button"
                            disabled={syncingHardware}
                            onClick={() => setSyncYearMonth(roleSyncPolicy.currentYearMonth)}
                            className="px-2.5 py-1 rounded-md bg-[var(--iw-surface)] border border-[var(--iw-border)] hover:bg-[var(--iw-primary-soft)] text-[var(--iw-text)] font-medium cursor-pointer"
                          >
                            เดือนปัจจุบัน ({roleSyncPolicy.currentYearMonth})
                          </button>
                          <button
                            type="button"
                            disabled={syncingHardware}
                            onClick={() => setSyncYearMonth(roleSyncPolicy.previousYearMonth)}
                            className="px-2.5 py-1 rounded-md bg-[var(--iw-surface)] border border-[var(--iw-border)] hover:bg-[var(--iw-primary-soft)] text-[var(--iw-text)] font-medium cursor-pointer"
                          >
                            เดือนก่อนหน้า ({roleSyncPolicy.previousYearMonth})
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
                        <div>
                          <label htmlFor="sync-year-month" className="ent-label">
                            เดือนและปีที่ต้องการดึงข้อมูล <RequiredMark />
                          </label>
                          {isAdmin ? (
                            <input
                              id="sync-year-month"
                              type="month"
                              disabled={syncingHardware}
                              value={syncYearMonth}
                              onChange={(e) => setSyncYearMonth(e.target.value)}
                              className="ent-input w-full font-mono"
                            />
                          ) : (
                            <select
                              id="sync-year-month"
                              disabled={syncingHardware}
                              value={syncYearMonth}
                              onChange={(e) => setSyncYearMonth(e.target.value)}
                              className="ent-input w-full font-mono"
                            >
                              {(roleSyncPolicy.allowedYearMonths || [
                                roleSyncPolicy.currentYearMonth,
                                roleSyncPolicy.previousYearMonth,
                              ]).map((ym: string) => (
                                <option key={ym} value={ym}>
                                  {formatThaiYearMonth(ym)}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                        <div className="text-[12.5px] text-[var(--iw-text-muted)] bg-[var(--iw-surface)] p-3 rounded-lg border border-[var(--iw-border)]">
                          {isAdmin ? (
                            <>
                              ผู้ดูแลระบบ (ADMIN) สามารถเลือกดึงย้อนหลังได้ทุกเดือนภายใต้กรอบข้อมูลของโปรแกรมอ่านสแกน (สูงสุด {maxSyncRangeDays} วัน)
                            </>
                          ) : (
                            <>
                              สิทธิ์เจ้าหน้าที่ผู้รับผิดชอบ (RESPONSIBLE_STAFF) อนุญาตให้ดึงย้อนหลังได้เฉพาะ{' '}
                              <strong className="text-[var(--iw-text)]">เดือนปัจจุบันและเดือนก่อนหน้า 1 เดือน</strong> ตามเวลาประเทศไทยบนเซิร์ฟเวอร์เท่านั้น
                            </>
                          )}
                        </div>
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

                  {/* Full Historical Honest Notice (ADMIN only) */}
                  {syncMode === 'FULL_HISTORICAL' && isAdmin && (
                    <div className="p-4 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/30 text-[13px] text-[var(--iw-text)] space-y-1.5">
                      <div className="font-bold text-[var(--iw-warning-fg)] flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>ข้อควรทราบเกี่ยวกับข้อจำกัดของโปรแกรมอ่านเครื่องสแกน (ScannerSyncCli.exe)</span>
                      </div>
                      <p className="leading-relaxed">
                        โปรแกรมอ่านเครื่องสแกนเดิมของโรงพยาบาลรับพารามิเตอร์ <code className="font-mono">--days</code> สูงสุด{' '}
                        <strong>{maxSyncRangeDays} วันย้อนหลัง</strong> (ไม่ได้แก้ไขตัวไฟล์ EXE) ระบบจะดึงข้อมูลทั้งหมดเท่าที่เครื่องและ EXE ส่งคืนมา ตรวจสอบรายการซ้ำอัตโนมัติ (ไม่ลบหรือแก้ไขข้อมูลเดิม) จับคู่รหัสสแกน และคำนวณตารางเวรใหม่เฉพาะวันที่เกี่ยวข้อง โดยต้องยืนยันผลกระทบและกรอกรหัสผ่านผู้ดูแลระบบก่อนเริ่มทำงาน
                      </p>
                    </div>
                  )}

                  {/* Custom Range Inputs */}
                  {syncMode === 'CUSTOM_RANGE' && (
                    <div className="p-4 sm:p-5 rounded-xl bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[13.5px] font-bold text-[var(--iw-text)]">
                          กำหนดช่วงวันที่และเวลา (Asia/Bangkok)
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
                          <span className="text-[var(--iw-text-muted)] mr-1">เลือกด่วน:</span>
                          {[
                            {
                              label: 'วันนี้',
                              from: initialBkk.todayYmd,
                              to: initialBkk.todayYmd,
                            },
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
                              label: 'ทั้งเดือนนี้',
                              from: initialBkk.monthStartYmd,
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
                            min={!isAdmin && roleSyncPolicy.earliestAllowedYmd ? roleSyncPolicy.earliestAllowedYmd : undefined}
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
                            min={!isAdmin && roleSyncPolicy.earliestAllowedYmd ? roleSyncPolicy.earliestAllowedYmd : undefined}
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
                        disabled={syncingHardware || processingHistorical || !syncRangeValidation.valid}
                        onClick={() => handleStandaloneHistoricalProcess()}
                        className="ent-btn-secondary w-full md:w-auto h-10 px-4"
                      >
                        {processingHistorical ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <RotateCcw className="w-4 h-4 text-[var(--iw-primary-deep)]" />
                        )}
                        <span>
                          {processingHistorical
                            ? 'กำลังประมวลผลจากฐานข้อมูล...'
                            : 'ประมวลผลเวลาปฏิบัติงานจากสแกนดิบในฐานข้อมูล (ไม่ดึงเครื่องสแกน)'}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={syncingHardware || processingHistorical || !syncRangeValidation.valid}
                        onClick={handleRequestOpenSyncConfirm}
                        className="ent-btn-primary w-full md:w-auto h-10 px-5"
                      >
                        <RefreshCw className={`w-4 h-4 ${syncingHardware ? 'animate-spin' : ''}`} />
                        <span>
                          {syncingHardware
                            ? 'กำลังดึงข้อมูลจากเครื่องสแกน...'
                            : syncMode === 'TODAY'
                              ? 'ดึงข้อมูลวันนี้จากเครื่องสแกน'
                              : syncMode === 'THIS_MONTH'
                                ? `ดึงข้อมูลเดือนนี้ (${roleSyncPolicy.currentYearMonth})`
                                : syncMode === 'PREVIOUS_MONTH'
                                  ? `ดึงข้อมูลเดือนที่แล้ว (${roleSyncPolicy.previousYearMonth})`
                                  : syncMode === 'MONTHLY'
                                    ? `ดึงข้อมูลรายเดือน (${syncYearMonth})`
                                    : syncMode === 'CUSTOM_RANGE'
                                      ? 'ดึงข้อมูลตามช่วงวันที่และเวลาที่เลือก'
                                      : 'ดึงข้อมูลย้อนหลังทั้งหมด (Admin)'}
                        </span>
                      </button>
                    </div>
                  </div>

                  {/* Subtle Explanation Footer */}
                  <div className="flex items-start gap-2 text-[12.5px] text-[var(--iw-text-muted)] pt-1">
                    <Info className="w-4 h-4 text-[var(--iw-primary)] shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      {scannerData?.syncRangeCapabilities?.explanationTh ||
                        `ระบบอ่านข้อมูลจากโปรแกรมเครื่องสแกนเดิมของโรงพยาบาล แล้วคัดกรองเฉพาะรายการที่มีเวลา (Asia/Bangkok) อยู่ในช่วงที่เลือกบน Backend ก่อนบันทึก หรือกดประมวลผลจากสแกนดิบในฐานข้อมูลโดยตรงได้ทันที`}
                    </span>
                  </div>
                </div>

                {/* Separated Results Panel: Scanner Import Result vs Attendance Processing Result */}
                {(lastSyncResult || lastHistoricalProcessResult) && (() => {
                  const scanImport = lastSyncResult?.scannerImportSummary || lastSyncResult || null;
                  const attProc =
                    lastHistoricalProcessResult?.attendanceProcessingSummary ||
                    lastSyncResult?.attendanceProcessingSummary ||
                    (lastHistoricalProcessResult
                      ? {
                          status: lastHistoricalProcessResult.status || 'SUCCESS',
                          dateFrom: lastHistoricalProcessResult.dateFrom,
                          dateTo: lastHistoricalProcessResult.dateTo,
                          matchedInRangeCount: lastHistoricalProcessResult.matchedInRangeCount ?? 0,
                          unmappedCount: lastHistoricalProcessResult.unmappedCount ?? 0,
                          attendanceCreatedCount: lastHistoricalProcessResult.createdCount ?? 0,
                          attendanceUpdatedCount: lastHistoricalProcessResult.updatedCount ?? 0,
                          unchangedCount: lastHistoricalProcessResult.unchangedCount ?? 0,
                          closedPeriodsSkipped: lastHistoricalProcessResult.closedPeriodsSkipped || [],
                          batchesTotal: lastHistoricalProcessResult.batchesTotal ?? 1,
                          batchesCompleted: lastHistoricalProcessResult.batchesCompleted ?? 1,
                          batchesFailed: lastHistoricalProcessResult.batchesFailed ?? 0,
                          failedBatches: lastHistoricalProcessResult.failedBatches || [],
                        }
                      : lastSyncResult
                        ? {
                            status: lastSyncResult.attendanceStatus || lastSyncResult.status || 'SUCCESS',
                            dateFrom: lastSyncResult.filterFromBkk?.slice(0, 10) || null,
                            dateTo: lastSyncResult.filterToBkk?.slice(0, 10) || null,
                            matchedInRangeCount: lastSyncResult.matchedScansCount ?? 0,
                            unmappedCount: lastResultUnmapped,
                            attendanceCreatedCount: lastSyncResult.attendanceCreatedCount ?? 0,
                            attendanceUpdatedCount: lastSyncResult.attendanceUpdatedCount ?? 0,
                            unchangedCount: lastSyncResult.attendanceUnchangedCount ?? 0,
                            closedPeriodsSkipped: lastSyncResult.closedPeriodsSkipped || [],
                            batchesTotal: lastSyncResult.batchesTotal ?? 1,
                            batchesCompleted: lastSyncResult.batchesCompleted ?? 1,
                            batchesFailed: lastSyncResult.batchesFailed ?? 0,
                            failedBatches: lastSyncResult.failedBatches || [],
                          }
                        : null);

                  const failedBatches: Array<{ dateFrom: string; dateTo: string; errorMessage?: string }> =
                    Array.isArray(attProc?.failedBatches) ? attProc.failedBatches : [];
                  const closedSkipped: string[] = Array.isArray(attProc?.closedPeriodsSkipped)
                    ? attProc.closedPeriodsSkipped
                    : [];
                  const hasPartial =
                    lastSyncResult?.status === 'PARTIAL_SUCCESS' ||
                    attProc?.status === 'PARTIAL_SUCCESS' ||
                    failedBatches.length > 0;

                  return (
                    <div
                      className={`p-5 sm:p-6 space-y-4 ${
                        hasPartial ? 'bg-[var(--iw-warning-soft)]/80' : 'bg-[var(--iw-success-soft)]/70'
                      }`}
                    >
                      {lastSyncResult && scanImport && (
                        <div className="space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div
                              className={`inline-flex items-center gap-2 font-bold text-[14.5px] ${
                                lastSyncResult.status === 'PARTIAL_SUCCESS'
                                  ? 'text-[var(--iw-warning-fg)]'
                                  : 'text-[var(--iw-success-fg)]'
                              }`}
                            >
                              {lastSyncResult.status === 'PARTIAL_SUCCESS' ? (
                                <AlertTriangle className="w-4.5 h-4.5 shrink-0" />
                              ) : (
                                <CheckCircle2 className="w-4.5 h-4.5 shrink-0" />
                              )}
                              <span>
                                1) ผลการดึงข้อมูลจากเครื่องสแกน (Scanner Import Result) (#{lastSyncResult.syncRunId} ·{' '}
                                {formatSyncScopeLabel(lastSyncResult.syncMode)}
                                {lastSyncResult.yearMonth ? ` · ${lastSyncResult.yearMonth}` : ''})
                              </span>
                            </div>
                            {lastSyncResult.filterFromBkk && lastSyncResult.filterToBkk && (
                              <span className="font-mono text-[12.5px] text-[var(--iw-text)] tabular-nums">
                                {lastSyncResult.filterFromBkk} ถึง {lastSyncResult.filterToBkk}
                              </span>
                            )}
                          </div>

                          <div className="his-surface grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-[var(--iw-border)]">
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">อ่านจากเครื่อง</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-text)] tabular-nums mt-0.5">
                                {Number(scanImport.totalReadFromDevice ?? scanImport.totalRead ?? 0).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">ตรงช่วงที่เลือก</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-primary-deep)] tabular-nums mt-0.5">
                                {Number(scanImport.matchedInRange ?? scanImport.totalRead ?? 0).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">บันทึกใหม่ลงฐานข้อมูล</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-success-fg)] tabular-nums mt-0.5">
                                {Number(scanImport.newInserted ?? 0).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">ข้ามรายการซ้ำ</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-text-muted)] tabular-nums mt-0.5">
                                {Number(scanImport.duplicatesSkipped ?? 0).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">อ่านไม่สำเร็จ</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-danger-fg)] tabular-nums mt-0.5">
                                {Number(scanImport.failedCount ?? 0).toLocaleString('th-TH')}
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
                                    label={`เครื่อง #${mr.machineNo}: ${mr.status}${typeof mr.eventsRead === 'number' ? ` (${mr.eventsRead} รายการ)` : ''}${mr.message ? ` — ${mr.message}` : ''}`}
                                    compact
                                  />
                                ))}
                              </div>
                            )}
                        </div>
                      )}

                      {attProc && (
                        <div className="space-y-2.5 pt-2 border-t border-[var(--iw-border)]">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="inline-flex items-center gap-2 font-bold text-[14.5px] text-[var(--iw-primary-deep)]">
                              <ShieldCheck className="w-4.5 h-4.5 shrink-0" />
                              <span>
                                {lastSyncResult ? '2) ' : ''}ผลการประมวลผลเวลาปฏิบัติงาน (Attendance Processing Result)
                              </span>
                            </div>
                            {attProc.dateFrom && attProc.dateTo && (
                              <span className="font-mono text-[12.5px] text-[var(--iw-text)] tabular-nums">
                                ช่วงประมวลผล: {attProc.dateFrom} ถึง {attProc.dateTo} · Batch {attProc.batchesCompleted ?? 1}/{attProc.batchesTotal ?? 1}
                              </span>
                            )}
                          </div>

                          <div className="his-surface grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-[var(--iw-border)]">
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">จับคู่บุคลากรได้</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-success-fg)] tabular-nums mt-0.5">
                                {Number(attProc.matchedInRangeCount ?? attProc.matchedScansCount ?? 0).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">ยังจับคู่ไม่ได้</div>
                              <div
                                className={`font-mono font-bold text-[18px] tabular-nums mt-0.5 ${
                                  Number(attProc.unmappedCount ?? 0) > 0
                                    ? 'text-[var(--iw-warning-fg)]'
                                    : 'text-[var(--iw-text-muted)]'
                                }`}
                              >
                                {Number(attProc.unmappedCount ?? 0).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">สร้าง/อัปเดตเวร</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-primary-deep)] tabular-nums mt-0.5">
                                {(Number(attProc.attendanceCreatedCount ?? 0) +
                                  Number(attProc.attendanceUpdatedCount ?? 0)).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">ไม่เปลี่ยนแปลง</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-text-muted)] tabular-nums mt-0.5">
                                {Number(attProc.unchangedCount ?? 0).toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">ข้ามเดือนปิดงวด</div>
                              <div className="font-mono font-bold text-[18px] text-[var(--iw-warning-fg)] tabular-nums mt-0.5">
                                {closedSkipped.length.toLocaleString('th-TH')}
                              </div>
                            </div>
                            <div className="p-3">
                              <div className="text-[12px] text-[var(--iw-text-muted)]">Batch ล้มเหลว</div>
                              <div
                                className={`font-mono font-bold text-[18px] tabular-nums mt-0.5 ${
                                  failedBatches.length > 0 ? 'text-[var(--iw-danger-fg)]' : 'text-[var(--iw-success-fg)]'
                                }`}
                              >
                                {failedBatches.length.toLocaleString('th-TH')}
                              </div>
                            </div>
                          </div>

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
                        <p className="text-[12.5px] font-medium text-[var(--iw-warning-fg)]">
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
                    title={`ทะเบียนเครื่องสแกนลายนิ้วมือ (${devices.length} เครื่อง)`}
                    subtitle="ตรวจสอบที่อยู่เครือข่าย สถานะการซิงก์ล่าสุด และเปิด-ปิดการใช้งานรายเครื่อง"
                    actions={
                      user.role === 'ADMIN' ? (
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
                    {/* Enterprise DeviceCard Grid (Actual IP & Port from DB, distinct Enabled vs Network badges) */}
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
                              device={{
                                id: d.id,
                                machineNo: d.machine_no,
                                deviceName: d.device_name,
                                locationName: d.location_name,
                                ipAddress: d.ip_address,
                                devicePort: d.device_port,
                                isEnabled,
                                networkStatus,
                                lastSyncAt: d.last_success_at
                                  ? formatThaiDateTime(d.last_success_at)
                                  : d.last_sync_status || null,
                                actions: (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => setActiveScannerTab('TIME_MANAGEMENT')}
                                      className="ent-btn-secondary h-8 px-2.5 text-[12px]"
                                    >
                                      <Clock className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                                      <span>ตรวจเวลาเครื่อง</span>
                                    </button>
                                    {user.role === 'ADMIN' && (
                                      <button
                                        type="button"
                                        onClick={() => setConfirmToggleScannerTarget(d)}
                                        className="ent-btn-secondary h-8 px-2.5 text-[12px]"
                                      >
                                        {isEnabled ? 'ปิดใช้งาน' : 'เปิดใช้งาน'}
                                      </button>
                                    )}
                                  </>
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
            {activeScannerTab === 'SCHEDULES' && (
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
                                    : r.status === 'PARTIAL_SUCCESS'
                                      ? 'warning'
                                      : 'danger'
                                }
                                label={
                                  r.status === 'SUCCESS'
                                    ? 'สำเร็จ'
                                    : r.status === 'PARTIAL_SUCCESS'
                                      ? 'สำเร็จบางส่วน'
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
            {activeScannerTab === 'TIME_MANAGEMENT' && (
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
                  className="ent-input ent-input-with-icon pr-4 w-full"
                />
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

          <div className="ent-table-wrapper">
            {/* Mobile View */}
            <div className="md:hidden divide-y divide-[var(--iw-border)]">
              {loading ? (
                <div className="p-4">
                  <TableLoadingSkeleton rows={4} cols={2} />
                </div>
              ) : pagedScans.length === 0 ? (
                <div className="py-10 px-4 text-center text-[14px] text-[var(--iw-text-muted)]">
                  ไม่พบข้อมูลสแกนต้นฉบับตามตัวกรองที่เลือก
                </div>
              ) : (
                pagedScans.map((rs) => (
                  <div key={rs.id} className="p-4 space-y-2.5 bg-[var(--iw-surface)]">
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
                      onClick={() => setSelectedScanModal(rs)}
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
                        label="ลำดับสแกน"
                        sortKey="id"
                        activeSortKey={sortKey}
                        sortDir={sortDir}
                        onSort={handleSort}
                      />
                      <SortableHeader
                        label="วันและเวลาที่สแกน"
                        sortKey="canonical_bkk_time"
                        activeSortKey={sortKey}
                        sortDir={sortDir}
                        onSort={handleSort}
                      />
                      <SortableHeader
                        label="เครื่องสแกน"
                        sortKey="machine_no"
                        activeSortKey={sortKey}
                        sortDir={sortDir}
                        onSort={handleSort}
                      />
                      <SortableHeader
                        label="รหัสสแกน (enrollNumber)"
                        sortKey="enroll_number"
                        activeSortKey={sortKey}
                        sortDir={sortDir}
                        onSort={handleSort}
                      />
                      <th>ประเภทสแกน / โหมดยืนยัน</th>
                      <th>บุคลากรและสถานะการใช้จับคู่</th>
                      <th className="text-right">ข้อมูลต้นฉบับ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedScans.length === 0 ? (
                      <TableEmptyState
                        colSpan={7}
                        title="ไม่พบข้อมูลสแกนต้นฉบับตามตัวกรองที่เลือก"
                      />
                    ) : (
                      pagedScans.map((rs) => (
                        <tr key={rs.id}>
                          <td className="font-mono tabular-nums font-semibold text-[var(--iw-text-muted)]">
                            #{rs.id}
                          </td>
                          <td>
                            <div className="font-semibold text-[var(--iw-text)] tabular-nums">
                              {formatThaiDateTime(rs.canonical_bkk_time)}
                            </div>
                            <div className="text-[12px] font-mono text-[var(--iw-text-muted)] tabular-nums mt-0.5">
                              {rs.canonical_bkk_time}
                            </div>
                          </td>
                          <td className="font-mono tabular-nums font-semibold text-[var(--iw-text)] whitespace-nowrap">
                            เครื่อง #{rs.machine_no}
                          </td>
                          <td className="font-mono tabular-nums font-semibold text-[var(--iw-primary-deep)]">
                            {rs.enroll_number}
                          </td>
                          <td>
                            <div className="font-medium text-[var(--iw-text)]">
                              {rs.in_out_mode === 0 ? 'สแกนเข้างาน (โหมด 0)' : 'สแกนออกงาน (โหมด 1)'}
                            </div>
                            <div className="text-[12px] font-mono text-[var(--iw-text-muted)]">
                              verify={rs.verify_mode} · work={rs.work_code}
                            </div>
                          </td>
                          <td>
                            {rs.matched_person_id ? (
                              <div className="space-y-1">
                                <div className="font-semibold text-[var(--iw-text)]">
                                  {rs.full_name}{' '}
                                  <span className="text-[12px] font-mono font-normal text-[var(--iw-text-muted)]">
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
                            <button
                              type="button"
                              onClick={() => setSelectedScanModal(rs)}
                              className="ent-btn-secondary h-8 px-3 text-[12.5px] whitespace-nowrap"
                            >
                              <PanelRightOpen className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                              <span>ดู JSON</span>
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              )}
            </div>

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

      {/* Raw Scan 6-Field Contract Slide-Over Inspector Drawer */}
      <SlideOverDrawer
        open={Boolean(selectedScanModal)}
        onClose={() => setSelectedScanModal(null)}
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
      </SlideOverDrawer>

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
                      : selectedSyncRunDetail.status === 'PARTIAL_SUCCESS'
                        ? 'warning'
                        : 'danger'
                  }
                  label={
                    selectedSyncRunDetail.status === 'SUCCESS'
                      ? 'สำเร็จ (SUCCESS)'
                      : selectedSyncRunDetail.status === 'PARTIAL_SUCCESS'
                        ? 'สำเร็จบางส่วน (PARTIAL_SUCCESS)'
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

      {/* Regular ConfirmDialog สำหรับ TODAY และ CUSTOM_RANGE */}
      {!requiresReauth && (
        <ConfirmDialog
          open={confirmSyncOpen}
          title="ยืนยันการดึงข้อมูลจากเครื่องสแกนลายนิ้วมือ"
          description={`${syncScopeDescription} — ระบบจะเชื่อมต่อโปรแกรมอ่านเครื่องสแกนเดิม คัดกรองตามช่วงเวลาที่เลือกบน Backend ป้องกันรายการซ้ำ และคำนวณเวลาปฏิบัติงานให้อัตโนมัติ`}
          confirmLabel="เริ่มดึงข้อมูลจากเครื่องสแกน"
          loading={syncingHardware}
          onConfirm={handleConfirmTriggerHardwareSync}
          onCancel={handleCloseSyncConfirm}
        />
      )}

      {/* Impact Confirmation + Actor Password Reauthentication Modal สำหรับ THIS_MONTH, PREVIOUS_MONTH, MONTHLY และ FULL_HISTORICAL */}
      {requiresReauth && (
        <SharedModal
          open={confirmSyncOpen}
          onClose={handleCloseSyncConfirm}
          kickerText="ยืนยันผลกระทบและยืนยันตัวตนก่อนดึงข้อมูลย้อนหลัง"
          title={
            syncMode === 'FULL_HISTORICAL'
              ? 'ยืนยันการดึงข้อมูลย้อนหลังทั้งหมด (Admin เท่านั้น)'
              : syncMode === 'THIS_MONTH'
                ? `ยืนยันการดึงข้อมูลเดือนนี้ (${formatThaiYearMonth(roleSyncPolicy.currentYearMonth)})`
                : syncMode === 'PREVIOUS_MONTH'
                  ? `ยืนยันการดึงข้อมูลเดือนที่แล้ว (${formatThaiYearMonth(roleSyncPolicy.previousYearMonth)})`
                  : `ยืนยันการดึงข้อมูลรายเดือน (${formatThaiYearMonth(syncYearMonth)})`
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
            </div>

            <div className="p-3.5 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/30 text-[13px] text-[var(--iw-text)] space-y-1.5">
              <div className="font-bold text-[var(--iw-warning-fg)] flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>ผลกระทบและข้อควรรับทราบก่อนดำเนินการ</span>
              </div>
              <ul className="list-disc pl-5 space-y-1 text-[12.5px] leading-relaxed">
                <li>
                  ระบบอาจใช้เวลาประมวลผลนานกว่าปกติ เนื่องจากต้องอ่านข้อมูลย้อนหลัง คัดกรองรายการซ้ำ จับคู่รหัสสแกน และคำนวณตารางเวรใหม่
                </li>
                <li>
                  ข้อมูลสแกนต้นฉบับ (Raw Scans) จะไม่ถูกแก้ไขหรือลบ และรายการที่มีอยู่แล้วจะถูกข้ามอัตโนมัติ (ไม่สร้างข้อมูลซ้ำ)
                </li>
                <li>
                  หมายเหตุ HR, ข้อมูลการลา, สถานะตรวจสอบ HR Review และประวัติการส่งออกจะยังคงอยู่ครบถ้วน
                </li>
                {syncMode === 'FULL_HISTORICAL' && (
                  <li>
                    โปรแกรมอ่านเครื่องสแกนเดิมรองรับสูงสุด {maxSyncRangeDays} วันย้อนหลังต่อคำสั่งตามพารามิเตอร์ <code className="font-mono">--days</code>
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
                ข้าพเจ้ารับทราบขอบเขตและผลกระทบของการดึงข้อมูลย้อนหลังและการประมวลผลเวลาปฏิบัติงานนี้แล้ว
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
                disabled={syncingHardware}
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
                disabled={syncingHardware}
                onClick={handleCloseSyncConfirm}
                className="ent-btn-secondary"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                disabled={syncingHardware || !impactAcknowledged || !confirmPassword.trim()}
                className="ent-btn-primary"
              >
                <Lock className="w-4 h-4" />
                <span>
                  {syncingHardware ? 'กำลังตรวจสอบและดึงข้อมูล...' : 'ยืนยันและเริ่มดึงข้อมูล'}
                </span>
              </button>
            </div>
          </form>
        </SharedModal>
      )}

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
            ? `เครื่อง #${confirmToggleScannerTarget.machine_no} — ${confirmToggleScannerTarget.device_name} (${confirmToggleScannerTarget.ip_address})`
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
