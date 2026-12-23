/**
 * ============================================================================
 * Page 02: Workspace ติดตามและประมวลผลตารางเวรทุกหน่วยงาน (HR / Admin)
 * ไฟล์: frontend/src/components/shifts/HrShiftSubmissionsWorkspace.tsx
 * ============================================================================
 * หลักการออกแบบ (V1.2 Decision 03 & 04):
 * - 4 Summary Cards: หน่วยงานทั้งหมด | ส่งแล้ว | ยังไม่ส่ง | พบปัญหา
 * - ตารางติดตามแยกสถานะการส่งและผลการประมวลผลชัดเจน
 * - ปุ่มบน 2 ปุ่ม: "ประมวลผลทุกหน่วยงาน" | "ยืนยันข้อมูล"
 * - Partial Department Confirmation: ยืนยันเฉพาะหน่วยงานที่พร้อม (HR_PROCESSED)
 *   แสดงจำนวนทุกสถานะชัดเจน และปุ่มยืนยันแบบ dynamic ("ยืนยัน N หน่วยงาน")
 * - Conflict Policy: REPLACE_DATE แสดง Impact Summary ก่อนยืนยัน ไม่ปิดรอบเดือนอัตโนมัติ
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  History,
  Info,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { apiRequest, ApiClientError } from '../../services/api.ts';
import {
  CenteredModal,
  FilterBar,
  MetricStrip,
  StatusBadge,
  TabBar,
  TableEmptyState,
  TableLoadingSkeleton,
} from '../common/SharedComponents.tsx';
import { useToast } from '../common/ToastContext.tsx';
import { formatThaiDate, formatThaiDateTime, getCurrentBangkokDateParts } from '../../utils/thaiFormat.ts';

const THAI_FULL_MONTHS = [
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

function formatThaiMonthTitle(monthValue: string): string {
  const [yStr, mStr] = (monthValue || '').split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return monthValue;
  return `${THAI_FULL_MONTHS[m - 1]} พ.ศ. ${y + 543}`;
}

function shiftMonth(monthValue: string, delta: number): string {
  const [yStr, mStr] = monthValue.split('-');
  const dt = new Date(Date.UTC(Number(yStr) || 2026, (Number(mStr) || 1) - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

function renderHrSubmissionBadge(status: string) {
  switch (status) {
    case 'SUBMITTED':
      return <StatusBadge tone="success" label="ส่งแล้ว" compact />;
    case 'REVISION_SUBMITTED':
      return <StatusBadge tone="success" label="ส่งแก้ไขแล้ว" compact />;
    case 'NOT_SUBMITTED':
    default:
      return <StatusBadge tone="neutral" label="ยังไม่ส่ง" compact />;
  }
}

function renderHrProcessingBadge(processingStatus: string, submissionStatus: string) {
  if (submissionStatus === 'NOT_SUBMITTED') {
    return <span className="text-[var(--iw-text-muted)] text-[13px]">—</span>;
  }
  switch (processingStatus) {
    case 'HR_PROCESSED':
      return <StatusBadge tone="success" label="พร้อมยืนยัน" compact />;
    case 'CONFIRMED':
      return <StatusBadge tone="brand" label="ยืนยันแล้ว" compact />;
    case 'ISSUE_FOUND':
      return <StatusBadge tone="danger" label="พบปัญหา" compact />;
    case 'NOT_PROCESSED':
    default:
      return <StatusBadge tone="warning" label="รอ HR ประมวลผล" compact />;
  }
}

interface HrOverviewDepartmentRow {
  departmentCode: string;
  departmentName: string;
  personnelCount: number;
  submissionStatus: string;
  processingStatus: string;
  activeBatch: {
    id: number;
    revisionNo: number;
    fileName: string;
    submittedByUsername: string;
    totalRows: number;
    validRows: number;
    invalidRows: number;
    newShiftsCount: number;
    replacedShiftsCount: number;
    unchangedCount: number;
    protectedCount: number;
    submittedAt: string | null;
    processedAt: string | null;
    confirmedAt: string | null;
  } | null;
}

interface HrOverviewResponse {
  periodYm: string;
  periodClosed: boolean;
  summary: {
    departmentsTotal: number;
    submittedCount: number;
    notSubmittedCount: number;
    readyCount: number;
    issueCount: number;
    pendingHrCount: number;
    confirmedCount: number;
  };
  latestBatchRunId: number | null;
  latestImpactSummary: {
    newShiftsCount: number;
    replacedShiftsCount: number;
    unchangedCount: number;
    protectedCount: number;
    issueCount: number;
  } | null;
  departments: HrOverviewDepartmentRow[];
}

interface HrConfirmRunRecord {
  id: number;
  periodYm: string;
  actionType: string;
  status: string;
  departmentsTotal: number;
  departmentsReady: number;
  departmentsNotSubmitted: number;
  departmentsIssue: number;
  departmentsConfirmed: number;
  newShiftsCount: number;
  replacedShiftsCount: number;
  unchangedCount: number;
  protectedCount: number;
  issueCount: number;
  triggeredBy: string;
  confirmedAt: string | null;
  createdAt: string | null;
  summary: Record<string, any> | null;
}

type HrModalState =
  | 'NONE'
  | 'BATCH_PROCESSING'
  | 'BATCH_RESULT'
  | 'DEPT_DETAIL'
  | 'CONFIRM_PARTIAL'
  | 'CONFIRM_SUCCESS'
  | 'HISTORY_RUN_DETAIL';

export function HrShiftSubmissionsWorkspace({
  selectedMonth: propSelectedMonth,
  onMonthChange,
  onShiftsConfirmed,
}: {
  selectedMonth?: string;
  onMonthChange?: (month: string) => void;
  onShiftsConfirmed?: () => void;
}) {
  const initialBkk = useMemo(() => getCurrentBangkokDateParts(), []);
  const toast = useToast();

  const [internalMonth, setInternalMonth] = useState<string>(
    propSelectedMonth || initialBkk.currentYearMonth
  );
  const selectedMonth = propSelectedMonth ?? internalMonth;
  const setSelectedMonth = useCallback(
    (next: string | ((prev: string) => string)) => {
      const resolved = typeof next === 'function' ? next(selectedMonth) : next;
      setInternalMonth(resolved);
      onMonthChange?.(resolved);
    },
    [selectedMonth, onMonthChange]
  );

  const [innerTab, setInnerTab] = useState<'TRACKING' | 'HISTORY'>('TRACKING');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [overview, setOverview] = useState<HrOverviewResponse | null>(null);
  const [historyRuns, setHistoryRuns] = useState<HrConfirmRunRecord[]>([]);

  const [searchText, setSearchText] = useState('');
  const [cardFilter, setCardFilter] = useState<'ALL' | 'SUBMITTED' | 'NOT_SUBMITTED' | 'ISSUE_FOUND'>('ALL');
  const [processingFilter, setProcessingFilter] = useState<string>('ALL');

  const [activeModal, setActiveModal] = useState<HrModalState>('NONE');
  const [batchResultData, setBatchResultData] = useState<{
    batchRunId: number;
    summary: Record<string, number>;
    impactSummary: Record<string, number>;
  } | null>(null);

  const [deptDetailLoading, setDeptDetailLoading] = useState(false);
  const [deptDetailData, setDeptDetailData] = useState<any | null>(null);
  const [deptDetailItemFilter, setDeptDetailItemFilter] = useState<'ALL' | 'INVALID'>('ALL');

  const [confirmingBatch, setConfirmingBatch] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [confirmSuccessData, setConfirmSuccessData] = useState<any | null>(null);
  const [selectedHistoryRun, setSelectedHistoryRun] = useState<HrConfirmRunRecord | null>(null);

  const [yearVal, monthVal] = useMemo(() => {
    const [y, m] = selectedMonth.split('-');
    return [Number(y) || Number(initialBkk.currentYear), Number(m) || 1];
  }, [selectedMonth, initialBkk.currentYear]);

  const selectableYears = useMemo(() => {
    const curY = Number(initialBkk.currentYear) || 2026;
    return [curY - 1, curY, curY + 1];
  }, [initialBkk.currentYear]);

  const loadOverviewAndHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ov, hist] = await Promise.all([
        apiRequest<HrOverviewResponse>(
          `/shift-submissions/hr/overview?periodYm=${encodeURIComponent(selectedMonth)}`
        ),
        apiRequest<{ confirmRuns: HrConfirmRunRecord[] }>(
          `/shift-submissions/hr/history?periodYm=${encodeURIComponent(selectedMonth)}`
        ),
      ]);
      setOverview(ov);
      setHistoryRuns(hist.confirmRuns || []);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถโหลดข้อมูลติดตามการส่งตารางเวรหน่วยงานได้'
      );
    } finally {
      setLoading(false);
    }
  }, [selectedMonth]);

  useEffect(() => {
    void loadOverviewAndHistory();
  }, [loadOverviewAndHistory]);

  async function handleBatchProcessAll() {
    setError(null);
    setConfirmError(null);
    setActiveModal('BATCH_PROCESSING');
    try {
      const res = await apiRequest<any>('/shift-submissions/hr/batch-process', {
        method: 'POST',
        body: JSON.stringify({ periodYm: selectedMonth }),
      });
      setBatchResultData({
        batchRunId: res.batchRunId,
        summary: res.summary || {},
        impactSummary: res.impactSummary || {},
      });
      setActiveModal('BATCH_RESULT');
      toast.showSuccess('ประมวลผลข้อมูลตารางเวรทุกหน่วยงานเรียบร้อยแล้ว');
      await loadOverviewAndHistory();
    } catch (err) {
      setActiveModal('NONE');
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถประมวลผลข้อมูลทุกหน่วยงานได้';
      setError(msg);
      toast.showError('ประมวลผลไม่สำเร็จ', msg);
    }
  }

  async function handleOpenDepartmentDetail(deptCode: string) {
    setDeptDetailItemFilter('ALL');
    setDeptDetailData(null);
    setDeptDetailLoading(true);
    setActiveModal('DEPT_DETAIL');
    try {
      const res = await apiRequest<any>(
        `/shift-submissions/hr/departments/${encodeURIComponent(deptCode)}/detail?periodYm=${encodeURIComponent(selectedMonth)}`
      );
      setDeptDetailData(res);
    } catch (err) {
      setActiveModal('NONE');
      toast.showError(
        'ไม่สามารถโหลดรายละเอียดหน่วยงานได้',
        err instanceof ApiClientError ? err.message : undefined
      );
    } finally {
      setDeptDetailLoading(false);
    }
  }

  async function handleConfirmReadyDepartments() {
    if (!overview?.latestBatchRunId) {
      setConfirmError('กรุณากด "ประมวลผลทุกหน่วยงาน" ก่อนยืนยันข้อมูล');
      return;
    }
    setConfirmingBatch(true);
    setConfirmError(null);
    try {
      const idempotencyKey = `hr-confirm-${selectedMonth}-${overview.latestBatchRunId}-${Date.now()}`;
      const res = await apiRequest<any>('/shift-submissions/hr/confirm', {
        method: 'POST',
        body: JSON.stringify({
          periodYm: selectedMonth,
          batchRunId: overview.latestBatchRunId,
          idempotencyKey,
        }),
      });
      setConfirmSuccessData(res.summary || {});
      setActiveModal('CONFIRM_SUCCESS');
      toast.showSuccess('ยืนยันนำเข้าตารางเวรหน่วยงานที่พร้อมเรียบร้อยแล้ว');
      await loadOverviewAndHistory();
      onShiftsConfirmed?.();
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถยืนยันข้อมูลตารางเวรได้ กรุณาลองใหม่อีกครั้ง';
      setConfirmError(msg);
      toast.showError('ยืนยันข้อมูลไม่สำเร็จ', msg);
      if (err instanceof ApiClientError && err.code === 'STALE_HR_BATCH_REPROCESS_REQUIRED') {
        await loadOverviewAndHistory();
      }
    } finally {
      setConfirmingBatch(false);
    }
  }

  const filteredDepartments = useMemo(() => {
    const list = overview?.departments || [];
    const q = searchText.trim().toLowerCase();
    return list.filter((d) => {
      if (cardFilter === 'SUBMITTED' && d.submissionStatus === 'NOT_SUBMITTED') return false;
      if (cardFilter === 'NOT_SUBMITTED' && d.submissionStatus !== 'NOT_SUBMITTED') return false;
      if (cardFilter === 'ISSUE_FOUND' && d.processingStatus !== 'ISSUE_FOUND') return false;
      if (processingFilter !== 'ALL' && d.processingStatus !== processingFilter) return false;
      if (q) {
        return (
          d.departmentName.toLowerCase().includes(q) ||
          d.departmentCode.toLowerCase().includes(q) ||
          String(d.activeBatch?.fileName || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [overview?.departments, cardFilter, processingFilter, searchText]);

  const readyDepartmentsList = useMemo(
    () => (overview?.departments || []).filter((d) => d.processingStatus === 'HR_PROCESSED'),
    [overview?.departments]
  );

  const displayedDetailItems = useMemo(() => {
    const items = deptDetailData?.items || [];
    if (deptDetailItemFilter === 'INVALID') {
      return items.filter((it: any) => !it.valid);
    }
    return items;
  }, [deptDetailData, deptDetailItemFilter]);

  const summary = overview?.summary;
  const readyCount = summary?.readyCount ?? 0;

  return (
    <div className="space-y-5" data-testid="hr-shift-submissions-workspace">
      {/* Month Bar & Top 2 Actions */}
      <div className="his-surface p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center bg-[var(--iw-primary-soft)] border border-[var(--iw-border)] rounded-lg p-1 gap-1">
            <button
              type="button"
              onClick={() => setSelectedMonth((m) => shiftMonth(m, -1))}
              className="h-8 px-2.5 rounded-md text-[var(--iw-primary-deep)] hover:bg-[var(--iw-surface)] transition-colors inline-flex items-center gap-1 text-[12.5px] font-semibold cursor-pointer"
              title="เดือนก่อนหน้า"
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
              <span className="hidden sm:inline">เดือนก่อน</span>
            </button>

            <select
              aria-label="เลือกเดือนภาษาไทย (HR ติดตามหน่วยงาน)"
              value={monthVal}
              onChange={(e) => {
                const mm = String(Number(e.target.value)).padStart(2, '0');
                setSelectedMonth(`${yearVal}-${mm}`);
              }}
              className="h-8 px-2.5 rounded-md bg-[var(--iw-surface)] border border-[var(--iw-border)] text-[13.5px] font-bold text-[var(--iw-text)] focus:outline-none focus:border-[var(--iw-primary)]"
            >
              {THAI_FULL_MONTHS.map((mName, idx) => (
                <option key={mName} value={idx + 1}>
                  เดือน{mName}
                </option>
              ))}
            </select>

            <select
              aria-label="เลือกปี พ.ศ. (HR ติดตามหน่วยงาน)"
              value={yearVal}
              onChange={(e) => {
                const mm = String(monthVal).padStart(2, '0');
                setSelectedMonth(`${Number(e.target.value)}-${mm}`);
              }}
              className="h-8 px-2.5 rounded-md bg-[var(--iw-surface)] border border-[var(--iw-border)] text-[13.5px] font-bold text-[var(--iw-text)] font-mono tabular-nums focus:outline-none focus:border-[var(--iw-primary)]"
            >
              {selectableYears.map((y) => (
                <option key={y} value={y}>
                  พ.ศ. {y + 543} ({y})
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setSelectedMonth((m) => shiftMonth(m, 1))}
              className="h-8 px-2.5 rounded-md text-[var(--iw-primary-deep)] hover:bg-[var(--iw-surface)] transition-colors inline-flex items-center gap-1 text-[12.5px] font-semibold cursor-pointer"
              title="เดือนถัดไป"
            >
              <span className="hidden sm:inline">เดือนถัดไป</span>
              <ChevronRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          {selectedMonth !== initialBkk.currentYearMonth && (
            <button
              type="button"
              onClick={() => setSelectedMonth(initialBkk.currentYearMonth)}
              className="ent-btn-secondary h-9 px-3 text-[12.5px]"
            >
              เดือนปัจจุบัน
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadOverviewAndHistory()}
            disabled={loading}
            className="ent-btn-secondary"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>รีเฟรช</span>
          </button>

          <button
            type="button"
            disabled={Boolean(overview?.periodClosed) || activeModal === 'BATCH_PROCESSING'}
            onClick={() => void handleBatchProcessAll()}
            className="ent-btn-soft"
          >
            <Play className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
            <span>ประมวลผลทุกหน่วยงาน</span>
          </button>

          <button
            type="button"
            disabled={Boolean(overview?.periodClosed) || confirmingBatch}
            onClick={() => {
              setConfirmError(null);
              setActiveModal('CONFIRM_PARTIAL');
            }}
            className="ent-btn-primary"
          >
            <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            <span>
              {readyCount > 0 ? `ยืนยันข้อมูล (${readyCount})` : 'ยืนยันข้อมูล'}
            </span>
          </button>
        </div>
      </div>

      {/* Inner Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <TabBar
          variant="segmented"
          activeKey={innerTab}
          onChange={(k) => setInnerTab(k as 'TRACKING' | 'HISTORY')}
          items={[
            {
              key: 'TRACKING',
              label: 'ติดตามสถานะหน่วยงาน',
              count: summary?.departmentsTotal ?? 0,
            },
            {
              key: 'HISTORY',
              label: 'ประวัติการยืนยัน HR',
              count: historyRuns.length,
              icon: <History className="w-4 h-4" />,
            },
          ]}
        />
      </div>

      {overview?.periodClosed && (
        <div
          role="status"
          className="p-4 rounded-xl border border-[var(--iw-warning)]/35 bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)] flex items-start gap-3 text-[13.5px]"
        >
          <Lock className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <div className="font-bold">รอบเดือน {formatThaiMonthTitle(selectedMonth)} ปิดรอบบัญชีเวลาแล้ว</div>
            <div className="text-[12.5px] opacity-90 mt-0.5">
              ไม่สามารถประมวลผลหรือยืนยันข้อมูลตารางเวรในรอบเดือนที่ปิดบัญชีแล้วได้
            </div>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="p-4 rounded-xl border border-[var(--iw-danger)]/30 bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)] flex items-center justify-between gap-3 text-[13.5px]"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void loadOverviewAndHistory()}
            className="ent-btn-secondary h-8 px-3 text-[12.5px]"
          >
            ลองใหม่
          </button>
        </div>
      )}

      {loading ? (
        <div className="his-surface p-4">
          <TableLoadingSkeleton rows={6} cols={6} />
        </div>
      ) : innerTab === 'TRACKING' ? (
        <div className="space-y-4">
          {/* Exact 4 Summary Cards */}
          <MetricStrip
            columns={4}
            items={[
              {
                id: 'ALL',
                label: 'หน่วยงานทั้งหมด',
                value: `${(summary?.departmentsTotal ?? 0).toLocaleString('th-TH')} หน่วยงาน`,
                sublabel: 'คลิกเพื่อแสดงทุกหน่วยงาน',
                tone: 'brand',
                active: cardFilter === 'ALL',
                onClick: () => setCardFilter('ALL'),
              },
              {
                id: 'SUBMITTED',
                label: 'ส่งแล้ว',
                value: `${(summary?.submittedCount ?? 0).toLocaleString('th-TH')} หน่วยงาน`,
                sublabel: `พร้อมยืนยัน ${summary?.readyCount ?? 0} · ยืนยันแล้ว ${summary?.confirmedCount ?? 0}`,
                tone: 'success',
                active: cardFilter === 'SUBMITTED',
                onClick: () =>
                  setCardFilter((prev) => (prev === 'SUBMITTED' ? 'ALL' : 'SUBMITTED')),
              },
              {
                id: 'NOT_SUBMITTED',
                label: 'ยังไม่ส่ง',
                value: `${(summary?.notSubmittedCount ?? 0).toLocaleString('th-TH')} หน่วยงาน`,
                sublabel: 'คลิกเพื่อกรองหน่วยงานที่ยังไม่ส่ง',
                tone: (summary?.notSubmittedCount ?? 0) > 0 ? 'warning' : 'neutral',
                active: cardFilter === 'NOT_SUBMITTED',
                onClick: () =>
                  setCardFilter((prev) =>
                    prev === 'NOT_SUBMITTED' ? 'ALL' : 'NOT_SUBMITTED'
                  ),
              },
              {
                id: 'ISSUE_FOUND',
                label: 'พบปัญหา',
                value: `${(summary?.issueCount ?? 0).toLocaleString('th-TH')} หน่วยงาน`,
                sublabel:
                  (summary?.issueCount ?? 0) > 0
                    ? 'คลิกเพื่อตรวจสอบหน่วยงานที่พบปัญหา'
                    : 'ไม่พบหน่วยงานที่มีปัญหา',
                tone: (summary?.issueCount ?? 0) > 0 ? 'danger' : 'neutral',
                active: cardFilter === 'ISSUE_FOUND',
                onClick: () =>
                  setCardFilter((prev) => (prev === 'ISSUE_FOUND' ? 'ALL' : 'ISSUE_FOUND')),
              },
            ]}
          />

          <FilterBar>
            <div className="relative flex-1 min-w-[240px]">
              <Search
                className="w-4 h-4 text-[var(--iw-text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                aria-label="ค้นหาหน่วยงาน"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="ค้นหาชื่อหน่วยงาน, รหัสหน่วยงาน, ชื่อไฟล์..."
                className="ent-input ent-input-with-icon pr-9 w-full"
              />
              {searchText && (
                <button
                  type="button"
                  onClick={() => setSearchText('')}
                  aria-label="ล้างคำค้นหาหน่วยงาน"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded text-[var(--iw-text-muted)] hover:text-[var(--iw-text)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            <select
              aria-label="กรองตามผลการประมวลผล"
              value={processingFilter}
              onChange={(e) => setProcessingFilter(e.target.value)}
              className="ent-input w-full sm:w-56"
            >
              <option value="ALL">ทุกผลการประมวลผล</option>
              <option value="HR_PROCESSED">พร้อมยืนยัน (HR ตรวจผ่าน)</option>
              <option value="NOT_PROCESSED">รอ HR ประมวลผล / ยังไม่ส่ง</option>
              <option value="ISSUE_FOUND">พบปัญหา</option>
              <option value="CONFIRMED">ยืนยันแล้ว</option>
            </select>

            {(cardFilter !== 'ALL' || processingFilter !== 'ALL' || searchText) && (
              <button
                type="button"
                onClick={() => {
                  setCardFilter('ALL');
                  setProcessingFilter('ALL');
                  setSearchText('');
                }}
                className="ent-btn-secondary"
              >
                ล้างตัวกรอง
              </button>
            )}
          </FilterBar>

          {/* Department Tracking Table */}
          <div className="his-surface overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--iw-border)] bg-[var(--iw-surface-2)] flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[15.5px] font-bold text-[var(--iw-text)]">
                รายการสถานะการส่งตารางเวรรายหน่วยงาน ({filteredDepartments.length.toLocaleString('th-TH')} หน่วยงาน)
              </h2>
              {overview?.latestBatchRunId && (
                <span className="text-[12px] font-mono text-[var(--iw-text-secondary)]">
                  Batch Run ล่าสุด #{overview.latestBatchRunId}
                </span>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="his-table">
                <thead>
                  <tr>
                    <th>หน่วยงาน</th>
                    <th className="text-right">บุคลากร</th>
                    <th>สถานะการส่ง</th>
                    <th>ผลการประมวลผล</th>
                    <th>สรุปรายการ (ผ่าน / ปัญหา)</th>
                    <th>อัปเดตล่าสุด</th>
                    <th className="text-right">รายละเอียด</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredDepartments.length === 0 ? (
                    <TableEmptyState
                      colSpan={7}
                      title="ไม่พบข้อมูลหน่วยงานตามเงื่อนไขที่กรอง"
                      description="ลองล้างตัวกรองด้านบนเพื่อดูรายชื่อหน่วยงานทั้งหมด"
                    />
                  ) : (
                    filteredDepartments.map((d) => (
                      <tr key={d.departmentCode}>
                        <td>
                          <div className="font-semibold text-[var(--iw-text)]">
                            {d.departmentName}
                          </div>
                          <div className="font-mono text-[12px] text-[var(--iw-text-secondary)]">
                            {d.departmentCode}
                            {d.activeBatch ? ` · Rev.${d.activeBatch.revisionNo}` : ''}
                          </div>
                        </td>
                        <td className="text-right font-mono tabular-nums text-[var(--iw-text)]">
                          {d.personnelCount.toLocaleString('th-TH')} คน
                        </td>
                        <td>{renderHrSubmissionBadge(d.submissionStatus)}</td>
                        <td>{renderHrProcessingBadge(d.processingStatus, d.submissionStatus)}</td>
                        <td className="font-mono text-[12.5px] tabular-nums">
                          {d.activeBatch ? (
                            <div className="space-y-0.5">
                              <div>
                                <span className="font-bold text-[var(--iw-success-fg)]">
                                  ผ่าน {d.activeBatch.validRows.toLocaleString('th-TH')}
                                </span>
                                {d.activeBatch.invalidRows > 0 && (
                                  <span className="ml-2 font-bold text-[var(--iw-danger-fg)]">
                                    ปัญหา {d.activeBatch.invalidRows.toLocaleString('th-TH')}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11.5px] text-[var(--iw-text-secondary)]">
                                ใหม่ {d.activeBatch.newShiftsCount} · แทนที่ {d.activeBatch.replacedShiftsCount}
                              </div>
                            </div>
                          ) : (
                            <span className="text-[var(--iw-text-muted)]">—</span>
                          )}
                        </td>
                        <td className="font-mono tabular-nums text-[12.5px] text-[var(--iw-text-secondary)] whitespace-nowrap">
                          {d.activeBatch?.submittedAt
                            ? formatThaiDateTime(d.activeBatch.submittedAt)
                            : '—'}
                        </td>
                        <td className="text-right">
                          <button
                            type="button"
                            onClick={() => void handleOpenDepartmentDetail(d.departmentCode)}
                            className="ent-btn-secondary h-8 px-3 text-[12.5px]"
                          >
                            <Eye className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                            <span>ดูรายละเอียด</span>
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        /* History Tab */
        <div className="his-surface overflow-hidden">
          <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--iw-border)] bg-[var(--iw-surface-2)]">
            <h2 className="text-[15.5px] font-bold text-[var(--iw-text)]">
              ประวัติการยืนยันนำเข้าตารางเวรโดย HR — {formatThaiMonthTitle(selectedMonth)}
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="his-table">
              <thead>
                <tr>
                  <th>รหัสรอบ</th>
                  <th>วันที่และเวลายืนยัน</th>
                  <th>ผู้ดำเนินการ (HR/Admin)</th>
                  <th className="text-right">ยืนยันสำเร็จ</th>
                  <th className="text-right">ข้าม (ยังไม่ส่ง / ปัญหา)</th>
                  <th>ผลกระทบ (ใหม่ / แทนที่ / คงเดิม)</th>
                  <th className="text-right">รายละเอียด</th>
                </tr>
              </thead>
              <tbody>
                {historyRuns.length === 0 ? (
                  <TableEmptyState
                    colSpan={7}
                    title="ยังไม่มีประวัติการยืนยันในรอบเดือนนี้"
                    description="เมื่อ HR กดยืนยันข้อมูลหน่วยงานที่พร้อม ระบบจะบันทึกประวัติการยืนยันทุกรอบไว้ที่นี่"
                  />
                ) : (
                  historyRuns.map((r) => (
                    <tr key={r.id}>
                      <td className="font-mono font-bold text-[var(--iw-primary-deep)]">
                        #{r.id}
                      </td>
                      <td className="font-mono tabular-nums whitespace-nowrap">
                        {r.confirmedAt ? formatThaiDateTime(r.confirmedAt) : '—'}
                      </td>
                      <td className="font-semibold text-[var(--iw-text)]">{r.triggeredBy}</td>
                      <td className="text-right font-mono font-bold text-[var(--iw-success-fg)] tabular-nums">
                        {r.departmentsConfirmed.toLocaleString('th-TH')} หน่วยงาน
                      </td>
                      <td className="text-right font-mono tabular-nums text-[var(--iw-text-secondary)]">
                        {r.departmentsNotSubmitted} / {r.departmentsIssue}
                      </td>
                      <td className="font-mono tabular-nums text-[12.5px]">
                        +{r.newShiftsCount.toLocaleString('th-TH')} / แทนที่{' '}
                        {r.replacedShiftsCount.toLocaleString('th-TH')} / เดิม{' '}
                        {r.unchangedCount.toLocaleString('th-TH')}
                      </td>
                      <td className="text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedHistoryRun(r);
                            setActiveModal('HISTORY_RUN_DETAIL');
                          }}
                          className="ent-btn-secondary h-8 px-3 text-[12.5px]"
                        >
                          <Eye className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                          <span>ดูรายชื่อหน่วยงาน</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* =====================================================================
          Modal 1: กำลังประมวลผลทุกหน่วยงาน (Indeterminate — ห้ามจำลอง %)
         ===================================================================== */}
      <CenteredModal
        open={activeModal === 'BATCH_PROCESSING'}
        onClose={() => {}}
        disableClose
        hideDefaultCloseButton
        size="sm"
        testId="hr-batch-processing-modal"
        kickerText="กำลังประมวลผลข้อมูลทั้งโรงพยาบาล"
        title="กำลังตรวจสอบข้อมูลตารางเวรทุกหน่วยงาน..."
        subtitle={`รอบเดือน ${formatThaiMonthTitle(selectedMonth)}`}
      >
        <div className="py-4 space-y-4 text-center">
          <div className="w-12 h-12 rounded-full bg-[var(--iw-primary-soft)] text-[var(--iw-primary)] flex items-center justify-center mx-auto">
            <Loader2 className="w-6 h-6 animate-spin" aria-hidden="true" />
          </div>
          <div className="w-full h-2 rounded-full bg-[var(--iw-primary-soft)] overflow-hidden">
            <div
              className="h-full w-1/3 rounded-full bg-[var(--iw-primary)]"
              style={{ animation: 'iw-indeterminate 1.4s ease-in-out infinite' }}
            />
          </div>
          <p className="text-[13px] text-[var(--iw-text-secondary)]">
            ระบบกำลังตรวจความถูกต้อง ตรวจข้อมูลข้ามหน่วยงาน และคำนวณผลกระทบตามนโยบาย REPLACE_DATE...
          </p>
        </div>
      </CenteredModal>

      {/* =====================================================================
          Modal 2: สรุปผลการประมวลผลทุกหน่วยงาน
         ===================================================================== */}
      <CenteredModal
        open={activeModal === 'BATCH_RESULT' && Boolean(batchResultData)}
        onClose={() => setActiveModal('NONE')}
        size="lg"
        testId="hr-batch-result-modal"
        kickerText="ผลการประมวลผลตารางเวรทุกหน่วยงาน"
        title={`ประมวลผลสำเร็จ (Batch #${batchResultData?.batchRunId || ''})`}
        subtitle={`รอบเดือน ${formatThaiMonthTitle(selectedMonth)} · สรุปสถานะความพร้อมและผลกระทบก่อนยืนยัน`}
        closeLabel="ปิด"
        footer={
          (batchResultData?.summary?.readyCount ?? 0) > 0 && !overview?.periodClosed ? (
            <button
              type="button"
              onClick={() => {
                setConfirmError(null);
                setActiveModal('CONFIRM_PARTIAL');
              }}
              className="ent-btn-primary w-full sm:w-auto"
            >
              <ShieldCheck className="w-4 h-4" aria-hidden="true" />
              <span>
                ดำเนินการยืนยันข้อมูล ({batchResultData?.summary?.readyCount} หน่วยงาน)
              </span>
            </button>
          ) : undefined
        }
      >
        {batchResultData && (
          <div className="space-y-4">
            <MetricStrip
              columns={4}
              items={[
                {
                  label: 'พร้อมยืนยัน',
                  value: `${(batchResultData.summary.readyCount ?? 0).toLocaleString('th-TH')} หน่วยงาน`,
                  tone: 'success',
                },
                {
                  label: 'พบปัญหา',
                  value: `${(batchResultData.summary.issueCount ?? 0).toLocaleString('th-TH')} หน่วยงาน`,
                  tone: (batchResultData.summary.issueCount ?? 0) > 0 ? 'danger' : 'neutral',
                },
                {
                  label: 'ยังไม่ส่ง',
                  value: `${(batchResultData.summary.notSubmittedCount ?? 0).toLocaleString('th-TH')} หน่วยงาน`,
                  tone: 'warning',
                },
                {
                  label: 'ยืนยันแล้วก่อนหน้า',
                  value: `${(batchResultData.summary.confirmedCount ?? 0).toLocaleString('th-TH')} หน่วยงาน`,
                  tone: 'brand',
                },
              ]}
            />

            <div className="his-surface p-4 space-y-2.5">
              <div className="text-[13.5px] font-bold text-[var(--iw-text)]">
                สรุปผลกระทบต่อตารางเวรจริง (Impact Summary — นโยบาย REPLACE_DATE)
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[13px]">
                <div className="p-3 rounded-lg bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/25">
                  <div className="text-[var(--iw-text-secondary)] text-[12px]">รายการเวรใหม่</div>
                  <div className="font-mono font-bold text-[18px] text-[var(--iw-success-fg)] tabular-nums">
                    +{(batchResultData.impactSummary.newShiftsCount ?? 0).toLocaleString('th-TH')}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/25">
                  <div className="text-[var(--iw-text-secondary)] text-[12px]">แทนที่กะเดิม</div>
                  <div className="font-mono font-bold text-[18px] text-[var(--iw-warning-fg)] tabular-nums">
                    {(batchResultData.impactSummary.replacedShiftsCount ?? 0).toLocaleString('th-TH')}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)]">
                  <div className="text-[var(--iw-text-secondary)] text-[12px]">ตรงกับตารางเดิม</div>
                  <div className="font-mono font-bold text-[18px] text-[var(--iw-text)] tabular-nums">
                    {(batchResultData.impactSummary.unchangedCount ?? 0).toLocaleString('th-TH')}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25">
                  <div className="text-[var(--iw-text-secondary)] text-[12px]">ติดป้องกันเวลา</div>
                  <div className="font-mono font-bold text-[18px] text-[var(--iw-danger-fg)] tabular-nums">
                    {(batchResultData.impactSummary.protectedCount ?? 0).toLocaleString('th-TH')}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </CenteredModal>

      {/* =====================================================================
          Modal 3: รายละเอียดของหน่วยงาน (Department Detail Modal)
         ===================================================================== */}
      <CenteredModal
        open={activeModal === 'DEPT_DETAIL'}
        onClose={() => setActiveModal('NONE')}
        size="xl"
        testId="hr-dept-detail-modal"
        kickerText="รายละเอียดการส่งตารางเวรของหน่วยงาน"
        title={
          deptDetailData?.department
            ? `${deptDetailData.department.departmentName} (${deptDetailData.department.departmentCode})`
            : 'กำลังโหลดข้อมูล...'
        }
        subtitle={`รอบเดือน ${formatThaiMonthTitle(selectedMonth)}`}
        closeLabel="ปิด"
      >
        {deptDetailLoading ? (
          <TableLoadingSkeleton rows={5} cols={5} />
        ) : deptDetailData ? (
          <div className="space-y-4">
            {!deptDetailData.activeBatch ? (
              <div className="p-6 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] text-center space-y-1.5">
                <div className="font-bold text-[15px] text-[var(--iw-text)]">
                  หน่วยงานนี้ยังไม่ส่งข้อมูลตารางเวรในรอบเดือน {formatThaiMonthTitle(selectedMonth)}
                </div>
                <div className="text-[13px] text-[var(--iw-text-secondary)]">
                  จำนวนบุคลากรในหน่วยงาน: {(deptDetailData.department?.personnelCount ?? 0).toLocaleString('th-TH')} คน
                </div>
              </div>
            ) : (
              <>
                <div className="p-4 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] flex flex-wrap items-center justify-between gap-3 text-[13px]">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {renderHrSubmissionBadge(deptDetailData.activeBatch.status)}
                      {renderHrProcessingBadge(
                        deptDetailData.activeBatch.processingStatus,
                        deptDetailData.activeBatch.status
                      )}
                      <span className="font-mono text-[12px] text-[var(--iw-text-secondary)]">
                        Rev.{deptDetailData.activeBatch.revisionNo}
                      </span>
                    </div>
                    <div className="font-bold text-[var(--iw-text)] text-[14.5px]">
                      {deptDetailData.activeBatch.fileName}
                    </div>
                    <div className="text-[12px] text-[var(--iw-text-secondary)]">
                      ส่งโดย {deptDetailData.activeBatch.submittedByUsername} · เมื่อ{' '}
                      {deptDetailData.activeBatch.submittedAt
                        ? formatThaiDateTime(deptDetailData.activeBatch.submittedAt)
                        : '—'}
                    </div>
                  </div>
                  <div className="font-mono text-[12.5px] tabular-nums text-right space-y-0.5">
                    <div>
                      ผ่าน {deptDetailData.activeBatch.validRows} / {deptDetailData.activeBatch.totalRows} · ปัญหา{' '}
                      <span className="font-bold text-[var(--iw-danger-fg)]">
                        {deptDetailData.activeBatch.invalidRows}
                      </span>
                    </div>
                    <div className="text-[var(--iw-text-secondary)]">
                      ใหม่ +{deptDetailData.activeBatch.newShiftsCount} · แทนที่{' '}
                      {deptDetailData.activeBatch.replacedShiftsCount} · คงเดิม{' '}
                      {deptDetailData.activeBatch.unchangedCount}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="ent-tab-bar" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={deptDetailItemFilter === 'ALL'}
                      onClick={() => setDeptDetailItemFilter('ALL')}
                      className={`ent-tab-btn text-[12.5px] ${
                        deptDetailItemFilter === 'ALL' ? 'ent-tab-btn-active' : ''
                      }`}
                    >
                      ทั้งหมด ({(deptDetailData.items?.length ?? 0).toLocaleString('th-TH')})
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={deptDetailItemFilter === 'INVALID'}
                      onClick={() => setDeptDetailItemFilter('INVALID')}
                      className={`ent-tab-btn text-[12.5px] ${
                        deptDetailItemFilter === 'INVALID' ? 'ent-tab-btn-active' : ''
                      }`}
                    >
                      เฉพาะที่มีปัญหา ({deptDetailData.activeBatch.invalidRows.toLocaleString('th-TH')})
                    </button>
                  </div>
                </div>

                <div className="his-surface overflow-x-auto max-h-[340px]">
                  <table className="his-table">
                    <thead>
                      <tr>
                        <th>แถว</th>
                        <th>รหัส / ชื่อบุคลากร</th>
                        <th>วันที่</th>
                        <th>รหัสกะ</th>
                        <th>สถานะ</th>
                        <th>รายละเอียด</th>
                      </tr>
                    </thead>
                    <tbody>
                      {displayedDetailItems.length === 0 ? (
                        <TableEmptyState
                          colSpan={6}
                          title="ไม่พบรายการตามตัวกรอง"
                          description="ไม่มีรายการที่มีปัญหาในรอบส่งนี้"
                        />
                      ) : (
                        displayedDetailItems.map((it: any) => (
                          <tr
                            key={it.id}
                            className={!it.valid ? 'bg-[var(--iw-danger-soft)]/55' : undefined}
                          >
                            <td className="font-mono tabular-nums">{it.rowNumber}</td>
                            <td>
                              <div className="font-semibold text-[var(--iw-text)]">
                                {it.fullName || it.personId}
                              </div>
                              <div className="font-mono text-[12px] text-[var(--iw-text-secondary)]">
                                {it.personId}
                              </div>
                            </td>
                            <td className="font-mono tabular-nums whitespace-nowrap">
                              {/^\d{4}-\d{2}-\d{2}$/.test(it.workDate)
                                ? formatThaiDate(it.workDate)
                                : it.workDate}
                            </td>
                            <td className="font-mono font-bold text-[var(--iw-primary-deep)]">
                              {it.shiftCode}
                            </td>
                            <td>
                              <StatusBadge
                                tone={it.valid ? 'success' : 'danger'}
                                label={it.valid ? 'ผ่าน' : 'พบปัญหา'}
                                compact
                              />
                            </td>
                            <td className="text-[12.5px]">
                              {it.valid ? (
                                <span className="text-[var(--iw-text-secondary)]">
                                  {it.conflictAction === 'REPLACE_DATE'
                                    ? 'แทนที่กะเดิมของวันที่นี้'
                                    : it.conflictAction === 'UNCHANGED'
                                      ? 'ข้อมูลตรงกับตารางเดิม'
                                      : 'เพิ่มกะใหม่'}
                                </span>
                              ) : (
                                <span className="text-[var(--iw-danger-fg)] font-semibold">
                                  {it.errorMessage || it.errorCode || 'ข้อมูลไม่ถูกต้อง'}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        ) : null}
      </CenteredModal>

      {/* =====================================================================
          Modal 4: ยืนยันข้อมูลบางส่วนที่พร้อม (Partial Department Confirmation)
         ===================================================================== */}
      <CenteredModal
        open={activeModal === 'CONFIRM_PARTIAL'}
        onClose={() => !confirmingBatch && setActiveModal('NONE')}
        disableClose={confirmingBatch}
        size="lg"
        testId="hr-confirm-partial-modal"
        kickerText="Partial Department Confirmation · REPLACE_DATE"
        title="ยืนยันนำเข้าข้อมูลตารางเวรหน่วยงานที่พร้อม"
        subtitle={`รอบเดือน ${formatThaiMonthTitle(selectedMonth)} — ยืนยันเฉพาะหน่วยงานที่ HR ตรวจผ่านแล้วโดยไม่ต้องรอทุกหน่วยงาน`}
        closeLabel="ยกเลิก"
        footer={
          <button
            type="button"
            disabled={
              confirmingBatch ||
              readyCount === 0 ||
              !overview?.latestBatchRunId ||
              Boolean(overview?.periodClosed)
            }
            onClick={() => void handleConfirmReadyDepartments()}
            className="ent-btn-primary w-full sm:w-auto"
          >
            {confirmingBatch ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            )}
            <span>
              {confirmingBatch
                ? 'กำลังบันทึกเข้าตารางเวร...'
                : `ยืนยัน ${readyCount.toLocaleString('th-TH')} หน่วยงาน`}
            </span>
          </button>
        }
      >
        <div className="space-y-4">
          {confirmError && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/30 text-[var(--iw-danger-fg)] text-[13px] font-medium flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{confirmError}</span>
            </div>
          )}

          {!overview?.latestBatchRunId && (
            <div className="p-3.5 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/30 text-[var(--iw-warning-fg)] text-[13px] flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                กรุณากดปุ่ม <strong>&ldquo;ประมวลผลทุกหน่วยงาน&rdquo;</strong> เพื่อตรวจสอบข้อมูลและสร้างรอบประมวลผลก่อนกดยืนยันข้อมูล
              </span>
            </div>
          )}

          {/* Status Breakdown Matrix (All Statuses Explicitly Displayed) */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-[12.5px]">
            <div className="p-3 rounded-xl bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/30">
              <div className="text-[var(--iw-success-fg)] font-semibold">พร้อมยืนยัน</div>
              <div className="font-mono font-bold text-[20px] text-[var(--iw-success-fg)] tabular-nums mt-0.5">
                {summary?.readyCount ?? 0}
              </div>
              <div className="text-[var(--iw-text-secondary)]">จะนำเข้าทันที</div>
            </div>
            <div className="p-3 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/30">
              <div className="text-[var(--iw-warning-fg)] font-semibold">ยังไม่ส่ง</div>
              <div className="font-mono font-bold text-[20px] text-[var(--iw-warning-fg)] tabular-nums mt-0.5">
                {summary?.notSubmittedCount ?? 0}
              </div>
              <div className="text-[var(--iw-text-secondary)]">ข้ามในรอบนี้</div>
            </div>
            <div className="p-3 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/30">
              <div className="text-[var(--iw-danger-fg)] font-semibold">พบปัญหา</div>
              <div className="font-mono font-bold text-[20px] text-[var(--iw-danger-fg)] tabular-nums mt-0.5">
                {summary?.issueCount ?? 0}
              </div>
              <div className="text-[var(--iw-text-secondary)]">ข้ามในรอบนี้</div>
            </div>
            <div className="p-3 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)]">
              <div className="text-[var(--iw-text-secondary)] font-semibold">รอ HR ประมวลผล</div>
              <div className="font-mono font-bold text-[20px] text-[var(--iw-text)] tabular-nums mt-0.5">
                {summary?.pendingHrCount ?? 0}
              </div>
              <div className="text-[var(--iw-text-secondary)]">ต้องประมวลผลก่อน</div>
            </div>
            <div className="p-3 rounded-xl bg-[var(--iw-primary-soft)] border border-[var(--iw-primary)]/25">
              <div className="text-[var(--iw-primary-deep)] font-semibold">ยืนยันแล้วก่อนหน้า</div>
              <div className="font-mono font-bold text-[20px] text-[var(--iw-primary-deep)] tabular-nums mt-0.5">
                {summary?.confirmedCount ?? 0}
              </div>
              <div className="text-[var(--iw-text-secondary)]">บันทึกแล้ว</div>
            </div>
          </div>

          {/* Ready Departments List */}
          <div className="his-surface p-4 space-y-2">
            <div className="text-[13.5px] font-bold text-[var(--iw-text)]">
              รายชื่อหน่วยงานที่จะยืนยันในรอบนี้ ({readyDepartmentsList.length.toLocaleString('th-TH')} หน่วยงาน)
            </div>
            {readyDepartmentsList.length === 0 ? (
              <p className="text-[13px] text-[var(--iw-text-secondary)]">
                ไม่มีหน่วยงานที่อยู่ในสถานะ &ldquo;พร้อมยืนยัน&rdquo; ในขณะนี้
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {readyDepartmentsList.map((d) => (
                  <StatusBadge
                    key={d.departmentCode}
                    tone="success"
                    label={`${d.departmentName} (${d.activeBatch?.validRows ?? 0} รายการ)`}
                    compact
                  />
                ))}
              </div>
            )}
          </div>

          {/* Impact Summary & Safeguard Note */}
          {overview?.latestImpactSummary && (
            <div className="p-4 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-2 text-[13px]">
              <div className="font-bold text-[var(--iw-text)] flex items-center gap-2">
                <Info className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                <span>สรุปผลกระทบต่อตารางเวรเดิม (REPLACE_DATE)</span>
              </div>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1 font-mono tabular-nums text-[12.5px]">
                <span className="text-[var(--iw-success-fg)] font-bold">
                  เพิ่มใหม่: +{overview.latestImpactSummary.newShiftsCount.toLocaleString('th-TH')}
                </span>
                <span className="text-[var(--iw-warning-fg)] font-bold">
                  แทนที่กะเดิม: {overview.latestImpactSummary.replacedShiftsCount.toLocaleString('th-TH')}
                </span>
                <span className="text-[var(--iw-text-secondary)]">
                  ตรงกับของเดิม: {overview.latestImpactSummary.unchangedCount.toLocaleString('th-TH')}
                </span>
                <span className="text-[var(--iw-danger-fg)]">
                  ติดป้องกัน: {overview.latestImpactSummary.protectedCount.toLocaleString('th-TH')}
                </span>
              </div>
              <p className="text-[12px] text-[var(--iw-text-secondary)] leading-relaxed">
                ระบบจะยกเลิกและแทนที่เฉพาะกะเดิมของบุคลากรและวันที่ที่มีอยู่ในไฟล์ที่ส่ง พร้อมบันทึกประวัติการยกเลิกทุกครั้ง และ{' '}
                <strong>จะไม่ปิดรอบเดือนเวลาปฏิบัติงานโดยอัตโนมัติ</strong> (เพื่อให้หน่วยงานที่เหลือยังส่งตามมาได้)
              </p>
            </div>
          )}
        </div>
      </CenteredModal>

      {/* =====================================================================
          Modal 5: ยืนยันสำเร็จ
         ===================================================================== */}
      <CenteredModal
        open={activeModal === 'CONFIRM_SUCCESS' && Boolean(confirmSuccessData)}
        onClose={() => setActiveModal('NONE')}
        size="md"
        testId="hr-confirm-success-modal"
        kickerText="บันทึกข้อมูลเข้าตารางเวรจริงสำเร็จ"
        title="ยืนยันข้อมูลตารางเวรเรียบร้อยแล้ว"
        closeLabel="ปิดหน้าต่าง"
      >
        {confirmSuccessData && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 p-4 rounded-xl bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/30">
              <CheckCircle2 className="w-6 h-6 text-[var(--iw-success-fg)] shrink-0" aria-hidden="true" />
              <div className="text-[14px] font-bold text-[var(--iw-success-fg)]">
                นำเข้าตารางเวรสำเร็จ {(confirmSuccessData.confirmedDepartmentsCount ?? 0).toLocaleString('th-TH')} หน่วยงาน
              </div>
            </div>
            <dl className="his-surface divide-y divide-[var(--iw-border)] text-[13.5px]">
              <div className="p-3.5 flex justify-between gap-4">
                <dt className="text-[var(--iw-text-secondary)]">รายการที่นำเข้า / ตรวจสอบผ่าน</dt>
                <dd className="font-mono font-bold tabular-nums">
                  {(
                    (confirmSuccessData.newShiftsCount ?? 0) +
                    (confirmSuccessData.replacedShiftsCount ?? 0) +
                    (confirmSuccessData.unchangedCount ?? 0)
                  ).toLocaleString('th-TH')}{' '}
                  รายการ
                </dd>
              </div>
              <div className="p-3.5 flex justify-between gap-4">
                <dt className="text-[var(--iw-text-secondary)]">เพิ่มกะใหม่ / แทนที่กะเดิม</dt>
                <dd className="font-mono font-bold tabular-nums">
                  +{(confirmSuccessData.newShiftsCount ?? 0).toLocaleString('th-TH')} / แทนที่{' '}
                  {(confirmSuccessData.replacedShiftsCount ?? 0).toLocaleString('th-TH')}
                </dd>
              </div>
              <div className="p-3.5 flex justify-between gap-4">
                <dt className="text-[var(--iw-text-secondary)]">หน่วยงานที่ข้ามในรอบนี้ (ยังไม่ส่ง / พบปัญหา)</dt>
                <dd className="font-mono tabular-nums text-[var(--iw-text-secondary)]">
                  {confirmSuccessData.skippedNotSubmittedCount ?? 0} /{' '}
                  {confirmSuccessData.skippedIssueCount ?? 0} หน่วยงาน
                </dd>
              </div>
            </dl>
          </div>
        )}
      </CenteredModal>

      {/* =====================================================================
          Modal 6: ดูรายชื่อหน่วยงานในประวัติรอบยืนยัน HR
         ===================================================================== */}
      <CenteredModal
        open={activeModal === 'HISTORY_RUN_DETAIL' && Boolean(selectedHistoryRun)}
        onClose={() => setActiveModal('NONE')}
        size="md"
        testId="hr-history-run-detail-modal"
        kickerText="รายละเอียดรอบการยืนยันตารางเวร"
        title={selectedHistoryRun ? `รอบยืนยัน #${selectedHistoryRun.id}` : ''}
        subtitle={
          selectedHistoryRun?.confirmedAt
            ? `ยืนยันเมื่อ ${formatThaiDateTime(selectedHistoryRun.confirmedAt)} โดย ${selectedHistoryRun.triggeredBy}`
            : undefined
        }
        closeLabel="ปิด"
      >
        {selectedHistoryRun && (
          <div className="space-y-4 text-[13.5px]">
            <div className="his-surface p-4 space-y-2">
              <div className="font-bold text-[var(--iw-text)]">
                หน่วยงานที่ยืนยันสำเร็จ ({selectedHistoryRun.departmentsConfirmed} หน่วยงาน)
              </div>
              <div className="flex flex-wrap gap-2">
                {(selectedHistoryRun.summary?.confirmedDepartments || []).length > 0 ? (
                  (selectedHistoryRun.summary?.confirmedDepartments || []).map((cd: any) => (
                    <StatusBadge
                      key={cd.departmentCode}
                      tone="success"
                      label={`${cd.departmentName} (Rev.${cd.revisionNo})`}
                      compact
                    />
                  ))
                ) : (
                  <span className="text-[var(--iw-text-secondary)]">
                    ยืนยันแล้ว {selectedHistoryRun.departmentsConfirmed} หน่วยงาน
                  </span>
                )}
              </div>
            </div>
          </div>
        )}
      </CenteredModal>
    </div>
  );
}
