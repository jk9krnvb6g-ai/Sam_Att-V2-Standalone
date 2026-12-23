/**
 * ============================================================================
 * หน้าเวลาปฏิบัติงานของฉัน (Personal Attendance, Shifts & Scans View)
 * ไฟล์: frontend/src/pages/MyAttendanceView.tsx
 * ============================================================================
 * หน้าที่หลัก:
 * - เรียกใช้งาน API กลุ่ม /api/Sam_Att/me/* ซึ่งบังคับตรวจสิทธิ์ Own-Only ที่ฝั่ง Backend
 * - แสดงข้อมูลเฉพาะของบุคลากรเจ้าของบัญชีที่ล็อกอินอยู่เท่านั้น แบ่งเป็น 3 แท็บ:
 *   1. ผลการลงเวลารายวัน (พร้อมคอลัมน์ออกก่อนเวลา ปุ่มเปิดดูหลักฐานเวลาสแกน และหมายเหตุ HR)
 *   2. ตารางเวรที่ได้รับมอบหมาย (สลับมุมมองรายการ / ปฏิทินรายเดือนได้จากข้อมูลจริง)
 *   3. ประวัติการสแกนลายนิ้วมือต้นฉบับของตนเอง
 */
import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { PanelRightOpen, CalendarDays, List, ChevronLeft, ChevronRight, Search, Download, Upload, Clock, CheckCircle2, CalendarOff, X } from 'lucide-react';
import { apiRequest, ApiClientError, downloadReportCenterXlsx, type AuthUser } from '../services/api.ts';
import { DepartmentShiftSubmitWorkspace } from '../components/shifts/DepartmentShiftSubmitWorkspace.tsx';
import {
  AttendanceStatusText,
  ReviewStatusLabel,
  ErrorBanner,
} from '../components/StatusText.tsx';
import { useToast } from '../components/common/ToastContext.tsx';
import {
  PageHeader,
  MetricStrip,
  TabBar,
  StatusBadge,
  PeriodFilterBar,
  CenteredModal,
  SortableHeader,
  TablePaginationBar,
  TableEmptyState,
  TableLoadingSkeleton,
  WorkDateHolidayCell,
  IconActionButton,
  type PageSizeOption,
} from '../components/common/SharedComponents.tsx';
import { PageHelpAction } from '../components/common/ContextualHelp.tsx';
import { type NavViewKey } from '../components/layout/Sidebar.tsx';
import { isAbortError } from '../hooks/useAsyncRequest.ts';
import { useEffectiveDatePolicy } from '../hooks/useEffectiveDatePolicy.ts';
import { useHolidayCalendarForDate } from '../hooks/useHolidayCalendar.ts';
import { resolveWorkDateHolidayMeta } from '../utils/holidayDateDisplay.ts';
import {
  formatThaiDate,
  formatThaiDateTime,
  resolvePeriodRange,
  getCurrentBangkokDateParts,
  getFiscalYearBeForDate,
  THAI_MONTHS,
  type PeriodMode,
} from '../utils/thaiFormat.ts';

const THAI_WEEKDAYS_SHORT = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];

