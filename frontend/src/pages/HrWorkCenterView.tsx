/**
 * ============================================================================
 * หน้า: ศูนย์ปฏิบัติการ HR รายวัน (Unified Daily HR Work Center) (B4)
 * ไฟล์: frontend/src/pages/HrWorkCenterView.tsx
 * ============================================================================
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  RefreshCw,
  ArrowRight,
  Bookmark,
  Trash2,
  Lock,
  ShieldCheck,
  Radio,
  Search,
  X,
} from 'lucide-react';
import { apiRequest, ApiClientError, type UserRole } from '../services/api.ts';
import { AttendanceStatusText, ErrorBanner, ReviewStatusLabel } from '../components/StatusText.tsx';
import {
  PageHeader,
  SectionHeader,
  MetricCard,
  StatusBadge,
  TableEmptyState,
  TableLoadingSkeleton,
  TablePaginationBar,
  WorkDateHolidayCell,
  IconActionButton,
  type PageSizeOption,
} from '../components/common/SharedComponents.tsx';
import { useToast } from '../components/common/ToastContext.tsx';
import { PageHelpAction } from '../components/common/ContextualHelp.tsx';
import type { NavViewKey } from '../components/layout/Sidebar.tsx';
import { useEffectiveDatePolicy } from '../hooks/useEffectiveDatePolicy.ts';
import {
  formatThaiDate,
  formatThaiDateTime,
  getCurrentBangkokDateParts,
  getFiscalYearBeForDate,
  resolveFiscalYearRange,
} from '../utils/thaiFormat.ts';
import { HrAttendanceView } from './HrAttendanceView.tsx';
import { MonthlyClosingView } from './MonthlyClosingView.tsx';

export type QueueBucketTab = 'URGENT' | 'TODAY' | 'PENDING' | 'COMPLETED' | 'ALL';

export interface WorkCenterBucketCounts {
  URGENT: number;
  TODAY: number;
  PENDING: number;
  COMPLETED: number;
  ALL: number;
}

export const QUEUE_TAB_LABELS: Record<QueueBucketTab, string> = {
  URGENT: 'เร่งด่วน',
  TODAY: 'วันนี้',
  PENDING: 'รอ HR ตรวจ',
  COMPLETED: 'เสร็จสิ้นแล้ว',
  ALL: 'ทั้งหมด',
};

export function buildWorkCenterTabItems(bucketCounts: WorkCenterBucketCounts): Array<{
  key: QueueBucketTab;
  label: string;
  count: number;
}> {
  return [
    { key: 'URGENT', label: QUEUE_TAB_LABELS.URGENT, count: bucketCounts.URGENT ?? 0 },
    { key: 'TODAY', label: QUEUE_TAB_LABELS.TODAY, count: bucketCounts.TODAY ?? 0 },
    { key: 'PENDING', label: QUEUE_TAB_LABELS.PENDING, count: bucketCounts.PENDING ?? 0 },
    { key: 'COMPLETED', label: QUEUE_TAB_LABELS.COMPLETED, count: bucketCounts.COMPLETED ?? 0 },
    { key: 'ALL', label: QUEUE_TAB_LABELS.ALL, count: bucketCounts.ALL ?? 0 },
  ];
}

interface FilterPreset {
  id: string;
  name: string;
  department: string;
}

const PRESET_STORAGE_KEY = 'sam_att_hr_work_center_presets_v1';

export function HrWorkCenterView({
  userRole,
  onNavigate,
  embedded = false,
}: {
  userRole?: UserRole;
  onNavigate?: (view: NavViewKey) => void;
  embedded?: boolean;
}) {
  const initialBkk = useMemo(() => getCurrentBangkokDateParts(), []);
  const effectivePolicy = useEffectiveDatePolicy();
  const toast = useToast();
  const activeFyBe = Math.max(
    effectivePolicy.initialFiscalYearBe,
    getFiscalYearBeForDate(initialBkk.todayYmd)
  );

  const [workspaceETab, setWorkspaceETab] = useState<'WORK_CENTER' | 'REVIEW' | 'CLOSING'>(
    'WORK_CENTER'
  );
  const [targetDate, setTargetDate] = useState(initialBkk.todayYmd);
  const [dateFrom, setDateFrom] = useState(initialBkk.monthStartYmd);
  const [dateTo, setDateTo] = useState(initialBkk.todayYmd);
  const [department, setDepartment] = useState('');
  const [activeTab, setActiveTab] = useState<QueueBucketTab>('URGENT');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const [departments, setDepartments] = useState<string[]>([]);
  const [presets, setPresets] = useState<FilterPreset[]>(() => {
    try {
      const raw = localStorage.getItem(PRESET_STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });
  const [presetName, setPresetName] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [data, setData] = useState<any>(null);

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSizeOption>(25);

  const abortControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    const trimmed = search.trim();
    if (!trimmed) {
      setDebouncedSearch('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedSearch(trimmed);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    apiRequest<{ items?: any[] }>('/personnel')
      .then((res) => {
        if (cancelled) return;
        const set = new Set<string>();
        for (const p of res.items || []) {
          if (p.department_name) set.add(String(p.department_name));
        }
        setDepartments(Array.from(set).sort((a, b) => a.localeCompare(b, 'th')));
      })
      .catch(() => {
        // non-blocking
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loadOverview = useCallback(async () => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const reqSeq = ++requestSeqRef.current;

    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        date: targetDate,
        dateFrom,
        dateTo,
        tab: activeTab,
        page: String(page),
        pageSize: String(pageSize),
        ...(department ? { department } : {}),
        ...(debouncedSearch ? { search: debouncedSearch } : {}),
      });
      const res = await apiRequest(`/hr-work-center/overview?${qs.toString()}`, {
        signal: controller.signal,
      });
      if (controller.signal.aborted || reqSeq !== requestSeqRef.current) return;
      setData(res);
      if (typeof res?.page === 'number' && res.page !== page) {
        setPage(res.page);
      }
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof Error && err.name === 'AbortError') ||
        reqSeq !== requestSeqRef.current
      ) {
        return;
      }
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถโหลดข้อมูลศูนย์ปฏิบัติการ HR ได้' });
      }
    } finally {
      if (reqSeq === requestSeqRef.current && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [targetDate, dateFrom, dateTo, department, activeTab, debouncedSearch, page, pageSize]);

  useEffect(() => {
    void loadOverview();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadOverview]);

  useEffect(() => {
    const handleRefreshEvent = () => {
      void loadOverview();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void loadOverview();
      }
    };
    window.addEventListener('sam-att:attendance-updated', handleRefreshEvent);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('sam-att:attendance-updated', handleRefreshEvent);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [loadOverview]);

  function handleSavePreset() {
    const label = presetName.trim() || department || 'ตัวกรองทั้งหมด';
    const next: FilterPreset[] = [
      { id: `${Date.now()}`, name: label, department },
      ...presets.slice(0, 5),
    ];
    setPresets(next);
    setPresetName('');
    try {
      localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
    toast.showSuccess(`บันทึกมุมมอง "${label}" แล้ว`);
  }

  function handleDeletePreset(id: string) {
    const next = presets.filter((p) => p.id !== id);
    setPresets(next);
    try {
      localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }

  const overview = data?.overview;
  const bucketCounts: WorkCenterBucketCounts = data?.bucketCounts || {
    URGENT: 0,
    TODAY: 0,
    PENDING: 0,
    COMPLETED: 0,
    ALL: 0,
  };
  const filteredBucketCounts: WorkCenterBucketCounts = data?.filteredBucketCounts || bucketCounts;
  const pagedQueue: any[] = data?.queueItems || [];
  const totalItems: number =
    typeof data?.totalItems === 'number' ? data.totalItems : pagedQueue.length;
  const serverPage: number = typeof data?.page === 'number' ? data.page : page;
  const activeTabLabel = QUEUE_TAB_LABELS[activeTab];
  const activeSearchTerm = debouncedSearch.trim();
  const activeTabUnfilteredTotal = bucketCounts[activeTab] ?? 0;
  const tabItems = buildWorkCenterTabItems(bucketCounts);

  return (
    <div className="space-y-6">
      {!embedded ? (
        <PageHeader
          category="บริหารเวลาปฏิบัติงาน"
          title="ศูนย์ปฏิบัติการ HR รายวัน"
          subtitle="รวมสถานะการลงเวลาประจำวัน คิวงานเร่งด่วน การตรวจสอบรับรองผล และการปิดรอบเวลาประจำเดือนไว้ในจุดเดียว"
          actions={
            <>
              <PageHelpAction
                guideKey={
                  workspaceETab === 'REVIEW'
                    ? 'attendanceReview'
                    : workspaceETab === 'CLOSING'
                      ? 'monthlyClosing'
                      : 'hrWorkCenter'
                }
                userRole={userRole}
                onNavigate={onNavigate}
              />
              {workspaceETab === 'WORK_CENTER' && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={loadOverview}
                  className="ent-btn-primary"
                >
                  <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                  <span>รีเฟรชศูนย์ปฏิบัติการ</span>
                </button>
              )}
            </>
          }
        />
      ) : (
        workspaceETab === 'WORK_CENTER' && (
          <div className="his-surface px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[14px] font-bold text-[var(--iw-text)]">
                ตรวจสอบและรับรองข้อมูลปฏิบัติงาน
              </div>
              <div className="text-[12px] text-[var(--iw-text-muted)]">
                สลับดูคิวงานเร่งด่วนรายวันหรือหน้าจอตรวจสอบและรับรองเวลา
              </div>
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={loadOverview}
              className="ent-btn-primary h-9 px-3.5 text-[13px]"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              <span>รีเฟรชคิวงาน</span>
            </button>
          </div>
        )
      )}

      <div
        data-testid="workspace-e-tabs"
        role="tablist"
        aria-label="ขั้นตอนศูนย์ปฏิบัติการ HR และปิดรอบ"
        className="ent-tab-bar"
      >
        <button
          type="button"
          role="tab"
          aria-selected={workspaceETab === 'WORK_CENTER'}
          onClick={() => setWorkspaceETab('WORK_CENTER')}
          className={`ent-tab-btn whitespace-nowrap ${
            workspaceETab === 'WORK_CENTER' ? 'ent-tab-btn-active' : ''
          }`}
        >
          1. ศูนย์ปฏิบัติงาน HR รายวัน
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={workspaceETab === 'REVIEW'}
          onClick={() => setWorkspaceETab('REVIEW')}
          className={`ent-tab-btn whitespace-nowrap ${
            workspaceETab === 'REVIEW' ? 'ent-tab-btn-active' : ''
          }`}
        >
          2. ตรวจสอบและรับรองข้อมูล
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={workspaceETab === 'CLOSING'}
          onClick={() => setWorkspaceETab('CLOSING')}
          className={`ent-tab-btn whitespace-nowrap ${
            workspaceETab === 'CLOSING' ? 'ent-tab-btn-active' : ''
          }`}
        >
          3. ปิดรอบลงเวลาประจำเดือน
        </button>
      </div>

      {workspaceETab === 'REVIEW' ? (
        <HrAttendanceView
          embedded
          mode="review"
          userRole={userRole}
          onNavigate={onNavigate}
          initialFilter={{
            periodMode: 'CUSTOM',
            customFrom: dateFrom,
            customTo: dateTo,
            department,
          }}
        />
      ) : workspaceETab === 'CLOSING' ? (
        <MonthlyClosingView embedded userRole={userRole} onNavigate={onNavigate} />
      ) : (
        <>

      {/* Governance Readiness Strip */}
      {data && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="his-surface p-4 flex items-start gap-3">
            <Lock
              className={`w-5 h-5 shrink-0 mt-0.5 ${
                data.periodStatus?.closed ? 'text-[var(--iw-danger-fg)]' : 'text-[var(--iw-success-fg)]'
              }`}
            />
            <div className="min-w-0">
              <div className="text-[12px] text-[var(--iw-text-secondary)]">สถานะรอบบัญชีเดือนปัจจุบัน</div>
              <div className="font-bold text-[14.5px] text-[var(--iw-text)] mt-0.5 flex items-center gap-2">
                <span className="font-mono">{data.periodStatus?.periodYm}</span>
                <StatusBadge
                  tone={data.periodStatus?.closed ? 'danger' : 'success'}
                  label={data.periodStatus?.closed ? 'ปิดรอบแล้ว (CLOSED)' : data.periodStatus?.status || 'OPEN'}
                  compact
                />
              </div>
            </div>
          </div>

          <div className="his-surface p-4 flex items-start gap-3">
            <Radio className="w-5 h-5 text-[var(--iw-primary)] shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="text-[12px] text-[var(--iw-text-secondary)]">การดึงข้อมูลเครื่องสแกนล่าสุด</div>
              <div className="font-semibold text-[13.5px] text-[var(--iw-text)] mt-0.5">
                {data.lastScannerSync
                  ? `${data.lastScannerSync.status} · ${formatThaiDateTime(data.lastScannerSync.completed_at)}`
                  : 'ยังไม่มีประวัติซิงก์ในระบบ'}
              </div>
            </div>
          </div>

          <div className="his-surface p-4 flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-[var(--iw-primary-deep)] shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="text-[12px] text-[var(--iw-text-secondary)]">สถานะการส่งข้อมูล HOSOffice</div>
              <div className="font-semibold text-[13px] text-[var(--iw-primary-deep)] mt-0.5">
                {data.hosofficePreviewReadiness?.modeLabelThai}
              </div>
              <div className="text-[12px] text-[var(--iw-text-secondary)] font-mono tabular-nums mt-0.5">
                รับรองแล้ว {data.hosofficePreviewReadiness?.approvedRecordsInRange ?? 0} รายการ
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Filter & Preset Controls */}
      <section className="his-surface p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="ent-label">วันที่ติดตามสถานะวันนี้</label>
            <input
              type="date"
              value={targetDate}
              onChange={(e) => {
                setTargetDate(e.target.value);
                setPage(1);
              }}
              className="ent-input font-mono tabular-nums w-full"
            />
          </div>
          <div>
            <label className="ent-label">คิวงานตั้งแต่วันที่</label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              className="ent-input font-mono tabular-nums w-full"
            />
          </div>
          <div>
            <label className="ent-label">ถึงวันที่</label>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
              className="ent-input font-mono tabular-nums w-full"
            />
          </div>
          <div>
            <label className="ent-label">หน่วยงาน / กลุ่มงาน</label>
            <select
              value={department}
              onChange={(e) => {
                setDepartment(e.target.value);
                setPage(1);
              }}
              className="ent-input w-full"
            >
              <option value="">ทุกหน่วยงาน</option>
              {departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--iw-border)]">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const fyRange = resolveFiscalYearRange(activeFyBe);
                const guardedFrom =
                  effectivePolicy.hidePreEffectiveData && fyRange.dateFrom < effectivePolicy.effectiveDate
                    ? effectivePolicy.effectiveDate
                    : fyRange.dateFrom;
                setDateFrom(guardedFrom);
                setDateTo(fyRange.dateTo < guardedFrom ? guardedFrom : fyRange.dateTo);
                setPage(1);
              }}
              className="px-2.5 py-1 rounded-md border border-[var(--iw-primary)]/30 bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] text-[12px] font-semibold cursor-pointer"
            >
              ทั้งปีงบประมาณ {activeFyBe}
            </button>
            <span className="text-[11.5px] text-[var(--iw-text-secondary)]">
              วันเริ่มใช้งานระบบจริง: <strong className="text-[var(--iw-text)]">{effectivePolicy.effectiveDateThaiLabel}</strong>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] font-semibold text-[var(--iw-text-secondary)]">มุมมองที่บันทึกไว้:</span>
            {presets.length === 0 ? (
              <span className="text-[12px] text-[var(--iw-text-secondary)]">ยังไม่มีมุมมองที่บันทึก</span>
            ) : (
              presets.map((p) => (
                <div
                  key={p.id}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface-subtle)] px-2.5 py-1 text-[12px]"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setDepartment(p.department);
                      setPage(1);
                    }}
                    className="font-semibold text-[var(--iw-primary-deep)] hover:underline cursor-pointer"
                  >
                    {p.name}
                  </button>
                  <button
                    type="button"
                    aria-label={`ลบมุมมอง ${p.name}`}
                    onClick={() => handleDeletePreset(p.id)}
                    className="text-[var(--iw-text-secondary)] hover:text-[var(--iw-danger-fg)] cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))
            )}
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              placeholder="ตั้งชื่อมุมมอง..."
              className="ent-input h-8 text-[12.5px] w-40"
            />
            <button
              type="button"
              onClick={handleSavePreset}
              className="ent-btn-secondary h-8 px-3 text-[12.5px]"
            >
              <Bookmark className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
              <span>บันทึกตัวกรอง</span>
            </button>
          </div>
        </div>
      </section>

      <ErrorBanner error={error} onRetry={loadOverview} />

      {overview && (
        <section
          aria-label="ตัวชี้วัดศูนย์ปฏิบัติการ HR"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4"
        >
          <MetricCard
            label="เวรวันนี้ทั้งหมด"
            value={Number(overview.scheduledToday ?? 0)}
            unit="เวร"
            subtitle={`กำลังปฏิบัติงาน ${overview.inProgress} เวร`}
            tone="brand"
            active={activeTab === 'TODAY'}
            onClick={() => {
              setActiveTab((prev) => (prev === 'TODAY' ? 'ALL' : 'TODAY'));
              setPage(1);
            }}
            actionLabel="กรองคิววันนี้"
          />
          <MetricCard
            label="สแกนครบถ้วนวันนี้"
            value={Number(overview.completed ?? 0)}
            unit="เวร"
            subtitle={`มาสายวันนี้ ${overview.late} เวร`}
            tone="success"
            active={activeTab === 'COMPLETED'}
            onClick={() => {
              setActiveTab((prev) => (prev === 'COMPLETED' ? 'ALL' : 'COMPLETED'));
              setPage(1);
            }}
            actionLabel="ดูรายการเสร็จสิ้น"
          />
          <MetricCard
            label="ขาดสแกน / ไม่ครบวันนี้"
            value={Number(overview.missingScan ?? 0)}
            unit="เวร"
            subtitle={`ข้อมูลไม่สมบูรณ์ ${overview.incompleteData} รายการ`}
            tone={overview.missingScan > 0 ? 'danger' : 'success'}
            onClick={onNavigate ? () => onNavigate('completeness') : undefined}
            actionLabel={onNavigate ? 'ตรวจสอบ' : undefined}
          />
          <MetricCard
            label="คิวรอ HR ตรวจสอบ"
            value={Number(overview.pendingReview ?? 0)}
            unit="รายการ"
            subtitle={`สแกนเข้าเดือนปิดรอบ ${overview.lateScanReviewRequiredCount}`}
            tone={overview.pendingReview > 0 ? 'warning' : 'success'}
            active={activeTab === 'PENDING'}
            onClick={() => {
              setActiveTab((prev) => (prev === 'PENDING' ? 'URGENT' : 'PENDING'));
              setPage(1);
            }}
            actionLabel="กรองคิวรอตรวจ"
          />
          <MetricCard
            label="สแกนยังไม่ผูก / ซ้ำซ้อน"
            value={Number(overview.unmatchedRawScans ?? 0) + Number(overview.conflictRawScans ?? 0)}
            unit="สแกน"
            subtitle={`ไม่พบ ${overview.unmatchedRawScans} · ซ้ำ ${overview.conflictRawScans}`}
            tone={
              overview.unmatchedRawScans + overview.conflictRawScans > 0 ? 'danger' : 'success'
            }
            onClick={onNavigate ? () => onNavigate('personnel') : undefined}
            actionLabel={onNavigate ? 'จับคู่รหัส' : undefined}
          />
        </section>
      )}

      {/* Priority Queue Switcher & Table */}
      <div className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="ent-tab-bar" role="tablist" aria-label="จัดลำดับความสำคัญคิวงาน HR">
            {tabItems.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={activeTab === t.key}
                onClick={() => {
                  setActiveTab(t.key);
                  setPage(1);
                }}
                className={`ent-tab-btn ${activeTab === t.key ? 'ent-tab-btn-active' : ''}`}
              >
                <span>{t.label}</span>
                <span className="font-mono text-[12px] tabular-nums opacity-85">({t.count})</span>
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-[var(--iw-text-secondary)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              aria-label="ค้นหาในคิวงาน HR"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="ค้นหาชื่อ รหัส หรือสาเหตุ..."
              className="ent-input ent-input-with-icon pr-9 w-full"
            />
            {search && (
              <button
                type="button"
                aria-label="ล้างคำค้นหา"
                onClick={() => {
                  setSearch('');
                  setDebouncedSearch('');
                  setPage(1);
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)] p-0.5 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        <div className="ent-table-wrapper">
          <div className="px-5 py-4 border-b border-[var(--iw-border)] bg-[var(--iw-surface)] space-y-2">
            <SectionHeader
              title={
                activeSearchTerm
                  ? `ผลการค้นหา "${activeSearchTerm}" — ${activeTabLabel} (${totalItems} รายการ จากทั้งหมด ${activeTabUnfilteredTotal} รายการในแท็บนี้)`
                  : `คิวงานที่ต้องดำเนินการ — ${activeTabLabel} (${totalItems} รายการ)`
              }
              subtitle="กดปุ่มทางขวาเพื่อเปิดหน้าตรวจสอบหรือบันทึกหมายเหตุสำหรับรายการนั้นได้ทันที"
            />
            {activeSearchTerm && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] px-3 py-2 text-[12.5px] text-[var(--iw-primary-deep)]">
                <span className="font-mono tabular-nums">
                  พบตรงคำค้นหาทุกแท็บรวม {filteredBucketCounts.ALL} รายการ (เร่งด่วน{' '}
                  {filteredBucketCounts.URGENT} · วันนี้ {filteredBucketCounts.TODAY} · รอ HR ตรวจ{' '}
                  {filteredBucketCounts.PENDING} · เสร็จสิ้น {filteredBucketCounts.COMPLETED})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setDebouncedSearch('');
                    setPage(1);
                  }}
                  className="text-[12px] font-semibold text-[var(--iw-primary)] hover:underline cursor-pointer"
                >
                  ล้างคำค้นหา
                </button>
              </div>
            )}
          </div>

          {loading ? (
            <TableLoadingSkeleton rows={6} cols={6} />
          ) : (
            <div className="overflow-x-auto">
              <table className="his-table">
                <thead>
                  <tr>
                    <th>วันที่</th>
                    <th>บุคลากร</th>
                    <th>กะ</th>
                    <th>สถานะ</th>
                    <th>ตรวจ HR</th>
                    <th>สาเหตุ</th>
                    <th className="text-right">ตรวจ</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedQueue.length === 0 ? (
                    <TableEmptyState
                      colSpan={7}
                      title={
                        activeSearchTerm
                          ? `ไม่พบรายการในหมวด "${activeTabLabel}" ที่ตรงกับ "${activeSearchTerm}"`
                          : `ไม่มีรายการคิวงานในหมวด "${activeTabLabel}"`
                      }
                    />
                  ) : (
                    pagedQueue.map((item) => (
                      <tr key={`${item.attendanceId}-${item.workDate}`}>
                        <td className="whitespace-nowrap">
                          <WorkDateHolidayCell
                            workDate={item.workDate}
                            personId={item.personId}
                            departmentName={item.departmentName}
                            compact
                          />
                        </td>
                        <td>
                          <div className="font-semibold text-[var(--iw-text)]">{item.fullName}</div>
                          <div className="text-[11.5px] text-[var(--iw-text-secondary)]">
                            <span className="font-mono">{item.personId}</span> · {item.departmentName}
                          </div>
                        </td>
                        <td className="font-mono text-[var(--iw-text)] whitespace-nowrap">{item.shiftCode || '—'}</td>
                        <td>
                          <AttendanceStatusText status={item.status} compact />
                        </td>
                        <td>
                          <ReviewStatusLabel status={item.reviewStatus} compact />
                        </td>
                        <td className="text-[12.5px] text-[var(--iw-text)]">{item.reasonThai}</td>
                        <td className="text-right">
                          {onNavigate && (
                            <IconActionButton
                              icon={<ArrowRight className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />}
                              label="เปิดหน้าตรวจสอบรายการนี้"
                              onClick={() => onNavigate((item.targetView as NavViewKey) || 'attendanceReview')}
                            />
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          <TablePaginationBar
            currentPage={serverPage}
            pageSize={pageSize}
            totalItems={totalItems}
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
          />
        </div>
      </div>
        </>
      )}
    </div>
  );
}
