/**
 * ============================================================================
 * หน้าตรวจสอบเวลาปฏิบัติงานและประมวลผลเวลาใหม่สำหรับ HR (HR Attendance Review & Reprocess)
 * ไฟล์: frontend/src/pages/HrAttendanceView.tsx
 * ============================================================================
 * หน้าที่หลัก:
 * 1. แสดงรายการผลการลงเวลารายกะของบุคลากรทั้งโรงพยาบาล พร้อมตัวกรองช่วงเวลา สถานะ กลุ่มงาน ประเภทบุคลากร และค้นหา
 * 2. รองรับการจำลองผลก่อนประมวลผลใหม่ (Preview Reprocess) และการสั่งประมวลผลเวลาใหม่ (Execute Reprocess)
 *    โดยไม่แก้ไขข้อมูลสแกนต้นฉบับ (raw_scans) และไม่ลบหมายเหตุเดิม
 * 3. เปิดหน้าต่างกลางจอ (Centered Modal) เพื่อตรวจสอบหลักฐาน Raw Scan บันทึกลาครึ่งวัน หมายเหตุ และรับรองผล HR
 */
import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  Play,
  Eye,
  CheckCircle2,
  FileText,
  Search,
  PanelRightOpen,
  Loader2,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  CheckSquare,
  ListChecks,
  AlertTriangle,
} from 'lucide-react';
import { apiRequest, ApiClientError, type UserRole } from '../services/api.ts';
import {
  AttendanceStatusText,
  ReviewStatusLabel,
  ErrorBanner,
} from '../components/StatusText.tsx';
import {
  PageHeader,
  MetricStrip,
  StatusBadge,
  PeriodFilterBar,
  CenteredModal,
  SortableHeader,
  TablePaginationBar,
  TableEmptyState,
  TableLoadingSkeleton,
  ConfirmDialog,
  SharedModal,
  RequiredMark,
  SearchableComboBox,
  type PageSizeOption,
} from '../components/common/SharedComponents.tsx';
import { useToast } from '../components/common/ToastContext.tsx';
import { PageHelpAction } from '../components/common/ContextualHelp.tsx';
import type { NavViewKey } from '../components/layout/Sidebar.tsx';
import {
  formatThaiDate,
  formatThaiDateTime,
  resolvePeriodRange,
  getCurrentBangkokDateParts,
  type PeriodMode,
} from '../utils/thaiFormat.ts';

const REASON_LABELS: Record<string, string> = {
  OFFICIAL_DUTY: 'ไปราชการ / อบรมภายนอก',
  ANNUAL_LEAVE: 'ลาพักผ่อน / ลากิจ / ลาป่วย',
  HALF_DAY_LEAVE: 'ลาครึ่งวัน (เช้า / บ่าย)',
  EARLY_CHECKOUT_OFFICIAL: 'ออกก่อนเวลา (ไปราชการ / ภารกิจหน่วยงาน)',
  EARLY_CHECKOUT_EMERGENCY: 'ออกก่อนเวลา (เหตุฉุกเฉิน / ได้รับอนุญาต)',
  FORGOT_CHECKOUT_VERIFIED: 'ลืมสแกนออก (มีหลักฐานปฏิบัติงานจริง)',
  SCANNER_ISSUE: 'เครื่องสแกนขัดข้องชั่วคราว',
  LEAVE_OR_OFFICIAL: 'ลา / ไปราชการตามอนุมัติ',
};