export function MyAttendanceView({
  user,
  onNavigate,
}: {
  user: AuthUser;
  onNavigate?: (view: NavViewKey) => void;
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

  const [activeTab, setActiveTab] = useState<'attendance' | 'shifts' | 'rawScans'>('attendance');
  const [shiftDisplayMode, setShiftDisplayMode] = useState<'list' | 'calendar'>('list');
  const [calendarMonth, setCalendarMonth] = useState(initialBkk.currentYearMonth);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [attendanceData, setAttendanceData] = useState<any>(null);
  const [shiftsData, setShiftsData] = useState<any[]>([]);
  const [rawScansData, setRawScansData] = useState<any[]>([]);

  // Pagination & Sorting state
  const [statusFilter, setStatusFilter] = useState<'' | 'NORMAL' | 'LATE' | 'MISSING_OR_NO_SCAN'>('');
  const [sortKey, setSortKey] = useState('work_date');
  const [sortDir, setSortDir] = useState<'ASC' | 'DESC'>('DESC');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSizeOption>(25);

  const [shiftsSearch, setShiftsSearch] = useState('');
  const [shiftsPage, setShiftsPage] = useState(1);
  const [shiftsPageSize, setShiftsPageSize] = useState<PageSizeOption>(25);

  const [rawSearch, setRawSearch] = useState('');
  const [rawPage, setRawPage] = useState(1);
  const [rawPageSize, setRawPageSize] = useState<PageSizeOption>(25);

  // Detail Modals for inspecting attendance evidence, assigned shifts, and raw scans
  const [selectedRowModal, setSelectedRowModal] = useState<any | null>(null);
  const [selectedShiftModal, setSelectedShiftModal] = useState<any | null>(null);
  const [selectedRawScanModal, setSelectedRawScanModal] = useState<any | null>(null);
  const [selectedCalendarDayModal, setSelectedCalendarDayModal] = useState<any | null>(null);
  const [exportingOwnExcel, setExportingOwnExcel] = useState(false);
  const [showDeptSubmitWorkspace, setShowDeptSubmitWorkspace] = useState(false);
  const toast = useToast();
  const monthHolidays = useHolidayCalendarForDate(`${calendarMonth}-01`);

  const canSubmitDeptShift = Boolean(
    user.canSubmitDepartmentShift && user.departmentSubmitEligibility?.allowed
  );

  const filteredShifts = useMemo(() => {
    const q = shiftsSearch.trim().toLowerCase();
    if (!q) return shiftsData;
    return shiftsData.filter(
      (s) =>
        String(s.work_date || '').toLowerCase().includes(q) ||
        String(s.snapshot_shift_code || '').toLowerCase().includes(q) ||
        String(s.snapshot_shift_name || '').toLowerCase().includes(q)
    );
  }, [shiftsData, shiftsSearch]);

  const pagedShifts = useMemo(() => {
    if (shiftsPageSize === 'ALL') return filteredShifts;
    const start = (shiftsPage - 1) * shiftsPageSize;
    return filteredShifts.slice(start, start + shiftsPageSize);
  }, [filteredShifts, shiftsPage, shiftsPageSize]);

  const filteredRawScans = useMemo(() => {
    const q = rawSearch.trim().toLowerCase();
    if (!q) return rawScansData;
    return rawScansData.filter(
      (r) =>
        String(r.canonical_bkk_time || '').toLowerCase().includes(q) ||
        String(r.machine_no || '').toLowerCase().includes(q) ||
        String(r.enroll_number || '').toLowerCase().includes(q) ||
        String(r.used_shift_code || '').toLowerCase().includes(q)
    );
  }, [rawScansData, rawSearch]);

  const pagedRawScans = useMemo(() => {
    if (rawPageSize === 'ALL') return filteredRawScans;
    const start = (rawPage - 1) * rawPageSize;
    return filteredRawScans.slice(start, start + rawPageSize);
  }, [filteredRawScans, rawPage, rawPageSize]);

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

  const loadAbortRef = useRef<AbortController | null>(null);
  const loadSeqRef = useRef(0);

  const loadOwnData = useCallback(async () => {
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
      });
      const [att, sh, rs] = await Promise.all([
        apiRequest(`/me/attendance?${qs.toString()}`, { signal: controller.signal }),
        apiRequest('/me/shifts', { signal: controller.signal }),
        apiRequest('/me/raw-scans', { signal: controller.signal }),
      ]);
      if (controller.signal.aborted || seq !== loadSeqRef.current) return;
      setAttendanceData(att);
      setShiftsData(sh.items || []);
      setRawScansData(rs.items || []);
      setPage(1);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== loadSeqRef.current) return;
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถดึงข้อมูลการลงเวลาของคุณได้' });
      }
    } finally {
      if (seq === loadSeqRef.current && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [resolvedRange.dateFrom, resolvedRange.dateTo]);

  useEffect(() => {
    void loadOwnData();
    return () => {
      loadAbortRef.current?.abort();
    };
  }, [loadOwnData]);

  const summary = attendanceData?.summary;

  function handleSort(key: string) {
    if (sortKey === key) {
      setSortDir((d) => (d === 'ASC' ? 'DESC' : 'ASC'));
    } else {
      setSortKey(key);
      setSortDir('DESC');
    }
    setPage(1);
  }

  const sortedAttendanceItems = useMemo(() => {
    const rawItems = attendanceData?.items || [];
    const list = statusFilter
      ? rawItems.filter((row: any) => {
          const st = String(row.status || '').toUpperCase();
          if (statusFilter === 'NORMAL') return st === 'NORMAL';
          if (statusFilter === 'LATE') {
            return st === 'LATE' || Number(row.is_late || 0) === 1 || Number(row.late_minutes || 0) > 0;
          }
          if (statusFilter === 'MISSING_OR_NO_SCAN') {
            return st === 'NO_SCAN' || st === 'MISSING_CHECKIN' || st === 'MISSING_CHECKOUT';
          }
          return true;
        })
      : [...rawItems];
    list.sort((a: any, b: any) => {
      const valA = a[sortKey];
      const valB = b[sortKey];
      if (typeof valA === 'number' && typeof valB === 'number') {
        return sortDir === 'ASC' ? valA - valB : valB - valA;
      }
      return sortDir === 'ASC'
        ? String(valA || '').localeCompare(String(valB || ''), 'th')
        : String(valB || '').localeCompare(String(valA || ''), 'th');
    });
    return list;
  }, [attendanceData?.items, statusFilter, sortKey, sortDir]);

  const pagedAttendance = useMemo(() => {
    if (pageSize === 'ALL') return sortedAttendanceItems;
    const start = (page - 1) * pageSize;
    return sortedAttendanceItems.slice(start, start + pageSize);
  }, [sortedAttendanceItems, page, pageSize]);

  // Client-side monthly attendance status heatmap calendar built from shiftsData + attendanceData + holiday calendar
  const calendarModel = useMemo(() => {
    const [yrStr, moStr] = calendarMonth.split('-');
    const yr = Number(yrStr) || Number(initialBkk.currentYear);
    const mo = Number(moStr) || 1;
    const firstWeekday = new Date(Date.UTC(yr, mo - 1, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(yr, mo, 0)).getUTCDate();

    const byDate = new Map<string, any[]>();
    for (const s of shiftsData) {
      const key = String(s.work_date || '').slice(0, 10);
      if (!byDate.has(key)) byDate.set(key, []);
      byDate.get(key)!.push(s);
    }

    const attByDate = new Map<string, any[]>();
    for (const a of attendanceData?.items || []) {
      const key = String(a.work_date || '').slice(0, 10);
      if (!attByDate.has(key)) attByDate.set(key, []);
      attByDate.get(key)!.push(a);
    }

    const ownPid = user.approvedPersonId || user.personProfile?.person_id || null;
    const ownDept = user.personProfile?.department_name || null;

    const cells: Array<{
      ymd: string | null;
      day: number | null;
      shifts: any[];
      attendanceRows: any[];
      holidayMeta: ReturnType<typeof resolveWorkDateHolidayMeta> | null;
      statusTone: 'normal' | 'late' | 'missing' | 'holiday' | 'scheduled' | 'empty';
    }> = [];

    for (let i = 0; i < firstWeekday; i++) {
      cells.push({
        ymd: null,
        day: null,
        shifts: [],
        attendanceRows: [],
        holidayMeta: null,
        statusTone: 'empty',
      });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const ymd = `${yr}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const dayShifts = byDate.get(ymd) || [];
      const dayAtt = attByDate.get(ymd) || [];
      const holidayMeta = resolveWorkDateHolidayMeta({
        workDate: ymd,
        personId: ownPid,
        departmentName: ownDept,
        holidays: monthHolidays,
      });

      let statusTone: 'normal' | 'late' | 'missing' | 'holiday' | 'scheduled' | 'empty' = 'empty';
      const statuses = dayAtt.map((r) => String(r.status || '').toUpperCase());
      if (statuses.some((st) => st === 'NO_SCAN' || st === 'MISSING_CHECKIN' || st === 'MISSING_CHECKOUT')) {
        statusTone = 'missing';
      } else if (
        statuses.some((st) => st === 'LATE' || st === 'LATE_IN_PROGRESS' || st === 'EARLY_CHECKOUT') ||
        dayAtt.some((r) => Number(r.is_late || 0) === 1 || Number(r.late_minutes || 0) > 0)
      ) {
        statusTone = 'late';
      } else if (statuses.some((st) => st === 'NORMAL')) {
        statusTone = 'normal';
      } else if (holidayMeta.isSpecialRedDate) {
        statusTone = 'holiday';
      } else if (dayShifts.length > 0) {
        statusTone = 'scheduled';
      }

      cells.push({
        ymd,
        day: d,
        shifts: dayShifts,
        attendanceRows: dayAtt,
        holidayMeta,
        statusTone,
      });
    }
    const thaiLabel = `${THAI_MONTHS[mo - 1] || ''} ${yr + 543}`;
    return { yr, mo, thaiLabel, cells };
  }, [calendarMonth, shiftsData, attendanceData?.items, monthHolidays, initialBkk.currentYear, user.approvedPersonId, user.personProfile?.person_id, user.personProfile?.department_name]);

  function stepCalendarMonth(delta: number) {
    const dt = new Date(Date.UTC(calendarModel.yr, calendarModel.mo - 1 + delta, 1));
    const nextYm = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
    setCalendarMonth(nextYm);
  }

  const todayCard = attendanceData?.todayStatusCard;

  async function handleExportOwnExcel() {
    setExportingOwnExcel(true);
    try {
      await downloadReportCenterXlsx({
        reportType: 'OWN_ATTENDANCE',
        dateFrom: resolvedRange.dateFrom,
        dateTo: resolvedRange.dateTo,
      });
      toast.showSuccess('ดาวน์โหลดไฟล์ Excel เวลาปฏิบัติงานส่วนตัวเรียบร้อยแล้ว');
    } catch (err) {
      toast.showError(
        'ไม่สามารถดาวน์โหลดไฟล์ Excel ได้',
        err instanceof ApiClientError ? err.message : undefined
      );
    } finally {
      setExportingOwnExcel(false);
    }
  }

  function getLifecycleTone(state?: string) {
    switch (state) {
      case 'COMPLETE':
        return 'success' as const;
      case 'IN_PROGRESS':
      case 'AWAITING_CHECKIN':
        return 'info' as const;
      case 'LATE_IN_PROGRESS':
      case 'MISSING_CHECKOUT':
        return 'warning' as const;
      case 'NO_SCAN':
      case 'MISSING_CHECKIN':
        return 'danger' as const;
      case 'OFF_DAY':
      case 'APPROVED_LEAVE':
      case 'OFFICIAL_DUTY':
        return 'brand' as const;
      default:
        return 'neutral' as const;
    }
  }

  if (showDeptSubmitWorkspace && canSubmitDeptShift) {
    return (
      <DepartmentShiftSubmitWorkspace
        user={user}
        onBackToAttendance={() => setShowDeptSubmitWorkspace(false)}
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        category="ข้อมูลส่วนบุคคล"
        title="เวลาปฏิบัติงานและตารางเวรของฉัน"
        subtitle={`แสดงข้อมูลการลงเวลาเฉพาะของ ${user.displayName} (รหัสบุคลากร: ${user.approvedPersonId || 'ยังไม่ได้ผูกชื่อบุคลากร'})`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canSubmitDeptShift && (
              <button
                type="button"
                data-testid="my-attendance-dept-shift-submit-btn"
                onClick={() => setShowDeptSubmitWorkspace(true)}
                className="ent-btn-primary whitespace-nowrap shrink-0"
              >
                <Upload className="w-4 h-4" aria-hidden="true" />
                <span>ส่งข้อมูลตารางเวร</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleExportOwnExcel}
              disabled={exportingOwnExcel || !user.approvedPersonId}
              className="ent-btn-secondary whitespace-nowrap shrink-0"
            >
              <Download className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>{exportingOwnExcel ? 'กำลังส่งออก...' : 'ดาวน์โหลด Excel (.xlsx)'}</span>
            </button>
            <PageHelpAction
              guideKey="myAttendance"
              activeTabKey={activeTab}
              userRole={user.role}
              onNavigate={onNavigate}
            />
          </div>
        }
      />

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
      />

      <ErrorBanner error={error} onRetry={loadOwnData} />

      {!loading && todayCard && (
        <section
          aria-label="สถานะเวรวันนี้แบบเรียลไทม์"
          className="his-surface overflow-hidden"
        >
          <div className="px-5 py-4 border-b border-[var(--iw-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[var(--iw-surface-subtle)]">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] flex items-center justify-center shrink-0">
                {todayCard.holiday ? (
                  <CalendarOff className="w-4.5 h-4.5" aria-hidden="true" />
                ) : (
                  <Clock className="w-4.5 h-4.5" aria-hidden="true" />
                )}
              </div>
              <div className="min-w-0">
                <div className="text-[12px] font-semibold text-[var(--iw-primary)]">
                  สถานะเวรวันนี้แบบเรียลไทม์ · {formatThaiDate(todayCard.workDate)}
                </div>
                <div className="text-[16px] font-bold text-[var(--iw-text)] truncate">
                  {todayCard.shiftCode ? `${todayCard.shiftCode} · ` : ''}
                  {todayCard.shiftName || 'ไม่มีตารางเวรวันนี้'}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {todayCard.holiday && (
                <StatusBadge
                  tone="brand"
                  label={`${todayCard.holiday.holiday_name} (${todayCard.holiday.override_policy})`}
                  compact
                />
              )}
              <StatusBadge
                tone={getLifecycleTone(todayCard.lifecycleState)}
                label={todayCard.lifecycleLabelThai}
              />
            </div>
          </div>

          <div className="p-5 space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 divide-y sm:divide-y-0 sm:divide-x divide-[var(--iw-border)]">
              <div className="pt-1 sm:pt-0">
                <div className="text-[12px] text-[var(--iw-text-secondary)]">เวลาตามตารางเวร</div>
                <div className="font-mono font-bold text-[15px] text-[var(--iw-text)] tabular-nums mt-0.5">
                  {todayCard.scheduledStart && todayCard.scheduledEnd
                    ? `${String(todayCard.scheduledStart).slice(11, 16)} – ${String(todayCard.scheduledEnd).slice(11, 16)} น.`
                    : '—'}
                </div>
              </div>
              <div className="pt-2 sm:pt-0 sm:pl-4">
                <div className="text-[12px] text-[var(--iw-text-secondary)]">เวลาสแกนเข้า / ออกจริง</div>
                <div className="font-mono font-bold text-[15px] text-[var(--iw-text)] tabular-nums mt-0.5">
                  {todayCard.checkInTime ? String(todayCard.checkInTime).slice(11, 16) : '—'} /{' '}
                  {todayCard.checkOutTime ? String(todayCard.checkOutTime).slice(11, 16) : '—'}
                </div>
              </div>
              <div className="pt-2 sm:pt-0 sm:pl-4">
                <div className="text-[12px] text-[var(--iw-text-secondary)]">ช่วงรับสแกนเข้างานที่เหลือ</div>
                <div className="font-mono font-bold text-[15px] text-[var(--iw-primary-deep)] tabular-nums mt-0.5">
                  {typeof todayCard.remainingCheckinWindowMinutes === 'number'
                    ? `${todayCard.remainingCheckinWindowMinutes} นาที`
                    : todayCard.checkInTime
                      ? 'สแกนเข้าแล้ว'
                      : '—'}
                </div>
              </div>
              <div className="pt-2 sm:pt-0 sm:pl-4">
                <div className="text-[12px] text-[var(--iw-text-secondary)]">เวลาปฏิบัติงานคงเหลือ / สาย</div>
                <div className="font-mono font-bold text-[15px] text-[var(--iw-text)] tabular-nums mt-0.5">
                  {Number(todayCard.lateMinutes || 0) > 0 ? (
                    <span className="text-[var(--iw-warning-fg)]">สาย {todayCard.lateMinutes} นาที</span>
                  ) : typeof todayCard.remainingShiftMinutes === 'number' ? (
                    `เหลือ ${todayCard.remainingShiftMinutes} นาที`
                  ) : todayCard.isFinalized ? (
                    'สรุปผลแล้ว'
                  ) : (
                    '—'
                  )}
                </div>
              </div>
            </div>

            {Array.isArray(todayCard.phases) && todayCard.phases.length > 0 && (
              <div className="pt-4 border-t border-[var(--iw-border)]">
                <div className="grid grid-cols-1 sm:grid-cols-5 gap-2.5">
                  {todayCard.phases.map((p: any, idx: number) => (
                    <div
                      key={p.key || idx}
                      className={`px-3 py-2.5 rounded-lg border text-[12.5px] ${
                        p.active
                          ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] text-[var(--iw-primary-deep)]'
                          : p.completed
                            ? 'bg-[var(--iw-success-soft)] border-[var(--iw-success)]/30 text-[var(--iw-success-fg)]'
                            : 'bg-[var(--iw-surface-subtle)] border-[var(--iw-border)] text-[var(--iw-text-secondary)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 font-semibold">
                        <span className="truncate">{idx + 1}. {p.labelThai}</span>
                        {p.completed && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                      </div>
                      <div className="font-mono text-[11.5px] tabular-nums mt-1 opacity-85">
                        {p.at ? `${String(p.at).slice(11, 16)} น.` : '—'}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {summary && (
        <MetricStrip
          items={[
            {
              label: 'เวรปฏิบัติงานทั้งหมด',
              value: `${summary.totalShifts} เวร`,
              subtext: 'แสดงทั้งหมดในช่วงวันที่เลือก',
              tone: 'primary',
              active: activeTab === 'attendance' && statusFilter === '',
              onClick: () => {
                setActiveTab('attendance');
                setStatusFilter('');
                setPage(1);
              },
            },
            {
              label: 'ลงเวลาปกติ',
              value: `${summary.normalCount} เวร`,
              subtext: 'คลิกเพื่อกรองเฉพาะเวรปกติ',
              tone: 'success',
              active: activeTab === 'attendance' && statusFilter === 'NORMAL',
              onClick: () => {
                setActiveTab('attendance');
                setStatusFilter((prev) => (prev === 'NORMAL' ? '' : 'NORMAL'));
                setPage(1);
              },
            },
            {
              label: 'จำนวนครั้งที่มาสาย',
              value: `${summary.lateOccurrences} ครั้ง`,
              subtext: `สะสม ${summary.totalLateMinutes} นาที · คลิกเพื่อกรอง`,
              tone: summary.lateOccurrences > 0 ? 'warning' : 'neutral',
              active: activeTab === 'attendance' && statusFilter === 'LATE',
              onClick: () => {
                setActiveTab('attendance');
                setStatusFilter((prev) => (prev === 'LATE' ? '' : 'LATE'));
                setPage(1);
              },
            },
            {
              label: 'ขาดสแกน / ไม่สแกนออก',
              value: `${summary.noScanCount} / ${summary.missingCheckoutCount}`,
              subtext: 'คลิกเพื่อกรองรายการขาดสแกน',
              tone:
                summary.noScanCount + summary.missingCheckoutCount > 0 ? 'danger' : 'success',
              active: activeTab === 'attendance' && statusFilter === 'MISSING_OR_NO_SCAN',
              onClick: () => {
                setActiveTab('attendance');
                setStatusFilter((prev) =>
                  prev === 'MISSING_OR_NO_SCAN' ? '' : 'MISSING_OR_NO_SCAN'
                );
                setPage(1);
              },
            },
          ]}
        />
      )}

      {/* Underline Tab Navigation */}
      <div className="border-b border-[var(--iw-border)]">
        <TabBar
          variant="underline"
          activeKey={activeTab}
          onChange={(k) => setActiveTab(k as 'attendance' | 'shifts' | 'rawScans')}
          items={[
            {
              key: 'attendance',
              label: 'ผลการลงเวลารายวัน',
              count: attendanceData?.items?.length || 0,
            },
            {
              key: 'shifts',
              label: 'ตารางเวรของฉัน',
              count: shiftsData.length,
            },
            {
              key: 'rawScans',
              label: 'ประวัติการสแกนลายนิ้วมือ',
              count: rawScansData.length,
            },
          ]}
        />
      </div>

      {loading ? (
        <div className="his-surface overflow-hidden">
          <TableLoadingSkeleton rows={6} cols={6} />
        </div>
      ) : activeTab === 'attendance' ? (
        <div className="his-surface overflow-hidden">
          {statusFilter && (
            <div className="px-4 sm:px-5 py-2.5 border-b border-[var(--iw-border)] bg-[var(--iw-primary-soft)]/50 flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
              <span className="font-semibold text-[var(--iw-primary-deep)]">
                กำลังกรองแสดง:{' '}
                {statusFilter === 'NORMAL'
                  ? 'ลงเวลาปกติ'
                  : statusFilter === 'LATE'
                    ? 'มาสาย'
                    : 'ขาดสแกน / ไม่สแกนออก'}{' '}
                ({sortedAttendanceItems.length.toLocaleString('th-TH')} รายการ)
              </span>
              <button
                type="button"
                onClick={() => {
                  setStatusFilter('');
                  setPage(1);
                }}
                className="font-semibold text-[var(--iw-primary)] hover:underline cursor-pointer"
              >
                แสดงทั้งหมด
              </button>
            </div>
          )}
          {/* Mobile Card View (< md) */}
          <div className="md:hidden divide-y divide-[var(--iw-border)]">
            {pagedAttendance.length === 0 ? (
              <div className="p-8 text-center text-[14px] text-[var(--iw-text-secondary)]">
                ยังไม่มีข้อมูลผลการลงเวลาในช่วงวันที่เลือก
              </div>
            ) : (
              pagedAttendance.map((row: any) => {
                const rowNotes = (attendanceData?.notes || []).filter(
                  (n: any) => n.attendance_id === row.id
                );
                return (
                  <div
                    key={row.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedRowModal({ row, rowNotes })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedRowModal({ row, rowNotes });
                      }
                    }}
                    className="p-4 space-y-3 bg-[var(--iw-surface)] cursor-pointer transition-colors hover:bg-[var(--iw-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--iw-primary)]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <WorkDateHolidayCell
                          workDate={row.work_date}
                          personId={row.person_id || user.approvedPersonId || user.personProfile?.person_id}
                          departmentName={row.department_name}
                        />
                        <div className="text-[12.5px] text-[var(--iw-text-secondary)] mt-0.5">
                          {row.shift_name || row.shift_code || '—'} ·{' '}
                          <span className="font-mono tabular-nums">
                            {row.scheduled_start?.slice(11, 16)}–{row.scheduled_end?.slice(11, 16)} น.
                          </span>
                        </div>
                      </div>
                      <AttendanceStatusText
                        status={row.status}
                        secondaryFlags={row.secondary_flags}
                        earlyCheckoutMinutes={row.early_checkout_minutes}
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-3 pt-2.5 border-t border-[var(--iw-border)] text-[13px]">
                      <div>
                        <div className="text-[var(--iw-text-secondary)] text-[12px]">เวลาสแกนเข้า</div>
                        <div className="font-mono font-bold text-[var(--iw-text)] mt-0.5 tabular-nums">
                          {row.check_in_time ? `${row.check_in_time.slice(11, 16)} น.` : 'ไม่พบสแกนเข้า'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--iw-text-secondary)] text-[12px]">เวลาสแกนออก</div>
                        <div className="font-mono font-bold text-[var(--iw-text)] mt-0.5 tabular-nums">
                          {row.check_out_time ? `${row.check_out_time.slice(11, 16)} น.` : 'ไม่พบสแกนออก'}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                      <ReviewStatusLabel status={row.review_status} />
                      <div className="flex items-center gap-3">
                        {row.late_minutes > 0 && (
                          <span className="font-mono font-bold text-[var(--iw-warning-fg)] tabular-nums">
                            สาย {row.late_minutes} น.
                          </span>
                        )}
                        {Number(row.early_checkout_minutes || 0) > 0 && (
                          <span className="font-mono font-bold text-[var(--iw-danger-fg)] tabular-nums">
                            ออกก่อน {row.early_checkout_minutes} น.
                          </span>
                        )}
                      </div>
                    </div>

                    {rowNotes.length > 0 && (
                      <div className="p-2.5 rounded-lg bg-[var(--iw-primary-soft)] border border-[var(--iw-border)] text-[12.5px] text-[var(--iw-primary-deep)] space-y-1">
                        {rowNotes.map((n: any) => (
                          <div key={n.id}>หมายเหตุ HR: {n.note_text}</div>
                        ))}
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedRowModal({ row, rowNotes });
                      }}
                      className="ent-btn-secondary w-full"
                    >
                      <PanelRightOpen className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                      <span>ดูหลักฐานเวลาสแกน</span>
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {/* Desktop Table View (>= md) */}
          <div className="hidden md:block overflow-x-auto">
            <table className="his-table">
              <thead>
                <tr>
                  <SortableHeader
                    label="วันที่"
                    sortKey="work_date"
                    activeSortKey={sortKey}
                    sortDir={sortDir}
                    onSort={handleSort}
                  />
                  <SortableHeader
                    label="กะ"
                    sortKey="shift_name"
                    activeSortKey={sortKey}
                    sortDir={sortDir}
                    onSort={handleSort}
                  />
                  <th className="text-center">ตารางเวร</th>
                  <th className="text-center">เข้า</th>
                  <th className="text-center">ออก</th>
                  <SortableHeader
                    label="สาย"
                    sortKey="late_minutes"
                    activeSortKey={sortKey}
                    sortDir={sortDir}
                    onSort={handleSort}
                    align="right"
                  />
                  <SortableHeader
                    label="ออกก่อน"
                    sortKey="early_checkout_minutes"
                    activeSortKey={sortKey}
                    sortDir={sortDir}
                    onSort={handleSort}
                    align="right"
                  />
                  <SortableHeader
                    label="สถานะ"
                    sortKey="status"
                    activeSortKey={sortKey}
                    sortDir={sortDir}
                    onSort={handleSort}
                  />
                  <th>ตรวจ HR</th>
                  <th className="text-right">หลักฐาน</th>
                </tr>
              </thead>
              <tbody>
                {pagedAttendance.length === 0 ? (
                  <TableEmptyState colSpan={10} title="ยังไม่มีข้อมูลผลการลงเวลาในช่วงวันที่เลือก" />
                ) : (
                  pagedAttendance.map((row: any) => {
                    const rowNotes = (attendanceData?.notes || []).filter(
                      (n: any) => n.attendance_id === row.id
                    );
                    const earlyMins = Number(row.early_checkout_minutes || 0);
                    return (
                      <tr key={row.id}>
                        <td className="whitespace-nowrap">
                          <WorkDateHolidayCell
                            workDate={row.work_date}
                            personId={row.person_id || user.approvedPersonId || user.personProfile?.person_id}
                            departmentName={row.department_name}
                            compact
                          />
                        </td>
                        <td className="font-semibold text-[var(--iw-text)]">
                          {row.shift_name || row.shift_code || '—'}
                        </td>
                        <td className="text-center font-mono tabular-nums text-[var(--iw-text-secondary)] whitespace-nowrap">
                          {row.scheduled_start?.slice(11, 16)}–{row.scheduled_end?.slice(11, 16)}
                        </td>
                        <td className="text-center font-mono tabular-nums text-[var(--iw-text)] font-medium whitespace-nowrap">
                          {row.check_in_time ? `${row.check_in_time.slice(11, 16)}` : '—'}
                        </td>
                        <td className="text-center font-mono tabular-nums text-[var(--iw-text)] font-medium whitespace-nowrap">
                          {row.check_out_time ? `${row.check_out_time.slice(11, 16)}` : '—'}
                        </td>
                        <td className="text-right font-mono tabular-nums whitespace-nowrap">
                          {row.late_minutes > 0 ? (
                            <span className="font-bold text-[var(--iw-warning-fg)]">{row.late_minutes} น.</span>
                          ) : (
                            <span className="text-[var(--iw-text-muted)]">—</span>
                          )}
                        </td>
                        <td className="text-right font-mono tabular-nums whitespace-nowrap">
                          {earlyMins > 0 ? (
                            <span className="font-bold text-[var(--iw-danger-fg)]">{earlyMins} น.</span>
                          ) : (
                            <span className="text-[var(--iw-text-muted)]">—</span>
                          )}
                        </td>
                        <td>
                          <AttendanceStatusText
                            status={row.status}
                            secondaryFlags={row.secondary_flags}
                            earlyCheckoutMinutes={row.early_checkout_minutes}
                            compact
                          />
                          {row.leave_type && (
                            <div className="text-[11.5px] text-[var(--iw-primary-deep)] mt-0.5 whitespace-nowrap">
                              ลา {row.leave_start_time}–{row.leave_end_time}
                            </div>
                          )}
                        </td>
                        <td>
                          <ReviewStatusLabel status={row.review_status} compact />
                          {rowNotes.length > 0 && (
                            <div
                              className="text-[11.5px] text-[var(--iw-primary-deep)] mt-0.5 truncate max-w-[160px]"
                              title={rowNotes.map((n: any) => n.note_text).join(' / ')}
                            >
                              {rowNotes[0].note_text}
                            </div>
                          )}
                        </td>
                        <td className="text-right">
                          <IconActionButton
                            icon={<PanelRightOpen className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />}
                            label="ดูหลักฐานเวลาสแกน"
                            onClick={() => setSelectedRowModal({ row, rowNotes })}
                          />
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <TablePaginationBar
            totalItems={sortedAttendanceItems.length}
            currentPage={page}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        </div>
      ) : activeTab === 'shifts' ? (
        <div className="his-surface overflow-hidden">
          {/* Sub-bar: List vs Monthly Calendar View Toggle */}
          <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--iw-border)] bg-[var(--iw-surface-subtle)] flex flex-wrap items-center justify-between gap-3">
            <div className="text-[14px] font-semibold text-[var(--iw-text)]">
              ตารางเวรที่ได้รับมอบหมายทั้งหมด ({shiftsData.length} รายการ)
            </div>
            <div className="ent-tab-bar">
              <button
                type="button"
                onClick={() => setShiftDisplayMode('list')}
                className={`ent-tab-btn inline-flex items-center gap-1.5 ${
                  shiftDisplayMode === 'list' ? 'ent-tab-btn-active' : ''
                }`}
              >
                <List className="w-4 h-4" aria-hidden="true" />
                <span>มุมมองรายการ</span>
              </button>
              <button
                type="button"
                onClick={() => setShiftDisplayMode('calendar')}
                className={`ent-tab-btn inline-flex items-center gap-1.5 ${
                  shiftDisplayMode === 'calendar' ? 'ent-tab-btn-active' : ''
                }`}
              >
                <CalendarDays className="w-4 h-4" aria-hidden="true" />
                <span>มุมมองปฏิทิน</span>
              </button>
            </div>
          </div>

          {shiftDisplayMode === 'calendar' ? (
            <div className="p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => stepCalendarMonth(-1)}
                  className="ent-btn-secondary h-9 px-3 text-[13px]"
                >
                  <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                  <span>เดือนก่อน</span>
                </button>
                <div className="text-[16px] font-bold text-[var(--iw-text)]">
                  {calendarModel.thaiLabel}
                </div>
                <button
                  type="button"
                  onClick={() => stepCalendarMonth(1)}
                  className="ent-btn-secondary h-9 px-3 text-[13px]"
                >
                  <span>เดือนถัดไป</span>
                  <ChevronRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--iw-text-secondary)]">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded-xs bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/50" />
                    ลงเวลาปกติ
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded-xs bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/50" />
                    มาสาย / ออกก่อนเวลา
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded-xs bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/50" />
                    ไม่สแกน / ขาดสแกน
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded-xs bg-[#FEE2E2] dark:bg-rose-950/50 border border-rose-300 dark:border-rose-800" />
                    วันหยุด / เสาร์–อาทิตย์
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded-xs bg-[var(--iw-primary-soft)] border border-[var(--iw-primary)]/40" />
                    มีตารางเวร
                  </span>
                </div>
                <span className="text-[11.5px] text-[var(--iw-text-muted)]">
                  คลิกวันที่เพื่อดูรายละเอียดเวรและหลักฐานสแกน
                </span>
              </div>

              <div className="overflow-x-auto">
                <div className="min-w-[640px]">
                  <div className="grid grid-cols-7 border-t border-l border-[var(--iw-border)] bg-[var(--iw-surface-subtle)]">
                    {THAI_WEEKDAYS_SHORT.map((dayName, i) => (
                      <div
                        key={dayName}
                        className={`py-2 px-2 text-center text-[12.5px] font-bold border-r border-b border-[var(--iw-border)] ${
                          i === 0 || i === 6 ? 'text-[var(--iw-danger-fg)] bg-[#FEE2E2]/70 dark:bg-rose-950/35' : 'text-[var(--iw-primary-deep)]'
                        }`}
                      >
                        {dayName}
                      </div>
                    ))}
                  </div>
                  <div className="grid grid-cols-7 border-l border-[var(--iw-border)]" data-testid="my-attendance-heatmap-calendar">
                    {calendarModel.cells.map((cell, idx) => {
                      const hasDetail = Boolean(
                        cell.ymd && (cell.shifts.length > 0 || cell.attendanceRows.length > 0 || cell.holidayMeta?.isSpecialRedDate)
                      );
                      const cellBgClass = !cell.ymd
                        ? 'bg-[var(--iw-surface-subtle)]/60'
                        : cell.statusTone === 'missing'
                          ? 'bg-[var(--iw-danger-soft)]/70'
                          : cell.statusTone === 'late'
                            ? 'bg-[var(--iw-warning-soft)]/70'
                            : cell.statusTone === 'normal'
                              ? 'bg-[var(--iw-success-soft)]/70'
                              : cell.holidayMeta?.isSpecialRedDate
                                ? 'bg-[#FEE2E2]/65 dark:bg-rose-950/30'
                                : cell.statusTone === 'scheduled'
                                  ? 'bg-[var(--iw-primary-soft)]/45'
                                  : 'bg-[var(--iw-surface)]';
                      return (
                        <div
                          key={cell.ymd || `blank-${idx}`}
                          role={hasDetail ? 'button' : undefined}
                          tabIndex={hasDetail ? 0 : undefined}
                          onClick={hasDetail ? () => setSelectedCalendarDayModal(cell) : undefined}
                          onKeyDown={
                            hasDetail
                              ? (e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    setSelectedCalendarDayModal(cell);
                                  }
                                }
                              : undefined
                          }
                          className={`min-h-[94px] p-2 border-r border-b border-[var(--iw-border)] transition-colors ${cellBgClass} ${
                            hasDetail
                              ? 'cursor-pointer hover:ring-1 hover:ring-inset hover:ring-[var(--iw-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--iw-primary)]'
                              : ''
                          }`}
                        >
                          {cell.day !== null && (
                            <>
                              <div className="flex items-center justify-between gap-1 mb-1.5">
                                <span
                                  className={`text-[12px] font-mono font-bold tabular-nums ${
                                    cell.holidayMeta?.isSpecialRedDate
                                      ? 'text-[var(--iw-danger-fg)]'
                                      : 'text-[var(--iw-text-secondary)]'
                                  }`}
                                >
                                  {cell.day}
                                </span>
                                {cell.holidayMeta?.isHoliday && (
                                  <span
                                    className="text-[10px] font-semibold text-[var(--iw-danger-fg)] truncate max-w-[85px]"
                                    title={cell.holidayMeta.combinedRedLabel || undefined}
                                  >
                                    {cell.holidayMeta.holidayNames[0] || 'วันหยุด'}
                                  </span>
                                )}
                              </div>
                              <div className="space-y-1">
                                {cell.shifts.map((s) => (
                                  <div
                                    key={s.id}
                                    className="px-2 py-1 rounded-md bg-[var(--iw-surface)]/90 border border-[var(--iw-border)] text-[11.5px] leading-tight"
                                  >
                                    <div className="font-bold text-[var(--iw-primary-deep)] truncate">
                                      {s.snapshot_shift_code} · {s.snapshot_shift_name}
                                    </div>
                                    <div className="font-mono text-[10.5px] text-[var(--iw-text-secondary)] tabular-nums">
                                      {s.snapshot_start_time}–{s.snapshot_end_time}
                                    </div>
                                  </div>
                                ))}
                                {cell.attendanceRows.map((a) => (
                                  <div key={`att-${a.id}`} className="pt-0.5">
                                    <AttendanceStatusText
                                      status={a.status}
                                      secondaryFlags={a.secondary_flags}
                                      earlyCheckoutMinutes={a.early_checkout_minutes}
                                      compact
                                    />
                                  </div>
                                ))}
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="px-4 sm:px-5 py-3 border-b border-[var(--iw-border)] bg-[var(--iw-surface)] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="relative flex-1 max-w-sm">
                  <Search className="w-4 h-4 text-[var(--iw-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    aria-label="ค้นหาตารางเวรของฉัน"
                    value={shiftsSearch}
                    onChange={(e) => {
                      setShiftsSearch(e.target.value);
                      setShiftsPage(1);
                    }}
                    placeholder="ค้นหาวันที่ รหัสกะ หรือชื่อกะ..."
                    className="ent-input ent-input-with-icon pr-9 w-full"
                  />
                  {shiftsSearch && (
                    <button
                      type="button"
                      onClick={() => {
                        setShiftsSearch('');
                        setShiftsPage(1);
                      }}
                      aria-label="ล้างคำค้นหาตารางเวร"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded text-[var(--iw-text-muted)] hover:text-[var(--iw-text)] hover:bg-[var(--iw-surface-hover)] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
                <span className="text-[12.5px] text-[var(--iw-text-secondary)] tabular-nums">
                  พบ {filteredShifts.length} รายการ
                </span>
              </div>

              {/* Mobile Card View (< md) */}
              <div className="md:hidden divide-y divide-[var(--iw-border)]">
                {pagedShifts.length === 0 ? (
                  <div className="p-8 text-center text-[14px] text-[var(--iw-text-secondary)]">
                    {shiftsSearch ? 'ไม่พบตารางเวรที่ตรงกับคำค้นหา' : 'ยังไม่มีตารางเวรที่มอบหมายให้คุณ'}
                  </div>
                ) : (
                  pagedShifts.map((s) => (
                    <div
                      key={s.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => setSelectedShiftModal(s)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedShiftModal(s);
                        }
                      }}
                      className="p-4 space-y-2 bg-[var(--iw-surface)] cursor-pointer transition-colors hover:bg-[var(--iw-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--iw-primary)]"
                    >
                      <div className="flex items-center justify-between">
                        <WorkDateHolidayCell
                          workDate={s.work_date}
                          personId={s.person_id || user.approvedPersonId || user.personProfile?.person_id}
                          departmentName={s.department_name}
                        />
                        <span className="font-mono text-[12.5px] font-bold text-[var(--iw-primary-deep)]">
                          {s.snapshot_shift_code}
                        </span>
                      </div>
                      <div className="text-[14px] font-semibold text-[var(--iw-text)]">
                        {s.snapshot_shift_name}
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-[13px] pt-1 text-[var(--iw-text-secondary)]">
                        <div>
                          เวลาเข้า–ออก:{' '}
                          <strong className="font-mono text-[var(--iw-text)] tabular-nums">
                            {s.snapshot_start_time}–{s.snapshot_end_time} น.
                          </strong>
                        </div>
                        <div>
                          ผ่อนผันสาย:{' '}
                          <strong className="text-[var(--iw-success-fg)] tabular-nums">
                            {s.snapshot_grace_minutes} นาที
                          </strong>
                        </div>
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
                      <th>วันที่</th>
                      <th>รหัสกะ</th>
                      <th>ชื่อกะทำงาน</th>
                      <th className="text-center">เวลา</th>
                      <th className="text-right">ผ่อนผัน</th>
                      <th className="text-center">ตัดรอบ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedShifts.length === 0 ? (
                      <TableEmptyState
                        colSpan={6}
                        title={
                          shiftsSearch
                            ? 'ไม่พบตารางเวรที่ตรงกับคำค้นหา'
                            : 'ยังไม่มีตารางเวรที่มอบหมายให้คุณ'
                        }
                      />
                    ) : (
                      pagedShifts.map((s) => (
                        <tr key={s.id}>
                          <td className="whitespace-nowrap">
                            <WorkDateHolidayCell
                              workDate={s.work_date}
                              personId={s.person_id || user.approvedPersonId || user.personProfile?.person_id}
                              departmentName={s.department_name}
                              compact
                            />
                          </td>
                          <td className="font-mono font-bold text-[var(--iw-primary-deep)] whitespace-nowrap">
                            {s.snapshot_shift_code}
                          </td>
                          <td className="font-semibold text-[var(--iw-text)]">{s.snapshot_shift_name}</td>
                          <td className="text-center font-mono tabular-nums text-[var(--iw-text)] whitespace-nowrap">
                            {s.snapshot_start_time}–{s.snapshot_end_time}
                          </td>
                          <td className="text-right font-mono tabular-nums text-[var(--iw-text-secondary)] whitespace-nowrap">
                            {s.snapshot_grace_minutes} น.
                          </td>
                          <td className="text-center font-mono tabular-nums text-[var(--iw-text-secondary)] whitespace-nowrap">
                            {s.snapshot_cutoff_time}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <TablePaginationBar
                totalItems={filteredShifts.length}
                currentPage={shiftsPage}
                pageSize={shiftsPageSize}
                onPageChange={setShiftsPage}
                onPageSizeChange={setShiftsPageSize}
              />
            </>
          )}
        </div>
      ) : (
        <div className="his-surface overflow-hidden">
          <div className="px-4 sm:px-5 py-3 border-b border-[var(--iw-border)] bg-[var(--iw-surface-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-4 h-4 text-[var(--iw-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                aria-label="ค้นหาประวัติการสแกนของฉัน"
                value={rawSearch}
                onChange={(e) => {
                  setRawSearch(e.target.value);
                  setRawPage(1);
                }}
                placeholder="ค้นหาเวลาสแกน หมายเลขเครื่อง หรือรหัสกะ..."
                className="ent-input ent-input-with-icon pr-9 w-full"
              />
              {rawSearch && (
                <button
                  type="button"
                  onClick={() => {
                    setRawSearch('');
                    setRawPage(1);
                  }}
                  aria-label="ล้างคำค้นหาประวัติการสแกน"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded text-[var(--iw-text-muted)] hover:text-[var(--iw-text)] hover:bg-[var(--iw-surface-hover)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
            <span className="text-[12.5px] text-[var(--iw-text-secondary)] tabular-nums">
              พบ {filteredRawScans.length} รายการ
            </span>
          </div>

          {/* Mobile Card View (< md) */}
          <div className="md:hidden divide-y divide-[var(--iw-border)]">
            {pagedRawScans.length === 0 ? (
              <div className="p-8 text-center text-[14px] text-[var(--iw-text-secondary)]">
                {rawSearch ? 'ไม่พบประวัติการสแกนที่ตรงกับคำค้นหา' : 'ไม่พบข้อมูลสแกนต้นฉบับของคุณ'}
              </div>
            ) : (
              pagedRawScans.map((r) => (
                <div
                  key={r.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedRawScanModal(r)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedRawScanModal(r);
                    }
                  }}
                  className="p-4 space-y-2 bg-[var(--iw-surface)] cursor-pointer transition-colors hover:bg-[var(--iw-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--iw-primary)]"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-[14.5px] text-[var(--iw-text)]">
                      {formatThaiDateTime(r.canonical_bkk_time)}
                    </span>
                    <span className="font-mono text-[12.5px] font-semibold text-[var(--iw-primary-deep)]">
                      เครื่อง #{r.machine_no}
                    </span>
                  </div>
                  <div className="text-[13px] text-[var(--iw-text)] font-medium">
                    {r.in_out_mode === 0 ? 'สแกนเข้างาน (โหมด 0)' : 'สแกนออกงาน (โหมด 1)'} · รหัสสแกน{' '}
                    <span className="font-mono">{r.enroll_number}</span>
                  </div>
                  <div>
                    {r.usage_role === 'CHECK_IN' ? (
                      <StatusBadge tone="success">
                        ใช้เป็นสแกนเข้า ({r.used_shift_code || `เวร #${r.used_attendance_id}`})
                      </StatusBadge>
                    ) : r.usage_role === 'CHECK_OUT' ? (
                      <StatusBadge tone="info">
                        ใช้เป็นสแกนออก ({r.used_shift_code || `เวร #${r.used_attendance_id}`})
                      </StatusBadge>
                    ) : (
                      <StatusBadge tone="neutral">สแกนเพิ่มเติม (ไม่ถูกใช้จับคู่)</StatusBadge>
                    )}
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
                  <th>เวลาที่สแกน</th>
                  <th>เครื่อง</th>
                  <th>รหัสสแกน</th>
                  <th>โหมด</th>
                  <th>การจับคู่เวร</th>
                </tr>
              </thead>
              <tbody>
                {pagedRawScans.length === 0 ? (
                  <TableEmptyState
                    colSpan={5}
                    title={
                      rawSearch
                        ? 'ไม่พบประวัติการสแกนที่ตรงกับคำค้นหา'
                        : 'ไม่พบข้อมูลสแกนต้นฉบับของคุณ'
                    }
                  />
                ) : (
                  pagedRawScans.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <div className="font-semibold text-[var(--iw-text)]">
                          {formatThaiDateTime(r.canonical_bkk_time)}
                        </div>
                        <div className="text-[11.5px] font-mono text-[var(--iw-text-secondary)] tabular-nums">
                          {r.canonical_bkk_time}
                        </div>
                      </td>
                      <td className="font-mono tabular-nums font-semibold text-[var(--iw-text)] whitespace-nowrap">
                        #{r.machine_no}
                      </td>
                      <td className="font-mono tabular-nums text-[var(--iw-text)]">{r.enroll_number}</td>
                      <td className="font-medium text-[var(--iw-text)]">
                        <div>{r.in_out_mode === 0 ? 'เข้า (0)' : 'ออก (1)'}</div>
                        <div className="text-[11.5px] font-mono text-[var(--iw-text-secondary)]">
                          v={r.verify_mode} · w={r.work_code}
                        </div>
                      </td>
                      <td>
                        {r.usage_role === 'CHECK_IN' ? (
                          <StatusBadge tone="success" compact>
                            เข้า ({r.used_shift_code || `#${r.used_attendance_id}`})
                          </StatusBadge>
                        ) : r.usage_role === 'CHECK_OUT' ? (
                          <StatusBadge tone="info" compact>
                            ออก ({r.used_shift_code || `#${r.used_attendance_id}`})
                          </StatusBadge>
                        ) : (
                          <StatusBadge tone="neutral" compact>สแกนเพิ่มเติม</StatusBadge>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <TablePaginationBar
            totalItems={filteredRawScans.length}
            currentPage={rawPage}
            pageSize={rawPageSize}
            onPageChange={setRawPage}
            onPageSizeChange={setRawPageSize}
          />
        </div>
      )}

      {/* Personal Shift & Raw Scan Evidence Modal */}
      <CenteredModal
        open={Boolean(selectedRowModal)}
        onClose={() => setSelectedRowModal(null)}
        size="md"
        testId="my-attendance-evidence-modal"
        kickerText="หลักฐานการลงเวลาปฏิบัติงานส่วนบุคคล"
        title={
          selectedRowModal
            ? `วันที่ ${formatThaiDate(selectedRowModal.row.work_date)}`
            : ''
        }
        subtitle={
          selectedRowModal
            ? `กะทำงาน: ${selectedRowModal.row.shift_name} · รหัสบุคลากร: ${user.approvedPersonId}`
            : ''
        }
      >
        {selectedRowModal && (
          <div className="space-y-5">
            <div className="divide-y divide-[var(--iw-border)] border border-[var(--iw-border)] rounded-xl bg-[var(--iw-surface)] overflow-hidden">
              <div className="p-4">
                <div className="text-[12px] text-[var(--iw-text-secondary)]">เวลาเริ่ม–สิ้นสุดตามตารางเวร</div>
                <div className="font-mono font-bold text-[var(--iw-text)] text-[15px] mt-1 tabular-nums">
                  {selectedRowModal.row.scheduled_start} ถึง {selectedRowModal.row.scheduled_end}
                </div>
              </div>
              {selectedRowModal.row.leave_type && (
                <div className="p-4 bg-[var(--iw-surface-subtle)]">
                  <div className="text-[12px] text-[var(--iw-text-secondary)]">ช่วงเวลาที่ใช้ประเมินจริง (หักช่วงลาครึ่งวัน)</div>
                  <div className="font-mono font-semibold text-[var(--iw-primary-deep)] text-[13.5px] mt-0.5 tabular-nums">
                    {selectedRowModal.row.evaluated_start_time} ถึง {selectedRowModal.row.evaluated_end_time} (ลา{' '}
                    {selectedRowModal.row.leave_start_time}–{selectedRowModal.row.leave_end_time} น.)
                  </div>
                </div>
              )}
              <div className="p-4">
                <div className="text-[12px] text-[var(--iw-text-secondary)]">สถานะการลงเวลา / นาทีสาย / ออกก่อนเวลา</div>
                <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
                  <AttendanceStatusText
                    status={selectedRowModal.row.status}
                    secondaryFlags={selectedRowModal.row.secondary_flags}
                    earlyCheckoutMinutes={selectedRowModal.row.early_checkout_minutes}
                  />
                  {selectedRowModal.row.late_minutes > 0 && (
                    <span className="font-mono font-bold text-[var(--iw-warning-fg)] text-[13px] tabular-nums">
                      (สาย {selectedRowModal.row.late_minutes} นาที)
                    </span>
                  )}
                  {Number(selectedRowModal.row.early_checkout_minutes || 0) > 0 && (
                    <span className="font-mono font-bold text-[var(--iw-danger-fg)] text-[13px] tabular-nums">
                      (ออกก่อนเวลา {selectedRowModal.row.early_checkout_minutes} นาที)
                    </span>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-[var(--iw-border)] bg-[var(--iw-surface-subtle)]">
                <div className="p-4">
                  <div className="text-[12px] text-[var(--iw-text-secondary)]">หลักฐานเวลาสแกนเข้า</div>
                  <div className="font-mono font-semibold text-[var(--iw-text)] mt-1 tabular-nums">
                    {selectedRowModal.row.check_in_time || 'ไม่พบสแกนเข้า'}
                  </div>
                  <div className="text-[11.5px] font-mono text-[var(--iw-text-secondary)] mt-0.5">
                    รหัสอ้างอิงสแกน: #{selectedRowModal.row.check_in_raw_scan_id || '—'}
                  </div>
                </div>
                <div className="p-4">
                  <div className="text-[12px] text-[var(--iw-text-secondary)]">หลักฐานเวลาสแกนออก</div>
                  <div className="font-mono font-semibold text-[var(--iw-text)] mt-1 tabular-nums">
                    {selectedRowModal.row.check_out_time || 'ไม่พบสแกนออก'}
                  </div>
                  <div className="text-[11.5px] font-mono text-[var(--iw-text-secondary)] mt-0.5">
                    รหัสอ้างอิงสแกน: #{selectedRowModal.row.check_out_raw_scan_id || '—'}
                  </div>
                </div>
              </div>
            </div>

            {selectedRowModal.rowNotes?.length > 0 && (
              <div className="space-y-2">
                <div className="font-bold text-[var(--iw-text)] text-[14.5px]">
                  หมายเหตุรับรองจากเจ้าหน้าที่งานบุคคล (HR)
                </div>
                {selectedRowModal.rowNotes.map((n: any) => (
                  <div
                    key={n.id}
                    className="p-4 bg-[var(--iw-primary-soft)] border border-[var(--iw-border)] rounded-xl text-[var(--iw-text)]"
                  >
                    <div className="font-semibold text-[var(--iw-primary-deep)]">{n.reason_type}</div>
                    <div className="mt-1 text-[13.5px]">{n.note_text}</div>
                    <div className="text-[12px] text-[var(--iw-text-secondary)] mt-1">
                      บันทึกโดย: {n.created_by}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </CenteredModal>

      {/* Personal Shift Detail Modal */}
      <CenteredModal
        open={Boolean(selectedShiftModal)}
        onClose={() => setSelectedShiftModal(null)}
        size="sm"
        testId="my-shift-detail-modal"
        kickerText="รายละเอียดตารางเวรที่ได้รับมอบหมาย"
        title={selectedShiftModal ? `วันที่ ${formatThaiDate(selectedShiftModal.work_date)}` : ''}
        subtitle={
          selectedShiftModal
            ? `${selectedShiftModal.snapshot_shift_code} · ${selectedShiftModal.snapshot_shift_name}`
            : ''
        }
      >
        {selectedShiftModal && (
          <dl className="his-surface divide-y divide-[var(--iw-border)] text-[13.5px]">
            <div className="p-3.5 flex justify-between gap-4">
              <dt className="text-[var(--iw-text-muted)]">เวลาเข้า–ออกเวร</dt>
              <dd className="font-mono font-bold text-[var(--iw-text)] tabular-nums">
                {selectedShiftModal.snapshot_start_time}–{selectedShiftModal.snapshot_end_time} น.
              </dd>
            </div>
            <div className="p-3.5 flex justify-between gap-4">
              <dt className="text-[var(--iw-text-muted)]">ผ่อนผันสาย</dt>
              <dd className="font-mono font-semibold text-[var(--iw-success-fg)] tabular-nums">
                {selectedShiftModal.snapshot_grace_minutes} นาที
              </dd>
            </div>
            <div className="p-3.5 flex justify-between gap-4">
              <dt className="text-[var(--iw-text-muted)]">เวลาตัดรอบวัน</dt>
              <dd className="font-mono text-[var(--iw-text)] tabular-nums">
                {selectedShiftModal.snapshot_cutoff_time || '—'}
              </dd>
            </div>
          </dl>
        )}
      </CenteredModal>

      {/* Personal Raw Scan Detail Modal */}
      <CenteredModal
        open={Boolean(selectedRawScanModal)}
        onClose={() => setSelectedRawScanModal(null)}
        size="sm"
        testId="my-raw-scan-detail-modal"
        kickerText="หลักฐานการสแกนนิ้วส่วนบุคคล"
        title={
          selectedRawScanModal
            ? formatThaiDateTime(selectedRawScanModal.canonical_bkk_time)
            : ''
        }
        subtitle={selectedRawScanModal ? `เครื่องสแกน #${selectedRawScanModal.machine_no}` : ''}
      >
        {selectedRawScanModal && (
          <dl className="his-surface divide-y divide-[var(--iw-border)] text-[13.5px]">
            <div className="p-3.5 flex justify-between gap-4">
              <dt className="text-[var(--iw-text-muted)]">รหัสสแกน (Enroll)</dt>
              <dd className="font-mono font-bold text-[var(--iw-primary-deep)] tabular-nums">
                {selectedRawScanModal.enroll_number}
              </dd>
            </div>
            <div className="p-3.5 flex justify-between gap-4">
              <dt className="text-[var(--iw-text-muted)]">โหมดการสแกน</dt>
              <dd className="text-[var(--iw-text)]">
                {selectedRawScanModal.in_out_mode === 0
                  ? 'สแกนเข้างาน (โหมด 0)'
                  : 'สแกนออกงาน (โหมด 1)'}
              </dd>
            </div>
            <div className="p-3.5 flex justify-between gap-4">
              <dt className="text-[var(--iw-text-muted)]">สถานะการจับคู่เวร</dt>
              <dd className="font-mono text-[var(--iw-text)]">
                {selectedRawScanModal.usage_role || 'สแกนเพิ่มเติม'}
              </dd>
            </div>
          </dl>
        )}
      </CenteredModal>

      {/* Personal Calendar Day Detail Modal (UX-10) */}
      <CenteredModal
        open={Boolean(selectedCalendarDayModal)}
        onClose={() => setSelectedCalendarDayModal(null)}
        size="md"
        testId="my-calendar-day-modal"
        kickerText="รายละเอียดปฏิทินปฏิบัติงานรายวัน"
        title={selectedCalendarDayModal?.ymd ? `วันที่ ${formatThaiDate(selectedCalendarDayModal.ymd)}` : ''}
        subtitle={selectedCalendarDayModal?.holidayMeta?.combinedRedLabel || undefined}
      >
        {selectedCalendarDayModal && (
          <div className="space-y-4 text-[13.5px]">
            {selectedCalendarDayModal.shifts.length > 0 && (
              <div className="space-y-2">
                <div className="font-bold text-[var(--iw-text)]">ตารางเวรที่ได้รับมอบหมาย</div>
                <div className="divide-y divide-[var(--iw-border)] border border-[var(--iw-border)] rounded-xl bg-[var(--iw-surface)]">
                  {selectedCalendarDayModal.shifts.map((s: any) => (
                    <div key={s.id} className="p-3.5 flex items-center justify-between gap-3">
                      <div>
                        <div className="font-bold text-[var(--iw-primary-deep)]">
                          {s.snapshot_shift_code} · {s.snapshot_shift_name}
                        </div>
                        <div className="text-[12px] text-[var(--iw-text-muted)]">
                          ผ่อนผันสาย {s.snapshot_grace_minutes} น. · ตัดรอบ {s.snapshot_cutoff_time || '—'}
                        </div>
                      </div>
                      <div className="font-mono font-bold text-[var(--iw-text)] tabular-nums">
                        {s.snapshot_start_time}–{s.snapshot_end_time} น.
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {selectedCalendarDayModal.attendanceRows.length > 0 && (
              <div className="space-y-2">
                <div className="font-bold text-[var(--iw-text)]">ผลการสแกนและการรับรองผล</div>
                <div className="divide-y divide-[var(--iw-border)] border border-[var(--iw-border)] rounded-xl bg-[var(--iw-surface)]">
                  {selectedCalendarDayModal.attendanceRows.map((a: any) => (
                    <div key={a.id} className="p-3.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[var(--iw-text)]">{a.shift_name}</span>
                        <AttendanceStatusText
                          status={a.status}
                          secondaryFlags={a.secondary_flags}
                          earlyCheckoutMinutes={a.early_checkout_minutes}
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-[12.5px] font-mono tabular-nums text-[var(--iw-text-secondary)]">
                        <div>เข้า: {a.check_in_time || '—'}</div>
                        <div>ออก: {a.check_out_time || '—'}</div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                        <ReviewStatusLabel status={a.review_status} />
                        {Number(a.late_minutes || 0) > 0 && (
                          <span className="font-mono font-semibold text-[var(--iw-warning-fg)]">
                            สาย {a.late_minutes} นาที
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {selectedCalendarDayModal.shifts.length === 0 &&
              selectedCalendarDayModal.attendanceRows.length === 0 && (
                <div className="p-4 rounded-xl bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] text-[var(--iw-text-secondary)]">
                  ไม่มีตารางเวรที่ได้รับมอบหมายในวันนี้
                </div>
              )}
          </div>
        )}
      </CenteredModal>
    </div>
  );
}
