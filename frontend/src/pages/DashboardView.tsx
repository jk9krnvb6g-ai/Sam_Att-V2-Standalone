/**
 * ============================================================================
 * หน้าแดชบอร์ดภาพรวมองค์กร — Executive Workspace (Master Hotfix #02 Phase 3.1)
 * ไฟล์: frontend/src/pages/DashboardView.tsx
 * ============================================================================
 * โครงสร้าง 5 แถวมาตรฐาน:
 * - Row 1: PageHeader + Period & Department FilterBar
 * - Row 2: 5 Prominent KPI MetricCards (count-up เฉพาะตัวเลขจริงจาก API)
 * - Row 3: Attendance Trend / Department Comparison Chart (7 cols) + ActionCenter (5 cols)
 * - Row 4: Department Summary Table (7 cols) + Attendance Status Distribution (5 cols)
 * - Row 5: System Operational Status + Recent Activity Timeline (ข้อมูลจริงเท่านั้น)
 * - Row 6: Personnel Attendance Ranking Table & Drill-Down Modal
 */
import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  RefreshCw,
  Search,
  ArrowRight,
  Users,
  CheckCircle2,
  Clock,
  AlertTriangle,
  ClipboardCheck,
  Radio,
  Cpu,
  Activity,
  ShieldCheck,
  BarChart3,
} from 'lucide-react';
import { apiRequest, ApiClientError, type AuthUser } from '../services/api.ts';
import { useDebouncedValue, isAbortError } from '../hooks/useAsyncRequest.ts';
import { useEffectiveDatePolicy } from '../hooks/useEffectiveDatePolicy.ts';
import { AttendanceStatusText, ErrorBanner } from '../components/StatusText.tsx';
import {
  PageHeader,
  SectionHeader,
  AnimatedMetricCard,
  AnimatedChart,
  LiveStatusIndicator,
  ActionCenter,
  ActivityTimeline,
  SkeletonLoader,
  StatusBadge,
  PeriodFilterBar,
  SharedModal,
  SortableHeader,
  TablePaginationBar,
  TableEmptyState,
  SearchableComboBox,
  WorkDateHolidayCell,
  ActiveFilterChips,
  AttendanceAnalyticsHeatmap,
  type FilterChipItem,
  type AnalyticsHeatmapRow,
  type PageSizeOption,
  type NavViewFilter,
  type ActionCenterItem,
  type ActivityTimelineItem,
  type AnimatedChartSeriesItem,
} from '../components/common/SharedComponents.tsx';
import { PageHelpAction } from '../components/common/ContextualHelp.tsx';
import {
  formatThaiDate,
  formatThaiDateTime,
  resolvePeriodRange,
  getCurrentBangkokDateParts,
  getFiscalYearBeForDate,
  type PeriodMode,
} from '../utils/thaiFormat.ts';
import { type NavViewKey } from '../components/layout/Sidebar.tsx';

type RankTabKey = 'LATE_MINS' | 'LATE_FREQ' | 'ON_TIME' | 'INCOMPLETE';

type DrillFilterType =
  | 'ALL'
  | 'NORMAL'
  | 'LATE'
  | 'NO_SCAN'
  | 'MISSING_CHECKIN'
  | 'MISSING_CHECKOUT'
  | 'EARLY_CHECKOUT'
  | 'NEEDS_RE_REVIEW'
  | 'PENDING_REVIEW';

export function DashboardView({
  user,
  hospitalName = 'โรงพยาบาลสามชุก',
  onNavigate,
}: {
  user?: AuthUser;
  hospitalName?: string;
  onNavigate?: (view: NavViewKey, filter?: NavViewFilter) => void;
}) {
  if (user?.role === 'GENERAL_USER') {
    return (
      <PersonalDashboardView
        user={user}
        hospitalName={hospitalName}
        onNavigate={onNavigate}
      />
    );
  }

  return (
    <ExecutiveDashboardView
      user={user}
      hospitalName={hospitalName}
      onNavigate={onNavigate}
    />
  );
}