export function HrAttendanceView({
  mode,
  userRole,
  onNavigate,
}: {
  mode: 'management' | 'review';
  userRole?: UserRole;
  onNavigate?: (view: NavViewKey) => void;
}) {
  const initialBkk = useMemo(() => getCurrentBangkokDateParts(), []);
  const toast = useToast();

  const [periodMode, setPeriodMode] = useState<PeriodMode>('MONTHLY');
  const [dailyDate, setDailyDate] = useState(initialBkk.todayYmd);
  const [monthValue, setMonthValue] = useState(initialBkk.currentYearMonth);
  const [yearValue, setYearValue] = useState(initialBkk.currentYear);
  const [customFrom, setCustomFrom] = useState(initialBkk.monthStartYmd);
  const [customTo, setCustomTo] = useState(initialBkk.monthEndYmd);

  const [statusFilter, setStatusFilter] = useState('');
  const [reviewQueueFilter, setReviewQueueFilter] = useState<
    'ALL' | 'PENDING' | 'IN_PROGRESS' | 'VERIFIED'
  >(mode === 'review' ? 'PENDING' : 'ALL');
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [personnelTypeFilter, setPersonnelTypeFilter] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [items, setItems] = useState<any[]>([]);
  const [notes, setNotes] = useState<any[]>([]);
  const [reviewHistory, setReviewHistory] = useState<any[]>([]);

  // Sorting & Pagination
  const [sortKey, setSortKey] = useState('work_date');
  const [sortDir, setSortDir] = useState<'ASC' | 'DESC'>('DESC');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSizeOption>(25);

  // Detail Drawer state
  const [selectedRow, setSelectedRow] = useState<any | null>(null);
  const [selectedRowScans, setSelectedRowScans] = useState<any[]>([]);
  const [selectedRowHistory, setSelectedRowHistory] = useState<any[]>([]);
  const [selectedRowLateBreakdown, setSelectedRowLateBreakdown] = useState<any | null>(null);
  const [loadingDrawerScans, setLoadingDrawerScans] = useState(false);
  const [reasonType, setReasonType] = useState('OFFICIAL_DUTY');
  const [noteText, setNoteText] = useState('');
  const [reviewComment, setReviewComment] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [savingReview, setSavingReview] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const reviewSubmitLockRef = useRef(false);

  // Half-day leave form inside drawer (ATT-15)
  const [leaveType, setLeaveType] = useState<'HALF_DAY_MORNING' | 'HALF_DAY_AFTERNOON'>('HALF_DAY_MORNING');
  const [leaveStartTime, setLeaveStartTime] = useState('08:00');
  const [leaveEndTime, setLeaveEndTime] = useState('12:00');
  const [leaveReason, setLeaveReason] = useState('');
  const [savingLeave, setSavingLeave] = useState(false);
  const [reprocessingSingle, setReprocessingSingle] = useState(false);

  // Reprocess Preview / Execute state
  const [reprocessExpanded, setReprocessExpanded] = useState(false);
  const [reprocessFrom, setReprocessFrom] = useState(initialBkk.yesterdayYmd);
  const [reprocessTo, setReprocessTo] = useState(initialBkk.todayYmd);
  const [previewResult, setPreviewResult] = useState<any>(null);
  const [previewingReprocess, setPreviewingReprocess] = useState(false);
  const [confirmReprocessOpen, setConfirmReprocessOpen] = useState(false);
  const [executingReprocess, setExecutingReprocess] = useState(false);

  // B7: Bulk HR Review state
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [bulkTargetStatus, setBulkTargetStatus] = useState<'VERIFIED_APPROVED' | 'REVIEWED' | 'REJECTED'>('VERIFIED_APPROVED');
  const [bulkReasonCategory, setBulkReasonCategory] = useState('VERIFIED_BY_HR');
  const [bulkComment, setBulkComment] = useState('');
  const [bulkPreviewLoading, setBulkPreviewLoading] = useState(false);
  const [bulkPreview, setBulkPreview] = useState<any | null>(null);
  const [bulkSubmitting, setBulkSubmitting] = useState(false);
  const [bulkResult, setBulkResult] = useState<any | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);

  useEffect(() => {
    setReviewQueueFilter(mode === 'review' ? 'PENDING' : 'ALL');
    setPage(1);
  }, [mode]);

  function getNoScanOrMappingHint(row: any): string | null {
    if (!row.fingle_id || row.mapping_status === 'EMPTY_FINGLE_ID' || row.status === 'PENDING_MAPPING') {
      return 'สาเหตุ: ยังไม่ผูกรหัสสแกนลายนิ้วมือ (FINGLE_ID)';
    }
    if (row.mapping_status === 'DUPLICATE_FINGLE_ID') {
      return 'สาเหตุ: รหัสสแกนซ้ำซ้อนในทะเบียนบุคลากร';
    }
    if (row.no_scan_reason) {
      return `สาเหตุ: ${row.no_scan_reason}`;
    }
    if (row.status === 'NO_SCAN') {
      return 'ไม่พบรายการสแกนในช่วงเวลากะนี้ (รหัสสแกนเชื่อมโยงปกติ)';
    }
    return null;
  }

  const resolvedRange = useMemo(
    () =>
      resolvePeriodRange({
        mode: periodMode,
        dailyDate,
        monthValue,
        yearValue,
        customFrom,
        customTo,
      }),
    [periodMode, dailyDate, monthValue, yearValue, customFrom, customTo]
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        dateFrom: resolvedRange.dateFrom,
        dateTo: resolvedRange.dateTo,
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(search ? { search } : {}),
      });
      if (mode === 'management') {
        const res = await apiRequest(`/attendance?${qs.toString()}`);
        setItems(res.items || []);
      } else {
        const res = await apiRequest(`/attendance-review?${qs.toString()}`);
        setItems(res.items || []);
        setNotes(res.notes || []);
        setReviewHistory(res.reviewHistory || []);
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถดึงข้อมูลผลการลงเวลาได้' });
      }
    } finally {
      setLoading(false);
    }
  }, [resolvedRange.dateFrom, resolvedRange.dateTo, statusFilter, search, mode]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (!selectedRow?.id) {
      setSelectedRowScans([]);
      setSelectedRowHistory([]);
      setSelectedRowLateBreakdown(null);
      return;
    }
    let cancelled = false;
    setLoadingDrawerScans(true);
    apiRequest(`/attendance/${selectedRow.id}/scans`)
      .then((res) => {
        if (!cancelled) {
          setSelectedRowScans(res.scans || []);
          setSelectedRowHistory(res.matchingHistory || []);
          setSelectedRowLateBreakdown(res.lateBreakdown || null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSelectedRowScans([]);
          setSelectedRowHistory([]);
          setSelectedRowLateBreakdown(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDrawerScans(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedRow?.id]);

  // Dynamic client-side filter options derived strictly from real loaded items
  const availableDepartments = useMemo(() => {
    const set = new Set<string>();
    items.forEach((row) => {
      if (row.department_name) set.add(String(row.department_name));
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'th'));
  }, [items]);

  const availablePersonnelTypes = useMemo(() => {
    const set = new Set<string>();
    items.forEach((row) => {
      const label = row.personnel_type_name || row.personnel_type_code;
      if (label) set.add(String(label));
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'th'));
  }, [items]);

  function handleSort(key: string) {
    if (sortKey === key) {
      setSortDir((d) => (d === 'ASC' ? 'DESC' : 'ASC'));
    } else {
      setSortKey(key);
      setSortDir('DESC');
    }
    setPage(1);
  }

  const filteredAndSortedItems = useMemo(() => {
    let list = [...items];
    if (departmentFilter) {
      list = list.filter((row) => String(row.department_name || '') === departmentFilter);
    }
    if (personnelTypeFilter) {
      list = list.filter(
        (row) => String(row.personnel_type_name || row.personnel_type_code || '') === personnelTypeFilter
      );
    }
    list.sort((a, b) => {
      const valA = a[sortKey];
      const valB = b[sortKey];
      if (typeof valA === 'number' && typeof valB === 'number') {
        return sortDir === 'ASC' ? valA - valB : valB - valA;
      }
      return sortDir === 'ASC'
        ? String(valA || '').localeCompare(String(valB || ''), 'th')
        : String(valB || '').localeCompare(String(valA || ''), 'th');
    });
    if (reviewQueueFilter === 'PENDING') {
      list = list.filter(
        (r) =>
          r.review_status === 'PENDING' ||
          r.review_status === 'PENDING_REVIEW' ||
          r.review_status === 'NEEDS_RE_REVIEW' ||
          r.status === 'NEEDS_RE_REVIEW' ||
          !r.review_status
      );
    } else if (reviewQueueFilter === 'IN_PROGRESS') {
      list = list.filter(
        (r) => r.status === 'IN_PROGRESS' || r.status === 'LATE_IN_PROGRESS'
      );
    } else if (reviewQueueFilter === 'VERIFIED') {
      list = list.filter(
        (r) =>
          r.review_status === 'VERIFIED_APPROVED' ||
          r.review_status === 'REVIEWED' ||
          r.review_status === 'VERIFIED' ||
          r.review_status === 'APPROVED'
      );
    }
    return list;
  }, [items, departmentFilter, personnelTypeFilter, reviewQueueFilter, sortKey, sortDir]);

  const queueCounts = useMemo(() => {
    let base = [...items];
    if (departmentFilter) base = base.filter((r) => r.department_name === departmentFilter);
    if (personnelTypeFilter) {
      base = base.filter(
        (r) => String(r.personnel_type_name || r.personnel_type_code || '') === personnelTypeFilter
      );
    }
    let pending = 0;
    let inProgress = 0;
    let verified = 0;
    for (const r of base) {
      if (r.status === 'IN_PROGRESS' || r.status === 'LATE_IN_PROGRESS') {
        inProgress += 1;
      }
      if (
        r.review_status === 'VERIFIED_APPROVED' ||
        r.review_status === 'REVIEWED' ||
        r.review_status === 'VERIFIED' ||
        r.review_status === 'APPROVED'
      ) {
        verified += 1;
      } else {
        pending += 1;
      }
    }
    return { all: base.length, pending, inProgress, verified };
  }, [items, departmentFilter, personnelTypeFilter]);

  const pagedItems = useMemo(() => {
    if (pageSize === 'ALL') return filteredAndSortedItems;
    const start = (page - 1) * pageSize;
    return filteredAndSortedItems.slice(start, start + pageSize);
  }, [filteredAndSortedItems, page, pageSize]);

  // Operational summary metrics derived from filtered rows
  const stats = useMemo(() => {
    let normal = 0;
    let lateOrEarly = 0;
    let missingOrNoScan = 0;
    let pendingReview = 0;
    for (const r of filteredAndSortedItems) {
      if (r.status === 'NORMAL') normal += 1;
      if (r.status === 'LATE' || r.status === 'EARLY_CHECKOUT' || Number(r.late_minutes) > 0) {
        lateOrEarly += 1;
      }
      if (
        r.status === 'NO_SCAN' ||
        r.status === 'MISSING_CHECKIN' ||
        r.status === 'MISSING_CHECKOUT'
      ) {
        missingOrNoScan += 1;
      }
      if (
        r.review_status === 'PENDING' ||
        r.review_status === 'PENDING_REVIEW' ||
        r.review_status === 'NEEDS_RE_REVIEW' ||
        r.status === 'NEEDS_RE_REVIEW' ||
        !r.review_status
      ) {
        pendingReview += 1;
      }
    }
    return {
      total: filteredAndSortedItems.length,
      normal,
      lateOrEarly,
      missingOrNoScan,
      pendingReview,
    };
  }, [filteredAndSortedItems]);

  function openReviewModal(row: any) {
    setSelectedRow(row);
    setDrawerError(null);
    setReasonType('OFFICIAL_DUTY');
    setNoteText('');
    setReviewComment('');
    setLeaveType('HALF_DAY_MORNING');
    setLeaveStartTime('08:00');
    setLeaveEndTime('12:00');
    setLeaveReason('');
  }

  function closeReviewModal() {
    setSelectedRow(null);
    setDrawerError(null);
    setReasonType('OFFICIAL_DUTY');
    setNoteText('');
    setReviewComment('');
    setLeaveType('HALF_DAY_MORNING');
    setLeaveStartTime('08:00');
    setLeaveEndTime('12:00');
    setLeaveReason('');
  }

  const isReviewModalDirty = Boolean(
    selectedRow &&
      (noteText.trim() !== '' ||
        reviewComment.trim() !== '' ||
        leaveReason.trim() !== '' ||
        reasonType !== 'OFFICIAL_DUTY' ||
        leaveType !== 'HALF_DAY_MORNING' ||
        leaveStartTime !== '08:00' ||
        leaveEndTime !== '12:00')
  );

  async function handleAddNote() {
    if (!selectedRow || reviewSubmitLockRef.current || savingNote || savingReview || savingLeave) return;
    if (!noteText.trim()) {
      setDrawerError('กรุณาระบุรายละเอียดหมายเหตุก่อนบันทึก');
      return;
    }
    reviewSubmitLockRef.current = true;
    setSavingNote(true);
    setDrawerError(null);
    setError(null);
    try {
      await apiRequest(`/attendance/${selectedRow.id}/notes`, {
        method: 'POST',
        body: JSON.stringify({
          reasonType,
          noteText: noteText.trim(),
          visibleToEmployee: true,
        }),
      });
      setNoteText('');
      toast.showSuccess(
        'บันทึกหมายเหตุเรียบร้อยแล้ว',
        `บันทึกหมายเหตุสำหรับ ${selectedRow.full_name} โดยไม่แก้ไขข้อมูลสแกนต้นฉบับ`
      );
      await loadData();
      window.dispatchEvent(new CustomEvent('sam-att:attendance-updated'));
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถบันทึกหมายเหตุได้ กรุณาลองใหม่อีกครั้ง';
      setDrawerError(msg);
      toast.showError('บันทึกหมายเหตุไม่สำเร็จ', msg);
    } finally {
      reviewSubmitLockRef.current = false;
      setSavingNote(false);
    }
  }

  const nextPendingRow = useMemo(() => {
    if (!selectedRow) return null;
    const currentIdx = filteredAndSortedItems.findIndex(
      (r) => Number(r.id) === Number(selectedRow.id)
    );
    const ordered =
      currentIdx >= 0
        ? [
            ...filteredAndSortedItems.slice(currentIdx + 1),
            ...filteredAndSortedItems.slice(0, currentIdx),
          ]
        : filteredAndSortedItems;
    return (
      ordered.find(
        (r) =>
          Number(r.id) !== Number(selectedRow.id) &&
          r.review_status !== 'VERIFIED_APPROVED' &&
          r.review_status !== 'REVIEWED' &&
          r.review_status !== 'VERIFIED' &&
          r.review_status !== 'APPROVED'
      ) || null
    );
  }, [filteredAndSortedItems, selectedRow]);

  async function handleConfirmReview(advanceToNext = false) {
    if (!selectedRow || reviewSubmitLockRef.current || savingNote || savingReview || savingLeave) return;
    reviewSubmitLockRef.current = true;
    setSavingReview(true);
    setDrawerError(null);
    setError(null);
    const candidateNext = advanceToNext ? nextPendingRow : null;
    try {
      await apiRequest(`/attendance/${selectedRow.id}/review`, {
        method: 'POST',
        body: JSON.stringify({
          reviewStatus: 'VERIFIED_APPROVED',
          reviewReasonCategory: reasonType,
          reviewComment: reviewComment.trim() || 'ตรวจสอบหลักฐานถูกต้องตามระเบียบโรงพยาบาล',
        }),
      });
      const targetName = selectedRow.full_name;
      if (candidateNext) {
        openReviewModal(candidateNext);
        toast.showSuccess(
          'รับรองผลและเปิดรายการถัดไปแล้ว',
          `ยืนยันผลของ ${targetName} และเลื่อนไปยัง ${candidateNext.full_name}`
        );
      } else {
        closeReviewModal();
        toast.showSuccess('รับรองผลการตรวจสอบแล้ว', `ยืนยันผลการลงเวลาของ ${targetName} เรียบร้อย`);
      }
      await loadData();
      window.dispatchEvent(new CustomEvent('sam-att:attendance-updated'));
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถรับรองผลการตรวจสอบได้ กรุณาลองใหม่อีกครั้ง';
      setDrawerError(msg);
      toast.showError('รับรองผลตรวจสอบไม่สำเร็จ', msg);
    } finally {
      reviewSubmitLockRef.current = false;
      setSavingReview(false);
    }
  }

  async function handleSaveHalfDayLeave() {
    if (!selectedRow || reviewSubmitLockRef.current || savingNote || savingReview || savingLeave) return;
    reviewSubmitLockRef.current = true;
    setSavingLeave(true);
    setDrawerError(null);
    setError(null);
    try {
      await apiRequest('/attendance/leaves', {
        method: 'POST',
        body: JSON.stringify({
          personId: selectedRow.person_id,
          workDate: String(selectedRow.work_date).slice(0, 10),
          shiftAssignmentId: selectedRow.shift_assignment_id ?? null,
          leaveType,
          leaveStartTime,
          leaveEndTime,
          reason:
            leaveReason.trim() ||
            (leaveType === 'HALF_DAY_MORNING' ? 'ลาครึ่งวันเช้า' : 'ลาครึ่งวันบ่าย'),
          autoReprocess: true,
        }),
      });
      const targetName = selectedRow.full_name;
      closeReviewModal();
      toast.showSuccess(
        'บันทึกการลาครึ่งวันและคำนวณใหม่แล้ว',
        `${targetName} (${leaveStartTime}–${leaveEndTime} น.) โดยไม่แก้ไขแม่แบบกะ`
      );
      await loadData();
      window.dispatchEvent(new CustomEvent('sam-att:attendance-updated'));
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถบันทึกการลาครึ่งวันได้ กรุณาลองใหม่อีกครั้ง';
      setDrawerError(msg);
      toast.showError('บันทึกลาครึ่งวันไม่สำเร็จ', msg);
    } finally {
      reviewSubmitLockRef.current = false;
      setSavingLeave(false);
    }
  }

  async function handleReprocessSingleRecord() {
    if (
      !selectedRow ||
      reviewSubmitLockRef.current ||
      savingNote ||
      savingReview ||
      savingLeave ||
      reprocessingSingle
    ) {
      return;
    }
    reviewSubmitLockRef.current = true;
    setReprocessingSingle(true);
    setDrawerError(null);
    setError(null);
    try {
      const workDate = String(selectedRow.work_date || '').slice(0, 10);
      const bkk = getCurrentBangkokDateParts();
      const res = await apiRequest('/attendance/reprocess', {
        method: 'POST',
        body: JSON.stringify({
          dateFrom: workDate,
          dateTo: workDate,
          personId: selectedRow.person_id,
          referenceNowBkk: bkk.nowDateTimeBkk,
        }),
      });
      toast.showSuccess(
        'คำนวณเวรนี้ใหม่เรียบร้อย',
        `ประมวลผล ${selectedRow.full_name} วันที่ ${formatThaiDate(workDate)} (เปลี่ยนแปลง ${res.changedCount ?? 0} รายการ)`
      );
      await loadData();
      // Refresh evidence traces for the selected record
      try {
        const traceRes = await apiRequest(`/attendance/${selectedRow.id}/scans`);
        setSelectedRowScans(traceRes.scans || []);
        setSelectedRowHistory(traceRes.matchingHistory || []);
        setSelectedRowLateBreakdown(traceRes.lateBreakdown || null);
      } catch {
        // non-fatal trace reload
      }
      window.dispatchEvent(new CustomEvent('sam-att:attendance-updated'));
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถคำนวณเวลาปฏิบัติงานของรายการนี้ใหม่ได้';
      setDrawerError(msg);
      toast.showError('คำนวณเวรนี้ใหม่ไม่สำเร็จ', msg);
    } finally {
      reviewSubmitLockRef.current = false;
      setReprocessingSingle(false);
    }
  }

  function formatExpectedWorkHours(startStr?: string | null, endStr?: string | null): string {
    if (!startStr || !endStr) return '—';
    const s = Date.parse(String(startStr).replace(' ', 'T'));
    const e = Date.parse(String(endStr).replace(' ', 'T'));
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return '—';
    const totalMinutes = Math.round((e - s) / 60_000);
    const hrs = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    return mins > 0 ? `${hrs} ชม. ${mins} นาที` : `${hrs} ชั่วโมง`;
  }

  function buildExceptionReasonSummary(row: any): string | null {
    const parts: string[] = [];
    if (Number(row.late_minutes || 0) > 0) {
      parts.push(`มาสายสุทธิ ${row.late_minutes} นาที`);
    }
    if (Number(row.early_checkout_minutes || 0) > 0) {
      parts.push(`ออกก่อนเวลา ${row.early_checkout_minutes} นาที`);
    }
    if (row.status === 'MISSING_CHECKIN') parts.push('ไม่พบหลักฐานสแกนเข้างาน');
    if (row.status === 'MISSING_CHECKOUT') parts.push('ไม่พบหลักฐานสแกนออกงาน');
    if (row.status === 'NO_SCAN') parts.push('ไม่พบข้อมูลสแกนในกะปฏิบัติงานนี้');
    if (row.status === 'PENDING_MAPPING') parts.push('รอเชื่อมโยงรหัสสแกนลายนิ้วมือ (FINGLE_ID)');
    if (row.review_status === 'NEEDS_RE_REVIEW') {
      parts.push('ผลคำนวณเปลี่ยนแปลงหลัง Reprocess จึงต้องตรวจสอบซ้ำ');
    }
    return parts.length > 0 ? parts.join(' · ') : null;
  }

  async function handlePreviewReprocess() {
    setPreviewingReprocess(true);
    setError(null);
    try {
      const bkk = getCurrentBangkokDateParts();
      const res = await apiRequest('/attendance/reprocess/preview', {
        method: 'POST',
        body: JSON.stringify({
          dateFrom: reprocessFrom,
          dateTo: reprocessTo,
          referenceNowBkk: bkk.nowDateTimeBkk,
        }),
      });
      setPreviewResult(res);
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถจำลองผลการคำนวณซ้ำได้';
      setError({ code: err instanceof ApiClientError ? err.code : undefined, message: msg });
      toast.showError('จำลองผลกระทบไม่สำเร็จ', msg);
    } finally {
      setPreviewingReprocess(false);
    }
  }

  async function handleExecuteReprocess() {
    setExecutingReprocess(true);
    setError(null);
    try {
      const bkk = getCurrentBangkokDateParts();
      const res = await apiRequest('/attendance/reprocess', {
        method: 'POST',
        body: JSON.stringify({
          dateFrom: reprocessFrom,
          dateTo: reprocessTo,
          referenceNowBkk: bkk.nowDateTimeBkk,
        }),
      });
      setPreviewResult(null);
      setConfirmReprocessOpen(false);
      toast.showSuccess(
        'คำนวณเวลาปฏิบัติงานซ้ำสำเร็จ',
        `ประมวลผล ${res.totalProcessed} เวร (อัปเดต ${res.updatedCount}, เพิ่มใหม่ ${res.insertedCount})`
      );
      await loadData();
      window.dispatchEvent(new CustomEvent('sam-att:attendance-updated'));
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถคำนวณเวลาปฏิบัติงานซ้ำได้';
      setError({ code: err instanceof ApiClientError ? err.code : undefined, message: msg });
      toast.showError('คำนวณเวลาซ้ำไม่สำเร็จ', msg);
    } finally {
      setExecutingReprocess(false);
    }
  }

  function toggleRowSelected(id: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAllOnPage() {
    const pageIds = pagedItems.map((r) => Number(r.id));
    if (pageIds.length === 0) return;
    const allSelected = pageIds.every((id) => selectedIds.has(id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        pageIds.forEach((id) => next.delete(id));
      } else {
        pageIds.forEach((id) => next.add(id));
      }
      return next;
    });
  }

  async function runBulkReviewPreview(opts?: {
    targetStatus?: 'VERIFIED_APPROVED' | 'REVIEWED' | 'REJECTED';
    comment?: string;
  }) {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBulkPreviewLoading(true);
    setBulkError(null);
    try {
      const res = await apiRequest('/attendance/bulk-review/preview', {
        method: 'POST',
        body: JSON.stringify({
          attendanceIds: ids,
          targetReviewStatus: opts?.targetStatus ?? bulkTargetStatus,
          reviewComment: (opts?.comment ?? bulkComment).trim(),
        }),
      });
      setBulkPreview(res);
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถตรวจสอบสิทธิ์รายการที่เลือกได้';
      setBulkError(msg);
    } finally {
      setBulkPreviewLoading(false);
    }
  }

  function openBulkReviewModal() {
    setBulkResult(null);
    setBulkError(null);
    setBulkPreview(null);
    setBulkModalOpen(true);
    void runBulkReviewPreview();
  }

  async function handleExecuteBulkReview() {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBulkSubmitting(true);
    setBulkError(null);
    try {
      const rowMap = new Map(items.map((r) => [Number(r.id), r]));
      const payloadItems =
        bulkPreview?.eligibleItems && bulkPreview.eligibleItems.length > 0
          ? bulkPreview.eligibleItems.map((e: any) => ({
              id: Number(e.id),
              recordVersion: Number(e.recordVersion ?? 1),
            }))
          : ids.map((id) => ({
              id,
              recordVersion: Number(rowMap.get(id)?.record_version ?? 1),
            }));

      if (payloadItems.length === 0) {
        setBulkError('ไม่มีรายการที่ผ่านเงื่อนไขพร้อมบันทึก กรุณาระบุเหตุผลหรือยกเลิกรายการในงวดปิดรอบ');
        return;
      }

      const res = await apiRequest('/attendance/bulk-review', {
        method: 'POST',
        body: JSON.stringify({
          items: payloadItems,
          targetReviewStatus: bulkTargetStatus,
          reviewReasonCategory: bulkReasonCategory,
          reviewComment: bulkComment.trim(),
        }),
      });
      setBulkResult(res);
      const succeededIds = new Set<number>(
        (res.succeeded || []).map((s: any) => Number(s.id))
      );
      setSelectedIds((prev) => {
        const next = new Set(prev);
        succeededIds.forEach((id) => next.delete(id));
        return next;
      });
      toast.showSuccess(
        `บันทึกผลตรวจสอบแบบกลุ่มสำเร็จ ${res.succeededCount} รายการ`,
        res.failedCount > 0 ? `ไม่ผ่าน ${res.failedCount} รายการ` : undefined
      );
      await loadData();
      window.dispatchEvent(new CustomEvent('sam-att:attendance-updated'));
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถบันทึกการตรวจสอบแบบกลุ่มได้';
      setBulkError(msg);
      toast.showError('ตรวจสอบแบบกลุ่มไม่สำเร็จ', msg);
    } finally {
      setBulkSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        category="บริหารเวลาปฏิบัติงาน"
        title={
          mode === 'management'
            ? 'รายการลงเวลาปฏิบัติงานทั้งหมด'
            : 'ตรวจสอบเวลาปฏิบัติงาน บันทึกเหตุผล และคำนวณเวลาซ้ำ'
        }
        subtitle="ตรวจสอบเวลาสแกนเข้า–ออกงานเทียบกับตารางเวร บันทึกหมายเหตุการลาหรือไปราชการ และรับรองผลตรวจสอบโดยไม่แก้ไขข้อมูลสแกนต้นฉบับ"
        actions={
          <PageHelpAction
            guideKey={mode === 'management' ? 'hrAttendance' : 'attendanceReview'}
            userRole={userRole}
            onNavigate={onNavigate}
          />
        }
      />

      <PeriodFilterBar
        mode={periodMode}
        onModeChange={setPeriodMode}
        dailyDate={dailyDate}
        onDailyDateChange={setDailyDate}
        monthValue={monthValue}
        onMonthValueChange={setMonthValue}
        yearValue={yearValue}
        onYearValueChange={setYearValue}
        customFrom={customFrom}
        onCustomFromChange={setCustomFrom}
        customTo={customTo}
        onCustomToChange={setCustomTo}
        extraFilters={
          <>
            <div className="relative w-full sm:w-64">
              <Search
                className="w-4 h-4 text-[var(--iw-text-secondary)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                aria-label="ค้นหาชื่อบุคลากรหรือรหัส"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="ค้นหาชื่อ หรือ รหัสบุคลากร..."
                className="ent-input ent-input-with-icon pr-4 w-full"
              />
            </div>

            {availableDepartments.length > 0 && (
              <SearchableComboBox
                ariaLabel="กรองตามกลุ่มงาน"
                value={departmentFilter}
                onChange={(val) => {
                  setDepartmentFilter(val);
                  setPage(1);
                }}
                placeholder="ทุกกลุ่มงาน"
                searchPlaceholder="พิมพ์ค้นหากลุ่มงาน..."
                className="w-full sm:w-52"
                options={[
                  { value: '', label: 'ทุกกลุ่มงาน' },
                  ...availableDepartments.map((dept) => ({ value: dept, label: dept })),
                ]}
              />
            )}

            <SearchableComboBox
              ariaLabel="กรองตามสถานะการลงเวลา"
              value={statusFilter}
              onChange={(val) => {
                setStatusFilter(val);
                setPage(1);
              }}
              placeholder="ทุกสถานะการลงเวลา"
              searchPlaceholder="พิมพ์ค้นหาสถานะ..."
              className="w-full sm:w-56"
              options={[
                { value: '', label: 'ทุกสถานะการลงเวลา' },
                { value: 'NORMAL', label: 'ลงเวลาปกติ' },
                { value: 'IN_PROGRESS', label: 'กำลังปฏิบัติงาน (ยังไม่ถึงเวลาออก)' },
                { value: 'LATE_IN_PROGRESS', label: 'เข้าสาย (กำลังปฏิบัติงาน)' },
                { value: 'LATE', label: 'มาสาย' },
                { value: 'EARLY_CHECKOUT', label: 'ออกก่อนเวลา' },
                { value: 'NO_SCAN', label: 'ไม่พบข้อมูลสแกน' },
                { value: 'MISSING_CHECKIN', label: 'ไม่สแกนเข้างาน' },
                { value: 'MISSING_CHECKOUT', label: 'ไม่สแกนออกงาน' },
                { value: 'NEEDS_RE_REVIEW', label: 'ต้องตรวจสอบซ้ำ (หลังคำนวณเวลาใหม่)' },
                { value: 'PENDING_MAPPING', label: 'รอเชื่อมโยงรหัสสแกน' },
              ]}
            />

            <button
              type="button"
              onClick={() => setShowAdvancedFilters((v) => !v)}
              className="ent-btn-secondary w-full sm:w-auto text-[12.5px] px-3"
            >
              <span>ตัวกรองขั้นสูง</span>
              {showAdvancedFilters ? (
                <ChevronUp className="w-3.5 h-3.5 text-[var(--iw-text-secondary)]" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-[var(--iw-text-secondary)]" aria-hidden="true" />
              )}
            </button>

            {showAdvancedFilters && availablePersonnelTypes.length > 0 && (
              <SearchableComboBox
                ariaLabel="กรองตามประเภทบุคลากร"
                value={personnelTypeFilter}
                onChange={(val) => {
                  setPersonnelTypeFilter(val);
                  setPage(1);
                }}
                placeholder="ทุกประเภทบุคลากร"
                searchPlaceholder="พิมพ์ค้นหาประเภทบุคลากร..."
                className="w-full sm:w-56"
                options={[
                  { value: '', label: 'ทุกประเภทบุคลากร' },
                  ...availablePersonnelTypes.map((pt) => ({ value: pt, label: pt })),
                ]}
              />
            )}
          </>
        }
      />

      <ErrorBanner error={error} onRetry={loadData} />

      {/* Unified Operational Metric Strip */}
      <MetricStrip
        items={[
          {
            label: 'รายการเวรที่แสดง',
            value: `${stats.total.toLocaleString('th-TH')} เวร`,
            subtext: `${formatThaiDate(resolvedRange.dateFrom)} – ${formatThaiDate(resolvedRange.dateTo)}`,
            tone: 'primary',
          },
          {
            label: 'ลงเวลาปกติ',
            value: `${stats.normal.toLocaleString('th-TH')} เวร`,
            subtext:
              stats.total > 0
                ? `${stats.normal === stats.total ? '100' : ((stats.normal / stats.total) * 100).toFixed(1)}% ของรายการที่กรอง`
                : 'สแกนเข้า–ออกครบถ้วน',
            tone: 'success',
          },
          {
            label: 'มาสาย / ออกก่อนเวลา',
            value: `${stats.lateOrEarly.toLocaleString('th-TH')} เวร`,
            subtext: 'เกินเวลาผ่อนผันหรือออกก่อนเลิกงาน',
            tone: stats.lateOrEarly > 0 ? 'warning' : 'neutral',
          },
          {
            label: mode === 'review' ? 'รอตรวจ / ต้องตรวจซ้ำ' : 'ขาดสแกน / ไม่ครบคู่',
            value: `${(mode === 'review' ? stats.pendingReview : stats.missingOrNoScan).toLocaleString('th-TH')} เวร`,
            subtext:
              mode === 'review'
                ? 'รายการที่ยังไม่รับรองผล HR'
                : 'ไม่พบสแกนเข้า–ออกหรือขาดฝั่งใดฝั่งหนึ่ง',
            tone:
              (mode === 'review' ? stats.pendingReview : stats.missingOrNoScan) > 0
                ? 'danger'
                : 'success',
          },
        ]}
      />

      {/* Quick Review Queue Switcher (Separates Pending vs Verified cleanly) + Collapsible Reprocess Trigger */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="ent-tab-bar" role="tablist" aria-label="แยกสถานะการตรวจสอบ">
          <button
            type="button"
            role="tab"
            aria-selected={reviewQueueFilter === 'PENDING'}
            onClick={() => {
              setReviewQueueFilter('PENDING');
              setPage(1);
            }}
            className={`ent-tab-btn ${reviewQueueFilter === 'PENDING' ? 'ent-tab-btn-active' : ''}`}
          >
            <span>ต้องตรวจสอบ</span>
            <span className="font-mono text-[12px] tabular-nums opacity-85">
              ({queueCounts.pending})
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={reviewQueueFilter === 'IN_PROGRESS'}
            onClick={() => {
              setReviewQueueFilter('IN_PROGRESS');
              setPage(1);
            }}
            className={`ent-tab-btn ${reviewQueueFilter === 'IN_PROGRESS' ? 'ent-tab-btn-active' : ''}`}
          >
            <span>กำลังปฏิบัติงาน</span>
            <span className="font-mono text-[12px] tabular-nums opacity-85">
              ({queueCounts.inProgress})
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={reviewQueueFilter === 'VERIFIED'}
            onClick={() => {
              setReviewQueueFilter('VERIFIED');
              setPage(1);
            }}
            className={`ent-tab-btn ${reviewQueueFilter === 'VERIFIED' ? 'ent-tab-btn-active' : ''}`}
          >
            <span>ตรวจสอบแล้ว</span>
            <span className="font-mono text-[12px] tabular-nums opacity-85">
              ({queueCounts.verified})
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={reviewQueueFilter === 'ALL'}
            onClick={() => {
              setReviewQueueFilter('ALL');
              setPage(1);
            }}
            className={`ent-tab-btn ${reviewQueueFilter === 'ALL' ? 'ent-tab-btn-active' : ''}`}
          >
            <span>ทั้งหมด</span>
            <span className="font-mono text-[12px] tabular-nums opacity-85">
              ({queueCounts.all})
            </span>
          </button>
        </div>

        {mode === 'review' && (
          <button
            type="button"
            onClick={() => setReprocessExpanded((v) => !v)}
            className="ent-btn-secondary self-start sm:self-auto"
          >
            <RefreshCw className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
            <span>คำนวณเวลาใหม่</span>
            {reprocessExpanded ? (
              <ChevronUp className="w-4 h-4 text-[var(--iw-text-secondary)]" aria-hidden="true" />
            ) : (
              <ChevronDown className="w-4 h-4 text-[var(--iw-text-secondary)]" aria-hidden="true" />
            )}
          </button>
        )}
      </div>

      {mode === 'review' && reprocessExpanded && (
        <div className="his-surface p-5 space-y-4">
          <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
            <div className="space-y-0.5">
              <h2 className="text-[15.5px] font-bold text-[var(--iw-text)]">
                คำนวณผลเวลาปฏิบัติงานซ้ำ (Reprocess)
              </h2>
              <p className="text-[13px] text-[var(--iw-text-secondary)]">
                ใช้เมื่อปรับตารางเวรหรือเชื่อมโยงรหัสสแกนใหม่ โดยไม่แก้ไขข้อมูลสแกนต้นฉบับและหมายเหตุเดิม
              </p>
            </div>

            <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2.5 w-full xl:w-auto">
              <div className="grid grid-cols-1 sm:flex items-center gap-2">
                <input
                  type="date"
                  aria-label="คำนวณซ้ำตั้งแต่วันที่"
                  value={reprocessFrom}
                  onChange={(e) => setReprocessFrom(e.target.value)}
                  className="ent-input font-mono tabular-nums w-full sm:w-auto"
                />
                <span className="text-[13px] text-[var(--iw-text-secondary)] text-center">ถึง</span>
                <input
                  type="date"
                  aria-label="คำนวณซ้ำถึงวันที่"
                  value={reprocessTo}
                  onChange={(e) => setReprocessTo(e.target.value)}
                  className="ent-input font-mono tabular-nums w-full sm:w-auto"
                />
              </div>
              <button
                type="button"
                disabled={previewingReprocess || executingReprocess}
                onClick={handlePreviewReprocess}
                className="ent-btn-secondary w-full sm:w-auto"
              >
                {previewingReprocess ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--iw-primary)]" aria-hidden="true" />
                ) : (
                  <Eye className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                )}
                <span>1. ดูตัวอย่างผลกระทบ</span>
              </button>
              <button
                type="button"
                disabled={executingReprocess}
                onClick={() => setConfirmReprocessOpen(true)}
                className="ent-btn-primary w-full sm:w-auto"
              >
                <Play className="w-4 h-4" aria-hidden="true" />
                <span>2. ยืนยันคำนวณเวลาซ้ำ</span>
              </button>
            </div>
          </div>

          {previewResult && (
            <div className="border border-[var(--iw-primary)]/30 bg-[var(--iw-primary-soft)] rounded-xl p-4 text-[13.5px] space-y-1">
              <div className="font-bold text-[var(--iw-primary-deep)]">
                ผลการจำลองการคำนวณซ้ำ ({formatThaiDate(previewResult.dateFrom)} ถึง{' '}
                {formatThaiDate(previewResult.dateTo)}):
              </div>
              <div className="text-[var(--iw-text)] tabular-nums">
                ประเมินทั้งหมด <strong>{previewResult.totalEvaluated}</strong> เวร · รายการใหม่{' '}
                <strong>{previewResult.newRecordsCount}</strong> · เปลี่ยนแปลงสถานะ{' '}
                <strong>{previewResult.changedCount}</strong> · คงเดิม{' '}
                <strong>{previewResult.unchangedCount}</strong> เวร
              </div>
            </div>
          )}
        </div>
      )}

      {/* Sticky Bulk Action Toolbar (B7) */}
      {selectedIds.size > 0 && (
        <div
          role="region"
          aria-label="แถบดำเนินการตรวจสอบแบบกลุ่ม"
          className="sticky top-[68px] z-20 rounded-xl border border-[var(--iw-primary)]/35 bg-[var(--iw-primary-soft)] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex flex-wrap items-center gap-2.5 text-[13.5px]">
            <ListChecks className="w-4 h-4 text-[var(--iw-primary-deep)] shrink-0" aria-hidden="true" />
            <span className="font-bold text-[var(--iw-primary-deep)] tabular-nums">
              เลือกแล้ว {selectedIds.size.toLocaleString('th-TH')} รายการ
            </span>
            <button
              type="button"
              onClick={toggleSelectAllOnPage}
              className="text-[12.5px] font-semibold text-[var(--iw-primary-deep)] underline underline-offset-2 cursor-pointer"
            >
              สลับเลือกทั้งหน้านี้ ({pagedItems.length})
            </button>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="text-[12.5px] font-medium text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)] cursor-pointer"
            >
              ล้างที่เลือก
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={openBulkReviewModal}
              className="ent-btn-primary h-9 px-4 text-[13px]"
            >
              <CheckSquare className="w-4 h-4" aria-hidden="true" />
              <span>ตรวจสอบ / รับรองผลแบบกลุ่ม ({selectedIds.size})</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Attendance Table (Mobile Card List + Desktop Table) */}
      <div className="his-surface overflow-hidden">
        {loading ? (
          <TableLoadingSkeleton rows={6} cols={6} />
        ) : (
          <>
            {/* Mobile Card View (< md) */}
            <div className="md:hidden divide-y divide-[var(--iw-border)]">
              {pagedItems.length === 0 ? (
                <div className="p-8 text-center text-[14px] text-[var(--iw-text-secondary)]">
                  ไม่พบรายการลงเวลาตามตัวกรองที่เลือก
                </div>
              ) : (
                pagedItems.map((row) => {
                  const rowNotes = notes.filter((n) => n.attendance_id === row.id);
                  const isChecked = selectedIds.has(Number(row.id));
                  return (
                    <div
                      key={row.id}
                      className={`p-4 space-y-3 ${isChecked ? 'bg-[var(--iw-primary-soft)]/40' : 'bg-[var(--iw-surface)]'}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            aria-label={`เลือกรายการ ${row.full_name} วันที่ ${row.work_date}`}
                            checked={isChecked}
                            onChange={() => toggleRowSelected(Number(row.id))}
                            className="mt-1 w-4 h-4 accent-[var(--iw-primary)] shrink-0 cursor-pointer"
                          />
                          <div className="min-w-0">
                            <div className="font-bold text-[15px] text-[var(--iw-text)]">{row.full_name}</div>
                            <div className="text-[12.5px] text-[var(--iw-text-secondary)] mt-0.5">
                              <span className="font-mono">{row.person_id}</span> · สแกน{' '}
                              <span className="font-mono">{row.fingle_id || '—'}</span>
                            </div>
                            <div className="text-[12.5px] text-[var(--iw-text-secondary)] truncate">
                              {row.department_name}
                            </div>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="font-semibold text-[13.5px] text-[var(--iw-text)]">
                            {formatThaiDate(row.work_date)}
                          </div>
                          <div className="text-[12px] font-mono text-[var(--iw-text-secondary)] tabular-nums">
                            {row.shift_name} ({row.scheduled_start?.slice(11, 16)}–
                            {row.scheduled_end?.slice(11, 16)})
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-3 pt-2.5 border-t border-[var(--iw-border)] text-[13px]">
                        <div>
                          <div className="text-[var(--iw-text-secondary)] text-[12px]">เวลาสแกนเข้า</div>
                          {row.check_in_time ? (
                            <div className="font-mono font-bold text-[var(--iw-text)] mt-0.5 tabular-nums">
                              {row.check_in_time.slice(11, 16)} น.
                            </div>
                          ) : (
                            <div className="font-semibold text-[var(--iw-danger-fg)] mt-0.5">ไม่พบสแกนเข้า</div>
                          )}
                        </div>
                        <div>
                          <div className="text-[var(--iw-text-secondary)] text-[12px]">เวลาสแกนออก</div>
                          {row.check_out_time ? (
                            <div className="font-mono font-bold text-[var(--iw-text)] mt-0.5 tabular-nums">
                              {row.check_out_time.slice(11, 16)} น.
                            </div>
                          ) : (
                            <div className="font-semibold text-[var(--iw-warning-fg)] mt-0.5">ไม่พบสแกนออก</div>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <AttendanceStatusText
                            status={row.status}
                            secondaryFlags={row.secondary_flags}
                            earlyCheckoutMinutes={row.early_checkout_minutes}
                          />
                          {row.late_minutes > 0 && (
                            <span className="font-mono text-[12.5px] font-bold text-[var(--iw-warning-fg)] tabular-nums">
                              · สาย {row.late_minutes} น.
                            </span>
                          )}
                          {Number(row.early_checkout_minutes || 0) > 0 && (
                            <span className="font-mono text-[12.5px] font-bold text-[var(--iw-danger-fg)] tabular-nums">
                              · ออกก่อน {row.early_checkout_minutes} น.
                            </span>
                          )}
                        </div>
                        <ReviewStatusLabel status={row.review_status} />
                      </div>

                      {rowNotes.length > 0 && (
                        <div className="p-2.5 rounded-lg bg-[var(--iw-primary-soft)] border border-[var(--iw-border)] text-[12.5px] text-[var(--iw-primary-deep)] space-y-1">
                          {rowNotes.map((n) => (
                            <div key={n.id}>
                              <strong>{REASON_LABELS[n.reason_type] || n.reason_type}:</strong>{' '}
                              {n.note_text}
                            </div>
                          ))}
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => openReviewModal(row)}
                        className="ent-btn-secondary w-full"
                      >
                        <PanelRightOpen className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                        <span>{mode === 'review' ? 'ตรวจสอบหลักฐาน / บันทึกหมายเหตุ' : 'ดูรายละเอียดหลักฐาน'}</span>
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
                    <th className="w-10 text-center">
                      <input
                        type="checkbox"
                        aria-label="เลือกรายการทั้งหมดในหน้านี้"
                        checked={
                          pagedItems.length > 0 &&
                          pagedItems.every((r) => selectedIds.has(Number(r.id)))
                        }
                        onChange={toggleSelectAllOnPage}
                        className="w-4 h-4 accent-[var(--iw-primary)] cursor-pointer"
                      />
                    </th>
                    <SortableHeader
                      label="วันที่ปฏิบัติงาน"
                      sortKey="work_date"
                      activeSortKey={sortKey}
                      sortDir={sortDir}
                      onSort={handleSort}
                    />
                    <SortableHeader
                      label="บุคลากร · หน่วยงาน"
                      sortKey="full_name"
                      activeSortKey={sortKey}
                      sortDir={sortDir}
                      onSort={handleSort}
                    />
                    <SortableHeader
                      label="กะปฏิบัติงาน"
                      sortKey="shift_name"
                      activeSortKey={sortKey}
                      sortDir={sortDir}
                      onSort={handleSort}
                    />
                    <th className="text-center">เวลาเข้า</th>
                    <th className="text-center">เวลาออก</th>
                    <SortableHeader
                      label="นาทีสายสุทธิ"
                      sortKey="late_minutes"
                      activeSortKey={sortKey}
                      sortDir={sortDir}
                      onSort={handleSort}
                      align="right"
                    />
                    <SortableHeader
                      label="นาทีออกก่อนเวลา"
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
                    <SortableHeader
                      label="ผลตรวจ HR"
                      sortKey="review_status"
                      activeSortKey={sortKey}
                      sortDir={sortDir}
                      onSort={handleSort}
                    />
                    <th className="text-right">ตรวจสอบ</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedItems.length === 0 ? (
                    <TableEmptyState colSpan={11} title="ไม่พบรายการลงเวลาตามตัวกรองที่เลือก" />
                  ) : (
                    pagedItems.map((row) => {
                      const rowNotes = notes.filter((n) => n.attendance_id === row.id);
                      const earlyMins = Number(row.early_checkout_minutes || 0);
                      const isChecked = selectedIds.has(Number(row.id));
                      return (
                        <tr key={row.id} className={isChecked ? 'bg-[var(--iw-primary-soft)]/35' : undefined}>
                          <td className="text-center">
                            <input
                              type="checkbox"
                              aria-label={`เลือกรายการ ${row.full_name} วันที่ ${row.work_date}`}
                              checked={isChecked}
                              onChange={() => toggleRowSelected(Number(row.id))}
                              className="w-4 h-4 accent-[var(--iw-primary)] cursor-pointer"
                            />
                          </td>
                          <td className="whitespace-nowrap">
                            <div className="font-semibold text-[var(--iw-text)]">
                              {formatThaiDate(row.work_date)}
                            </div>
                            {Number(row.is_locked_period || 0) === 1 && (
                              <div className="text-[11.5px] text-[var(--iw-danger-fg)] font-semibold mt-0.5">
                                ปิดงวดบัญชีแล้ว
                              </div>
                            )}
                          </td>
                          <td>
                            <div className="font-semibold text-[14px] text-[var(--iw-text)]">{row.full_name}</div>
                            <div className="text-[12px] text-[var(--iw-text-secondary)] mt-0.5">
                              {row.department_name}
                            </div>
                          </td>
                          <td>
                            <div className="font-semibold text-[var(--iw-text)]">{row.shift_name}</div>
                            <div className="text-[12px] font-mono text-[var(--iw-text-secondary)] tabular-nums mt-0.5 whitespace-nowrap">
                              {row.scheduled_start?.slice(11, 16)}–{row.scheduled_end?.slice(11, 16)} น.
                            </div>
                          </td>
                          <td className="text-center font-mono tabular-nums whitespace-nowrap">
                            {row.check_in_time ? (
                              <div className="font-semibold text-[var(--iw-text)]">
                                {row.check_in_time.slice(11, 16)} น.
                              </div>
                            ) : (
                              <span className="text-[var(--iw-danger-fg)] font-sans text-[13px] font-medium">
                                ไม่พบสแกนเข้า
                              </span>
                            )}
                          </td>
                          <td className="text-center font-mono tabular-nums whitespace-nowrap">
                            {row.check_out_time ? (
                              <div className="font-semibold text-[var(--iw-text)]">
                                {row.check_out_time.slice(11, 16)} น.
                              </div>
                            ) : (
                              <span className="text-[var(--iw-warning-fg)] font-sans text-[13px] font-medium">
                                ไม่พบสแกนออก
                              </span>
                            )}
                          </td>
                          <td className="text-right font-mono tabular-nums whitespace-nowrap">
                            {row.late_minutes > 0 ? (
                              <span className="font-bold text-[var(--iw-warning-fg)]">{row.late_minutes} น.</span>
                            ) : (
                              <span className="text-[var(--iw-text-muted)]">0</span>
                            )}
                          </td>
                          <td className="text-right font-mono tabular-nums whitespace-nowrap">
                            {earlyMins > 0 ? (
                              <span className="font-bold text-[var(--iw-danger-fg)]">{earlyMins} น.</span>
                            ) : (
                              <span className="text-[var(--iw-text-muted)]">0</span>
                            )}
                          </td>
                          <td>
                            <AttendanceStatusText
                              status={row.status}
                              secondaryFlags={row.secondary_flags}
                              earlyCheckoutMinutes={row.early_checkout_minutes}
                            />
                            {getNoScanOrMappingHint(row) && (
                              <div className="text-[11.5px] text-[var(--iw-danger-fg)] mt-1 leading-snug">
                                {getNoScanOrMappingHint(row)}
                              </div>
                            )}
                            {row.leave_type && (
                              <div className="text-[12px] text-[var(--iw-primary-deep)] mt-1">
                                ลาบางส่วน ({row.leave_start_time}–{row.leave_end_time} น.)
                              </div>
                            )}
                          </td>
                          <td>
                            <ReviewStatusLabel status={row.review_status} />
                            {row.review_reason && (
                              <div className="text-[12px] text-[var(--iw-text-secondary)] mt-1">{row.review_reason}</div>
                            )}
                            {rowNotes.map((n) => (
                              <div key={n.id} className="text-[12px] text-[var(--iw-primary-deep)] mt-1">
                                {REASON_LABELS[n.reason_type] || n.reason_type}: {n.note_text}
                                {Number(n.needs_re_review) === 1 && (
                                  <span className="ml-1 text-[var(--iw-danger-fg)] font-semibold">(ต้องตรวจซ้ำ)</span>
                                )}
                              </div>
                            ))}
                          </td>
                          <td className="text-right">
                            <button
                              type="button"
                              data-testid={`hr-review-open-btn-${row.id}`}
                              onClick={() => openReviewModal(row)}
                              className="ent-btn-secondary h-8 px-3 text-[12.5px] whitespace-nowrap"
                            >
                              <PanelRightOpen className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                              <span>{mode === 'review' ? 'ตรวจสอบ / หมายเหตุ' : 'ดูรายละเอียด'}</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}

        <TablePaginationBar
          totalItems={filteredAndSortedItems.length}
          currentPage={page}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
      </div>

      {/* Centered Review Modal for Inspecting Raw Scan Evidence & Recording HR Review (UX-04 / IW-08) */}
      <CenteredModal
        open={Boolean(selectedRow)}
        onClose={closeReviewModal}
        testId="hr-review-modal"
        maxWidthClass="max-w-[min(1160px,95vw)]"
        maxHeightClass="max-h-[90dvh]"
        isDirty={isReviewModalDirty}
        disableClose={savingNote || savingReview || savingLeave || reprocessingSingle}
        kickerText="หน้าต่างตรวจสอบหลักฐานการสแกนและบันทึกหมายเหตุ HR (Smart Evidence Workspace)"
        title={selectedRow ? `${selectedRow.full_name}` : ''}
        subtitle={
          selectedRow
            ? `วันที่ปฏิบัติงาน: ${formatThaiDate(selectedRow.work_date)} · ${selectedRow.shift_name}`
            : ''
        }
        footer={
          selectedRow ? (
            <>
              <button
                type="button"
                data-testid="hr-review-reprocess-btn"
                disabled={reprocessingSingle || savingNote || savingReview || savingLeave}
                onClick={handleReprocessSingleRecord}
                className="ent-btn-secondary w-full sm:w-auto"
                title="คำนวณเวลาปฏิบัติงานเฉพาะบุคลากรและวันที่นี้ใหม่โดยไม่แก้ข้อมูลสแกนดิบ"
              >
                {reprocessingSingle ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--iw-primary)]" aria-hidden="true" />
                ) : (
                  <RefreshCw className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                )}
                <span>{reprocessingSingle ? 'กำลังคำนวณใหม่...' : 'คำนวณเวรนี้ซ้ำ'}</span>
              </button>
              <button
                type="button"
                data-testid="hr-review-save-note-btn"
                disabled={savingNote || savingReview || savingLeave || reprocessingSingle}
                onClick={handleAddNote}
                className="ent-btn-secondary w-full sm:w-auto"
              >
                {savingNote ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--iw-primary)]" aria-hidden="true" />
                ) : (
                  <FileText className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                )}
                <span>{savingNote ? 'กำลังบันทึก...' : 'บันทึกหมายเหตุ'}</span>
              </button>
              <button
                type="button"
                data-testid="hr-review-confirm-btn"
                disabled={savingReview || savingNote || savingLeave || reprocessingSingle}
                onClick={() => handleConfirmReview(false)}
                className="ent-btn-primary w-full sm:w-auto"
              >
                {savingReview ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                )}
                <span>{savingReview ? 'กำลังรับรองผล...' : 'ยืนยันรับรองผลตรวจสอบ HR'}</span>
              </button>
              {nextPendingRow && (
                <button
                  type="button"
                  data-testid="hr-review-smart-next-btn"
                  disabled={savingReview || savingNote || savingLeave || reprocessingSingle}
                  onClick={() => handleConfirmReview(true)}
                  className="ent-btn-secondary w-full sm:w-auto"
                  title={`รับรองรายการนี้แล้วเปิด ${nextPendingRow.full_name} ต่อทันที`}
                >
                  <span>รับรองและไปรายการถัดไป</span>
                </button>
              )}
            </>
          ) : undefined
        }
      >
        {selectedRow && (
          <div className="space-y-5">
            {drawerError && (
              <div
                role="alert"
                data-testid="hr-review-modal-error"
                className="p-3.5 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/30 text-[var(--iw-danger-fg)] text-[13px] font-medium"
              >
                {drawerError}
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* Left Column: Employee/Shift Evidence, Work Schedule, Exception Reason, Late Breakdown & Raw Scan Usage Trace */}
              <div className="lg:col-span-6 space-y-5 min-w-0">
                {/* Employee & Shift Summary (Flat Hairline Surface) */}
                <div className="divide-y divide-[var(--iw-border)] rounded-xl border border-[var(--iw-border)] bg-[var(--iw-surface)] overflow-hidden">
                  <div className="p-4 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[12px] text-[var(--iw-text-secondary)]">
                        รหัสบุคลากร · รหัสลายนิ้วมือ · กลุ่มงาน
                      </div>
                      <div className="font-mono font-bold text-[var(--iw-text)] text-[13.5px] mt-0.5 break-words">
                        {selectedRow.person_id} · สแกน{' '}
                        <span className={!selectedRow.fingle_id ? 'text-[var(--iw-danger-fg)]' : ''}>
                          {selectedRow.fingle_id || 'ยังไม่ผูก'}
                        </span>{' '}
                        ·{' '}
                        <span className="font-sans font-medium text-[var(--iw-text-secondary)]">
                          {selectedRow.department_name}
                        </span>
                      </div>
                    </div>
                    <AttendanceStatusText
                      status={selectedRow.status}
                      secondaryFlags={selectedRow.secondary_flags}
                      earlyCheckoutMinutes={selectedRow.early_checkout_minutes}
                    />
                  </div>

                  {/* IW-08: Work Schedule & Expected Working Hours */}
                  <div className="px-4 py-3 bg-[var(--iw-surface-subtle)] grid grid-cols-1 sm:grid-cols-3 gap-3 text-[12.5px]">
                    <div>
                      <div className="text-[var(--iw-text-secondary)]">ตารางเวรที่กำหนด</div>
                      <div className="font-semibold text-[var(--iw-text)] mt-0.5">
                        {selectedRow.shift_name}
                        {selectedRow.shift_code ? (
                          <span className="font-mono text-[11.5px] text-[var(--iw-text-secondary)] ml-1">
                            ({selectedRow.shift_code})
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--iw-text-secondary)]">เวลาปฏิบัติงานตามแผน</div>
                      <div className="font-mono font-semibold text-[var(--iw-text)] mt-0.5 tabular-nums">
                        {selectedRow.scheduled_start?.slice(11, 16) || '—'}–
                        {selectedRow.scheduled_end?.slice(11, 16) || '—'} น.
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--iw-text-secondary)]">ชั่วโมงปฏิบัติงานที่คาดหวัง</div>
                      <div className="font-mono font-semibold text-[var(--iw-primary-deep)] mt-0.5 tabular-nums">
                        {formatExpectedWorkHours(
                          selectedRow.evaluated_start_time || selectedRow.scheduled_start,
                          selectedRow.evaluated_end_time || selectedRow.scheduled_end
                        )}
                      </div>
                    </div>
                  </div>

                  {/* IW-08: Exception Reason Highlight */}
                  {buildExceptionReasonSummary(selectedRow) && (
                    <div
                      data-testid="hr-review-exception-reason"
                      className="px-4 py-2.5 bg-[var(--iw-warning-soft)] text-[12.5px] text-[var(--iw-warning-fg)] font-medium"
                    >
                      <strong>เหตุผลความผิดปกติ:</strong> {buildExceptionReasonSummary(selectedRow)}
                    </div>
                  )}

                  {getNoScanOrMappingHint(selectedRow) && (
                    <div className="px-4 py-2.5 bg-[var(--iw-danger-soft)] text-[12.5px] text-[var(--iw-danger-fg)] font-medium">
                      {getNoScanOrMappingHint(selectedRow)}
                    </div>
                  )}

                  {(selectedRow.leave_type || Number(selectedRow.early_checkout_minutes || 0) > 0) && (
                    <div className="px-4 py-2.5 flex flex-wrap gap-2 text-[12.5px] bg-[var(--iw-surface-subtle)]">
                      {selectedRow.leave_type && (
                        <StatusBadge tone="primary">
                          ลาบางส่วน {selectedRow.leave_start_time}–{selectedRow.leave_end_time} น. (ประเมินช่วง{' '}
                          {selectedRow.evaluated_start_time?.slice(11, 16)}–
                          {selectedRow.evaluated_end_time?.slice(11, 16)} น.)
                        </StatusBadge>
                      )}
                      {Number(selectedRow.early_checkout_minutes || 0) > 0 && (
                        <StatusBadge tone="danger">
                          ออกก่อนเวลา {selectedRow.early_checkout_minutes} นาที
                        </StatusBadge>
                      )}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-[var(--iw-border)] text-[13px] bg-[var(--iw-surface-subtle)]">
                    <div className="p-4">
                      <div className="text-[12px] text-[var(--iw-text-secondary)]">หลักฐานเวลาสแกนเข้า</div>
                      <div className="font-mono font-semibold text-[var(--iw-text)] mt-1 tabular-nums">
                        {selectedRow.check_in_time
                          ? formatThaiDateTime(selectedRow.check_in_time)
                          : 'ไม่พบข้อมูลสแกนเข้า'}
                      </div>
                      <div className="font-mono text-[11.5px] text-[var(--iw-text-secondary)] mt-0.5">
                        Raw Scan: #{selectedRow.check_in_raw_scan_id || '—'}
                      </div>
                    </div>

                    <div className="p-4">
                      <div className="text-[12px] text-[var(--iw-text-secondary)]">หลักฐานเวลาสแกนออก</div>
                      <div className="font-mono font-semibold text-[var(--iw-text)] mt-1 tabular-nums">
                        {selectedRow.check_out_time
                          ? formatThaiDateTime(selectedRow.check_out_time)
                          : 'ไม่พบข้อมูลสแกนออก'}
                      </div>
                      <div className="font-mono text-[11.5px] text-[var(--iw-text-secondary)] mt-0.5">
                        Raw Scan: #{selectedRow.check_out_raw_scan_id || '—'}
                      </div>
                    </div>
                  </div>

                  {/* Net Late Minutes & Deductible Grace Period Calculation Breakdown */}
                  <div className="p-4 bg-[var(--iw-surface)] space-y-2 text-[13px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-[var(--iw-primary-deep)]">
                        รายละเอียดการคำนวณนาทีสายสุทธิ (หักเวลาผ่อนผันตามกะ)
                      </span>
                      <span className="text-[11.5px] font-mono text-[var(--iw-text-secondary)]">
                        เวร #{selectedRow.id} · เวอร์ชัน #{selectedRow.record_version ?? 1}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5 pt-1">
                      <div className="p-2.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)]">
                        <div className="text-[11.5px] text-[var(--iw-text-secondary)]">เวลาเริ่มงานที่ประเมิน</div>
                        <div className="font-mono font-bold text-[var(--iw-text)] mt-0.5 tabular-nums">
                          {(
                            selectedRowLateBreakdown?.evaluatedStartTime ||
                            selectedRow.evaluated_start_time ||
                            selectedRow.scheduled_start ||
                            ''
                          ).slice(11, 16) || '—'}{' '}
                          น.
                        </div>
                      </div>
                      <div className="p-2.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)]">
                        <div className="text-[11.5px] text-[var(--iw-text-secondary)]">สายก่อนหักผ่อนผัน</div>
                        <div className="font-mono font-bold text-[var(--iw-text)] mt-0.5 tabular-nums">
                          {selectedRowLateBreakdown?.actualLateMinutes ??
                            (Number(selectedRow.late_minutes || 0) > 0
                              ? Number(selectedRow.late_minutes || 0) +
                                Number(selectedRow.grace_minutes || 0)
                              : 0)}{' '}
                          นาที
                        </div>
                      </div>
                      <div className="p-2.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)]">
                        <div className="text-[11.5px] text-[var(--iw-text-secondary)]">ระยะเวลาผ่อนผัน</div>
                        <div className="font-mono font-bold text-[var(--iw-success-fg)] mt-0.5 tabular-nums">
                          {selectedRowLateBreakdown?.graceMinutes ??
                            Number(selectedRow.grace_minutes ?? 15)}{' '}
                          นาที
                        </div>
                      </div>
                      <div className="p-2.5 rounded-lg bg-[var(--iw-primary-soft)] border border-[var(--iw-primary)]/30">
                        <div className="text-[11.5px] font-semibold text-[var(--iw-primary-deep)]">นาทีสายสุทธิ</div>
                        <div className="font-mono font-bold text-[var(--iw-primary-deep)] mt-0.5 tabular-nums">
                          {selectedRowLateBreakdown?.netLateMinutes ??
                            Number(selectedRow.late_minutes || 0)}{' '}
                          นาที
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Raw Scan Usage Trace (ATT-09: Used vs Extra Unused Scans) */}
                <div className="space-y-2.5">
                  <div className="border-b border-[var(--iw-border)] pb-1.5">
                    <h4 className="text-[14.5px] font-bold text-[var(--iw-text)]">
                      รายการสแกนทั้งหมดของบุคลากรในช่วงเวรนี้ ({selectedRowScans.length} รายการ)
                    </h4>
                    <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                      แสดงสแกนที่ถูกนำไปจับคู่เป็นเข้า/ออกงาน กะอื่น และสแกนเพิ่มเติมที่ไม่ได้ถูกใช้ซ้ำ
                    </p>
                  </div>
                  {loadingDrawerScans ? (
                    <div className="text-[13px] text-[var(--iw-text-secondary)] py-2">กำลังโหลดรายการสแกน...</div>
                  ) : selectedRowScans.length === 0 ? (
                    <div className="text-[13px] text-[var(--iw-text-secondary)] py-2">ไม่พบข้อมูลสแกนดิบในช่วงเวลาใกล้เคียง</div>
                  ) : (
                    <div className="divide-y divide-[var(--iw-border)] border border-[var(--iw-border)] rounded-xl bg-[var(--iw-surface)] text-[13px]">
                      {selectedRowScans.map((sc) => (
                        <div key={sc.id} className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <span className="font-mono font-bold text-[var(--iw-text)] tabular-nums">{sc.canonical_bkk_time}</span>
                            <span className="text-[12px] font-mono text-[var(--iw-text-secondary)] ml-2">
                              (สแกน #{sc.id} · เครื่อง #{sc.machine_no})
                            </span>
                          </div>
                          <StatusBadge
                            tone={
                              sc.relationToShift === 'USED_AS_IN_THIS_SHIFT'
                                ? 'success'
                                : sc.relationToShift === 'USED_AS_OUT_THIS_SHIFT'
                                ? 'info'
                                : sc.relationToShift === 'USED_BY_OTHER_SHIFT'
                                ? 'primary'
                                : 'neutral'
                            }
                          >
                            {sc.relationToShift === 'USED_AS_IN_THIS_SHIFT'
                              ? 'ใช้เป็นสแกนเข้ากะนี้'
                              : sc.relationToShift === 'USED_AS_OUT_THIS_SHIFT'
                              ? 'ใช้เป็นสแกนออกกะนี้'
                              : sc.relationToShift === 'USED_BY_OTHER_SHIFT'
                              ? `ใช้โดยกะอื่น (${sc.usage_shift_code || `#${sc.usage_attendance_id}`})`
                              : 'สแกนเพิ่มเติม (ไม่ถูกใช้)'}
                          </StatusBadge>
                        </div>
                      ))}
                    </div>
                  )}
                  {selectedRowHistory.length > 0 && (
                    <div className="p-3 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/30 text-[12.5px] text-[var(--iw-text)] space-y-1">
                      <div className="font-bold text-[var(--iw-warning-fg)]">ประวัติการเปลี่ยนแปลงผลจับคู่ (Reprocess):</div>
                      {selectedRowHistory.slice(0, 3).map((mh) => (
                        <div key={mh.id} className="font-mono">
                          {mh.previous_status} → {mh.new_status} ({mh.change_reason}) โดย {mh.triggered_by}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* IW-08: Previous HR Review History & Existing Notes for this record */}
                  {(() => {
                    const recordNotes = notes.filter((n) => Number(n.attendance_id) === Number(selectedRow.id));
                    const recordReviews = reviewHistory.filter(
                      (rh) => Number(rh.attendance_id) === Number(selectedRow.id)
                    );
                    return (
                      <div
                        data-testid="hr-review-history-panel"
                        className="p-3.5 rounded-xl bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-2 text-[12.5px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-[var(--iw-text)]">
                            ประวัติหมายเหตุและการรับรองผล HR ก่อนหน้า
                          </span>
                          <ReviewStatusLabel status={selectedRow.review_status} />
                        </div>
                        {recordNotes.length === 0 && recordReviews.length === 0 ? (
                          <div className="text-[var(--iw-text-secondary)]">
                            ยังไม่มีหมายเหตุหรือประวัติการรับรองผล HR สำหรับเวรนี้
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            {recordNotes.map((n) => (
                              <div
                                key={`note-${n.id}`}
                                className="p-2 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)] text-[var(--iw-text)]"
                              >
                                <span className="font-semibold text-[var(--iw-primary-deep)]">
                                  {REASON_LABELS[n.reason_type] || n.reason_type}:
                                </span>{' '}
                                {n.note_text}
                                {n.created_by ? (
                                  <span className="text-[11px] text-[var(--iw-text-secondary)] ml-1.5">
                                    (โดย {n.created_by})
                                  </span>
                                ) : null}
                              </div>
                            ))}
                            {recordReviews.slice(0, 5).map((rh) => (
                              <div
                                key={`rev-${rh.id}`}
                                className="p-2 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)] text-[12px] text-[var(--iw-text)]"
                              >
                                <span className="font-mono font-semibold text-[var(--iw-success-fg)]">
                                  {rh.new_review_status || rh.review_status}
                                </span>{' '}
                                {rh.review_comment ? `— ${rh.review_comment}` : ''}
                                {rh.reviewed_by ? (
                                  <span className="text-[11px] text-[var(--iw-text-secondary)] ml-1.5">
                                    (โดย {rh.reviewed_by}
                                    {rh.reviewed_at ? ` · ${formatThaiDateTime(rh.reviewed_at)}` : ''})
                                  </span>
                                ) : null}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>

              {/* Right Column: Half-Day Leave Recording + HR Note & Verification Form */}
              <div className="lg:col-span-6 space-y-5 min-w-0">
                {/* Compact Half-Day Leave Recording (ATT-15 — never modifies shift template) */}
                <div className="space-y-3 p-4 rounded-xl bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)]">
                  <div>
                    <h4 className="text-[14.5px] font-bold text-[var(--iw-text)]">
                      บันทึกการลาครึ่งวันสำหรับเวรนี้ (ไม่แก้ไขแม่แบบกะ)
                    </h4>
                    <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                      ระบบจะปรับช่วงเวลาที่ใช้ประเมินมาสาย/ออกก่อนเวลาเฉพาะรายการนี้และคำนวณเวลาใหม่ทันที
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <select
                      aria-label="ประเภทการลาครึ่งวัน"
                      value={leaveType}
                      disabled={savingLeave || savingNote || savingReview}
                      onChange={(e) => {
                        const val = e.target.value as 'HALF_DAY_MORNING' | 'HALF_DAY_AFTERNOON';
                        setLeaveType(val);
                        if (val === 'HALF_DAY_MORNING') {
                          setLeaveStartTime('08:00');
                          setLeaveEndTime('12:00');
                        } else {
                          setLeaveStartTime('12:00');
                          setLeaveEndTime('16:00');
                        }
                      }}
                      className="ent-input w-full"
                    >
                      <option value="HALF_DAY_MORNING">ลาครึ่งวันเช้า</option>
                      <option value="HALF_DAY_AFTERNOON">ลาครึ่งวันบ่าย</option>
                    </select>
                    <input
                      type="time"
                      aria-label="เวลาเริ่มลา"
                      value={leaveStartTime}
                      disabled={savingLeave || savingNote || savingReview}
                      onChange={(e) => setLeaveStartTime(e.target.value)}
                      className="ent-input font-mono w-full tabular-nums"
                    />
                    <input
                      type="time"
                      aria-label="เวลาสิ้นสุดการลา"
                      value={leaveEndTime}
                      disabled={savingLeave || savingNote || savingReview}
                      onChange={(e) => setLeaveEndTime(e.target.value)}
                      className="ent-input font-mono w-full tabular-nums"
                    />
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={leaveReason}
                      disabled={savingLeave || savingNote || savingReview}
                      onChange={(e) => setLeaveReason(e.target.value)}
                      placeholder="เหตุผลการลาครึ่งวัน (เช่น ลากิจช่วงเช้า / ลาป่วยช่วงบ่าย)"
                      className="ent-input flex-1"
                    />
                    <button
                      type="button"
                      data-testid="hr-review-save-leave-btn"
                      disabled={savingLeave || savingNote || savingReview}
                      onClick={handleSaveHalfDayLeave}
                      className="ent-btn-secondary shrink-0 disabled:opacity-60"
                    >
                      <span>{savingLeave ? 'กำลังบันทึก...' : 'บันทึกลาครึ่งวัน & คำนวณใหม่'}</span>
                    </button>
                  </div>
                </div>

                {/* HR Note & Verification Form */}
                <div className="space-y-4 p-4 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                  <div className="border-b border-[var(--iw-border)] pb-2">
                    <h4 className="text-[15px] font-bold text-[var(--iw-text)]">
                      บันทึกเหตุผลและรับรองผลการตรวจสอบ
                    </h4>
                    <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                      การบันทึกหมายเหตุจะจัดเก็บแยกในตารางประวัติโดยไม่แก้ไขเวลาสแกนต้นฉบับจากเครื่องสแกน
                    </p>
                  </div>

                  <div>
                    <label className="ent-label">
                      ประเภทเหตุผลประกอบการตรวจสอบ <RequiredMark />
                    </label>
                    <SearchableComboBox
                      ariaLabel="ประเภทเหตุผลประกอบการตรวจสอบ"
                      value={reasonType}
                      disabled={savingNote || savingReview || savingLeave}
                      onChange={setReasonType}
                      allowClear={false}
                      searchPlaceholder="พิมพ์ค้นหาประเภทเหตุผล..."
                      options={[
                        { value: 'OFFICIAL_DUTY', label: 'ไปราชการ / อบรมภายนอก' },
                        { value: 'ANNUAL_LEAVE', label: 'ลาพักผ่อน / ลากิจ / ลาป่วย' },
                        { value: 'HALF_DAY_LEAVE', label: 'ลาครึ่งวัน (เช้า / บ่าย)' },
                        {
                          value: 'EARLY_CHECKOUT_OFFICIAL',
                          label: 'ออกก่อนเวลา (ไปราชการ / ภารกิจหน่วยงาน)',
                        },
                        {
                          value: 'EARLY_CHECKOUT_EMERGENCY',
                          label: 'ออกก่อนเวลา (เหตุฉุกเฉิน / ได้รับอนุญาต)',
                        },
                        {
                          value: 'FORGOT_CHECKOUT_VERIFIED',
                          label: 'ลืมสแกนออกงาน (มีหลักฐานปฏิบัติงานจริง)',
                        },
                        { value: 'SCANNER_ISSUE', label: 'เครื่องสแกนขัดข้องชั่วคราว' },
                      ]}
                    />
                  </div>

                  <div>
                    <label className="ent-label">
                      รายละเอียดหมายเหตุ (แสดงให้บุคลากรทราบในหน้าส่วนตัว) <RequiredMark />
                    </label>
                    <input
                      type="text"
                      data-testid="hr-review-note-input"
                      value={noteText}
                      disabled={savingNote || savingReview || savingLeave}
                      onChange={(e) => setNoteText(e.target.value)}
                      placeholder="ระบุเลขที่หนังสือส่งตัว หรือรายละเอียดการลา..."
                      className="ent-input w-full"
                    />
                  </div>

                  <div>
                    <label className="ent-label">ความเห็นการรับรองผลของเจ้าหน้าที่ HR</label>
                    <input
                      type="text"
                      data-testid="hr-review-comment-input"
                      value={reviewComment}
                      disabled={savingNote || savingReview || savingLeave}
                      onChange={(e) => setReviewComment(e.target.value)}
                      placeholder="เช่น ตรวจสอบใบลาและหนังสืออนุมัติถูกต้องครบถ้วน..."
                      className="ent-input w-full"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </CenteredModal>

      <ConfirmDialog
        open={confirmReprocessOpen}
        onCancel={() => !executingReprocess && setConfirmReprocessOpen(false)}
        onConfirm={handleExecuteReprocess}
        title="ยืนยันการคำนวณผลเวลาปฏิบัติงานซ้ำ (Reprocess)"
        description={`ระบบจะประมวลผลการจับคู่เวลาสแกนกับตารางเวรในช่วงวันที่ ${formatThaiDate(reprocessFrom)} ถึง ${formatThaiDate(reprocessTo)} โดยไม่แก้ไขข้อมูลสแกนต้นฉบับและหมายเหตุเดิม`}
        confirmLabel={executingReprocess ? 'กำลังคำนวณเวลาซ้ำ...' : 'ยืนยันคำนวณเวลาซ้ำ'}
        variant="primary"
        loading={executingReprocess}
      />

      {/* B7: Bulk HR Review Modal */}
      <SharedModal
        open={bulkModalOpen}
        onClose={() => !bulkSubmitting && setBulkModalOpen(false)}
        kickerText="ตรวจสอบและรับรองผล HR แบบกลุ่ม"
        title={`ดำเนินการตรวจสอบรายการลงเวลาแบบกลุ่ม (${selectedIds.size} รายการที่เลือก)`}
        subtitle="ระบบตรวจสอบการปิดรอบบัญชีเดือน เหตุผลประกอบ และเลขเวอร์ชันข้อมูล (Optimistic Lock) ก่อนบันทึกทุกครั้ง"
        maxWidthClass="max-w-3xl"
      >
        <div className="space-y-4">
          {bulkError && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/30 text-[var(--iw-danger-fg)] text-[13px] font-medium"
            >
              {bulkError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="ent-label">
                สถานะการตรวจสอบปลายทาง <RequiredMark />
              </label>
              <select
                value={bulkTargetStatus}
                disabled={bulkSubmitting}
                onChange={(e) => {
                  const val = e.target.value as 'VERIFIED_APPROVED' | 'REVIEWED' | 'REJECTED';
                  setBulkTargetStatus(val);
                  void runBulkReviewPreview({ targetStatus: val });
                }}
                className="ent-input w-full"
              >
                <option value="VERIFIED_APPROVED">ยืนยันรับรองผล HR (VERIFIED_APPROVED)</option>
                <option value="REVIEWED">ตรวจสอบแล้ว (REVIEWED)</option>
                <option value="REJECTED">ปฏิเสธ / ตีกลับ (REJECTED)</option>
              </select>
            </div>
            <div>
              <label className="ent-label">หมวดเหตุผลการตรวจสอบ</label>
              <select
                value={bulkReasonCategory}
                disabled={bulkSubmitting}
                onChange={(e) => setBulkReasonCategory(e.target.value)}
                className="ent-input w-full"
              >
                <option value="VERIFIED_BY_HR">ตรวจสอบและรับรองผลถูกต้อง</option>
                <option value="OFFICIAL_DUTY">ไปราชการ / อบรมภายนอก</option>
                <option value="ANNUAL_LEAVE">ลาพักผ่อน / ลากิจ / ลาป่วย</option>
                <option value="FORGOT_CHECKOUT_VERIFIED">ลืมสแกนออก (มีหลักฐานปฏิบัติงานจริง)</option>
                <option value="SCANNER_ISSUE">เครื่องสแกนขัดข้องชั่วคราว</option>
              </select>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-end">
            <div className="flex-1">
              <label className="ent-label">
                เหตุผล / ความเห็น HR (จำเป็นสำหรับรายการสาย ขาดสแกน หรือปฏิเสธผล)
              </label>
              <input
                type="text"
                disabled={bulkSubmitting}
                value={bulkComment}
                onChange={(e) => setBulkComment(e.target.value)}
                placeholder="ระบุเลขที่หนังสือ คำชี้แจง หรือเหตุผลประกอบการรับรอง..."
                className="ent-input w-full"
              />
            </div>
            <button
              type="button"
              disabled={bulkPreviewLoading || bulkSubmitting}
              onClick={() => runBulkReviewPreview()}
              className="ent-btn-secondary shrink-0"
            >
              {bulkPreviewLoading ? (
                <Loader2 className="w-4 h-4 animate-spin text-[var(--iw-primary)]" aria-hidden="true" />
              ) : (
                <Eye className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
              )}
              <span>ตรวจสอบความพร้อมใหม่</span>
            </button>
          </div>

          {bulkPreview && (
            <div className="space-y-3 pt-1">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3.5 rounded-xl bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/25">
                  <div className="text-[12px] font-semibold text-[var(--iw-success-fg)]">
                    พร้อมบันทึก (Eligible)
                  </div>
                  <div className="text-[20px] font-bold font-mono tabular-nums text-[var(--iw-success-fg)] mt-0.5">
                    {bulkPreview.eligibleCount} รายการ
                  </div>
                </div>
                <div className="p-3.5 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/25">
                  <div className="text-[12px] font-semibold text-[var(--iw-warning-fg)]">
                    ข้าม / ไม่ผ่านเงื่อนไข (Ineligible)
                  </div>
                  <div className="text-[20px] font-bold font-mono tabular-nums text-[var(--iw-warning-fg)] mt-0.5">
                    {bulkPreview.ineligibleCount} รายการ
                  </div>
                </div>
              </div>

              {bulkPreview.ineligibleItems?.length > 0 && (
                <div className="rounded-xl border border-[var(--iw-warning)]/30 bg-[var(--iw-warning-soft)]/70 p-3.5 space-y-1.5 max-h-40 overflow-y-auto text-[12.5px]">
                  <div className="font-bold text-[var(--iw-warning-fg)] flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>รายการที่ไม่สามารถบันทึกได้ในรอบนี้:</span>
                  </div>
                  {bulkPreview.ineligibleItems.map((inv: any) => (
                    <div key={inv.id} className="text-[var(--iw-text)]">
                      <span className="font-mono font-semibold">เวร #{inv.id}</span>
                      {inv.fullName ? ` · ${inv.fullName}` : ''} —{' '}
                      <span className="text-[var(--iw-danger-fg)]">{inv.reasonThai}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {bulkResult && (
            <div className="rounded-xl border border-[var(--iw-primary)]/30 bg-[var(--iw-primary-soft)] p-4 space-y-2 text-[13px]">
              <div className="font-bold text-[var(--iw-primary-deep)]">
                สรุปผลดำเนินการแบบกลุ่ม: สำเร็จ {bulkResult.succeededCount} รายการ · ไม่สำเร็จ{' '}
                {bulkResult.failedCount} รายการ
              </div>
              {bulkResult.failed?.length > 0 && (
                <div className="space-y-1 max-h-32 overflow-y-auto text-[var(--iw-danger-fg)]">
                  {bulkResult.failed.map((f: any) => (
                    <div key={f.id}>
                      เวร #{f.id}: {f.message} ({f.reasonCode})
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 pt-3 border-t border-[var(--iw-border)]">
            <button
              type="button"
              disabled={bulkSubmitting}
              onClick={() => setBulkModalOpen(false)}
              className="ent-btn-secondary w-full sm:w-auto"
            >
              ปิดหน้าต่าง
            </button>
            <button
              type="button"
              disabled={
                bulkSubmitting ||
                bulkPreviewLoading ||
                (bulkPreview ? bulkPreview.eligibleCount === 0 : selectedIds.size === 0)
              }
              onClick={handleExecuteBulkReview}
              className="ent-btn-primary w-full sm:w-auto disabled:opacity-50"
            >
              {bulkSubmitting ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
              )}
              <span>
                {bulkSubmitting
                  ? 'กำลังบันทึก...'
                  : `ยืนยันบันทึกผล (${bulkPreview ? bulkPreview.eligibleCount : selectedIds.size} รายการ)`}
              </span>
            </button>
          </div>
        </div>
      </SharedModal>

      {mode === 'review' && reviewHistory.length > 0 && (
        <div className="his-surface overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--iw-border)] bg-[var(--iw-surface-subtle)]">
            <h2 className="text-[16px] font-bold text-[var(--iw-text)]">
              ประวัติการรับรองผลตรวจสอบล่าสุดโดยเจ้าหน้าที่ HR
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="his-table">
              <thead>
                <tr>
                  <th>วันและเวลาที่ตรวจสอบ</th>
                  <th>รหัสเวร · บุคลากร</th>
                  <th>ผลการพิจารณา</th>
                  <th>ความเห็นเจ้าหน้าที่</th>
                  <th>ผู้ตรวจสอบ</th>
                </tr>
              </thead>
              <tbody>
                {reviewHistory.map((h) => (
                  <tr key={h.id}>
                    <td className="font-mono tabular-nums text-[var(--iw-text)] whitespace-nowrap">
                      {formatThaiDateTime(h.reviewed_at)}
                    </td>
                    <td className="font-mono text-[var(--iw-text)]">
                      เวร #{h.attendance_id} · {h.person_id} ({formatThaiDate(h.work_date)})
                    </td>
                    <td>
                      <ReviewStatusLabel status={h.new_review_status} />
                    </td>
                    <td className="text-[var(--iw-text)]">{h.review_comment}</td>
                    <td className="font-mono text-[var(--iw-text-secondary)]">{h.reviewed_by}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
