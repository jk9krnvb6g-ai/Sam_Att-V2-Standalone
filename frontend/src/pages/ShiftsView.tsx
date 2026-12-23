/**
 * ============================================================================
 * หน้าตารางเวรและแม่แบบกะทำงาน (Full-Page Hospital Shift Roster & Templates)
 * ไฟล์: frontend/src/pages/ShiftsView.tsx
 * ============================================================================
 * การออกแบบ UX/UI สำหรับเจ้าหน้าที่โรงพยาบาลสามชุก:
 * 1. Full-Page Schedule Management แทนการพึ่งพา Modal ขนาดใหญ่
 *    - รองรับทั้ง "ตารางเวรรายเดือน", "ตารางเวรรายสัปดาห์" และ "มุมมองรายการ"
 *    - เปลี่ยนเดือนและปี พ.ศ. ได้ง่ายด้วยตัวเลือกเดือนภาษาไทยและปี พ.ศ. โดยตรง
 *    - ชื่อบุคลากรคงที่ทางซ้าย (Sticky Left) และหัวตารางวันที่คงที่ด้านบน (Sticky Header)
 *    - แสดงสถานะ "ไม่มีเวร" ชัดเจน และคลิกช่องตารางเพื่อเพิ่มหรือดู/แก้ไขเวรได้ทันที
 * 2. การเพิ่มเวรใหม่แบบ Full-Page Workspace แยกเป็น 2 วิธีชัดเจน (ไม่ใช้ Modal ซ้อน Modal):
 *    - วิธีที่ 1: เพิ่มเวรให้บุคลากรหนึ่งคน (เลือกบุคลากร -> เลือกวันที่ -> เลือกแม่แบบกะ -> ตรวจสอบ -> บันทึก)
 *    - วิธีที่ 2: เพิ่มเวรหลายคนพร้อมกัน (เลือกกลุ่มงาน -> เลือกบุคลากรหลายคน -> เลือกช่วงวันที่/หลายวัน -> เลือกกะ -> ตรวจสอบ -> ยืนยันบันทึก)
 * 3. รองรับบุคลากรหลายร้อยคนโดยไม่กระตุก และไม่เลือกบุคลากรทั้งหมดโดยอัตโนมัติ
 * 4. แสดงชื่อแม่แบบกะและเวลาเพียงครั้งเดียว (ตัดข้อความเวลาที่ซ้ำซ้อนในชื่อกะออก)
 * 5. แสดงผลตรวจสอบความขัดแย้งภาษาไทยชัดเจน พร้อมรหัสอ้างอิง (Request ID) เมื่อเกิดข้อผิดพลาด
 * ============================================================================
 */
import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  Plus,
  Trash2,
  Clock,
  Moon,
  MoonStar,
  Sun,
  Sunset,
  Sunrise,
  CloudMoon,
  RefreshCw,
  Calendar,
  List,
  Search,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  AlertTriangle,
  Info,
  Users,
  User,
  RotateCcw,
  FileCheck2,
  Eye,
  ArrowLeft,
  X,
  Check,
  CalendarDays,
  Download,
  Upload,
  Edit3,
  Star,
  ArrowRightLeft,
  Power,
  Lock,
} from 'lucide-react';
import {
  apiRequest,
  ApiClientError,
  downloadShiftImportTemplateXlsx,
  type AuthUser,
  type UserRole,
} from '../services/api.ts';
import { ErrorBanner } from '../components/StatusText.tsx';
import {
  PageHeader,
  MetricStrip,
  TabBar,
  StatusBadge,
  SortableHeader,
  TablePaginationBar,
  NotificationBanner,
  FloatingToastStack,
  SharedModal,
  ConfirmDialog,
  TableEmptyState,
  RequiredMark,
  SearchableComboBox,
  WorkDateHolidayCell,
  IconActionButton,
  StickyActionBar,
  BeforeAfterDiff,
  type FloatingToastData,
  type PageSizeOption,
} from '../components/common/SharedComponents.tsx';
import { ShiftTemplateModal } from '../components/shifts/ShiftTemplateModal.tsx';
import { PersonnelTypeDefaultModal } from '../components/shifts/PersonnelTypeDefaultModal.tsx';
import { HospitalHolidaysTab } from '../components/shifts/HospitalHolidaysTab.tsx';
import { WorkSchedulePolicyPanel } from '../components/shifts/WorkSchedulePolicyPanel.tsx';
import { SmartSchedulingTools } from '../components/shifts/SmartSchedulingTools.tsx';
import { HrShiftSubmissionsWorkspace } from '../components/shifts/HrShiftSubmissionsWorkspace.tsx';
import { DepartmentShiftSubmitWorkspace } from '../components/shifts/DepartmentShiftSubmitWorkspace.tsx';
import {
  DEFAULT_ERROR_TOAST_MS,
  DEFAULT_SUCCESS_TOAST_MS,
  DEFAULT_WARNING_TOAST_MS,
  WORKDAY_PRESETS,
  formatDefaultWorkdaysThai,
  isDateInWorkdays,
  type ShiftTemplateModalMode,
} from '../utils/shiftTemplateForm.ts';
import { isAbortError } from '../hooks/useAsyncRequest.ts';
import { PageHelpAction } from '../components/common/ContextualHelp.tsx';
import type { NavViewKey } from '../components/layout/Sidebar.tsx';
import {
  formatThaiDate,
  formatThaiDateTime,
  getCurrentBangkokDateParts,
} from '../utils/thaiFormat.ts';
import {
  classifyShiftIconKind,
  buildCompactMonthlyCellViewModel,
  buildMonthlyCalendarViewModel,
  readSavedShiftsViewMode,
  saveShiftsViewMode,
  getPersonInitials,
  computeClientShiftInterval,
  intervalsOverlapHalfOpen,
  computeFilteredSelectionState,
  toggleSelectAllFiltered,
  findAllClientSelectedShiftsOverlaps,
  type ShiftIconKind,
  type ShiftsRosterViewMode,
} from '../utils/shiftDisplay.ts';

type WorkspaceTabKey = 'ROSTER' | 'ASSIGN_WORKSPACE' | 'TEMPLATES' | 'HOLIDAYS' | 'SUBMISSIONS_HR';
type RosterViewMode = ShiftsRosterViewMode;
type MonthDayRangeMode = 'ALL' | 'FIRST_HALF' | 'SECOND_HALF';
type AssignMethodMode = 'SINGLE_PERSON' | 'MULTI_PERSON';
type DatePickStrategy = 'SINGLE_DAY' | 'MULTI_PICK' | 'DATE_RANGE';
type WeekdayFilterMode = 'ALL_DAYS' | 'WEEKDAYS_ONLY' | 'WEEKENDS_ONLY';
type ConflictStrategyMode = 'SKIP_CONFLICTS' | 'ABORT_ON_CONFLICT';
type PreviewFilterTab = 'ALL' | 'READY' | 'CONFLICT';
type BulkOperationMode =
  | 'ADD_SHIFTS'
  | 'REPLACE_SHIFTS'
  | 'REMOVE_SELECTED_SHIFTS'
  | 'CLEAR_ALL_SHIFTS';

function renderShiftIcon(kind: ShiftIconKind, className = 'w-3.5 h-3.5') {
  switch (kind) {
    case 'MORNING':
      return <Sun className={`${className} text-amber-600 dark:text-amber-400 shrink-0`} aria-hidden="true" />;
    case 'AFTERNOON':
      return <Sunset className={`${className} text-orange-600 dark:text-orange-400 shrink-0`} aria-hidden="true" />;
    case 'NIGHT':
      return <Moon className={`${className} text-[var(--iw-primary-deep)] shrink-0`} aria-hidden="true" />;
    case 'MORNING_AFTERNOON':
      return <Sunrise className={`${className} text-[var(--iw-primary-deep)] shrink-0`} aria-hidden="true" />;
    case 'AFTERNOON_NIGHT':
      return <CloudMoon className={`${className} text-[var(--iw-primary)] shrink-0`} aria-hidden="true" />;
    case 'SPECIAL':
      return <MoonStar className={`${className} text-teal-700 dark:text-teal-300 shrink-0`} aria-hidden="true" />;
    case 'FULL_DAY':
    default:
      return <Clock className={`${className} text-teal-700 dark:text-teal-300 shrink-0`} aria-hidden="true" />;
  }
}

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

const THAI_SHORT_WEEKDAYS = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
const THAI_FULL_WEEKDAYS = [
  'วันอาทิตย์',
  'วันจันทร์',
  'วันอังคาร',
  'วันพุธ',
  'วันพฤหัสบดี',
  'วันศุกร์',
  'วันเสาร์',
];

const SHIFT_CATEGORY_LABELS: Record<string, string> = {
  OFFICIAL: 'เวรราชการ',
  MORNING: 'เวรเช้า',
  AFTERNOON: 'เวรบ่าย',
  NIGHT: 'เวรดึก',
  CROSS_MIDNIGHT: 'เวรข้ามวัน',
  SPECIAL: 'เวรพิเศษ',
};

/**
 * ตัดข้อความเวลาที่ซ้ำซ้อนออกจากชื่อกะ เช่น
 * "เวรราชการปกติ (08:00–16:00)" -> "เวรราชการปกติ"
 * เพื่อไม่ให้แสดงเวลาซ้ำซ้อนเป็น "เวรราชการปกติ (08:00–16:00) (08:00–16:00 น.)"
 */
export function formatCleanShiftName(rawName: string | null | undefined): string {
  const str = String(rawName || '').trim();
  if (!str) return 'เวรปฏิบัติงาน';
  const cleaned = str
    .replace(/\s*\(\s*\d{1,2}:\d{2}\s*[-–—]\s*\d{1,2}:\d{2}(?:\s*น\.?)?\s*\)\s*$/u, '')
    .trim();
  return cleaned || str;
}

function formatThaiMonthTitle(monthValue: string): string {
  const bkk = getCurrentBangkokDateParts();
  const [yStr, mStr] = (monthValue || bkk.currentYearMonth).split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  if (Number.isNaN(year) || Number.isNaN(month) || month < 1 || month > 12) {
    return monthValue;
  }
  return `${THAI_FULL_MONTHS[month - 1]} พ.ศ. ${year + 543}`;
}

export interface MonthDayDescriptor {
  dateStr: string;
  dayNum: number;
  weekdayIdx: number;
  weekdayShort: string;
  weekdayFull: string;
  isWeekend: boolean;
}

function getMonthDateBounds(monthValue: string): {
  year: number;
  month: number;
  daysInMonth: number;
  dateFrom: string;
  dateTo: string;
  allDates: MonthDayDescriptor[];
  weeks: Array<{
    weekIndex: number;
    label: string;
    dates: MonthDayDescriptor[];
  }>;
} {
  const bkk = getCurrentBangkokDateParts();
  const [yStr, mStr] = (monthValue || bkk.currentYearMonth).split('-');
  const year = Number(yStr) || Number(bkk.currentYear);
  const month = Number(mStr) || 1;
  const daysInMonth = new Date(year, month, 0).getDate();
  const mm = String(month).padStart(2, '0');
  const allDates: MonthDayDescriptor[] = [];

  for (let d = 1; d <= daysInMonth; d++) {
    const dd = String(d).padStart(2, '0');
    const dateStr = `${year}-${mm}-${dd}`;
    const weekdayIdx = new Date(year, month - 1, d).getDay();
    allDates.push({
      dateStr,
      dayNum: d,
      weekdayIdx,
      weekdayShort: THAI_SHORT_WEEKDAYS[weekdayIdx],
      weekdayFull: THAI_FULL_WEEKDAYS[weekdayIdx],
      isWeekend: weekdayIdx === 0 || weekdayIdx === 6,
    });
  }

  // แบ่งเป็นสัปดาห์ละ 7 วันภายในเดือนสำหรับมุมมองรายสัปดาห์
  const weeks: Array<{
    weekIndex: number;
    label: string;
    dates: MonthDayDescriptor[];
  }> = [];
  for (let i = 0; i < allDates.length; i += 7) {
    const chunk = allDates.slice(i, i + 7);
    const firstDay = chunk[0].dayNum;
    const lastDay = chunk[chunk.length - 1].dayNum;
    const wIdx = weeks.length;
    weeks.push({
      weekIndex: wIdx,
      label: `สัปดาห์ที่ ${wIdx + 1} (วันที่ ${firstDay}–${lastDay} ${THAI_FULL_MONTHS[month - 1]})`,
      dates: chunk,
    });
  }

  return {
    year,
    month,
    daysInMonth,
    dateFrom: `${year}-${mm}-01`,
    dateTo: `${year}-${mm}-${String(daysInMonth).padStart(2, '0')}`,
    allDates,
    weeks,
  };
}

function shiftMonthString(monthValue: string, deltaMonths: number): string {
  const bkk = getCurrentBangkokDateParts();
  const [yStr, mStr] = (monthValue || bkk.currentYearMonth).split('-');
  const dt = new Date(
    Number(yStr) || Number(bkk.currentYear),
    (Number(mStr) || 1) - 1 + deltaMonths,
    1
  );
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function buildDatesFromRange(
  startDate: string,
  endDate: string,
  weekdayFilter: WeekdayFilterMode
): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    return [];
  }
  const [sy, sm, sd] = startDate.split('-').map(Number);
  const [ey, em, ed] = endDate.split('-').map(Number);
  const startUtc = Date.UTC(sy, sm - 1, sd);
  const endUtc = Date.UTC(ey, em - 1, ed);
  if (endUtc < startUtc) return [];

  const result: string[] = [];
  const maxDays = 62;
  let currentUtc = startUtc;
  let count = 0;

  while (currentUtc <= endUtc && count < maxDays) {
    const dt = new Date(currentUtc);
    const weekday = dt.getUTCDay();
    const isWeekend = weekday === 0 || weekday === 6;

    const passFilter =
      weekdayFilter === 'ALL_DAYS' ||
      (weekdayFilter === 'WEEKDAYS_ONLY' && !isWeekend) ||
      (weekdayFilter === 'WEEKENDS_ONLY' && isWeekend);

    if (passFilter) {
      const y = dt.getUTCFullYear();
      const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
      const d = String(dt.getUTCDate()).padStart(2, '0');
      result.push(`${y}-${m}-${d}`);
    }

    currentUtc += 86_400_000;
    count++;
  }
  return result;
}

export function ShiftsView({
  userRole = 'ADMIN',
  user,
  embedded = false,
  initialTab,
  onNavigate,
}: {
  userRole?: UserRole;
  user?: AuthUser;
  embedded?: boolean;
  initialTab?: WorkspaceTabKey;
  onNavigate?: (view: NavViewKey) => void;
}) {
  const effectiveRole = user?.role ?? userRole;
  const canSubmitDepartmentShift = Boolean(
    user?.canSubmitDepartmentShift && user?.departmentSubmitEligibility?.allowed
  );
  if (effectiveRole === 'GENERAL_USER') {
    if (user && canSubmitDepartmentShift) {
      return <DepartmentShiftSubmitWorkspace user={user} />;
    }
    return (
      <div className="his-surface p-8 text-center space-y-3" data-testid="shifts-access-denied">
        <Lock className="w-8 h-8 mx-auto text-[var(--iw-danger-fg)]" aria-hidden="true" />
        <h2 className="text-[16px] font-bold text-[var(--iw-text)]">
          คุณยังไม่ได้รับสิทธิ์ส่งข้อมูลตารางเวรของหน่วยงาน
        </h2>
        <p className="text-[13.5px] text-[var(--iw-text-secondary)]">
          กรุณาติดต่อผู้ดูแลระบบเพื่อขอเปิดสิทธิ์การส่งตารางเวรของหน่วยงาน หรือดูตารางเวรส่วนตัวได้ในเมนู &ldquo;ลงเวลา&rdquo;
        </p>
        {onNavigate && (
          <div className="pt-2">
            <button
              type="button"
              onClick={() => onNavigate('myAttendance')}
              className="ent-btn-primary"
            >
              กลับหน้าการลงเวลาของฉัน
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <StaffShiftsView
      userRole={effectiveRole}
      embedded={embedded}
      initialTab={initialTab}
      onNavigate={onNavigate}
    />
  );
}

function StaffShiftsView({
  userRole = 'ADMIN',
  embedded = false,
  initialTab,
  onNavigate,
}: {
  userRole?: UserRole;
  embedded?: boolean;
  initialTab?: WorkspaceTabKey;
  onNavigate?: (view: NavViewKey) => void;
}) {
  const canEditShifts = userRole === 'ADMIN' || userRole === 'RESPONSIBLE_STAFF';
  const initialBkk = useMemo(() => getCurrentBangkokDateParts(), []);

  // แท็บหลัก: ตารางเวร (ROSTER) | จัดเวร/เพิ่มเวรใหม่ (ASSIGN_WORKSPACE) | แม่แบบกะทำงาน (TEMPLATES) | วันหยุด (HOLIDAYS) | ส่งข้อมูลตารางเวรหน่วยงาน (SUBMISSIONS_HR)
  const [activeTab, setActiveTab] = useState<WorkspaceTabKey>(initialTab || 'ROSTER');
  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  // มุมมองภายในหน้าตารางเวร: แบบตารางเวร (Matrix) | แบบปฏิทิน (Calendar) | รายสัปดาห์ | มุมมองรายการ
  const [rosterViewMode, setRosterViewMode] = useState<RosterViewMode>(() =>
    readSavedShiftsViewMode()
  );
  useEffect(() => {
    saveShiftsViewMode(rosterViewMode);
  }, [rosterViewMode]);
  const [dayRangeMode, setDayRangeMode] = useState<MonthDayRangeMode>('ALL');
  const [selectedWeekIndex, setSelectedWeekIndex] = useState<number>(0);
  const [selectedCalendarDayDate, setSelectedCalendarDayDate] = useState<string | null>(null);
  const [focusedCalendarDayDate, setFocusedCalendarDayDate] = useState<string | null>(null);
  const [calendarModalSearch, setCalendarModalSearch] = useState<string>('');
  const [calendarModalFilter, setCalendarModalFilter] = useState<
    'ALL' | 'WORKING' | 'OFF_OR_WAITING'
  >('ALL');
  const rosterScrollContainerRef = useRef<HTMLDivElement | null>(null);
  const savedRosterScrollRef = useRef<{ left: number; top: number } | null>(null);

  // ข้อมูลจาก Backend API
  const [shifts, setShifts] = useState<any[]>([]);
  const [assignments, setAssignments] = useState<any[]>([]);
  const [dailyOverrides, setDailyOverrides] = useState<any[]>([]);
  const [personnelTypeRules, setPersonnelTypeRules] = useState<any[]>([]);
  const [publicHolidays, setPublicHolidays] = useState<any[]>([]);
  const [hospitalHolidays, setHospitalHolidays] = useState<any[]>([]);
  const [workSchedulePolicies, setWorkSchedulePolicies] = useState<any[]>([]);
  const [effectivePolicies, setEffectivePolicies] = useState<Record<string, any>>({});
  const [closedPeriods, setClosedPeriods] = useState<Array<{ periodYm: string; status?: string } | string>>([]);
  const [rosterSummary, setRosterSummary] = useState<{
    autoShiftsCount: number;
    manualShiftsCount: number;
    totalEffectiveShiftsCount: number;
    waitingSchedulePersonDays: number;
    waitingPolicyPersonDays: number;
    unconfiguredPersonDays: number;
    fixedPersonnelCount: number;
    shiftPersonnelCount: number;
    legacyUnconfirmedCount: number;
    unconfiguredPersonnelCount: number;
  } | null>(null);
  const [cancellationLogs, setCancellationLogs] = useState<any[]>([]);
  const [personnel, setPersonnel] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string; requestId?: string } | null>(
    null
  );
  const [notice, setNotice] = useState<string | null>(null);

  // ระบบแจ้งเตือนมาตรฐานแบบ Toast มุมขวาบน (Success ปิดอัตโนมัติใน 4 วินาที, Error/Warning กดปิดได้)
  const [toasts, setToasts] = useState<FloatingToastData[]>([]);
  const toastTimersRef = useRef<Map<string, number>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback(
    (
      variant: 'success' | 'error' | 'warning',
      message: string,
      options?: { detail?: string; requestId?: string; durationMs?: number }
    ) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const durationMs =
        options?.durationMs ??
        (variant === 'success'
          ? DEFAULT_SUCCESS_TOAST_MS
          : variant === 'warning'
            ? DEFAULT_WARNING_TOAST_MS
            : DEFAULT_ERROR_TOAST_MS);

      setToasts((prev) => [
        ...prev.slice(-3),
        {
          id,
          variant,
          message,
          detail: options?.detail,
          requestId: options?.requestId,
        },
      ]);

      if (durationMs > 0) {
        const timer = window.setTimeout(() => {
          toastTimersRef.current.delete(id);
          setToasts((prev) => prev.filter((item) => item.id !== id));
        }, durationMs);
        toastTimersRef.current.set(id, timer);
      }
    },
    []
  );

  useEffect(() => {
    const timersMap = toastTimersRef.current;
    return () => {
      timersMap.forEach((timerId) => window.clearTimeout(timerId));
      timersMap.clear();
    };
  }, []);

  // ตัวกรองตารางเวรหลัก
  const [selectedMonth, setSelectedMonth] = useState(initialBkk.currentYearMonth);
  const [searchText, setSearchText] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('ALL');
  const [workGroupFilter, setWorkGroupFilter] = useState('ALL');
  const [personnelTypeFilter, setPersonnelTypeFilter] = useState('ALL');
  const [scheduleModeFilter, setScheduleModeFilter] = useState('ALL');
  const [shiftFilter, setShiftFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ACTIVE' | 'CANCELLED' | 'ALL'>('ACTIVE');

  // การแบ่งหน้าบุคลากรในตารางเวรรายเดือน/รายสัปดาห์ เพื่อรองรับหลายร้อยคนและโหมด ALL
  const [rosterPersonPage, setRosterPersonPage] = useState(1);
  const [rosterPersonPageSize, setRosterPersonPageSize] = useState<PageSizeOption>(25);

  // ตัวกรองและสถานะ Modal ในแท็บแม่แบบกะทำงาน (Unified Create / Edit Modal)
  const [templateSearch, setTemplateSearch] = useState('');
  const [templateModalState, setTemplateModalState] = useState<{
    open: boolean;
    mode: ShiftTemplateModalMode;
    shift: any | null;
  }>({
    open: false,
    mode: 'create',
    shift: null,
  });
  const [confirmToggleShiftTarget, setConfirmToggleShiftTarget] = useState<any | null>(null);
  const [toggleShiftBusy, setToggleShiftBusy] = useState(false);
  const [confirmToggleRuleTarget, setConfirmToggleRuleTarget] = useState<any | null>(null);
  const [toggleRuleBusy, setToggleRuleBusy] = useState(false);

  // =========================================================================
  // สถานะสำหรับหน้า "จัดเวร / เพิ่มเวรใหม่" (Full-Page Assignment Workspace)
  // =========================================================================
  const [assignMethod, setAssignMethod] = useState<AssignMethodMode>('SINGLE_PERSON');
  const [selectedPersonIds, setSelectedPersonIds] = useState<string[]>([]);
  const [assignPersonDeptFilter, setAssignPersonDeptFilter] = useState('ALL');
  const [assignPersonSearch, setAssignPersonSearch] = useState('');
  const [assignPersonnelRenderLimit, setAssignPersonnelRenderLimit] = useState<number>(80);
  const [confirmClearPersonsOpen, setConfirmClearPersonsOpen] = useState<boolean>(false);
  const [showAllSelectedPersonChips, setShowAllSelectedPersonChips] = useState<boolean>(false);
  const selectAllFilteredCheckboxRef = useRef<HTMLInputElement | null>(null);

  const [selectedShiftIds, setSelectedShiftIds] = useState<number[]>([]);
  const [bulkOperationMode, setBulkOperationMode] = useState<BulkOperationMode>('ADD_SHIFTS');
  const [bulkActionReason, setBulkActionReason] = useState<string>('');
  const [confirmBulkModalOpen, setConfirmBulkModalOpen] = useState<boolean>(false);
  const [datePickStrategy, setDatePickStrategy] = useState<DatePickStrategy>('SINGLE_DAY');
  const [singleWorkDate, setSingleWorkDate] = useState<string>(initialBkk.todayYmd);
  const [multiPickedDates, setMultiPickedDates] = useState<string[]>([initialBkk.todayYmd]);
  const [rangeStartDate, setRangeStartDate] = useState<string>(initialBkk.todayYmd);
  const [rangeEndDate, setRangeEndDate] = useState<string>(initialBkk.todayYmd);
  const [weekdayFilter, setWeekdayFilter] = useState<WeekdayFilterMode>('ALL_DAYS');
  const [conflictStrategy, setConflictStrategy] = useState<ConflictStrategyMode>('SKIP_CONFLICTS');

  // ผลการตรวจสอบความขัดแย้ง (Conflict Preview)
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewFilterTab, setPreviewFilterTab] = useState<PreviewFilterTab>('ALL');
  const [previewData, setPreviewData] = useState<{
    requestId?: string;
    operationMode?: BulkOperationMode;
    shiftSnapshot: any | null;
    shiftSnapshots?: any[];
    summary: {
      totalRequested: number;
      readyCount: number;
      conflictCount: number;
      duplicateCount: number;
      overlapCount: number;
      notAssignedCount?: number;
      replaceAffectedCells?: number;
      clearAffectedCells?: number;
    };
    items: Array<{
      personId: string;
      fullName: string;
      departmentName: string;
      workDate: string;
      shiftId?: number | null;
      shiftCode?: string | null;
      shiftName?: string | null;
      startTime?: string | null;
      endTime?: string | null;
      isCrossMidnight?: number;
      operationMode?: BulkOperationMode;
      status:
        | 'READY'
        | 'DUPLICATE_SAME_SHIFT'
        | 'TIME_OVERLAP_CONFLICT'
        | 'SELECTED_SHIFTS_OVERLAP'
        | 'NOT_ASSIGNED';
      conflictCode: string | null;
      conflictMessage: string | null;
      existingOnDateCount?: number;
      existingAssignment: any | null;
    }>;
  } | null>(null);
  const [previewError, setPreviewError] = useState<{
    code?: string;
    message: string;
    requestId?: string;
  } | null>(null);
  const [submittingBulk, setSubmittingBulk] = useState(false);

  // หน้าต่างดูรายละเอียด Snapshot ของเวร / ยืนยันยกเลิกตารางเวร (Soft Cancel)
  const [inspectTarget, setInspectTarget] = useState<any | null>(null);
  const [cancelTarget, setCancelTarget] = useState<any | null>(null);
  const [cancelReason, setCancelReason] = useState(
    'ยกเลิกตารางเวรตามคำสั่งหัวหน้ากลุ่มงาน (บันทึกประวัติการตรวจสอบ)'
  );

  // =========================================================================
  // Quick Single-Person Cell Modal (คลิกวันที่ -> โหลดกะจริง -> ติ๊กกะ -> บันทึกครั้งเดียว)
  // =========================================================================
  const [quickCellTarget, setQuickCellTarget] = useState<{
    person: any;
    workDate: string;
  } | null>(null);
  const [quickCellLoading, setQuickCellLoading] = useState(false);
  const [quickCellLoadError, setQuickCellLoadError] = useState<string | null>(null);
  const [quickCellData, setQuickCellData] = useState<{
    canEdit: boolean;
    isPeriodClosed?: boolean;
    closedPeriodYm?: string | null;
    scheduleMode?: string;
    policySource?: {
      level?: string;
      scopeLabelThai?: string;
      scheduleMode?: string;
      defaultShiftCode?: string | null;
      defaultShiftName?: string | null;
      workdays?: string | null;
      respectHospitalHolidays?: boolean;
    } | null;
    unconfiguredMessage?: string | null;
    publicHoliday?: {
      holidayDate: string;
      holidayName: string;
      holidayType: string;
      scopeType: string;
    } | null;
    scopedHoliday?: {
      holiday_date: string;
      holiday_name: string;
      category: string;
      scope_type: string;
      department_name?: string | null;
      person_id?: string | null;
      override_policy: string;
    } | null;
    person: {
      person_id: string;
      full_name: string;
      department_name: string;
      personnel_type_code: string;
      personnel_type_name: string;
    };
    workDate: string;
    effectiveState: string;
    effectiveShifts: Array<{
      identityKey: string;
      assignmentId: number | null;
      templateId: number | null;
      shiftCode: string;
      shiftName: string;
      shiftCategory: string;
      workDate: string;
      startTime: string;
      endTime: string;
      endDate: string;
      isCrossMidnight: number;
      source: 'ASSIGNMENT' | 'DEFAULT_IMPLICIT';
      isSpecialAssignment: boolean;
      specialReason: 'UNMATCHED_TEMPLATE' | 'DUPLICATE_TEMPLATE' | null;
    }>;
    availableTemplates: Array<{
      id: number;
      shiftCode: string;
      shiftName: string;
      shiftCategory: string;
      startTime: string;
      endTime: string;
      graceMinutes: number;
      cutoffTime: string;
      isCrossMidnight: number;
    }>;
    selectedTemplateIds: number[];
    dailyOverride: {
      overrideState: string;
      reason: string | null;
      updatedBy: string;
      updatedAt: string | null;
    } | null;
    clearedAll: boolean;
    defaultRule: {
      personnelTypeCode: string;
      personnelTypeName: string;
      defaultStartTime: string;
      defaultEndTime: string;
      defaultGraceMinutes: number;
      defaultCutoffTime: string;
      isActive: number;
    } | null;
    carryoverFromPrevDay: Array<{
      assignmentId: number | null;
      shiftCode: string;
      shiftName: string;
      workDate: string;
      startTime: string;
      endTime: string;
      endDate: string;
      isCrossMidnight: number;
      noticeText: string;
    }>;
    nextDayShifts: Array<{
      shiftCode: string;
      shiftName: string;
      workDate: string;
      startTime: string;
      endTime: string;
      endDate: string;
      isCrossMidnight: number;
    }>;
    specialExistingAssignments: Array<{
      identityKey: string;
      assignmentId: number | null;
      templateId: number | null;
      shiftCode: string;
      shiftName: string;
      startTime: string;
      endTime: string;
      isCrossMidnight: number;
      specialReason: 'UNMATCHED_TEMPLATE' | 'DUPLICATE_TEMPLATE' | null;
    }>;
  } | null>(null);
  const [quickCellSelectedIds, setQuickCellSelectedIds] = useState<number[]>([]);
  const [quickCellKeepSpecialIds, setQuickCellKeepSpecialIds] = useState<number[]>([]);
  const [quickCellPreviewLoading, setQuickCellPreviewLoading] = useState(false);
  const [quickCellPreview, setQuickCellPreview] = useState<{
    canProceed: boolean;
    hasChanges: boolean;
    willClearAll: boolean;
    conflicts: Array<{
      code: string;
      message: string;
    }>;
    existingEffectiveShifts: Array<{
      shiftCode: string;
      shiftName: string;
      startTime: string;
      endTime: string;
      isCrossMidnight: number;
      source: string;
    }>;
    shiftsToKeep: Array<{
      shiftCode: string;
      shiftName: string;
      startTime: string;
      endTime: string;
      isCrossMidnight: number;
    }>;
    shiftsToAdd: Array<{
      shiftCode: string;
      shiftName: string;
      startTime: string;
      endTime: string;
      isCrossMidnight: number;
    }>;
    shiftsToRemove: Array<{
      shiftCode: string;
      shiftName: string;
      startTime: string;
      endTime: string;
      isCrossMidnight: number;
    }>;
    resultingShifts: Array<{
      shiftCode: string;
      shiftName: string;
      startTime: string;
      endTime: string;
      isCrossMidnight: number;
      source: 'EXISTING' | 'DEFAULT_IMPLICIT' | 'NEW';
    }>;
  } | null>(null);
  const [quickCellConfirmStep, setQuickCellConfirmStep] = useState(false);
  const [quickCellError, setQuickCellError] = useState<string | null>(null);
  const [quickCellBusy, setQuickCellBusy] = useState(false);
  const [quickCellReason, setQuickCellReason] = useState('');
  const quickCellLoadSeqRef = useRef(0);
  const quickCellSubmitLockRef = useRef(false);

  // =========================================================================
  // นำเข้าตารางเวรจากไฟล์ Excel (.xlsx)
  // =========================================================================
  const [showExcelImportModal, setShowExcelImportModal] = useState(false);
  const [excelFileName, setExcelFileName] = useState('');
  const [excelFileBase64, setExcelFileBase64] = useState('');
  const [excelImportMode, setExcelImportMode] = useState<'REPLACE_DATE' | 'ADD_SHIFT'>('REPLACE_DATE');
  const [excelBusy, setExcelBusy] = useState(false);
  const [excelPreview, setExcelPreview] = useState<any | null>(null);
  const [excelError, setExcelError] = useState<string | null>(null);

  // =========================================================================
  // การจัดการกะเริ่มต้นตามประเภทบุคลากร (personnel_type_rules — จุดเดียว)
  // =========================================================================
  const [editingRule, setEditingRule] = useState<any | null>(null);
  const [showAddRuleForm, setShowAddRuleForm] = useState(false);
  const [newRuleCode, setNewRuleCode] = useState('');
  const [newRuleName, setNewRuleName] = useState('');
  const [newRuleDefaultShiftId, setNewRuleDefaultShiftId] = useState<string>('');
  const [newRuleDefaultWorkdays, setNewRuleDefaultWorkdays] = useState<string>('1,2,3,4,5');
  const [newRuleEffectiveFrom, setNewRuleEffectiveFrom] = useState('2026-01-01');
  const [ruleSaving, setRuleSaving] = useState(false);

  // การเรียงลำดับและแบ่งหน้าสำหรับมุมมองรายการ (Detail List View)
  const [sortKey, setSortKey] = useState('work_date');
  const [sortDir, setSortDir] = useState<'ASC' | 'DESC'>('ASC');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSizeOption>(25);

  const monthBounds = useMemo(() => getMonthDateBounds(selectedMonth), [selectedMonth]);

  // ปรับ selectedWeekIndex ให้อยู่ในช่วงสัปดาห์ของเดือนที่เลือกเสมอ
  useEffect(() => {
    if (selectedWeekIndex >= monthBounds.weeks.length) {
      setSelectedWeekIndex(0);
    }
  }, [monthBounds.weeks.length, selectedWeekIndex]);

  const loadAbortRef = useRef<AbortController | null>(null);
  const loadSeqRef = useRef(0);

  const loadData = useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const seq = ++loadSeqRef.current;

    setLoading(true);
    setError(null);
    try {
      const [shRes, saRes, pRes] = await Promise.all([
        apiRequest('/shifts', { signal: controller.signal }),
        apiRequest(
          `/shift-assignments?dateFrom=${encodeURIComponent(monthBounds.dateFrom)}&dateTo=${encodeURIComponent(monthBounds.dateTo)}`,
          { signal: controller.signal }
        ),
        apiRequest('/personnel', { signal: controller.signal }),
      ]);
      if (controller.signal.aborted || seq !== loadSeqRef.current) return;
      const loadedShifts = shRes.items || [];
      const loadedPersonnel = pRes.items || [];
      const loadedRules = shRes.personnelTypeRules || saRes.personnelTypeRules || [];
      setShifts(loadedShifts);
      setAssignments(saRes.items || []);
      setDailyOverrides(saRes.dailyOverrides || []);
      setPublicHolidays(saRes.publicHolidays || []);
      setHospitalHolidays(saRes.hospitalHolidays || []);
      setWorkSchedulePolicies(saRes.workSchedulePolicies || []);
      setEffectivePolicies(saRes.effectivePolicies || {});
      setClosedPeriods(saRes.closedPeriods || []);
      setRosterSummary(saRes.summary || null);
      setPersonnelTypeRules(loadedRules);
      setCancellationLogs(saRes.cancellationLogs || []);
      setPersonnel(loadedPersonnel);

      if (loadedShifts.length > 0) {
        const validIds = new Set(loadedShifts.map((s: any) => Number(s.id)));
        setSelectedShiftIds((prev) => {
          const kept = prev.filter((id) => validIds.has(id));
          return kept.length > 0 ? kept : [Number(loadedShifts[0].id)];
        });
      }
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== loadSeqRef.current) return;
      if (err instanceof ApiClientError) {
        setError({
          code: err.code,
          message: err.message,
          requestId: err.requestId,
        });
      } else {
        setError({ message: 'ไม่สามารถดึงข้อมูลตารางเวรและแม่แบบกะทำงานได้' });
      }
    } finally {
      if (seq === loadSeqRef.current && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [monthBounds.dateFrom, monthBounds.dateTo]);

  useEffect(() => {
    void loadData();
    return () => {
      loadAbortRef.current?.abort();
    };
  }, [loadData]);

  // รายชื่อกลุ่มงาน/แผนกทั้งหมดจากข้อมูลบุคลากรจริง
  const departments = useMemo(() => {
    const set = new Set<string>();
    for (const p of personnel) {
      if (p.department_name) set.add(String(p.department_name).trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'th'));
  }, [personnel]);

  const workGroups = useMemo(() => {
    const set = new Set<string>();
    for (const p of personnel) {
      if (p.work_group_name) set.add(String(p.work_group_name).trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'th'));
  }, [personnel]);

  const personnelTypes = useMemo(() => {
    const set = new Set<string>();
    for (const p of personnel) {
      if (p.personnel_type_name) set.add(String(p.personnel_type_name).trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'th'));
  }, [personnel]);

  const closedPeriodYmSet = useMemo(() => {
    const set = new Set<string>();
    for (const cp of closedPeriods) {
      if (typeof cp === 'string' && cp) set.add(cp);
      else if (cp && typeof cp === 'object' && cp.periodYm) set.add(String(cp.periodYm));
    }
    return set;
  }, [closedPeriods]);

  // แผนที่ค้นหาข้อมูลบุคลากรตาม person_id อย่างรวดเร็ว (O(1))
  const personnelByIdMap = useMemo(() => {
    const map = new Map<string, any>();
    for (const p of personnel) {
      map.set(String(p.person_id).trim(), p);
    }
    return map;
  }, [personnel]);

  // กรองรายการตารางเวรตามตัวกรองทั้งหมด
  const filteredAssignments = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return assignments.filter((a) => {
      if (statusFilter !== 'ALL' && a.status !== statusFilter) return false;
      if (departmentFilter !== 'ALL' && a.department_name !== departmentFilter) return false;
      if (workGroupFilter !== 'ALL' && (a.work_group_name || '') !== workGroupFilter) return false;
      if (personnelTypeFilter !== 'ALL' && (a.personnel_type_name || '') !== personnelTypeFilter) {
        return false;
      }
      if (scheduleModeFilter !== 'ALL') {
        const pid = String(a.person_id ?? '').trim();
        const mode = effectivePolicies[pid]?.scheduleMode || 'UNCONFIGURED';
        if (mode !== scheduleModeFilter) return false;
      }
      if (
        shiftFilter !== 'ALL' &&
        String(a.shift_id) !== shiftFilter &&
        a.snapshot_shift_code !== shiftFilter
      ) {
        return false;
      }
      if (q) {
        const hay = `${a.full_name || ''} ${a.person_id || ''} ${a.snapshot_shift_name || ''} ${a.snapshot_shift_code || ''} ${a.department_name || ''} ${a.work_group_name || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    assignments,
    statusFilter,
    departmentFilter,
    workGroupFilter,
    personnelTypeFilter,
    scheduleModeFilter,
    effectivePolicies,
    shiftFilter,
    searchText,
  ]);

  // จัดกลุ่มตารางเวรจริงทั้งหมด (ไม่ถูกตัดออกด้วยตัวกรอง) เพื่อแสดง Icon-Only บนปฏิทินได้ถูกต้องครบถ้วน
  const assignmentsByPersonAndDate = useMemo(() => {
    const map = new Map<string, Map<string, any[]>>();
    for (const a of assignments) {
      const pid = String(a.person_id ?? '').trim();
      const wDate = String(a.work_date ?? '').slice(0, 10);
      let dateMap = map.get(pid);
      if (!dateMap) {
        dateMap = new Map<string, any[]>();
        map.set(pid, dateMap);
      }
      const list = dateMap.get(wDate) || [];
      list.push(a);
      dateMap.set(wDate, list);
    }
    return map;
  }, [assignments]);

  // แผนที่ค้นหาสถานะ Override รายวัน (person_id::work_date -> override row)
  const dailyOverrideByPersonDateMap = useMemo(() => {
    const map = new Map<string, any>();
    for (const ov of dailyOverrides) {
      const pid = String(ov.person_id ?? '').trim();
      const wDate = String(ov.work_date ?? '').slice(0, 10);
      if (pid && wDate) {
        map.set(`${pid}::${wDate}`, ov);
      }
    }
    return map;
  }, [dailyOverrides]);

  // จับคู่กฎกะเช้าเริ่มต้นตามประเภทบุคลากร
  const findDefaultRuleForPerson = useCallback(
    (person: any, workDate?: string) => {
      if (!person) return null;
      const rawCode = String(person.personnel_type_code || '').trim().toUpperCase();
      const rawName = String(person.personnel_type_name || '').trim();
      const codeAlias: Record<string, string> = {
        '01': 'CIVIL_SERVANT',
        '1': 'CIVIL_SERVANT',
        '02': 'PERMANENT_EMP',
        '2': 'PERMANENT_EMP',
        '03': 'GOV_EMPLOYEE',
        '3': 'GOV_EMPLOYEE',
        '04': 'PUBLIC_HEALTH_EMP',
        '4': 'PUBLIC_HEALTH_EMP',
        '05': 'TEMP_EMPLOYEE',
        '5': 'TEMP_EMPLOYEE',
      };
      const mappedCode = codeAlias[rawCode] || rawCode;

      for (const r of personnelTypeRules) {
        if (Number(r.is_active ?? 1) !== 1) continue;
        const eff = String(r.effective_from || '2020-01-01').slice(0, 10);
        if (workDate && eff > workDate) continue;
        const rCode = String(r.personnel_type_code || '').trim().toUpperCase();
        const rName = String(r.personnel_type_name || '').trim();
        if (
          rCode === mappedCode ||
          rCode === rawCode ||
          (rawName && rName === rawName) ||
          (rawName.includes('ข้าราชการ') && rCode === 'CIVIL_SERVANT') ||
          (rawName.includes('ลูกจ้างประจำ') && rCode === 'PERMANENT_EMP') ||
          (rawName.includes('พนักงานราชการ') && rCode === 'GOV_EMPLOYEE') ||
          (rawName.includes('พนักงานกระทรวง') && rCode === 'PUBLIC_HEALTH_EMP')
        ) {
          return r;
        }
      }
      return null;
    },
    [personnelTypeRules]
  );

  // หานโยบายรูปแบบการทำงานที่มีผลตามลำดับชั้น: PERSONNEL > DEPARTMENT > HOSPITAL
  const resolveWorkPolicyForPersonDate = useCallback(
    (person: any, dateStr: string) => {
      if (!workSchedulePolicies || workSchedulePolicies.length === 0) return null;
      const pid = String(person?.person_id ?? '').trim();
      const dept = String(person?.department_name ?? '').trim();
      const matching = workSchedulePolicies.filter((p) => {
        if (Number(p.is_active ?? 1) !== 1) return false;
        const effFrom = String(p.effective_from || '').slice(0, 10);
        if (!effFrom || effFrom > dateStr) return false;
        if (p.effective_to) {
          const effTo = String(p.effective_to).slice(0, 10);
          if (effTo && effTo < dateStr) return false;
        }
        if (p.scope_level === 'PERSONNEL') return Boolean(pid && p.person_id === pid);
        if (p.scope_level === 'DEPARTMENT') return Boolean(dept && p.department_name === dept);
        return p.scope_level === 'HOSPITAL';
      });
      if (matching.length === 0) return null;
      const sortLatest = (a: any, b: any) =>
        String(b.effective_from || '').localeCompare(String(a.effective_from || '')) ||
        Number(b.id || 0) - Number(a.id || 0);
      const personal = matching.filter((m) => m.scope_level === 'PERSONNEL').sort(sortLatest);
      if (personal.length > 0) return personal[0];
      const departmental = matching.filter((m) => m.scope_level === 'DEPARTMENT').sort(sortLatest);
      if (departmental.length > 0) return departmental[0];
      const hospital = matching.filter((m) => m.scope_level === 'HOSPITAL').sort(sortLatest);
      return hospital[0] || null;
    },
    [workSchedulePolicies]
  );

  // รวมรายการวันหยุดโรงพยาบาล (hospitalHolidays + publicHolidays fallback)
  const holidayListForResolver = useMemo(() => {
    if (hospitalHolidays && hospitalHolidays.length > 0) return hospitalHolidays;
    return publicHolidays;
  }, [hospitalHolidays, publicHolidays]);

  // แผนที่วันหยุดราชการและวันหยุดโรงพยาบาลรายวันจากข้อมูลจริงในระบบ (ใช้ไฮไลต์คอลัมน์ตารางเวรรายเดือน)
  const calendarHolidayByDateMap = useMemo(() => {
    const map = new Map<string, { names: string[]; tooltipText: string }>();
    for (const h of holidayListForResolver) {
      if (Number(h.is_active ?? 1) !== 1) continue;
      const dateStr = String(h.holiday_date ?? h.holidayDate ?? '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
      const scope = String(h.scope_type ?? h.scopeType ?? 'ALL').trim().toUpperCase();
      const deptName = String(h.department_name ?? h.departmentName ?? '').trim();
      const appliesToColumn =
        scope === 'ALL' ||
        (scope === 'DEPARTMENT' && departmentFilter !== 'ALL' && deptName === departmentFilter);
      if (!appliesToColumn) continue;

      const name = String(h.holiday_name ?? h.holidayName ?? 'วันหยุดราชการ/โรงพยาบาล').trim();
      const existing = map.get(dateStr);
      if (existing) {
        if (name && !existing.names.includes(name)) {
          existing.names.push(name);
        }
        existing.tooltipText = `วันหยุดราชการ/โรงพยาบาล: ${existing.names.join(' · ')}`;
      } else {
        map.set(dateStr, {
          names: [name],
          tooltipText: `วันหยุดราชการ/โรงพยาบาล: ${name}`,
        });
      }
    }
    return map;
  }, [holidayListForResolver, departmentFilter]);

  // หาวันหยุดที่มีผลกับบุคลากรตามลำดับความสำคัญ: PERSON > DEPARTMENT > ALL
  const resolveHolidayForPersonDateClient = useCallback(
    (person: any, dateStr: string) => {
      const pid = String(person?.person_id ?? '').trim();
      const dept = String(person?.department_name ?? '').trim();
      const matching = holidayListForResolver.filter((h) => {
        if (Number(h.is_active ?? 1) !== 1) return false;
        if (String(h.holiday_date ?? '').slice(0, 10) !== dateStr) return false;
        const scope = String(h.scope_type || 'ALL').trim().toUpperCase();
        if (scope === 'PERSON') return h.person_id === pid;
        if (scope === 'DEPARTMENT') return Boolean(dept && h.department_name === dept);
        return scope === 'ALL';
      });
      if (matching.length === 0) return null;
      const personRule = matching.find((m) => String(m.scope_type || '').toUpperCase() === 'PERSON');
      if (personRule) return personRule;
      const deptRule = matching.find((m) => String(m.scope_type || '').toUpperCase() === 'DEPARTMENT');
      if (deptRule) return deptRule;
      return matching[0];
    },
    [holidayListForResolver]
  );

  // คำนวณสถานะเวรสุทธิของบุคลากรในแต่ละวันตามลำดับความสำคัญเดียวกับ Backend (resolveEffectiveDailyScheduleUnified)
  // 1) ตารางเวรรายบุคคล (shift_assignments ACTIVE)
  // 2) การยกเลิกเวร / วันหยุดเฉพาะบุคคล (CLEARED_ALL_SHIFTS / PERSONAL_HOLIDAY)
  // 3) นโยบายเวลาทำงาน (PERSONNEL > DEPARTMENT > HOSPITAL: SHIFT -> WAITING_SCHEDULE, LEGACY_UNCONFIRMED -> WAITING_POLICY, FIXED -> วันหยุด/วันทำงาน/กะเริ่มต้น)
  // 4) Fallback กฎประเภทบุคลากรเดิม
  const getEffectiveCellState = useCallback(
    (person: any, dateStr: string) => {
      const pid = String(person.person_id ?? '').trim();
      const personDateMap = assignmentsByPersonAndDate.get(pid);
      const cellItems = personDateMap?.get(dateStr) || [];
      const activeItems = cellItems.filter((x) => x.status === 'ACTIVE');
      const overrideRow = dailyOverrideByPersonDateMap.get(`${pid}::${dateStr}`);
      const defaultRule = findDefaultRuleForPerson(person, dateStr);
      const activePolicy = resolveWorkPolicyForPersonDate(person, dateStr);
      const scopedHoliday = resolveHolidayForPersonDateClient(person, dateStr);
      const overridePol = String(scopedHoliday?.override_policy || 'EXEMPT').toUpperCase();
      const exemptHoliday =
        scopedHoliday && overridePol !== 'MANDATORY_SHIFT' && overridePol !== 'WORK_WITH_OT'
          ? scopedHoliday
          : null;

      // Priority 1: ตารางเวรรายบุคคลมีลำดับสูงสุดเสมอ (รวมหลายกะและเวรวันหยุด)
      if (activeItems.length > 0) {
        return {
          mode: 'CUSTOM_ASSIGNED' as const,
          activeItems,
          allItems: cellItems,
          defaultRule,
          overrideRow,
          holidayLabel: scopedHoliday?.holiday_name || null,
        };
      }

      // Priority 2: การยกเลิกเวร และวันหยุดเฉพาะบุคคล (ห้ามนำ Default Shift มาทับ)
      if (overrideRow?.override_state === 'CLEARED_ALL_SHIFTS') {
        return {
          mode: 'CLEARED_ALL_SHIFTS' as const,
          activeItems: [],
          allItems: cellItems,
          defaultRule,
          overrideRow,
          holidayLabel: null,
        };
      }
      if (overrideRow?.override_state === 'PERSONAL_HOLIDAY') {
        return {
          mode: 'PERSONAL_HOLIDAY' as const,
          activeItems: [],
          allItems: cellItems,
          defaultRule,
          overrideRow,
          holidayLabel: overrideRow.reason || 'วันหยุดเฉพาะบุคคล',
        };
      }

      // Priority 3: นโยบายรูปแบบการทำงาน (Work Schedule Policy Hierarchy)
      if (activePolicy) {
        if (activePolicy.schedule_mode === 'SHIFT') {
          return {
            mode: 'WAITING_SCHEDULE' as const,
            activeItems: [],
            allItems: cellItems,
            defaultRule,
            overrideRow,
            holidayLabel: null,
          };
        }
        if (activePolicy.schedule_mode === 'LEGACY_UNCONFIRMED') {
          return {
            mode: 'WAITING_POLICY' as const,
            activeItems: [],
            allItems: cellItems,
            defaultRule,
            overrideRow,
            holidayLabel: null,
          };
        }
        // โหมด FIXED: ตรวจวันหยุด -> วันทำงาน -> กะเริ่มต้นตามนโยบาย
        if (Number(activePolicy.respect_hospital_holidays ?? 1) === 1 && exemptHoliday) {
          return {
            mode: 'PUBLIC_HOLIDAY' as const,
            activeItems: [],
            allItems: cellItems,
            defaultRule,
            overrideRow,
            holidayLabel: String(exemptHoliday.holiday_name || 'วันหยุดโรงพยาบาล/ราชการ'),
          };
        }
        const hasPolicyShift =
          activePolicy.default_shift_id != null &&
          Number(activePolicy.default_shift_id) > 0 &&
          Number(activePolicy.default_shift_is_active ?? 1) === 1 &&
          Boolean(activePolicy.default_shift_start_time) &&
          Boolean(activePolicy.default_shift_end_time);

        if (!hasPolicyShift) {
          return {
            mode: 'WAITING_POLICY' as const,
            activeItems: [],
            allItems: cellItems,
            defaultRule,
            overrideRow,
            holidayLabel: null,
          };
        }

        if (!isDateInWorkdays(dateStr, activePolicy.workdays)) {
          return {
            mode: 'NON_WORKING_DAY' as const,
            activeItems: [],
            allItems: cellItems,
            defaultRule,
            overrideRow,
            holidayLabel: null,
          };
        }

        const policyScopeLabel =
          activePolicy.scope_level === 'PERSONNEL'
            ? 'นโยบายรายบุคคล'
            : activePolicy.scope_level === 'DEPARTMENT'
              ? `นโยบาย${activePolicy.department_name || 'หน่วยงาน'}`
              : 'นโยบายโรงพยาบาล';
        const adaptedRule = {
          personnel_type_name: policyScopeLabel,
          default_shift_id: Number(activePolicy.default_shift_id),
          default_shift_code: activePolicy.default_shift_code || null,
          default_shift_name: activePolicy.default_shift_name || null,
          default_shift_category: activePolicy.default_shift_category || null,
          default_shift_start_time: activePolicy.default_shift_start_time || null,
          default_shift_end_time: activePolicy.default_shift_end_time || null,
          default_shift_grace_minutes: activePolicy.default_shift_grace_minutes ?? 15,
          default_shift_is_cross_midnight: activePolicy.default_shift_is_cross_midnight ?? 0,
          default_workdays: activePolicy.workdays || null,
        };
        return {
          mode:
            overrideRow?.override_state === 'RESTORED_DEFAULT'
              ? ('RESTORED_DEFAULT' as const)
              : ('DEFAULT_FROM_TYPE' as const),
          activeItems: [],
          allItems: cellItems,
          defaultRule: adaptedRule,
          overrideRow,
          holidayLabel: null,
        };
      }

      // Priority 4: Fallback วันหยุดราชการ + กฎประเภทบุคลากรเดิม
      if (exemptHoliday) {
        return {
          mode: 'PUBLIC_HOLIDAY' as const,
          activeItems: [],
          allItems: cellItems,
          defaultRule,
          overrideRow,
          holidayLabel: String(exemptHoliday.holiday_name || 'วันหยุดราชการ'),
        };
      }

      const hasConfiguredDefault =
        Boolean(defaultRule) &&
        defaultRule.default_shift_id != null &&
        Number(defaultRule.default_shift_id) > 0 &&
        Number(defaultRule.default_shift_is_active ?? 1) === 1;

      if (hasConfiguredDefault && defaultRule) {
        if (!isDateInWorkdays(dateStr, defaultRule.default_workdays)) {
          return {
            mode: 'NON_WORKING_DAY' as const,
            activeItems: [],
            allItems: cellItems,
            defaultRule,
            overrideRow,
            holidayLabel: null,
          };
        }
        return {
          mode:
            overrideRow?.override_state === 'RESTORED_DEFAULT'
              ? ('RESTORED_DEFAULT' as const)
              : ('DEFAULT_FROM_TYPE' as const),
          activeItems: [],
          allItems: cellItems,
          defaultRule,
          overrideRow,
          holidayLabel: null,
        };
      }

      return {
        mode: 'UNCONFIGURED_DEFAULT_RULE' as const,
        activeItems: [],
        allItems: cellItems,
        defaultRule: null,
        overrideRow,
        holidayLabel: null,
      };
    },
    [
      assignmentsByPersonAndDate,
      dailyOverrideByPersonDateMap,
      findDefaultRuleForPerson,
      resolveWorkPolicyForPersonDate,
      resolveHolidayForPersonDateClient,
    ]
  );

  function restoreRosterScrollPosition() {
    const pos = savedRosterScrollRef.current;
    if (!pos) return;
    window.requestAnimationFrame(() => {
      if (rosterScrollContainerRef.current) {
        rosterScrollContainerRef.current.scrollLeft = pos.left;
        rosterScrollContainerRef.current.scrollTop = pos.top;
      }
      savedRosterScrollRef.current = null;
    });
  }

  // ปิด Quick Daily Shift Cell Modal และรีเซ็ตค่าทุกอย่างไม่ให้ค้างไปรอบถัดไป พร้อมคืนตำแหน่ง Scroll ของ Matrix
  function closeQuickCellModal() {
    if (quickCellBusy) return;
    quickCellLoadSeqRef.current += 1;
    setQuickCellTarget(null);
    setQuickCellData(null);
    setQuickCellSelectedIds([]);
    setQuickCellKeepSpecialIds([]);
    setQuickCellPreview(null);
    setQuickCellConfirmStep(false);
    setQuickCellLoadError(null);
    setQuickCellError(null);
    setQuickCellReason('');
    setQuickCellLoading(false);
    setQuickCellPreviewLoading(false);
    restoreRosterScrollPosition();
  }

  // เปิด Quick Daily Shift Cell Modal และโหลดสถานะจริงล่าสุดจาก Backend ทันที
  function openQuickCellModal(person: any, workDate: string) {
    if (rosterScrollContainerRef.current) {
      savedRosterScrollRef.current = {
        left: rosterScrollContainerRef.current.scrollLeft,
        top: rosterScrollContainerRef.current.scrollTop,
      };
    }
    const seq = quickCellLoadSeqRef.current + 1;
    quickCellLoadSeqRef.current = seq;

    // ล้างค่าค้างจากการเปิดครั้งก่อนทั้งหมดก่อนเริ่มโหลดใหม่
    setQuickCellTarget({ person, workDate });
    setQuickCellData(null);
    setQuickCellSelectedIds([]);
    setQuickCellKeepSpecialIds([]);
    setQuickCellPreview(null);
    setQuickCellConfirmStep(false);
    setQuickCellLoadError(null);
    setQuickCellError(null);
    setQuickCellReason('');
    setQuickCellLoading(true);

    const pid = String(person.person_id ?? '').trim();
    apiRequest(
      `/shift-assignments/daily-cell?personId=${encodeURIComponent(pid)}&workDate=${encodeURIComponent(workDate)}`
    )
      .then((res) => {
        if (quickCellLoadSeqRef.current !== seq) return;
        setQuickCellData(res);
        setQuickCellSelectedIds(Array.isArray(res.selectedTemplateIds) ? res.selectedTemplateIds.map(Number) : []);
        const specialIds = Array.isArray(res.specialExistingAssignments)
          ? res.specialExistingAssignments
              .map((s: any) => Number(s.assignmentId))
              .filter((id: number) => id > 0)
          : [];
        setQuickCellKeepSpecialIds(specialIds);
      })
      .catch((err) => {
        if (quickCellLoadSeqRef.current !== seq) return;
        if (err instanceof ApiClientError) {
          setQuickCellLoadError(err.message);
        } else {
          setQuickCellLoadError('ไม่สามารถโหลดข้อมูลกะทำงานล่าสุดจากระบบได้ กรุณาลองใหม่อีกครั้ง');
        }
      })
      .finally(() => {
        if (quickCellLoadSeqRef.current === seq) {
          setQuickCellLoading(false);
        }
      });
  }

  function toggleQuickCellTemplate(templateId: number) {
    if (!canEditShifts || quickCellBusy || quickCellLoading || !quickCellData) return;
    const idNum = Number(templateId);
    setQuickCellConfirmStep(false);
    setQuickCellError(null);
    setQuickCellSelectedIds((prev) =>
      prev.includes(idNum) ? prev.filter((id) => id !== idNum) : [...prev, idNum]
    );
  }

  function toggleQuickCellSpecialAssignment(assignmentId: number) {
    if (!canEditShifts || quickCellBusy || quickCellLoading || !quickCellData) return;
    const idNum = Number(assignmentId);
    setQuickCellConfirmStep(false);
    setQuickCellError(null);
    setQuickCellKeepSpecialIds((prev) =>
      prev.includes(idNum) ? prev.filter((id) => id !== idNum) : [...prev, idNum]
    );
  }

  // ตรวจสอบเวลาทับซ้อนฝั่ง Client แบบทันที (Half-open [start, end) รวมวันก่อนหน้าและวันถัดไป)
  const quickCellClientConflicts = useMemo(() => {
    if (!quickCellData) return [] as string[];
    const workDate = quickCellData.workDate;
    const selectedTemplates = quickCellData.availableTemplates.filter((t) =>
      quickCellSelectedIds.includes(Number(t.id))
    );
    const keptSpecials = (quickCellData.specialExistingAssignments || []).filter(
      (s) => s.assignmentId !== null && quickCellKeepSpecialIds.includes(Number(s.assignmentId))
    );

    const activeIntervals = [
      ...selectedTemplates.map((t) => ({
        label: `${formatCleanShiftName(t.shiftName)} (${t.startTime}–${t.endTime} น.)`,
        iv: computeClientShiftInterval(workDate, t.startTime, t.endTime, t.isCrossMidnight),
      })),
      ...keptSpecials.map((s) => ({
        label: `${formatCleanShiftName(s.shiftName)} (${s.startTime}–${s.endTime} น.)`,
        iv: computeClientShiftInterval(workDate, s.startTime, s.endTime, s.isCrossMidnight),
      })),
    ];

    const msgs: string[] = [];
    for (let i = 0; i < activeIntervals.length; i++) {
      for (let j = i + 1; j < activeIntervals.length; j++) {
        if (intervalsOverlapHalfOpen(activeIntervals[i].iv, activeIntervals[j].iv)) {
          msgs.push(
            `ช่วงเวลาทับซ้อนภายในวัน: ${activeIntervals[i].label} ทับซ้อนกับ ${activeIntervals[j].label}`
          );
        }
      }
    }
    for (const cur of activeIntervals) {
      for (const prev of quickCellData.carryoverFromPrevDay || []) {
        const prevIv = computeClientShiftInterval(
          prev.workDate,
          prev.startTime,
          prev.endTime,
          prev.isCrossMidnight
        );
        if (intervalsOverlapHalfOpen(cur.iv, prevIv)) {
          msgs.push(
            `เวลาทับซ้อนกับกะข้ามวันจากวันก่อนหน้า: ${cur.label} ทับซ้อนกับ ${formatCleanShiftName(prev.shiftName)} (เริ่ม ${formatThaiDate(prev.workDate)} ${prev.startTime}–${prev.endTime} น.)`
          );
        }
      }
      for (const nxt of quickCellData.nextDayShifts || []) {
        const nxtIv = computeClientShiftInterval(
          nxt.workDate,
          nxt.startTime,
          nxt.endTime,
          nxt.isCrossMidnight
        );
        if (intervalsOverlapHalfOpen(cur.iv, nxtIv)) {
          msgs.push(
            `เวลาทับซ้อนกับกะของวันถัดไป: ${cur.label} ทับซ้อนกับ ${formatCleanShiftName(nxt.shiftName)} (${formatThaiDate(nxt.workDate)} ${nxt.startTime}–${nxt.endTime} น.)`
          );
        }
      }
    }
    return msgs;
  }, [quickCellData, quickCellSelectedIds, quickCellKeepSpecialIds]);

  // เรียก Backend Synchronize Preview ทุกครั้งที่ Checkbox เปลี่ยน เพื่อตรวจสอบ Conflict และ Diff ที่แม่นยำ 100%
  useEffect(() => {
    if (!quickCellTarget || !quickCellData || quickCellLoading || !canEditShifts) {
      setQuickCellPreview(null);
      setQuickCellPreviewLoading(false);
      return;
    }

    let cancelled = false;
    setQuickCellPreviewLoading(true);

    apiRequest('/shift-assignments/daily-cell-sync-preview', {
      method: 'POST',
      body: JSON.stringify({
        personId: quickCellData.person.person_id,
        workDate: quickCellData.workDate,
        selectedTemplateIds: quickCellSelectedIds,
        keepSpecialAssignmentIds: quickCellKeepSpecialIds,
      }),
    })
      .then((res) => {
        if (!cancelled) {
          setQuickCellPreview(res);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setQuickCellPreview(null);
          if (err instanceof ApiClientError) {
            setQuickCellError(err.message);
          } else {
            setQuickCellError('ไม่สามารถตรวจสอบสรุปการเปลี่ยนแปลงและความทับซ้อนของกะได้');
          }
        }
      })
      .finally(() => {
        if (!cancelled) {
          setQuickCellPreviewLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    quickCellTarget,
    quickCellData,
    quickCellLoading,
    quickCellSelectedIds,
    quickCellKeepSpecialIds,
    canEditShifts,
  ]);

  // กด "ยืนยันบันทึก" -> ซิงค์ Selected Shifts เป็นสถานะสุดท้ายของวันใน Transaction เดียว (ป้องกัน Double Submit)
  async function handleConfirmQuickCellSync() {
    if (!quickCellTarget || !quickCellData || !canEditShifts) return;
    if (quickCellSubmitLockRef.current || quickCellBusy) return;
    if (quickCellLoadError) return;
    if (quickCellClientConflicts.length > 0 || (quickCellPreview && !quickCellPreview.canProceed)) {
      setQuickCellError('พบช่วงเวลาทับซ้อน ไม่สามารถบันทึกได้');
      return;
    }

    quickCellSubmitLockRef.current = true;
    setQuickCellBusy(true);
    setQuickCellError(null);
    setError(null);
    try {
      const res = await apiRequest('/shift-assignments/daily-cell-sync', {
        method: 'POST',
        body: JSON.stringify({
          personId: quickCellData.person.person_id,
          workDate: quickCellData.workDate,
          selectedTemplateIds: quickCellSelectedIds,
          keepSpecialAssignmentIds: quickCellKeepSpecialIds,
          reason: quickCellReason.trim() || undefined,
        }),
      });
      setNotice(res.message || 'บันทึกตารางเวรสำเร็จ');
      // ปิด Modal และรีเฟรชตารางเวรทันทีเมื่อบันทึกสำเร็จ
      quickCellLoadSeqRef.current += 1;
      setQuickCellTarget(null);
      setQuickCellData(null);
      setQuickCellSelectedIds([]);
      setQuickCellKeepSpecialIds([]);
      setQuickCellPreview(null);
      setQuickCellConfirmStep(false);
      setQuickCellReason('');
      await loadData();
      restoreRosterScrollPosition();
    } catch (err) {
      // บันทึกไม่สำเร็จ: ไม่ปิด Modal, รักษาค่าที่ผู้ใช้เลือกไว้เพื่อแก้ไข, ไม่แสดงข้อความสำเร็จ
      if (err instanceof ApiClientError) {
        setQuickCellError(err.message);
        setError({ code: err.code, message: err.message, requestId: err.requestId });
      } else {
        setQuickCellError('ไม่สามารถบันทึกตารางเวรได้ กรุณาตรวจสอบและลองใหม่อีกครั้ง');
        setError({ message: 'ไม่สามารถบันทึกตารางเวรได้ กรุณาตรวจสอบและลองใหม่อีกครั้ง' });
      }
      setQuickCellConfirmStep(false);
    } finally {
      quickCellSubmitLockRef.current = false;
      setQuickCellBusy(false);
    }
  }

  // ดาวน์โหลดไฟล์ Template Excel (.xlsx)
  async function handleDownloadExcelTemplate() {
    try {
      await downloadShiftImportTemplateXlsx();
      setNotice('ดาวน์โหลดไฟล์แม่แบบตารางเวร Excel (.xlsx) สำเร็จ');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message, requestId: err.requestId });
      } else {
        setError({ message: 'ไม่สามารถดาวน์โหลดไฟล์ Template Excel ได้' });
      }
    }
  }

  // อ่านไฟล์ .xlsx ที่ผู้ใช้เลือกเป็น Base64
  function handleSelectExcelFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setExcelPreview(null);
    setExcelError(null);
    if (!file) {
      setExcelFileName('');
      setExcelFileBase64('');
      return;
    }
    if (!file.name.toLowerCase().endsWith('.xlsx')) {
      setExcelError('ระบบรองรับเฉพาะไฟล์นามสกุล .xlsx เท่านั้น');
      return;
    }
    setExcelFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      const arrayBuffer = reader.result as ArrayBuffer;
      const bytes = new Uint8Array(arrayBuffer);
      let binary = '';
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      setExcelFileBase64(btoa(binary));
    };
    reader.readAsArrayBuffer(file);
  }

  // ตรวจสอบไฟล์ Excel ก่อนบันทึกจริง (Preview)
  async function handlePreviewExcelImport() {
    if (!excelFileBase64) {
      setExcelError('กรุณาเลือกไฟล์ Excel (.xlsx) ก่อนตรวจสอบ');
      return;
    }
    setExcelBusy(true);
    setExcelError(null);
    try {
      const res = await apiRequest('/shift-assignments/import-excel/preview', {
        method: 'POST',
        body: JSON.stringify({
          fileName: excelFileName,
          fileBase64: excelFileBase64,
          mode: excelImportMode,
        }),
      });
      setExcelPreview(res);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setExcelError(`${err.message}${err.requestId ? ` (Ref: ${err.requestId})` : ''}`);
      } else {
        setExcelError('ไม่สามารถอ่านหรือตรวจสอบไฟล์ Excel ได้');
      }
    } finally {
      setExcelBusy(false);
    }
  }

  // ยืนยันนำเข้าตารางเวรจากไฟล์ Excel (.xlsx)
  async function handleConfirmExcelImport() {
    if (!excelFileBase64) return;
    setExcelBusy(true);
    setExcelError(null);
    try {
      const res = await apiRequest('/shift-assignments/import-excel/confirm', {
        method: 'POST',
        body: JSON.stringify({
          fileName: excelFileName,
          fileBase64: excelFileBase64,
          mode: excelImportMode,
        }),
      });
      setNotice(
        `นำเข้าตารางเวรจากไฟล์ ${excelFileName} สำเร็จ: บันทึก ${res.insertedCount || 0} รายการ (ข้าม ${res.skippedCount || 0} รายการ)`
      );
      setShowExcelImportModal(false);
      setExcelPreview(null);
      setExcelFileName('');
      setExcelFileBase64('');
      await loadData();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setExcelError(`${err.message}${err.requestId ? ` (Ref: ${err.requestId})` : ''}`);
      } else {
        setExcelError('เกิดข้อผิดพลาดขณะบันทึกตารางเวรจากไฟล์ Excel');
      }
    } finally {
      setExcelBusy(false);
    }
  }

  // บันทึกการตั้งค่ากะเริ่มต้นสำเร็จจาก PersonnelTypeDefaultModal -> ปิด Modal, Refresh, แสดง Success Toast
  async function handlePersonnelTypeDefaultSaved(summary: {
    personnelTypeCode: string;
    personnelTypeName: string;
    defaultShiftName: string | null;
    defaultWorkdaysLabel: string;
  }) {
    setEditingRule(null);
    setError(null);
    pushToast('success', 'บันทึกกะเริ่มต้นตามประเภทบุคลากรสำเร็จ', {
      detail: summary.defaultShiftName
        ? `${summary.personnelTypeName}: ${summary.defaultShiftName} (${summary.defaultWorkdaysLabel})`
        : `${summary.personnelTypeName}: ไม่กำหนดกะเริ่มต้น`,
    });
    await loadData();
  }

  // เพิ่มประเภทบุคลากรใหม่ (เลือกกำหนดหรือไม่กำหนดกะเริ่มต้นได้)
  async function handleCreateRule(e: React.FormEvent) {
    e.preventDefault();
    setRuleSaving(true);
    try {
      const chosenShiftId = newRuleDefaultShiftId ? Number(newRuleDefaultShiftId) : null;
      await apiRequest('/personnel-type-rules', {
        method: 'POST',
        body: JSON.stringify({
          personnelTypeCode: newRuleCode.trim(),
          personnelTypeName: newRuleName.trim(),
          defaultShiftId: chosenShiftId,
          defaultWorkdays: chosenShiftId !== null ? newRuleDefaultWorkdays : '1,2,3,4,5',
          effectiveFrom: newRuleEffectiveFrom,
          isActive: true,
        }),
      });
      const createdName = newRuleName.trim();
      setNotice(`เพิ่มประเภทบุคลากร "${createdName}" สำเร็จ`);
      pushToast('success', 'เพิ่มประเภทบุคลากรสำเร็จ', {
        detail:
          chosenShiftId !== null
            ? `บันทึก "${createdName}" พร้อมกะเริ่มต้นเรียบร้อยแล้ว`
            : `บันทึก "${createdName}" (ยังไม่กำหนดกะเริ่มต้น) เรียบร้อยแล้ว`,
      });
      setShowAddRuleForm(false);
      setNewRuleCode('');
      setNewRuleName('');
      setNewRuleDefaultShiftId('');
      setNewRuleDefaultWorkdays('1,2,3,4,5');
      await loadData();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message, requestId: err.requestId });
        pushToast('error', 'ไม่สามารถเพิ่มประเภทบุคลากรได้', {
          detail: err.message,
          requestId: err.requestId,
        });
      }
    } finally {
      setRuleSaving(false);
    }
  }

  // ยืนยันเปิด/ปิดใช้งานกฎกะเช้าเริ่มต้น
  async function handleConfirmToggleRuleActive() {
    if (!confirmToggleRuleTarget || toggleRuleBusy) return;
    const rule = confirmToggleRuleTarget;
    setToggleRuleBusy(true);
    try {
      const nextActive = Number(rule.is_active ?? 1) !== 1;
      await apiRequest(`/personnel-type-rules/${rule.id}/toggle`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: nextActive }),
      });
      const statusText = nextActive ? 'เปิดใช้งาน' : 'ปิดใช้งาน';
      setConfirmToggleRuleTarget(null);
      setNotice(`${statusText}กฎกะเช้าเริ่มต้นของ "${rule.personnel_type_name}" สำเร็จ`);
      pushToast('success', `${statusText}กฎประเภทบุคลากรสำเร็จ`, {
        detail: rule.personnel_type_name,
      });
      await loadData();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message, requestId: err.requestId });
        pushToast('error', 'ไม่สามารถปรับสถานะกฎประเภทบุคลากรได้', {
          detail: err.message,
          requestId: err.requestId,
        });
      }
    } finally {
      setToggleRuleBusy(false);
    }
  }

  // ดึงโหมดรูปแบบการทำงานสุทธิของบุคลากร (จาก effectivePolicies หรือ fallback policy)
  const getPersonScheduleMode = useCallback(
    (person: any): string => {
      const pid = String(person?.person_id ?? '').trim();
      const fromServer = effectivePolicies[pid]?.scheduleMode;
      if (fromServer) return String(fromServer);
      const pol = resolveWorkPolicyForPersonDate(person, monthBounds.dateFrom);
      if (pol) return String(pol.schedule_mode || 'FIXED');
      const rule = findDefaultRuleForPerson(person, monthBounds.dateFrom);
      if (rule && rule.default_shift_id) return 'FIXED';
      if (rule) return 'LEGACY_UNCONFIRMED';
      return 'UNCONFIGURED';
    },
    [effectivePolicies, resolveWorkPolicyForPersonDate, findDefaultRuleForPerson, monthBounds.dateFrom]
  );

  // กรองบุคลากรสำหรับแสดงในตารางเวรรายเดือนและรายสัปดาห์
  const filteredPersonnelForRoster = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return personnel.filter((p) => {
      const pid = String(p.person_id ?? '').trim();
      if (departmentFilter !== 'ALL' && p.department_name !== departmentFilter) {
        return false;
      }
      if (workGroupFilter !== 'ALL' && (p.work_group_name || '') !== workGroupFilter) {
        return false;
      }
      if (personnelTypeFilter !== 'ALL' && (p.personnel_type_name || '') !== personnelTypeFilter) {
        return false;
      }
      if (scheduleModeFilter !== 'ALL' && getPersonScheduleMode(p) !== scheduleModeFilter) {
        return false;
      }
      if (shiftFilter !== 'ALL') {
        const personDateMap = assignmentsByPersonAndDate.get(pid);
        if (!personDateMap || personDateMap.size === 0) return false;
        const hasMatch = Array.from(personDateMap.values()).some((dayItems) =>
          dayItems.some(
            (a) =>
              (statusFilter === 'ALL' || a.status === statusFilter) &&
              (String(a.shift_id) === shiftFilter || a.snapshot_shift_code === shiftFilter)
          )
        );
        if (!hasMatch) return false;
      }
      if (q) {
        const hay = `${p.full_name || ''} ${pid} ${p.fingle_id || ''} ${p.position_name || ''} ${p.department_name || ''} ${p.work_group_name || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    personnel,
    departmentFilter,
    workGroupFilter,
    personnelTypeFilter,
    scheduleModeFilter,
    getPersonScheduleMode,
    shiftFilter,
    statusFilter,
    searchText,
    assignmentsByPersonAndDate,
  ]);

  // แบ่งหน้าบุคลากรในตารางรายเดือน/รายสัปดาห์ (รองรับ 10/25/50/100/ALL)
  const effectiveRosterPageSize =
    rosterPersonPageSize === 'ALL'
      ? Math.max(1, filteredPersonnelForRoster.length)
      : rosterPersonPageSize;
  const rosterTotalPages =
    rosterPersonPageSize === 'ALL'
      ? 1
      : Math.max(1, Math.ceil(filteredPersonnelForRoster.length / effectiveRosterPageSize));
  const pagedPersonnelForRoster = useMemo(() => {
    if (rosterPersonPageSize === 'ALL') return filteredPersonnelForRoster;
    const safePage = Math.min(rosterPersonPage, rosterTotalPages);
    const start = (safePage - 1) * effectiveRosterPageSize;
    return filteredPersonnelForRoster.slice(start, start + effectiveRosterPageSize);
  }, [
    filteredPersonnelForRoster,
    rosterPersonPage,
    rosterTotalPages,
    rosterPersonPageSize,
    effectiveRosterPageSize,
  ]);

  // ViewModel สำหรับปฏิทินรายเดือนสมัยใหม่ (ใช้ชุดข้อมูลและ Logic เดียวกับ Matrix 100%)
  const monthlyCalendarModel = useMemo(
    () =>
      buildMonthlyCalendarViewModel({
        year: monthBounds.year,
        month: monthBounds.month,
        dates: monthBounds.allDates,
        personnel: filteredPersonnelForRoster,
        todayYmd: initialBkk.todayYmd,
        closedPeriodYmSet,
        holidaysByDateMap: calendarHolidayByDateMap,
        getEffectiveCellState,
        getPersonScheduleMode,
      }),
    [
      monthBounds.year,
      monthBounds.month,
      monthBounds.allDates,
      filteredPersonnelForRoster,
      initialBkk.todayYmd,
      closedPeriodYmSet,
      calendarHolidayByDateMap,
      getEffectiveCellState,
      getPersonScheduleMode,
    ]
  );

  const selectedCalendarDayCell = useMemo(
    () =>
      selectedCalendarDayDate
        ? monthlyCalendarModel.dayByDate[selectedCalendarDayDate] || null
        : null,
    [selectedCalendarDayDate, monthlyCalendarModel]
  );

  const selectedMonthHolidayList = useMemo(() => {
    const items: Array<{ dateStr: string; dayNum: number; names: string[] }> = [];
    for (const d of monthBounds.allDates) {
      const info = calendarHolidayByDateMap.get(d.dateStr);
      if (info && info.names.length > 0) {
        items.push({ dateStr: d.dateStr, dayNum: d.dayNum, names: info.names });
      }
    }
    return items;
  }, [monthBounds.allDates, calendarHolidayByDateMap]);

  // วันที่ที่จะแสดงในคอลัมน์ของตารางเวรรายเดือน
  const visibleMonthDates = useMemo(() => {
    if (dayRangeMode === 'FIRST_HALF') {
      return monthBounds.allDates.filter((d) => d.dayNum <= 15);
    }
    if (dayRangeMode === 'SECOND_HALF') {
      return monthBounds.allDates.filter((d) => d.dayNum >= 16);
    }
    return monthBounds.allDates;
  }, [monthBounds.allDates, dayRangeMode]);

  // วันที่ที่จะแสดงในคอลัมน์ของตารางเวรรายสัปดาห์
  const activeWeekObj = useMemo(() => {
    return (
      monthBounds.weeks[selectedWeekIndex] ||
      monthBounds.weeks[0] || {
        weekIndex: 0,
        label: formatThaiMonthTitle(selectedMonth),
        dates: monthBounds.allDates.slice(0, 7),
      }
    );
  }, [monthBounds.weeks, monthBounds.allDates, selectedWeekIndex, selectedMonth]);

  // คำนวณรายการวันที่ที่เลือกในหน้า "จัดเวร / เพิ่มเวรใหม่"
  const effectiveSelectedDates = useMemo(() => {
    if (datePickStrategy === 'SINGLE_DAY') {
      return /^\d{4}-\d{2}-\d{2}$/.test(singleWorkDate) ? [singleWorkDate] : [];
    }
    if (datePickStrategy === 'MULTI_PICK') {
      return Array.from(new Set(multiPickedDates)).sort();
    }
    return buildDatesFromRange(rangeStartDate, rangeEndDate, weekdayFilter);
  }, [
    datePickStrategy,
    singleWorkDate,
    multiPickedDates,
    rangeStartDate,
    rangeEndDate,
    weekdayFilter,
  ]);

  // ตรวจสอบว่าวันที่ที่เลือกอยู่นอกเดือนที่กำลังเปิดดูหรือไม่ (ป้องกันการเลือกวันที่ผิดเดือนโดยไม่ตั้งใจ)
  const outOfMonthDatesWarning = useMemo(() => {
    if (effectiveSelectedDates.length === 0) return null;
    const outside = effectiveSelectedDates.filter((d) => !d.startsWith(selectedMonth));
    if (outside.length === 0) return null;
    return `มีวันที่เลือกจำนวน ${outside.length} วัน อยู่นอกเดือน${formatThaiMonthTitle(selectedMonth)} (เช่น ${formatThaiDate(outside[0])}) กรุณาตรวจสอบเดือนให้ถูกต้องก่อนบันทึก`;
  }, [effectiveSelectedDates, selectedMonth]);

  // แม่แบบกะที่เปิดใช้งานและสามารถเลือกได้จริงจาก Backend
  const selectableShiftTemplates = useMemo(
    () => shifts.filter((s) => s.is_active === undefined || Number(s.is_active) === 1),
    [shifts]
  );

  // แม่แบบกะที่กำลังเลือกอยู่ในหน้าจัดเวร (อ้างอิงด้วย Shift Template ID เสมอ)
  const selectedShiftTemplates = useMemo(
    () => selectableShiftTemplates.filter((s) => selectedShiftIds.includes(Number(s.id))),
    [selectableShiftTemplates, selectedShiftIds]
  );

  // ตรวจสอบทุกคู่แม่แบบกะที่เลือกพร้อมกันว่ามีช่วงเวลาทับซ้อนกันหรือไม่ (ทั้งในวันเดียวกันและกะข้ามวันต่อวันถัดไป ตามหลักการ [start, end))
  const clientShiftOverlaps = useMemo(() => {
    if (bulkOperationMode !== 'ADD_SHIFTS' && bulkOperationMode !== 'REPLACE_SHIFTS') {
      return [];
    }
    return findAllClientSelectedShiftsOverlaps(selectedShiftTemplates, effectiveSelectedDates);
  }, [selectedShiftTemplates, effectiveSelectedDates, bulkOperationMode]);

  const hasSameDayClientShiftOverlap = useMemo(
    () => clientShiftOverlaps.some((o) => o.kind === 'SAME_DAY'),
    [clientShiftOverlaps]
  );

  const overlappingShiftIdSet = useMemo(() => {
    const ids = new Set<number>();
    for (const o of clientShiftOverlaps) {
      ids.add(o.shiftAId);
      ids.add(o.shiftBId);
    }
    return ids;
  }, [clientShiftOverlaps]);

  // บุคลากรที่กรองในหน้า "จัดเวร / เพิ่มเวรใหม่" (ไม่ล้างรายการที่เลือกไว้เมื่อเปลี่ยนตัวกรองหรือคำค้นหา)
  const assignFilteredPersonnel = useMemo(() => {
    const q = assignPersonSearch.trim().toLowerCase();
    return personnel.filter((p) => {
      if (assignPersonDeptFilter !== 'ALL' && p.department_name !== assignPersonDeptFilter) {
        return false;
      }
      if (q) {
        const hay = `${p.full_name || ''} ${p.person_id || ''} ${p.fingle_id || ''} ${p.department_name || ''} ${p.position_name || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [personnel, assignPersonDeptFilter, assignPersonSearch]);

  // รหัสบุคลากรทั้งหมดที่ตรงกับตัวกรองปัจจุบัน (ใช้สำหรับ Checkbox เลือกทั้งหมดแบบ 3 สถานะ)
  const assignFilteredPersonIds = useMemo(
    () => assignFilteredPersonnel.map((p) => String(p.person_id).trim()).filter(Boolean),
    [assignFilteredPersonnel]
  );

  const filteredPersonSelectionMeta = useMemo(
    () => computeFilteredSelectionState(assignFilteredPersonIds, selectedPersonIds),
    [assignFilteredPersonIds, selectedPersonIds]
  );

  // ซิงค์สถานะ indeterminate ของ Checkbox เลือกทั้งหมดที่หัวรายการบุคลากร
  useEffect(() => {
    if (selectAllFilteredCheckboxRef.current) {
      selectAllFilteredCheckboxRef.current.indeterminate =
        filteredPersonSelectionMeta.state === 'indeterminate';
    }
  }, [filteredPersonSelectionMeta.state, assignMethod, activeTab]);

  // จำกัดจำนวนแถวที่ Render ในกล่องเลือกบุคลากรเพื่อป้องกันหน้าจอกระตุกเมื่อมีบุคลากรหลายร้อยคน
  const visibleAssignPersonnel = useMemo(
    () => assignFilteredPersonnel.slice(0, assignPersonnelRenderLimit),
    [assignFilteredPersonnel, assignPersonnelRenderLimit]
  );

  // รายชื่อบุคลากรที่ถูกเลือกไว้แล้วสำหรับแสดงในส่วนสรุป (ไม่ซ้ำตาม Personnel ID)
  const selectedPersonnelObjects = useMemo(() => {
    const uniqueIds = Array.from(
      new Set(selectedPersonIds.map((pid) => String(pid).trim()).filter(Boolean))
    );
    return uniqueIds.map((pid) => {
      const found = personnelByIdMap.get(pid);
      return (
        found || {
          person_id: pid,
          full_name: pid,
          department_name: '-',
        }
      );
    });
  }, [selectedPersonIds, personnelByIdMap]);

  // ล้างผล Preview เดิมเมื่อผู้ใช้เปลี่ยนเงื่อนไขในหน้าจัดเวร
  useEffect(() => {
    setPreviewData(null);
    setPreviewError(null);
    setConfirmBulkModalOpen(false);
  }, [selectedPersonIds, selectedShiftIds, effectiveSelectedDates, assignMethod, bulkOperationMode]);

  function toggleAssignShiftId(shiftId: number) {
    const idNum = Number(shiftId);
    setSelectedShiftIds((prev) =>
      prev.includes(idNum) ? prev.filter((id) => id !== idNum) : [...prev, idNum]
    );
  }

  function selectAllAssignShifts() {
    setSelectedShiftIds(selectableShiftTemplates.map((s) => Number(s.id)));
  }

  function clearSelectedShifts() {
    setSelectedShiftIds([]);
  }

  /**
   * เปิดหน้า "จัดเวร / เพิ่มเวรใหม่" (Full-Page Assignment Workspace)
   * - ห้ามเลือกบุคลากรทั้งหมดโดยอัตโนมัติ
   * - หากคลิกมาจากช่องของบุคลากรในตารางเวร จะเลือกเฉพาะบุคลากรคนนั้นและวันที่นั้นให้ทันที
   */
  function openAssignWorkspace(preset?: {
    method?: AssignMethodMode;
    personId?: string;
    workDate?: string;
    shiftId?: number;
    operationMode?: BulkOperationMode;
  }) {
    setPreviewData(null);
    setPreviewError(null);
    setPreviewFilterTab('ALL');
    setConfirmBulkModalOpen(false);
    setConfirmClearPersonsOpen(false);
    setShowAllSelectedPersonChips(false);
    setBulkOperationMode(preset?.operationMode || 'ADD_SHIFTS');
    setBulkActionReason('');

    const targetMethod: AssignMethodMode =
      preset?.method || (preset?.personId ? 'SINGLE_PERSON' : 'SINGLE_PERSON');
    setAssignMethod(targetMethod);

    if (preset?.personId) {
      setSelectedPersonIds([String(preset.personId).trim()]);
    } else {
      // ไม่เลือกบุคลากรทั้งหมดโดยอัตโนมัติ ให้ผู้ใช้เป็นผู้เลือกเองอย่างชัดเจน
      setSelectedPersonIds([]);
    }

    if (preset?.shiftId) {
      setSelectedShiftIds([Number(preset.shiftId)]);
    } else if (selectedShiftIds.length === 0 && shifts.length > 0) {
      setSelectedShiftIds([Number(shifts[0].id)]);
    }

    const defaultDateInMonth =
      preset?.workDate ||
      (initialBkk.todayYmd.startsWith(selectedMonth)
        ? initialBkk.todayYmd
        : monthBounds.dateFrom);

    setSingleWorkDate(defaultDateInMonth);
    setMultiPickedDates([defaultDateInMonth]);
    setRangeStartDate(defaultDateInMonth);
    setRangeEndDate(defaultDateInMonth);

    if (preset?.workDate) {
      setDatePickStrategy('SINGLE_DAY');
    } else if (targetMethod === 'MULTI_PERSON') {
      setDatePickStrategy('DATE_RANGE');
      setRangeStartDate(monthBounds.dateFrom);
      setRangeEndDate(monthBounds.dateTo);
    } else {
      setDatePickStrategy('SINGLE_DAY');
    }

    setActiveTab('ASSIGN_WORKSPACE');
  }

  function handleSwitchAssignMethod(newMethod: AssignMethodMode) {
    setAssignMethod(newMethod);
    setPreviewData(null);
    setPreviewError(null);
    if (newMethod === 'SINGLE_PERSON') {
      if (selectedPersonIds.length > 1) {
        setSelectedPersonIds([selectedPersonIds[0]]);
      }
      setDatePickStrategy('SINGLE_DAY');
    } else {
      setDatePickStrategy('DATE_RANGE');
      setRangeStartDate(monthBounds.dateFrom);
      setRangeEndDate(monthBounds.dateTo);
    }
  }

  function handleSelectPerson(personId: string) {
    const pid = String(personId).trim();
    if (!pid) return;
    if (assignMethod === 'SINGLE_PERSON') {
      setSelectedPersonIds((prev) => (prev.includes(pid) ? [] : [pid]));
      return;
    }
    setSelectedPersonIds((prev) =>
      prev.includes(pid) ? prev.filter((id) => id !== pid) : Array.from(new Set([...prev, pid]))
    );
  }

  function handleToggleSelectAllFilteredPersons() {
    if (assignMethod !== 'MULTI_PERSON' || assignFilteredPersonIds.length === 0) {
      return;
    }
    setSelectedPersonIds((prev) => toggleSelectAllFiltered(assignFilteredPersonIds, prev));
  }

  function handleRequestClearSelectedPersons() {
    if (selectedPersonIds.length === 0) return;
    // ป้องกันการกดล้างรายชื่อผิดพลาดเมื่อเลือกบุคลากรไว้จำนวนมาก
    if (selectedPersonIds.length >= 10) {
      setConfirmClearPersonsOpen(true);
      return;
    }
    setSelectedPersonIds([]);
    setShowAllSelectedPersonChips(false);
  }

  function confirmClearAllSelectedPersons() {
    setSelectedPersonIds([]);
    setConfirmClearPersonsOpen(false);
    setShowAllSelectedPersonChips(false);
  }

  function toggleMultiPickedDate(dateStr: string) {
    setMultiPickedDates((prev) =>
      prev.includes(dateStr) ? prev.filter((d) => d !== dateStr) : [...prev, dateStr]
    );
  }

  function quickPickMonthDates(
    mode: 'ALL_MONTH' | 'WEEKDAYS_MONTH' | 'WEEKENDS_MONTH' | 'FIRST_HALF' | 'SECOND_HALF' | 'CLEAR'
  ) {
    if (mode === 'CLEAR') {
      setMultiPickedDates([]);
      return;
    }
    if (mode === 'ALL_MONTH') {
      setMultiPickedDates(monthBounds.allDates.map((d) => d.dateStr));
      return;
    }
    if (mode === 'WEEKDAYS_MONTH') {
      setMultiPickedDates(monthBounds.allDates.filter((d) => !d.isWeekend).map((d) => d.dateStr));
      return;
    }
    if (mode === 'WEEKENDS_MONTH') {
      setMultiPickedDates(monthBounds.allDates.filter((d) => d.isWeekend).map((d) => d.dateStr));
      return;
    }
    if (mode === 'FIRST_HALF') {
      setMultiPickedDates(
        monthBounds.allDates.filter((d) => d.dayNum <= 15).map((d) => d.dateStr)
      );
      return;
    }
    if (mode === 'SECOND_HALF') {
      setMultiPickedDates(
        monthBounds.allDates.filter((d) => d.dayNum >= 16).map((d) => d.dateStr)
      );
    }
  }

  // เรียก API ตรวจสอบ Preview & ความขัดแย้ง (รองรับหลายกะและทุกโหมดการทำงาน)
  async function handleRunConflictPreview() {
    if (selectedPersonIds.length === 0) {
      setPreviewError({
        code: 'NO_PERSON_SELECTED',
        message: 'กรุณาเลือกบุคลากรอย่างน้อย 1 คนก่อนกดตรวจสอบ Preview',
      });
      return;
    }
    if (effectiveSelectedDates.length === 0) {
      setPreviewError({
        code: 'NO_DATE_SELECTED',
        message: 'กรุณาเลือกวันที่ปฏิบัติงานอย่างน้อย 1 วัน',
      });
      return;
    }
    if (bulkOperationMode !== 'CLEAR_ALL_SHIFTS' && selectedShiftIds.length === 0) {
      setPreviewError({
        code: 'NO_SHIFT_SELECTED',
        message: 'กรุณาเลือกแม่แบบกะทำงานอย่างน้อย 1 กะในขั้นตอนที่ 1',
      });
      return;
    }

    setPreviewLoading(true);
    setPreviewError(null);
    setPreviewData(null);
    try {
      const res = await apiRequest('/shift-assignments/bulk-preview', {
        method: 'POST',
        body: JSON.stringify({
          personIds: selectedPersonIds,
          shiftIds: bulkOperationMode === 'CLEAR_ALL_SHIFTS' ? [] : selectedShiftIds,
          workDates: effectiveSelectedDates,
          operationMode: bulkOperationMode,
        }),
      });
      setPreviewData(res);
      setPreviewFilterTab('ALL');
    } catch (err) {
      setPreviewData(null);
      if (err instanceof ApiClientError) {
        setPreviewError({
          code: err.code,
          message: err.message,
          requestId: err.requestId,
        });
      } else {
        setPreviewError({
          message: 'ไม่สามารถตรวจสอบความขัดแย้งของตารางเวรได้ กรุณาลองใหม่อีกครั้ง',
        });
      }
    } finally {
      setPreviewLoading(false);
    }
  }

  // กดปุ่มยืนยันบันทึก: หากเป็นการแทนที่/ลบกะเดิม จะเปิดหน้าต่างยืนยันชัดเจนก่อนเสมอ
  function handleRequestConfirmBulkAssign() {
    if (!previewData || previewError) {
      return;
    }

    if (
      (bulkOperationMode === 'ADD_SHIFTS' || bulkOperationMode === 'REPLACE_SHIFTS') &&
      conflictStrategy === 'ABORT_ON_CONFLICT' &&
      previewData.summary.conflictCount > 0
    ) {
      setPreviewError({
        code: 'CONFLICT_ABORT_POLICY',
        message: `พบรายการที่มีเวรอยู่แล้วหรือเวลาทับซ้อน ${previewData.summary.conflictCount} รายการ กรุณาเปลี่ยนนโยบายเป็น "ข้ามเฉพาะรายการที่ขัดแย้ง" หรือปรับกะ/วันที่ใหม่`,
      });
      return;
    }

    if (previewData.summary.readyCount === 0) {
      setPreviewError({
        code: 'NO_READY_ITEMS',
        message:
          bulkOperationMode === 'REMOVE_SELECTED_SHIFTS'
            ? 'ไม่พบกะที่เลือกในวันที่และบุคลากรที่ระบุ จึงไม่มีรายการที่ต้องลบ'
            : 'ไม่มีรายการตารางเวรที่สามารถดำเนินการได้ (ทุกรายการมีเวรอยู่แล้วหรือเวลาทับซ้อน)',
      });
      return;
    }

    // ห้ามเปลี่ยน แทนที่ หรือลบกะเดิมโดยไม่ได้รับการยืนยันอย่างชัดเจน
    if (bulkOperationMode !== 'ADD_SHIFTS') {
      setConfirmBulkModalOpen(true);
      return;
    }

    void executeBulkAssign(true);
  }

  // บันทึกการดำเนินการจริงไปยัง Backend (Transactional)
  async function executeBulkAssign(confirmAction: boolean) {
    if (!previewData || previewError) {
      return;
    }

    setSubmittingBulk(true);
    setPreviewError(null);
    setError(null);
    try {
      const res = await apiRequest('/shift-assignments/bulk', {
        method: 'POST',
        body: JSON.stringify({
          personIds: selectedPersonIds,
          shiftIds: bulkOperationMode === 'CLEAR_ALL_SHIFTS' ? [] : selectedShiftIds,
          workDates: effectiveSelectedDates,
          operationMode: bulkOperationMode,
          conflictStrategy,
          confirmAction,
          reason: bulkActionReason.trim() || undefined,
        }),
      });

      const inserted = Number(res.insertedCount || 0);
      const cancelled = Number(res.cancelledCount || 0);
      const clearedCells = Number(res.clearedCellsCount || 0);
      const skipped = Number(res.skippedConflictCount || 0);

      if (bulkOperationMode === 'CLEAR_ALL_SHIFTS') {
        setNotice(
          `ลบกะทั้งหมดสำเร็จ ${clearedCells} วัน-คน (ยกเลิกกะเดิม ${cancelled} รายการ และคงสถานะ “ไม่มีเวร” ไว้ไม่สร้างกะกลับมาอัตโนมัติ)`
        );
      } else if (bulkOperationMode === 'REMOVE_SELECTED_SHIFTS') {
        setNotice(
          clearedCells > 0
            ? `ลบกะที่เลือกสำเร็จ ${cancelled} รายการ (วันที่ไม่มีกะเหลืออีก ${clearedCells} วัน-คน ถูกคงสถานะ “ไม่มีเวร” ไว้)`
            : `ลบกะที่เลือกสำเร็จ ${cancelled} รายการ`
        );
      } else if (bulkOperationMode === 'REPLACE_SHIFTS') {
        setNotice(
          `แทนที่กะเดิมสำเร็จ: ยกเลิกกะเดิม ${cancelled} รายการ และบันทึกกะใหม่ ${inserted} รายการ${
            skipped > 0 ? ` (ข้ามรายการเวลาทับซ้อนกับวันข้างเคียง ${skipped} รายการ)` : ''
          }`
        );
      } else {
        setNotice(
          skipped > 0
            ? `บันทึกเพิ่มตารางเวรสำเร็จ ${inserted} รายการ (ข้ามรายการที่มีเวรอยู่แล้วหรือเวลาทับซ้อน ${skipped} รายการ โดยไม่ลบหรือทับเวรเดิม)`
            : `บันทึกเพิ่มตารางเวรสำเร็จ ${inserted} รายการ`
        );
      }

      setConfirmBulkModalOpen(false);
      setPreviewData(null);
      setActiveTab('ROSTER');
      await loadData();
    } catch (err) {
      setConfirmBulkModalOpen(false);
      if (err instanceof ApiClientError) {
        setPreviewError({
          code: err.code,
          message: err.message,
          requestId: err.requestId,
        });
      } else {
        setPreviewError({
          message: 'เกิดข้อผิดพลาดในการบันทึกตารางเวร กรุณาลองใหม่อีกครั้ง',
        });
      }
    } finally {
      setSubmittingBulk(false);
    }
  }

  // เปิด Modal สร้างแม่แบบกะทำงานใหม่
  function openCreateShiftModal() {
    setError(null);
    setTemplateModalState({
      open: true,
      mode: 'create',
      shift: null,
    });
  }

  // เปิด Modal แก้ไขแม่แบบกะทำงาน (ใช้ Modal เดียวกับสร้างใหม่พร้อมข้อมูลเดิม)
  function openEditShiftModal(shiftRow: any) {
    setError(null);
    setTemplateModalState({
      open: true,
      mode: 'edit',
      shift: shiftRow,
    });
  }

  // บันทึกแม่แบบกะสำเร็จจาก ShiftTemplateModal -> ปิด Modal, Refresh จาก API จริง, แสดง Success Toast 4 วินาที
  async function handleTemplateModalSaved(summary: {
    mode: ShiftTemplateModalMode;
    shiftName: string;
    shiftCode: string;
  }) {
    setTemplateModalState({ open: false, mode: 'create', shift: null });
    setError(null);
    if (summary.mode === 'create') {
      pushToast('success', 'บันทึกแม่แบบกะทำงานสำเร็จ', {
        detail: `เพิ่มแม่แบบกะ "${summary.shiftName}" (${summary.shiftCode}) เรียบร้อยแล้ว`,
      });
    } else {
      pushToast('success', 'บันทึกการแก้ไขแม่แบบกะทำงานสำเร็จ', {
        detail: `อัปเดต "${summary.shiftName}" (${summary.shiftCode}) เรียบร้อยแล้ว (ไม่กระทบตารางเวรย้อนหลัง)`,
      });
    }
    await loadData();
  }

  // กดปุ่มเปิด/ปิดใช้งานแม่แบบกะทำงาน -> แสดง Confirmation Dialog ก่อนเสมอ
  function handleRequestToggleShiftActive(shiftRow: any) {
    const isCurrentlyActive = Number(shiftRow.is_active ?? 1) === 1;
    const defaultTypes = Array.isArray(shiftRow.default_personnel_types)
      ? shiftRow.default_personnel_types
      : [];
    const isBoundDefault = Number(shiftRow.is_default ?? 0) === 1 && defaultTypes.length > 0;

    if (isCurrentlyActive && isBoundDefault) {
      const boundNames = defaultTypes
        .map((d: any) => d.personnelTypeName || d.personnel_type_name || d.personnelTypeCode)
        .join(', ');
      pushToast('warning', 'ไม่สามารถปิดใช้งานแม่แบบกะนี้ได้', {
        detail: `"${formatCleanShiftName(shiftRow.shift_name)}" กำลังถูกใช้เป็นกะเริ่มต้นของ ${boundNames} กรุณาเปลี่ยนหรือยกเลิกกะเริ่มต้นก่อนปิดใช้งาน`,
      });
      return;
    }

    setConfirmToggleShiftTarget(shiftRow);
  }

  // ยืนยันการเปิด/ปิดใช้งานแม่แบบกะทำงานผ่าน PUT /api/Sam_Att/shifts/:id
  async function handleConfirmToggleShiftActive() {
    if (!confirmToggleShiftTarget || toggleShiftBusy) return;
    const target = confirmToggleShiftTarget;
    const nextActive = Number(target.is_active ?? 1) !== 1;
    const cleanName = formatCleanShiftName(target.shift_name);

    setToggleShiftBusy(true);
    setError(null);
    try {
      await apiRequest(`/shifts/${target.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          shiftCode: String(target.shift_code || ''),
          shiftName: cleanName,
          shiftCategory: String(target.shift_category || 'OFFICIAL'),
          startTime: String(target.start_time || '08:00'),
          endTime: String(target.end_time || '16:00'),
          graceMinutes: Number(target.grace_minutes ?? 15),
          cutoffTime: String(target.cutoff_time || '10:30'),
          isActive: nextActive,
        }),
      });
      setConfirmToggleShiftTarget(null);
      pushToast(
        'success',
        nextActive ? 'เปิดใช้งานแม่แบบกะทำงานสำเร็จ' : 'ปิดใช้งานแม่แบบกะทำงานสำเร็จ',
        {
          detail: `${cleanName} (${target.shift_code})`,
        }
      );
      await loadData();
    } catch (err) {
      setConfirmToggleShiftTarget(null);
      if (err instanceof ApiClientError) {
        pushToast('error', 'ไม่สามารถเปลี่ยนสถานะแม่แบบกะทำงานได้', {
          detail: err.message,
          requestId: err.requestId,
        });
      } else {
        pushToast('error', 'ไม่สามารถเปลี่ยนสถานะแม่แบบกะทำงานได้', {
          detail: 'กรุณาตรวจสอบการเชื่อมต่อแล้วลองใหม่อีกครั้ง',
        });
      }
    } finally {
      setToggleShiftBusy(false);
    }
  }

  // ยกเลิกเวรแบบ Soft Cancel
  async function handleConfirmCancelAssignment(e: React.FormEvent) {
    e.preventDefault();
    if (!cancelTarget) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/shift-assignments/${cancelTarget.id}`, {
        method: 'DELETE',
        body: JSON.stringify({
          cancelReason,
        }),
      });
      const cancelSummary = `ยกเลิกเวรของ ${cancelTarget.full_name} วันที่ ${formatThaiDate(cancelTarget.work_date)} เรียบร้อยแล้ว`;
      setNotice(`${cancelSummary} (บันทึกประวัติการตรวจสอบ)`);
      pushToast('success', 'ยกเลิกเวรปฏิบัติงานสำเร็จ', {
        detail: cancelSummary,
      });
      setCancelTarget(null);
      setInspectTarget(null);
      await loadData();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({
          code: err.code,
          message: err.message,
          requestId: err.requestId,
        });
        pushToast('error', 'ไม่สามารถยกเลิกเวรปฏิบัติงานได้', {
          detail: err.message,
          requestId: err.requestId,
        });
      }
    }
  }

  function handleSort(key: string) {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'ASC' ? 'DESC' : 'ASC'));
    } else {
      setSortKey(key);
      setSortDir('ASC');
    }
    setPage(1);
  }

  function resetAllFilters() {
    setSearchText('');
    setDepartmentFilter('ALL');
    setWorkGroupFilter('ALL');
    setPersonnelTypeFilter('ALL');
    setScheduleModeFilter('ALL');
    setShiftFilter('ALL');
    setStatusFilter('ACTIVE');
    setPage(1);
    setRosterPersonPage(1);
  }

  const hasActiveFilters =
    searchText.trim() !== '' ||
    departmentFilter !== 'ALL' ||
    workGroupFilter !== 'ALL' ||
    personnelTypeFilter !== 'ALL' ||
    scheduleModeFilter !== 'ALL' ||
    shiftFilter !== 'ALL' ||
    statusFilter !== 'ACTIVE';

  const sortedAssignments = useMemo(() => {
    return [...filteredAssignments].sort((a, b) => {
      const valA = a[sortKey];
      const valB = b[sortKey];
      return sortDir === 'ASC'
        ? String(valA || '').localeCompare(String(valB || ''), 'th')
        : String(valB || '').localeCompare(String(valA || ''), 'th');
    });
  }, [filteredAssignments, sortKey, sortDir]);

  const numericSize = pageSize === 'ALL' ? Math.max(1, sortedAssignments.length) : pageSize;
  const pagedAssignments = sortedAssignments.slice((page - 1) * numericSize, page * numericSize);

  // กรองแม่แบบกะทำงานในแท็บแม่แบบกะ
  const filteredShifts = useMemo(() => {
    const q = templateSearch.trim().toLowerCase();
    if (!q) return shifts;
    return shifts.filter((s) => {
      const hay = `${s.shift_code || ''} ${s.shift_name || ''} ${s.shift_category || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [shifts, templateSearch]);

  // กรองรายการในตารางผลลัพธ์ Preview
  const filteredPreviewItems = useMemo(() => {
    if (!previewData) return [];
    if (previewFilterTab === 'READY') {
      return previewData.items.filter((i) => i.status === 'READY');
    }
    if (previewFilterTab === 'CONFLICT') {
      return previewData.items.filter((i) => i.status !== 'READY');
    }
    return previewData.items;
  }, [previewData, previewFilterTab]);

  // สรุปตัวเลขภาพรวมของเดือนที่เลือก
  const activeCountInMonth = useMemo(
    () => assignments.filter((a) => a.status === 'ACTIVE').length,
    [assignments]
  );
  const crossMidnightCountInMonth = useMemo(
    () =>
      assignments.filter((a) => a.status === 'ACTIVE' && Number(a.snapshot_is_cross_midnight) === 1)
        .length,
    [assignments]
  );

  // รายการปี ค.ศ./พ.ศ. สำหรับเปลี่ยนเดือนและปีได้ง่าย
  const selectableYears = useMemo(() => {
    const curY = Number(initialBkk.currentYear) || 2026;
    return [curY - 2, curY - 1, curY, curY + 1, curY + 2];
  }, [initialBkk.currentYear]);

  function handleChangeYearOrMonth(newYear: number, newMonth: number) {
    const mm = String(Math.min(12, Math.max(1, newMonth))).padStart(2, '0');
    setSelectedMonth(`${newYear}-${mm}`);
    setRosterPersonPage(1);
    setSelectedWeekIndex(0);
  }

  return (
    <div className="space-y-5">
      {/* ระบบแจ้งเตือน Toast มาตรฐานมุมขวาบน */}
      <FloatingToastStack toasts={toasts} onDismiss={dismissToast} />

      {/* =====================================================================
          ส่วนหัวหลักของโมดูล (Modern HIS PageHeader — ซ่อนเมื่อ embedded ในงาน HR)
         ===================================================================== */}
      {!embedded && (
        <PageHeader
          category="บริหารเวลาปฏิบัติงาน"
          title="ตารางเวรและแม่แบบกะทำงาน"
          subtitle="ดูตารางเวรรายเดือน/รายสัปดาห์ จัดเวรรายบุคคลหรือหลายคน และจัดการแม่แบบกะพร้อมกะเริ่มต้นตามประเภทบุคลากร"
          meta={
            <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-[var(--iw-text-muted)]">
              <span>รอบเดือนปัจจุบัน:</span>
              <span className="font-semibold text-[var(--iw-primary-deep)]">{formatThaiMonthTitle(selectedMonth)}</span>
              <span className="text-[var(--iw-border-strong)]" aria-hidden="true">·</span>
              <span className="tabular-nums">
                บุคลากรที่แสดง <strong className="text-[var(--iw-text)]">{filteredPersonnelForRoster.length.toLocaleString('th-TH')}</strong> คน
              </span>
            </div>
          }
          actions={
            <>
              <PageHelpAction
                guideKey="shifts"
                activeTabKey={activeTab}
                userRole={userRole}
                onNavigate={onNavigate}
                compact
              />
              {activeTab === 'ASSIGN_WORKSPACE' ? (
                <button
                  type="button"
                  onClick={() => setActiveTab('ROSTER')}
                  className="ent-btn-secondary whitespace-nowrap"
                >
                  <ArrowLeft className="w-4 h-4 text-[var(--iw-text-muted)]" />
                  <span>กลับไปหน้าตารางเวร</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={handleDownloadExcelTemplate}
                    className="ent-btn-secondary text-[13px] whitespace-nowrap"
                  >
                    <Download className="w-4 h-4 text-[var(--iw-primary)]" />
                    <span>ดาวน์โหลด Template Excel</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setExcelPreview(null);
                      setExcelError(null);
                      setShowExcelImportModal(true);
                    }}
                    className="ent-btn-soft text-[13px] whitespace-nowrap"
                  >
                    <Upload className="w-4 h-4 text-[var(--iw-primary)]" />
                    <span>นำเข้าตารางเวรจาก Excel</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      openAssignWorkspace({
                        method: 'SINGLE_PERSON',
                      })
                    }
                    className="ent-btn-soft text-[13px] whitespace-nowrap"
                  >
                    <User className="w-4 h-4 text-[var(--iw-primary)]" />
                    <span>เพิ่มเวรรายบุคคล (1 คน)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      openAssignWorkspace({
                        method: 'MULTI_PERSON',
                      })
                    }
                    className="ent-btn-primary whitespace-nowrap"
                  >
                    <Users className="w-4 h-4" />
                    <span>เพิ่มเวรหลายคนพร้อมกัน</span>
                  </button>
                </>
              )}
            </>
          }
        />
      )}

      {embedded && activeTab !== 'SUBMISSIONS_HR' && (
        <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
          <div className="text-[13px] text-[var(--iw-text-secondary)]">
            รอบเดือน <strong className="text-[var(--iw-primary-deep)]">{formatThaiMonthTitle(selectedMonth)}</strong> · แสดง {filteredPersonnelForRoster.length.toLocaleString('th-TH')} คน
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadExcelTemplate}
              className="ent-btn-secondary h-9 px-3 text-[12.5px] whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
              <span>Template Excel</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setExcelPreview(null);
                setExcelError(null);
                setShowExcelImportModal(true);
              }}
              className="ent-btn-soft h-9 px-3 text-[12.5px] whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
              <span>นำเข้า Excel</span>
            </button>
            <button
              type="button"
              onClick={() => openAssignWorkspace({ method: 'MULTI_PERSON' })}
              className="ent-btn-primary h-9 px-3 text-[12.5px] whitespace-nowrap"
            >
              <Users className="w-3.5 h-3.5" />
              <span>จัดเวรเพิ่ม</span>
            </button>
          </div>
        </div>
      )}

      <ErrorBanner error={error} onRetry={loadData} />
      <NotificationBanner message={notice} onClose={() => setNotice(null)} />

      {/* =====================================================================
          แถบนำทางหลัก 3 หน้าจอ (Modern HIS Underline TabBar + View Switcher)
         ===================================================================== */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3 border-b border-[var(--iw-border)]">
        <TabBar
          variant="underline"
          activeKey={activeTab}
          onChange={(key) => {
            if (key === 'ASSIGN_WORKSPACE') {
              if (activeTab !== 'ASSIGN_WORKSPACE') {
                openAssignWorkspace({ method: assignMethod });
              }
            } else {
              setActiveTab(key as WorkspaceTabKey);
            }
          }}
          items={[
            {
              key: 'ROSTER',
              label: '1. ตารางเวรปฏิบัติงาน',
              count: activeCountInMonth,
              icon: <Calendar className="w-4 h-4" />,
            },
            {
              key: 'ASSIGN_WORKSPACE',
              label: '2. จัดเวร / เพิ่มเวรใหม่',
              icon: <Plus className="w-4 h-4" />,
            },
            {
              key: 'TEMPLATES',
              label: '3. แม่แบบกะและกะเริ่มต้นตามประเภท',
              count: shifts.length,
              icon: <Clock className="w-4 h-4" />,
            },
            {
              key: 'HOLIDAYS',
              label: '4. ปฏิทินวันหยุดโรงพยาบาล',
              icon: <CalendarDays className="w-4 h-4" />,
            },
            {
              key: 'SUBMISSIONS_HR',
              label: 'ส่งข้อมูลตารางเวรหน่วยงาน',
              icon: <Upload className="w-4 h-4" />,
            },
          ]}
        />

        {/* สลับมุมมองภายในหน้าตารางเวร: แบบตารางเวร (Matrix) | แบบปฏิทิน (Calendar) | รายสัปดาห์ | รายการ */}
        {activeTab === 'ROSTER' && (
          <div className="ent-tab-bar self-start lg:self-auto mb-2 flex-wrap" role="tablist" aria-label="สลับมุมมองตารางเวร">
            <button
              type="button"
              role="tab"
              aria-selected={rosterViewMode === 'MONTHLY_GRID'}
              data-testid="roster-view-tab-matrix"
              onClick={() => setRosterViewMode('MONTHLY_GRID')}
              className={`ent-tab-btn text-[13px] ${
                rosterViewMode === 'MONTHLY_GRID' ? 'ent-tab-btn-active' : ''
              }`}
            >
              <Calendar className="w-3.5 h-3.5" />
              <span>แบบตารางเวร</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={rosterViewMode === 'MONTHLY_CALENDAR'}
              data-testid="roster-view-tab-calendar"
              onClick={() => setRosterViewMode('MONTHLY_CALENDAR')}
              className={`ent-tab-btn text-[13px] ${
                rosterViewMode === 'MONTHLY_CALENDAR' ? 'ent-tab-btn-active' : ''
              }`}
            >
              <CalendarDays className="w-3.5 h-3.5" />
              <span>แบบปฏิทิน</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={rosterViewMode === 'WEEKLY_GRID'}
              data-testid="roster-view-tab-weekly"
              onClick={() => setRosterViewMode('WEEKLY_GRID')}
              className={`ent-tab-btn text-[13px] ${
                rosterViewMode === 'WEEKLY_GRID' ? 'ent-tab-btn-active' : ''
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>รายสัปดาห์</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={rosterViewMode === 'DETAIL_LIST'}
              data-testid="roster-view-tab-list"
              onClick={() => setRosterViewMode('DETAIL_LIST')}
              className={`ent-tab-btn text-[13px] ${
                rosterViewMode === 'DETAIL_LIST' ? 'ent-tab-btn-active' : ''
              }`}
            >
              <List className="w-3.5 h-3.5" />
              <span>มุมมองรายการ ({filteredAssignments.length.toLocaleString('th-TH')})</span>
            </button>
          </div>
        )}
      </div>

      {/* แถบสรุปภาพรวมตารางเวรรายเดือน (Unified MetricStrip) */}
      {activeTab === 'ROSTER' && (
        <MetricStrip
          items={[
            {
              label: 'เวรที่มีผลในเดือนนี้',
              value: `${Number(rosterSummary?.totalEffectiveShiftsCount ?? activeCountInMonth).toLocaleString('th-TH')} เวร`,
              subtext: rosterSummary
                ? `จัดเวรเอง ${Number(rosterSummary.manualShiftsCount ?? activeCountInMonth).toLocaleString('th-TH')} · อัตโนมัติ ${Number(rosterSummary.autoShiftsCount ?? 0).toLocaleString('th-TH')}`
                : `รอบเดือน ${formatThaiMonthTitle(selectedMonth)}`,
              tone: 'primary',
            },
            {
              label: 'นโยบาย Fixed vs ขึ้นเวร',
              value: rosterSummary
                ? `${Number(rosterSummary.fixedPersonnelCount ?? 0).toLocaleString('th-TH')} / ${Number(rosterSummary.shiftPersonnelCount ?? 0).toLocaleString('th-TH')} คน`
                : `${filteredPersonnelForRoster.length.toLocaleString('th-TH')} คน`,
              subtext: rosterSummary
                ? `แสดง ${filteredPersonnelForRoster.length.toLocaleString('th-TH')} คน · รอตั้งค่า ${(Number(rosterSummary.legacyUnconfirmedCount ?? 0) + Number(rosterSummary.unconfiguredPersonnelCount ?? 0)).toLocaleString('th-TH')} คน`
                : departmentFilter === 'ALL'
                  ? 'ทุกกลุ่มงาน / หน่วยงาน'
                  : departmentFilter,
            },
            {
              label: 'วันรอจัดเวร (โหมดขึ้นเวร)',
              value: `${Number(rosterSummary?.waitingSchedulePersonDays ?? 0).toLocaleString('th-TH')} คน-วัน`,
              subtext:
                Number(rosterSummary?.waitingPolicyPersonDays ?? 0) > 0
                  ? `รอนโยบาย ${Number(rosterSummary?.waitingPolicyPersonDays ?? 0).toLocaleString('th-TH')} คน-วัน`
                  : `เวรข้ามคืน ${crossMidnightCountInMonth.toLocaleString('th-TH')} เวร`,
              tone: Number(rosterSummary?.waitingSchedulePersonDays ?? 0) > 0 ? 'info' : 'neutral',
            },
            {
              label: 'แม่แบบกะที่พร้อมใช้',
              value: `${shifts.length.toLocaleString('th-TH')} แม่แบบ`,
              subtext: 'คลิกเพื่อตั้งค่านโยบายและแม่แบบกะ',
              onClick: () => setActiveTab('TEMPLATES'),
            },
          ]}
        />
      )}

      {/* =====================================================================
          หน้าจอที่ 1: ตารางเวรปฏิบัติงาน (FULL-PAGE SCHEDULE MANAGEMENT)
         ===================================================================== */}
      {activeTab === 'ROSTER' && (
        <div className="space-y-4">
          {/* แถบเลือกเดือน/ปี พ.ศ. และตัวกรองตารางเวร */}
          <div className="his-surface p-4 space-y-3.5">
            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
              {/* เลือกเดือนและปี พ.ศ. ได้ง่ายโดยตรง */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center bg-[var(--iw-primary-soft)] border border-[var(--iw-border)] rounded-lg p-1 gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedMonth((m) => shiftMonthString(m, -1));
                      setRosterPersonPage(1);
                    }}
                    className="h-8 px-2.5 rounded-md text-[var(--iw-primary-deep)] hover:bg-[var(--iw-surface)] transition-colors inline-flex items-center gap-1 text-[12.5px] font-semibold"
                    title="เดือนก่อนหน้า"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span className="hidden sm:inline">เดือนก่อน</span>
                  </button>

                  <select
                    aria-label="เลือกเดือนภาษาไทย"
                    value={monthBounds.month}
                    onChange={(e) =>
                      handleChangeYearOrMonth(monthBounds.year, Number(e.target.value))
                    }
                    className="h-8 px-2.5 rounded-md bg-[var(--iw-surface)] border border-[var(--iw-border)] text-[13.5px] font-bold text-[var(--iw-text)] focus:outline-none focus:border-[var(--iw-primary)]"
                  >
                    {THAI_FULL_MONTHS.map((mName, idx) => (
                      <option key={mName} value={idx + 1}>
                        เดือน{mName}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="เลือกปี พ.ศ."
                    value={monthBounds.year}
                    onChange={(e) =>
                      handleChangeYearOrMonth(Number(e.target.value), monthBounds.month)
                    }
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
                    onClick={() => {
                      setSelectedMonth((m) => shiftMonthString(m, 1));
                      setRosterPersonPage(1);
                    }}
                    className="h-8 px-2.5 rounded-md text-[var(--iw-primary-deep)] hover:bg-[var(--iw-surface)] transition-colors inline-flex items-center gap-1 text-[12.5px] font-semibold"
                    title="เดือนถัดไป"
                  >
                    <span className="hidden sm:inline">เดือนถัดไป</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                {selectedMonth !== initialBkk.currentYearMonth && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedMonth(initialBkk.currentYearMonth);
                      setRosterPersonPage(1);
                    }}
                    className="ent-btn-secondary h-9 px-3 text-[12.5px] whitespace-nowrap"
                  >
                    กลับมาเดือนปัจจุบัน
                  </button>
                )}

                <div className="text-[13px] text-[var(--iw-text-muted)] flex items-center gap-1.5 flex-wrap pl-1">
                  <span>บุคลากรที่แสดง {filteredPersonnelForRoster.length.toLocaleString('th-TH')} คน</span>
                  <span aria-hidden="true">·</span>
                  <span>เวรทั้งหมดในเดือน {activeCountInMonth.toLocaleString('th-TH')} เวร</span>
                  <span aria-hidden="true">·</span>
                  <span>เวรข้ามวัน {crossMidnightCountInMonth.toLocaleString('th-TH')} เวร</span>
                </div>
              </div>

              {/* ตัวเลือกช่วงวันที่สำหรับตารางรายเดือน หรือเลือกสัปดาห์สำหรับตารางรายสัปดาห์ */}
              {rosterViewMode === 'MONTHLY_GRID' && (
                <div className="inline-flex items-center p-1 bg-[var(--iw-primary-soft)] border border-[var(--iw-border)] rounded-lg self-start xl:self-auto">
                  <button
                    type="button"
                    onClick={() => setDayRangeMode('ALL')}
                    className={`px-3 py-1 rounded-md text-[12.5px] font-medium transition-colors whitespace-nowrap ${
                      dayRangeMode === 'ALL'
                        ? 'bg-[var(--iw-surface)] text-[var(--iw-primary-deep)] font-semibold shadow-2xs'
                        : 'text-[var(--iw-text-muted)] hover:text-[var(--iw-text)]'
                    }`}
                  >
                    ทั้งเดือน (1–{monthBounds.daysInMonth})
                  </button>
                  <button
                    type="button"
                    onClick={() => setDayRangeMode('FIRST_HALF')}
                    className={`px-3 py-1 rounded-md text-[12.5px] font-medium transition-colors whitespace-nowrap ${
                      dayRangeMode === 'FIRST_HALF'
                        ? 'bg-[var(--iw-surface)] text-[var(--iw-primary-deep)] font-semibold shadow-2xs'
                        : 'text-[var(--iw-text-muted)] hover:text-[var(--iw-text)]'
                    }`}
                  >
                    ครึ่งเดือนแรก (1–15)
                  </button>
                  <button
                    type="button"
                    onClick={() => setDayRangeMode('SECOND_HALF')}
                    className={`px-3 py-1 rounded-md text-[12.5px] font-medium transition-colors whitespace-nowrap ${
                      dayRangeMode === 'SECOND_HALF'
                        ? 'bg-[var(--iw-surface)] text-[var(--iw-primary-deep)] font-semibold shadow-2xs'
                        : 'text-[var(--iw-text-muted)] hover:text-[var(--iw-text)]'
                    }`}
                  >
                    ครึ่งเดือนหลัง (16–{monthBounds.daysInMonth})
                  </button>
                </div>
              )}

              {rosterViewMode === 'WEEKLY_GRID' && (
                <div className="inline-flex items-center gap-1.5 bg-[var(--iw-primary-soft)] border border-[var(--iw-border)] rounded-lg p-1 self-start xl:self-auto">
                  <button
                    type="button"
                    disabled={selectedWeekIndex <= 0}
                    onClick={() => setSelectedWeekIndex((w) => Math.max(0, w - 1))}
                    className="h-8 px-2.5 rounded-md text-[var(--iw-primary-deep)] hover:bg-[var(--iw-surface)] disabled:opacity-40 text-[12.5px] font-semibold inline-flex items-center gap-1"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span>สัปดาห์ก่อน</span>
                  </button>
                  <select
                    aria-label="เลือกสัปดาห์ในเดือน"
                    value={selectedWeekIndex}
                    onChange={(e) => setSelectedWeekIndex(Number(e.target.value))}
                    className="h-8 px-2.5 rounded-md bg-[var(--iw-surface)] border border-[var(--iw-border)] text-[13px] font-semibold text-[var(--iw-text)] focus:outline-none focus:border-[var(--iw-primary)]"
                  >
                    {monthBounds.weeks.map((w) => (
                      <option key={w.weekIndex} value={w.weekIndex}>
                        {w.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={selectedWeekIndex >= monthBounds.weeks.length - 1}
                    onClick={() =>
                      setSelectedWeekIndex((w) => Math.min(monthBounds.weeks.length - 1, w + 1))
                    }
                    className="h-8 px-2.5 rounded-md text-[var(--iw-primary-deep)] hover:bg-[var(--iw-surface)] disabled:opacity-40 text-[12.5px] font-semibold inline-flex items-center gap-1"
                  >
                    <span>สัปดาห์ถัดไป</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>

            {/* แถวตัวกรอง: ค้นหาบุคลากร, กรองตามกลุ่มงาน/แผนก, กรองตามแม่แบบกะ, สถานะ */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-center">
              <div className="relative lg:col-span-4">
                <Search className="w-4 h-4 text-[var(--iw-text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  aria-label="ค้นหาบุคลากรในตารางเวร"
                  value={searchText}
                  onChange={(e) => {
                    setSearchText(e.target.value);
                    setPage(1);
                    setRosterPersonPage(1);
                  }}
                  placeholder="ค้นหาชื่อ-สกุล, รหัสบุคลากร, รหัสสแกนนิ้ว..."
                  className={`ent-input ent-input-with-icon w-full ${searchText ? 'pr-9' : ''}`}
                />
                {searchText && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchText('');
                      setPage(1);
                      setRosterPersonPage(1);
                    }}
                    aria-label="ล้างคำค้นหาตารางเวร"
                    title="ล้างคำค้นหา"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-[var(--iw-text-muted)] hover:text-[var(--iw-text)] hover:bg-[var(--iw-surface-2)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="lg:col-span-3">
                <SearchableComboBox
                  ariaLabel="กรองตามกลุ่มงานหรือแผนก"
                  value={departmentFilter}
                  allowClear={false}
                  onChange={(val) => {
                    setDepartmentFilter(val || 'ALL');
                    setPage(1);
                    setRosterPersonPage(1);
                  }}
                  placeholder={`ทุกกลุ่มงาน / แผนก (${personnel.length.toLocaleString('th-TH')} คน)`}
                  searchPlaceholder="พิมพ์ค้นหากลุ่มงาน..."
                  options={[
                    { value: 'ALL', label: `ทุกกลุ่มงาน / แผนก (${personnel.length.toLocaleString('th-TH')} คน)` },
                    ...departments.map((dept) => ({ value: dept, label: dept })),
                  ]}
                />
              </div>

              <div className="lg:col-span-3">
                <SearchableComboBox
                  ariaLabel="กรองตามแม่แบบกะทำงาน"
                  value={shiftFilter}
                  allowClear={false}
                  onChange={(val) => {
                    setShiftFilter(val || 'ALL');
                    setPage(1);
                    setRosterPersonPage(1);
                  }}
                  placeholder={`ทุกแม่แบบกะทำงาน (${shifts.length.toLocaleString('th-TH')} แม่แบบ)`}
                  searchPlaceholder="พิมพ์ค้นหาชื่อกะ หรือ รหัสกะ..."
                  options={[
                    { value: 'ALL', label: `ทุกแม่แบบกะทำงาน (${shifts.length.toLocaleString('th-TH')} แม่แบบ)` },
                    ...shifts.map((s) => ({
                      value: String(s.id),
                      label: `${formatCleanShiftName(s.shift_name)} · ${s.start_time}–${s.end_time} น.`,
                      badge: s.shift_code,
                      keywords: `${s.shift_name} ${s.shift_code} ${s.start_time} ${s.end_time}`,
                    })),
                  ]}
                />
              </div>

              <div className="lg:col-span-2 flex items-center gap-2">
                <select
                  aria-label="กรองตามสถานะตารางเวร"
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value as 'ACTIVE' | 'CANCELLED' | 'ALL');
                    setPage(1);
                  }}
                  className="ent-input"
                >
                  <option value="ACTIVE">เวรที่ใช้งานปกติ</option>
                  <option value="ALL">ทุกสถานะ</option>
                  <option value="CANCELLED">เฉพาะที่ยกเลิก</option>
                </select>

                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={resetAllFilters}
                    className="ent-btn-secondary h-10 px-3 text-[13px] shrink-0"
                    title="ล้างตัวกรองทั้งหมด"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span className="hidden xl:inline">ล้าง</span>
                  </button>
                )}
              </div>
            </div>

            {/* แถวตัวกรองเพิ่มเติมตามนโยบายเวลาทำงาน กลุ่มงาน และประเภทบุคลากร */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-[var(--iw-border)]">
              <div>
                <select
                  aria-label="กรองตามรูปแบบการทำงาน"
                  value={scheduleModeFilter}
                  onChange={(e) => {
                    setScheduleModeFilter(e.target.value);
                    setPage(1);
                    setRosterPersonPage(1);
                  }}
                  className="ent-input h-9 text-[13px]"
                >
                  <option value="ALL">ทุกรูปแบบการทำงาน (Fixed / ขึ้นเวร)</option>
                  <option value="FIXED">เวลาราชการ/เวลาคงที่ (FIXED)</option>
                  <option value="SHIFT">ผู้ขึ้นเวร (SHIFT)</option>
                  <option value="LEGACY_UNCONFIRMED">รอยืนยันนโยบายเดิม</option>
                  <option value="UNCONFIGURED">ยังไม่ได้ตั้งค่านโยบาย</option>
                </select>
              </div>

              <div>
                <select
                  aria-label="กรองตามกลุ่มงานหลัก"
                  value={workGroupFilter}
                  onChange={(e) => {
                    setWorkGroupFilter(e.target.value);
                    setPage(1);
                    setRosterPersonPage(1);
                  }}
                  className="ent-input h-9 text-[13px]"
                >
                  <option value="ALL">ทุกกลุ่มงาน ({workGroups.length.toLocaleString('th-TH')} กลุ่มงาน)</option>
                  {workGroups.map((wg) => (
                    <option key={wg} value={wg}>
                      {wg}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <select
                  aria-label="กรองตามประเภทบุคลากร"
                  value={personnelTypeFilter}
                  onChange={(e) => {
                    setPersonnelTypeFilter(e.target.value);
                    setPage(1);
                    setRosterPersonPage(1);
                  }}
                  className="ent-input h-9 text-[13px]"
                >
                  <option value="ALL">ทุกประเภทบุคลากร</option>
                  {personnelTypes.map((pt) => (
                    <option key={pt} value={pt}>
                      {pt}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* เครื่องมือจัดเวรอัจฉริยะ (Copy เดือนก่อนหน้า, แพทเทิร์นหมุนเวียน 3 ผลัด, ส่งออก Excel) */}
          <SmartSchedulingTools
            selectedMonth={selectedMonth}
            monthDateFrom={monthBounds.dateFrom}
            monthDateTo={monthBounds.dateTo}
            departments={departments}
            personnel={personnel}
            shifts={shifts}
            canEdit={canEditShifts}
            onScheduleMutated={loadData}
          />

          {/* =================================================================
              มุมมองที่ 1.1: แบบตารางเวรรายเดือน (VIEW A — MONTHLY MATRIX)
             ================================================================= */}
          {rosterViewMode === 'MONTHLY_GRID' && (
            <div className="his-surface overflow-hidden" data-testid="shifts-matrix-view">
              <div className="px-4 sm:px-5 py-3.5 bg-[var(--iw-surface-2)] border-b border-[var(--iw-border)] flex flex-col gap-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h2 className="text-[16px] font-bold text-[var(--iw-text)]">
                      ตารางเวรรายเดือน (Matrix) · {formatThaiMonthTitle(selectedMonth)}
                    </h2>
                    <p className="text-[12.5px] text-[var(--iw-text-muted)]">
                      วางเมาส์บนไอคอนเพื่อดูชื่อกะและเวลาจริง หรือคลิกช่องวันที่เพื่อเปิดรายละเอียดและแก้ไขกะได้ทันที
                    </p>
                  </div>
                  <div className="text-[12px] text-[var(--iw-text-muted)] tabular-nums shrink-0">
                    รวมทั้งหมด <strong className="text-[var(--iw-text)]">{monthlyCalendarModel.summary.totalShiftsCount.toLocaleString('th-TH')}</strong> เวร ·{' '}
                    <strong className="text-[var(--iw-text)]">{monthlyCalendarModel.summary.workingPersonDays.toLocaleString('th-TH')}</strong> คน-วันทำงาน
                  </div>
                </div>

                {/* คำอธิบายสัญลักษณ์ Icon กะทัดรัด (Concise Legend) */}
                <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[12px] text-[var(--iw-text)] pt-1.5 border-t border-[var(--iw-border)]">
                  <span className="inline-flex items-center gap-1">
                    <Sun className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    <span>กะเช้า</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Sunset className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />
                    <span>กะบ่าย</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Moon className="w-3.5 h-3.5 text-[var(--iw-primary-deep)]" />
                    <span>กะดึก</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Sunrise className="w-3.5 h-3.5 text-[var(--iw-primary-deep)]" />
                    <span>เช้า–บ่าย</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <CloudMoon className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                    <span>บ่าย–ดึก</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5 text-teal-700 dark:text-teal-300" />
                    <span>กะอื่น/ทั้งวัน</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <MoonStar className="w-3.5 h-3.5 text-teal-700 dark:text-teal-300" />
                    <span>พิเศษข้ามวัน</span>
                  </span>
                  <span className="text-[var(--iw-border-strong)]" aria-hidden="true">|</span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-md border border-dashed border-[var(--iw-success)]/60 bg-[var(--iw-success-soft)] inline-flex items-center justify-center">
                      <Sun className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                    </span>
                    <span>กะเริ่มต้นอัตโนมัติ</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="relative w-5 h-5 rounded-md border border-[var(--iw-primary)] bg-[var(--iw-primary-soft)] inline-flex items-center justify-center">
                      <Sun className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--iw-primary-deep)] absolute -top-0.5 -right-0.5" />
                    </span>
                    <span>กะที่กำหนดเอง</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="px-1.5 py-0.5 rounded border border-dashed border-[var(--iw-primary)]/60 bg-[var(--iw-primary-soft)] text-[10px] font-semibold text-[var(--iw-primary-deep)]">
                      รอเวร
                    </span>
                    <span>โหมดขึ้นเวร (รอจัด)</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3.5 h-3.5 rounded border border-[var(--iw-cal-weekend-fg)]/35 bg-[var(--iw-cal-weekend-bg)] inline-block shrink-0" aria-hidden="true" />
                    <span>เสาร์–อาทิตย์</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3.5 h-3.5 rounded border border-[var(--iw-cal-holiday-fg)]/45 bg-[var(--iw-cal-holiday-header-bg)] inline-block shrink-0" aria-hidden="true" />
                    <span>วันหยุดโรงพยาบาล/ราชการ</span>
                  </span>
                </div>
              </div>

              <div ref={rosterScrollContainerRef} className="overflow-x-auto max-h-[680px]">
                <table className="w-full border-collapse text-left text-[13px]">
                  <thead className="sticky top-0 z-20">
                    <tr className="border-b border-[var(--iw-border)] bg-[var(--iw-surface-2)] text-[var(--iw-text)]">
                      <th className="sticky left-0 z-30 bg-[var(--iw-surface-2)] py-2.5 px-3.5 font-semibold min-w-[260px] max-w-[340px] border-r border-[var(--iw-border)]">
                        บุคลากร ({filteredPersonnelForRoster.length.toLocaleString('th-TH')} คน)
                      </th>
                      <th className="py-2.5 px-2.5 font-semibold text-center min-w-[108px] w-[112px] border-r border-[var(--iw-border)] bg-[var(--iw-surface-2)] text-[12px]">
                        ประเภท
                      </th>
                      <th className="py-2.5 px-2 font-semibold text-center min-w-[88px] w-[92px] border-r border-[var(--iw-border)] bg-[var(--iw-surface-2)] text-[12px]">
                        วันทำงาน
                      </th>
                      {visibleMonthDates.map((d) => {
                        const isToday = d.dateStr === initialBkk.todayYmd;
                        const isDayClosed = closedPeriodYmSet.has(d.dateStr.slice(0, 7));
                        const holidayInfo = calendarHolidayByDateMap.get(d.dateStr) || null;
                        const isHoliday = Boolean(holidayInfo);

                        const headerBgTextClass = isHoliday
                          ? 'bg-[var(--iw-cal-holiday-header-bg)] text-[var(--iw-cal-holiday-fg)]'
                          : d.isWeekend
                            ? 'bg-[var(--iw-cal-weekend-header-bg)] text-[var(--iw-cal-weekend-fg)]'
                            : isToday
                              ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
                              : 'bg-[var(--iw-surface-2)] text-[var(--iw-text)]';

                        const weekdayLabelClass = isHoliday
                          ? 'text-[var(--iw-cal-holiday-fg)]'
                          : d.isWeekend
                            ? 'text-[var(--iw-cal-weekend-fg)]'
                            : isToday
                              ? 'text-[var(--iw-primary-deep)]'
                              : 'text-[var(--iw-text-muted)]';

                        const tooltipParts: string[] = [];
                        if (holidayInfo) tooltipParts.push(holidayInfo.tooltipText);
                        if (isToday) tooltipParts.push('วันนี้');
                        if (isDayClosed) {
                          tooltipParts.push(
                            `งวดเดือน ${d.dateStr.slice(0, 7)} ปิดรอบบัญชีเวลาแล้ว (อ่านอย่างเดียว)`
                          );
                        }
                        const headerTooltip = tooltipParts.length > 0 ? tooltipParts.join(' · ') : undefined;

                        return (
                          <th
                            key={d.dateStr}
                            title={headerTooltip}
                            className={`py-2 px-0.5 text-center min-w-[38px] w-[40px] sm:min-w-[42px] sm:w-[42px] border-r border-[var(--iw-border)] font-mono tabular-nums ${headerBgTextClass} ${
                              isToday ? 'ring-2 ring-inset ring-[var(--iw-primary)]' : ''
                            }`}
                          >
                            <div
                              className={`text-[10px] font-sans font-medium leading-tight flex items-center justify-center gap-0.5 ${weekdayLabelClass}`}
                            >
                              <span>{d.weekdayShort}</span>
                              {isDayClosed && (
                                <Lock className="w-2.5 h-2.5 text-[var(--iw-warning-fg)]" aria-label="ปิดงวดแล้ว" />
                              )}
                            </div>
                            <div className="text-[12.5px] font-bold leading-tight mt-0.5">
                              {d.dayNum}
                            </div>
                            {isHoliday && (
                              <div
                                className="text-[9.5px] font-sans font-semibold leading-none mt-0.5 truncate max-w-[38px] mx-auto"
                                aria-label="วันหยุด"
                              >
                                หยุด
                              </div>
                            )}
                          </th>
                        );
                      })}
                      <th className="py-2.5 px-2.5 font-semibold text-center min-w-[96px] w-[104px] bg-[var(--iw-surface-2)] text-[12px]">
                        การดำเนินการ
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--iw-border)]">
                    {loading ? (
                      <tr>
                        <td
                          colSpan={visibleMonthDates.length + 4}
                          className="py-12 text-center text-[14px] text-[var(--iw-text-muted)]"
                        >
                          กำลังโหลดตารางเวรรายเดือน...
                        </td>
                      </tr>
                    ) : pagedPersonnelForRoster.length === 0 ? (
                      <TableEmptyState
                        colSpan={visibleMonthDates.length + 4}
                        title="ไม่พบบุคลากรตามเงื่อนไขที่ค้นหา"
                        description="ลองเปลี่ยนคำค้นหาหรือเลือกทุกกลุ่มงานเพื่อแสดงตารางเวรทั้งหมด"
                      />
                    ) : (
                      pagedPersonnelForRoster.map((person) => {
                        const pid = String(person.person_id).trim();
                        const personMode = getPersonScheduleMode(person);
                        const personModeBadge =
                          personMode === 'FIXED'
                            ? { text: 'เวลาคงที่', cls: 'bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)] border-[var(--iw-success)]/35' }
                            : personMode === 'SHIFT'
                              ? { text: 'ขึ้นเวร', cls: 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] border-[var(--iw-border-strong)]' }
                              : { text: 'รอนโยบาย', cls: 'bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)] border-[var(--iw-warning)]/40' };

                        let personTotalShifts = 0;
                        let personWorkingDays = 0;
                        for (const d of visibleMonthDates) {
                          const eff = getEffectiveCellState(person, d.dateStr);
                          if (eff.mode === 'CUSTOM_ASSIGNED') {
                            personTotalShifts += eff.activeItems.length;
                            if (eff.activeItems.length > 0) personWorkingDays += 1;
                          } else if (eff.mode === 'DEFAULT_FROM_TYPE' || eff.mode === 'RESTORED_DEFAULT') {
                            personTotalShifts += 1;
                            personWorkingDays += 1;
                          }
                        }

                        const rowActionDate = initialBkk.todayYmd.startsWith(selectedMonth)
                          ? initialBkk.todayYmd
                          : monthBounds.dateFrom;

                        return (
                          <tr
                            key={pid}
                            className="hover:bg-[var(--iw-surface-hover)] transition-colors group"
                          >
                            {/* คอลัมน์รายชื่อบุคลากรทางซ้าย (Sticky Left: 260-340px + Initial Avatar + ชื่อไม่ถูกตัด) */}
                            <td className="sticky left-0 z-10 bg-[var(--iw-surface)] group-hover:bg-[var(--iw-surface-hover)] py-2 px-3 border-r border-[var(--iw-border)] align-middle min-w-[260px] max-w-[340px]">
                              <div className="flex items-start gap-2.5">
                                <div
                                  className="w-8 h-8 rounded-lg bg-[var(--iw-primary-soft)] border border-[var(--iw-border-strong)] text-[var(--iw-primary-deep)] font-bold text-[12px] flex items-center justify-center shrink-0 mt-0.5"
                                  aria-hidden="true"
                                >
                                  {getPersonInitials(person.full_name)}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <div className="font-bold text-[13px] text-[var(--iw-text)] leading-snug break-words">
                                    {person.full_name}
                                  </div>
                                  <div className="text-[11.5px] text-[var(--iw-text-muted)] mt-0.5 flex flex-wrap items-center gap-x-1">
                                    <span className="font-mono">{pid}</span>
                                    <span aria-hidden="true">·</span>
                                    <span className="truncate max-w-[180px]" title={person.department_name || ''}>
                                      {person.department_name || '-'}
                                    </span>
                                  </div>
                                </div>
                              </div>
                            </td>

                            {/* คอลัมน์ประเภท */}
                            <td className="py-2 px-2 text-center border-r border-[var(--iw-border)] align-middle bg-[var(--iw-surface)] group-hover:bg-[var(--iw-surface-hover)]">
                              <span
                                className={`inline-block px-2 py-0.5 rounded border text-[10.5px] font-semibold whitespace-nowrap ${personModeBadge.cls}`}
                              >
                                {personModeBadge.text}
                              </span>
                              {person.personnel_type_name && (
                                <div
                                  className="text-[10.5px] text-[var(--iw-text-muted)] font-medium mt-0.5 truncate max-w-[100px] mx-auto"
                                  title={person.personnel_type_name}
                                >
                                  {person.personnel_type_name}
                                </div>
                              )}
                            </td>

                            {/* คอลัมน์วันทำงานและจำนวนเวร (แยกหน่วยชัดเจน) */}
                            <td className="py-2 px-1.5 text-center border-r border-[var(--iw-border)] align-middle bg-[var(--iw-surface-2)]">
                              <div className="font-mono tabular-nums font-bold text-[var(--iw-primary-deep)] text-[12.5px] leading-tight">
                                {personWorkingDays.toLocaleString('th-TH')} วัน
                              </div>
                              <div className="font-mono tabular-nums text-[10.5px] text-[var(--iw-text-muted)] leading-tight mt-0.5">
                                {personTotalShifts.toLocaleString('th-TH')} เวร
                              </div>
                            </td>

                            {/* ช่องวันที่แต่ละวันในเดือน (Compact Icon Mode) */}
                            {visibleMonthDates.map((d) => {
                              const cellEff = getEffectiveCellState(person, d.dateStr);
                              const vm = buildCompactMonthlyCellViewModel(
                                cellEff,
                                formatThaiDate(d.dateStr),
                                2
                              );
                              const isToday = d.dateStr === initialBkk.todayYmd;
                              const holidayInfo = calendarHolidayByDateMap.get(d.dateStr) || null;
                              const isHoliday = Boolean(holidayInfo);
                              const isSelectedCell =
                                Boolean(quickCellTarget) &&
                                String(quickCellTarget?.person?.person_id ?? '').trim() === pid &&
                                quickCellTarget?.workDate === d.dateStr;

                              const tdColumnBgClass = isHoliday
                                ? 'bg-[var(--iw-cal-holiday-bg)] group-hover:bg-[var(--iw-cal-holiday-hover-bg)]'
                                : d.isWeekend
                                  ? 'bg-[var(--iw-cal-weekend-bg)] group-hover:bg-[var(--iw-cal-weekend-hover-bg)]'
                                  : isToday
                                    ? 'bg-[var(--iw-primary-soft)]/45 group-hover:bg-[var(--iw-primary-soft)]/70'
                                    : '';

                              const tdFocusRingClass = isSelectedCell
                                ? 'ring-2 ring-inset ring-[var(--iw-primary)]'
                                : isToday && (isHoliday || d.isWeekend)
                                  ? 'shadow-[inset_1.5px_0_0_0_var(--iw-primary),inset_-1.5px_0_0_0_var(--iw-primary)]'
                                  : '';

                              const cellTooltip =
                                holidayInfo && !holidayInfo.names.some((n) => vm.tooltipText.includes(n))
                                  ? `${vm.tooltipText}\n${holidayInfo.tooltipText}`
                                  : vm.tooltipText;

                              const emptyDashTextClass = isHoliday
                                ? 'text-[var(--iw-cal-holiday-fg)]'
                                : d.isWeekend
                                  ? 'text-[var(--iw-cal-weekend-fg)]'
                                  : 'text-[var(--iw-text-muted)]';

                              return (
                                <td
                                  key={d.dateStr}
                                  className={`p-1 border-r border-[var(--iw-border)] align-middle text-center transition-colors ${tdColumnBgClass} ${tdFocusRingClass}`}
                                >
                                  {vm.kind === 'EMPTY_DASH' ? (
                                    <button
                                      type="button"
                                      onClick={() => openQuickCellModal(person, d.dateStr)}
                                      title={cellTooltip}
                                      aria-label={vm.ariaLabel}
                                      className={`w-full h-9 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                                        vm.statusTag === 'WAITING_SCHEDULE'
                                          ? 'border border-dashed border-[var(--iw-primary)]/60 bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] hover:bg-[var(--iw-surface-hover)]'
                                          : vm.statusTag === 'PUBLIC_HOLIDAY'
                                            ? 'border border-[var(--iw-success)]/45 bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)] hover:opacity-90'
                                            : vm.statusTag === 'WAITING_POLICY' || vm.statusTag === 'UNCONFIGURED'
                                              ? 'border border-dashed border-[var(--iw-warning)]/60 bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)] hover:opacity-90'
                                              : vm.isClearedByStaff
                                                ? 'border border-dashed border-[var(--iw-warning)]/60 bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)] hover:opacity-90'
                                                : `border border-transparent ${emptyDashTextClass} hover:border-[var(--iw-primary)]/60 hover:bg-[var(--iw-primary-soft)] hover:text-[var(--iw-primary-deep)]`
                                      }`}
                                    >
                                      {vm.statusTag === 'WAITING_SCHEDULE' ? (
                                        <span className="text-[10px] font-semibold leading-none tracking-tight">
                                          รอเวร
                                        </span>
                                      ) : vm.statusTag === 'PUBLIC_HOLIDAY' ? (
                                        <span className="text-[10.5px] font-semibold leading-none">
                                          หยุด
                                        </span>
                                      ) : vm.statusTag === 'WAITING_POLICY' || vm.statusTag === 'UNCONFIGURED' ? (
                                        <span className="font-mono text-[12px] font-bold leading-none">
                                          ?
                                        </span>
                                      ) : (
                                        <span className="font-mono text-[14px] font-semibold leading-none">
                                          —
                                        </span>
                                      )}
                                    </button>
                                  ) : vm.kind === 'DEFAULT' ? (
                                    <button
                                      type="button"
                                      onClick={() => openQuickCellModal(person, d.dateStr)}
                                      title={cellTooltip}
                                      aria-label={vm.ariaLabel}
                                      className="w-full h-9 rounded-lg border border-dashed border-[var(--iw-success)]/60 bg-[var(--iw-success-soft)] hover:opacity-90 flex items-center justify-center transition-colors cursor-pointer"
                                    >
                                      {renderShiftIcon(vm.visibleIcons[0].iconKind, 'w-4 h-4')}
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => openQuickCellModal(person, d.dateStr)}
                                      title={cellTooltip}
                                      aria-label={vm.ariaLabel}
                                      className="relative w-full h-9 rounded-lg border border-[var(--iw-primary)] bg-[var(--iw-primary-soft)] hover:opacity-90 flex items-center justify-center gap-0.5 px-0.5 transition-colors cursor-pointer"
                                    >
                                      <span
                                        className="w-1.5 h-1.5 rounded-full bg-[var(--iw-primary-deep)] absolute top-1 right-1"
                                        aria-hidden="true"
                                      />
                                      <div className="flex items-center justify-center gap-0.5">
                                        {vm.visibleIcons.map((iconItem) => (
                                          <span key={iconItem.id} className="inline-flex">
                                            {renderShiftIcon(
                                              iconItem.iconKind,
                                              vm.visibleIcons.length > 1 || vm.overflowCount > 0
                                                ? 'w-3.5 h-3.5'
                                                : 'w-4 h-4'
                                            )}
                                          </span>
                                        ))}
                                      </div>
                                      {vm.overflowCount > 0 && (
                                        <span className="text-[9.5px] font-mono font-bold text-[var(--iw-primary-deep)] leading-none">
                                          +{vm.overflowCount}
                                        </span>
                                      )}
                                    </button>
                                  )}
                                </td>
                              );
                            })}

                            {/* คอลัมน์การดำเนินการ */}
                            <td className="py-2 px-2 text-center align-middle whitespace-nowrap bg-[var(--iw-surface)] group-hover:bg-[var(--iw-surface-hover)]">
                              <button
                                type="button"
                                data-testid={`matrix-row-action-${pid}`}
                                onClick={() => {
                                  if (canEditShifts) {
                                    openAssignWorkspace({
                                      method: 'SINGLE_PERSON',
                                      personId: pid,
                                      workDate: rowActionDate,
                                    });
                                  } else {
                                    openQuickCellModal(person, rowActionDate);
                                  }
                                }}
                                title={canEditShifts ? `จัดตารางเวรของ ${person.full_name}` : `ดูรายละเอียดเวรของ ${person.full_name}`}
                                className="ent-btn-soft h-8 px-2.5 text-[11.5px] font-semibold inline-flex items-center gap-1"
                              >
                                {canEditShifts ? (
                                  <Edit3 className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                                ) : (
                                  <Eye className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                                )}
                                <span>{canEditShifts ? 'จัดเวร' : 'ดูเวร'}</span>
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              <TablePaginationBar
                totalItems={filteredPersonnelForRoster.length}
                currentPage={rosterPersonPage}
                pageSize={rosterPersonPageSize}
                onPageChange={setRosterPersonPage}
                onPageSizeChange={(next) => {
                  setRosterPersonPageSize(next);
                  setRosterPersonPage(1);
                }}
              />
            </div>
          )}

          {/* =================================================================
              มุมมองที่ 1.1B: แบบปฏิทินรายเดือนสมัยใหม่ (VIEW B — MODERN CALENDAR)
             ================================================================= */}
          {rosterViewMode === 'MONTHLY_CALENDAR' && (
            <div
              className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start"
              data-testid="shifts-calendar-view"
            >
              {/* คอลัมน์ซ้าย: ตารางปฏิทิน 7 วัน (Compact & Scannable) */}
              <div className="xl:col-span-9 his-surface overflow-hidden">
                <div className="px-4 py-3 bg-[var(--iw-surface-2)] border-b border-[var(--iw-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <h2 className="text-[15.5px] font-bold text-[var(--iw-text)] truncate">
                      ปฏิทินตารางเวร · {formatThaiMonthTitle(selectedMonth)}
                    </h2>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11.5px] text-[var(--iw-text-secondary)]">
                    <span className="inline-flex items-center gap-1">
                      <Sun className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                      <span>เช้า</span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Sunset className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" aria-hidden="true" />
                      <span>บ่าย</span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Moon className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                      <span>ดึก</span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" aria-hidden="true" />
                      <span>อื่นๆ</span>
                    </span>
                    <span className="text-[var(--iw-border-strong)]" aria-hidden="true">|</span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2.5 h-2.5 rounded-xs bg-[var(--iw-cal-holiday-bg)] border border-[var(--iw-cal-holiday-fg)]/45" aria-hidden="true" />
                      <span>วันหยุด</span>
                    </span>
                  </div>
                </div>

                {loading ? (
                  <div className="py-12 text-center text-[13.5px] text-[var(--iw-text-muted)]">
                    กำลังโหลดข้อมูลปฏิทินตารางเวร...
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <div className="min-w-[660px]">
                      {/* หัวตารางวันอาทิตย์ - เสาร์ */}
                      <div className="grid grid-cols-7 border-b border-[var(--iw-border)] bg-[var(--iw-surface-2)]">
                        {THAI_SHORT_WEEKDAYS.map((wdLabel, idx) => {
                          const isWknd = idx === 0 || idx === 6;
                          return (
                            <div
                              key={wdLabel}
                              className={`py-2 px-2 text-center text-[12px] font-bold border-r last:border-r-0 border-[var(--iw-border)] ${
                                isWknd
                                  ? 'text-[var(--iw-cal-weekend-fg)] bg-[var(--iw-cal-weekend-header-bg)]'
                                  : 'text-[var(--iw-text-secondary)]'
                              }`}
                            >
                              {wdLabel}
                            </div>
                          );
                        })}
                      </div>

                      {/* ตารางวันรายสัปดาห์ */}
                      <div className="divide-y divide-[var(--iw-border)]">
                        {monthlyCalendarModel.weeks.map((weekRow, wIdx) => (
                          <div key={`cal-wk-${wIdx}`} className="grid grid-cols-7 divide-x divide-[var(--iw-border)]">
                            {weekRow.map((dayCell, cIdx) => {
                              if (!dayCell) {
                                return (
                                  <div
                                    key={`cal-empty-${wIdx}-${cIdx}`}
                                    className="min-h-[86px] bg-[var(--iw-surface-2)]/50"
                                    aria-hidden="true"
                                  />
                                );
                              }

                              const hasHoliday = dayCell.holidayNames.length > 0;
                              const isSelectedDay = focusedCalendarDayDate === dayCell.dateStr;
                              const cellBgClass = isSelectedDay
                                ? hasHoliday || dayCell.isWeekend
                                  ? 'bg-[var(--iw-cal-holiday-hover-bg)]/85'
                                  : 'bg-[var(--iw-primary-soft)]/45 hover:bg-[var(--iw-primary-soft)]/65'
                                : hasHoliday
                                  ? 'bg-[var(--iw-cal-holiday-bg)] hover:bg-[var(--iw-cal-holiday-hover-bg)]'
                                  : dayCell.isWeekend
                                    ? 'bg-[var(--iw-cal-weekend-bg)] hover:bg-[var(--iw-cal-weekend-hover-bg)]'
                                    : 'bg-[var(--iw-surface)] hover:bg-[var(--iw-surface-hover)]';

                              const dayFocusRing = isSelectedDay
                                ? 'ring-2 ring-inset ring-[var(--iw-primary)]'
                                : dayCell.isToday
                                  ? 'ring-1 ring-inset ring-[var(--iw-primary)]/50'
                                  : '';

                              return (
                                <button
                                  key={dayCell.dateStr}
                                  type="button"
                                  data-testid={`calendar-day-cell-${dayCell.dateStr}`}
                                  data-is-today={dayCell.isToday ? 'true' : 'false'}
                                  data-is-selected={isSelectedDay ? 'true' : 'false'}
                                  onClick={() => {
                                    setFocusedCalendarDayDate(dayCell.dateStr);
                                    setSelectedCalendarDayDate(dayCell.dateStr);
                                    setCalendarModalSearch('');
                                    setCalendarModalFilter('ALL');
                                  }}
                                  title={
                                    dayCell.holidayTooltip
                                      ? `${formatThaiDate(dayCell.dateStr)} · ${dayCell.holidayTooltip}`
                                      : `${formatThaiDate(dayCell.dateStr)} · คลิกเพื่อดูรายชื่อผู้ปฏิบัติงาน`
                                  }
                                  className={`min-h-[86px] p-1.5 sm:p-2 text-left flex flex-col justify-between gap-1 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--iw-primary)] ${cellBgClass} ${dayFocusRing}`}
                                >
                                  {/* Row 1: Day Number + Today Indicator | Closed Lock + Single Headcount */}
                                  <div className="flex items-center justify-between gap-1 w-full">
                                    <div className="flex items-center gap-1 min-w-0">
                                      <span
                                        className={`font-mono text-[12.5px] font-bold tabular-nums leading-none min-w-[22px] h-[22px] px-1 inline-flex items-center justify-center rounded-md ${
                                          dayCell.isToday
                                            ? 'bg-[var(--iw-primary)] text-white'
                                            : isSelectedDay
                                              ? 'bg-[var(--iw-primary-deep)] text-white'
                                              : hasHoliday
                                                ? 'text-[var(--iw-cal-holiday-fg)]'
                                                : dayCell.isWeekend
                                                  ? 'text-[var(--iw-cal-weekend-fg)]'
                                                  : 'text-[var(--iw-text)]'
                                        }`}
                                      >
                                        {dayCell.dayNum}
                                      </span>
                                      {dayCell.isToday && (
                                        <span className="text-[10px] font-bold text-[var(--iw-primary-deep)] leading-none whitespace-nowrap">
                                          วันนี้
                                        </span>
                                      )}
                                      {!dayCell.isToday && isSelectedDay && (
                                        <span className="text-[10px] font-bold text-[var(--iw-primary-deep)] leading-none whitespace-nowrap">
                                          เลือก
                                        </span>
                                      )}
                                    </div>

                                    <div className="flex items-center gap-1 shrink-0">
                                      {dayCell.isClosedPeriod && (
                                        <Lock
                                          className="w-3 h-3 text-[var(--iw-warning-fg)] shrink-0"
                                          aria-label="ปิดงวดแล้ว"
                                        />
                                      )}
                                      {dayCell.counts.workingPersonnelCount > 0 && (
                                        <span
                                          className={`inline-flex items-center gap-0.5 text-[10.5px] font-semibold font-mono tabular-nums whitespace-nowrap ${
                                            hasHoliday || dayCell.isWeekend
                                              ? 'text-[var(--iw-cal-holiday-fg)]'
                                              : 'text-[var(--iw-text-secondary)]'
                                          }`}
                                          title={`ผู้ปฏิบัติงาน ${dayCell.counts.workingPersonnelCount.toLocaleString('th-TH')} คน`}
                                        >
                                          <Users className="w-3 h-3 opacity-80 shrink-0" aria-hidden="true" />
                                          <span>{dayCell.counts.workingPersonnelCount.toLocaleString('th-TH')}</span>
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  {/* Row 2: Official Holiday Name (from real holiday calendar) */}
                                  {hasHoliday && (
                                    <div className="flex items-center gap-1 text-[10.5px] font-semibold text-[var(--iw-cal-holiday-fg)] leading-tight min-w-0">
                                      <CalendarDays className="w-3 h-3 shrink-0" aria-hidden="true" />
                                      <span className="truncate">{dayCell.holidayNames[0]}</span>
                                    </div>
                                  )}

                                  {/* Row 3: Distinct Color-Coded Shift Category Chips */}
                                  <div className="mt-auto w-full">
                                    {dayCell.counts.totalShifts > 0 ? (
                                      <div className="grid grid-cols-2 gap-1 text-[10.5px]">
                                        {dayCell.counts.morning > 0 && (
                                          <span className="inline-flex items-center justify-between gap-1 px-1.5 py-0.5 rounded bg-amber-500/12 border border-amber-500/25 text-amber-900 dark:text-amber-200 font-semibold tabular-nums min-w-0">
                                            <span className="inline-flex items-center gap-0.5 truncate">
                                              <Sun className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
                                              <span>เช้า</span>
                                            </span>
                                            <span className="font-mono">{dayCell.counts.morning}</span>
                                          </span>
                                        )}
                                        {dayCell.counts.afternoon > 0 && (
                                          <span className="inline-flex items-center justify-between gap-1 px-1.5 py-0.5 rounded bg-orange-500/12 border border-orange-500/25 text-orange-900 dark:text-orange-200 font-semibold tabular-nums min-w-0">
                                            <span className="inline-flex items-center gap-0.5 truncate">
                                              <Sunset className="w-3 h-3 text-orange-600 dark:text-orange-400 shrink-0" aria-hidden="true" />
                                              <span>บ่าย</span>
                                            </span>
                                            <span className="font-mono">{dayCell.counts.afternoon}</span>
                                          </span>
                                        )}
                                        {dayCell.counts.night > 0 && (
                                          <span className="inline-flex items-center justify-between gap-1 px-1.5 py-0.5 rounded bg-[var(--iw-primary-soft)] border border-[var(--iw-primary)]/25 text-[var(--iw-primary-deep)] font-semibold tabular-nums min-w-0">
                                            <span className="inline-flex items-center gap-0.5 truncate">
                                              <Moon className="w-3 h-3 text-[var(--iw-primary)] shrink-0" aria-hidden="true" />
                                              <span>ดึก</span>
                                            </span>
                                            <span className="font-mono">{dayCell.counts.night}</span>
                                          </span>
                                        )}
                                        {dayCell.counts.other > 0 && (
                                          <span className="inline-flex items-center justify-between gap-1 px-1.5 py-0.5 rounded bg-teal-500/12 border border-teal-500/25 text-teal-900 dark:text-teal-200 font-semibold tabular-nums min-w-0">
                                            <span className="inline-flex items-center gap-0.5 truncate">
                                              <Clock className="w-3 h-3 text-teal-700 dark:text-teal-300 shrink-0" aria-hidden="true" />
                                              <span>อื่นๆ</span>
                                            </span>
                                            <span className="font-mono">{dayCell.counts.other}</span>
                                          </span>
                                        )}
                                      </div>
                                    ) : (
                                      <div className="text-[10.5px] text-[var(--iw-text-muted)] truncate">
                                        {hasHoliday
                                          ? 'วันหยุด'
                                          : dayCell.counts.waitingCount > 0
                                            ? `รอจัด ${dayCell.counts.waitingCount} คน`
                                            : '—'}
                                      </div>
                                    )}
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* คอลัมน์ขวา: แผงสรุปเดือน (Single-Elevation Flattened Summary) */}
              <aside className="xl:col-span-3">
                <div className="his-surface overflow-hidden divide-y divide-[var(--iw-border)]">
                  <div className="px-4 py-3 bg-[var(--iw-surface-2)]">
                    <h3 className="text-[14.5px] font-bold text-[var(--iw-text)]">
                      สรุปตารางเวรประจำเดือน
                    </h3>
                    <p className="text-[12px] text-[var(--iw-text-muted)] mt-0.5">
                      {formatThaiMonthTitle(selectedMonth)}
                    </p>
                  </div>

                  <div className="px-4 py-2.5 divide-y divide-[var(--iw-border)] text-[13px]">
                    <div className="py-2 flex items-center justify-between gap-2">
                      <span className="text-[var(--iw-text-secondary)]">จำนวนบุคลากร</span>
                      <span className="font-mono font-bold text-[var(--iw-text)] tabular-nums">
                        {monthlyCalendarModel.summary.personnelCount.toLocaleString('th-TH')} คน
                      </span>
                    </div>
                    <div className="py-2 flex items-center justify-between gap-2">
                      <span className="text-[var(--iw-primary-deep)] font-medium">จำนวนเวรรวม</span>
                      <span className="font-mono font-bold text-[var(--iw-primary-deep)] tabular-nums">
                        {monthlyCalendarModel.summary.totalShiftsCount.toLocaleString('th-TH')} เวร
                      </span>
                    </div>
                    <div className="py-2 flex items-center justify-between gap-2">
                      <span className="text-[var(--iw-success-fg)] font-medium">วันทำงานรวม</span>
                      <span className="font-mono font-bold text-[var(--iw-success-fg)] tabular-nums">
                        {monthlyCalendarModel.summary.workingPersonDays.toLocaleString('th-TH')} คน-วัน
                      </span>
                    </div>
                    <div className="py-2 flex items-center justify-between gap-2">
                      <span className="text-[var(--iw-text-secondary)]">วันหยุด / ไม่มีเวร</span>
                      <span className="font-mono font-bold text-[var(--iw-text)] tabular-nums">
                        {monthlyCalendarModel.summary.offPersonDays.toLocaleString('th-TH')} คน-วัน
                      </span>
                    </div>
                    {monthlyCalendarModel.summary.waitingPersonDays > 0 && (
                      <div className="py-2 flex items-center justify-between gap-2">
                        <span className="text-[var(--iw-warning-fg)] font-medium">รอจัดเวร / นโยบาย</span>
                        <span className="font-mono font-bold text-[var(--iw-warning-fg)] tabular-nums">
                          {monthlyCalendarModel.summary.waitingPersonDays.toLocaleString('th-TH')} คน-วัน
                        </span>
                      </div>
                    )}
                  </div>

                  {/* แยกจำนวนเวรตามประเภทกะจริง */}
                  <div className="p-4 space-y-2">
                    <div className="text-[12px] font-bold text-[var(--iw-text-secondary)]">
                      จำแนกตามช่วงกะ (เวร)
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 text-[12px]">
                      <div className="px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-between">
                        <span className="inline-flex items-center gap-1 text-amber-900 dark:text-amber-200 font-medium">
                          <Sun className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                          <span>เช้า</span>
                        </span>
                        <strong className="font-mono tabular-nums text-amber-950 dark:text-amber-100">
                          {monthlyCalendarModel.summary.categoryTotals.morning.toLocaleString('th-TH')}
                        </strong>
                      </div>
                      <div className="px-2.5 py-1.5 rounded-lg bg-orange-500/10 border border-orange-500/20 flex items-center justify-between">
                        <span className="inline-flex items-center gap-1 text-orange-900 dark:text-orange-200 font-medium">
                          <Sunset className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />
                          <span>บ่าย</span>
                        </span>
                        <strong className="font-mono tabular-nums text-orange-950 dark:text-orange-100">
                          {monthlyCalendarModel.summary.categoryTotals.afternoon.toLocaleString('th-TH')}
                        </strong>
                      </div>
                      <div className="px-2.5 py-1.5 rounded-lg bg-[var(--iw-primary-soft)] border border-[var(--iw-primary)]/20 flex items-center justify-between">
                        <span className="inline-flex items-center gap-1 text-[var(--iw-primary-deep)] font-medium">
                          <Moon className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                          <span>ดึก</span>
                        </span>
                        <strong className="font-mono tabular-nums text-[var(--iw-primary-deep)]">
                          {monthlyCalendarModel.summary.categoryTotals.night.toLocaleString('th-TH')}
                        </strong>
                      </div>
                      <div className="px-2.5 py-1.5 rounded-lg bg-teal-500/10 border border-teal-500/20 flex items-center justify-between">
                        <span className="inline-flex items-center gap-1 text-teal-900 dark:text-teal-200 font-medium">
                          <Clock className="w-3.5 h-3.5 text-teal-700 dark:text-teal-300" />
                          <span>อื่นๆ</span>
                        </span>
                        <strong className="font-mono tabular-nums text-teal-950 dark:text-teal-100">
                          {monthlyCalendarModel.summary.categoryTotals.other.toLocaleString('th-TH')}
                        </strong>
                      </div>
                    </div>
                  </div>

                  {/* วันหยุดโรงพยาบาล/ราชการในเดือน */}
                  <div className="p-4 space-y-2">
                    <div className="text-[12px] font-bold text-[var(--iw-text-secondary)] flex items-center justify-between">
                      <span>วันหยุดในเดือนนี้</span>
                      <span className="font-mono text-[11.5px] font-bold text-[var(--iw-cal-holiday-fg)]">
                        {selectedMonthHolidayList.length.toLocaleString('th-TH')} วัน
                      </span>
                    </div>
                    {selectedMonthHolidayList.length === 0 ? (
                      <div className="text-[12px] text-[var(--iw-text-muted)]">
                        ไม่มีวันหยุดราชการหรือโรงพยาบาลในเดือนนี้
                      </div>
                    ) : (
                      <ul className="space-y-1.5 max-h-44 overflow-y-auto pr-1 text-[12px]">
                        {selectedMonthHolidayList.map((h) => (
                          <li key={h.dateStr}>
                            <button
                              type="button"
                              onClick={() => {
                                setFocusedCalendarDayDate(h.dateStr);
                                setSelectedCalendarDayDate(h.dateStr);
                                setCalendarModalSearch('');
                                setCalendarModalFilter('ALL');
                              }}
                              className="w-full text-left px-2.5 py-1.5 rounded-lg bg-[var(--iw-cal-holiday-bg)] border border-[var(--iw-cal-holiday-fg)]/25 hover:bg-[var(--iw-cal-holiday-hover-bg)] flex items-center justify-between gap-2 cursor-pointer transition-colors"
                            >
                              <span className="font-medium text-[var(--iw-cal-holiday-fg)] truncate">
                                {h.names.join(' · ')}
                              </span>
                              <span className="font-mono text-[11px] font-bold text-[var(--iw-cal-holiday-fg)] shrink-0">
                                วันที่ {h.dayNum}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </aside>
            </div>
          )}

          {/* =================================================================
              มุมมองที่ 1.2: ตารางเวรรายสัปดาห์ (WEEKLY ROSTER GRID)
             ================================================================= */}
          {rosterViewMode === 'WEEKLY_GRID' && (
            <div className="his-surface overflow-hidden">
              <div className="px-4 sm:px-5 py-3.5 bg-[var(--iw-surface-2)] border-b border-[var(--iw-border)] flex flex-col gap-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h2 className="text-[16px] font-bold text-[var(--iw-text)]">
                      ตารางเวรรายสัปดาห์ · {activeWeekObj.label}
                    </h2>
                    <p className="text-[12.5px] text-[var(--iw-text-muted)]">
                      แสดงเวรแบบ Icon กะทัดรัด (แสดงหลาย Icon ในวันที่มีหลายกะ) วางเมาส์เพื่อดูเวลาจริง หรือคลิกช่องเพื่อเปิดดูรายละเอียดและแก้ไข
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={selectedWeekIndex <= 0}
                      onClick={() => setSelectedWeekIndex((w) => Math.max(0, w - 1))}
                      className="ent-btn-secondary h-8 px-3 text-[12.5px]"
                    >
                      <ChevronLeft className="w-4 h-4" />
                      <span>สัปดาห์ก่อน</span>
                    </button>
                    <button
                      type="button"
                      disabled={selectedWeekIndex >= monthBounds.weeks.length - 1}
                      onClick={() =>
                        setSelectedWeekIndex((w) => Math.min(monthBounds.weeks.length - 1, w + 1))
                      }
                      className="ent-btn-secondary h-8 px-3 text-[12.5px]"
                    >
                      <span>สัปดาห์ถัดไป</span>
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* แถบคำอธิบาย Icon เดียวกับตารางรายเดือน */}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-[var(--iw-text)] pt-1 border-t border-[var(--iw-border)]">
                  <span className="inline-flex items-center gap-1">
                    <Sun className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    <span>กะเช้า</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Sunset className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />
                    <span>กะบ่าย</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Moon className="w-3.5 h-3.5 text-[var(--iw-primary-deep)]" />
                    <span>กะดึก</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Sunrise className="w-3.5 h-3.5 text-[var(--iw-primary-deep)]" />
                    <span>เช้า–บ่าย</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <CloudMoon className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                    <span>บ่าย–ดึก</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5 text-teal-700 dark:text-teal-300" />
                    <span>กะอื่น/ทั้งวัน</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <MoonStar className="w-3.5 h-3.5 text-teal-700 dark:text-teal-300" />
                    <span>กะพิเศษข้ามวัน</span>
                  </span>
                  <span className="text-[var(--iw-border-strong)]" aria-hidden="true">|</span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-md border border-dashed border-[var(--iw-success)]/60 bg-[var(--iw-success-soft)] inline-flex items-center justify-center">
                      <Sun className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                    </span>
                    <span>กรอบเส้นประ: กะเริ่มต้นอัตโนมัติ</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="relative w-5 h-5 rounded-md border border-[var(--iw-primary)] bg-[var(--iw-primary-soft)] inline-flex items-center justify-center">
                      <Sun className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--iw-primary-deep)] absolute -top-0.5 -right-0.5" />
                    </span>
                    <span>กรอบทึบ+จุดมุมขวา: กะที่เจ้าหน้าที่กำหนดเอง</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="font-mono font-bold text-[var(--iw-text-muted)] px-1">—</span>
                    <span>ไม่มีเวร / นอกวันทำงาน</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="px-1.5 py-0.5 rounded border border-dashed border-[var(--iw-primary)]/60 bg-[var(--iw-primary-soft)] text-[10px] font-semibold text-[var(--iw-primary-deep)]">
                      รอเวร
                    </span>
                    <span>โหมดขึ้นเวร (รอจัดเวร)</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="px-1.5 py-0.5 rounded border border-[var(--iw-success)]/45 bg-[var(--iw-success-soft)] text-[10px] font-semibold text-[var(--iw-success-fg)]">
                      หยุด
                    </span>
                    <span>วันหยุดโรงพยาบาล/ราชการ</span>
                  </span>
                </div>
              </div>

              <div className="overflow-x-auto max-h-[680px]">
                <table className="w-full border-collapse text-left text-[13px]">
                  <thead className="sticky top-0 z-20">
                    <tr className="border-b border-[var(--iw-border)] bg-[var(--iw-surface-2)] text-[var(--iw-text)]">
                      <th className="sticky left-0 z-30 bg-[var(--iw-surface-2)] py-2.5 px-4 font-semibold min-w-[220px] max-w-[255px] border-r border-[var(--iw-border)]">
                        บุคลากร / กลุ่มงาน ({filteredPersonnelForRoster.length.toLocaleString('th-TH')} คน)
                      </th>
                      {activeWeekObj.dates.map((d) => {
                        const isToday = d.dateStr === initialBkk.todayYmd;
                        const isDayClosed = closedPeriodYmSet.has(d.dateStr.slice(0, 7));
                        return (
                          <th
                            key={d.dateStr}
                            title={
                              isDayClosed
                                ? `งวดเดือน ${d.dateStr.slice(0, 7)} ปิดรอบบัญชีเวลาแล้ว`
                                : undefined
                            }
                            className={`py-2.5 px-2 text-center min-w-[92px] border-r border-[var(--iw-border)] ${
                              isToday
                                ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
                                : d.isWeekend
                                  ? 'bg-[var(--iw-surface-hover)] text-[var(--iw-text)]'
                                  : 'bg-[var(--iw-surface-2)] text-[var(--iw-text)]'
                            }`}
                          >
                            <div className="text-[11.5px] font-semibold inline-flex items-center gap-1">
                              <span>{d.weekdayFull}</span>
                              {isDayClosed && (
                                <Lock className="w-3 h-3 text-[var(--iw-warning-fg)]" aria-label="ปิดงวดแล้ว" />
                              )}
                            </div>
                            <div className="text-[12px] font-mono tabular-nums text-[var(--iw-text-muted)]">
                              {formatThaiDate(d.dateStr)}
                            </div>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--iw-border)]">
                    {loading ? (
                      <tr>
                        <td
                          colSpan={activeWeekObj.dates.length + 1}
                          className="py-12 text-center text-[14px] text-[var(--iw-text-muted)]"
                        >
                          กำลังโหลดตารางเวรรายสัปดาห์...
                        </td>
                      </tr>
                    ) : pagedPersonnelForRoster.length === 0 ? (
                      <TableEmptyState
                        colSpan={activeWeekObj.dates.length + 1}
                        title="ไม่พบบุคลากรตามเงื่อนไขที่ค้นหา"
                        description="ลองเปลี่ยนคำค้นหาหรือเลือกทุกกลุ่มงานเพื่อแสดงตารางเวรรายสัปดาห์"
                      />
                    ) : (
                      pagedPersonnelForRoster.map((person) => {
                        const pid = String(person.person_id).trim();
                        const personMode = getPersonScheduleMode(person);
                        const personModeBadge =
                          personMode === 'FIXED'
                            ? { text: 'เวลาคงที่', cls: 'bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)] border-[var(--iw-success)]/35' }
                            : personMode === 'SHIFT'
                              ? { text: 'ขึ้นเวร', cls: 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] border-[var(--iw-border-strong)]' }
                              : { text: 'รอนโยบาย', cls: 'bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)] border-[var(--iw-warning)]/40' };

                        return (
                          <tr key={pid} className="hover:bg-[var(--iw-surface-hover)] transition-colors group">
                            <td className="sticky left-0 z-10 bg-[var(--iw-surface)] group-hover:bg-[var(--iw-surface-hover)] py-2.5 px-4 border-r border-[var(--iw-border)] align-middle">
                              <div className="flex items-center justify-between gap-1.5 max-w-[235px]">
                                <div className="font-bold text-[13.5px] text-[var(--iw-text)] truncate">
                                  {person.full_name}
                                </div>
                                <span
                                  className={`shrink-0 px-1.5 py-0.5 rounded border text-[10px] font-semibold ${personModeBadge.cls}`}
                                >
                                  {personModeBadge.text}
                                </span>
                              </div>
                              <div className="text-[12px] text-[var(--iw-text-muted)] mt-0.5 truncate max-w-[235px]">
                                <span className="font-mono">{pid}</span> · {person.department_name}
                              </div>
                              {person.personnel_type_name && (
                                <div className="text-[10.5px] text-[var(--iw-primary-deep)] font-medium truncate max-w-[235px]">
                                  {person.personnel_type_name}
                                </div>
                              )}
                            </td>

                            {activeWeekObj.dates.map((d) => {
                              const cellEff = getEffectiveCellState(person, d.dateStr);
                              const vm = buildCompactMonthlyCellViewModel(
                                cellEff,
                                formatThaiDate(d.dateStr),
                                2
                              );
                              const isToday = d.dateStr === initialBkk.todayYmd;
                              return (
                                <td
                                  key={d.dateStr}
                                  className={`p-1.5 border-r border-[var(--iw-border)] align-middle text-center ${
                                    isToday
                                      ? 'bg-[var(--iw-primary-soft)]/45'
                                      : d.isWeekend
                                        ? 'bg-[var(--iw-surface-2)]'
                                        : ''
                                  }`}
                                >
                                  {vm.kind === 'EMPTY_DASH' ? (
                                    <button
                                      type="button"
                                      onClick={() => openQuickCellModal(person, d.dateStr)}
                                      title={vm.tooltipText}
                                      aria-label={vm.ariaLabel}
                                      className={`w-full h-11 rounded-lg flex items-center justify-center transition-colors ${
                                        vm.statusTag === 'WAITING_SCHEDULE'
                                          ? 'border border-dashed border-[var(--iw-primary)]/60 bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] hover:bg-[var(--iw-surface-hover)]'
                                          : vm.statusTag === 'PUBLIC_HOLIDAY'
                                            ? 'border border-[var(--iw-success)]/45 bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)] hover:opacity-90'
                                            : vm.statusTag === 'WAITING_POLICY' || vm.statusTag === 'UNCONFIGURED'
                                              ? 'border border-dashed border-[var(--iw-warning)]/60 bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)] hover:opacity-90'
                                              : vm.isClearedByStaff
                                                ? 'border border-dashed border-[var(--iw-warning)]/60 bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)] hover:opacity-90'
                                                : 'border border-transparent text-[var(--iw-text-muted)] hover:border-[var(--iw-primary)]/60 hover:bg-[var(--iw-primary-soft)] hover:text-[var(--iw-primary-deep)]'
                                      }`}
                                    >
                                      {vm.statusTag === 'WAITING_SCHEDULE' ? (
                                        <span className="text-[11.5px] font-semibold leading-none">
                                          รอจัดเวร
                                        </span>
                                      ) : vm.statusTag === 'PUBLIC_HOLIDAY' ? (
                                        <span className="text-[11.5px] font-semibold leading-none">
                                          วันหยุด
                                        </span>
                                      ) : vm.statusTag === 'WAITING_POLICY' || vm.statusTag === 'UNCONFIGURED' ? (
                                        <span className="text-[11px] font-semibold leading-none">
                                          รอนโยบาย
                                        </span>
                                      ) : (
                                        <span className="font-mono text-[15px] font-semibold leading-none">
                                          —
                                        </span>
                                      )}
                                    </button>
                                  ) : vm.kind === 'DEFAULT' ? (
                                    <button
                                      type="button"
                                      onClick={() => openQuickCellModal(person, d.dateStr)}
                                      title={vm.tooltipText}
                                      aria-label={vm.ariaLabel}
                                      className="w-full h-11 rounded-lg border border-dashed border-[var(--iw-success)]/60 bg-[var(--iw-success-soft)] hover:opacity-90 flex items-center justify-center transition-colors"
                                    >
                                      {renderShiftIcon(vm.visibleIcons[0].iconKind, 'w-4.5 h-4.5')}
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => openQuickCellModal(person, d.dateStr)}
                                      title={vm.tooltipText}
                                      aria-label={vm.ariaLabel}
                                      className="relative w-full h-11 rounded-lg border border-[var(--iw-primary)] bg-[var(--iw-primary-soft)] hover:opacity-90 flex items-center justify-center gap-1 px-1.5 transition-colors"
                                    >
                                      <span
                                        className="w-1.5 h-1.5 rounded-full bg-[var(--iw-primary-deep)] absolute top-1.5 right-1.5"
                                        aria-hidden="true"
                                      />
                                      <div className="flex items-center justify-center gap-1">
                                        {vm.visibleIcons.map((iconItem) => (
                                          <span key={iconItem.id} className="inline-flex">
                                            {renderShiftIcon(
                                              iconItem.iconKind,
                                              vm.visibleIcons.length > 2 ? 'w-4 h-4' : 'w-4.5 h-4.5'
                                            )}
                                          </span>
                                        ))}
                                      </div>
                                      {vm.overflowCount > 0 && (
                                        <span className="text-[11px] font-mono font-bold text-[var(--iw-primary-deep)] leading-none">
                                          +{vm.overflowCount}
                                        </span>
                                      )}
                                    </button>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              <TablePaginationBar
                totalItems={filteredPersonnelForRoster.length}
                currentPage={rosterPersonPage}
                pageSize={rosterPersonPageSize}
                onPageChange={setRosterPersonPage}
                onPageSizeChange={(next) => {
                  setRosterPersonPageSize(next);
                  setRosterPersonPage(1);
                }}
              />
            </div>
          )}

          {/* =================================================================
              มุมมองที่ 1.3: มุมมองรายการละเอียดและประวัติการยกเลิก (LIST VIEW)
             ================================================================= */}
          {rosterViewMode === 'DETAIL_LIST' && (
            <div className="space-y-5">
              <div className="his-surface overflow-hidden">
                <div className="px-4 sm:px-6 py-4 border-b border-[var(--iw-border)] bg-[var(--iw-surface-2)] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h2 className="text-[16.5px] font-bold text-[var(--iw-text)]">
                      รายการเวรที่มอบหมาย ({filteredAssignments.length.toLocaleString('th-TH')} รายการ)
                    </h2>
                    <p className="text-[13px] text-[var(--iw-text-muted)]">
                      แสดงค่าเวลาตาม Snapshot ณ วันที่มอบหมายเวร (เวลาเริ่ม–เลิกงาน เวลาผ่อนผันสาย และเวลาตัดรอบสแกน)
                    </p>
                  </div>
                </div>

                {/* มุมมองการ์ดสำหรับหน้าจอขนาดเล็ก (< 768px) */}
                <div className="md:hidden divide-y divide-[var(--iw-border)]">
                  {loading ? (
                    <div className="py-10 text-center text-[14px] text-[var(--iw-text-muted)]">
                      กำลังโหลดรายการตารางเวร...
                    </div>
                  ) : pagedAssignments.length === 0 ? (
                    <div className="py-10 px-4 text-center text-[14px] text-[var(--iw-text-muted)]">
                      ไม่พบรายการตารางเวรตามเงื่อนไขที่เลือก
                    </div>
                  ) : (
                    pagedAssignments.map((a) => {
                      const isCross = Number(a.snapshot_is_cross_midnight) === 1;
                      return (
                        <div key={a.id} className="p-4 space-y-3 bg-[var(--iw-surface)]">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="font-bold text-[15px] text-[var(--iw-text)]">
                                {a.full_name}
                              </div>
                              <div className="text-[12.5px] text-[var(--iw-text-muted)]">
                                {a.person_id} · {a.department_name}
                              </div>
                            </div>
                            <span
                              className={`text-[12.5px] font-semibold ${
                                a.status === 'ACTIVE' ? 'text-[var(--iw-success-fg)]' : 'text-[var(--iw-danger-fg)]'
                              }`}
                            >
                              {a.status === 'ACTIVE' ? 'ใช้งานปกติ' : 'ยกเลิกแล้ว'}
                            </span>
                          </div>

                          <div className="p-3 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)] text-[13px] space-y-1.5">
                            <div className="flex items-center justify-between">
                              <span className="text-[var(--iw-text-muted)]">วันที่ปฏิบัติงาน:</span>
                              <WorkDateHolidayCell
                                workDate={a.work_date}
                                personId={a.person_id}
                                departmentName={a.department_name}
                                holidays={hospitalHolidays}
                                compact
                                className="items-end"
                              />
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="text-[var(--iw-text-muted)]">กะทำงาน:</span>
                              <span className="font-semibold text-[var(--iw-primary-deep)]">
                                {formatCleanShiftName(a.snapshot_shift_name)}
                              </span>
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="text-[var(--iw-text-muted)]">เวลาเริ่ม–เลิกงาน:</span>
                              <span className="font-mono text-[var(--iw-text)]">
                                {a.snapshot_start_time}–{a.snapshot_end_time} น.{' '}
                                {isCross ? '(ข้ามวัน +1)' : ''}
                              </span>
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="text-[var(--iw-text-muted)]">รหัสกะ / ผ่อนผัน / ตัดรอบ:</span>
                              <span className="font-mono text-[var(--iw-text)]">
                                {a.snapshot_shift_code} · ผ่อนผัน {a.snapshot_grace_minutes} น. · ตัดรอบ{' '}
                                {a.snapshot_cutoff_time} น.
                              </span>
                            </div>
                          </div>

                          {a.status === 'ACTIVE' && (
                            <button
                              type="button"
                              onClick={() => setCancelTarget(a)}
                              className="w-full h-10 px-3.5 text-[13px] text-[var(--iw-danger-fg)] bg-[var(--iw-surface)] border border-[var(--iw-danger)]/35 rounded-lg hover:bg-[var(--iw-danger-soft)] inline-flex items-center justify-center gap-1.5 font-semibold transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                              <span>ยกเลิกตารางเวร</span>
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>

                {/* ตารางสำหรับ Desktop และ Tablet (>= 768px) */}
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
                          label="บุคลากร"
                          sortKey="full_name"
                          activeSortKey={sortKey}
                          sortDir={sortDir}
                          onSort={handleSort}
                        />
                        <SortableHeader
                          label="กะ"
                          sortKey="snapshot_shift_code"
                          activeSortKey={sortKey}
                          sortDir={sortDir}
                          onSort={handleSort}
                        />
                        <th>เวลา</th>
                        <th>ผ่อนผัน / ตัดรอบ</th>
                        <SortableHeader
                          label="สถานะ"
                          sortKey="status"
                          activeSortKey={sortKey}
                          sortDir={sortDir}
                          onSort={handleSort}
                        />
                        <th className="text-right">จัดการ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {loading ? (
                        <tr>
                          <td colSpan={7} className="py-12 text-center text-[14px] text-[var(--iw-text-muted)]">
                            กำลังโหลดตารางเวร...
                          </td>
                        </tr>
                      ) : pagedAssignments.length === 0 ? (
                        <TableEmptyState
                          colSpan={7}
                          title="ไม่พบรายการตารางเวรในเดือนหรือตัวกรองที่เลือก"
                          description="คลิกปุ่ม “เพิ่มเวรรายบุคคล” หรือ “เพิ่มเวรหลายคนพร้อมกัน” ด้านบนเพื่อจัดตารางเวรใหม่"
                        />
                      ) : (
                        pagedAssignments.map((a) => {
                          const isCross = Number(a.snapshot_is_cross_midnight) === 1;
                          return (
                            <tr key={a.id}>
                              <td className="whitespace-nowrap">
                                <WorkDateHolidayCell
                                  workDate={a.work_date}
                                  personId={a.person_id}
                                  departmentName={a.department_name}
                                  holidays={hospitalHolidays}
                                  compact
                                />
                              </td>
                              <td>
                                <div className="font-bold text-[var(--iw-text)]">{a.full_name}</div>
                                <div className="text-[11.5px] text-[var(--iw-text-muted)]">
                                  <span className="font-mono">{a.person_id}</span> ·{' '}
                                  {a.department_name}
                                </div>
                              </td>
                              <td>
                                <div className="font-semibold text-[var(--iw-text)]">
                                  {formatCleanShiftName(a.snapshot_shift_name)}
                                </div>
                                <div className="text-[11.5px] font-mono text-[var(--iw-primary-deep)]">
                                  {a.snapshot_shift_code}
                                  {isCross ? ' · ข้ามวัน (+1)' : ''}
                                </div>
                              </td>
                              <td className="font-mono tabular-nums text-[var(--iw-text)] whitespace-nowrap">
                                {a.snapshot_start_time}–{a.snapshot_end_time}
                              </td>
                              <td className="font-mono tabular-nums text-[12px] text-[var(--iw-text-muted)] whitespace-nowrap">
                                ผ่อนผัน {a.snapshot_grace_minutes} น. · ตัดรอบ{' '}
                                {a.snapshot_cutoff_time}
                              </td>
                              <td className="whitespace-nowrap">
                                <StatusBadge
                                  tone={a.status === 'ACTIVE' ? 'success' : 'danger'}
                                  label={a.status === 'ACTIVE' ? 'ปกติ' : 'ยกเลิก'}
                                  compact
                                />
                              </td>
                              <td className="text-right whitespace-nowrap">
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  <IconActionButton
                                    icon={<Eye className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />}
                                    label="ดูรายละเอียดเวร"
                                    onClick={() => setInspectTarget(a)}
                                  />
                                  {a.status === 'ACTIVE' && (
                                    <IconActionButton
                                      icon={<Trash2 className="w-4 h-4 text-[var(--iw-danger-fg)]" aria-hidden="true" />}
                                      label="ยกเลิกตารางเวร"
                                      tone="danger"
                                      onClick={() => setCancelTarget(a)}
                                    />
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                <TablePaginationBar
                  currentPage={page}
                  pageSize={pageSize}
                  totalItems={sortedAssignments.length}
                  onPageChange={setPage}
                  onPageSizeChange={setPageSize}
                />
              </div>

              {/* ตารางประวัติการยกเลิกตารางเวรย้อนหลัง (Audit History) */}
              {cancellationLogs.length > 0 && (
                <div className="his-surface overflow-hidden">
                  <div className="px-4 sm:px-6 py-3.5 border-b border-[var(--iw-border)] bg-[var(--iw-surface-2)]">
                    <h2 className="text-[16px] font-bold text-[var(--iw-text)]">
                      ประวัติการยกเลิกตารางเวรย้อนหลัง ({cancellationLogs.length.toLocaleString('th-TH')} รายการล่าสุด)
                    </h2>
                    <p className="text-[12.5px] text-[var(--iw-text-muted)]">
                      ระบบรักษาประวัติการยกเลิกเวรทุกครั้ง (Soft Cancel Audit Trail) เพื่อความโปร่งใสในการตรวจสอบ
                    </p>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-[13.5px]">
                      <thead>
                        <tr className="border-b border-[var(--iw-border)] bg-[var(--iw-surface-2)] text-[var(--iw-text)]">
                          <th className="py-3 px-4 font-semibold">วันและเวลาที่ยกเลิก</th>
                          <th className="py-3 px-4 font-semibold">บุคลากร</th>
                          <th className="py-3 px-4 font-semibold">วันที่เวร / รหัสกะ</th>
                          <th className="py-3 px-4 font-semibold">เหตุผลการยกเลิก</th>
                          <th className="py-3 px-4 font-semibold">ผู้ดำเนินการ</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--iw-border)]">
                        {cancellationLogs.map((c) => (
                          <tr key={c.id} className="hover:bg-[var(--iw-surface-hover)]">
                            <td className="py-3 px-4 font-mono tabular-nums text-[var(--iw-text)] whitespace-nowrap">
                              {formatThaiDateTime(c.cancelled_at)}
                            </td>
                            <td className="py-3 px-4 font-semibold text-[var(--iw-text)]">
                              {c.full_name} ({c.person_id})
                            </td>
                            <td className="py-3 px-4 font-mono tabular-nums text-[var(--iw-text)] whitespace-nowrap">
                              {formatThaiDate(c.work_date)} · {c.shift_code}
                            </td>
                            <td className="py-3 px-4 text-[var(--iw-text)]">{c.cancel_reason}</td>
                            <td className="py-3 px-4 font-mono text-[var(--iw-text-muted)]">{c.cancelled_by}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          หน้าจอที่ 2: จัดเวร / เพิ่มเวรใหม่ (FULL-PAGE WIZARD & FORM WORKSPACE)
          แยกเป็น 2 วิธีชัดเจน: 1. เพิ่มเวรให้บุคลากรหนึ่งคน | 2. เพิ่มเวรหลายคนพร้อมกัน
         ===================================================================== */}
      {activeTab === 'ASSIGN_WORKSPACE' && (
        <div className="space-y-6">
          {/* =================================================================
              ส่วนเลือกประเภทการดำเนินการ (พื้นหลังขาว #FFFFFF)
              Card ที่เลือกใช้พื้นหลังม่วงอ่อน (#F1ECFA) และขอบม่วง (#8066B5)
             ================================================================= */}
          <section className="his-surface rounded-2xl shadow-xs p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="min-w-0">
                <h2 className="text-[17px] font-bold text-[var(--iw-text)]">
                  จัดตารางเวรหลายคน / หลายวัน และเลือกได้หลายกะพร้อมกัน
                </h2>
                <p className="text-[13px] text-[var(--iw-text-muted)] mt-0.5">
                  เลือกประเภทการดำเนินการ → ① เลือกบุคลากรและแม่แบบกะ → ② เลือกวันที่ปฏิบัติงาน → ③ ตรวจสอบและยืนยัน
                </p>
              </div>
              <span className="text-[13px] font-semibold text-[var(--iw-primary-deep)] bg-[var(--iw-primary-soft)] border border-[var(--iw-border)] px-3 py-1.5 rounded-lg self-start sm:self-auto whitespace-nowrap">
                เดือนที่กำลังจัดเวร: {formatThaiMonthTitle(selectedMonth)}
              </span>
            </div>

            {/* 1. สลับรายบุคคล vs หลายคน */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => handleSwitchAssignMethod('SINGLE_PERSON')}
                className={`p-3.5 rounded-xl border text-left transition-colors flex items-start gap-3 ${
                  assignMethod === 'SINGLE_PERSON'
                    ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] text-[var(--iw-text)] shadow-2xs'
                    : 'bg-[var(--iw-surface)] border-[var(--iw-border)] text-[var(--iw-text)] hover:border-[var(--iw-primary)]/60'
                }`}
              >
                <div
                  className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                    assignMethod === 'SINGLE_PERSON'
                      ? 'bg-[var(--iw-primary)] text-white'
                      : 'bg-[var(--iw-surface-2)] text-[var(--iw-text-muted)] border border-[var(--iw-border)]'
                  }`}
                >
                  <User className="w-4.5 h-4.5" />
                </div>
                <div className="min-w-0">
                  <div className="font-bold text-[14.5px] text-[var(--iw-text)]">
                    จัดเวรรายบุคคล (1 คน)
                  </div>
                  <p className="text-[12.5px] text-[var(--iw-text-muted)]">
                    เลือก 1 คน พร้อมเลือกได้หลายกะและหลายวัน
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => handleSwitchAssignMethod('MULTI_PERSON')}
                className={`p-3.5 rounded-xl border text-left transition-colors flex items-start gap-3 ${
                  assignMethod === 'MULTI_PERSON'
                    ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] text-[var(--iw-text)] shadow-2xs'
                    : 'bg-[var(--iw-surface)] border-[var(--iw-border)] text-[var(--iw-text)] hover:border-[var(--iw-primary)]/60'
                }`}
              >
                <div
                  className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                    assignMethod === 'MULTI_PERSON'
                      ? 'bg-[var(--iw-primary)] text-white'
                      : 'bg-[var(--iw-surface-2)] text-[var(--iw-text-muted)] border border-[var(--iw-border)]'
                  }`}
                >
                  <Users className="w-4.5 h-4.5" />
                </div>
                <div className="min-w-0">
                  <div className="font-bold text-[14.5px] text-[var(--iw-text)]">
                    จัดเวรหลายคนพร้อมกัน (รายกลุ่มงาน/แผนก)
                  </div>
                  <p className="text-[12.5px] text-[var(--iw-text-muted)]">
                    เลือกบุคลากรหลายคน เลือกหลายกะ และกำหนดหลายวันพร้อมกัน
                  </p>
                </div>
              </button>
            </div>

            {/* 2. แยกประเภทการดำเนินการชัดเจน: เพิ่มกะ / แทนที่กะเดิม / ลบกะที่เลือก / ลบกะทั้งหมด */}
            <div className="pt-3.5 border-t border-[var(--iw-border)] space-y-2.5">
              <div className="text-[13px] font-bold text-[var(--iw-text)]">
                ประเภทการดำเนินการกับตารางเวร{' '}
                <span className="font-normal text-[var(--iw-text-muted)]">
                  (ระบบจะไม่แก้หรือลบกะเดิมหากไม่เลือกและยืนยันชัดเจน)
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                <button
                  type="button"
                  onClick={() => setBulkOperationMode('ADD_SHIFTS')}
                  className={`p-3.5 rounded-xl border text-left transition-colors ${
                    bulkOperationMode === 'ADD_SHIFTS'
                      ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] text-[var(--iw-text)] shadow-2xs'
                      : 'bg-[var(--iw-surface)] border-[var(--iw-border)] text-[var(--iw-text)] hover:border-[var(--iw-primary)]/60'
                  }`}
                >
                  <div className="flex items-center gap-2 font-bold text-[13.5px] text-[var(--iw-text)]">
                    <Plus className="w-4 h-4 text-[var(--iw-primary)] shrink-0" />
                    <span>เพิ่มกะใหม่</span>
                  </div>
                  <p className="text-[12px] text-[var(--iw-text-muted)] mt-1 leading-snug">
                    เพิ่มเฉพาะกะที่เลือก ไม่ลบหรือทับกะเดิมที่มีอยู่แล้ว
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setBulkOperationMode('REPLACE_SHIFTS')}
                  className={`p-3.5 rounded-xl border text-left transition-colors ${
                    bulkOperationMode === 'REPLACE_SHIFTS'
                      ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] text-[var(--iw-text)] shadow-2xs'
                      : 'bg-[var(--iw-surface)] border-[var(--iw-border)] text-[var(--iw-text)] hover:border-[var(--iw-primary)]/60'
                  }`}
                >
                  <div className="flex items-center gap-2 font-bold text-[13.5px] text-[var(--iw-text)]">
                    <RefreshCw className="w-4 h-4 text-[var(--iw-warning-fg)] shrink-0" />
                    <span>แทนที่กะเดิมทั้งหมดในวันนั้น</span>
                  </div>
                  <p className="text-[12px] text-[var(--iw-text-muted)] mt-1 leading-snug">
                    ยกเลิกกะเดิมของวันที่เลือกแล้วบันทึกกะใหม่แทน (ต้องยืนยัน)
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setBulkOperationMode('REMOVE_SELECTED_SHIFTS')}
                  className={`p-3.5 rounded-xl border text-left transition-colors ${
                    bulkOperationMode === 'REMOVE_SELECTED_SHIFTS'
                      ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] text-[var(--iw-text)] shadow-2xs'
                      : 'bg-[var(--iw-surface)] border-[var(--iw-border)] text-[var(--iw-text)] hover:border-[var(--iw-primary)]/60'
                  }`}
                >
                  <div className="flex items-center gap-2 font-bold text-[13.5px] text-[var(--iw-text)]">
                    <Trash2 className="w-4 h-4 text-[var(--iw-danger-fg)] shrink-0" />
                    <span>ลบเฉพาะกะที่เลือก</span>
                  </div>
                  <p className="text-[12px] text-[var(--iw-text-muted)] mt-1 leading-snug">
                    ลบเฉพาะกะที่ติ๊กเลือก คงกะอื่นในวันเดียวกันไว้ (ต้องยืนยัน)
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setBulkOperationMode('CLEAR_ALL_SHIFTS')}
                  className={`p-3.5 rounded-xl border text-left transition-colors ${
                    bulkOperationMode === 'CLEAR_ALL_SHIFTS'
                      ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] text-[var(--iw-text)] shadow-2xs'
                      : 'bg-[var(--iw-surface)] border-[var(--iw-border)] text-[var(--iw-text)] hover:border-[var(--iw-primary)]/60'
                  }`}
                >
                  <div className="flex items-center gap-2 font-bold text-[13.5px] text-[var(--iw-text)]">
                    <X className="w-4 h-4 text-[var(--iw-danger-fg)] shrink-0" />
                    <span>ลบกะทั้งหมด (ตั้งเป็นไม่มีเวร)</span>
                  </div>
                  <p className="text-[12px] text-[var(--iw-text-muted)] mt-1 leading-snug">
                    ยกเลิกทุกกะในวันที่เลือก และคงสถานะ “ไม่มีเวร” ไว้ถาวร
                  </p>
                </button>
              </div>
            </div>
          </section>

          {/* =================================================================
              ขั้นตอนที่ ①: เลือกบุคลากรและแม่แบบกะทำงาน
              พื้นหลังม่วงอ่อนมาก (#F8F7FC) | Header แถบม่วงอ่อน (#F1ECFA)
              ภายในส่วนรายชื่อบุคลากรและ Card กะใช้พื้นหลังขาว (#FFFFFF)
             ================================================================= */}
          <section className="bg-[var(--iw-surface-2)] border border-[var(--iw-border)] rounded-2xl shadow-xs overflow-hidden">
            <div className="bg-[var(--iw-primary-soft)] border-b border-[var(--iw-border)] px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-start gap-3 min-w-0">
                <span
                  aria-hidden="true"
                  className="w-7 h-7 rounded-full bg-[var(--iw-primary)] text-white font-bold text-[13.5px] flex items-center justify-center shrink-0 mt-0.5 shadow-2xs"
                >
                  1
                </span>
                <div className="min-w-0">
                  <h3 className="text-[15.5px] font-bold text-[var(--iw-text)] leading-snug">
                    เลือกบุคลากรและแม่แบบกะทำงาน <RequiredMark />
                  </h3>
                  <p className="text-[12.5px] text-[var(--iw-text-muted)] mt-0.5">
                    เลือกบุคลากรทางซ้าย (รักษาการเลือกข้ามแผนก/คำค้นหา) และเลือกแม่แบบกะทางขวาได้หลายกะพร้อมกัน
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0 pl-10 sm:pl-0">
                <span className="font-mono text-[12.5px] font-bold text-[var(--iw-primary-deep)] bg-[var(--iw-surface)] border border-[var(--iw-border)] px-2.5 py-1 rounded-lg tabular-nums">
                  เลือกแล้ว {filteredPersonSelectionMeta.uniqueSelectedTotalCount.toLocaleString('th-TH')} คน
                </span>
                <span className="font-mono text-[12.5px] font-bold text-[var(--iw-primary-deep)] bg-[var(--iw-surface)] border border-[var(--iw-border)] px-2.5 py-1 rounded-lg tabular-nums">
                  {bulkOperationMode === 'CLEAR_ALL_SHIFTS'
                    ? 'ล้างทุกกะ (ไม่ต้องเลือกกะ)'
                    : `เลือกแล้ว ${selectedShiftIds.length.toLocaleString('th-TH')} กะ`}
                </span>
              </div>
            </div>

            <div className="p-4 sm:p-5 grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* ซ้าย: เลือกบุคลากร */}
              <div className="lg:col-span-6 min-w-0 bg-[var(--iw-surface)] border border-[var(--iw-border)] rounded-xl p-4 flex flex-col justify-between gap-3.5 shadow-2xs">
                <div className="space-y-3 min-w-0">
                  {/* หัวแผงเลือกบุคลากร + Badge จำนวน + ปุ่มล้างรายชื่อ */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[var(--iw-border)]">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="text-[14px] font-bold text-[var(--iw-text)]">
                        เลือกบุคลากร
                      </span>
                      <span
                        data-testid="selected-personnel-count-badge"
                        className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-[var(--iw-primary-soft)] border border-[var(--iw-border)] text-[var(--iw-primary-deep)] text-[12px] font-bold font-mono tabular-nums"
                      >
                        เลือกแล้ว {filteredPersonSelectionMeta.uniqueSelectedTotalCount.toLocaleString('th-TH')} คน
                      </span>
                    </div>

                    <button
                      type="button"
                      disabled={filteredPersonSelectionMeta.uniqueSelectedTotalCount === 0}
                      onClick={handleRequestClearSelectedPersons}
                      className="ent-btn-secondary h-8 px-3 text-[12px]"
                    >
                      ล้างรายชื่อ
                    </button>
                  </div>

                  {/* ตัวกรองกลุ่มงาน + ค้นหาชื่อ/รหัส (ไม่ล้างรายการที่เลือกเมื่อเปลี่ยนตัวกรอง) */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="min-w-0">
                      <label className="block text-[12px] font-semibold text-[var(--iw-text)] mb-1">
                        กลุ่มงาน / แผนก
                      </label>
                      <SearchableComboBox
                        ariaLabel="กรองกลุ่มงานในการเลือกบุคลากร"
                        value={assignPersonDeptFilter}
                        allowClear={false}
                        onChange={(val) => {
                          setAssignPersonDeptFilter(val || 'ALL');
                          setAssignPersonnelRenderLimit(80);
                        }}
                        placeholder={`ทุกกลุ่มงาน/แผนก (${personnel.length.toLocaleString('th-TH')} คน)`}
                        searchPlaceholder="พิมพ์ค้นหากลุ่มงาน..."
                        options={[
                          { value: 'ALL', label: `ทุกกลุ่มงาน/แผนก (${personnel.length.toLocaleString('th-TH')} คน)` },
                          ...departments.map((dept) => ({ value: dept, label: dept })),
                        ]}
                      />
                    </div>

                    <div className="min-w-0">
                      <label className="block text-[12px] font-semibold text-[var(--iw-text)] mb-1">
                        ค้นหาชื่อ รหัส หรือกลุ่มงาน
                      </label>
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-[var(--iw-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={assignPersonSearch}
                          onChange={(e) => {
                            setAssignPersonSearch(e.target.value);
                            setAssignPersonnelRenderLimit(80);
                          }}
                          placeholder="พิมพ์ชื่อ, รหัสบุคลากร, กลุ่มงาน..."
                          className="ent-input ent-input-with-icon ent-input-with-trailing-icon min-h-[38px] text-[13px]"
                        />
                        {assignPersonSearch && (
                          <button
                            type="button"
                            onClick={() => {
                              setAssignPersonSearch('');
                              setAssignPersonnelRenderLimit(80);
                            }}
                            aria-label="ล้างคำค้นหาบุคลากร"
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--iw-text-muted)] hover:text-[var(--iw-text)]"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* กล่องรายชื่อบุคลากร พร้อมหัวรายการ Checkbox เลือกทั้งหมดแบบ 3 สถานะ (Tri-state) */}
                  <div className="border border-[var(--iw-border)] rounded-xl overflow-hidden bg-[var(--iw-surface)]">
                    {assignMethod === 'MULTI_PERSON' ? (
                      <div className="px-3.5 py-2.5 bg-[var(--iw-surface-2)] border-b border-[var(--iw-border)] flex flex-wrap items-center justify-between gap-2">
                        <label
                          className={`inline-flex items-center gap-2.5 text-[13px] font-bold select-none min-w-0 ${
                            filteredPersonSelectionMeta.disabled
                              ? 'text-[var(--iw-text-muted)] opacity-60 cursor-not-allowed'
                              : 'text-[var(--iw-text)] cursor-pointer'
                          }`}
                        >
                          <input
                            ref={selectAllFilteredCheckboxRef}
                            type="checkbox"
                            checked={filteredPersonSelectionMeta.state === 'checked'}
                            disabled={filteredPersonSelectionMeta.disabled}
                            onChange={handleToggleSelectAllFilteredPersons}
                            aria-label={`เลือกทั้งหมดในรายการที่แสดง (${filteredPersonSelectionMeta.totalFilteredCount} คน)`}
                            className="w-4 h-4 rounded border-[var(--iw-border-strong)] accent-[var(--iw-primary)] shrink-0"
                          />
                          <span className="truncate">
                            เลือกทั้งหมดในรายการที่แสดง (
                            <span className="font-mono tabular-nums text-[var(--iw-primary-deep)]">
                              {filteredPersonSelectionMeta.totalFilteredCount.toLocaleString('th-TH')}
                            </span>{' '}
                            คน)
                          </span>
                        </label>

                        {filteredPersonSelectionMeta.totalFilteredCount > 0 && (
                          <span className="text-[11.5px] font-medium text-[var(--iw-text-muted)] font-mono tabular-nums shrink-0">
                            {filteredPersonSelectionMeta.state === 'indeterminate'
                              ? `เลือกบางส่วน ${filteredPersonSelectionMeta.selectedInFilteredCount.toLocaleString('th-TH')}/${filteredPersonSelectionMeta.totalFilteredCount.toLocaleString('th-TH')}`
                              : filteredPersonSelectionMeta.state === 'checked'
                                ? 'เลือกครบรายการที่กรอง'
                                : `ทั้งหมด ${filteredPersonSelectionMeta.totalFilteredCount.toLocaleString('th-TH')} คน`}
                          </span>
                        )}
                      </div>
                    ) : (
                      <div className="px-3.5 py-2 bg-[var(--iw-surface-2)] border-b border-[var(--iw-border)] flex items-center justify-between gap-2 text-[12.5px] text-[var(--iw-text-muted)]">
                        <span>
                          พบผลลัพธ์{' '}
                          <strong className="font-mono tabular-nums text-[var(--iw-text)]">
                            {assignFilteredPersonnel.length.toLocaleString('th-TH')}
                          </strong>{' '}
                          คน
                        </span>
                        <span className="text-[11.5px]">โหมดรายบุคคล (เลือกได้ 1 คน)</span>
                      </div>
                    )}

                    <div className="divide-y divide-[var(--iw-border)] max-h-72 overflow-y-auto bg-[var(--iw-surface)]">
                      {visibleAssignPersonnel.length === 0 ? (
                        <div className="py-10 px-4 text-center text-[13px] text-[var(--iw-text-muted)]">
                          ไม่พบบุคลากรตามคำค้นหาหรือกลุ่มงานที่เลือก
                        </div>
                      ) : (
                        visibleAssignPersonnel.map((p) => {
                          const pid = String(p.person_id).trim();
                          const checked = selectedPersonIds.includes(pid);
                          return (
                            <label
                              key={pid}
                              className={`flex items-start gap-3 px-3.5 py-2.5 cursor-pointer text-[13px] transition-colors ${
                                checked
                                  ? 'bg-[var(--iw-primary-soft)]'
                                  : 'bg-[var(--iw-surface)] hover:bg-[var(--iw-surface-hover)]'
                              }`}
                            >
                              <input
                                type={assignMethod === 'SINGLE_PERSON' ? 'radio' : 'checkbox'}
                                name="assign-person-selector"
                                checked={checked}
                                onChange={() => handleSelectPerson(pid)}
                                className="mt-1 w-4 h-4 rounded border-[var(--iw-border-strong)] accent-[var(--iw-primary)] shrink-0"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="font-bold text-[var(--iw-text)] truncate">
                                  {p.full_name}
                                </div>
                                <div className="text-[12px] text-[var(--iw-text-muted)] truncate">
                                  รหัส <span className="font-mono">{pid}</span> ·{' '}
                                  {p.department_name}
                                  {p.position_name && p.position_name !== '-'
                                    ? ` · ${p.position_name}`
                                    : ''}
                                </div>
                              </div>
                            </label>
                          );
                        })
                      )}

                      {assignFilteredPersonnel.length > visibleAssignPersonnel.length && (
                        <div className="p-2.5 text-center bg-[var(--iw-surface-2)]">
                          <button
                            type="button"
                            onClick={() => setAssignPersonnelRenderLimit((lim) => lim + 100)}
                            className="text-[12.5px] font-semibold text-[var(--iw-primary-deep)] hover:underline"
                          >
                            แสดงรายชื่อเพิ่มเติมอีก (เหลืออีก{' '}
                            {(assignFilteredPersonnel.length - visibleAssignPersonnel.length).toLocaleString('th-TH')} คน)
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* พื้นที่สรุปรายชื่อบุคลากรที่เลือกไว้ (เอาออกทีละคนได้) */}
                <div className="pt-2.5 border-t border-[var(--iw-border)] space-y-1.5 min-w-0">
                  <div className="flex items-center justify-between gap-2 text-[12px] font-semibold text-[var(--iw-text)]">
                    <span>
                      รายชื่อบุคลากรที่เลือก ({selectedPersonnelObjects.length.toLocaleString('th-TH')} คน):
                    </span>
                    {selectedPersonnelObjects.length > 24 && (
                      <button
                        type="button"
                        onClick={() => setShowAllSelectedPersonChips((v) => !v)}
                        className="text-[11.5px] font-semibold text-[var(--iw-primary-deep)] hover:underline"
                      >
                        {showAllSelectedPersonChips
                          ? 'ย่อรายการ'
                          : `ดูทั้งหมด (${selectedPersonnelObjects.length.toLocaleString('th-TH')})`}
                      </button>
                    )}
                  </div>
                  {selectedPersonnelObjects.length === 0 ? (
                    <div className="p-2.5 rounded-lg bg-[var(--iw-surface-2)] border border-dashed border-[var(--iw-border)] text-[12px] text-[var(--iw-text-muted)] text-center">
                      ยังไม่ได้เลือกบุคลากร กรุณาติ๊กเลือกจากรายการด้านบน
                    </div>
                  ) : (
                    <div className="max-h-28 overflow-y-auto p-2 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)] flex flex-wrap gap-1.5">
                      {(showAllSelectedPersonChips
                        ? selectedPersonnelObjects
                        : selectedPersonnelObjects.slice(0, 24)
                      ).map((p) => {
                        const pid = String(p.person_id).trim();
                        return (
                          <span
                            key={pid}
                            className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-[var(--iw-surface)] border border-[var(--iw-border)] text-[12px] text-[var(--iw-text)] max-w-full"
                          >
                            <span className="font-semibold truncate max-w-[150px]">
                              {p.full_name}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedPersonIds((prev) => prev.filter((id) => id !== pid))
                              }
                              className="text-[var(--iw-text-muted)] hover:text-[var(--iw-danger-fg)] shrink-0"
                              title={`นำ ${p.full_name} ออก`}
                              aria-label={`นำ ${p.full_name} ออกจากรายการที่เลือก`}
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </span>
                        );
                      })}
                      {!showAllSelectedPersonChips && selectedPersonnelObjects.length > 24 && (
                        <button
                          type="button"
                          onClick={() => setShowAllSelectedPersonChips(true)}
                          className="text-[12px] font-semibold text-[var(--iw-primary-deep)] hover:underline px-2 py-0.5"
                        >
                          และอีก {(selectedPersonnelObjects.length - 24).toLocaleString('th-TH')} คน
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* ขวา: เลือกแม่แบบกะทำงานแบบ Multi-select Checkbox */}
              <div className="lg:col-span-6 min-w-0 bg-[var(--iw-surface)] border border-[var(--iw-border)] rounded-xl p-4 flex flex-col justify-between gap-3.5 shadow-2xs">
                <div className="space-y-3 min-w-0">
                  {/* หัวแผงเลือกแม่แบบกะ + Badge จำนวน + ปุ่มเลือกทุกกะ (N) + ปุ่มล้างการเลือก */}
                  <div className="space-y-2 pb-2.5 border-b border-[var(--iw-border)]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="text-[14px] font-bold text-[var(--iw-text)]">
                          เลือกแม่แบบกะทำงาน (เลือกได้มากกว่า 1 กะ)
                        </span>
                        <span
                          data-testid="selected-shifts-count-badge"
                          className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-[var(--iw-primary-soft)] border border-[var(--iw-border)] text-[var(--iw-primary-deep)] text-[12px] font-bold font-mono tabular-nums"
                        >
                          {bulkOperationMode === 'CLEAR_ALL_SHIFTS'
                            ? 'ไม่ต้องเลือกกะ'
                            : `เลือกแล้ว ${selectedShiftIds.length.toLocaleString('th-TH')} กะ`}
                        </span>
                      </div>

                      {bulkOperationMode !== 'CLEAR_ALL_SHIFTS' && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={
                              selectableShiftTemplates.length === 0 ||
                              selectedShiftIds.length === selectableShiftTemplates.length
                            }
                            onClick={selectAllAssignShifts}
                            className="ent-btn-soft h-8 px-2.5 text-[12px]"
                          >
                            เลือกทุกกะ ({selectableShiftTemplates.length.toLocaleString('th-TH')})
                          </button>
                          <button
                            type="button"
                            disabled={selectedShiftIds.length === 0}
                            onClick={clearSelectedShifts}
                            className="ent-btn-secondary h-8 px-2.5 text-[12px]"
                          >
                            ล้างการเลือก
                          </button>
                        </div>
                      )}
                    </div>

                    {bulkOperationMode !== 'CLEAR_ALL_SHIFTS' && (
                      <p className="text-[12px] text-[var(--iw-text-muted)] leading-snug">
                        Checkbox ด้านล่างคือกะที่เลือกเพื่อใช้กับการดำเนินการแบบกลุ่ม ไม่ใช่สถานะกะเดิมของบุคลากรแต่ละคน
                      </p>
                    )}
                  </div>

                  {bulkOperationMode === 'CLEAR_ALL_SHIFTS' ? (
                    <div className="p-5 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/35 space-y-2 text-[13px] text-[var(--iw-danger-fg)]">
                      <div className="font-bold flex items-center gap-2">
                        <AlertTriangle className="w-4.5 h-4.5 shrink-0" />
                        <span>โหมดลบกะทั้งหมด (ตั้งเป็น “ไม่มีเวร”)</span>
                      </div>
                      <p className="leading-relaxed">
                        ไม่ต้องเลือกแม่แบบกะ ระบบจะยกเลิกกะปฏิบัติงานทั้งหมดของบุคลากรและวันที่ที่เลือก
                        และบันทึกสถานะ <strong>ไม่มีเวร (CLEARED_ALL_SHIFTS)</strong> ไว้ถาวร
                        โดยไม่สร้างกะเช้าเริ่มต้นกลับมาอัตโนมัติ
                      </p>
                    </div>
                  ) : (
                    <>
                      {/* แจ้งเตือนทันทีเมื่อพบแม่แบบกะที่มีช่วงเวลาทับซ้อนกัน (รวมกะข้ามวันตามหลักการ [start, end)) */}
                      {clientShiftOverlaps.length > 0 && (
                        <div
                          role="alert"
                          className="p-3.5 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/40 text-[var(--iw-danger-fg)] text-[12.5px] space-y-2"
                        >
                          <div className="flex items-start gap-2 font-bold">
                            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                            <span>
                              พบแม่แบบกะที่มีเวลาทับซ้อนกัน กรุณาตรวจสอบก่อนบันทึก (
                              {clientShiftOverlaps.length.toLocaleString('th-TH')} คู่)
                            </span>
                          </div>
                          <ul className="list-disc pl-6 space-y-1 text-[12px] max-h-28 overflow-y-auto pr-1">
                            {clientShiftOverlaps.map((ov, idx) => (
                              <li key={`${ov.kind}-${ov.shiftAId}-${ov.shiftBId}-${idx}`}>
                                {ov.message}
                              </li>
                            ))}
                          </ul>
                          <p className="text-[11.5px] opacity-90 pl-6">
                            ระบบจะไม่อนุญาตให้บันทึกกะที่มีช่วงเวลาทับซ้อนกัน กรุณานำกะที่ทับซ้อนออกก่อนดำเนินการ (กะที่สิ้นสุดเวลาเดียวกับอีกกะเริ่มต้นถือว่าไม่ทับซ้อน)
                          </p>
                        </div>
                      )}

                      {/* การ์ดแม่แบบกะแบบ 2 คอลัมน์บน Desktop */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[340px] overflow-y-auto pr-0.5">
                        {selectableShiftTemplates.map((s) => {
                          const sid = Number(s.id);
                          const isSelected = selectedShiftIds.includes(sid);
                          const isConflicting = isSelected && overlappingShiftIdSet.has(sid);
                          const isCross = Number(s.is_cross_midnight) === 1;
                          const cleanName = formatCleanShiftName(s.shift_name);
                          const iconKind = classifyShiftIconKind({
                            shiftCode: s.shift_code,
                            shiftName: s.shift_name,
                            shiftCategory: s.shift_category,
                            startTime: s.start_time,
                            endTime: s.end_time,
                            isCrossMidnight: isCross,
                          });
                          return (
                            <label
                              key={sid}
                              className={`p-3 rounded-xl border cursor-pointer transition-colors flex flex-col justify-between gap-2 select-none min-w-0 ${
                                isSelected
                                  ? isConflicting
                                    ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-danger)] ring-1 ring-[var(--iw-danger)]/25'
                                    : 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] ring-1 ring-[var(--iw-primary)]/15'
                                  : 'bg-[var(--iw-surface)] border-[var(--iw-border)] hover:border-[var(--iw-primary)]/60'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2 min-w-0">
                                <div className="flex items-start gap-2 min-w-0">
                                  <div className="w-7 h-7 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)] flex items-center justify-center shrink-0 mt-0.5">
                                    {renderShiftIcon(iconKind, 'w-4 h-4')}
                                  </div>
                                  <div className="min-w-0">
                                    <div className="font-bold text-[13.5px] text-[var(--iw-text)] leading-snug truncate">
                                      {cleanName}
                                    </div>
                                    <div className="font-mono font-bold text-[13px] text-[var(--iw-primary-deep)] tabular-nums mt-0.5 flex flex-wrap items-center gap-1">
                                      <span>
                                        {s.start_time}–{s.end_time} น.
                                      </span>
                                      {isCross && (
                                        <span className="text-[10.5px] font-semibold px-1.5 py-0.2 rounded bg-[var(--iw-surface)] border border-[var(--iw-border)] text-[var(--iw-primary-deep)]">
                                          +1 วัน
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  onChange={() => toggleAssignShiftId(sid)}
                                  className="mt-1 w-4 h-4 rounded border-[var(--iw-border-strong)] accent-[var(--iw-primary)] shrink-0"
                                />
                              </div>

                              <div className="pt-1.5 border-t border-[var(--iw-border)] text-[11.5px] text-[var(--iw-text-muted)] flex items-center justify-between gap-1.5">
                                <span className="truncate">
                                  {s.grace_minutes !== undefined && s.grace_minutes !== null
                                    ? `ผ่อนผัน ${s.grace_minutes} นาที`
                                    : 'ตามเวลามาตรฐาน'}
                                </span>
                                <span className="font-mono text-[11px] text-[var(--iw-text-muted)] shrink-0">
                                  {s.shift_code}
                                  {isCross ? ' (+1 วัน)' : ''}
                                </span>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>

                {/* สรุปกะที่เลือกไว้ในรูปแบบ Chip พร้อมปุ่ม X เอาออกทีละกะ */}
                {bulkOperationMode !== 'CLEAR_ALL_SHIFTS' && (
                  <div className="pt-2.5 border-t border-[var(--iw-border)] space-y-1.5 min-w-0">
                    <div className="text-[12px] font-semibold text-[var(--iw-text)]">
                      แม่แบบกะที่เลือก ({selectedShiftTemplates.length.toLocaleString('th-TH')} กะ):
                    </div>
                    {selectedShiftTemplates.length === 0 ? (
                      <div className="p-2.5 rounded-lg bg-[var(--iw-surface-2)] border border-dashed border-[var(--iw-border)] text-[12px] text-[var(--iw-text-muted)] text-center">
                        ยังไม่ได้เลือกแม่แบบกะ กรุณาติ๊กเลือกอย่างน้อย 1 กะ
                      </div>
                    ) : (
                      <div className="max-h-28 overflow-y-auto p-2 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)] flex flex-wrap gap-1.5">
                        {selectedShiftTemplates.map((s) => {
                          const sid = Number(s.id);
                          const isCross = Number(s.is_cross_midnight) === 1;
                          const isConflicting = overlappingShiftIdSet.has(sid);
                          const iconKind = classifyShiftIconKind({
                            shiftCode: s.shift_code,
                            shiftName: s.shift_name,
                            shiftCategory: s.shift_category,
                            startTime: s.start_time,
                            endTime: s.end_time,
                            isCrossMidnight: isCross,
                          });
                          return (
                            <span
                              key={sid}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--iw-surface)] border text-[12px] text-[var(--iw-text)] max-w-full ${
                                isConflicting ? 'border-[var(--iw-danger)]/50' : 'border-[var(--iw-border)]'
                              }`}
                            >
                              {renderShiftIcon(iconKind, 'w-3.5 h-3.5')}
                              <span className="font-semibold truncate">
                                {formatCleanShiftName(s.shift_name)}
                              </span>
                              <span className="font-mono text-[11.5px] text-[var(--iw-primary-deep)] shrink-0">
                                {s.start_time}–{s.end_time}
                                {isCross ? ' (+1 วัน)' : ''}
                              </span>
                              <button
                                type="button"
                                onClick={() => toggleAssignShiftId(sid)}
                                className="text-[var(--iw-text-muted)] hover:text-[var(--iw-danger-fg)] shrink-0"
                                title={`นำกะ ${formatCleanShiftName(s.shift_name)} ออก`}
                                aria-label={`นำกะ ${formatCleanShiftName(s.shift_name)} ออก`}
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* =================================================================
              ขั้นตอนที่ ②: เลือกวันที่ปฏิบัติงาน
              พื้นหลังขาว (#FFFFFF) | Header แถบม่วงอ่อน (#F1ECFA)
             ================================================================= */}
          <section className="his-surface rounded-2xl shadow-xs overflow-hidden">
            <div className="bg-[var(--iw-primary-soft)] border-b border-[var(--iw-border)] px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-start gap-3 min-w-0">
                <span
                  aria-hidden="true"
                  className="w-7 h-7 rounded-full bg-[var(--iw-primary)] text-white font-bold text-[13.5px] flex items-center justify-center shrink-0 mt-0.5 shadow-2xs"
                >
                  2
                </span>
                <div className="min-w-0">
                  <h3 className="text-[15.5px] font-bold text-[var(--iw-text)] leading-snug">
                    เลือกวันที่ปฏิบัติงาน <RequiredMark />
                  </h3>
                  <p className="text-[12.5px] text-[var(--iw-text-muted)] mt-0.5">
                    เลือกวันเดียว เลือกหลายวันจากปฏิทิน หรือเลือกช่วงวันที่พร้อมกรองเฉพาะวันจันทร์–ศุกร์ได้
                  </p>
                </div>
              </div>
              <span className="font-mono text-[13px] font-bold text-[var(--iw-primary-deep)] bg-[var(--iw-surface)] border border-[var(--iw-border)] px-3 py-1 rounded-lg shrink-0 tabular-nums self-start sm:self-auto ml-10 sm:ml-0">
                เลือกแล้ว {effectiveSelectedDates.length.toLocaleString('th-TH')} วัน
              </span>
            </div>

            <div className="p-5 bg-[var(--iw-surface)] space-y-4">
              <div className="inline-flex flex-wrap items-center p-1 bg-[var(--iw-surface-2)] border border-[var(--iw-border)] rounded-lg gap-1">
                <button
                  type="button"
                  onClick={() => setDatePickStrategy('SINGLE_DAY')}
                  className={`px-3.5 py-1.5 rounded-md text-[13px] font-semibold transition-colors ${
                    datePickStrategy === 'SINGLE_DAY'
                      ? 'bg-[var(--iw-surface)] text-[var(--iw-primary-deep)] shadow-2xs border border-[var(--iw-border)]'
                      : 'text-[var(--iw-text-muted)] hover:text-[var(--iw-text)]'
                  }`}
                >
                  เลือกวันเดียว
                </button>
                <button
                  type="button"
                  onClick={() => setDatePickStrategy('MULTI_PICK')}
                  className={`px-3.5 py-1.5 rounded-md text-[13px] font-semibold transition-colors ${
                    datePickStrategy === 'MULTI_PICK'
                      ? 'bg-[var(--iw-surface)] text-[var(--iw-primary-deep)] shadow-2xs border border-[var(--iw-border)]'
                      : 'text-[var(--iw-text-muted)] hover:text-[var(--iw-text)]'
                  }`}
                >
                  เลือกหลายวันจากปฏิทิน
                </button>
                <button
                  type="button"
                  onClick={() => setDatePickStrategy('DATE_RANGE')}
                  className={`px-3.5 py-1.5 rounded-md text-[13px] font-semibold transition-colors ${
                    datePickStrategy === 'DATE_RANGE'
                      ? 'bg-[var(--iw-surface)] text-[var(--iw-primary-deep)] shadow-2xs border border-[var(--iw-border)]'
                      : 'text-[var(--iw-text-muted)] hover:text-[var(--iw-text)]'
                  }`}
                >
                  เลือกช่วงวันที่ (จันทร์–ศุกร์ / ทุกวัน)
                </button>
              </div>

              {datePickStrategy === 'SINGLE_DAY' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
                  <div>
                    <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1.5">
                      ระบุวันที่ต้องการจัดเวร
                    </label>
                    <input
                      type="date"
                      value={singleWorkDate}
                      onChange={(e) => setSingleWorkDate(e.target.value)}
                      className="ent-input font-mono text-[13.5px]"
                    />
                  </div>
                  <div className="p-2.5 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)] text-[13px] text-[var(--iw-text)]">
                    วันที่เลือก:{' '}
                    <strong className="font-semibold">
                      {singleWorkDate ? formatThaiDate(singleWorkDate) : '-'}
                    </strong>
                  </div>
                </div>
              )}

              {datePickStrategy === 'MULTI_PICK' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-[var(--iw-text)]">
                      ปฏิทินเดือน {formatThaiMonthTitle(selectedMonth)}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => quickPickMonthDates('WEEKDAYS_MONTH')}
                        className="ent-btn-soft h-7 min-h-0 px-2.5 text-[12px]"
                      >
                        เฉพาะจันทร์–ศุกร์ทั้งเดือน
                      </button>
                      <button
                        type="button"
                        onClick={() => quickPickMonthDates('ALL_MONTH')}
                        className="ent-btn-secondary h-7 min-h-0 px-2.5 text-[12px]"
                      >
                        ทุกวันทั้งเดือน
                      </button>
                      <button
                        type="button"
                        onClick={() => quickPickMonthDates('FIRST_HALF')}
                        className="ent-btn-secondary h-7 min-h-0 px-2.5 text-[12px]"
                      >
                        วันที่ 1–15
                      </button>
                      <button
                        type="button"
                        onClick={() => quickPickMonthDates('SECOND_HALF')}
                        className="ent-btn-secondary h-7 min-h-0 px-2.5 text-[12px]"
                      >
                        วันที่ 16–{monthBounds.daysInMonth}
                      </button>
                      <button
                        type="button"
                        onClick={() => quickPickMonthDates('CLEAR')}
                        className="h-7 px-2.5 rounded-md border border-[var(--iw-border)] bg-[var(--iw-surface)] hover:bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)] text-[12px] font-medium"
                      >
                        ล้างวันที่
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-7 gap-1.5 p-3 bg-[var(--iw-surface-2)] border border-[var(--iw-border)] rounded-xl">
                    {monthBounds.allDates.map((d) => {
                      const active = multiPickedDates.includes(d.dateStr);
                      return (
                        <button
                          key={d.dateStr}
                          type="button"
                          onClick={() => toggleMultiPickedDate(d.dateStr)}
                          className={`h-11 rounded-lg font-mono text-[12.5px] flex flex-col items-center justify-center border transition-colors ${
                            active
                              ? 'bg-[var(--iw-primary)] border-[var(--iw-primary)] text-white font-bold'
                              : d.isWeekend
                                ? 'bg-[var(--iw-warning-soft)] border-[var(--iw-warning)]/35 text-[var(--iw-warning-fg)] hover:border-[var(--iw-primary)]'
                                : 'bg-[var(--iw-surface)] border-[var(--iw-border)] text-[var(--iw-text)] hover:border-[var(--iw-primary)]'
                          }`}
                        >
                          <span
                            className={`text-[10px] leading-none ${
                              active
                                ? 'text-white/85'
                                : d.isWeekend
                                  ? 'text-[var(--iw-warning-fg)] font-semibold'
                                  : 'text-[var(--iw-text-muted)]'
                            }`}
                          >
                            {d.weekdayShort}
                          </span>
                          <span className="leading-tight mt-0.5">{d.dayNum}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {datePickStrategy === 'DATE_RANGE' && (
                <div className="space-y-3.5">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                        ตั้งแต่วันที่
                      </label>
                      <input
                        type="date"
                        value={rangeStartDate}
                        onChange={(e) => setRangeStartDate(e.target.value)}
                        className="ent-input font-mono text-[13px]"
                      />
                    </div>

                    <div>
                      <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                        ถึงวันที่
                      </label>
                      <input
                        type="date"
                        value={rangeEndDate}
                        onChange={(e) => setRangeEndDate(e.target.value)}
                        className="ent-input font-mono text-[13px]"
                      />
                    </div>

                    <div>
                      <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                        เงื่อนไขวันในสัปดาห์
                      </label>
                      <select
                        value={weekdayFilter}
                        onChange={(e) => setWeekdayFilter(e.target.value as WeekdayFilterMode)}
                        className="ent-input text-[13px]"
                      >
                        <option value="ALL_DAYS">เลือกทุกวันในช่วง</option>
                        <option value="WEEKDAYS_ONLY">เฉพาะวันจันทร์ – ศุกร์</option>
                        <option value="WEEKENDS_ONLY">เฉพาะวันเสาร์ – อาทิตย์</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12px] text-[var(--iw-text-muted)]">ตั้งช่วงวันที่ด่วน:</span>
                    <button
                      type="button"
                      onClick={() => {
                        setRangeStartDate(monthBounds.dateFrom);
                        setRangeEndDate(monthBounds.dateTo);
                        setWeekdayFilter('WEEKDAYS_ONLY');
                      }}
                      className="ent-btn-soft h-7 min-h-0 px-2.5 text-[12px]"
                    >
                      จันทร์–ศุกร์ ตลอดเดือน{THAI_FULL_MONTHS[monthBounds.month - 1]}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRangeStartDate(monthBounds.dateFrom);
                        setRangeEndDate(monthBounds.dateTo);
                        setWeekdayFilter('ALL_DAYS');
                      }}
                      className="ent-btn-secondary h-7 min-h-0 px-2.5 text-[12px]"
                    >
                      ทุกวัน ตลอดเดือน{THAI_FULL_MONTHS[monthBounds.month - 1]}
                    </button>
                  </div>
                </div>
              )}

              {outOfMonthDatesWarning && (
                <div className="p-3 rounded-lg bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/40 text-[var(--iw-warning-fg)] text-[12.5px] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{outOfMonthDatesWarning}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSingleWorkDate(monthBounds.dateFrom);
                      setRangeStartDate(monthBounds.dateFrom);
                      setRangeEndDate(monthBounds.dateTo);
                      setMultiPickedDates([monthBounds.dateFrom]);
                    }}
                    className="ent-btn-secondary h-7 min-h-0 px-2.5 text-[12px] shrink-0"
                  >
                    ตั้งเป็นเดือน{THAI_FULL_MONTHS[monthBounds.month - 1]}
                  </button>
                </div>
              )}
            </div>
          </section>

          {/* =================================================================
              ขั้นตอนที่ ③: ตรวจสอบและยืนยัน
              พื้นหลังม่วงอ่อนมาก (#F8F7FC) | Header แถบม่วงอ่อน (#F1ECFA)
              Summary Cards และตารางผล Preview ใช้พื้นหลังขาว (#FFFFFF)
             ================================================================= */}
          <section className="bg-[var(--iw-surface-2)] border border-[var(--iw-border)] rounded-2xl shadow-xs overflow-hidden">
            <div className="bg-[var(--iw-primary-soft)] border-b border-[var(--iw-border)] px-5 py-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <span
                  aria-hidden="true"
                  className="w-7 h-7 rounded-full bg-[var(--iw-primary)] text-white font-bold text-[13.5px] flex items-center justify-center shrink-0 mt-0.5 shadow-2xs"
                >
                  3
                </span>
                <div className="min-w-0">
                  <h3 className="text-[15.5px] font-bold text-[var(--iw-text)] leading-snug">
                    ตรวจสอบและยืนยัน
                  </h3>
                  <p className="text-[12.5px] text-[var(--iw-text-muted)] mt-0.5">
                    ตรวจสอบกะทับซ้อน กะข้ามวัน และรายการที่จะได้รับผลกระทบก่อนบันทึกลงระบบจริง
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 pl-10 md:pl-0">
                <button
                  type="button"
                  onClick={handleRunConflictPreview}
                  disabled={previewLoading || submittingBulk}
                  className="ent-btn-secondary text-[13.5px] shadow-2xs"
                >
                  <FileCheck2 className="w-4 h-4 text-[var(--iw-primary)]" />
                  <span>
                    {previewLoading ? 'กำลังตรวจสอบ Preview...' : '1. ตรวจสอบ Preview ก่อนบันทึก'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleRequestConfirmBulkAssign}
                  disabled={
                    submittingBulk ||
                    previewLoading ||
                    hasSameDayClientShiftOverlap ||
                    Boolean(previewError) ||
                    !previewData ||
                    previewData.summary.readyCount === 0 ||
                    ((bulkOperationMode === 'ADD_SHIFTS' ||
                      bulkOperationMode === 'REPLACE_SHIFTS') &&
                      conflictStrategy === 'ABORT_ON_CONFLICT' &&
                      previewData.summary.conflictCount > 0)
                  }
                  className={`h-10 px-5 rounded-lg disabled:opacity-40 text-white text-[13.5px] font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shadow-2xs ${
                    bulkOperationMode === 'CLEAR_ALL_SHIFTS' ||
                    bulkOperationMode === 'REMOVE_SELECTED_SHIFTS'
                      ? 'bg-[var(--iw-danger)] hover:brightness-95'
                      : bulkOperationMode === 'REPLACE_SHIFTS'
                        ? 'bg-amber-700 hover:bg-amber-800 dark:bg-amber-600 dark:hover:bg-amber-700'
                        : 'bg-[var(--iw-primary)] hover:bg-[var(--iw-primary-hover)]'
                  }`}
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>
                    {submittingBulk
                      ? 'กำลังบันทึก...'
                      : previewData
                        ? bulkOperationMode === 'CLEAR_ALL_SHIFTS'
                          ? `2. ยืนยันลบกะทั้งหมด (${previewData.summary.readyCount.toLocaleString('th-TH')} วัน-คน)`
                          : bulkOperationMode === 'REMOVE_SELECTED_SHIFTS'
                            ? `2. ยืนยันลบกะที่เลือก (${previewData.summary.readyCount.toLocaleString('th-TH')} รายการ)`
                            : bulkOperationMode === 'REPLACE_SHIFTS'
                              ? `2. ยืนยันแทนที่กะเดิม (${previewData.summary.readyCount.toLocaleString('th-TH')} รายการ)`
                              : `2. ยืนยันเพิ่มเวร (${previewData.summary.readyCount.toLocaleString('th-TH')} รายการ)`
                        : '2. ยืนยันดำเนินการ'}
                  </span>
                </button>
              </div>
            </div>

            <div className="p-4 sm:p-5 space-y-4">
              {/* นโยบายจัดการความขัดแย้ง และหมายเหตุเหตุผล */}
              <div className="bg-[var(--iw-surface)] border border-[var(--iw-border)] rounded-xl p-4 grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {(bulkOperationMode === 'ADD_SHIFTS' || bulkOperationMode === 'REPLACE_SHIFTS') && (
                  <div>
                    <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                      นโยบายเมื่อพบรายการซ้ำหรือเวลาทับซ้อน:
                    </label>
                    <select
                      value={conflictStrategy}
                      onChange={(e) => setConflictStrategy(e.target.value as ConflictStrategyMode)}
                      className="ent-input text-[13px]"
                    >
                      <option value="SKIP_CONFLICTS">
                        ข้ามเฉพาะรายการที่ซ้ำ/เวลาทับซ้อน และบันทึกเฉพาะรายการที่พร้อม (แนะนำ)
                      </option>
                      <option value="ABORT_ON_CONFLICT">
                        ยกเลิกทั้งหมดหากพบรายการขัดแย้งแม้แต่รายการเดียว
                      </option>
                    </select>
                  </div>
                )}

                {bulkOperationMode !== 'ADD_SHIFTS' && (
                  <div>
                    <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                      หมายเหตุ / เหตุผลการแก้ไขหรือลบกะ (บันทึกประวัติตรวจสอบ):
                    </label>
                    <input
                      type="text"
                      value={bulkActionReason}
                      onChange={(e) => setBulkActionReason(e.target.value)}
                      placeholder="เช่น ปรับตารางเวรประจำเดือนตามคำสั่งหัวหน้ากลุ่มงาน"
                      className="ent-input text-[13px]"
                    />
                  </div>
                )}
              </div>

              {/* แจ้งเตือนซ้ำในขั้นตอนที่ 3 หากยังมีกะที่ทับซ้อนกันอยู่ */}
              {clientShiftOverlaps.length > 0 && !previewError && (
                <div
                  role="alert"
                  className="p-3.5 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/40 text-[var(--iw-danger-fg)] text-[13px] flex items-start gap-2.5"
                >
                  <AlertTriangle className="w-4.5 h-4.5 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-bold">
                      พบแม่แบบกะที่มีเวลาทับซ้อนกัน ({clientShiftOverlaps.length.toLocaleString('th-TH')} คู่)
                    </div>
                    <p className="text-[12.5px]">
                      กรุณาตรวจสอบและปรับการเลือกแม่แบบกะในขั้นตอนที่ 1 ก่อนบันทึก (Backend จะตรวจสอบซ้ำอีกครั้งก่อนบันทึกเสมอ)
                    </p>
                  </div>
                </div>
              )}

              {/* แสดงข้อผิดพลาดจากการตรวจสอบ Preview พร้อม Request ID */}
              {previewError && (
                <div
                  role="alert"
                  className="p-4 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/40 text-[var(--iw-danger-fg)] text-[13.5px] flex items-start gap-3"
                >
                  <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                  <div className="space-y-1 min-w-0">
                    <div className="font-bold flex flex-wrap items-center gap-2">
                      <span>ไม่สามารถดำเนินการได้</span>
                      {previewError.code && (
                        <span className="font-mono text-[12px] bg-[var(--iw-surface)] border border-[var(--iw-danger)]/35 text-[var(--iw-danger-fg)] px-2 py-0.5 rounded">
                          รหัส: {previewError.code}
                        </span>
                      )}
                      {previewError.requestId && (
                        <span className="font-mono text-[12px] bg-[var(--iw-surface)] border border-[var(--iw-danger)]/35 text-[var(--iw-danger-fg)] px-2 py-0.5 rounded">
                          Request ID: {previewError.requestId}
                        </span>
                      )}
                    </div>
                    <p className="break-words">{previewError.message}</p>
                  </div>
                </div>
              )}

              {/* ตารางสรุปผลการตรวจสอบ Preview */}
              {previewData ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                    <div className="p-3.5 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)] shadow-2xs">
                      <div className="text-[12px] text-[var(--iw-text-muted)] font-medium">
                        รายการที่ตรวจสอบทั้งหมด
                      </div>
                      <div className="text-[20px] font-bold font-mono tabular-nums text-[var(--iw-text)] mt-0.5">
                        {previewData.summary.totalRequested.toLocaleString('th-TH')} รายการ
                      </div>
                    </div>

                    <div className="p-3.5 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-success)]/40 shadow-2xs">
                      <div className="text-[12px] text-[var(--iw-success-fg)] font-semibold">
                        พร้อมดำเนินการ
                      </div>
                      <div className="text-[20px] font-bold font-mono tabular-nums text-[var(--iw-success-fg)] mt-0.5">
                        {previewData.summary.readyCount.toLocaleString('th-TH')} รายการ
                      </div>
                    </div>

                    <div className="p-3.5 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-warning)]/40 shadow-2xs">
                      <div className="text-[12px] text-[var(--iw-warning-fg)] font-semibold">
                        กะซ้ำที่มีอยู่แล้ว
                      </div>
                      <div className="text-[20px] font-bold font-mono tabular-nums text-[var(--iw-warning-fg)] mt-0.5">
                        {previewData.summary.duplicateCount.toLocaleString('th-TH')} รายการ
                      </div>
                    </div>

                    <div className="p-3.5 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-warning)]/40 shadow-2xs">
                      <div className="text-[12px] text-[var(--iw-warning-fg)] font-semibold">
                        เวลาทับซ้อน / ข้ามวัน
                      </div>
                      <div className="text-[20px] font-bold font-mono tabular-nums text-[var(--iw-warning-fg)] mt-0.5">
                        {previewData.summary.overlapCount.toLocaleString('th-TH')} รายการ
                      </div>
                    </div>

                    <div className="p-3.5 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)] shadow-2xs">
                      <div className="text-[12px] text-[var(--iw-primary-deep)] font-semibold">
                        {bulkOperationMode === 'REPLACE_SHIFTS'
                          ? 'ช่องที่จะถูกแทนที่กะเดิม'
                          : bulkOperationMode === 'CLEAR_ALL_SHIFTS'
                            ? 'ช่องที่จะตั้งเป็นไม่มีเวร'
                            : bulkOperationMode === 'REMOVE_SELECTED_SHIFTS'
                              ? 'ไม่พบกะเดิมให้ลบ'
                              : 'ขัดแย้ง / ถูกข้าม'}
                      </div>
                      <div className="text-[20px] font-bold font-mono tabular-nums text-[var(--iw-primary-deep)] mt-0.5">
                        {bulkOperationMode === 'REPLACE_SHIFTS'
                          ? `${(previewData.summary.replaceAffectedCells || 0).toLocaleString('th-TH')} วัน-คน`
                          : bulkOperationMode === 'CLEAR_ALL_SHIFTS'
                            ? `${(previewData.summary.clearAffectedCells || 0).toLocaleString('th-TH')} วัน-คน`
                            : bulkOperationMode === 'REMOVE_SELECTED_SHIFTS'
                              ? `${(previewData.summary.notAssignedCount || 0).toLocaleString('th-TH')} รายการ`
                              : `${previewData.summary.conflictCount.toLocaleString('th-TH')} รายการ`}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="inline-flex flex-wrap items-center p-1 bg-[var(--iw-surface)] border border-[var(--iw-border)] rounded-lg self-start gap-1">
                      <button
                        type="button"
                        onClick={() => setPreviewFilterTab('ALL')}
                        className={`px-3 py-1 rounded-md text-[12.5px] font-semibold ${
                          previewFilterTab === 'ALL'
                            ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
                            : 'text-[var(--iw-text-muted)] hover:text-[var(--iw-text)]'
                        }`}
                      >
                        ทั้งหมด ({previewData.items.length.toLocaleString('th-TH')})
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewFilterTab('READY')}
                        className={`px-3 py-1 rounded-md text-[12.5px] font-semibold ${
                          previewFilterTab === 'READY'
                            ? 'bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)]'
                            : 'text-[var(--iw-text-muted)] hover:text-[var(--iw-text)]'
                        }`}
                      >
                        พร้อมดำเนินการ ({previewData.summary.readyCount.toLocaleString('th-TH')})
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewFilterTab('CONFLICT')}
                        className={`px-3 py-1 rounded-md text-[12.5px] font-semibold ${
                          previewFilterTab === 'CONFLICT'
                            ? 'bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)]'
                            : 'text-[var(--iw-text-muted)] hover:text-[var(--iw-text)]'
                        }`}
                      >
                        ขัดแย้ง / ข้าม (
                        {(previewData.items.length - previewData.summary.readyCount).toLocaleString('th-TH')})
                      </button>
                    </div>

                    <div className="text-[12.5px] text-[var(--iw-text-muted)]">
                      {bulkOperationMode === 'CLEAR_ALL_SHIFTS' ? (
                        <strong className="text-[var(--iw-danger-fg)]">โหมด: ลบกะทั้งหมด (ตั้งเป็นไม่มีเวร)</strong>
                      ) : (
                        <>
                          กะที่เลือก ({((previewData.shiftSnapshots || []).length || 1).toLocaleString('th-TH')} กะ):{' '}
                          <strong className="text-[var(--iw-primary-deep)]">
                            {(previewData.shiftSnapshots && previewData.shiftSnapshots.length > 0
                              ? previewData.shiftSnapshots
                              : previewData.shiftSnapshot
                                ? [previewData.shiftSnapshot]
                                : []
                            )
                              .map(
                                (sn: any) =>
                                  `${formatCleanShiftName(sn.shiftName)} (${sn.startTime}–${sn.endTime})`
                              )
                              .join(', ')}
                          </strong>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="bg-[var(--iw-surface)] border border-[var(--iw-border)] rounded-xl overflow-hidden shadow-2xs">
                    <div className="max-h-72 overflow-y-auto overflow-x-auto">
                      <table className="w-full min-w-[640px] text-left border-collapse text-[13px]">
                        <thead className="sticky top-0 bg-[var(--iw-primary-soft)] border-b border-[var(--iw-border)] text-[var(--iw-text)]">
                          <tr>
                            <th className="py-2.5 px-3.5 font-semibold">วันที่ปฏิบัติงาน</th>
                            <th className="py-2.5 px-3.5 font-semibold">บุคลากร · กลุ่มงาน</th>
                            <th className="py-2.5 px-3.5 font-semibold">กะที่ดำเนินการ</th>
                            <th className="py-2.5 px-3.5 font-semibold">สถานะและเหตุผล</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--iw-border)]">
                          {filteredPreviewItems.map((item, idx) => {
                            const displayShiftName =
                              item.shiftName || previewData.shiftSnapshot?.shiftName;
                            const displayStart =
                              item.startTime || previewData.shiftSnapshot?.startTime;
                            const displayEnd = item.endTime || previewData.shiftSnapshot?.endTime;
                            const iconKind = displayShiftName
                              ? classifyShiftIconKind({
                                  shiftCode: item.shiftCode || previewData.shiftSnapshot?.shiftCode,
                                  shiftName: displayShiftName,
                                  startTime: displayStart,
                                  endTime: displayEnd,
                                  isCrossMidnight: item.isCrossMidnight,
                                })
                              : null;

                            return (
                              <tr
                                key={`${item.personId}-${item.workDate}-${item.shiftId ?? 'clear'}-${idx}`}
                                className={
                                  item.status === 'READY'
                                    ? 'bg-[var(--iw-surface)]'
                                    : 'bg-[var(--iw-warning-soft)]/50'
                                }
                              >
                                <td className="py-2.5 px-3.5 font-mono tabular-nums font-semibold text-[var(--iw-text)] whitespace-nowrap">
                                  {formatThaiDate(item.workDate)}
                                </td>
                                <td className="py-2.5 px-3.5">
                                  <span className="font-bold text-[var(--iw-text)]">{item.fullName}</span>{' '}
                                  <span className="text-[12px] font-mono text-[var(--iw-text-muted)]">
                                    ({item.personId}) · {item.departmentName}
                                  </span>
                                </td>
                                <td className="py-2.5 px-3.5 text-[var(--iw-text)] whitespace-nowrap">
                                  {bulkOperationMode === 'CLEAR_ALL_SHIFTS' ? (
                                    <span className="font-semibold text-[var(--iw-danger-fg)]">
                                      ลบทุกกะ (ตั้งเป็นไม่มีเวร)
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1.5">
                                      {iconKind && renderShiftIcon(iconKind, 'w-3.5 h-3.5')}
                                      <span className="font-semibold">
                                        {formatCleanShiftName(displayShiftName)}
                                      </span>
                                      <span className="font-mono text-[12px] text-[var(--iw-text-muted)]">
                                        ({displayStart}–{displayEnd} น.)
                                      </span>
                                    </span>
                                  )}
                                </td>
                                <td className="py-2.5 px-3.5">
                                  {item.status === 'READY' ? (
                                    <span className="text-[var(--iw-success-fg)] font-semibold">
                                      {bulkOperationMode === 'CLEAR_ALL_SHIFTS'
                                        ? item.existingOnDateCount && item.existingOnDateCount > 0
                                          ? `พร้อมลบกะเดิม ${item.existingOnDateCount} กะ และตั้งเป็นไม่มีเวร`
                                          : 'พร้อมตั้งเป็นไม่มีเวร (คงสถานะไม่สร้างกะอัตโนมัติ)'
                                        : bulkOperationMode === 'REMOVE_SELECTED_SHIFTS'
                                          ? 'พบกะนี้ในระบบ พร้อมลบออก'
                                          : bulkOperationMode === 'REPLACE_SHIFTS' &&
                                              item.existingOnDateCount &&
                                              item.existingOnDateCount > 0
                                            ? `พร้อมบันทึก (จะแทนที่กะเดิม ${item.existingOnDateCount} กะในวันนี้)`
                                            : 'พร้อมบันทึก (ไม่มีเวรซ้ำหรือเวลาทับซ้อน)'}
                                    </span>
                                  ) : (
                                    <div className="text-[var(--iw-warning-fg)] font-semibold">
                                      <span>
                                        {item.status === 'DUPLICATE_SAME_SHIFT'
                                          ? 'มีเวรนี้อยู่แล้ว: '
                                          : item.status === 'NOT_ASSIGNED'
                                            ? 'ไม่พบกะเดิม: '
                                            : 'เวลาทับซ้อน: '}
                                        {item.conflictMessage}
                                      </span>
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-[var(--iw-surface)] border border-dashed border-[var(--iw-border)] text-center text-[13.5px] text-[var(--iw-text-muted)]">
                  เลือกบุคลากร ({filteredPersonSelectionMeta.uniqueSelectedTotalCount.toLocaleString('th-TH')} คน) ·{' '}
                  {bulkOperationMode === 'CLEAR_ALL_SHIFTS'
                    ? 'ล้างทุกกะ'
                    : `กะที่เลือก (${selectedShiftIds.length.toLocaleString('th-TH')} กะ)`}{' '}
                  · วันที่ ({effectiveSelectedDates.length.toLocaleString('th-TH')} วัน) แล้วกดปุ่ม{' '}
                  <strong className="text-[var(--iw-primary-deep)]">“1. ตรวจสอบ Preview ก่อนบันทึก”</strong>{' '}
                  เพื่อดูผลกระทบและความซ้ำซ้อนก่อนยืนยัน
                </div>
              )}
            </div>
          </section>

          <StickyActionBar
            open={
              selectedPersonIds.length > 0 ||
              selectedShiftIds.length > 0 ||
              bulkOperationMode === 'CLEAR_ALL_SHIFTS'
            }
            dirtyCount={selectedPersonIds.length}
            message={`เลือก ${selectedPersonIds.length.toLocaleString('th-TH')} คน · ${
              bulkOperationMode === 'CLEAR_ALL_SHIFTS'
                ? 'ล้างกะทั้งหมด'
                : `${selectedShiftIds.length.toLocaleString('th-TH')} กะ`
            } · ${effectiveSelectedDates.length.toLocaleString('th-TH')} วัน`}
            cancelLabel="กลับหน้าตารางเวร"
            onCancel={() => setActiveTab('ROSTER')}
            extraActions={
              <button
                type="button"
                onClick={handleRunConflictPreview}
                disabled={previewLoading || submittingBulk}
                className="ent-btn-secondary h-9 text-[12.5px] px-3 whitespace-nowrap"
              >
                <FileCheck2 className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                <span>{previewLoading ? 'กำลังตรวจ Preview...' : '1. ตรวจสอบ Preview'}</span>
              </button>
            }
            confirmLabel={
              submittingBulk
                ? 'กำลังบันทึก...'
                : previewData
                  ? `2. ยืนยัน (${previewData.summary.readyCount.toLocaleString('th-TH')} รายการ)`
                  : '2. ยืนยันดำเนินการ'
            }
            loading={submittingBulk}
            disabled={
              submittingBulk ||
              previewLoading ||
              hasSameDayClientShiftOverlap ||
              Boolean(previewError) ||
              !previewData ||
              previewData.summary.readyCount === 0 ||
              ((bulkOperationMode === 'ADD_SHIFTS' ||
                bulkOperationMode === 'REPLACE_SHIFTS') &&
                conflictStrategy === 'ABORT_ON_CONFLICT' &&
                previewData.summary.conflictCount > 0)
            }
            onConfirm={handleRequestConfirmBulkAssign}
            testId="shifts-assign-sticky-bar"
          />
        </div>
      )}

      {/* =====================================================================
          หน้าจอที่ 3: แม่แบบกะทำงาน (SHIFT TEMPLATES MANAGEMENT)
          แสดงชื่อกะและเวลาเพียงครั้งเดียว ไม่แสดงรหัสและข้อความเวลาซ้ำซ้อน
         ===================================================================== */}
      {activeTab === 'TEMPLATES' && (
        <div className="space-y-5">
          {/* นโยบายรูปแบบการทำงานแบบลำดับชั้น (โรงพยาบาล > หน่วยงาน > รายบุคคล) */}
          <WorkSchedulePolicyPanel
            canEdit={canEditShifts}
            departments={departments}
            personnel={personnel}
            shifts={shifts}
            onPolicyChanged={loadData}
          />

          <div className="ent-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative w-full sm:max-w-md">
              <Search className="w-4 h-4 text-[var(--iw-text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={templateSearch}
                onChange={(e) => setTemplateSearch(e.target.value)}
                placeholder="ค้นหาชื่อแม่แบบกะทำงาน หรือรหัสกะ..."
                className="ent-input ent-input-with-icon pr-3 w-full"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-[13px] text-[var(--iw-text-muted)] tabular-nums">
                แสดง {filteredShifts.length.toLocaleString('th-TH')} จาก {shifts.length.toLocaleString('th-TH')} แม่แบบกะ
              </span>
              {canEditShifts && (
                <button
                  type="button"
                  onClick={openCreateShiftModal}
                  className="ent-btn-primary whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  <span>เพิ่มแม่แบบกะ</span>
                </button>
              )}
            </div>
          </div>

          {/* รายการแม่แบบกะทำงานแบบอ่านง่าย ไม่แสดงเวลาซ้ำซ้อน */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredShifts.map((s) => {
              const isCross = Number(s.is_cross_midnight) === 1;
              const isActive = Number(s.is_active ?? 1) === 1;
              const defaultTypes: Array<{
                personnelTypeCode?: string;
                personnelTypeName?: string;
                personnel_type_code?: string;
                personnel_type_name?: string;
              }> = Array.isArray(s.default_personnel_types) ? s.default_personnel_types : [];
              const isRealDefault = Number(s.is_default ?? 0) === 1 && defaultTypes.length > 0;
              const cleanName = formatCleanShiftName(s.shift_name);
              const categoryText =
                SHIFT_CATEGORY_LABELS[String(s.shift_category || '').toUpperCase()] ||
                s.shift_category ||
                'เวรปฏิบัติงาน';
              return (
                <div
                  key={s.id}
                  className={`his-surface p-5 flex flex-col justify-between space-y-4 transition-colors ${
                    isRealDefault
                      ? 'border-[var(--iw-primary)]/60 hover:border-[var(--iw-primary)]'
                      : 'hover:border-[var(--iw-primary)]/50'
                  }`}
                >
                  {/* หัวการ์ด: ชื่อกะเด่นชัด + ตัวบ่งชี้กะเริ่มต้นจากฐานข้อมูลจริง */}
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0">
                        <h3 className="text-[16.5px] font-bold text-[var(--iw-text)] leading-snug">
                          {cleanName}
                        </h3>
                        {isRealDefault && (
                          <StatusBadge
                            tone="brand"
                            icon={<Star className="w-3.5 h-3.5 fill-current" aria-hidden="true" />}
                          >
                            กะเริ่มต้น
                          </StatusBadge>
                        )}
                      </div>
                      <StatusBadge
                        tone={isCross ? 'info' : 'success'}
                        icon={
                          isCross ? (
                            <Moon className="w-3.5 h-3.5" aria-hidden="true" />
                          ) : (
                            <Sun className="w-3.5 h-3.5" aria-hidden="true" />
                          )
                        }
                      >
                        {isCross ? 'เวรข้ามวัน' : 'ภายในวัน'}
                      </StatusBadge>
                    </div>

                    <div className="text-[19px] font-bold font-mono tabular-nums text-[var(--iw-primary-deep)]">
                      {s.start_time}–{s.end_time} น.
                    </div>

                    <div className="text-[12.5px] text-[var(--iw-text-muted)]">
                      รหัสกะ: <span className="font-mono text-[var(--iw-text)] font-medium">{s.shift_code}</span> ·{' '}
                      {categoryText}
                    </div>

                    {isRealDefault && (
                      <div className="rounded-lg bg-[var(--iw-primary-soft)] border border-[var(--iw-border-strong)] px-3 py-2 text-[12px] text-[var(--iw-primary-deep)]">
                        <span className="font-semibold">กะเริ่มต้นสำหรับ:</span>{' '}
                        <span>
                          {defaultTypes
                            .map((dt) => dt.personnelTypeName || dt.personnel_type_name || dt.personnelTypeCode)
                            .join(', ')}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* รายละเอียด 5 รายการ */}
                  <div className="pt-3 border-t border-[var(--iw-border)] space-y-1.5 text-[13.5px]">
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--iw-text-muted)]">เวลาเริ่มงาน</span>
                      <span className="font-mono font-semibold text-[var(--iw-text)] tabular-nums">
                        {s.start_time} น.
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--iw-text-muted)]">เวลาเลิกงาน</span>
                      <span className="font-mono font-semibold text-[var(--iw-text)] tabular-nums">
                        {s.end_time} น. {isCross ? '(วันถัดไป)' : ''}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--iw-text-muted)]">เวลาผ่อนผันการมาสาย</span>
                      <span className="font-mono font-semibold text-[var(--iw-success-fg)] tabular-nums">
                        {s.grace_minutes} นาที
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--iw-text-muted)]">เวลาตัดรอบสแกน</span>
                      <span className="font-mono font-semibold text-[var(--iw-warning-fg)] tabular-nums">
                        {s.cutoff_time} น.
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--iw-text-muted)]">สถานะเปิดใช้งาน</span>
                      <StatusBadge tone={isActive ? 'success' : 'neutral'} dot>
                        {isActive ? 'เปิดใช้งาน' : 'ปิดใช้งาน'}
                      </StatusBadge>
                    </div>
                  </div>

                  <div className="pt-2 space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          openAssignWorkspace({
                            method: 'SINGLE_PERSON',
                            shiftId: Number(s.id),
                          })
                        }
                        className="ent-btn-soft h-9 px-3 text-[12.5px]"
                      >
                        <User className="w-3.5 h-3.5" />
                        <span>จัดเวรรายบุคคล</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          openAssignWorkspace({
                            method: 'MULTI_PERSON',
                            shiftId: Number(s.id),
                          })
                        }
                        className="ent-btn-primary h-9 px-3 text-[12.5px]"
                      >
                        <Users className="w-3.5 h-3.5" />
                        <span>จัดเวรหลายคน</span>
                      </button>
                    </div>

                    {canEditShifts && (
                      <div className="grid grid-cols-2 gap-2 pt-1.5 border-t border-[var(--iw-border)]">
                        <button
                          type="button"
                          onClick={() => openEditShiftModal(s)}
                          className="ent-btn-secondary h-8 px-2.5 text-[12px]"
                        >
                          <Edit3 className="w-3.5 h-3.5 text-[var(--iw-primary-deep)]" />
                          <span>แก้ไขแม่แบบกะ</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRequestToggleShiftActive(s)}
                          className={`h-8 px-2.5 rounded-lg border text-[12px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${
                            isActive
                              ? 'border-[var(--iw-border)] bg-[var(--iw-surface)] hover:bg-[var(--iw-danger-soft)] hover:border-[var(--iw-danger)]/35 text-[var(--iw-text-muted)] hover:text-[var(--iw-danger-fg)]'
                              : 'border-[var(--iw-success)]/35 bg-[var(--iw-success-soft)] hover:bg-[var(--iw-success-soft)]/80 text-[var(--iw-success-fg)]'
                          }`}
                        >
                          <Power className="w-3.5 h-3.5" />
                          <span>{isActive ? 'ปิดใช้งาน' : 'เปิดใช้งาน'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* =================================================================
              ส่วนที่ 3.2: กะเริ่มต้นตามประเภทบุคลากร (จุดเดียวในการกำหนด Default Shift)
             ================================================================= */}
          <div className="his-surface p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--iw-border)] pb-4">
              <div>
                <div className="text-[12px] font-semibold text-[var(--iw-primary-deep)]">
                  กะเริ่มต้นตามประเภทบุคลากร (Default Shift by Personnel Type)
                </div>
                <h3 className="text-[17px] font-bold text-[var(--iw-text)]">
                  กำหนดกะเริ่มต้นและวันทำงานของแต่ละประเภทบุคลากร (จุดเดียวไม่ซ้ำซ้อน)
                </h3>
                <p className="text-[13px] text-[var(--iw-text-muted)] mt-0.5 leading-relaxed">
                  ลำดับการตัดสินกะ: 1) ตารางเวรรายบุคคล → 2) วันหยุดราชการ/วันหยุดเฉพาะบุคคล/การยกเลิกเวร → 3) กะเริ่มต้นตามประเภทบุคลากรในวันทำงานที่กำหนด → 4) ยังไม่กำหนดกะ (ไม่ถือเป็น NO_SCAN หรือ LATE)
                </p>
              </div>
              {canEditShifts && (
                <button
                  type="button"
                  onClick={() => setShowAddRuleForm((v) => !v)}
                  className="ent-btn-primary shrink-0"
                >
                  <Plus className="w-4 h-4" />
                  <span>{showAddRuleForm ? 'ปิดฟอร์มเพิ่มประเภทบุคลากร' : 'เพิ่มประเภทบุคลากรใหม่'}</span>
                </button>
              )}
            </div>

            {showAddRuleForm && (
              <form
                onSubmit={handleCreateRule}
                className="p-4 rounded-xl bg-[var(--iw-primary-soft)] border border-[var(--iw-border)] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end"
              >
                <div>
                  <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                    รหัสประเภท <RequiredMark />
                  </label>
                  <input
                    type="text"
                    required
                    value={newRuleCode}
                    onChange={(e) => setNewRuleCode(e.target.value)}
                    placeholder="เช่น CONTRACT_EMP"
                    className="ent-input w-full h-9 text-[13px] font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                    ชื่อประเภทบุคลากร <RequiredMark />
                  </label>
                  <input
                    type="text"
                    required
                    value={newRuleName}
                    onChange={(e) => setNewRuleName(e.target.value)}
                    placeholder="เช่น ลูกจ้างเหมาบริการ"
                    className="ent-input w-full h-9 text-[13px]"
                  />
                </div>
                <div className="lg:col-span-2">
                  <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                    แม่แบบกะเริ่มต้น (เลือกได้หรือเว้นว่าง)
                  </label>
                  <select
                    value={newRuleDefaultShiftId}
                    onChange={(e) => setNewRuleDefaultShiftId(e.target.value)}
                    className="ent-input w-full h-9 px-2.5 text-[13px]"
                  >
                    <option value="">-- ไม่กำหนดกะเริ่มต้น --</option>
                    {shifts
                      .filter((s) => Number(s.is_active ?? 1) === 1)
                      .map((s) => (
                        <option key={s.id} value={String(s.id)}>
                          {formatCleanShiftName(s.shift_name)} ({s.shift_code}) · {s.start_time}–{s.end_time} น.
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                    วันทำงาน / วันที่มีผล
                  </label>
                  <div className="flex items-center gap-1">
                    <select
                      disabled={!newRuleDefaultShiftId}
                      value={newRuleDefaultWorkdays}
                      onChange={(e) => setNewRuleDefaultWorkdays(e.target.value)}
                      className="ent-input w-full h-9 px-2 text-[12px] disabled:opacity-50"
                    >
                      {WORKDAY_PRESETS.map((p) => (
                        <option key={p.key} value={p.csv}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="date"
                      value={newRuleEffectiveFrom}
                      onChange={(e) => setNewRuleEffectiveFrom(e.target.value)}
                      className="ent-input w-32 h-9 px-2 text-[12px] font-mono"
                    />
                  </div>
                </div>
                <div>
                  <button
                    type="submit"
                    disabled={ruleSaving}
                    className="ent-btn-primary w-full h-9"
                  >
                    {ruleSaving ? 'กำลังบันทึก...' : 'บันทึกประเภทบุคลากร'}
                  </button>
                </div>
              </form>
            )}

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[13.5px]">
                <thead>
                  <tr className="border-b border-[var(--iw-border)] bg-[var(--iw-surface-2)] text-[var(--iw-text)]">
                    <th className="py-2.5 px-3 font-semibold">ประเภทบุคลากร</th>
                    <th className="py-2.5 px-3 font-semibold">รหัส</th>
                    <th className="py-2.5 px-3 font-semibold">กะเริ่มต้นที่ใช้งานอยู่</th>
                    <th className="py-2.5 px-3 font-semibold">วันทำงานที่มีผล</th>
                    <th className="py-2.5 px-3 font-semibold">วันที่มีผลบังคับใช้</th>
                    <th className="py-2.5 px-3 font-semibold">สถานะ</th>
                    {canEditShifts && (
                      <th className="py-2.5 px-3 font-semibold text-right">การจัดการ</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--iw-border)]">
                  {personnelTypeRules.map((r) => {
                    const active = Number(r.is_active ?? 1) === 1;
                    const linkedShiftId =
                      r.default_shift_id != null && Number(r.default_shift_id) > 0
                        ? Number(r.default_shift_id)
                        : null;
                    const linkedShiftName = r.default_shift_name
                      ? formatCleanShiftName(r.default_shift_name)
                      : null;
                    const linkedShiftCode = r.default_shift_code
                      ? String(r.default_shift_code)
                      : null;
                    const startDisplay = String(r.default_shift_start_time || '').trim();
                    const endDisplay = String(r.default_shift_end_time || '').trim();
                    const graceDisplay = r.default_shift_grace_minutes ?? r.default_grace_minutes ?? 15;
                    const workdaysDisplay = linkedShiftId
                      ? formatDefaultWorkdaysThai(r.default_workdays)
                      : '—';

                    return (
                      <tr key={r.id} className="hover:bg-[var(--iw-surface-hover)] transition-colors">
                        <td className="py-3 px-3 font-bold text-[var(--iw-text)]">
                          {r.personnel_type_name}
                        </td>
                        <td className="py-3 px-3 font-mono text-[12.5px] text-[var(--iw-text-muted)]">
                          {r.personnel_type_code}
                        </td>
                        <td className="py-3 px-3">
                          {linkedShiftId && linkedShiftName ? (
                            <div className="space-y-0.5">
                              <div className="font-semibold text-[var(--iw-primary-deep)] inline-flex items-center gap-1.5">
                                <Star className="w-3.5 h-3.5 text-[var(--iw-primary)] fill-current shrink-0" aria-hidden="true" />
                                <span>{linkedShiftName}</span>
                                {linkedShiftCode && (
                                  <span className="font-mono text-[11.5px] text-[var(--iw-text-muted)] font-normal">
                                    ({linkedShiftCode})
                                  </span>
                                )}
                              </div>
                              {startDisplay && endDisplay && (
                                <div className="font-mono tabular-nums text-[12px] text-[var(--iw-text-secondary)]">
                                  {startDisplay}–{endDisplay} น. · ผ่อนผัน {graceDisplay} นาที
                                </div>
                              )}
                            </div>
                          ) : (
                            <StatusBadge tone="warning" dot>
                              ยังไม่กำหนดกะเริ่มต้น
                            </StatusBadge>
                          )}
                        </td>
                        <td className="py-3 px-3 text-[13px] font-medium text-[var(--iw-text)]">
                          {linkedShiftId ? (
                            <span className="inline-flex items-center gap-1.5 text-[var(--iw-primary-deep)] font-semibold">
                              <CalendarDays className="w-3.5 h-3.5 text-[var(--iw-primary)] shrink-0" aria-hidden="true" />
                              <span>{workdaysDisplay}</span>
                            </span>
                          ) : (
                            <span className="text-[var(--iw-text-muted)]">—</span>
                          )}
                        </td>
                        <td className="py-3 px-3 font-mono text-[12.5px] text-[var(--iw-text-muted)]">
                          {formatThaiDate(String(r.effective_from || '2026-01-01').slice(0, 10))}
                        </td>
                        <td className="py-3 px-3">
                          <StatusBadge tone={active ? 'success' : 'neutral'} dot>
                            {active ? 'เปิดใช้งาน' : 'ปิดใช้งาน'}
                          </StatusBadge>
                        </td>
                        {canEditShifts && (
                          <td className="py-3 px-3 text-right whitespace-nowrap space-x-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingRule({ ...r })}
                              className="ent-btn-soft h-8 px-3 text-[12px]"
                            >
                              <ArrowRightLeft className="w-3.5 h-3.5" />
                              <span>แก้ไขกะเริ่มต้น</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmToggleRuleTarget(r)}
                              className="ent-btn-secondary h-8 px-2.5 text-[12px]"
                            >
                              {active ? 'ปิดใช้งาน' : 'เปิดใช้งาน'}
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          หน้าจอที่ 4: ปฏิทินวันหยุดโรงพยาบาลและข้อยกเว้น (B1)
         ===================================================================== */}
      {activeTab === 'HOLIDAYS' && (
        <HospitalHolidaysTab
          canEdit={canEditShifts}
          isAdmin={userRole === 'ADMIN'}
          departments={departments}
          personnel={personnel}
          onHolidaysChanged={loadData}
        />
      )}

      {activeTab === 'SUBMISSIONS_HR' && (
        <HrShiftSubmissionsWorkspace
          selectedMonth={selectedMonth}
          onMonthChange={(m) => {
            setSelectedMonth(m);
            setRosterPersonPage(1);
          }}
          onShiftsConfirmed={() => void loadData()}
        />
      )}

      {/* =====================================================================
          DIALOG 1: หน้าต่างตรวจสอบรายละเอียด Snapshot ของเวรรายรายการ
         ===================================================================== */}
      <SharedModal
        open={Boolean(inspectTarget)}
        onClose={() => setInspectTarget(null)}
        kickerText="รายละเอียดตารางเวรและค่า Snapshot ที่บันทึกไว้"
        title={
          inspectTarget
            ? `ตารางเวรวันที่ ${formatThaiDate(inspectTarget.work_date)} — ${inspectTarget.full_name}`
            : 'รายละเอียดตารางเวร'
        }
        maxWidthClass="max-w-lg"
        footer={
          inspectTarget ? (
            <div className="flex flex-wrap items-center justify-between gap-2 w-full">
              <button
                type="button"
                onClick={() => {
                  const target = inspectTarget;
                  setInspectTarget(null);
                  openAssignWorkspace({
                    method: 'SINGLE_PERSON',
                    personId: String(target.person_id).trim(),
                    workDate: String(target.work_date).slice(0, 10),
                  });
                }}
                className="ent-btn-soft h-10 px-3.5 text-[13px]"
              >
                <Plus className="w-4 h-4" />
                <span>เพิ่มกะอื่นในวันนี้</span>
              </button>

              {inspectTarget.status === 'ACTIVE' && (
                <button
                  type="button"
                  onClick={() => {
                    const target = inspectTarget;
                    setInspectTarget(null);
                    setCancelTarget(target);
                  }}
                  className="ent-btn-danger h-10 px-4 text-[13.5px]"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>ยกเลิกตารางเวรนี้ (Soft Cancel)</span>
                </button>
              )}
            </div>
          ) : undefined
        }
      >
        {inspectTarget && (
          <div className="space-y-4 text-[14px]">
            <div className="p-4 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[var(--iw-text-muted)]">บุคลากร:</span>
                <span className="font-bold text-[var(--iw-text)]">
                  {inspectTarget.full_name} ({inspectTarget.person_id})
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--iw-text-muted)]">กลุ่มงาน/แผนก:</span>
                <span className="font-medium text-[var(--iw-text)]">{inspectTarget.department_name}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--iw-text-muted)]">วันที่ปฏิบัติงาน:</span>
                <span className="font-mono font-bold text-[var(--iw-text)]">
                  {formatThaiDate(inspectTarget.work_date)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--iw-text-muted)]">ชื่อกะ (Snapshot):</span>
                <span className="font-bold text-[var(--iw-primary-deep)]">
                  {formatCleanShiftName(inspectTarget.snapshot_shift_name)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--iw-text-muted)]">รหัสกะ:</span>
                <span className="font-mono text-[var(--iw-text)]">{inspectTarget.snapshot_shift_code}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--iw-text-muted)]">เวลาเริ่ม–เลิกงาน:</span>
                <span className="font-mono font-bold text-[var(--iw-text)] tabular-nums">
                  {inspectTarget.snapshot_start_time}–{inspectTarget.snapshot_end_time} น.
                  {Number(inspectTarget.snapshot_is_cross_midnight) === 1
                    ? ' (ข้ามเที่ยงคืน +1 วัน)'
                    : ''}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--iw-text-muted)]">เวลาผ่อนผันการมาสาย:</span>
                <span className="font-mono text-[var(--iw-success-fg)] font-semibold">
                  {inspectTarget.snapshot_grace_minutes} นาที
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--iw-text-muted)]">เวลาตัดรอบสแกน:</span>
                <span className="font-mono text-[var(--iw-warning-fg)] font-semibold">
                  {inspectTarget.snapshot_cutoff_time} น.
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--iw-text-muted)]">ผู้มอบหมายเวร:</span>
                <span className="font-mono text-[var(--iw-text)]">{inspectTarget.assigned_by || '-'}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--iw-text-muted)]">สถานะปัจจุบัน:</span>
                <span
                  className={`font-bold ${
                    inspectTarget.status === 'ACTIVE'
                      ? 'text-[var(--iw-success-fg)]'
                      : 'text-[var(--iw-danger-fg)]'
                  }`}
                >
                  {inspectTarget.status === 'ACTIVE' ? 'ใช้งานปกติ (ACTIVE)' : 'ยกเลิกแล้ว (CANCELLED)'}
                </span>
              </div>
            </div>
          </div>
        )}
      </SharedModal>

      {/* =====================================================================
          DIALOG 2: หน้าต่างยืนยันการยกเลิกตารางเวรแบบบันทึกประวัติ (Soft Cancel)
         ===================================================================== */}
      <SharedModal
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        kickerText="การยกเลิกตารางเวรพร้อมบันทึกประวัติการตรวจสอบ"
        title={`ยืนยันการยกเลิกตารางเวร #${cancelTarget?.id || ''}`}
        maxWidthClass="max-w-lg"
      >
        {cancelTarget && (
          <form onSubmit={handleConfirmCancelAssignment} className="space-y-4 text-[14px]">
            <div className="p-4 bg-[var(--iw-surface-2)] rounded-xl border border-[var(--iw-border)] space-y-1">
              <div className="font-bold text-[15px] text-[var(--iw-text)]">
                {cancelTarget.full_name} ({cancelTarget.person_id})
              </div>
              <div className="text-[var(--iw-text-muted)]">
                วันที่เวร: {formatThaiDate(cancelTarget.work_date)} · กะ:{' '}
                {formatCleanShiftName(cancelTarget.snapshot_shift_name)} (
                {cancelTarget.snapshot_start_time}–{cancelTarget.snapshot_end_time} น.)
              </div>
            </div>
            <div>
              <label className="block text-[13.5px] font-semibold text-[var(--iw-text)] mb-1.5">
                ระบุเหตุผลการยกเลิกเวร <RequiredMark />
              </label>
              <textarea
                rows={3}
                required
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                className="ent-input w-full h-auto py-2.5 text-[14px]"
              />
            </div>
            <div className="flex justify-end gap-2.5 pt-3 border-t border-[var(--iw-border)]">
              <button
                type="submit"
                className="ent-btn-danger w-full sm:w-auto h-10 px-5 text-[14px]"
              >
                ยืนยันยกเลิกตารางเวร
              </button>
            </div>
          </form>
        )}
      </SharedModal>

      {/* =====================================================================
          DIALOG 3: Quick Single-Person Cell Modal (คลิกช่องของบุคลากร 1 คนในตารางเวร)
         ===================================================================== */}
      <SharedModal
        open={Boolean(quickCellTarget)}
        onClose={closeQuickCellModal}
        kickerText="จัดเวรรายวัน (Quick Daily Shift Cell)"
        title={
          quickCellTarget
            ? `${quickCellTarget.person.full_name} — ${formatThaiDate(quickCellTarget.workDate)}`
            : 'จัดเวรรายวัน'
        }
        maxWidthClass="max-w-xl"
      >
        {quickCellTarget && (() => {
          const effectiveEditable = canEditShifts && Boolean(quickCellData?.canEdit ?? canEditShifts);
          const backendConflicts = quickCellPreview?.conflicts?.map((c) => c.message) || [];
          const allConflictMessages =
            backendConflicts.length > 0 ? backendConflicts : quickCellClientConflicts;
          const hasConflicts = allConflictMessages.length > 0;
          const hasChanges = Boolean(quickCellPreview?.hasChanges);
          const existingTemplateIdSet = new Set(
            (quickCellData?.effectiveShifts || [])
              .filter((e) => !e.isSpecialAssignment && e.templateId !== null)
              .map((e) => Number(e.templateId))
          );

          const canProceedToConfirm =
            effectiveEditable &&
            !quickCellLoading &&
            !quickCellLoadError &&
            !quickCellBusy &&
            !quickCellPreviewLoading &&
            !hasConflicts &&
            Boolean(quickCellPreview) &&
            hasChanges;

          return (
            <div className="space-y-4 text-[13.5px]">
              {/* ส่วนหัว: ชื่อบุคลากร · วันที่ · ประเภทบุคลากร */}
              <div className="p-3.5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-[var(--iw-text)] text-[14.5px]">
                      {quickCellData?.person.full_name || quickCellTarget.person.full_name}
                    </span>{' '}
                    <span className="font-mono text-[12px] text-[var(--iw-text-muted)]">
                      ({quickCellData?.person.person_id || quickCellTarget.person.person_id})
                    </span>
                  </div>
                  <span className="font-mono font-bold text-[var(--iw-primary-deep)] bg-[var(--iw-primary-soft)] border border-[var(--iw-border)] px-2.5 py-0.5 rounded-md text-[12.5px]">
                    {formatThaiDate(quickCellTarget.workDate)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-[var(--iw-text-muted)]">
                  <span>
                    ประเภทบุคลากร:{' '}
                    <strong className="text-[var(--iw-text)]">
                      {quickCellData?.person.personnel_type_name ||
                        quickCellTarget.person.personnel_type_name ||
                        'ไม่ระบุประเภท'}
                    </strong>
                  </span>
                  {quickCellData && (
                    <span
                      className={`text-[11.5px] font-semibold px-2 py-0.5 rounded-md border ${
                        quickCellData.clearedAll
                          ? 'bg-[var(--iw-warning-soft)] border-[var(--iw-warning)]/40 text-[var(--iw-warning-fg)]'
                          : quickCellData.effectiveState === 'WAITING_SCHEDULE'
                            ? 'bg-[var(--iw-primary-soft)] border-dashed border-[var(--iw-primary)] text-[var(--iw-primary-deep)]'
                            : quickCellData.effectiveState === 'WAITING_POLICY' ||
                                quickCellData.effectiveState === 'UNCONFIGURED_DEFAULT_RULE'
                              ? 'bg-[var(--iw-warning-soft)] border-[var(--iw-warning)]/40 text-[var(--iw-warning-fg)]'
                              : quickCellData.effectiveState === 'PUBLIC_HOLIDAY'
                                ? 'bg-[var(--iw-success-soft)] border-[var(--iw-success)]/45 text-[var(--iw-success-fg)]'
                                : quickCellData.effectiveState === 'CUSTOM_ASSIGNED'
                                  ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] text-[var(--iw-primary-deep)]'
                                  : 'bg-[var(--iw-success-soft)] border-dashed border-[var(--iw-success)]/45 text-[var(--iw-success-fg)]'
                      }`}
                    >
                      {quickCellData.clearedAll
                        ? 'สถานะ: ไม่มีเวร (ตั้งใจยกเลิกทุกกะ)'
                        : quickCellData.effectiveState === 'WAITING_SCHEDULE'
                          ? 'โหมดขึ้นเวร: รอจัดเวร'
                          : quickCellData.effectiveState === 'WAITING_POLICY' ||
                              quickCellData.effectiveState === 'UNCONFIGURED_DEFAULT_RULE'
                            ? 'สถานะ: รอตั้งค่านโยบาย'
                            : quickCellData.effectiveState === 'PUBLIC_HOLIDAY'
                              ? 'วันหยุดโรงพยาบาล/ราชการ'
                              : quickCellData.effectiveState === 'CUSTOM_ASSIGNED'
                                ? `กำหนดเวรเอง (${quickCellData.effectiveShifts.length.toLocaleString('th-TH')} กะ)`
                                : 'กะเริ่มต้นตามนโยบาย'}
                    </span>
                  )}
                </div>

                {/* แสดงแหล่งที่มาของนโยบายเวลาทำงานและวันหยุดที่มีผล */}
                {quickCellData?.policySource && (
                  <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t border-[var(--iw-border)] text-[12px] text-[var(--iw-text-secondary)]">
                    <span>
                      นโยบายที่มีผล:{' '}
                      <strong className="text-[var(--iw-primary-deep)]">
                        {quickCellData.policySource.scopeLabelThai}
                      </strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono font-semibold text-[var(--iw-text)]">
                      {quickCellData.policySource.scheduleMode === 'SHIFT'
                        ? 'โหมดขึ้นเวร (SHIFT)'
                        : quickCellData.policySource.scheduleMode === 'FIXED'
                          ? 'โหมดเวลาคงที่ (FIXED)'
                          : quickCellData.policySource.scheduleMode}
                    </span>
                  </div>
                )}
              </div>

              {/* แจ้งเตือนหากปิดงวดบัญชีเวลาแล้ว */}
              {!quickCellLoading && quickCellData?.isPeriodClosed && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/35 text-[var(--iw-danger-fg)] text-[12.5px] flex items-start gap-2"
                >
                  <Lock className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    งวดเดือน{' '}
                    <strong className="font-mono">{quickCellData.closedPeriodYm}</strong>{' '}
                    ปิดรอบบัญชีเวลาแล้ว ไม่สามารถแก้ไขหรือเพิ่ม/ลบตารางเวรในวันนี้ได้ (อ่านอย่างเดียว)
                  </span>
                </div>
              )}

              {/* แสดงข้อมูลวันหยุดที่มีผลกับวันนี้ (PERSON > DEPARTMENT > ALL) */}
              {!quickCellLoading && (quickCellData?.publicHoliday || quickCellData?.scopedHoliday) && (
                <div className="p-3 rounded-xl bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/35 text-[var(--iw-success-fg)] text-[12.5px] flex items-start gap-2">
                  <CalendarDays className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <div>
                    <div className="font-bold">
                      {(quickCellData.scopedHoliday?.holiday_name ||
                        quickCellData.publicHoliday?.holidayName)}
                    </div>
                    <div className="text-[12px] mt-0.5">
                      ขอบเขต: {quickCellData.scopedHoliday?.scope_type || quickCellData.publicHoliday?.scopeType || 'ALL'}
                      {quickCellData.scopedHoliday?.override_policy
                        ? ` · นโยบายวันหยุด: ${quickCellData.scopedHoliday.override_policy}`
                        : ''}
                    </div>
                  </div>
                </div>
              )}

              {/* ข้อความแนะนำกรณียังไม่จัดเวรหรือรอตั้งค่านโยบาย */}
              {!quickCellLoading && quickCellData?.unconfiguredMessage && (
                <div className="p-3 rounded-xl bg-[var(--iw-primary-soft)] border border-[var(--iw-border-strong)] text-[var(--iw-primary-deep)] text-[12.5px] flex items-start gap-2">
                  <Info className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{quickCellData.unconfiguredMessage}</span>
                </div>
              )}

              {/* สถานะกำลังโหลดจาก Backend */}
              {quickCellLoading && (
                <div className="py-10 text-center space-y-2 text-[var(--iw-text-muted)] bg-[var(--iw-surface-2)] rounded-xl border border-[var(--iw-border)]">
                  <RefreshCw className="w-5 h-5 animate-spin mx-auto text-[var(--iw-primary)]" />
                  <div className="text-[13.5px] font-medium">
                    กำลังโหลดข้อมูลกะทำงานล่าสุดจากระบบ...
                  </div>
                </div>
              )}

              {/* โหลดข้อมูลไม่สำเร็จ -> แจ้ง Error และไม่อนุญาตให้บันทึกข้อมูลที่ไม่สมบูรณ์ */}
              {!quickCellLoading && quickCellLoadError && (
                <div
                  role="alert"
                  className="p-4 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/35 text-[var(--iw-danger-fg)] space-y-3"
                >
                  <div className="font-bold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>โหลดข้อมูลตารางเวรไม่สำเร็จ — ไม่สามารถบันทึกได้</span>
                  </div>
                  <p className="text-[13px]">{quickCellLoadError}</p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openQuickCellModal(quickCellTarget.person, quickCellTarget.workDate)}
                      className="ent-btn-primary h-9 px-3.5 text-[12.5px]"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>ลองโหลดใหม่</span>
                    </button>
                    <button
                      type="button"
                      onClick={closeQuickCellModal}
                      className="ent-btn-secondary h-9 px-3.5 text-[12.5px]"
                    >
                      ปิดหน้าต่าง
                    </button>
                  </div>
                </div>
              )}

              {/* เนื้อหาหลักหลังโหลดข้อมูลสำเร็จ */}
              {!quickCellLoading && !quickCellLoadError && quickCellData && (
                <>
                  {/* กะที่ต่อเนื่องจากวันก่อนหน้า (Read-only Info — ไม่แสดงเป็น Checkbox เพื่อไม่ให้ลบกะวันก่อนหน้าโดยไม่ตั้งใจ) */}
                  {quickCellData.carryoverFromPrevDay.length > 0 && (
                    <div className="p-3 rounded-xl bg-[var(--iw-info-soft)] border border-[var(--iw-info)]/35 text-[var(--iw-info-fg)] space-y-1.5">
                      <div className="text-[12.5px] font-bold flex items-center gap-1.5">
                        <Info className="w-4 h-4 shrink-0" />
                        <span>กะที่ต่อเนื่องจากวันก่อนหน้า</span>
                      </div>
                      <div className="space-y-1">
                        {quickCellData.carryoverFromPrevDay.map((co, idx) => {
                          const iconKind = classifyShiftIconKind({
                            shiftCode: co.shiftCode,
                            shiftName: co.shiftName,
                            startTime: co.startTime,
                            endTime: co.endTime,
                            isCrossMidnight: co.isCrossMidnight,
                          });
                          return (
                            <div
                              key={`${co.shiftCode}-${idx}`}
                              className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-info)]/25 text-[12.5px]"
                            >
                              <div className="flex items-center gap-1.5 font-semibold text-[var(--iw-text)]">
                                {renderShiftIcon(iconKind, 'w-3.5 h-3.5')}
                                <span>{formatCleanShiftName(co.shiftName)}</span>
                                <span className="font-mono text-[var(--iw-primary-deep)]">
                                  {co.startTime}–{co.endTime} น.
                                </span>
                              </div>
                              <span className="text-[11.5px] text-[var(--iw-info-fg)] font-medium">
                                กะนี้เริ่มจากวันที่ {formatThaiDate(co.workDate)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                      <p className="text-[11.5px] text-[var(--iw-info-fg)]">
                        หากต้องการแก้ไขกะข้ามวันข้างต้น กรุณาคลิกที่ช่องวันที่เริ่มต้นของกะนั้น
                      </p>
                    </div>
                  )}

                  {/* ขั้นตอนที่ 1: เลือกกะด้วย Checkbox (คลิกวันที่ -> ติ๊กกะ -> บันทึกครั้งเดียว) */}
                  {!quickCellConfirmStep ? (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-bold text-[var(--iw-text)] text-[14px]">
                          เลือกกะที่ต้องการให้มีในวันนี้
                        </div>
                        <span className="font-mono text-[12px] font-bold text-[var(--iw-primary-deep)] bg-[var(--iw-primary-soft)] border border-[var(--iw-border)] px-2 py-0.5 rounded-md tabular-nums">
                          เลือกอยู่ {(quickCellSelectedIds.length + quickCellKeepSpecialIds.length).toLocaleString('th-TH')} กะ
                        </span>
                      </div>

                      {!effectiveEditable && !quickCellData.isPeriodClosed && (
                        <div className="p-2.5 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)] text-[var(--iw-text-muted)] text-[12px]">
                          บัญชีของคุณมีสิทธิ์ดูตารางเวรเท่านั้น ไม่สามารถแก้ไขกะทำงานได้
                        </div>
                      )}

                      {/* รายการแม่แบบกะทั้งหมดจากฐานข้อมูลจริง */}
                      <div className="space-y-2 max-h-72 overflow-y-auto pr-0.5">
                        {quickCellData.availableTemplates.map((tpl) => {
                          const tid = Number(tpl.id);
                          const checked = quickCellSelectedIds.includes(tid);
                          const isCross = Number(tpl.isCrossMidnight) === 1;
                          const isCurrentlyActive = existingTemplateIdSet.has(tid);
                          const iconKind = classifyShiftIconKind({
                            shiftCode: tpl.shiftCode,
                            shiftName: tpl.shiftName,
                            shiftCategory: tpl.shiftCategory,
                            startTime: tpl.startTime,
                            endTime: tpl.endTime,
                            isCrossMidnight: isCross,
                          });

                          return (
                            <label
                              key={tid}
                              className={`p-3 rounded-xl border transition-colors flex items-center gap-3 select-none ${
                                effectiveEditable ? 'cursor-pointer' : 'cursor-default opacity-85'
                              } ${
                                checked
                                  ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)]'
                                  : 'bg-[var(--iw-surface)] border-[var(--iw-border)] hover:border-[var(--iw-primary)]/70'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={!effectiveEditable || quickCellBusy}
                                onChange={() => toggleQuickCellTemplate(tid)}
                                className="w-4 h-4 rounded border-[var(--iw-border-strong)] accent-[var(--iw-primary)] shrink-0"
                              />
                              {renderShiftIcon(iconKind, 'w-4 h-4')}
                              <div className="min-w-0 flex-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="font-bold text-[13.5px] text-[var(--iw-text)] truncate">
                                    {formatCleanShiftName(tpl.shiftName)}
                                  </span>
                                  {isCurrentlyActive && (
                                    <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-[var(--iw-surface)] border border-[var(--iw-border)] text-[var(--iw-primary-deep)]">
                                      กะเดิมวันนี้
                                    </span>
                                  )}
                                </div>
                                <span className="font-mono font-bold text-[12.5px] text-[var(--iw-primary-deep)] tabular-nums shrink-0">
                                  {tpl.startTime}–{tpl.endTime} น.
                                  {isCross ? ' (+1 วัน)' : ''}
                                </span>
                              </div>
                            </label>
                          );
                        })}
                      </div>

                      {/* กรณีพิเศษ: รายการ Assignment ที่ซ้ำ Template เดียวกันหรือแม่แบบถูกปิดใช้งาน (Requirement 6.2) */}
                      {quickCellData.specialExistingAssignments.length > 0 && (
                        <div className="p-3 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/40 space-y-2">
                          <div className="text-[12px] font-bold text-[var(--iw-warning-fg)]">
                            รายการกะเพิ่มเติมที่มีอยู่เดิมในวันนี้ (จัดการแยกรายการเพื่อความปลอดภัย):
                          </div>
                          <div className="space-y-1.5">
                            {quickCellData.specialExistingAssignments.map((sp) => {
                              const aid = Number(sp.assignmentId);
                              const kept = quickCellKeepSpecialIds.includes(aid);
                              return (
                                <label
                                  key={sp.identityKey}
                                  className="flex items-center gap-2.5 p-2 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-warning)]/30 cursor-pointer text-[12.5px]"
                                >
                                  <input
                                    type="checkbox"
                                    checked={kept}
                                    disabled={!effectiveEditable || quickCellBusy}
                                    onChange={() => toggleQuickCellSpecialAssignment(aid)}
                                    className="w-4 h-4 rounded border-[var(--iw-border-strong)] accent-[var(--iw-primary)]"
                                  />
                                  <span className="font-semibold text-[var(--iw-text)]">
                                    {formatCleanShiftName(sp.shiftName)}
                                  </span>
                                  <span className="font-mono text-[var(--iw-primary-deep)]">
                                    {sp.startTime}–{sp.endTime} น.
                                  </span>
                                  <span className="font-mono text-[11px] text-[var(--iw-text-muted)] ml-auto">
                                    #{aid}
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* ข้อความแนะนำเมื่อเอาติ๊กออกทั้งหมด */}
                      {effectiveEditable &&
                        quickCellSelectedIds.length === 0 &&
                        quickCellKeepSpecialIds.length === 0 &&
                        !hasConflicts && (
                          <div className="p-2.5 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/35 text-[var(--iw-warning-fg)] text-[12.5px]">
                            ไม่ได้ติ๊กกะใดไว้ — เมื่อบันทึก ระบบจะกำหนดวันนี้เป็น{' '}
                            <strong>ไม่มีเวร</strong> และจะไม่สร้างกะเริ่มต้นกลับมาอัตโนมัติ
                          </div>
                        )}

                      {/* แจ้งเตือน Conflict หรือ Error */}
                      {(hasConflicts || quickCellError) && (
                        <div
                          role="alert"
                          className="p-3 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/35 text-[var(--iw-danger-fg)] text-[12.5px] space-y-1.5"
                        >
                          <div className="font-bold flex items-center gap-1.5">
                            <AlertTriangle className="w-4 h-4 shrink-0" />
                            <span>พบข้อขัดแย้งของเวลาปฏิบัติงาน — ไม่สามารถบันทึกได้</span>
                          </div>
                          {allConflictMessages.length > 0 ? (
                            <ul className="list-disc pl-5 space-y-1">
                              {allConflictMessages.map((msg, idx) => (
                                <li key={idx}>{msg}</li>
                              ))}
                            </ul>
                          ) : (
                            <p>{quickCellError}</p>
                          )}
                        </div>
                      )}

                      {/* ปุ่มหลักเพียง "บันทึกเวร" และปุ่มรอง "ยกเลิก" */}
                      <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-[var(--iw-border)]">
                        <button
                          type="button"
                          disabled={quickCellBusy}
                          onClick={closeQuickCellModal}
                          className="ent-btn-secondary h-10 px-4 text-[13px]"
                        >
                          {effectiveEditable ? 'ยกเลิก' : 'ปิด'}
                        </button>
                        {effectiveEditable && (
                          <button
                            type="button"
                            disabled={!canProceedToConfirm}
                            onClick={() => {
                              setQuickCellError(null);
                              setQuickCellConfirmStep(true);
                            }}
                            className="ent-btn-primary h-10 px-5 text-[13px]"
                          >
                            <Check className="w-4 h-4" />
                            <span>
                              {quickCellPreviewLoading ? 'กำลังตรวจสอบ...' : 'บันทึกเวร'}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    /* ขั้นตอนที่ 2 (Inline Confirmation Preview): แสดงกะเดิม / กะหลังแก้ไข / สรุปการเปลี่ยนแปลง ก่อนกดยืนยันบันทึก */
                    <div className="space-y-3.5">
                      <div className="p-3.5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-3">
                        <div className="font-bold text-[var(--iw-primary-deep)] text-[14px]">
                          สรุปการเปลี่ยนแปลงก่อนยืนยันบันทึก
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)] space-y-1">
                            <div className="text-[12px] font-bold text-[var(--iw-text-muted)]">กะเดิม:</div>
                            {quickCellPreview && quickCellPreview.existingEffectiveShifts.length > 0 ? (
                              <ul className="space-y-1 text-[12.5px] text-[var(--iw-text)]">
                                {quickCellPreview.existingEffectiveShifts.map((s, idx) => (
                                  <li key={idx} className="flex items-center justify-between gap-1">
                                    <span>• {formatCleanShiftName(s.shiftName)}</span>
                                    <span className="font-mono text-[11.5px] text-[var(--iw-text-muted)]">
                                      {s.startTime}–{s.endTime}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <div className="text-[12.5px] text-[var(--iw-text-muted)]">— ไม่มีเวร</div>
                            )}
                          </div>

                          <div className="p-2.5 rounded-lg bg-[var(--iw-primary-soft)] border border-[var(--iw-primary)] space-y-1">
                            <div className="text-[12px] font-bold text-[var(--iw-primary-deep)]">กะหลังแก้ไข:</div>
                            {quickCellPreview && quickCellPreview.resultingShifts.length > 0 ? (
                              <ul className="space-y-1 text-[12.5px] text-[var(--iw-text)] font-semibold">
                                {quickCellPreview.resultingShifts.map((s, idx) => (
                                  <li key={idx} className="flex items-center justify-between gap-1">
                                    <span>• {formatCleanShiftName(s.shiftName)}</span>
                                    <span className="font-mono text-[11.5px] text-[var(--iw-primary-deep)]">
                                      {s.startTime}–{s.endTime}
                                      {s.isCrossMidnight === 1 ? ' (+1)' : ''}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <div className="text-[12.5px] font-bold text-[var(--iw-warning-fg)]">
                                — ไม่มีเวร (ตั้งใจยกเลิกทุกกะ)
                              </div>
                            )}
                          </div>
                        </div>

                        {quickCellPreview && (
                          <div className="pt-2 border-t border-[var(--iw-border)] space-y-1 text-[12.5px]">
                            <div className="font-bold text-[var(--iw-text)]">การเปลี่ยนแปลง:</div>
                            <ul className="space-y-0.5">
                              {quickCellPreview.shiftsToAdd.map((a, idx) => (
                                <li key={`add-${idx}`} className="text-[var(--iw-success-fg)] font-medium">
                                  + เพิ่ม {formatCleanShiftName(a.shiftName)} ({a.startTime}–{a.endTime} น.) 1 กะ
                                </li>
                              ))}
                              {quickCellPreview.shiftsToRemove.map((r, idx) => (
                                <li key={`rem-${idx}`} className="text-[var(--iw-danger-fg)] font-medium">
                                  − ลบ {formatCleanShiftName(r.shiftName)} ({r.startTime}–{r.endTime} น.) 1 กะ
                                </li>
                              ))}
                              {quickCellPreview.shiftsToKeep.map((k, idx) => (
                                <li key={`keep-${idx}`} className="text-[var(--iw-text-muted)]">
                                  • คง {formatCleanShiftName(k.shiftName)} ({k.startTime}–{k.endTime} น.) 1 กะ
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>

                      <div>
                        <input
                          type="text"
                          value={quickCellReason}
                          onChange={(e) => setQuickCellReason(e.target.value)}
                          placeholder="หมายเหตุการแก้ไข (ถ้ามี)..."
                          className="ent-input w-full text-[13px]"
                        />
                      </div>

                      {quickCellError && (
                        <div
                          role="alert"
                          className="p-3 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/35 text-[var(--iw-danger-fg)] text-[12.5px] font-medium"
                        >
                          {quickCellError}
                        </div>
                      )}

                      <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-[var(--iw-border)]">
                        <button
                          type="button"
                          disabled={quickCellBusy}
                          onClick={() => setQuickCellConfirmStep(false)}
                          className="ent-btn-secondary h-10 px-4 text-[13px]"
                        >
                          ยกเลิก
                        </button>
                        <button
                          type="button"
                          disabled={quickCellBusy || hasConflicts}
                          onClick={handleConfirmQuickCellSync}
                          className="ent-btn-primary h-10 px-5 text-[13px]"
                        >
                          <Check className="w-4 h-4" />
                          <span>{quickCellBusy ? 'กำลังบันทึก...' : 'ยืนยันบันทึก'}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })()}
      </SharedModal>

      {/* =====================================================================
          DIALOG 3B: รายละเอียดเวรประจำวันจากปฏิทินรายเดือน (Calendar Day Modal)
         ===================================================================== */}
      <SharedModal
        open={Boolean(selectedCalendarDayCell)}
        onClose={() => setSelectedCalendarDayDate(null)}
        kickerText="รายละเอียดตารางเวรประจำวัน (จากมุมมองปฏิทิน)"
        title={
          selectedCalendarDayCell
            ? `${selectedCalendarDayCell.weekdayFull}ที่ ${formatThaiDate(selectedCalendarDayCell.dateStr)}`
            : ''
        }
        subtitle={
          selectedCalendarDayCell
            ? `ปฏิบัติงาน ${selectedCalendarDayCell.counts.workingPersonnelCount.toLocaleString('th-TH')} คน · ${selectedCalendarDayCell.counts.totalShifts.toLocaleString('th-TH')} เวร · ไม่มีเวร/หยุด ${selectedCalendarDayCell.counts.offCount.toLocaleString('th-TH')} คน`
            : ''
        }
        maxWidthClass="max-w-3xl"
        testId="shifts-calendar-day-modal"
      >
        {selectedCalendarDayCell && (() => {
          const modalQ = calendarModalSearch.trim().toLowerCase();
          const filteredEntries = selectedCalendarDayCell.entries.filter((entry) => {
            if (calendarModalFilter === 'WORKING' && !entry.isWorking) return false;
            if (calendarModalFilter === 'OFF_OR_WAITING' && entry.isWorking) return false;
            if (modalQ) {
              const hay = `${entry.fullName} ${entry.personId} ${entry.departmentName} ${entry.statusLabel}`.toLowerCase();
              if (!hay.includes(modalQ)) return false;
            }
            return true;
          });

          return (
            <div className="space-y-3.5 text-[13.5px]">
              {selectedCalendarDayCell.holidayNames.length > 0 && (
                <div className="p-3 rounded-xl bg-[var(--iw-cal-holiday-bg)] border border-[var(--iw-cal-holiday-fg)]/35 text-[var(--iw-cal-holiday-fg)] font-semibold flex items-center gap-2">
                  <CalendarDays className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>วันหยุดโรงพยาบาล/ราชการ: {selectedCalendarDayCell.holidayNames.join(' · ')}</span>
                </div>
              )}

              {selectedCalendarDayCell.isClosedPeriod && (
                <div className="p-3 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/40 text-[var(--iw-warning-fg)] font-semibold flex items-center gap-2">
                  <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>งวดเดือนนี้ปิดรอบบัญชีเวลาแล้ว (อ่านอย่างเดียว)</span>
                </div>
              )}

              {/* สรุปจำนวนเวรแยกกะของวัน */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[12px]">
                <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-amber-900 dark:text-amber-200 font-medium">
                    <Sun className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    <span>กะเช้า</span>
                  </span>
                  <strong className="font-mono text-amber-950 dark:text-amber-100 tabular-nums">
                    {selectedCalendarDayCell.counts.morning.toLocaleString('th-TH')} เวร
                  </strong>
                </div>
                <div className="p-2.5 rounded-lg bg-orange-500/10 border border-orange-500/20 flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-orange-900 dark:text-orange-200 font-medium">
                    <Sunset className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />
                    <span>กะบ่าย</span>
                  </span>
                  <strong className="font-mono text-orange-950 dark:text-orange-100 tabular-nums">
                    {selectedCalendarDayCell.counts.afternoon.toLocaleString('th-TH')} เวร
                  </strong>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--iw-primary-soft)] border border-[var(--iw-primary)]/20 flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-[var(--iw-primary-deep)] font-medium">
                    <Moon className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                    <span>กะดึก</span>
                  </span>
                  <strong className="font-mono text-[var(--iw-primary-deep)] tabular-nums">
                    {selectedCalendarDayCell.counts.night.toLocaleString('th-TH')} เวร
                  </strong>
                </div>
                <div className="p-2.5 rounded-lg bg-teal-500/10 border border-teal-500/20 flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-teal-900 dark:text-teal-200 font-medium">
                    <Clock className="w-3.5 h-3.5 text-teal-700 dark:text-teal-300" />
                    <span>กะอื่นๆ</span>
                  </span>
                  <strong className="font-mono text-teal-950 dark:text-teal-100 tabular-nums">
                    {selectedCalendarDayCell.counts.other.toLocaleString('th-TH')} เวร
                  </strong>
                </div>
              </div>

              {/* ค้นหาและตัวกรองภายใน Modal */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-[var(--iw-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    aria-label="ค้นหารายชื่อบุคลากรในวันดังกล่าว"
                    value={calendarModalSearch}
                    onChange={(e) => setCalendarModalSearch(e.target.value)}
                    placeholder="ค้นหาชื่อ-สกุล, รหัส, กลุ่มงาน..."
                    className={`ent-input ent-input-with-icon w-full h-9 text-[13px] ${calendarModalSearch ? 'pr-8' : ''}`}
                  />
                  {calendarModalSearch && (
                    <button
                      type="button"
                      onClick={() => setCalendarModalSearch('')}
                      aria-label="ล้างคำค้นหาในหน้าต่างรายวัน"
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-[var(--iw-text-muted)] hover:text-[var(--iw-text)] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="ent-tab-bar shrink-0">
                  <button
                    type="button"
                    onClick={() => setCalendarModalFilter('ALL')}
                    className={`ent-tab-btn text-[12px] ${calendarModalFilter === 'ALL' ? 'ent-tab-btn-active' : ''}`}
                  >
                    ทั้งหมด ({selectedCalendarDayCell.entries.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setCalendarModalFilter('WORKING')}
                    className={`ent-tab-btn text-[12px] ${calendarModalFilter === 'WORKING' ? 'ent-tab-btn-active' : ''}`}
                  >
                    มีเวร ({selectedCalendarDayCell.counts.workingPersonnelCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setCalendarModalFilter('OFF_OR_WAITING')}
                    className={`ent-tab-btn text-[12px] ${calendarModalFilter === 'OFF_OR_WAITING' ? 'ent-tab-btn-active' : ''}`}
                  >
                    หยุด/รอเวร ({selectedCalendarDayCell.counts.offCount + selectedCalendarDayCell.counts.waitingCount})
                  </button>
                </div>
              </div>

              {/* รายการบุคลากรในวันนั้น */}
              <div className="max-h-[420px] overflow-y-auto divide-y divide-[var(--iw-border)] border border-[var(--iw-border)] rounded-xl">
                {filteredEntries.length === 0 ? (
                  <div className="py-10 text-center text-[var(--iw-text-muted)]">
                    ไม่พบบุคลากรตามเงื่อนไขที่ค้นหา
                  </div>
                ) : (
                  filteredEntries.map((entry) => (
                    <div
                      key={entry.personId}
                      className="p-3 bg-[var(--iw-surface)] hover:bg-[var(--iw-surface-hover)] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div
                          className="w-8 h-8 rounded-lg bg-[var(--iw-primary-soft)] border border-[var(--iw-border-strong)] text-[var(--iw-primary-deep)] font-bold text-[12px] flex items-center justify-center shrink-0"
                          aria-hidden="true"
                        >
                          {getPersonInitials(entry.fullName)}
                        </div>
                        <div className="min-w-0">
                          <div className="font-bold text-[13.5px] text-[var(--iw-text)]">
                            {entry.fullName}{' '}
                            <span className="font-mono text-[11.5px] font-normal text-[var(--iw-text-muted)]">
                              ({entry.personId})
                            </span>
                          </div>
                          <div className="text-[12px] text-[var(--iw-text-muted)] truncate">
                            {entry.departmentName}
                            {entry.personnelTypeName ? ` · ${entry.personnelTypeName}` : ''}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                            {entry.shifts.length > 0 ? (
                              entry.shifts.map((s) => (
                                <span
                                  key={s.id}
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11.5px] font-semibold border ${
                                    s.isDefault
                                      ? 'border-dashed border-[var(--iw-success)]/50 bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)]'
                                      : 'border-[var(--iw-primary)] bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
                                  }`}
                                >
                                  {renderShiftIcon(s.iconKind, 'w-3 h-3')}
                                  <span>{s.cleanName}</span>
                                  <span className="font-mono text-[11px]">{s.timeRange} น.</span>
                                </span>
                              ))
                            ) : (
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11.5px] font-semibold border ${
                                  entry.isWaiting
                                    ? 'border-[var(--iw-warning)]/40 bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)]'
                                    : 'border-[var(--iw-border)] bg-[var(--iw-surface-2)] text-[var(--iw-text-muted)]'
                                }`}
                              >
                                {entry.statusLabel}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => openQuickCellModal(entry.person, selectedCalendarDayCell.dateStr)}
                        className="ent-btn-soft h-8 px-3 text-[12px] shrink-0 self-end sm:self-center"
                      >
                        {canEditShifts ? (
                          <Edit3 className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                        ) : (
                          <Eye className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                        )}
                        <span>{canEditShifts ? 'แก้ไขเวร' : 'ดูรายละเอียด'}</span>
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          );
        })()}
      </SharedModal>

      {/* =====================================================================
          DIALOG 4: นำเข้าตารางเวรจากไฟล์ Excel (.xlsx)
         ===================================================================== */}
      <SharedModal
        open={showExcelImportModal}
        onClose={() => setShowExcelImportModal(false)}
        kickerText="นำเข้าตารางเวรจากไฟล์ Excel (.xlsx)"
        title="อัปโหลดและตรวจสอบตารางเวรจากไฟล์ Excel (.xlsx)"
        maxWidthClass="max-w-2xl"
      >
        <div className="space-y-4 text-[13.5px]">
          <div className="p-3.5 rounded-xl bg-[var(--iw-primary-soft)] border border-[var(--iw-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="font-bold text-[var(--iw-text)]">
                คอลัมน์มาตรฐานที่รองรับ: person_id, full_name, work_date, shift_code
              </div>
              <div className="text-[12.5px] text-[var(--iw-text-muted)]">
                รหัสกะมาตรฐาน: MOR (เช้า), AFT (บ่าย), NIG (ดึก), MORAFT (เช้า–บ่าย), AFTNIG (บ่าย–ดึก), FULL (ทั้งวัน), OFF (ไม่มีเวร)
              </div>
            </div>
            <button
              type="button"
              onClick={handleDownloadExcelTemplate}
              className="ent-btn-secondary h-9 px-3.5 text-[12.5px] shrink-0"
            >
              <Download className="w-4 h-4" />
              <span>ดาวน์โหลด Template Excel</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
                เลือกไฟล์ Excel (.xlsx) <RequiredMark />
              </label>
              <input
                type="file"
                accept=".xlsx"
                onChange={handleSelectExcelFile}
                className="w-full text-[13px] text-[var(--iw-text)] file:mr-3 file:py-2 file:px-3.5 file:rounded-lg file:border-0 file:text-[12.5px] file:font-semibold file:bg-[var(--iw-primary-soft)] file:text-[var(--iw-primary-deep)] hover:file:opacity-90"
              />
            </div>
            <div>
              <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
                รูปแบบการนำเข้าเมื่อมีเวรเดิมในวันเดียวกัน
              </label>
              <select
                value={excelImportMode}
                onChange={(e) => setExcelImportMode(e.target.value as 'REPLACE_DATE' | 'ADD_SHIFT')}
                className="ent-input w-full h-10 text-[13px]"
              >
                <option value="REPLACE_DATE">แทนที่เวรเดิมของวันนั้น (แนะนำ)</option>
                <option value="ADD_SHIFT">เพิ่มกะควบคู่โดยไม่ลบเวรเดิม</option>
              </select>
            </div>
          </div>

          {excelError && (
            <div className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/35 text-[var(--iw-danger-fg)] text-[13px] font-medium">
              {excelError}
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={!excelFileBase64 || excelBusy}
              onClick={handlePreviewExcelImport}
              className="ent-btn-soft h-10 px-4 text-[13px]"
            >
              {excelBusy ? 'กำลังตรวจสอบไฟล์...' : '1. ตรวจสอบข้อมูลก่อนนำเข้า (Preview)'}
            </button>
            {excelPreview && (
              <button
                type="button"
                disabled={excelBusy || Number(excelPreview.summary?.validCount || 0) === 0}
                onClick={handleConfirmExcelImport}
                className="ent-btn-primary h-10 px-4 text-[13px]"
              >
                {excelBusy
                  ? 'กำลังบันทึก...'
                  : `2. ยืนยันการนำเข้า (${Number(excelPreview.summary?.validCount || 0).toLocaleString('th-TH')} รายการ)`}
              </button>
            )}
          </div>

          {excelPreview && (
            <div className="space-y-3 pt-2 border-t border-[var(--iw-border)]">
              <div className="grid grid-cols-3 gap-2.5 text-center">
                <div className="p-2.5 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)]">
                  <div className="text-[11.5px] text-[var(--iw-text-muted)]">จำนวนแถวทั้งหมด</div>
                  <div className="text-[17px] font-bold font-mono text-[var(--iw-text)] tabular-nums">
                    {Number(excelPreview.summary?.totalRows || 0).toLocaleString('th-TH')}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/35">
                  <div className="text-[11.5px] text-[var(--iw-success-fg)]">พร้อมนำเข้า</div>
                  <div className="text-[17px] font-bold font-mono text-[var(--iw-success-fg)] tabular-nums">
                    {Number(excelPreview.summary?.validCount || 0).toLocaleString('th-TH')}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/35">
                  <div className="text-[11.5px] text-[var(--iw-warning-fg)]">พบปัญหา / ข้าม</div>
                  <div className="text-[17px] font-bold font-mono text-[var(--iw-warning-fg)] tabular-nums">
                    {Number(excelPreview.summary?.invalidCount || 0).toLocaleString('th-TH')}
                  </div>
                </div>
              </div>

              <div className="max-h-60 overflow-y-auto border border-[var(--iw-border)] rounded-lg">
                <table className="w-full text-left border-collapse text-[12.5px]">
                  <thead className="bg-[var(--iw-surface-2)] text-[var(--iw-text)] sticky top-0">
                    <tr className="border-b border-[var(--iw-border)]">
                      <th className="py-2 px-2.5">แถว</th>
                      <th className="py-2 px-2.5">บุคลากร</th>
                      <th className="py-2 px-2.5">วันที่</th>
                      <th className="py-2 px-2.5">กะ</th>
                      <th className="py-2 px-2.5">ผลการตรวจสอบ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--iw-border)]">
                    {(excelPreview.items || []).map((it: any, idx: number) => (
                      <tr key={idx}>
                        <td className="py-1.5 px-2.5 font-mono text-[var(--iw-text-muted)]">{it.rowNumber}</td>
                        <td className="py-1.5 px-2.5 text-[var(--iw-text)]">
                          {it.fullName || it.personId} ({it.personId})
                        </td>
                        <td className="py-1.5 px-2.5 font-mono text-[var(--iw-text)]">{it.workDate}</td>
                        <td className="py-1.5 px-2.5 font-semibold text-[var(--iw-text)]">
                          {it.shiftName || it.shiftCode}
                        </td>
                        <td
                          className={`py-1.5 px-2.5 font-semibold ${
                            it.valid ? 'text-[var(--iw-success-fg)]' : 'text-[var(--iw-danger-fg)]'
                          }`}
                        >
                          {it.valid ? 'พร้อมนำเข้า' : it.errorMessage}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </SharedModal>

      {/* =====================================================================
          DIALOG 5: กำหนด/แก้ไขกะเริ่มต้นตามประเภทบุคลากร (จุดเดียว)
         ===================================================================== */}
      <PersonnelTypeDefaultModal
        open={Boolean(editingRule)}
        rule={editingRule}
        activeShifts={shifts.filter((s) => Number(s.is_active ?? 1) === 1)}
        onClose={() => setEditingRule(null)}
        onSaved={handlePersonnelTypeDefaultSaved}
        onErrorToast={(err) =>
          pushToast('error', err.message, {
            detail: err.detail,
            requestId: err.requestId,
          })
        }
      />

      {/* หน้าต่างยืนยันชัดเจนก่อนแทนที่หรือลบกะเดิม (ป้องกันการแก้/ลบข้อมูลโดยไม่ได้ยืนยัน) */}
      <ConfirmDialog
        open={confirmBulkModalOpen}
        onCancel={() => setConfirmBulkModalOpen(false)}
        onConfirm={() => void executeBulkAssign(true)}
        loading={submittingBulk}
        variant={
          bulkOperationMode === 'CLEAR_ALL_SHIFTS' ||
          bulkOperationMode === 'REMOVE_SELECTED_SHIFTS'
            ? 'danger'
            : 'warning'
        }
        title={
          bulkOperationMode === 'CLEAR_ALL_SHIFTS'
            ? 'ยืนยันลบกะทั้งหมดและตั้งเป็น “ไม่มีเวร”'
            : bulkOperationMode === 'REMOVE_SELECTED_SHIFTS'
              ? 'ยืนยันลบเฉพาะกะที่เลือก'
              : 'ยืนยันแทนที่กะเดิมทั้งหมดในวันที่เลือก'
        }
        description="การดำเนินการนี้จะเปลี่ยนแปลงตารางเวรเดิมที่มีอยู่ในระบบ และบันทึกประวัติการตรวจสอบไว้ทั้งหมด"
        confirmLabel={
          bulkOperationMode === 'CLEAR_ALL_SHIFTS'
            ? 'ยืนยันลบกะทั้งหมด'
            : bulkOperationMode === 'REMOVE_SELECTED_SHIFTS'
              ? 'ยืนยันลบกะที่เลือก'
              : 'ยืนยันแทนที่กะเดิม'
        }
      >
        <div className="space-y-3 text-[13.5px] text-[var(--iw-text)]">
          <div className="p-3.5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1.5">
            <div>
              จำนวนบุคลากร: <strong className="font-mono tabular-nums">{selectedPersonIds.length.toLocaleString('th-TH')}</strong> คน ·
              จำนวนวันที่: <strong className="font-mono tabular-nums">{effectiveSelectedDates.length.toLocaleString('th-TH')}</strong>{' '}
              วัน
            </div>
            {bulkOperationMode !== 'CLEAR_ALL_SHIFTS' && (
              <div>
                กะที่เลือก ({selectedShiftTemplates.length.toLocaleString('th-TH')} กะ):{' '}
                <strong>
                  {selectedShiftTemplates
                    .map((s) => `${formatCleanShiftName(s.shift_name)} (${s.start_time}–${s.end_time})`)
                    .join(', ')}
                </strong>
              </div>
            )}
            {previewData && (
              <div>
                รายการพร้อมดำเนินการ:{' '}
                <strong className="font-mono tabular-nums text-[var(--iw-primary-deep)]">
                  {previewData.summary.readyCount.toLocaleString('th-TH')}
                </strong>{' '}
                รายการ
                {bulkOperationMode === 'REPLACE_SHIFTS' &&
                (previewData.summary.replaceAffectedCells || 0) > 0
                  ? ` (จะยกเลิกกะเดิม ${Number(previewData.summary.replaceAffectedCells).toLocaleString('th-TH')} วัน-คน)`
                  : ''}
              </div>
            )}
          </div>
          {bulkOperationMode === 'CLEAR_ALL_SHIFTS' && (
            <div className="p-3 rounded-lg bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/35 text-[var(--iw-warning-fg)] text-[12.5px]">
              วันที่ถูกลบกะทั้งหมดจะถูกคงสถานะ <strong>ไม่มีเวร (CLEARED_ALL_SHIFTS)</strong> ไว้
              ระบบจะไม่สร้างกะเช้าเริ่มต้นกลับมาเอง
            </div>
          )}

          <BeforeAfterDiff
            title="สรุปการเปลี่ยนแปลงตารางเวร (Before / After)"
            changes={[
              {
                field: 'การดำเนินการ',
                before: `ตารางเวรเดิม (${effectiveSelectedDates.length.toLocaleString('th-TH')} วัน)`,
                after:
                  bulkOperationMode === 'CLEAR_ALL_SHIFTS'
                    ? 'ลบกะทั้งหมด (ตั้งเป็นไม่มีเวร)'
                    : bulkOperationMode === 'REMOVE_SELECTED_SHIFTS'
                      ? 'ลบเฉพาะกะที่เลือก'
                      : 'แทนที่กะเดิมทั้งหมดในวันที่เลือก',
              },
              {
                field: 'แม่แบบกะ',
                before:
                  bulkOperationMode === 'REPLACE_SHIFTS' &&
                  previewData &&
                  (previewData.summary.replaceAffectedCells || 0) > 0
                    ? `กะเดิมที่จะถูกแทนที่ (${Number(previewData.summary.replaceAffectedCells).toLocaleString('th-TH')} วัน-คน)`
                    : 'สถานะเดิมในระบบ',
                after:
                  bulkOperationMode === 'CLEAR_ALL_SHIFTS'
                    ? 'ไม่มีเวร'
                    : selectedShiftTemplates
                        .map((s) => `${formatCleanShiftName(s.shift_name)} (${s.start_time}–${s.end_time})`)
                        .join(', ') || '—',
              },
            ]}
          />
        </div>
      </ConfirmDialog>

      {/* หน้าต่างยืนยันก่อนล้างรายชื่อบุคลากรทั้งหมด (เมื่อเลือกบุคลากรจำนวนมากเพื่อป้องกันการกดผิด) */}
      <ConfirmDialog
        open={confirmClearPersonsOpen}
        onCancel={() => setConfirmClearPersonsOpen(false)}
        onConfirm={confirmClearAllSelectedPersons}
        variant="warning"
        title="ยืนยันล้างรายชื่อบุคลากรที่เลือกทั้งหมด"
        description={`คุณกำลังเลือกบุคลากรไว้ทั้งหมด ${filteredPersonSelectionMeta.uniqueSelectedTotalCount.toLocaleString('th-TH')} คน การกดล้างรายชื่อจะยกเลิกการเลือกทั้งหมด (รวมถึงบุคลากรที่เลือกไว้จากกลุ่มงานอื่น)`}
        confirmLabel={`ล้างทั้งหมด (${filteredPersonSelectionMeta.uniqueSelectedTotalCount.toLocaleString('th-TH')} คน)`}
      />

      {/* =====================================================================
          DIALOG: เพิ่มและแก้ไขแม่แบบกะทำงาน (Unified Shift Template Modal Popup)
         ===================================================================== */}
      <ShiftTemplateModal
        open={templateModalState.open}
        mode={templateModalState.mode}
        initialShift={templateModalState.shift}
        onClose={() => setTemplateModalState({ open: false, mode: 'create', shift: null })}
        onSaved={handleTemplateModalSaved}
        onErrorToast={(err) =>
          pushToast('error', err.message, {
            detail: err.detail,
            requestId: err.requestId,
          })
        }
      />

      {/* หน้าต่างยืนยันการปิด/เปิดใช้งานแม่แบบกะทำงาน */}
      <ConfirmDialog
        open={Boolean(confirmToggleShiftTarget)}
        onCancel={() => setConfirmToggleShiftTarget(null)}
        onConfirm={() => void handleConfirmToggleShiftActive()}
        loading={toggleShiftBusy}
        variant={
          confirmToggleShiftTarget && Number(confirmToggleShiftTarget.is_active ?? 1) === 1
            ? 'danger'
            : 'warning'
        }
        title={
          confirmToggleShiftTarget && Number(confirmToggleShiftTarget.is_active ?? 1) === 1
            ? 'ยืนยันปิดใช้งานแม่แบบกะทำงาน'
            : 'ยืนยันเปิดใช้งานแม่แบบกะทำงาน'
        }
        description={
          confirmToggleShiftTarget
            ? Number(confirmToggleShiftTarget.is_active ?? 1) === 1
              ? `ต้องการปิดใช้งานแม่แบบกะ “${formatCleanShiftName(confirmToggleShiftTarget.shift_name)} (${confirmToggleShiftTarget.shift_code})” หรือไม่? แม่แบบกะที่ปิดใช้งานจะไม่แสดงให้เลือกจัดเวรใหม่ แต่ตารางเวรและประวัติการลงเวลาย้อนหลังจะยังคงอยู่ครบถ้วน`
              : `ต้องการเปิดใช้งานแม่แบบกะ “${formatCleanShiftName(confirmToggleShiftTarget.shift_name)} (${confirmToggleShiftTarget.shift_code})” อีกครั้งหรือไม่?`
            : ''
        }
        cancelLabel="ยกเลิก"
        confirmLabel={
          confirmToggleShiftTarget && Number(confirmToggleShiftTarget.is_active ?? 1) === 1
            ? 'ยืนยันปิดใช้งาน'
            : 'ยืนยันเปิดใช้งาน'
        }
      />

      {/* หน้าต่างยืนยันการปิด/เปิดใช้งานกฎประเภทบุคลากร */}
      <ConfirmDialog
        open={Boolean(confirmToggleRuleTarget)}
        onCancel={() => setConfirmToggleRuleTarget(null)}
        onConfirm={() => void handleConfirmToggleRuleActive()}
        loading={toggleRuleBusy}
        variant="warning"
        title={
          confirmToggleRuleTarget && Number(confirmToggleRuleTarget.is_active ?? 1) === 1
            ? 'ยืนยันปิดใช้งานกฎประเภทบุคลากร'
            : 'ยืนยันเปิดใช้งานกฎประเภทบุคลากร'
        }
        description={
          confirmToggleRuleTarget
            ? Number(confirmToggleRuleTarget.is_active ?? 1) === 1
              ? `ต้องการปิดใช้งานกฎกะเช้าเริ่มต้นของประเภทบุคลากร “${confirmToggleRuleTarget.personnel_type_name} (${confirmToggleRuleTarget.personnel_type_code})” หรือไม่? (ไม่กระทบข้อมูลย้อนหลัง)`
              : `ต้องการเปิดใช้งานกฎกะเช้าเริ่มต้นของประเภทบุคลากร “${confirmToggleRuleTarget.personnel_type_name} (${confirmToggleRuleTarget.personnel_type_code})” หรือไม่?`
            : ''
        }
        cancelLabel="ยกเลิก"
        confirmLabel="ยืนยัน"
      />
    </div>
  );
}