function PersonalDashboardView({
  user,
  hospitalName,
  onNavigate,
}: {
  user: AuthUser;
  hospitalName: string;
  onNavigate?: (view: NavViewKey, filter?: NavViewFilter) => void;
}) {
  const initialBkk = useMemo(() => getCurrentBangkokDateParts(), []);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [attendanceItems, setAttendanceItems] = useState<any[]>([]);
  const [shiftsItems, setShiftsItems] = useState<any[]>([]);
  const [notifications, setNotifications] = useState<ActivityTimelineItem[]>([]);
  const [deptSubStatus, setDeptSubStatus] = useState<any | null>(null);

  const canSubmitDeptShift = Boolean(
    user.canSubmitDepartmentShift && user.departmentSubmitEligibility?.allowed
  );

  const loadPersonalData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        dateFrom: initialBkk.monthStartYmd,
        dateTo: initialBkk.monthEndYmd,
      }).toString();
      const [attRes, shiftRes, notifRes, deptRes] = await Promise.all([
        apiRequest<any>(`/me/attendance?${qs}`),
        apiRequest<any>(`/me/shifts?${qs}`).catch(() => ({ items: [] })),
        apiRequest<{ items?: any[] }>('/notifications').catch(() => ({ items: [] })),
        canSubmitDeptShift
          ? apiRequest<any>(
              `/shift-submissions/my-department/status?periodYm=${encodeURIComponent(
                initialBkk.currentYearMonth
              )}`
            ).catch(() => null)
          : Promise.resolve(null),
      ]);
      setAttendanceItems(Array.isArray(attRes?.items) ? attRes.items : []);
      setShiftsItems(Array.isArray(shiftRes?.items) ? shiftRes.items : []);
      setDeptSubStatus(deptRes);
      const list = Array.isArray(notifRes?.items) ? notifRes.items : [];
      setNotifications(
        list.slice(0, 5).map((item, idx) => ({
          id: String(item.id || `me-notif-${idx}`),
          title: String(item.title || item.message || 'แจ้งเตือนส่วนตัว'),
          description: item.message || item.detail || undefined,
          timestamp: item.createdAt ? formatThaiDateTime(item.createdAt) : 'ล่าสุด',
          tone:
            item.severity === 'CRITICAL' || item.severity === 'HIGH'
              ? 'danger'
              : item.severity === 'WARNING' || item.severity === 'MEDIUM'
                ? 'warning'
                : 'info',
          statusLabel: item.source || undefined,
        }))
      );
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถโหลดข้อมูลส่วนตัวได้' });
      }
    } finally {
      setLoading(false);
    }
  }, [initialBkk.monthStartYmd, initialBkk.monthEndYmd, initialBkk.currentYearMonth, canSubmitDeptShift]);

  useEffect(() => {
    void loadPersonalData();
  }, [loadPersonalData]);

  const personalStats = useMemo(() => {
    const total = attendanceItems.length;
    const normal = attendanceItems.filter((r) => r.status === 'NORMAL').length;
    const late = attendanceItems.filter(
      (r) => r.status === 'LATE' || r.status === 'MISSING_CHECKOUT_AND_LATE'
    ).length;
    const issues = attendanceItems.filter((r) =>
      ['NO_SCAN', 'MISSING_CHECKIN', 'MISSING_CHECKOUT', 'EARLY_CHECKOUT', 'NEEDS_RE_REVIEW'].includes(
        String(r.status || '')
      )
    ).length;
    const todayRecord =
      attendanceItems.find((r) => String(r.work_date || '').slice(0, 10) === initialBkk.todayYmd) ||
      null;
    const todayShift =
      shiftsItems.find((s) => String(s.work_date || '').slice(0, 10) === initialBkk.todayYmd) ||
      null;
    return { total, normal, late, issues, todayRecord, todayShift };
  }, [attendanceItems, shiftsItems, initialBkk.todayYmd]);

  return (
    <div className="space-y-6" data-testid="personal-dashboard-view">
      <PageHeader
        category={`หน้าหลักบุคลากร · ${hospitalName}`}
        title={`สวัสดีคุณ ${user.displayName}`}
        subtitle={`ข้อมูลส่วนบุคคลเดือนปัจจุบัน (${formatThaiDate(initialBkk.monthStartYmd)} – ${formatThaiDate(initialBkk.monthEndYmd)}) · รหัสบุคลากร: ${user.approvedPersonId || 'ยังไม่ได้ผูกชื่อ'}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => void loadPersonalData()} className="ent-btn-secondary">
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>รีเฟรช</span>
            </button>
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('myAttendance')}
                className="ent-btn-primary"
              >
                <Clock className="w-4 h-4" aria-hidden="true" />
                <span>ดูเวลาปฏิบัติงานของฉัน</span>
              </button>
            )}
          </div>
        }
      />

      <ErrorBanner error={error} onRetry={loadPersonalData} />

      {loading ? (
        <SkeletonLoader variant="kpi" count={4} />
      ) : (
        <>
          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <AnimatedMetricCard
              label="เวรที่มีข้อมูลเดือนนี้"
              numericValue={personalStats.total}
              unit="เวร"
              subtitle={`ตารางเวรเดือนนี้ ${shiftsItems.length} รายการ`}
              tone="default"
              icon={<Users className="w-4.5 h-4.5" />}
              onClick={onNavigate ? () => onNavigate('myAttendance') : undefined}
              actionLabel="ดูรายละเอียด"
            />
            <AnimatedMetricCard
              label="สแกนเข้า–ออกปกติ"
              numericValue={personalStats.normal}
              unit="เวร"
              subtitle="ลงเวลาครบถ้วนตามกะ"
              tone="success"
              icon={<CheckCircle2 className="w-4.5 h-4.5" />}
              onClick={onNavigate ? () => onNavigate('myAttendance') : undefined}
            />
            <AnimatedMetricCard
              label="มาสาย"
              numericValue={personalStats.late}
              unit="ครั้ง"
              subtitle="นับจากบันทึกเวลาปฏิบัติงานของคุณ"
              tone={personalStats.late > 0 ? 'warning' : 'success'}
              icon={<Clock className="w-4.5 h-4.5" />}
              onClick={onNavigate ? () => onNavigate('myAttendance') : undefined}
            />
            <AnimatedMetricCard
              label="รายการต้องตรวจสอบ"
              numericValue={personalStats.issues}
              unit="รายการ"
              subtitle="ขาดสแกน / ไม่สแกนออก / ออกก่อน"
              tone={personalStats.issues > 0 ? 'danger' : 'success'}
              icon={<AlertTriangle className="w-4.5 h-4.5" />}
              onClick={onNavigate ? () => onNavigate('myAttendance') : undefined}
            />
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <section className="lg:col-span-7 his-surface p-5 space-y-4">
              <SectionHeader
                title={`สถานะวันนี้ (${formatThaiDate(initialBkk.todayYmd)})`}
                subtitle="ข้อมูลกะปฏิบัติงานและเวลาสแกนล่าสุดเฉพาะบัญชีของคุณ"
              />
              {personalStats.todayRecord || personalStats.todayShift ? (
                <div className="rounded-xl bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="text-[14.5px] font-bold text-[var(--iw-text)]">
                      {personalStats.todayShift?.snapshot_shift_name ||
                        personalStats.todayRecord?.snapshot_shift_name ||
                        'เวรปฏิบัติงาน'}
                    </div>
                    <div className="text-[13px] font-mono text-[var(--iw-text-secondary)]">
                      เวลาสแกนเข้า:{' '}
                      <strong className="text-[var(--iw-text)]">
                        {personalStats.todayRecord?.check_in_time
                          ? String(personalStats.todayRecord.check_in_time).slice(11, 16)
                          : '—'}
                      </strong>{' '}
                      · สแกนออก:{' '}
                      <strong className="text-[var(--iw-text)]">
                        {personalStats.todayRecord?.check_out_time
                          ? String(personalStats.todayRecord.check_out_time).slice(11, 16)
                          : '—'}
                      </strong>
                    </div>
                  </div>
                  {personalStats.todayRecord?.status ? (
                    <AttendanceStatusText status={personalStats.todayRecord.status} />
                  ) : (
                    <StatusBadge tone="brand" label="มีเวรวันนี้" compact />
                  )}
                </div>
              ) : (
                <div className="rounded-xl bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] p-4 text-[13.5px] text-[var(--iw-text-secondary)]">
                  ไม่มีรายการเวรหรือข้อมูลสแกนสำหรับวันนี้
                </div>
              )}

              {canSubmitDeptShift && (
                <div className="rounded-xl bg-[var(--iw-primary-soft)]/60 border border-[var(--iw-primary)]/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="text-[14px] font-bold text-[var(--iw-primary-deep)]">
                      สถานะการส่งตารางเวรหน่วยงาน ({user.departmentSubmitEligibility?.departmentName || 'หน่วยงานของคุณ'})
                    </div>
                    <div className="text-[12.5px] text-[var(--iw-text-secondary)]">
                      {deptSubStatus?.activeSubmission
                        ? `ส่งรอบ ${initialBkk.currentYearMonth} แล้ว (ครั้งที่ ${deptSubStatus.activeSubmission.revisionNo}) · สถานะ: ${deptSubStatus.activeSubmission.processingStatus || deptSubStatus.activeSubmission.status}`
                        : `ยังไม่ได้ส่งข้อมูลตารางเวรประจำเดือน ${initialBkk.currentYearMonth} ให้ HR`}
                    </div>
                  </div>
                  {onNavigate && (
                    <button
                      type="button"
                      onClick={() => onNavigate('shifts')}
                      className="ent-btn-primary shrink-0"
                    >
                      <span>ไปส่งตารางเวรหน่วยงาน</span>
                      <ArrowRight className="w-4 h-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}
            </section>

            <section className="lg:col-span-5 his-surface p-5 space-y-4">
              <SectionHeader
                title="การแจ้งเตือนล่าสุดของฉัน"
                subtitle="แสดงเฉพาะแจ้งเตือนตามสิทธิ์บัญชีของคุณ"
              />
              {notifications.length === 0 ? (
                <div className="text-[13.5px] text-[var(--iw-text-secondary)] py-6 text-center">
                  ยังไม่มีรายการแจ้งเตือนใหม่
                </div>
              ) : (
                <ActivityTimeline items={notifications} />
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}

function ExecutiveDashboardView({
  user,
  hospitalName = 'โรงพยาบาลสามชุก',
  onNavigate,
}: {
  user?: AuthUser;
  hospitalName?: string;
  onNavigate?: (view: NavViewKey, filter?: NavViewFilter) => void;
}) {
  const initialBkk = useMemo(() => getCurrentBangkokDateParts(), []);
  const effectivePolicy = useEffectiveDatePolicy();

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

  const [department, setDepartment] = useState('');
  const [personnelType, setPersonnelType] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [data, setData] = useState<any>(null);

  const [rankTab, setRankTab] = useState<RankTabKey>('LATE_MINS');
  const [rankSearch, setRankSearch] = useState('');
  const debouncedRankSearch = useDebouncedValue(rankSearch, 280);
  const [rankSortKey, setRankSortKey] = useState('totalLateMinutes');
  const [rankSortDir, setRankSortDir] = useState<'ASC' | 'DESC'>('DESC');
  const [rankPage, setRankPage] = useState(1);
  const [rankPageSize, setRankPageSize] = useState<PageSizeOption>(25);

  const loadAbortRef = useRef<AbortController | null>(null);
  const loadSeqRef = useRef(0);

  const [drillModal, setDrillModal] = useState<{
    title: string;
    subtitle: string;
    rows: any[];
    loading?: boolean;
    targetNav?: NavViewKey;
    targetNavLabel?: string;
    targetFilter?: NavViewFilter;
  } | null>(null);

  const [recentActivities, setRecentActivities] = useState<ActivityTimelineItem[]>([]);

  const resolvedRange = useMemo(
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

  const loadSummary = useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const seq = ++loadSeqRef.current;

    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        dateFrom: resolvedRange.dateFrom,
        dateTo: resolvedRange.dateTo,
        ...(department ? { department } : {}),
        ...(personnelType ? { personnelType } : {}),
      });
      const summaryRes = await apiRequest(`/dashboard/summary?${qs.toString()}`, {
        signal: controller.signal,
      });
      if (seq !== loadSeqRef.current) return;
      setData(summaryRes);
    } catch (err) {
      if (isAbortError(err) || seq !== loadSeqRef.current) return;
      setData(null);
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถดึงข้อมูลสรุปแดชบอร์ดจากฐานข้อมูลได้' });
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [resolvedRange.dateFrom, resolvedRange.dateTo, department, personnelType]);

  useEffect(() => {
    loadSummary();
    return () => {
      loadAbortRef.current?.abort();
    };
  }, [loadSummary]);

  // Real operational status (ADMIN) + real recent activity feed from notifications center
  const [adminOpsSummary, setAdminOpsSummary] = useState<{
    healthStatus?: string;
    healthCounts?: { healthy: number; warning: number; critical: number };
    automation?: {
      enabledRulesCount: number;
      totalRulesCount: number;
      runningCount: number;
      failedCount: number;
      automationCoveragePercent: number;
      schedulerState?: string;
      emergencyStopActive?: boolean;
    };
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiRequest<{ items?: any[] }>('/notifications')
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res?.items) ? res.items : [];
        const mapped: ActivityTimelineItem[] = list.slice(0, 5).map((item, idx) => ({
          id: String(item.id || `notif-${idx}`),
          title: String(item.title || item.message || 'แจ้งเตือนระบบ'),
          description: item.message || item.detail || item.description || undefined,
          timestamp: item.createdAt ? formatThaiDateTime(item.createdAt) : 'ล่าสุด',
          tone:
            item.severity === 'CRITICAL' || item.severity === 'HIGH'
              ? 'danger'
              : item.severity === 'WARNING' || item.severity === 'MEDIUM'
                ? 'warning'
                : 'info',
          statusLabel: item.source || item.category || undefined,
        }));
        setRecentActivities(mapped);
      })
      .catch(() => {
        if (!cancelled) setRecentActivities([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (user?.role !== 'ADMIN') {
      setAdminOpsSummary(null);
      return;
    }
    let cancelled = false;
    Promise.all([
      apiRequest<any>('/system/health-center').catch(() => null),
      apiRequest<any>('/automation/summary').catch(() => null),
    ]).then(([healthRes, autoRes]) => {
      if (cancelled) return;
      if (!healthRes && !autoRes) return;
      const components: any[] = Array.isArray(healthRes?.components) ? healthRes.components : [];
      setAdminOpsSummary({
        healthStatus: healthRes?.overallStatus || undefined,
        healthCounts: components.length
          ? {
              healthy: components.filter((c) => c.status === 'HEALTHY').length,
              warning: components.filter((c) => c.status === 'WARNING').length,
              critical: components.filter((c) => c.status === 'CRITICAL').length,
            }
          : undefined,
        automation: autoRes
          ? {
              enabledRulesCount: Number(autoRes.enabledRulesCount ?? 0),
              totalRulesCount: Number(autoRes.totalRulesCount ?? 0),
              runningCount: Number(autoRes.runningCount ?? 0),
              failedCount: Number(autoRes.failedCount ?? 0),
              automationCoveragePercent: Number(autoRes.automationCoveragePercent ?? 0),
              schedulerState: autoRes.schedulerState || autoRes.controlState?.schedulerState,
              emergencyStopActive: Boolean(autoRes.controlState?.emergencyStopActive),
            }
          : undefined,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [user?.role]);

  const kpi = data?.kpi;
  const telemetry = data?.scannerTelemetry;
  const availableDepartments: string[] = Array.isArray(data?.availableDepartments)
    ? data.availableDepartments
    : [];
  const availablePersonnelTypes: Array<{ code: string; name: string }> = Array.isArray(
    data?.availablePersonnelTypes
  )
    ? data.availablePersonnelTypes
    : [];
  const [drillPage, setDrillPage] = useState(1);
  const [drillPageSize, setDrillPageSize] = useState<PageSizeOption>(25);

  function handleSortRanking(key: string) {
    if (rankSortKey === key) {
      setRankSortDir((d) => (d === 'ASC' ? 'DESC' : 'ASC'));
    } else {
      setRankSortKey(key);
      setRankSortDir('DESC');
    }
    setRankPage(1);
  }

  const filteredAndSortedRanking = useMemo(() => {
    const rawList: any[] = data?.ranking || [];
    const q = debouncedRankSearch.trim().toLowerCase();
    const searched = q
      ? rawList.filter(
          (p) =>
            String(p.personId).toLowerCase().includes(q) ||
            String(p.fullName).toLowerCase().includes(q) ||
            String(p.departmentName).toLowerCase().includes(q)
        )
      : [...rawList];

    searched.sort((a, b) => {
      if (rankTab === 'ON_TIME' && rankSortKey === 'totalLateMinutes') {
        return a.lateOccurrences - b.lateOccurrences || b.totalShifts - a.totalShifts;
      }
      if (rankTab === 'LATE_FREQ' && rankSortKey === 'totalLateMinutes') {
        return b.lateOccurrences - a.lateOccurrences || b.totalLateMinutes - a.totalLateMinutes;
      }
      if (rankTab === 'INCOMPLETE' && rankSortKey === 'totalLateMinutes') {
        const incA = Number(a.noScanCount || 0) + Number(a.missingCheckoutCount || 0);
        const incB = Number(b.noScanCount || 0) + Number(b.missingCheckoutCount || 0);
        return incB - incA;
      }

      const valA = a[rankSortKey];
      const valB = b[rankSortKey];
      if (typeof valA === 'number' && typeof valB === 'number') {
        return rankSortDir === 'ASC' ? valA - valB : valB - valA;
      }
      return rankSortDir === 'ASC'
        ? String(valA || '').localeCompare(String(valB || ''), 'th')
        : String(valB || '').localeCompare(String(valA || ''), 'th');
    });

    return searched;
  }, [data?.ranking, debouncedRankSearch, rankTab, rankSortKey, rankSortDir]);

  const pagedRanking = useMemo(() => {
    if (rankPageSize === 'ALL') return filteredAndSortedRanking;
    const start = (rankPage - 1) * rankPageSize;
    return filteredAndSortedRanking.slice(start, start + rankPageSize);
  }, [filteredAndSortedRanking, rankPage, rankPageSize]);

  async function openKpiDrilldown(filterType: DrillFilterType) {
    let title = 'รายการลงเวลาทั้งหมดในช่วงเวลาที่เลือก';
    let targetNav: NavViewKey = 'hrAttendance';
    let targetNavLabel = 'ไปที่หน้ารายการลงเวลาทั้งหมด';
    let endpoint = '/attendance';
    const qs = new URLSearchParams({
      dateFrom: resolvedRange.dateFrom,
      dateTo: resolvedRange.dateTo,
      page: '1',
      pageSize: '100',
      ...(department ? { department } : {}),
      ...(personnelType ? { personnelType } : {}),
    });

    const baseNavFilter: NavViewFilter = {
      periodMode,
      dailyDate,
      monthValue,
      yearValue,
      fiscalYear,
      customFrom,
      customTo,
      ...(department ? { department } : {}),
      ...(personnelType ? { personnelType } : {}),
    };
    const targetFilter: NavViewFilter = { ...baseNavFilter };

    if (filterType === 'NORMAL') {
      qs.set('status', 'NORMAL');
      targetFilter.status = 'NORMAL';
      title = 'รายการลงเวลาปกติ';
    } else if (filterType === 'LATE') {
      qs.set('status', 'LATE');
      targetFilter.status = 'LATE';
      targetFilter.tab = 'LATENESS';
      title = `รายการมาสาย (${kpi?.latePeople || 0} คนไม่ซ้ำ · รวม ${kpi?.lateOccurrences || 0} ครั้ง)`;
      targetNav = 'hrAttendance';
      targetNavLabel = 'ไปที่หน้ารายการลงเวลา (กรองมาสาย)';
    } else if (filterType === 'NO_SCAN') {
      qs.set('status', 'NO_SCAN');
      targetFilter.status = 'NO_SCAN';
      title = 'รายการไม่พบข้อมูลสแกนหลังเวลาตัดรอบ';
      targetNav = 'attendanceReview';
      targetNavLabel = 'ไปที่หน้าตรวจสอบและหมายเหตุ';
    } else if (filterType === 'MISSING_CHECKIN') {
      qs.set('status', 'MISSING_CHECKIN');
      targetFilter.status = 'MISSING_CHECKIN';
      title = 'รายการไม่พบข้อมูลสแกนเข้างาน';
      targetNav = 'attendanceReview';
      targetNavLabel = 'ไปที่หน้าตรวจสอบและหมายเหตุ';
    } else if (filterType === 'MISSING_CHECKOUT') {
      qs.set('status', 'MISSING_CHECKOUT');
      targetFilter.status = 'MISSING_CHECKOUT';
      title = 'รายการไม่สแกนออกงาน';
      targetNav = 'attendanceReview';
      targetNavLabel = 'ไปที่หน้าตรวจสอบและหมายเหตุ';
    } else if (filterType === 'EARLY_CHECKOUT') {
      qs.set('status', 'EARLY_CHECKOUT');
      targetFilter.status = 'EARLY_CHECKOUT';
      title = 'รายการออกงานก่อนเวลา';
      targetNav = 'attendanceReview';
      targetNavLabel = 'ไปที่หน้าตรวจสอบและหมายเหตุ';
    } else if (filterType === 'NEEDS_RE_REVIEW') {
      qs.set('status', 'NEEDS_RE_REVIEW');
      targetFilter.status = 'NEEDS_RE_REVIEW';
      title = 'รายการที่ต้องตรวจสอบซ้ำ (หลังคำนวณเวลาใหม่)';
      targetNav = 'attendanceReview';
      targetNavLabel = 'ไปที่หน้าตรวจสอบและหมายเหตุ';
    } else if (filterType === 'PENDING_REVIEW') {
      endpoint = '/attendance-review';
      qs.set('reviewStatus', 'PENDING');
      targetFilter.reviewQueue = 'PENDING';
      title = 'รายการผิดปกติที่รอการตรวจสอบโดยเจ้าหน้าที่ HR';
      targetNav = 'attendanceReview';
      targetNavLabel = 'ไปที่หน้าตรวจสอบและหมายเหตุ';
    }

    setDrillPage(1);
    setDrillModal({
      title,
      subtitle: `${resolvedRange.thaiPeriodLabel} · กำลังดึงข้อมูลจากฐานข้อมูล...`,
      rows: [],
      loading: true,
      targetNav,
      targetNavLabel,
      targetFilter,
    });

    try {
      const res = await apiRequest<{ items?: any[]; totalCount?: number }>(
        `${endpoint}?${qs.toString()}`
      );
      const rows = res.items || [];
      const total = Number(res.totalCount ?? rows.length);
      setDrillModal({
        title,
        subtitle:
          total > rows.length
            ? `${resolvedRange.thaiPeriodLabel} · แสดง ${rows.length} จากทั้งหมด ${total} รายการ`
            : `${resolvedRange.thaiPeriodLabel} · แสดงครบทั้งหมด ${rows.length} รายการจากฐานข้อมูลจริง`,
        rows,
        loading: false,
        targetNav,
        targetNavLabel,
        targetFilter,
      });
    } catch {
      setDrillModal({
        title,
        subtitle: `${resolvedRange.thaiPeriodLabel} · ไม่สามารถดึงข้อมูลรายละเอียดได้`,
        rows: [],
        loading: false,
        targetNav,
        targetNavLabel,
        targetFilter,
      });
    }
  }

  // Mutually Exclusive Primary Shift Status Breakdown (Sum === totalShifts === 100%)
  const totalShiftsCount = Number(kpi?.totalShifts || 0);
  const totalShiftsSafe = Math.max(1, totalShiftsCount);
  const statusNormalCount = Number(kpi?.normalCount || 0);
  const statusLateOnlyCount = Number(kpi?.lateOnlyCount || 0);
  const statusInProgressCount =
    Number(kpi?.inProgressCount || 0) + Number(kpi?.lateInProgressCount || 0);
  const statusMissingInCount = Number(kpi?.missingCheckinCount || 0);
  const statusMissingOutCount = Number(kpi?.missingCheckoutCount || 0);
  const statusMissingOutAndLateCount = Number(kpi?.missingCheckoutLateCount || 0);
  const statusNoScanCount = Number(kpi?.noScanCount || 0);
  const statusPendingMappingCount = Math.max(
    0,
    totalShiftsCount -
      (statusNormalCount +
        statusLateOnlyCount +
        statusInProgressCount +
        statusMissingInCount +
        statusMissingOutCount +
        statusNoScanCount)
  );

  const earlyCheckoutCount = Number(kpi?.earlyCheckoutCount || 0);
  const needsReReviewCount = Number(kpi?.needsReReviewCount || 0);

  const safePct = (count: number): number => {
    if (totalShiftsCount <= 0 || count <= 0) return 0;
    if (count >= totalShiftsCount) return 100;
    return Math.min(99.9, Number(((count / totalShiftsSafe) * 100).toFixed(1)));
  };

  const normalPct = safePct(statusNormalCount);
  const lateOnlyPct = safePct(statusLateOnlyCount);
  const missingOutPct = safePct(statusMissingOutCount);
  const missingInPct = safePct(statusMissingInCount);
  const noScanPct = safePct(statusNoScanCount);
  const pendingMapPct = safePct(statusPendingMappingCount + statusInProgressCount);

  const scannerOnlineCount = Number(telemetry?.onlineDevices ?? telemetry?.activeDevices ?? 0);
  const scannerTotalCount = Number(telemetry?.totalDevices ?? 0);
  const lastSyncLabel = telemetry?.lastSuccessTimestamp
    ? formatThaiDateTime(telemetry.lastSuccessTimestamp)
    : 'ยังไม่มีประวัติซิงก์';

  // Real chart series derived exclusively from backend departmentBreakdown (top 8 departments by shift volume)
  const chartBars = useMemo(() => {
    const breakdown: any[] = Array.isArray(data?.departmentBreakdown) ? data.departmentBreakdown : [];
    return [...breakdown]
      .sort((a, b) => Number(b.totalShifts || 0) - Number(a.totalShifts || 0))
      .slice(0, 8)
      .map((d) => {
        const total = Number(d.totalShifts || 0);
        const late = Number(d.lateOccurrences || 0);
        const noScan = Number(d.noScanCount || 0);
        const onTimeEst = Math.max(0, total - late - noScan);
        return {
          name: String(d.departmentName || 'ไม่ระบุ'),
          total,
          onTime: onTimeEst,
          late,
          noScan,
        };
      });
  }, [data?.departmentBreakdown]);

  const deptSparklines = useMemo(() => {
    if (chartBars.length < 2) {
      return { shifts: undefined, onTime: undefined, late: undefined, noScan: undefined };
    }
    return {
      shifts: chartBars.map((b) => b.total),
      onTime: chartBars.map((b) => b.onTime),
      late: chartBars.map((b) => b.late),
      noScan: chartBars.map((b) => b.noScan),
    };
  }, [chartBars]);

  const animatedChartItems: AnimatedChartSeriesItem[] = useMemo(
    () =>
      chartBars.map((bar) => ({
        id: bar.name,
        label: bar.name,
        value: bar.total,
        secondaryValue: bar.late + bar.noScan,
        secondaryLabel: `สาย ${bar.late} / ขาด ${bar.noScan}`,
        unit: 'เวร',
        tone: bar.noScan > 0 ? 'warning' : bar.late > 0 ? 'primary' : 'teal',
        onClick: () => setDepartment((prev) => (prev === bar.name ? '' : bar.name)),
      })),
    [chartBars]
  );

  // Prioritized Action Center items from real KPI counts
  const actionCenterItems: ActionCenterItem[] = useMemo(() => {
    if (!kpi) return [];
    const list: ActionCenterItem[] = [
      {
        id: 'pending-review',
        title: 'รอตรวจสอบเหตุผลโดยเจ้าหน้าที่ HR',
        description: 'รายการลงเวลาผิดปกติที่ยังไม่ได้รับการตรวจสอบและรับรองผล',
        count: Number(kpi.pendingReviewCount || 0),
        unit: 'รายการ',
        priority: Number(kpi.pendingReviewCount || 0) > 0 ? 'high' : 'normal',
        actionLabel: 'ตรวจสอบ',
        onAction: () => openKpiDrilldown('PENDING_REVIEW'),
      },
      {
        id: 'no-scan',
        title: 'ไม่พบข้อมูลสแกน (NO_SCAN)',
        description: 'มีตารางเวรแต่ไม่พบการสแกนเข้าและออกหลังเวลาตัดรอบ',
        count: statusNoScanCount,
        unit: 'เวร',
        priority: statusNoScanCount > 0 ? 'high' : 'normal',
        actionLabel: 'ดูรายชื่อ',
        onAction: () => openKpiDrilldown('NO_SCAN'),
      },
      {
        id: 'missing-checkout',
        title: 'ไม่พบการสแกนออกงาน',
        description: 'พบเวลาเข้างานแต่ยังไม่มีสแกนออกเมื่อสิ้นสุดกะ',
        count: statusMissingOutCount,
        unit: 'เวร',
        priority: statusMissingOutCount > 0 ? 'medium' : 'normal',
        actionLabel: 'ดูรายชื่อ',
        onAction: () => openKpiDrilldown('MISSING_CHECKOUT'),
      },
      {
        id: 'early-checkout',
        title: 'ออกงานก่อนเวลา',
        description: 'สแกนออกก่อนเวลาสิ้นสุดกะที่กำหนด ควรตรวจใบขออนุญาต/ไปราชการ',
        count: earlyCheckoutCount,
        unit: 'เวร',
        priority: earlyCheckoutCount > 0 ? 'medium' : 'normal',
        actionLabel: 'ดูรายชื่อ',
        onAction: () => openKpiDrilldown('EARLY_CHECKOUT'),
      },
      {
        id: 'needs-re-review',
        title: 'ต้องตรวจสอบซ้ำหลังคำนวณใหม่',
        description: 'สถานะการลงเวลาเปลี่ยนแปลงหลังจากการ Reprocess',
        count: needsReReviewCount,
        unit: 'เวร',
        priority: needsReReviewCount > 0 ? 'medium' : 'normal',
        actionLabel: 'ดูรายชื่อ',
        onAction: () => openKpiDrilldown('NEEDS_RE_REVIEW'),
      },
    ];
    if (statusMissingInCount > 0) {
      list.splice(2, 0, {
        id: 'missing-checkin',
        title: 'ไม่พบการสแกนเข้างาน',
        description: 'พบเฉพาะสแกนออกงานโดยไม่พบเวลาสแกนเข้า',
        count: statusMissingInCount,
        unit: 'เวร',
        priority: 'high',
        actionLabel: 'ดูรายชื่อ',
        onAction: () => openKpiDrilldown('MISSING_CHECKIN'),
      });
    }
    return list;
  }, [
    kpi,
    statusNoScanCount,
    statusMissingOutCount,
    statusMissingInCount,
    earlyCheckoutCount,
    needsReReviewCount,
  ]);

  // Combine real notification activity with real scanner telemetry timestamp if available
  const combinedTimelineItems: ActivityTimelineItem[] = useMemo(() => {
    const items: ActivityTimelineItem[] = [...recentActivities];
    if (telemetry?.lastSuccessTimestamp) {
      items.unshift({
        id: 'scanner-last-sync',
        title: 'ซิงก์ข้อมูลเครื่องสแกนลายนิ้วมือล่าสุด',
        description: `เครื่องสแกนพร้อมใช้งาน ${scannerOnlineCount}/${scannerTotalCount} เครื่อง`,
        timestamp: lastSyncLabel,
        tone: 'success',
        statusLabel: 'SYNC OK',
      });
    }
    return items.slice(0, 6);
  }, [recentActivities, telemetry?.lastSuccessTimestamp, scannerOnlineCount, scannerTotalCount, lastSyncLabel]);

  return (
    <div className="space-y-6" data-testid="executive-dashboard">
      {/* ROW 1: Executive Header + Period & Filter Controls */}
      <PageHeader
        category={`Executive Workspace · ${hospitalName}`}
        title={user ? `สวัสดีคุณ${user.displayName}` : 'แดชบอร์ดภาพรวมการลงเวลาปฏิบัติงาน'}
        subtitle="สรุปภาพรวมการปฏิบัติงานของบุคลากร รายการที่ต้องตรวจสอบ สถานะเครื่องสแกน และสุขภาพระบบจากฐานข้อมูลจริง"
        meta={
          <>
            <span>
              ช่วงเวลาที่แสดง:{' '}
              <strong className="text-[var(--iw-text)]">{resolvedRange.thaiPeriodLabel}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              ซิงก์เครื่องสแกนล่าสุด:{' '}
              <strong className="font-mono text-[var(--iw-text)]">{lastSyncLabel}</strong>
            </span>
            {data?.dataMode === 'DEMO' && (
              <>
                <span aria-hidden="true">·</span>
                <StatusBadge tone="warning" label="โหมด DEMO" compact />
              </>
            )}
          </>
        }
        actions={
          <>
            <PageHelpAction
              guideKey="dashboard"
              userRole={user?.role}
              onNavigate={onNavigate}
            />
            {onNavigate && (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('scanners')}
                  className="ent-btn-secondary"
                >
                  <Radio className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                  <span>เครื่องสแกน</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('attendanceReview')}
                  className="ent-btn-primary"
                >
                  <ClipboardCheck className="w-4 h-4" aria-hidden="true" />
                  <span>ตรวจรายการค้าง ({kpi?.pendingReviewCount ?? 0})</span>
                </button>
              </>
            )}
          </>
        }
      />

      <PeriodFilterBar
        mode={periodMode}
        onModeChange={(m) => {
          setPeriodMode(m);
          setRankPage(1);
        }}
        dailyDate={dailyDate}
        onDailyDateChange={(d) => {
          setDailyDate(d);
          setRankPage(1);
        }}
        monthValue={monthValue}
        onMonthValueChange={(m) => {
          setMonthValue(m);
          setRankPage(1);
        }}
        yearValue={yearValue}
        onYearValueChange={(y) => {
          setYearValue(y);
          setRankPage(1);
        }}
        fiscalYear={fiscalYear}
        onFiscalYearChange={(fy) => {
          setFiscalYear(fy);
          setRankPage(1);
        }}
        customFrom={customFrom}
        onCustomFromChange={(d) => {
          setCustomFrom(d);
          setRankPage(1);
        }}
        customTo={customTo}
        onCustomToChange={(d) => {
          setCustomTo(d);
          setRankPage(1);
        }}
        extraFilters={
          <>
            <SearchableComboBox
              ariaLabel="กรองตามกลุ่มงานหรือหน่วยงาน"
              value={department}
              onChange={setDepartment}
              placeholder="ทุกกลุ่มงาน / หน่วยงาน"
              searchPlaceholder="พิมพ์ค้นหากลุ่มงาน..."
              className="w-full sm:w-52"
              options={[
                { value: '', label: 'ทุกกลุ่มงาน / หน่วยงาน' },
                ...availableDepartments.map((dept) => ({ value: dept, label: dept })),
              ]}
            />

            <SearchableComboBox
              ariaLabel="กรองตามประเภทบุคลากร"
              value={personnelType}
              onChange={setPersonnelType}
              placeholder="ทุกประเภทบุคลากร"
              searchPlaceholder="พิมพ์ค้นหาประเภทบุคลากร..."
              className="w-full sm:w-52"
              options={[
                { value: '', label: 'ทุกประเภทบุคลากร' },
                ...availablePersonnelTypes.map((pt) => ({
                  value: pt.code,
                  label: pt.name,
                  badge: pt.code,
                })),
              ]}
            />

            <button
              type="button"
              onClick={loadSummary}
              className="ent-btn-secondary w-full sm:w-auto"
            >
              <RefreshCw
                className={`w-4 h-4 text-[var(--iw-text-secondary)] ${loading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>รีเฟรช</span>
            </button>
          </>
        }
      />

      {(() => {
        const chips: FilterChipItem[] = [];
        if (department) {
          chips.push({
            id: 'dept',
            label: 'กลุ่มงาน',
            value: department,
            onRemove: () => {
              setDepartment('');
              setRankPage(1);
            },
          });
        }
        if (personnelType) {
          const ptLabel =
            availablePersonnelTypes.find((pt) => pt.code === personnelType)?.name || personnelType;
          chips.push({
            id: 'ptype',
            label: 'ประเภทบุคลากร',
            value: ptLabel,
            onRemove: () => {
              setPersonnelType('');
              setRankPage(1);
            },
          });
        }
        return (
          <ActiveFilterChips
            chips={chips}
            onClearAll={() => {
              setDepartment('');
              setPersonnelType('');
              setRankPage(1);
            }}
          />
        );
      })()}

      <ErrorBanner error={error} onRetry={loadSummary} />

      {loading ? (
        <div className="space-y-6">
          <SkeletonLoader variant="kpi" count={5} />
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            <div className="xl:col-span-7">
              <SkeletonLoader variant="card" count={1} />
            </div>
            <div className="xl:col-span-5">
              <SkeletonLoader variant="card" count={1} />
            </div>
          </div>
        </div>
      ) : !error && kpi ? (
        <>
          {data?.isEmptyPeriod && (
            <div className="his-surface px-5 py-3.5 bg-[var(--iw-surface-subtle)] flex flex-wrap items-center justify-between gap-3 text-[13.5px] text-[var(--iw-text-secondary)]">
              <div>
                <strong className="text-[var(--iw-text)]">
                  ยังไม่มีข้อมูลการลงเวลาในช่วงเวลาที่เลือก ({resolvedRange.thaiPeriodLabel}):
                </strong>{' '}
                ตัวเลข 0 ด้านล่างเป็นผลลัพธ์จริงจากฐานข้อมูลโดยไม่มีการแทรกข้อมูลจำลอง
              </div>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('shifts')}
                  className="font-semibold text-[var(--iw-primary)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>ไปจัดการตารางเวร</span>
                  <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          {/* ROW 2: 5 Executive KPI AnimatedMetricCards (Smart Motion Engine) */}
          <section
            aria-label="ตัวชี้วัดสำคัญประจำช่วงเวลา"
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 2xl:grid-cols-5 gap-4"
          >
            <AnimatedMetricCard
              label="บุคลากรที่มีตารางเวร"
              numericValue={Number(kpi.evaluatedPersonnelCount ?? 0)}
              unit={`/ ${data.activePersonnelTotal ?? 0} คน`}
              subtitle={`เวรปฏิบัติงานรวม ${totalShiftsCount.toLocaleString('th-TH')} เวร`}
              tone="default"
              sparkline={deptSparklines.shifts}
              sparklineLabel="ปริมาณเวรแยกตามกลุ่มงานจริง"
              icon={<Users className="w-4.5 h-4.5" />}
              onClick={() => openKpiDrilldown('ALL')}
              actionLabel="ดูทั้งหมด"
              testId="dashboard-kpi-personnel"
            />
            <AnimatedMetricCard
              label="สแกนเข้า–ออกปกติ"
              numericValue={statusNormalCount}
              unit={`เวร (${normalPct}%)`}
              subtitle="ลงเวลาครบถ้วนตามตารางเวร"
              tone="success"
              sparkline={deptSparklines.onTime}
              sparklineLabel="สแกนปกติแยกตามกลุ่มงานจริง"
              icon={<CheckCircle2 className="w-4.5 h-4.5" />}
              onClick={() => openKpiDrilldown('NORMAL')}
              actionLabel="ดูรายชื่อ"
              testId="dashboard-kpi-normal"
            />
            <AnimatedMetricCard
              label="จำนวนครั้งที่มาสาย"
              numericValue={Number(kpi.lateOccurrences ?? 0)}
              unit="ครั้ง"
              subtitle={`${kpi.latePeople ?? 0} คน · สถานะสาย ${statusLateOnlyCount}${
                statusMissingOutAndLateCount > 0 ? ` + ออกสายร่วม ${statusMissingOutAndLateCount}` : ''
              } · สะสม ${kpi.totalLateMinutes ?? 0} น.`}
              tone="warning"
              sparkline={deptSparklines.late}
              sparklineLabel="จำนวนครั้งมาสายแยกตามกลุ่มงานจริง"
              icon={<Clock className="w-4.5 h-4.5" />}
              onClick={() => openKpiDrilldown('LATE')}
              actionLabel="เจาะลึก"
              testId="dashboard-kpi-late"
            />
            <AnimatedMetricCard
              label="รอตรวจสอบโดย HR"
              numericValue={Number(kpi.pendingReviewCount ?? 0)}
              unit="รายการ"
              subtitle={`ขาดสแกน ${statusNoScanCount} · ไม่สแกนออก ${statusMissingOutCount}`}
              tone={Number(kpi.pendingReviewCount ?? 0) > 0 ? 'danger' : 'success'}
              sparkline={deptSparklines.noScan}
              sparklineLabel="รายการขาดสแกนแยกตามกลุ่มงานจริง"
              icon={<AlertTriangle className="w-4.5 h-4.5" />}
              onClick={() => openKpiDrilldown('PENDING_REVIEW')}
              actionLabel="ตรวจรายการ"
              testId="dashboard-kpi-pending"
            />
            <AnimatedMetricCard
              label="เครื่องสแกนพร้อมใช้งาน"
              value={
                scannerTotalCount > 0
                  ? `${scannerOnlineCount}/${scannerTotalCount}`
                  : telemetry?.lastSuccessTimestamp
                    ? 'พร้อม'
                    : 'รอซิงก์'
              }
              unit={scannerTotalCount > 0 ? 'เครื่อง' : undefined}
              subtitle={`ซิงก์ล่าสุด: ${lastSyncLabel}`}
              tone="brand"
              icon={<Radio className="w-4.5 h-4.5" />}
              onClick={
                onNavigate
                  ? () =>
                      user?.role === 'ADMIN'
                        ? onNavigate('scanners')
                        : onNavigate('hrWorkCenter', { tab: '03_attendance' })
                  : undefined
              }
              actionLabel={onNavigate ? 'ศูนย์เครื่องสแกน' : undefined}
              testId="dashboard-kpi-scanners"
            />
          </section>

          {/* Today Live Status Banner (compact, real data) */}
          {data?.todaySummary && (
            <section
              aria-label="สถานะการปฏิบัติงานวันนี้"
              className="his-surface px-5 py-3.5 flex flex-col xl:flex-row xl:items-center justify-between gap-3"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px]">
                <StatusBadge tone="brand" label={`วันนี้ ${formatThaiDate(data.todaySummary.workDate)}`} compact />
                <span className="font-semibold text-[var(--iw-text)]">
                  มีเวร {data.todaySummary.scheduled} เวร
                </span>
                <span className="text-[var(--iw-text-secondary)]">
                  · ลงเวลาปกติ <strong className="font-mono text-[var(--iw-success-fg)]">{data.todaySummary.completed}</strong>
                  {' '}· กำลังปฏิบัติงาน{' '}
                  <strong className="font-mono text-[var(--iw-info-fg)]">
                    {Number(data.todaySummary.inProgress || 0) + Number(data.todaySummary.lateInProgress || 0)}
                  </strong>
                  {' '}· HR รับรองแล้ว{' '}
                  <strong className="font-mono text-[var(--iw-text)]">
                    {Math.max(0, totalShiftsCount - Number(kpi?.pendingReviewCount || 0))}
                  </strong>
                </span>
              </div>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('hrWorkCenter', { tab: '04_review' })}
                  className="ent-btn-secondary h-8 px-3 text-[12.5px] shrink-0 self-start xl:self-auto"
                >
                  <span>เปิดศูนย์ปฏิบัติการ HR วันนี้</span>
                  <ArrowRight className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                </button>
              )}
            </section>
          )}

          {/* ROW 3: Attendance Comparison Chart (7 cols) + Prioritized Action Center (5 cols) */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
            {/* Left 7 Cols: Interactive AnimatedChart — Department Attendance Comparison */}
            <div className="xl:col-span-7 flex flex-col">
              <AnimatedChart
                title="ภาพรวมปริมาณเวรและสถานะการลงเวลารายกลุ่มงาน"
                subtitle="แสดงสูงสุด 8 กลุ่มงานที่มีปริมาณเวรสูงสุด (คลิกกลุ่มงานเพื่อกรองข้อมูลทันที · ข้อมูลจริงจากฐานข้อมูล)"
                items={animatedChartItems}
                emptyText="ยังไม่มีข้อมูลรายกลุ่มงานสำหรับสร้างกราฟในช่วงเวลานี้"
                testId="dashboard-department-animated-chart"
                headerAction={
                  department ? (
                    <button
                      type="button"
                      onClick={() => setDepartment('')}
                      className="text-[12px] font-semibold text-[var(--iw-primary)] hover:underline cursor-pointer"
                    >
                      ล้างตัวกรอง: {department}
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--iw-text-secondary)]">
                      <BarChart3 className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                      Interactive Bar Chart
                    </span>
                  )
                }
              />
            </div>

            {/* Right 5 Cols: Prioritized Action Center */}
            <div className="xl:col-span-5 flex flex-col">
              <ActionCenter
                title="งานที่ต้องดำเนินการ (Action Center)"
                subtitle="จัดลำดับตามความเร่งด่วน คลิกเพื่อเปิดดูรายชื่อและตรวจสอบทันที"
                items={actionCenterItems}
                headerAction={
                  onNavigate ? (
                    <button
                      type="button"
                      onClick={() => onNavigate('hrWorkCenter')}
                      className="text-[12px] font-semibold text-[var(--iw-primary)] hover:underline cursor-pointer"
                    >
                      เปิดคิวงานทั้งหมด
                    </button>
                  ) : undefined
                }
              />
            </div>
          </div>

          {/* ROW 4: Department Summary Table (7 cols) + Attendance Status Distribution (5 cols) */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
            {/* Left 7 Cols: Department Summary */}
            <div className="xl:col-span-7 ent-table-wrapper h-full flex flex-col">
              <div className="px-5 py-4 border-b border-[var(--iw-border)] flex flex-wrap items-center justify-between gap-2 bg-[var(--iw-surface)]">
                <SectionHeader
                  title="สรุปผลการลงเวลาแยกตามกลุ่มงาน / หน่วยงาน"
                  subtitle="จำนวนเวร ผู้มาสาย (ไม่ซ้ำคน) จำนวนครั้ง และเวรที่ไม่พบข้อมูลสแกน"
                />
                <span className="text-[12px] font-medium text-[var(--iw-text-secondary)]">
                  {resolvedRange.thaiPeriodLabel}
                </span>
              </div>

              <div className="md:hidden divide-y divide-[var(--iw-border)]">
                {data.departmentBreakdown?.length === 0 ? (
                  <div className="p-8 text-center text-[14px] text-[var(--iw-text-secondary)]">
                    ไม่มีข้อมูลการลงเวลาในช่วงเวลาที่เลือก
                  </div>
                ) : (
                  data.departmentBreakdown?.map((d: any) => {
                    const isDeptSelected = department === d.departmentName;
                    return (
                      <div
                        key={d.departmentName}
                        role="button"
                        tabIndex={0}
                        aria-pressed={isDeptSelected}
                        onClick={() =>
                          setDepartment((prev) =>
                            prev === d.departmentName ? '' : d.departmentName
                          )
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setDepartment((prev) =>
                              prev === d.departmentName ? '' : d.departmentName
                            );
                          }
                        }}
                        className={`p-4 space-y-2 cursor-pointer transition-colors hover:bg-[var(--iw-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--iw-primary)] ${
                          isDeptSelected ? 'bg-[var(--iw-primary-soft)]/50' : 'bg-[var(--iw-surface)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-[14px] text-[var(--iw-text)]">
                            {d.departmentName}
                          </span>
                          <span className="font-mono text-[13px] font-semibold text-[var(--iw-text-secondary)] tabular-nums">
                            {d.totalShifts} เวร
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] font-mono tabular-nums">
                          <span className="text-[var(--iw-warning-fg)] font-semibold">
                            สาย {d.latePeople} คน ({d.lateOccurrences} ครั้ง)
                          </span>
                          <span className="text-[var(--iw-text)] font-semibold">
                            {d.totalLateMinutes} น.
                          </span>
                          <span className="text-[var(--iw-danger-fg)] font-semibold">
                            ขาดสแกน {d.noScanCount} เวร
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="hidden md:block overflow-x-auto">
                <table className="his-table">
                  <thead>
                    <tr>
                      <th>กลุ่มงาน / หน่วยงาน</th>
                      <th className="text-right">เวรทั้งหมด</th>
                      <th className="text-right">สาย (คน)</th>
                      <th className="text-right">ครั้งสาย</th>
                      <th className="text-right">นาทีสาย</th>
                      <th className="text-right">ขาดสแกน</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.departmentBreakdown?.length === 0 ? (
                      <TableEmptyState colSpan={6} title="ไม่มีข้อมูลการลงเวลาในช่วงเวลาที่เลือก" />
                    ) : (
                      data.departmentBreakdown?.map((d: any) => {
                        const isDeptSelected = department === d.departmentName;
                        return (
                          <tr
                            key={d.departmentName}
                            onClick={() =>
                              setDepartment((prev) =>
                                prev === d.departmentName ? '' : d.departmentName
                              )
                            }
                            title="คลิกเพื่อกรองตามกลุ่มงานนี้"
                            className={`cursor-pointer transition-colors hover:bg-[var(--iw-surface-hover)] ${
                              isDeptSelected ? 'bg-[var(--iw-primary-soft)]/50' : ''
                            }`}
                          >
                            <td className="font-semibold text-[var(--iw-text)]">
                              {d.departmentName}
                            </td>
                            <td className="text-right font-mono tabular-nums">{d.totalShifts}</td>
                            <td className="text-right font-mono tabular-nums text-[var(--iw-warning-fg)] font-semibold">
                              {d.latePeople}
                            </td>
                            <td className="text-right font-mono tabular-nums">{d.lateOccurrences}</td>
                            <td className="text-right font-mono tabular-nums font-bold">
                              {d.totalLateMinutes} น.
                            </td>
                            <td className="text-right font-mono tabular-nums text-[var(--iw-danger-fg)] font-semibold">
                              {d.noScanCount}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Right 5 Cols: Mutually Exclusive 100% Status Distribution */}
            <section className="xl:col-span-5 his-surface h-full flex flex-col justify-between overflow-hidden">
              <div className="px-5 py-4 border-b border-[var(--iw-border)]">
                <SectionHeader
                  title="สัดส่วนสถานะการลงเวลา"
                  subtitle="จำแนกตามสถานะหลักของแต่ละเวรโดยไม่ซ้อนทับ"
                  actions={
                    <StatusBadge
                      tone="brand"
                      label={`ฐาน ${totalShiftsCount} เวร = 100%`}
                      compact
                    />
                  }
                />
              </div>

              <div className="px-5 py-4 space-y-4">
                {/* Stacked Bar */}
                <div className="h-3.5 w-full bg-[var(--iw-primary-soft)] rounded-full overflow-hidden flex">
                  {statusNormalCount > 0 && (
                    <div
                      style={{ width: `${(statusNormalCount / totalShiftsSafe) * 100}%` }}
                      className="bg-[var(--iw-success)] transition-all"
                      title={`ลงเวลาปกติ: ${statusNormalCount} เวร (${normalPct}%)`}
                    />
                  )}
                  {statusLateOnlyCount > 0 && (
                    <div
                      style={{ width: `${(statusLateOnlyCount / totalShiftsSafe) * 100}%` }}
                      className="bg-[var(--iw-warning)] transition-all"
                      title={`มาสาย (สแกนครบ): ${statusLateOnlyCount} เวร (${lateOnlyPct}%)`}
                    />
                  )}
                  {statusMissingOutCount > 0 && (
                    <div
                      style={{ width: `${(statusMissingOutCount / totalShiftsSafe) * 100}%` }}
                      className="bg-[var(--iw-warning)]/75 transition-all"
                      title={`ไม่สแกนออกงาน: ${statusMissingOutCount} เวร (${missingOutPct}%)`}
                    />
                  )}
                  {statusMissingInCount > 0 && (
                    <div
                      style={{ width: `${(statusMissingInCount / totalShiftsSafe) * 100}%` }}
                      className="bg-[var(--iw-special)] transition-all"
                      title={`ไม่สแกนเข้างาน: ${statusMissingInCount} เวร (${missingInPct}%)`}
                    />
                  )}
                  {statusNoScanCount > 0 && (
                    <div
                      style={{ width: `${(statusNoScanCount / totalShiftsSafe) * 100}%` }}
                      className="bg-[var(--iw-danger)] transition-all"
                      title={`ไม่พบข้อมูลสแกน: ${statusNoScanCount} เวร (${noScanPct}%)`}
                    />
                  )}
                  {statusPendingMappingCount > 0 && (
                    <div
                      style={{ width: `${(statusPendingMappingCount / totalShiftsSafe) * 100}%` }}
                      className="bg-[var(--iw-info)] transition-all"
                      title={`สถานะอื่น / รอเชื่อมโยง: ${statusPendingMappingCount} เวร (${pendingMapPct}%)`}
                    />
                  )}
                </div>

                {/* Clickable Breakdown Rows */}
                <div className="divide-y divide-[var(--iw-border)] border-t border-[var(--iw-border)]">
                  {[
                    {
                      filter: 'NORMAL' as DrillFilterType,
                      barClass: 'bg-[var(--iw-success)]',
                      label: 'ลงเวลาปกติ (เข้า–ออกครบ)',
                      count: statusNormalCount,
                      pct: normalPct,
                      toneClass: 'text-[var(--iw-success-fg)]',
                    },
                    {
                      filter: 'LATE' as DrillFilterType,
                      barClass: 'bg-[var(--iw-warning)]',
                      label: 'มาสาย (สแกนออกครบ)',
                      count: statusLateOnlyCount,
                      pct: lateOnlyPct,
                      toneClass: 'text-[var(--iw-warning-fg)]',
                    },
                    {
                      filter: 'MISSING_CHECKOUT' as DrillFilterType,
                      barClass: 'bg-[var(--iw-warning)]/75',
                      label: 'ไม่สแกนออกงาน',
                      sub:
                        statusMissingOutAndLateCount > 0
                          ? `เข้าสายร่วมด้วย ${statusMissingOutAndLateCount} เวร`
                          : undefined,
                      count: statusMissingOutCount,
                      pct: missingOutPct,
                      toneClass: 'text-[var(--iw-warning-fg)]',
                    },
                    {
                      filter: 'NO_SCAN' as DrillFilterType,
                      barClass: 'bg-[var(--iw-danger)]',
                      label: 'ไม่พบข้อมูลสแกน (NO_SCAN)',
                      count: statusNoScanCount,
                      pct: noScanPct,
                      toneClass: 'text-[var(--iw-danger-fg)]',
                    },
                  ].map((item) => (
                    <button
                      key={item.filter}
                      type="button"
                      onClick={() => {
                        setDrillPage(1);
                        openKpiDrilldown(item.filter);
                      }}
                      className="w-full py-3 flex items-center justify-between gap-3 text-left hover:bg-[var(--iw-surface-hover)] px-2 -mx-2 rounded-md transition-colors cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2.5">
                          <span className={`w-1.5 h-4 rounded-xs shrink-0 ${item.barClass}`} />
                          <span className="text-[13.5px] font-medium text-[var(--iw-text)]">
                            {item.label}
                          </span>
                        </div>
                        {item.sub && (
                          <div className="text-[11.5px] text-[var(--iw-text-secondary)] pl-4 mt-0.5">
                            {item.sub}
                          </div>
                        )}
                      </div>
                      <span
                        className={`text-[13px] font-mono font-bold tabular-nums shrink-0 ${item.toneClass}`}
                      >
                        {item.count.toLocaleString('th-TH')} ({item.pct}%)
                      </span>
                    </button>
                  ))}
                  {statusMissingInCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setDrillPage(1);
                        openKpiDrilldown('MISSING_CHECKIN');
                      }}
                      className="w-full py-3 flex items-center justify-between gap-3 text-left hover:bg-[var(--iw-surface-hover)] px-2 -mx-2 rounded-md transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-1.5 h-4 rounded-xs bg-[var(--iw-special)] shrink-0" />
                        <span className="text-[13.5px] font-medium text-[var(--iw-text)]">
                          ไม่สแกนเข้างาน
                        </span>
                      </div>
                      <span className="text-[13px] font-mono font-bold text-[var(--iw-danger-fg)] tabular-nums shrink-0">
                        {statusMissingInCount.toLocaleString('th-TH')} ({missingInPct}%)
                      </span>
                    </button>
                  )}
                </div>
              </div>
            </section>
          </div>

          {/* Department Attendance Analytics Heatmap (UX-11) */}
          {Array.isArray(data?.departmentBreakdown) && data.departmentBreakdown.length > 0 && (() => {
            const heatmapRows: AnalyticsHeatmapRow[] = data.departmentBreakdown.slice(0, 12).map((d: any) => {
              const total = Number(d.totalShifts || 0);
              const lateOcc = Number(d.lateOccurrences || 0);
              const noScan = Number(d.noScanCount || 0);
              const onTime = Math.max(0, total - lateOcc - noScan);
              const safeTotal = Math.max(1, total);
              const deptName = String(d.departmentName || 'ไม่ระบุ');
              return {
                id: deptName,
                label: deptName,
                subtitle: `${total.toLocaleString('th-TH')} เวร · สาย ${Number(d.totalLateMinutes || 0).toLocaleString('th-TH')} น.`,
                cells: [
                  {
                    key: 'ontime',
                    label: 'ปกติ',
                    count: onTime,
                    total,
                    rate: Math.round((onTime / safeTotal) * 1000) / 10,
                    tone: 'success',
                    onClick: () => setDepartment((prev) => (prev === deptName ? '' : deptName)),
                  },
                  {
                    key: 'late',
                    label: 'มาสาย',
                    count: lateOcc,
                    total,
                    rate: Math.round((lateOcc / safeTotal) * 1000) / 10,
                    tone: 'warning',
                    onClick: () => setDepartment((prev) => (prev === deptName ? '' : deptName)),
                  },
                  {
                    key: 'noscan',
                    label: 'ขาดสแกน',
                    count: noScan,
                    total,
                    rate: Math.round((noScan / safeTotal) * 1000) / 10,
                    tone: 'danger',
                    onClick: () => setDepartment((prev) => (prev === deptName ? '' : deptName)),
                  },
                ],
              };
            });
            return (
              <AttendanceAnalyticsHeatmap
                title="แผนที่ความหนาแน่นสถิติการลงเวลารายกลุ่มงาน (Attendance Analytics Heatmap)"
                subtitle="แสดงสัดส่วนการลงเวลาปกติ มาสาย และขาดสแกนแยกตามกลุ่มงานจริง (คลิกที่ช่องเพื่อกรองข้อมูล)"
                columns={[
                  { key: 'ontime', label: 'ลงเวลาปกติ' },
                  { key: 'late', label: 'มาสาย' },
                  { key: 'noscan', label: 'ขาดสแกน' },
                ]}
                rows={heatmapRows}
                testId="dashboard-analytics-heatmap"
              />
            );
          })()}

          {/* ROW 5: System Operational Status + Recent Activity */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
            {/* System Operational Status (ADMIN full / Staff scanner + automation summary) */}
            <section
              aria-label="สถานะการทำงานของระบบ"
              className="xl:col-span-6 his-surface h-full flex flex-col justify-between overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-[var(--iw-border)] flex items-center justify-between gap-2">
                <SectionHeader
                  title="สถานะการทำงานของระบบ"
                  subtitle="ตรวจสอบสถานะเครื่องสแกน ระบบอัตโนมัติ และสุขภาพบริการหลัก"
                />
                <ShieldCheck className="w-5 h-5 text-[var(--iw-primary)] shrink-0" aria-hidden="true" />
              </div>

              <div className="p-5 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={onNavigate ? () => onNavigate('scanners') : undefined}
                    disabled={!onNavigate}
                    className="p-3.5 rounded-xl bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-1 text-left w-full transition-colors hover:border-[var(--iw-primary)]/45 hover:bg-[var(--iw-surface-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--iw-primary)] disabled:cursor-default"
                  >
                    <div className="flex items-center justify-between text-[12px] text-[var(--iw-text-secondary)]">
                      <span>เครื่องสแกนลายนิ้วมือ</span>
                      <Radio className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                    </div>
                    <div className="text-[16px] font-bold font-mono tabular-nums text-[var(--iw-text)]">
                      {scannerTotalCount > 0
                        ? `${scannerOnlineCount} / ${scannerTotalCount} เครื่อง`
                        : 'ตรวจสอบในศูนย์เครื่องสแกน'}
                    </div>
                    <div className="text-[11.5px] text-[var(--iw-text-secondary)] truncate">
                      ซิงก์ล่าสุด: {lastSyncLabel}
                    </div>
                  </button>

                  {user?.role === 'ADMIN' && adminOpsSummary?.healthStatus ? (
                    <button
                      type="button"
                      onClick={onNavigate ? () => onNavigate('systemHealth') : undefined}
                      disabled={!onNavigate}
                      className="p-3.5 rounded-xl bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-1 text-left w-full transition-colors hover:border-[var(--iw-primary)]/45 hover:bg-[var(--iw-surface-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--iw-primary)] disabled:cursor-default"
                    >
                      <div className="flex items-center justify-between text-[12px] text-[var(--iw-text-secondary)]">
                        <span>สุขภาพระบบ (Health Center)</span>
                        <Activity className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                      </div>
                      <div className="pt-0.5">
                        <StatusBadge
                          tone={
                            adminOpsSummary.healthStatus === 'HEALTHY'
                              ? 'success'
                              : adminOpsSummary.healthStatus === 'CRITICAL'
                                ? 'danger'
                                : 'warning'
                          }
                          label={adminOpsSummary.healthStatus}
                          compact
                        />
                      </div>
                      {adminOpsSummary.healthCounts && (
                        <div className="text-[11.5px] font-mono text-[var(--iw-text-secondary)]">
                          ปกติ {adminOpsSummary.healthCounts.healthy} · เตือน{' '}
                          {adminOpsSummary.healthCounts.warning} · วิกฤต{' '}
                          {adminOpsSummary.healthCounts.critical}
                        </div>
                      )}
                    </button>
                  ) : (
                    <div className="p-3.5 rounded-xl bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-1">
                      <div className="flex items-center justify-between text-[12px] text-[var(--iw-text-secondary)]">
                        <span>โหมดการทำงานฐานข้อมูล</span>
                        <ShieldCheck className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                      </div>
                      <div className="pt-0.5">
                        <StatusBadge
                          tone={data?.dataMode === 'DEMO' ? 'warning' : 'success'}
                          label={data?.dataMode === 'DEMO' ? 'DEMO MODE' : 'PRODUCTION'}
                          compact
                        />
                      </div>
                      <div className="text-[11.5px] text-[var(--iw-text-secondary)]">
                        ข้อมูลสแกนต้นฉบับปลอดภัย (Immutable)
                      </div>
                    </div>
                  )}
                </div>

                {user?.role === 'ADMIN' && adminOpsSummary?.automation && (
                  <div className="p-3.5 rounded-xl bg-[var(--iw-primary-soft)]/50 border border-[var(--iw-primary)]/20 flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                    <span className="inline-flex items-center gap-2 font-semibold text-[var(--iw-primary-deep)]">
                      <Cpu className="w-4 h-4 text-[var(--iw-primary)]" />
                      <span>
                        ระบบอัตโนมัติ: เปิดใช้งาน {adminOpsSummary.automation.enabledRulesCount}/
                        {adminOpsSummary.automation.totalRulesCount} กฎ (ความครอบคลุม{' '}
                        {adminOpsSummary.automation.automationCoveragePercent}%) · กำลังรัน{' '}
                        {adminOpsSummary.automation.runningCount}
                        {adminOpsSummary.automation.failedCount > 0
                          ? ` · ล้มเหลว ${adminOpsSummary.automation.failedCount}`
                          : ''}
                      </span>
                    </span>
                    <LiveStatusIndicator
                      state={
                        adminOpsSummary.automation.emergencyStopActive
                          ? 'error'
                          : adminOpsSummary.automation.schedulerState === 'PAUSED'
                            ? 'paused'
                            : adminOpsSummary.automation.runningCount > 0
                              ? 'active'
                              : 'live'
                      }
                      label={
                        adminOpsSummary.automation.emergencyStopActive
                          ? 'Emergency Stop'
                          : adminOpsSummary.automation.schedulerState === 'PAUSED'
                            ? 'Paused'
                            : adminOpsSummary.automation.runningCount > 0
                              ? 'กำลังประมวลผล'
                              : 'พร้อมทำงาน'
                      }
                      testId="dashboard-ops-live-indicator"
                    />
                  </div>
                )}

                {onNavigate && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => onNavigate('automation')}
                      className="ent-btn-secondary h-9 px-3 text-[12.5px]"
                    >
                      <Cpu className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                      <span>ศูนย์ระบบอัตโนมัติ</span>
                    </button>
                    {user?.role === 'ADMIN' && (
                      <>
                        <button
                          type="button"
                          onClick={() => onNavigate('systemHealth')}
                          className="ent-btn-secondary h-9 px-3 text-[12.5px]"
                        >
                          <Activity className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                          <span>System Topology & สำรองข้อมูล</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onNavigate('deployment')}
                          className="ent-btn-secondary h-9 px-3 text-[12.5px]"
                        >
                          <span>ศูนย์อัปเดต</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </section>

            {/* Recent Activity Timeline */}
            <section
              aria-label="กิจกรรมและแจ้งเตือนล่าสุด"
              className="xl:col-span-6 his-surface h-full flex flex-col overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-[var(--iw-border)]">
                <SectionHeader
                  title="กิจกรรมและการแจ้งเตือนล่าสุด"
                  subtitle="อัปเดตเหตุการณ์สำคัญจากการซิงก์เครื่องสแกนและศูนย์แจ้งเตือนของระบบ"
                />
              </div>
              <div className="p-5">
                <ActivityTimeline
                  items={combinedTimelineItems}
                  emptyMessage="ยังไม่มีรายการแจ้งเตือนหรือกิจกรรมล่าสุด"
                />
              </div>
            </section>
          </div>

          {/* ROW 6: Personnel Attendance Ranking Table */}
          <div className="ent-table-wrapper">
            <div className="px-5 py-4 border-b border-[var(--iw-border)] bg-[var(--iw-surface)] flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
              <SectionHeader
                title="ตารางสรุปสถิติการลงเวลารายบุคคล"
                subtitle="จัดเรียงตามนาทีสายสะสม จำนวนครั้งที่มาสาย บุคลากรตรงเวลาดีเด่น หรือรายการไม่สมบูรณ์"
              />

              <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-3 w-full xl:w-auto">
                <div className="ent-tab-bar grid grid-cols-2 sm:inline-flex">
                  {[
                    { key: 'LATE_MINS', label: 'นาทีสายสะสม' },
                    { key: 'LATE_FREQ', label: 'จำนวนครั้งสาย' },
                    { key: 'ON_TIME', label: 'ตรงเวลาดีเด่น' },
                    { key: 'INCOMPLETE', label: 'รายการไม่สมบูรณ์' },
                  ].map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => {
                        setRankTab(t.key as RankTabKey);
                        setRankPage(1);
                      }}
                      className={`ent-tab-btn ${rankTab === t.key ? 'ent-tab-btn-active' : ''}`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                <div className="relative w-full sm:w-64">
                  <Search
                    className="w-4 h-4 text-[var(--iw-text-secondary)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    aria-label="ค้นหาบุคลากรในตารางจัดอันดับ"
                    value={rankSearch}
                    onChange={(e) => {
                      setRankSearch(e.target.value);
                      setRankPage(1);
                    }}
                    placeholder="ค้นหาชื่อ หรือ รหัสบุคลากร..."
                    className="ent-input ent-input-with-icon pr-4 w-full"
                  />
                </div>
              </div>
            </div>

            {/* Mobile View (< md) */}
            <div className="md:hidden divide-y divide-[var(--iw-border)]">
              {pagedRanking.length === 0 ? (
                <div className="p-8 text-center text-[14px] text-[var(--iw-text-secondary)]">
                  ไม่พบข้อมูลบุคลากรตามเงื่อนไขที่ค้นหา
                </div>
              ) : (
                pagedRanking.map((p: any, idx: number) => (
                  <div
                    key={p.personId}
                    role={onNavigate ? 'button' : undefined}
                    tabIndex={onNavigate ? 0 : undefined}
                    onClick={
                      onNavigate
                        ? () =>
                            onNavigate('hrAttendance', {
                              periodMode,
                              dailyDate,
                              monthValue,
                              yearValue,
                              fiscalYear,
                              customFrom,
                              customTo,
                              ...(p.departmentName ? { department: p.departmentName } : {}),
                            })
                        : undefined
                    }
                    onKeyDown={
                      onNavigate
                        ? (e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onNavigate('hrAttendance', {
                                periodMode,
                                dailyDate,
                                monthValue,
                                yearValue,
                                fiscalYear,
                                customFrom,
                                customTo,
                                ...(p.departmentName ? { department: p.departmentName } : {}),
                              });
                            }
                          }
                        : undefined
                    }
                    className={`p-4 space-y-2 bg-[var(--iw-surface)] ${
                      onNavigate
                        ? 'cursor-pointer transition-colors hover:bg-[var(--iw-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--iw-primary)]'
                        : ''
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="font-mono text-[12.5px] font-bold text-[var(--iw-primary)] mr-1.5 tabular-nums">
                          #{(rankPageSize === 'ALL' ? 0 : (rankPage - 1) * rankPageSize) + idx + 1}
                        </span>
                        <span className="font-bold text-[14.5px] text-[var(--iw-text)]">
                          {p.fullName}
                        </span>
                        <div className="text-[12.5px] text-[var(--iw-text-secondary)] mt-0.5">
                          <span className="font-mono">{p.personId}</span> · {p.departmentName}
                        </div>
                      </div>
                      <span className="font-mono text-[12.5px] text-[var(--iw-text-secondary)] shrink-0 tabular-nums">
                        {p.totalShifts} เวร
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] font-mono tabular-nums">
                      <span className="text-[var(--iw-warning-fg)] font-semibold">
                        สาย {p.lateOccurrences} ครั้ง
                      </span>
                      <span className="text-[var(--iw-text)] font-bold">
                        รวม {p.totalLateMinutes} น.
                      </span>
                      <span className="text-[var(--iw-danger-fg)] font-semibold">
                        ขาด/ไม่สแกนออก {p.noScanCount}/{p.missingCheckoutCount}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Desktop Table View (>= md) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="his-table">
                <thead>
                  <tr>
                    <th>ลำดับ</th>
                    <SortableHeader
                      label="ชื่อ-นามสกุล · รหัสบุคลากร"
                      sortKey="fullName"
                      activeSortKey={rankSortKey}
                      sortDir={rankSortDir}
                      onSort={handleSortRanking}
                    />
                    <SortableHeader
                      label="กลุ่มงาน / หน่วยงาน"
                      sortKey="departmentName"
                      activeSortKey={rankSortKey}
                      sortDir={rankSortDir}
                      onSort={handleSortRanking}
                    />
                    <SortableHeader
                      label="เวรทั้งหมด"
                      sortKey="totalShifts"
                      activeSortKey={rankSortKey}
                      sortDir={rankSortDir}
                      onSort={handleSortRanking}
                      align="right"
                    />
                    <SortableHeader
                      label="จำนวนครั้งที่สาย"
                      sortKey="lateOccurrences"
                      activeSortKey={rankSortKey}
                      sortDir={rankSortDir}
                      onSort={handleSortRanking}
                      align="right"
                    />
                    <SortableHeader
                      label="นาทีสายสะสม"
                      sortKey="totalLateMinutes"
                      activeSortKey={rankSortKey}
                      sortDir={rankSortDir}
                      onSort={handleSortRanking}
                      align="right"
                    />
                    <SortableHeader
                      label="เฉลี่ย (นาที/ครั้ง)"
                      sortKey="avgLateMinutesPerOccurrence"
                      activeSortKey={rankSortKey}
                      sortDir={rankSortDir}
                      onSort={handleSortRanking}
                      align="right"
                    />
                    <SortableHeader
                      label="ขาดสแกน / ไม่สแกนออก"
                      sortKey="noScanCount"
                      activeSortKey={rankSortKey}
                      sortDir={rankSortDir}
                      onSort={handleSortRanking}
                      align="right"
                    />
                  </tr>
                </thead>
                <tbody>
                  {pagedRanking.length === 0 ? (
                    <TableEmptyState colSpan={8} title="ไม่พบข้อมูลบุคลากรตามเงื่อนไขที่ค้นหา" />
                  ) : (
                    pagedRanking.map((p: any, idx: number) => (
                      <tr
                        key={p.personId}
                        onClick={
                          onNavigate
                            ? () =>
                                onNavigate('hrAttendance', {
                                  periodMode,
                                  dailyDate,
                                  monthValue,
                                  yearValue,
                                  fiscalYear,
                                  customFrom,
                                  customTo,
                                  ...(p.departmentName ? { department: p.departmentName } : {}),
                                })
                            : undefined
                        }
                        title={onNavigate ? 'คลิกเพื่อดูรายการลงเวลาของกลุ่มงานนี้' : undefined}
                        className={onNavigate ? 'cursor-pointer hover:bg-[var(--iw-surface-hover)]' : ''}
                      >
                        <td className="font-mono tabular-nums font-semibold text-[var(--iw-text-secondary)]">
                          #{(rankPageSize === 'ALL' ? 0 : (rankPage - 1) * rankPageSize) + idx + 1}
                        </td>
                        <td>
                          <div className="font-semibold text-[14px] text-[var(--iw-text)]">
                            {p.fullName}
                          </div>
                          <div className="text-[12px] text-[var(--iw-text-secondary)] font-mono mt-0.5">
                            {p.personId} · {p.personnelTypeName}
                          </div>
                        </td>
                        <td>{p.departmentName}</td>
                        <td className="text-right font-mono tabular-nums">{p.totalShifts}</td>
                        <td className="text-right font-mono tabular-nums font-semibold text-[var(--iw-warning-fg)]">
                          {p.lateOccurrences} ครั้ง
                        </td>
                        <td className="text-right font-mono tabular-nums font-bold">
                          {p.totalLateMinutes} นาที
                        </td>
                        <td className="text-right font-mono tabular-nums text-[var(--iw-text-secondary)]">
                          {p.avgLateMinutesPerOccurrence}
                        </td>
                        <td className="text-right font-mono tabular-nums text-[var(--iw-danger-fg)] font-semibold">
                          {p.noScanCount} / {p.missingCheckoutCount}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <TablePaginationBar
              totalItems={filteredAndSortedRanking.length}
              currentPage={rankPage}
              pageSize={rankPageSize}
              onPageChange={setRankPage}
              onPageSizeChange={setRankPageSize}
            />
          </div>
        </>
      ) : null}

      {/* KPI Drill-Down Modal */}
      <SharedModal
        open={Boolean(drillModal)}
        onClose={() => setDrillModal(null)}
        kickerText="รายละเอียดรายเวรจากฐานข้อมูลจริง"
        title={drillModal?.title || ''}
        subtitle={drillModal?.subtitle}
        footer={
          drillModal?.targetNav && onNavigate ? (
            <button
              type="button"
              onClick={() => {
                const target = drillModal.targetNav!;
                const targetFilter = drillModal.targetFilter;
                setDrillModal(null);
                onNavigate(target, targetFilter);
              }}
              className="ent-btn-primary w-full sm:w-auto"
            >
              <span>{drillModal.targetNavLabel}</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          ) : null
        }
      >
        {(() => {
          const allRows = drillModal?.rows || [];
          const pagedDrillRows =
            drillPageSize === 'ALL'
              ? allRows
              : allRows.slice((drillPage - 1) * drillPageSize, drillPage * drillPageSize);
          return (
            <div className="-mx-5 sm:-mx-6 -my-5">
              <div className="overflow-x-auto">
                <table className="his-table his-table-compact">
                  <thead>
                    <tr>
                      <th>วันที่</th>
                      <th>บุคลากร</th>
                      <th>กะ</th>
                      <th>เข้า / ออก</th>
                      <th className="text-right">สาย</th>
                      <th>สถานะ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {drillModal?.loading ? (
                      <tr>
                        <td colSpan={6} className="py-10 text-center text-[14px] text-[var(--iw-text-secondary)]">
                          กำลังดึงรายละเอียดรายการลงเวลาจากฐานข้อมูล...
                        </td>
                      </tr>
                    ) : pagedDrillRows.length === 0 ? (
                      <TableEmptyState
                        colSpan={6}
                        title="ไม่มีรายการในหมวดหมู่นี้สำหรับช่วงเวลาที่เลือก"
                      />
                    ) : (
                      pagedDrillRows.map((r: any) => (
                        <tr key={r.id}>
                          <td className="whitespace-nowrap">
                            <WorkDateHolidayCell
                              workDate={r.work_date}
                              personId={r.person_id}
                              departmentName={r.department_name}
                              compact
                            />
                          </td>
                          <td>
                            <div className="font-semibold text-[var(--iw-text)]">{r.full_name}</div>
                            <div className="text-[11.5px] font-mono text-[var(--iw-text-secondary)]">
                              {r.person_id}
                            </div>
                          </td>
                          <td className="whitespace-nowrap text-[12.5px]">{r.shift_name}</td>
                          <td className="font-mono tabular-nums whitespace-nowrap text-[12.5px]">
                            {r.check_in_time?.slice(11, 16) || '—'} /{' '}
                            {r.check_out_time?.slice(11, 16) || '—'}
                          </td>
                          <td className="text-right font-mono tabular-nums font-bold text-[var(--iw-warning-fg)] whitespace-nowrap text-[12.5px]">
                            {r.late_minutes > 0 ? `${r.late_minutes} น.` : '—'}
                          </td>
                          <td className="whitespace-nowrap">
                            <AttendanceStatusText
                              status={r.status}
                              secondaryFlags={r.secondary_flags}
                              earlyCheckoutMinutes={r.early_checkout_minutes}
                              compact
                            />
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              {allRows.length > 0 && (
                <TablePaginationBar
                  totalItems={allRows.length}
                  currentPage={drillPage}
                  pageSize={drillPageSize}
                  onPageChange={setDrillPage}
                  onPageSizeChange={setDrillPageSize}
                />
              )}
            </div>
          );
        })()}
      </SharedModal>
    </div>
  );
}
