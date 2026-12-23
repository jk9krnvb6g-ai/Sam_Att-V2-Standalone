/**
 * ============================================================================
 * หน้าทะเบียนบุคลากร HOSOffice และการตรวจสอบรหัสสแกนนิ้ว (Personnel Roster & Mapping)
 * ไฟล์: frontend/src/pages/PersonnelView.tsx
 * ============================================================================
 * หน้าที่หลัก:
 * 1. แสดงรายชื่อบุคลากรที่ซิงก์มาจากตาราง hr_person ของฐานข้อมูล HOSOffice
 * 2. สั่งซิงก์ข้อมูลบุคลากรแบบ Read-Only (POST /api/Sam_Att/personnel/sync)
 *    พร้อม ConfirmDialog, ProgressDialog และการกู้คืนสถานะงานอัตโนมัติเมื่อรีเฟรชหน้า
 * 3. ตรวจสอบและแจ้งเตือนรายการที่มีปัญหาการผูกรหัสลายนิ้วมือ (เช่น ยังไม่มี FINGLE_ID หรือรหัสซ้ำกัน)
 */
import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  RefreshCw,
  Search,
  CheckCircle2,
  AlertTriangle,
  Clock,
  History,
  Lock,
  ShieldCheck,
  Building2,
  List,
  Eye,
  ArrowRight,
  X,
} from 'lucide-react';
import { apiRequest, ApiClientError, type UserRole } from '../services/api.ts';
import { ErrorBanner } from '../components/StatusText.tsx';
import {
  PageHeader,
  MetricStrip,
  TabBar,
  FilterBar,
  StatusBadge,
  SortableHeader,
  TablePaginationBar,
  TableEmptyState,
  TableLoadingSkeleton,
  ConfirmDialog,
  ProgressDialog,
  SharedModal,
  CenteredModal,
  RequiredMark,
  SearchableComboBox,
  ActiveFilterChips,
  BeforeAfterDiff,
  QuickPreviewPopover,
  SmartEmptyState,
  type FilterChipItem,
  type PageSizeOption,
} from '../components/common/SharedComponents.tsx';
import { useToast } from '../components/common/ToastContext.tsx';
import { PageHelpAction } from '../components/common/ContextualHelp.tsx';
import type { NavViewKey } from '../components/layout/Sidebar.tsx';
import { useDebouncedValue, isAbortError } from '../hooks/useAsyncRequest.ts';
import {
  formatThaiDate,
  formatThaiDateTime,
  getCurrentBangkokDateParts,
} from '../utils/thaiFormat.ts';

export function PersonnelView({
  userRole,
  onNavigate,
  embedded = false,
}: {
  userRole?: UserRole;
  onNavigate?: (view: NavViewKey) => void;
  embedded?: boolean;
}) {
  const [search, setSearch] = useState('');
  const [mappingStatus, setMappingStatus] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [tab, setTab] = useState<'list' | 'issues' | 'syncHistory'>('list');
  const [listViewMode, setListViewMode] = useState<'table' | 'grouped'>('table');
  const [selectedPersonnel, setSelectedPersonnel] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [items, setItems] = useState<any[]>([]);
  const [syncLogs, setSyncLogs] = useState<any[]>([]);
  const [issuesData, setIssuesData] = useState<any>(null);

  // Confirm & Progress Dialog state
  const [confirmSyncOpen, setConfirmSyncOpen] = useState(false);
  const [progressOpen, setProgressOpen] = useState(false);
  const [progressStep, setProgressStep] = useState('กำลังเตรียมเชื่อมต่อฐานข้อมูล HOSOffice...');
  const [progressPercent, setProgressPercent] = useState<number | null>(null);
  const [progressStatus, setProgressStatus] = useState<'RUNNING' | 'SUCCESS' | 'FAILED'>('RUNNING');
  const [progressSummary, setProgressSummary] = useState<string | null>(null);
  const [progressError, setProgressError] = useState<string | null>(null);

  const initialBkk = useMemo(() => getCurrentBangkokDateParts(), []);
  const toast = useToast();

  // Sorting & Pagination
  const [sortKey, setSortKey] = useState('person_id');
  const [sortDir, setSortDir] = useState<'ASC' | 'DESC'>('ASC');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSizeOption>(25);

  const [issuesPage, setIssuesPage] = useState(1);
  const [issuesPageSize, setIssuesPageSize] = useState<PageSizeOption>(25);
  const [logsPage, setLogsPage] = useState(1);
  const [logsPageSize, setLogsPageSize] = useState<PageSizeOption>(25);

  // Resolve unmatched raw scans state
  const [resolveDateFrom, setResolveDateFrom] = useState(initialBkk.monthStartYmd);
  const [resolveDateTo, setResolveDateTo] = useState(initialBkk.todayYmd);
  const [resolvingUnmatched, setResolvingUnmatched] = useState(false);

  // ADMIN-only Retroactive Historical Mapping Preview & Approval Modal state
  const [retroMappingTarget, setRetroMappingTarget] = useState<any | null>(null);
  const [retroEffectiveFrom, setRetroEffectiveFrom] = useState('');
  const [retroEffectiveTo, setRetroEffectiveTo] = useState('');
  const [retroPreview, setRetroPreview] = useState<any | null>(null);
  const [retroPreviewLoading, setRetroPreviewLoading] = useState(false);
  const [retroReason, setRetroReason] = useState('');
  const [retroReprocess, setRetroReprocess] = useState(true);
  const [retroImpactAck, setRetroImpactAck] = useState(false);
  const [retroPassword, setRetroPassword] = useState('');
  const [retroSubmitting, setRetroSubmitting] = useState(false);
  const [retroError, setRetroError] = useState<string | null>(null);

  // ADMIN-only Initial Go-Live Mode state (PHASE 7)
  const [goLiveStatus, setGoLiveStatus] = useState<any | null>(null);
  const [goLiveModalOpen, setGoLiveModalOpen] = useState(false);
  const [goLiveStartDate, setGoLiveStartDate] = useState('2026-11-01');
  const [goLivePreview, setGoLivePreview] = useState<any | null>(null);
  const [goLivePreviewLoading, setGoLivePreviewLoading] = useState(false);
  const [goLiveReason, setGoLiveReason] = useState(
    'ขึ้นระบบใหม่ครั้งแรก: ปรับวันที่มีผลเริ่มต้นให้ครอบคลุมข้อมูลสแกนย้อนหลัง'
  );
  const [goLivePassword, setGoLivePassword] = useState('');
  const [goLiveAck, setGoLiveAck] = useState(false);
  const [goLiveSubmitting, setGoLiveSubmitting] = useState(false);
  const [goLiveCompleting, setGoLiveCompleting] = useState(false);
  const [goLiveError, setGoLiveError] = useState<string | null>(null);

  const debouncedSearch = useDebouncedValue(search, 280);
  const listAbortRef = useRef<AbortController | null>(null);
  const listSeqRef = useRef(0);

  const loadPersonnelMeta = useCallback(async () => {
    try {
      const [issuesRes, goLiveRes] = await Promise.all([
        apiRequest('/personnel/mapping-issues'),
        userRole === 'ADMIN'
          ? apiRequest('/personnel/go-live/status').catch(() => null)
          : Promise.resolve(null),
      ]);
      setIssuesData(issuesRes);
      if (goLiveRes) {
        setGoLiveStatus(goLiveRes);
        if (goLiveRes.earliestUnmatchedDate) {
          setGoLiveStartDate(goLiveRes.earliestUnmatchedDate);
        }
      }
    } catch {
      // non-blocking metadata load
    }
  }, [userRole]);

  const loadPersonnelList = useCallback(async () => {
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    const seq = ++listSeqRef.current;

    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        ...(debouncedSearch ? { search: debouncedSearch } : {}),
        ...(mappingStatus ? { mappingStatus } : {}),
      });
      const listRes = await apiRequest(`/personnel?${qs.toString()}`, {
        signal: controller.signal,
      });
      if (controller.signal.aborted || seq !== listSeqRef.current) return;
      setItems(listRes.items || []);
      setSyncLogs(listRes.syncLogs || []);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== listSeqRef.current) return;
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถดึงข้อมูลบุคลากรได้' });
      }
    } finally {
      if (seq === listSeqRef.current && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [debouncedSearch, mappingStatus]);

  const loadPersonnel = useCallback(async () => {
    await Promise.all([loadPersonnelList(), loadPersonnelMeta()]);
  }, [loadPersonnelList, loadPersonnelMeta]);

  useEffect(() => {
    void loadPersonnelList();
    return () => {
      listAbortRef.current?.abort();
    };
  }, [loadPersonnelList]);

  useEffect(() => {
    void loadPersonnelMeta();
  }, [loadPersonnelMeta]);

  // กู้คืนสถานะงานซิงก์หากเปิดหน้าจอขณะกำลังซิงก์อยู่
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    async function checkActiveSyncJob() {
      try {
        const res = await apiRequest('/jobs/active?type=HOSOFFICE_PERSONNEL_SYNC');
        if (res?.inProgress && res?.activeJob) {
          setSyncing(true);
          setProgressOpen(true);
          setProgressStatus('RUNNING');
          setProgressStep(res.activeJob.currentStep || 'กำลังซิงก์ข้อมูลบุคลากรจาก HOSOffice...');
          setProgressPercent(
            typeof res.activeJob.progressPercent === 'number' ? res.activeJob.progressPercent : null
          );
        } else if (syncing && res?.latestJob && res.latestJob.status !== 'RUNNING') {
          setSyncing(false);
          setProgressPercent(res.latestJob.status === 'SUCCESS' ? 100 : null);
          setProgressStatus(res.latestJob.status === 'SUCCESS' ? 'SUCCESS' : 'FAILED');
          setProgressStep(res.latestJob.currentStep || 'ดำเนินการเสร็จสิ้น');
          await loadPersonnel();
        }
      } catch {
        // ignore background poll error
      }
    }
    checkActiveSyncJob();
    if (syncing) {
      timer = setInterval(checkActiveSyncJob, 1500);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [syncing, loadPersonnel]);

  function handleSort(key: string) {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'ASC' ? 'DESC' : 'ASC'));
    } else {
      setSortKey(key);
      setSortDir('ASC');
    }
    setPage(1);
  }

  async function handleConfirmSyncHosOffice() {
    setConfirmSyncOpen(false);
    setSyncing(true);
    setError(null);
    setSyncNotice(null);
    setProgressOpen(true);
    setProgressStatus('RUNNING');
    setProgressStep('กำลังเชื่อมต่อฐานข้อมูล HOSOffice และดึงรายชื่อบุคลากร...');
    setProgressPercent(null);
    setProgressSummary(null);
    setProgressError(null);

    try {
      const bkkToday = getCurrentBangkokDateParts().todayYmd;
      const res = await apiRequest('/personnel/sync', {
        method: 'POST',
        body: JSON.stringify({ effectiveDate: bkkToday }),
      });
      const newlyMatched = Number(res.autoMappingResolution?.newlyMatched || 0);
      const deactivatedCount = Number(res.deactivatedCount || 0);
      const reactivatedCount = Number(res.reactivatedCount || 0);
      const unverifiedMissingCount = Number(res.unverifiedMissingCount || 0);
      const summaryParts = [
        `ซิงก์ข้อมูลจากฐานข้อมูล HOSOffice (สถานะปกติ HR_STATUS_ID = '01') สำเร็จ: อ่าน ${res.recordsFetched} รายการ`,
        `อัปเดต ${res.recordsUpserted} รายการ`,
        `พบปัญหารหัสสแกน ${res.mappingConflictsFound} รายการ`,
      ];
      if (deactivatedCount > 0) {
        summaryParts.push(`ปรับสถานะไม่ปฏิบัติงาน (ยืนยันต้นทางแล้ว) ${deactivatedCount} คน`);
      }
      if (reactivatedCount > 0) {
        summaryParts.push(`คืนสถานะปฏิบัติงาน ${reactivatedCount} คน`);
      }
      if (unverifiedMissingCount > 0) {
        summaryParts.push(`คงสถานะเดิม (ยังไม่พบข้อมูลยืนยันต้นทาง) ${unverifiedMissingCount} คน`);
      }
      if (newlyMatched > 0) {
        summaryParts.push(`จับคู่สแกนค้างอัตโนมัติเพิ่ม ${newlyMatched} รายการ`);
      }
      const summaryMsg = summaryParts.join(' · ');
      setProgressPercent(100);
      setProgressStatus('SUCCESS');
      setProgressStep('ซิงก์ข้อมูลบุคลากรสำเร็จ');
      setProgressSummary(summaryMsg);
      setSyncNotice(summaryMsg);
      await loadPersonnel();
    } catch (err) {
      const errMsg =
        err instanceof ApiClientError
          ? err.message
          : 'การเชื่อมต่อฐานข้อมูล HOSOffice ล้มเหลว';
      setProgressPercent(null);
      setProgressStatus('FAILED');
      setProgressStep('ซิงก์ข้อมูลบุคลากรไม่สำเร็จ');
      setProgressError(errMsg);
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: errMsg });
      }
      await loadPersonnel();
    } finally {
      setSyncing(false);
    }
  }

  async function handleResolveUnmatchedScans() {
    if (!resolveDateFrom || !resolveDateTo) return;
    setResolvingUnmatched(true);
    setError(null);
    setSyncNotice(null);
    try {
      const res = await apiRequest('/personnel/mappings/resolve-unmatched', {
        method: 'POST',
        body: JSON.stringify({
          dateFrom: resolveDateFrom,
          dateTo: resolveDateTo,
          reprocessAttendance: true,
        }),
      });
      const attCount = Number(res.reprocess?.processedCount || 0);
      const msg = `ตรวจสอบสแกนค้างสำเร็จ (${formatThaiDate(resolveDateFrom)} – ${formatThaiDate(resolveDateTo)}): จับคู่เพิ่ม ${res.newlyMatched ?? 0} · ยังไม่พบ ${res.stillUnmatched ?? 0} · ซ้ำซ้อน ${res.conflicts ?? 0}${attCount > 0 ? ` · ประมวลผลเวรใหม่ ${attCount}` : ''}`;
      setSyncNotice(msg);
      toast.showSuccess('ตรวจสอบและจับคู่สแกนค้างสำเร็จ', msg);
      await loadPersonnel();
    } catch (err) {
      const errMsg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถตรวจสอบและจับคู่สแกนค้างได้';
      setError({ code: err instanceof ApiClientError ? err.code : undefined, message: errMsg });
      toast.showError('ตรวจสอบสแกนค้างไม่สำเร็จ', errMsg);
    } finally {
      setResolvingUnmatched(false);
    }
  }

  function handleOpenRetroModal(mappingRow: any) {
    setRetroMappingTarget(mappingRow);
    setRetroEffectiveFrom(mappingRow.earliest_unmatched_date || mappingRow.effective_from || '');
    setRetroEffectiveTo(mappingRow.effective_to || '');
    setRetroPreview(null);
    setRetroReason('');
    setRetroReprocess(true);
    setRetroImpactAck(false);
    setRetroPassword('');
    setRetroError(null);
  }

  function handleCloseRetroModal() {
    setRetroMappingTarget(null);
    setRetroPreview(null);
    setRetroPassword('');
    setRetroImpactAck(false);
    setRetroError(null);
  }

  async function handlePreviewRetroMapping() {
    if (!retroMappingTarget || !retroEffectiveFrom) return;
    setRetroPreviewLoading(true);
    setRetroError(null);
    setRetroPreview(null);
    try {
      const res = await apiRequest(
        `/personnel/mappings/${retroMappingTarget.id}/retroactive-preview`,
        {
          method: 'POST',
          body: JSON.stringify({
            proposedEffectiveFrom: retroEffectiveFrom,
            ...(retroEffectiveTo ? { proposedEffectiveTo: retroEffectiveTo } : {}),
          }),
        }
      );
      setRetroPreview(res.preview || res);
    } catch (err) {
      setRetroError(
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถจำลองผลกระทบการปรับวันที่มีผลย้อนหลังได้'
      );
    } finally {
      setRetroPreviewLoading(false);
    }
  }

  async function handleApproveRetroMapping(e: React.FormEvent) {
    e.preventDefault();
    if (!retroMappingTarget || !retroPreview?.canApprove) return;
    if (retroReason.trim().length < 5) {
      setRetroError('กรุณาระบุเหตุผลการปรับวันที่มีผลย้อนหลังอย่างน้อย 5 ตัวอักษร');
      return;
    }
    if (!retroImpactAck) {
      setRetroError('กรุณาทำเครื่องหมายรับทราบผลกระทบก่อนอนุมัติ');
      return;
    }
    if (!retroPassword.trim()) {
      setRetroError('กรุณากรอกรหัสผ่านผู้ดูแลระบบปัจจุบันเพื่อยืนยันตัวตน');
      return;
    }

    const pwd = retroPassword;
    setRetroPassword('');
    setRetroSubmitting(true);
    setRetroError(null);
    try {
      const res = await apiRequest(
        `/personnel/mappings/${retroMappingTarget.id}/retroactive-approve`,
        {
          method: 'POST',
          body: JSON.stringify({
            proposedEffectiveFrom: retroEffectiveFrom,
            ...(retroEffectiveTo ? { proposedEffectiveTo: retroEffectiveTo } : {}),
            reason: retroReason.trim(),
            reprocessAttendance: retroReprocess,
            impactAcknowledged: true,
            confirmPassword: pwd,
          }),
        }
      );
      const newlyMatched = Number(res.mappingResolution?.newlyMatched || 0);
      const processed = Number(res.reprocess?.processedCount || 0);
      const msg = `อนุมัติปรับวันที่มีผลย้อนหลังของ ${retroMappingTarget.full_name} (FINGLE_ID ${retroMappingTarget.fingle_id}) เป็น ${formatThaiDate(retroEffectiveFrom)} สำเร็จ: จับคู่สแกนเพิ่ม ${newlyMatched} รายการ${processed > 0 ? ` · ประมวลผลเวรใหม่ ${processed} รายการ` : ''}`;
      setSyncNotice(msg);
      toast.showSuccess('อนุมัติปรับวันที่มีผลย้อนหลังสำเร็จ', msg);
      handleCloseRetroModal();
      await loadPersonnel();
    } catch (err) {
      setRetroError(
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถอนุมัติปรับวันที่มีผลย้อนหลังได้'
      );
    } finally {
      setRetroSubmitting(false);
    }
  }

  async function handlePreviewGoLive() {
    if (!goLiveStartDate) return;
    setGoLivePreviewLoading(true);
    setGoLiveError(null);
    setGoLivePreview(null);
    try {
      const res = await apiRequest('/personnel/go-live/preview', {
        method: 'POST',
        body: JSON.stringify({
          proposedEffectiveFrom: goLiveStartDate,
        }),
      });
      setGoLivePreview(res);
    } catch (err) {
      setGoLiveError(
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถจำลองผลกระทบโหมดขึ้นระบบครั้งแรกได้'
      );
    } finally {
      setGoLivePreviewLoading(false);
    }
  }

  async function handleExecuteGoLive(e: React.FormEvent) {
    e.preventDefault();
    if (!goLivePreview?.canExecute) return;
    if (goLiveReason.trim().length < 5) {
      setGoLiveError('กรุณาระบุเหตุผลการเปิดใช้งานย้อนหลังอย่างน้อย 5 ตัวอักษร');
      return;
    }
    if (!goLiveAck) {
      setGoLiveError('กรุณาทำเครื่องหมายรับทราบผลกระทบก่อนดำเนินการ');
      return;
    }
    if (!goLivePassword.trim()) {
      setGoLiveError('กรุณากรอกรหัสผ่านผู้ดูแลระบบปัจจุบัน');
      return;
    }
    const pwd = goLivePassword;
    setGoLivePassword('');
    setGoLiveSubmitting(true);
    setGoLiveError(null);
    try {
      const res = await apiRequest('/personnel/go-live/execute', {
        method: 'POST',
        body: JSON.stringify({
          proposedEffectiveFrom: goLiveStartDate,
          reason: goLiveReason.trim(),
          reprocessAttendance: true,
          impactAcknowledged: true,
          confirmPassword: pwd,
        }),
      });
      const newlyMatched = Number(res.mappingResolution?.newlyMatched || 0);
      const processed = Number(res.reprocess?.processedCount || 0);
      const msg = `ดำเนินการโหมดขึ้นระบบครั้งแรกสำเร็จ (ตั้งแต่วันที่ ${formatThaiDate(goLiveStartDate)}): ปรับวันที่มีผล ${res.updatedMappingsCount} รายการ · จับคู่สแกนย้อนหลังเพิ่ม ${newlyMatched} รายการ${processed > 0 ? ` · คำนวณเวลาปฏิบัติงานใหม่ ${processed} เวร` : ''}`;
      setSyncNotice(msg);
      toast.showSuccess('จับคู่ข้อมูลย้อนหลังสำหรับขึ้นระบบครั้งแรกสำเร็จ', msg);
      setGoLiveModalOpen(false);
      setGoLivePreview(null);
      setGoLiveAck(false);
      await loadPersonnel();
    } catch (err) {
      setGoLiveError(
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถดำเนินการโหมดขึ้นระบบครั้งแรกได้'
      );
    } finally {
      setGoLiveSubmitting(false);
    }
  }

  async function handleCompleteGoLiveMode() {
    setGoLiveCompleting(true);
    setError(null);
    try {
      await apiRequest('/personnel/go-live/complete', {
        method: 'POST',
        body: JSON.stringify({
          reason: 'ยืนยันปิดโหมดขึ้นระบบครั้งแรกและเข้าสู่โหมดใช้งานปกติ (Normal Operation Mode)',
        }),
      });
      const msg = 'ปิดโหมดขึ้นระบบครั้งแรกเรียบร้อยแล้ว ระบบเข้าสู่โหมดควบคุมวันที่มีผลตามปกติ';
      setSyncNotice(msg);
      toast.showSuccess('ปิดโหมดขึ้นระบบครั้งแรกแล้ว', msg);
      await loadPersonnel();
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถปิดโหมดขึ้นระบบครั้งแรกได้';
      setError({ code: err instanceof ApiClientError ? err.code : undefined, message: msg });
      toast.showError('ปิดโหมดขึ้นระบบไม่สำเร็จ', msg);
    } finally {
      setGoLiveCompleting(false);
    }
  }

  const availableDepartments = useMemo(() => {
    const set = new Set<string>();
    items.forEach((p) => {
      if (p.department_name) set.add(String(p.department_name));
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'th'));
  }, [items]);

  const filteredByDeptItems = useMemo(() => {
    if (!departmentFilter) return items;
    return items.filter((p) => String(p.department_name || '') === departmentFilter);
  }, [items, departmentFilter]);

  const sortedItems = [...filteredByDeptItems].sort((a, b) => {
    const valA = a[sortKey];
    const valB = b[sortKey];
    return sortDir === 'ASC'
      ? String(valA || '').localeCompare(String(valB || ''), 'th')
      : String(valB || '').localeCompare(String(valA || ''), 'th');
  });

  const numericSize = pageSize === 'ALL' ? Math.max(1, sortedItems.length) : pageSize;
  const pagedItems = sortedItems.slice((page - 1) * numericSize, page * numericSize);

  const groupedByDepartment = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const p of sortedItems) {
      const key = String(p.department_name || 'ไม่ระบุหน่วยงาน');
      const list = map.get(key) || [];
      list.push(p);
      map.set(key, list);
    }
    return Array.from(map.entries())
      .map(([deptName, members]) => ({
        deptName,
        members,
        validCount: members.filter((m) => m.mapping_status === 'VALID').length,
        issueCount: members.filter((m) => m.mapping_status !== 'VALID').length,
      }))
      .sort((a, b) => a.deptName.localeCompare(b.deptName, 'th'));
  }, [sortedItems]);

  const validMappedCount = items.filter((p) => p.mapping_status === 'VALID').length;
  const issueCount = issuesData?.personnelIssues?.length || 0;
  const latestSyncLog = syncLogs[0] || null;

  return (
    <div className="space-y-6">
      {!embedded ? (
        <PageHeader
          category="บริหารเวลาปฏิบัติงาน"
          title="ทะเบียนบุคลากร HOSOffice"
          subtitle="ดึงข้อมูลบุคลากรแบบอ่านอย่างเดียว (Read-Only) จากตารางหลักของโรงพยาบาล พร้อมตรวจสอบความถูกต้องของรหัสสแกนลายนิ้วมือ (FINGLE_ID)"
          meta={
            <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-[var(--iw-text-muted)]">
              <Clock className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>ซิงก์ล่าสุด:</span>
              <span className="font-mono text-[var(--iw-text)] font-medium tabular-nums">
                {latestSyncLog ? formatThaiDateTime(latestSyncLog.started_at) : 'ยังไม่มีประวัติการซิงก์'}
              </span>
              <span className="text-[var(--iw-border-strong)]" aria-hidden="true">·</span>
              <span>โหมด Read-Only (แก้ไขข้อมูลที่ต้นทาง HOSOffice)</span>
            </div>
          }
          actions={
            <>
              <PageHelpAction
                guideKey="personnel"
                activeTabKey={tab}
                userRole={userRole}
                onNavigate={onNavigate}
              />
              <button
                type="button"
                disabled={syncing}
                onClick={() => setConfirmSyncOpen(true)}
                className="ent-btn-primary"
              >
                <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>
                  {syncing ? 'กำลังซิงก์ข้อมูลจาก HOSOffice...' : 'ซิงก์บุคลากรจาก HOSOffice'}
                </span>
              </button>
            </>
          }
        />
      ) : (
        <div className="his-surface px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--iw-text-secondary)]">
            <Clock className="w-4 h-4 text-[var(--iw-primary)] shrink-0" aria-hidden="true" />
            <span>ซิงก์ทะเบียนบุคลากรล่าสุด:</span>
            <span className="font-mono text-[var(--iw-text)] font-semibold tabular-nums">
              {latestSyncLog ? formatThaiDateTime(latestSyncLog.started_at) : 'ยังไม่มีประวัติการซิงก์'}
            </span>
            <span className="text-[var(--iw-border-strong)]" aria-hidden="true">·</span>
            <span>Read-Only จาก HOSOffice</span>
          </div>
          <button
            type="button"
            disabled={syncing}
            onClick={() => setConfirmSyncOpen(true)}
            className="ent-btn-primary h-9 px-3.5 text-[13px]"
          >
            <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>
              {syncing ? 'กำลังซิงก์ข้อมูล...' : 'ซิงก์บุคลากรจาก HOSOffice'}
            </span>
          </button>
        </div>
      )}

      <ErrorBanner error={error} onRetry={loadPersonnel} />
      {syncNotice && (
        <div className="px-4 py-3 rounded-xl bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/25 text-[13.5px] text-[var(--iw-success-fg)] flex items-center justify-between gap-3">
          <span className="font-medium">{syncNotice}</span>
          <button
            type="button"
            onClick={() => setSyncNotice(null)}
            className="text-[12.5px] font-semibold underline shrink-0 cursor-pointer"
          >
            ปิด
          </button>
        </div>
      )}

      {/* Unified 4-Column Metric Strip */}
      <MetricStrip
        items={[
          {
            label: 'บุคลากรในทะเบียนทั้งหมด',
            value: `${items.length.toLocaleString('th-TH')} คน`,
            subtext: 'ซิงก์จาก hr_person (HOSOffice)',
            tone: 'primary',
            active: tab === 'list' && !mappingStatus,
            onClick: () => {
              setTab('list');
              setMappingStatus('');
              setPage(1);
            },
          },
          {
            label: 'เชื่อมโยงรหัสสแกนสมบูรณ์',
            value: `${validMappedCount.toLocaleString('th-TH')} คน`,
            subtext:
              items.length > 0
                ? `${validMappedCount === items.length ? '100' : ((validMappedCount / items.length) * 100).toFixed(1)}% · คลิกเพื่อกรอง`
                : 'พร้อมจับคู่สแกนลายนิ้วมือ',
            tone: 'success',
            active: tab === 'list' && mappingStatus === 'VALID',
            onClick: () => {
              setTab('list');
              setMappingStatus((prev) => (prev === 'VALID' ? '' : 'VALID'));
              setPage(1);
            },
          },
          {
            label: 'พบปัญหาการจับคู่รหัสสแกน',
            value: `${issueCount.toLocaleString('th-TH')} รายการ`,
            subtext: issueCount > 0 ? 'คลิกเพื่อดูรายการที่ต้องแก้ไข' : 'ไม่พบปัญหารหัสซ้ำหรือว่าง',
            tone: issueCount > 0 ? 'danger' : 'success',
            active: tab === 'issues',
            onClick: () => setTab((prev) => (prev === 'issues' ? 'list' : 'issues')),
          },
          {
            label: 'สถานะการซิงก์ล่าสุด',
            value: latestSyncLog
              ? latestSyncLog.status === 'SUCCESS'
                ? 'สำเร็จ'
                : 'ไม่สำเร็จ'
              : 'ยังไม่มีประวัติ',
            subtext: latestSyncLog
              ? latestSyncLog.status === 'SUCCESS'
                ? `อัปเดต ${latestSyncLog.records_upserted} รายการ`
                : latestSyncLog.error_code || 'เชื่อมต่อไม่สำเร็จ'
              : 'กดซิงก์เพื่อดึงรายชื่อล่าสุด',
            tone: latestSyncLog
              ? latestSyncLog.status === 'SUCCESS'
                ? 'success'
                : 'danger'
              : 'neutral',
            active: tab === 'syncHistory',
            onClick: () => setTab((prev) => (prev === 'syncHistory' ? 'list' : 'syncHistory')),
          },
        ]}
      />

      {/* Underline Navigation Tabs */}
      <div className="border-b border-[var(--iw-border)]">
        <TabBar
          variant="underline"
          activeKey={tab}
          onChange={(k) => setTab(k as 'list' | 'issues' | 'syncHistory')}
          items={[
            { key: 'list', label: 'รายชื่อบุคลากรทั้งหมด', count: items.length },
            { key: 'issues', label: 'รายการที่มีปัญหารหัสสแกน', count: issueCount },
            { key: 'syncHistory', label: 'ประวัติการซิงก์ HOSOffice', count: syncLogs.length },
          ]}
        />
      </div>

      {/* Filter Bar (visible on main list) */}
      {tab === 'list' && (
        <FilterBar>
          <div className="relative flex-1 min-w-[240px]">
            <Search
              className="w-4 h-4 text-[var(--iw-text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              aria-label="ค้นหาบุคลากร"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="ค้นหาชื่อ-นามสกุล, รหัสบุคลากร, รหัสสแกน (FINGLE_ID)..."
              className="ent-input ent-input-with-icon pr-9 w-full"
            />
            {search && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setPage(1);
                }}
                aria-label="ล้างคำค้นหาบุคลากร"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded text-[var(--iw-text-muted)] hover:text-[var(--iw-text)] hover:bg-[var(--iw-surface-hover)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
          {availableDepartments.length > 0 && (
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
                ...availableDepartments.map((dept) => ({ value: dept, label: dept })),
              ]}
            />
          )}
          <SearchableComboBox
            ariaLabel="กรองตามสถานะการจับคู่รหัสสแกน"
            value={mappingStatus}
            onChange={(val) => {
              setMappingStatus(val);
              setPage(1);
            }}
            placeholder="ทุกสถานะรหัสสแกน"
            searchPlaceholder="พิมพ์ค้นหาสถานะ..."
            className="w-full sm:w-64"
            options={[
              { value: '', label: 'ทุกสถานะรหัสสแกน' },
              { value: 'VALID', label: 'พร้อมใช้งาน (เชื่อมโยงสมบูรณ์)' },
              { value: 'EMPTY_FINGLE_ID', label: 'ยังไม่มีรหัสสแกนลายนิ้วมือ' },
              { value: 'DUPLICATE_FINGLE_ID', label: 'รหัสสแกนซ้ำซ้อนกัน' },
            ]}
          />
          <div className="inline-flex items-center rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface-subtle)] p-0.5 shrink-0">
            <button
              type="button"
              onClick={() => setListViewMode('table')}
              className={`h-8 px-2.5 rounded-md text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                listViewMode === 'table'
                  ? 'bg-[var(--iw-surface)] text-[var(--iw-primary-deep)] shadow-xs'
                  : 'text-[var(--iw-text-muted)] hover:text-[var(--iw-text)]'
              }`}
            >
              <List className="w-3.5 h-3.5" aria-hidden="true" />
              <span>ตาราง</span>
            </button>
            <button
              type="button"
              onClick={() => setListViewMode('grouped')}
              className={`h-8 px-2.5 rounded-md text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                listViewMode === 'grouped'
                  ? 'bg-[var(--iw-surface)] text-[var(--iw-primary-deep)] shadow-xs'
                  : 'text-[var(--iw-text-muted)] hover:text-[var(--iw-text)]'
              }`}
            >
              <Building2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>จัดกลุ่มหน่วยงาน</span>
            </button>
          </div>
        </FilterBar>
      )}

      {tab === 'list' && (() => {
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
        if (departmentFilter) {
          chips.push({
            id: 'dept',
            label: 'หน่วยงาน',
            value: departmentFilter,
            onRemove: () => {
              setDepartmentFilter('');
              setPage(1);
            },
          });
        }
        if (mappingStatus) {
          chips.push({
            id: 'mapping',
            label: 'สถานะรหัสสแกน',
            value:
              mappingStatus === 'VALID'
                ? 'พร้อมใช้งาน'
                : mappingStatus === 'EMPTY_FINGLE_ID'
                  ? 'ไม่มีรหัสสแกน'
                  : mappingStatus === 'DUPLICATE_FINGLE_ID'
                    ? 'รหัสสแกนซ้ำซ้อน'
                    : mappingStatus,
            onRemove: () => {
              setMappingStatus('');
              setPage(1);
            },
          });
        }
        return (
          <ActiveFilterChips
            chips={chips}
            resultCount={sortedItems.length}
            resultLabel="คน"
            onClearAll={() => {
              setSearch('');
              setDepartmentFilter('');
              setMappingStatus('');
              setPage(1);
            }}
          />
        );
      })()}

      {loading ? (
        <div className="his-surface overflow-hidden">
          <TableLoadingSkeleton rows={6} cols={6} />
        </div>
      ) : tab === 'list' && listViewMode === 'grouped' ? (
        <div className="space-y-4">
          {groupedByDepartment.length === 0 ? (
            <div className="his-surface overflow-hidden">
              <SmartEmptyState
                variant={search || departmentFilter || mappingStatus ? 'no-search' : 'no-data'}
                title="ไม่พบรายชื่อบุคลากรตามเงื่อนไขที่ค้นหา"
                onResetFilters={
                  search || departmentFilter || mappingStatus
                    ? () => {
                        setSearch('');
                        setDepartmentFilter('');
                        setMappingStatus('');
                        setPage(1);
                      }
                    : undefined
                }
              />
            </div>
          ) : (
            groupedByDepartment.map((group) => (
              <div key={group.deptName} className="his-surface overflow-hidden">
                <div className="px-5 py-3.5 bg-[var(--iw-surface-subtle)] border-b border-[var(--iw-border)] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Building2 className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                    <h3 className="text-[14.5px] font-bold text-[var(--iw-text)]">{group.deptName}</h3>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[12px] font-mono tabular-nums">
                    <StatusBadge tone="brand" compact label={`ทั้งหมด ${group.members.length.toLocaleString('th-TH')} คน`} />
                    <StatusBadge tone="success" compact label={`ปกติ ${group.validCount.toLocaleString('th-TH')}`} />
                    {group.issueCount > 0 && (
                      <StatusBadge tone="danger" compact label={`พบปัญหา ${group.issueCount.toLocaleString('th-TH')}`} />
                    )}
                  </div>
                </div>
                <div className="divide-y divide-[var(--iw-border)]">
                  {group.members.map((p) => (
                    <button
                      key={p.person_id}
                      type="button"
                      onClick={() => setSelectedPersonnel(p)}
                      className="w-full text-left px-5 py-3 hover:bg-[var(--iw-surface-hover)] transition-colors flex flex-wrap items-center justify-between gap-3 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[14px] text-[var(--iw-text)]">
                          {p.full_name}
                        </div>
                        <div className="text-[12px] text-[var(--iw-text-muted)]">
                          <span className="font-mono">{p.person_id}</span> · {p.position_name || '—'} ({p.personnel_type_name || '—'})
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="font-mono text-[12.5px] text-[var(--iw-primary-deep)] tabular-nums">
                          {p.fingle_id ? `สแกน: ${p.fingle_id}` : 'ยังไม่ระบุรหัสสแกน'}
                        </span>
                        <StatusBadge
                          tone={p.mapping_status === 'VALID' ? 'success' : 'danger'}
                          compact
                          label={p.mapping_status === 'VALID' ? 'พร้อมใช้งาน' : p.mapping_status}
                        />
                        <Eye className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      ) : tab === 'list' ? (
        <div className="his-surface overflow-hidden">
          <div className="md:hidden divide-y divide-[var(--iw-border)]">
            {pagedItems.length === 0 ? (
              <SmartEmptyState
                variant={search || departmentFilter || mappingStatus ? 'no-search' : 'no-data'}
                title="ไม่พบรายชื่อบุคลากรตามเงื่อนไขที่ค้นหา"
                onResetFilters={
                  search || departmentFilter || mappingStatus
                    ? () => {
                        setSearch('');
                        setDepartmentFilter('');
                        setMappingStatus('');
                        setPage(1);
                      }
                    : undefined
                }
              />
            ) : (
              pagedItems.map((p) => (
                <div
                  key={p.person_id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedPersonnel(p)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedPersonnel(p);
                    }
                  }}
                  className="p-4 space-y-2.5 bg-[var(--iw-surface)] cursor-pointer transition-colors hover:bg-[var(--iw-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--iw-primary)]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-bold text-[15px] text-[var(--iw-text)]">{p.full_name}</div>
                      <div className="text-[12.5px] font-mono text-[var(--iw-text-muted)] mt-0.5">
                        รหัสบุคลากร: {p.person_id}
                      </div>
                    </div>
                    {p.fingle_id ? (
                      <StatusBadge tone="primary">
                        <span className="font-mono">สแกน: {p.fingle_id}</span>
                      </StatusBadge>
                    ) : (
                      <StatusBadge tone="danger">ไม่มีรหัสสแกน</StatusBadge>
                    )}
                  </div>
                  <div className="text-[13.5px] text-[var(--iw-text)]">
                    {p.position_name || '—'} ·{' '}
                    <span className="text-[var(--iw-text-muted)]">{p.department_name}</span>
                  </div>
                  <div className="text-[12.5px] text-[var(--iw-text-muted)]">{p.personnel_type_name}</div>
                  <div className="pt-1">
                    {p.mapping_status === 'VALID' ? (
                      <StatusBadge
                        tone="success"
                        icon={<CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />}
                      >
                        พร้อมใช้งาน (เชื่อมโยงปกติ)
                      </StatusBadge>
                    ) : (
                      <StatusBadge
                        tone="danger"
                        icon={<AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />}
                      >
                        {p.mapping_status === 'EMPTY_FINGLE_ID'
                          ? 'ไม่มีรหัสสแกนลายนิ้วมือ'
                          : p.mapping_status === 'DUPLICATE_FINGLE_ID'
                            ? 'รหัสสแกนซ้ำซ้อนกัน'
                            : p.mapping_status}
                      </StatusBadge>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="hidden md:block overflow-x-auto">
            <table className="his-table">
              <thead>
                <tr>
                  <SortableHeader
                    label="บุคลากร"
                    sortKey="full_name"
                    activeSortKey={sortKey}
                    sortDir={sortDir}
                    onSort={handleSort}
                  />
                  <SortableHeader
                    label="ตำแหน่ง / ประเภท"
                    sortKey="position_name"
                    activeSortKey={sortKey}
                    sortDir={sortDir}
                    onSort={handleSort}
                  />
                  <SortableHeader
                    label="หน่วยงาน"
                    sortKey="department_name"
                    activeSortKey={sortKey}
                    sortDir={sortDir}
                    onSort={handleSort}
                  />
                  <SortableHeader
                    label="FINGLE_ID"
                    sortKey="fingle_id"
                    activeSortKey={sortKey}
                    sortDir={sortDir}
                    onSort={handleSort}
                  />
                  <SortableHeader
                    label="สถานะ"
                    sortKey="mapping_status"
                    activeSortKey={sortKey}
                    sortDir={sortDir}
                    onSort={handleSort}
                  />
                  <th className="text-right w-20">ดูด่วน</th>
                </tr>
              </thead>
              <tbody>
                {pagedItems.length === 0 ? (
                  <TableEmptyState colSpan={6} title="ไม่พบรายชื่อบุคลากรตามเงื่อนไขที่ค้นหา" />
                ) : (
                  pagedItems.map((p) => (
                    <tr
                      key={p.person_id}
                      onClick={() => setSelectedPersonnel(p)}
                      className="cursor-pointer hover:bg-[var(--iw-surface-hover)] transition-colors"
                    >
                      <td>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-[var(--iw-text)] hover:text-[var(--iw-primary-deep)]">
                            {p.full_name}
                          </span>
                          {Number(p.is_active) === 0 && (
                            <StatusBadge tone="neutral" compact>
                              ไม่ปฏิบัติงาน
                            </StatusBadge>
                          )}
                        </div>
                        <div className="text-[11.5px] font-mono text-[var(--iw-text-muted)] mt-0.5">
                          {p.person_id}
                        </div>
                      </td>
                      <td>
                        <div className="font-medium text-[var(--iw-text)]">{p.position_name || '—'}</div>
                        <div className="text-[12px] text-[var(--iw-text-muted)]">
                          {p.personnel_type_name || '—'}
                        </div>
                      </td>
                      <td className="text-[var(--iw-text)] font-medium">{p.department_name || '—'}</td>
                      <td className="font-mono tabular-nums whitespace-nowrap">
                        {p.fingle_id ? (
                          <span className="font-semibold text-[var(--iw-primary-deep)]">
                            {p.fingle_id}
                          </span>
                        ) : (
                          <span className="text-[var(--iw-text-muted)]">—</span>
                        )}
                      </td>
                      <td>
                        {p.mapping_status === 'VALID' ? (
                          <StatusBadge
                            tone="success"
                            compact
                            icon={<CheckCircle2 className="w-3 h-3" aria-hidden="true" />}
                          >
                            เชื่อมแล้ว
                          </StatusBadge>
                        ) : (
                          <div className="space-y-0.5">
                            <StatusBadge
                              tone="danger"
                              compact
                              icon={<AlertTriangle className="w-3 h-3" aria-hidden="true" />}
                            >
                              {p.mapping_status === 'EMPTY_FINGLE_ID'
                                ? 'ไม่มีสแกน'
                                : p.mapping_status === 'DUPLICATE_FINGLE_ID'
                                  ? 'รหัสซ้ำ'
                                  : p.mapping_status}
                            </StatusBadge>
                            {p.mapping_issue_detail && (
                              <div className="text-[11.5px] text-[var(--iw-danger-fg)] truncate max-w-[200px]" title={p.mapping_issue_detail}>
                                {p.mapping_issue_detail}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="text-right" onClick={(e) => e.stopPropagation()}>
                        <QuickPreviewPopover
                          title={p.full_name}
                          items={[
                            { label: 'รหัสบุคลากร', value: p.person_id },
                            { label: 'FINGLE_ID', value: p.fingle_id || 'ยังไม่ระบุ' },
                            { label: 'หน่วยงาน', value: p.department_name || '—' },
                            { label: 'ตำแหน่ง', value: p.position_name || '—' },
                            { label: 'สถานะจับคู่', value: p.mapping_status === 'VALID' ? 'พร้อมใช้งาน' : p.mapping_status },
                          ]}
                          onOpenFullDetail={() => setSelectedPersonnel(p)}
                        />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <TablePaginationBar
            currentPage={page}
            pageSize={pageSize}
            totalItems={sortedItems.length}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        </div>
      ) : tab === 'issues' ? (
        <div className="space-y-6">
          {/* PHASE 7: Admin-Only Initial Go-Live Mode Panel */}
          {userRole === 'ADMIN' && goLiveStatus && (
            <div className="his-surface p-5 border-[var(--iw-primary)]/35 bg-[var(--iw-primary-soft)]/60 space-y-3">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12px] font-bold uppercase tracking-wider text-[var(--iw-primary-deep)]">
                      โหมดขึ้นระบบครั้งแรก (Initial Go-Live Mode · เฉพาะ Admin)
                    </span>
                    <StatusBadge
                      tone={goLiveStatus.modeState === 'COMPLETED' ? 'success' : 'brand'}
                      compact
                    >
                      {goLiveStatus.modeState === 'COMPLETED'
                        ? 'ปิดโหมดขึ้นระบบแล้ว (Normal Operation)'
                        : 'พร้อมปรับวันที่มีผลย้อนหลัง'}
                    </StatusBadge>
                  </div>
                  <h2 className="text-[15.5px] font-bold text-[var(--iw-text)]">
                    ปรับวันที่มีผลเริ่มต้น (effective_from) สำหรับช่วงขึ้นระบบครั้งแรก
                  </h2>
                  <p className="text-[13px] text-[var(--iw-text-muted)]">
                    พบข้อมูลสแกนค้างก่อนวันที่มีผลเริ่มต้น{' '}
                    <strong className="text-[var(--iw-danger-fg)] font-mono tabular-nums">
                      {(goLiveStatus.totalUnmatchedBeforeEffective ?? 0).toLocaleString('th-TH')} รายการ
                    </strong>{' '}
                    ({(goLiveStatus.affectedPersonnelCount ?? 0).toLocaleString('th-TH')} คน)
                    {goLiveStatus.earliestUnmatchedDate
                      ? ` · สแกนย้อนหลังเก่าสุดวันที่ ${formatThaiDate(goLiveStatus.earliestUnmatchedDate)}`
                      : ''}{' '}
                    — ใช้เฉพาะการตั้งค่าขึ้นระบบครั้งแรก หากต้องการจับคู่ข้อมูลสแกนย้อนหลังแบบเลือกช่วงวันที่โดยไม่แก้ effective_from สามารถใช้โหมด{' '}
                    <strong className="text-[var(--iw-primary-deep)]">เลือกช่วงวันที่ (DATE_RANGE)</strong> ในหน้าดึงข้อมูลเครื่องสแกนหรือประมวลผลข้อมูลเดิมได้ทันที
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {goLiveStatus.modeState !== 'COMPLETED' && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setGoLiveError(null);
                          setGoLivePreview(null);
                          setGoLiveModalOpen(true);
                        }}
                        className="ent-btn-primary h-9 px-4 text-[13px]"
                      >
                        <History className="w-4 h-4" />
                        <span>เปิดโหมดจับคู่ข้อมูลย้อนหลัง (Go-Live)</span>
                      </button>
                      <button
                        type="button"
                        disabled={goLiveCompleting}
                        onClick={handleCompleteGoLiveMode}
                        className="ent-btn-secondary h-9 px-3 text-[12.5px]"
                      >
                        <CheckCircle2 className="w-4 h-4 text-[var(--iw-success-fg)]" />
                        <span>
                          {goLiveCompleting ? 'กำลังปิดโหมด...' : 'ยืนยันเสร็จสิ้นการขึ้นระบบ'}
                        </span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}

          <div className="his-surface overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--iw-border)] bg-[var(--iw-surface-subtle)] flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-[16px] font-bold text-[var(--iw-text)]">
                  รายการบุคลากรที่พบปัญหาการเชื่อมโยงรหัสสแกน ({issueCount.toLocaleString('th-TH')} รายการ)
                </h2>
                <p className="text-[13px] text-[var(--iw-text-muted)] mt-0.5">
                  บุคลากรที่ยังไม่ได้ระบุรหัสสแกนลายนิ้วมือ (EMPTY_FINGLE_ID) หรือมีรหัสสแกนซ้ำซ้อนกันในฐานข้อมูล HOSOffice
                </p>
              </div>
              <StatusBadge tone="primary">ต้องแก้ไขที่ต้นทาง HOSOffice แล้วกดซิงก์ใหม่</StatusBadge>
            </div>
            <div className="overflow-x-auto">
              <table className="his-table">
                <thead>
                  <tr>
                    <th>รหัส</th>
                    <th>ชื่อ-นามสกุล</th>
                    <th>หน่วยงาน</th>
                    <th>FINGLE_ID</th>
                    <th>สาเหตุ</th>
                  </tr>
                </thead>
                <tbody>
                  {!issuesData?.personnelIssues || issuesData.personnelIssues.length === 0 ? (
                    <TableEmptyState
                      colSpan={5}
                      title="ไม่พบปัญหาการเชื่อมโยงรหัสสแกน บุคลากรทุกคนมีรหัส FINGLE_ID ครบถ้วนและไม่ซ้ำซ้อน"
                    />
                  ) : (
                    (issuesPageSize === 'ALL'
                      ? issuesData.personnelIssues
                      : issuesData.personnelIssues.slice(
                          (issuesPage - 1) * issuesPageSize,
                          issuesPage * issuesPageSize
                        )
                    ).map((issue: any) => (
                      <tr key={issue.person_id}>
                        <td className="font-mono font-semibold text-[var(--iw-text)]">
                          {issue.person_id}
                        </td>
                        <td className="font-semibold text-[var(--iw-text)]">{issue.full_name}</td>
                        <td className="text-[var(--iw-text)]">{issue.department_name}</td>
                        <td className="font-mono tabular-nums font-semibold text-[var(--iw-danger-fg)]">
                          {issue.fingle_id || '—'}
                        </td>
                        <td>
                          <StatusBadge
                            tone="danger"
                            compact
                            icon={<AlertTriangle className="w-3 h-3" aria-hidden="true" />}
                          >
                            {issue.mapping_status === 'EMPTY_FINGLE_ID'
                              ? 'ไม่มีสแกน'
                              : issue.mapping_status === 'DUPLICATE_FINGLE_ID'
                                ? 'รหัสซ้ำ'
                                : issue.mapping_status}
                          </StatusBadge>
                          {issue.mapping_issue_detail && (
                            <div className="text-[11.5px] text-[var(--iw-text-muted)] mt-0.5">
                              {issue.mapping_issue_detail}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="his-surface overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--iw-border)] bg-[var(--iw-surface-subtle)] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h2 className="text-[16px] font-bold text-[var(--iw-text)]">
                  ประวัติการเชื่อมโยงรหัสสแกนตามวันที่มีผลบังคับใช้
                </h2>
                <p className="text-[13px] text-[var(--iw-text-muted)] mt-0.5">
                  ใช้สำหรับอ้างอิงการคำนวณเวลาย้อนหลังเมื่อบุคลากรมีการเปลี่ยนรหัสสแกนลายนิ้วมือ หรือมีสแกนย้อนหลังก่อนวันที่มีผลเริ่มต้น
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="date"
                  aria-label="ตั้งแต่วันที่ตรวจสอบสแกนค้าง"
                  value={resolveDateFrom}
                  onChange={(e) => setResolveDateFrom(e.target.value)}
                  className="ent-input font-mono text-[12.5px] h-9"
                />
                <span className="text-[12.5px] text-[var(--iw-text-muted)]">ถึง</span>
                <input
                  type="date"
                  aria-label="ถึงวันที่ตรวจสอบสแกนค้าง"
                  value={resolveDateTo}
                  onChange={(e) => setResolveDateTo(e.target.value)}
                  className="ent-input font-mono text-[12.5px] h-9"
                />
                <button
                  type="button"
                  disabled={resolvingUnmatched || !resolveDateFrom || !resolveDateTo}
                  onClick={handleResolveUnmatchedScans}
                  className="ent-btn-secondary h-9 px-3 text-[12.5px]"
                >
                  <ShieldCheck className="w-4 h-4 text-[var(--iw-primary)]" />
                  <span>{resolvingUnmatched ? 'กำลังตรวจสอบ...' : 'ตรวจสอบและจับคู่สแกนค้าง'}</span>
                </button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="his-table">
                <thead>
                  <tr>
                    <th>รหัสบุคลากร</th>
                    <th>ชื่อ-นามสกุล</th>
                    <th>รหัสสแกน (FINGLE_ID)</th>
                    <th className="text-center">มีผลตั้งแต่วันที่</th>
                    <th className="text-center">สิ้นสุดวันที่</th>
                    <th>สแกนค้างก่อนวันที่มีผล</th>
                    <th>สถานะความถูกต้อง</th>
                    {userRole === 'ADMIN' && <th className="text-right">จัดการย้อนหลัง (Admin)</th>}
                  </tr>
                </thead>
                <tbody>
                  {issuesData?.mappingHistory?.map((m: any) => {
                    const unmatchedBefore = Number(m.unmatched_before_effective_count || 0);
                    return (
                      <tr key={m.id}>
                        <td className="font-mono font-semibold text-[var(--iw-text)]">{m.person_id}</td>
                        <td>
                          <div className="font-semibold text-[var(--iw-text)]">{m.full_name}</div>
                          {m.retroactive_adjusted_by && (
                            <div className="text-[11.5px] text-[var(--iw-primary)] mt-0.5">
                              ปรับย้อนหลังโดย {m.retroactive_adjusted_by}
                              {m.original_effective_from
                                ? ` (เดิม ${formatThaiDate(m.original_effective_from)})`
                                : ''}
                              {m.retroactive_reason ? ` · ${m.retroactive_reason}` : ''}
                            </div>
                          )}
                        </td>
                        <td className="font-mono tabular-nums font-semibold text-[var(--iw-primary-deep)]">
                          {m.fingle_id}
                        </td>
                        <td className="text-center font-mono tabular-nums whitespace-nowrap text-[var(--iw-text)]">
                          {formatThaiDate(m.effective_from)}
                        </td>
                        <td className="text-center font-mono tabular-nums whitespace-nowrap text-[var(--iw-text-muted)]">
                          {m.effective_to ? formatThaiDate(m.effective_to) : 'ใช้งานอยู่ในปัจจุบัน'}
                        </td>
                        <td>
                          {unmatchedBefore > 0 ? (
                            <div className="space-y-0.5">
                              <StatusBadge tone="warning" compact>
                                ค้าง {unmatchedBefore.toLocaleString('th-TH')} รายการ
                              </StatusBadge>
                              {m.earliest_unmatched_date && (
                                <div className="text-[11.5px] font-mono text-[var(--iw-text-muted)] whitespace-nowrap">
                                  {formatThaiDate(m.earliest_unmatched_date)}
                                  {m.latest_unmatched_date &&
                                  m.latest_unmatched_date !== m.earliest_unmatched_date
                                    ? ` – ${formatThaiDate(m.latest_unmatched_date)}`
                                    : ''}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-[12.5px] text-[var(--iw-text-muted)]">ไม่มี</span>
                          )}
                        </td>
                        <td>
                          <StatusBadge tone={m.conflict_state === 'NONE' ? 'success' : 'danger'}>
                            {m.conflict_state === 'NONE' ? 'ปกติ' : m.conflict_state}
                          </StatusBadge>
                        </td>
                        {userRole === 'ADMIN' && (
                          <td className="text-right">
                            <button
                              type="button"
                              onClick={() => handleOpenRetroModal(m)}
                              className="ent-btn-secondary h-8 px-3 text-[12.5px] whitespace-nowrap"
                            >
                              <History className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                              <span>ปรับวันที่มีผลย้อนหลัง</span>
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {(issuesData?.personnelIssues?.length || 0) > 10 && (
              <TablePaginationBar
                currentPage={issuesPage}
                pageSize={issuesPageSize}
                totalItems={issuesData?.personnelIssues?.length || 0}
                onPageChange={setIssuesPage}
                onPageSizeChange={setIssuesPageSize}
              />
            )}
          </div>
        </div>
      ) : (
        <div className="his-surface overflow-hidden">
          <div className="overflow-x-auto">
            <table className="his-table">
              <thead>
                <tr>
                  <th>รอบ</th>
                  <th>วันเวลา</th>
                  <th>สถานะ</th>
                  <th className="text-right">อ่าน</th>
                  <th className="text-right">อัปเดต</th>
                  <th>รายละเอียด</th>
                  <th>ผู้ดำเนินการ</th>
                </tr>
              </thead>
              <tbody>
                {syncLogs.length === 0 ? (
                  <TableEmptyState colSpan={7} title="ยังไม่มีประวัติการสั่งซิงก์ข้อมูลจาก HOSOffice" />
                ) : (
                  (logsPageSize === 'ALL'
                    ? syncLogs
                    : syncLogs.slice((logsPage - 1) * logsPageSize, logsPage * logsPageSize)
                  ).map((log) => (
                    <tr key={log.id}>
                      <td className="font-mono tabular-nums font-semibold text-[var(--iw-text)]">
                        #{log.id}
                      </td>
                      <td className="font-mono tabular-nums whitespace-nowrap text-[var(--iw-text)]">
                        {formatThaiDateTime(log.started_at)}
                      </td>
                      <td>
                        <StatusBadge tone={log.status === 'SUCCESS' ? 'success' : 'danger'} compact>
                          {log.status === 'SUCCESS' ? 'สำเร็จ' : 'ไม่สำเร็จ'}
                        </StatusBadge>
                      </td>
                      <td className="text-right font-mono tabular-nums">
                        {Number(log.records_fetched ?? 0).toLocaleString('th-TH')}
                      </td>
                      <td className="text-right font-mono tabular-nums font-bold text-[var(--iw-text)]">
                        {Number(log.records_upserted ?? 0).toLocaleString('th-TH')}
                      </td>
                      <td className="text-[var(--iw-text-muted)]">
                        {log.error_code
                          ? `${log.error_code}: ${log.error_message}`
                          : 'ซิงก์ข้อมูลปกติ'}
                      </td>
                      <td className="font-mono text-[var(--iw-text-muted)]">{log.triggered_by}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <TablePaginationBar
            currentPage={logsPage}
            pageSize={logsPageSize}
            totalItems={syncLogs.length}
            onPageChange={setLogsPage}
            onPageSizeChange={setLogsPageSize}
          />
        </div>
      )}

      {/* ConfirmDialog ก่อนซิงก์ HOSOffice */}
      <ConfirmDialog
        open={confirmSyncOpen}
        title="ยืนยันการซิงก์ข้อมูลบุคลากรจาก HOSOffice"
        description="ระบบจะดึงข้อมูลบุคลากรแบบอ่านอย่างเดียว (Read-Only) จากฐานข้อมูล HOSOffice โดยไม่ทับตารางเวรที่แก้ไขไว้"
        confirmLabel="เริ่มซิงก์ข้อมูลบุคลากร"
        loading={syncing}
        onConfirm={handleConfirmSyncHosOffice}
        onCancel={() => setConfirmSyncOpen(false)}
      />

      {/* ProgressDialog แสดงสถานะการซิงก์ HOSOffice */}
      <ProgressDialog
        open={progressOpen}
        title="ซิงก์ข้อมูลบุคลากรจาก HOSOffice"
        stepLabel={progressStep}
        percent={progressPercent}
        status={progressStatus}
        summaryText={progressSummary}
        errorMessage={progressError}
        onClose={() => setProgressOpen(false)}
      />

      {/* ADMIN-only Retroactive Historical Mapping Preview & Approval Modal */}
      {userRole === 'ADMIN' && (
        <SharedModal
          open={Boolean(retroMappingTarget)}
          onClose={handleCloseRetroModal}
          kickerText="ผู้ดูแลระบบเท่านั้น · ตรวจสอบผลกระทบและป้องกันรหัสชนซ้ำ"
          title={
            retroMappingTarget
              ? `ปรับวันที่มีผลย้อนหลัง: ${retroMappingTarget.full_name} (FINGLE_ID ${retroMappingTarget.fingle_id})`
              : 'ปรับวันที่มีผลย้อนหลัง'
          }
          maxWidthClass="max-w-2xl"
          isDirty={Boolean(
            retroMappingTarget &&
              (retroEffectiveFrom !==
                String(retroMappingTarget.effective_from || '').slice(0, 10) ||
                retroEffectiveTo !==
                  String(retroMappingTarget.effective_to || '').slice(0, 10) ||
                retroReason.trim() ||
                retroPassword)
          )}
        >
          {retroMappingTarget && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] text-[13px] grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <div className="text-[var(--iw-text-muted)]">รหัสบุคลากร</div>
                  <div className="font-mono font-bold text-[var(--iw-text)]">
                    {retroMappingTarget.person_id}
                  </div>
                </div>
                <div>
                  <div className="text-[var(--iw-text-muted)]">รหัสสแกน (FINGLE_ID)</div>
                  <div className="font-mono font-bold text-[var(--iw-primary-deep)]">
                    {retroMappingTarget.fingle_id}
                  </div>
                </div>
                <div>
                  <div className="text-[var(--iw-text-muted)]">วันที่มีผลเดิม</div>
                  <div className="font-mono font-semibold text-[var(--iw-text)]">
                    {formatThaiDate(retroMappingTarget.effective_from)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-end">
                <div>
                  <label htmlFor="retro-effective-from" className="ent-label">
                    วันที่มีผลบังคับใช้ใหม่ (ตั้งแต่) <RequiredMark />
                  </label>
                  <input
                    id="retro-effective-from"
                    type="date"
                    value={retroEffectiveFrom}
                    onChange={(e) => {
                      setRetroEffectiveFrom(e.target.value);
                      setRetroPreview(null);
                    }}
                    className="ent-input w-full font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="retro-effective-to" className="ent-label">
                    วันที่สิ้นสุด (ไม่บังคับ — เว้นว่างหากยังใช้งานอยู่)
                  </label>
                  <input
                    id="retro-effective-to"
                    type="date"
                    value={retroEffectiveTo}
                    onChange={(e) => {
                      setRetroEffectiveTo(e.target.value);
                      setRetroPreview(null);
                    }}
                    className="ent-input w-full font-mono"
                  />
                </div>
              </div>

              <BeforeAfterDiff
                title="สรุปการเปลี่ยนแปลงช่วงเวลาจับคู่รหัสสแกน"
                changes={[
                  {
                    field: 'วันที่มีผล (ตั้งแต่)',
                    before: formatThaiDate(retroMappingTarget.effective_from),
                    after: retroEffectiveFrom ? formatThaiDate(retroEffectiveFrom) : '—',
                  },
                  {
                    field: 'วันที่สิ้นสุด',
                    before: retroMappingTarget.effective_to
                      ? formatThaiDate(retroMappingTarget.effective_to)
                      : 'ไม่จำกัด',
                    after: retroEffectiveTo ? formatThaiDate(retroEffectiveTo) : 'ไม่จำกัด',
                  },
                ]}
              />

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={retroPreviewLoading || !retroEffectiveFrom}
                  onClick={handlePreviewRetroMapping}
                  className="ent-btn-secondary"
                >
                  <ShieldCheck className="w-4 h-4 text-[var(--iw-primary)]" />
                  <span>
                    {retroPreviewLoading
                      ? 'กำลังตรวจสอบผลกระทบและชนซ้ำ...'
                      : 'ตรวจสอบผลกระทบและชนซ้ำ (Preview)'}
                  </span>
                </button>
              </div>

              {retroPreview && (
                <div className="space-y-4 border-t border-[var(--iw-border)] pt-4">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div className="p-3 rounded-lg bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/20">
                      <div className="text-[11.5px] text-[var(--iw-text-muted)]">จะจับคู่ได้เพิ่ม</div>
                      <div className="font-mono tabular-nums font-bold text-[18px] text-[var(--iw-success-fg)]">
                        {Number(retroPreview.willBecomeMatchedCount ?? 0).toLocaleString('th-TH')}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)]">
                      <div className="text-[11.5px] text-[var(--iw-text-muted)]">จับคู่ไว้แล้ว</div>
                      <div className="font-mono tabular-nums font-bold text-[18px] text-[var(--iw-text)]">
                        {Number(retroPreview.alreadyMatchedCount ?? 0).toLocaleString('th-TH')}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/20">
                      <div className="text-[11.5px] text-[var(--iw-text-muted)]">ติดขัดชนซ้ำ</div>
                      <div className="font-mono tabular-nums font-bold text-[18px] text-[var(--iw-danger-fg)]">
                        {Number(retroPreview.blockedByConflictCount ?? 0).toLocaleString('th-TH')}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/20">
                      <div className="text-[11.5px] text-[var(--iw-text-muted)]">ยังค้างนอกช่วง</div>
                      <div className="font-mono tabular-nums font-bold text-[18px] text-[var(--iw-warning-fg)]">
                        {Number(retroPreview.outOfRangeRemainingUnmatchedCount ?? 0).toLocaleString('th-TH')}
                      </div>
                    </div>
                  </div>

                  {!retroPreview.canApprove ? (
                    <div
                      role="alert"
                      className="p-4 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/30 space-y-2"
                    >
                      <div className="font-bold text-[var(--iw-danger-fg)] text-[13.5px] flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>ไม่อนุญาตให้อนุมัติ: พบการถือครองรหัสสแกนซ้ำซ้อนในช่วงเวลาดังกล่าว</span>
                      </div>
                      <div className="text-[12.5px] text-[var(--iw-text)] space-y-1">
                        {(retroPreview.conflicts || []).map((c: any, idx: number) => (
                          <div key={idx} className="font-mono">
                            • รหัสบุคลากร {c.person_id} ({c.full_name}) ถือครองรหัสนี้ช่วง{' '}
                            {formatThaiDate(c.effective_from)} ถึง{' '}
                            {c.effective_to ? formatThaiDate(c.effective_to) : 'ปัจจุบัน'}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <form onSubmit={handleApproveRetroMapping} className="space-y-3.5">
                      <div>
                        <label htmlFor="retro-reason" className="ent-label">
                          เหตุผลการปรับวันที่มีผลย้อนหลัง (อย่างน้อย 5 ตัวอักษร) <RequiredMark />
                        </label>
                        <textarea
                          id="retro-reason"
                          rows={2}
                          required
                          value={retroReason}
                          onChange={(e) => setRetroReason(e.target.value)}
                          placeholder="เช่น บุคลากรเริ่มใช้งานรหัสสแกนตั้งแต่วันที่ 1 พ.ย. แต่เพิ่งบันทึกลง HOSOffice"
                          className="ent-input w-full"
                        />
                      </div>

                      <label className="flex items-center gap-2 text-[13px] text-[var(--iw-text)] cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={retroReprocess}
                          onChange={(e) => setRetroReprocess(e.target.checked)}
                          className="w-4 h-4 accent-[var(--iw-primary)]"
                        />
                        <span>ประมวลผลตารางเวรและเวลาปฏิบัติงานในช่วงวันที่ได้รับผลกระทบให้อัตโนมัติ</span>
                      </label>

                      <label className="flex items-start gap-2.5 p-3 rounded-xl border border-[var(--iw-border-strong)] bg-[var(--iw-surface-subtle)] cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={retroImpactAck}
                          onChange={(e) => setRetroImpactAck(e.target.checked)}
                          className="w-4 h-4 mt-0.5 accent-[var(--iw-primary)]"
                        />
                        <span className="text-[13px] font-medium text-[var(--iw-text)]">
                          ข้าพเจ้ารับทราบผลกระทบของการปรับวันที่มีผลย้อนหลัง การจับคู่สแกนค้าง และการประมวลผลเวลาปฏิบัติงานใหม่แล้ว
                        </span>
                      </label>

                      <div>
                        <label htmlFor="retro-password" className="ent-label">
                          ยืนยันรหัสผ่านผู้ดูแลระบบปัจจุบัน <RequiredMark />
                        </label>
                        <input
                          id="retro-password"
                          type="password"
                          autoComplete="current-password"
                          value={retroPassword}
                          onChange={(e) => setRetroPassword(e.target.value)}
                          placeholder="กรอกรหัสผ่านบัญชี ADMIN ปัจจุบัน..."
                          className="ent-input w-full"
                        />
                      </div>

                      <div className="flex justify-end gap-2 pt-2 border-t border-[var(--iw-border)]">
                        <button
                          type="button"
                          disabled={retroSubmitting}
                          onClick={handleCloseRetroModal}
                          className="ent-btn-secondary"
                        >
                          ยกเลิก
                        </button>
                        <button
                          type="submit"
                          disabled={
                            retroSubmitting ||
                            retroReason.trim().length < 5 ||
                            !retroImpactAck ||
                            !retroPassword.trim()
                          }
                          className="ent-btn-primary"
                        >
                          <Lock className="w-4 h-4" />
                          <span>
                            {retroSubmitting
                              ? 'กำลังอนุมัติและประมวลผล...'
                              : 'อนุมัติปรับวันที่มีผลย้อนหลัง'}
                          </span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}

              {retroError && (
                <div
                  role="alert"
                  className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 text-[var(--iw-danger-fg)] text-[13px] font-medium flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{retroError}</span>
                </div>
              )}
            </div>
          )}
        </SharedModal>
      )}

      {/* ADMIN-only Initial Go-Live Batch Retroactive Onboarding Modal (PHASE 7) */}
      {userRole === 'ADMIN' && (
        <SharedModal
          open={goLiveModalOpen}
          onClose={() => !goLiveSubmitting && setGoLiveModalOpen(false)}
          kickerText="โหมดขึ้นระบบครั้งแรก (Initial Go-Live Mode · เฉพาะผู้ดูแลระบบ)"
          title="กำหนดวันเริ่มต้นใช้งานย้อนหลังและจับคู่ข้อมูลสแกนค้าง"
          subtitle="ระบบจะตรวจสอบความขัดแย้งของรหัสสแกน เก็บวันที่มีผลเดิมไว้ใน original_effective_from จับคู่สแกนย้อนหลัง และคำนวณตารางเวรใหม่โดยอัตโนมัติ"
          maxWidthClass="max-w-2xl"
        >
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-end">
              <div>
                <label htmlFor="golive-start-date" className="ent-label">
                  วันเริ่มต้นที่มีผลย้อนหลัง (Historical Start Date) <RequiredMark />
                </label>
                <input
                  id="golive-start-date"
                  type="date"
                  value={goLiveStartDate}
                  onChange={(e) => {
                    setGoLiveStartDate(e.target.value);
                    setGoLivePreview(null);
                  }}
                  className="ent-input w-full font-mono"
                />
              </div>
              <button
                type="button"
                disabled={goLivePreviewLoading || !goLiveStartDate}
                onClick={handlePreviewGoLive}
                className="ent-btn-secondary h-10"
              >
                <ShieldCheck className="w-4 h-4 text-[var(--iw-primary)]" />
                <span>
                  {goLivePreviewLoading
                    ? 'กำลังจำลองผลกระทบ...'
                    : '1. ตรวจสอบผลกระทบและรหัสชนซ้ำ (Preview)'}
                </span>
              </button>
            </div>

            {goLivePreview && (
              <div className="space-y-4 border-t border-[var(--iw-border)] pt-4">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  <div className="p-3 rounded-lg bg-[var(--iw-primary-soft)] border border-[var(--iw-primary)]/25">
                    <div className="text-[11.5px] text-[var(--iw-primary-deep)]">บุคลากรที่จะปรับวันที่มีผล</div>
                    <div className="font-mono tabular-nums font-bold text-[18px] text-[var(--iw-primary-deep)]">
                      {Number(goLivePreview.eligibleMappingsCount ?? 0).toLocaleString('th-TH')} คน
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/20">
                    <div className="text-[11.5px] text-[var(--iw-text-muted)]">สแกนย้อนหลังที่จะจับคู่ได้</div>
                    <div className="font-mono tabular-nums font-bold text-[18px] text-[var(--iw-success-fg)]">
                      {Number(goLivePreview.totalWillMatchScans ?? 0).toLocaleString('th-TH')} รายการ
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/20">
                    <div className="text-[11.5px] text-[var(--iw-text-muted)]">รหัสสแกนชนซ้ำ</div>
                    <div className="font-mono tabular-nums font-bold text-[18px] text-[var(--iw-danger-fg)]">
                      {Number(goLivePreview.conflictCount ?? 0).toLocaleString('th-TH')} รายการ
                    </div>
                  </div>
                </div>

                {!goLivePreview.canExecute ? (
                  <div
                    role="alert"
                    className="p-4 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/30 text-[13px] text-[var(--iw-danger-fg)] space-y-1"
                  >
                    <div className="font-bold">
                      ไม่สามารถดำเนินการได้: พบรหัสสแกนชนซ้ำหรือไม่มีรายการที่ต้องปรับย้อนหลัง
                    </div>
                    {(goLivePreview.conflicts || []).map((c: any, idx: number) => (
                      <div key={idx} className="font-mono text-[var(--iw-text)]">
                        • FINGLE_ID {c.fingleId}: {c.personId} ชนกับ {c.conflictingPersonId} (
                        {c.conflictingFullName})
                      </div>
                    ))}
                  </div>
                ) : (
                  <form onSubmit={handleExecuteGoLive} className="space-y-3.5">
                    <div>
                      <label htmlFor="golive-reason" className="ent-label">
                        เหตุผลการอนุมัติโหมดขึ้นระบบครั้งแรก <RequiredMark />
                      </label>
                      <input
                        id="golive-reason"
                        type="text"
                        required
                        value={goLiveReason}
                        onChange={(e) => setGoLiveReason(e.target.value)}
                        className="ent-input w-full"
                      />
                    </div>

                    <label className="flex items-start gap-2.5 p-3 rounded-xl border border-[var(--iw-border-strong)] bg-[var(--iw-surface-subtle)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={goLiveAck}
                        onChange={(e) => setGoLiveAck(e.target.checked)}
                        className="w-4 h-4 mt-0.5 accent-[var(--iw-primary)]"
                      />
                      <span className="text-[13px] font-medium text-[var(--iw-text)]">
                        ข้าพเจ้ารับทราบว่าระบบจะปรับวันที่มีผลเริ่มต้นเป็น {formatThaiDate(goLiveStartDate)}{' '}
                        จับคู่ข้อมูลสแกนย้อนหลัง และประมวลผลตารางเวรใหม่โดยเก็บบันทึก Audit Log ครบถ้วน
                      </span>
                    </label>

                    <div>
                      <label htmlFor="golive-password" className="ent-label">
                        รหัสผ่านผู้ดูแลระบบปัจจุบัน <RequiredMark />
                      </label>
                      <input
                        id="golive-password"
                        type="password"
                        autoComplete="current-password"
                        value={goLivePassword}
                        onChange={(e) => setGoLivePassword(e.target.value)}
                        placeholder="กรอกรหัสผ่านบัญชี ADMIN..."
                        className="ent-input w-full"
                      />
                    </div>

                    <div className="flex justify-end gap-2 pt-2 border-t border-[var(--iw-border)]">
                      <button
                        type="button"
                        disabled={goLiveSubmitting}
                        onClick={() => setGoLiveModalOpen(false)}
                        className="ent-btn-secondary"
                      >
                        ยกเลิก
                      </button>
                      <button
                        type="submit"
                        disabled={
                          goLiveSubmitting ||
                          goLiveReason.trim().length < 5 ||
                          !goLiveAck ||
                          !goLivePassword.trim()
                        }
                        className="ent-btn-primary"
                      >
                        <Lock className="w-4 h-4" />
                        <span>
                          {goLiveSubmitting
                            ? 'กำลังจับคู่ย้อนหลังและประมวลผล...'
                            : '2. ยืนยันจับคู่ย้อนหลังและคำนวณเวลาใหม่'}
                        </span>
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {goLiveError && (
              <div
                role="alert"
                className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 text-[var(--iw-danger-fg)] text-[13px] font-medium flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{goLiveError}</span>
              </div>
            )}
          </div>
        </SharedModal>
      )}

      {/* Read-Only Personnel Detail Inspector Modal */}
      <CenteredModal
        open={Boolean(selectedPersonnel)}
        onClose={() => setSelectedPersonnel(null)}
        size="md"
        hideDefaultCloseButton
        testId="personnel-inspector-modal"
        title={selectedPersonnel?.full_name || 'ข้อมูลบุคลากร'}
        subtitle="ข้อมูลทะเบียนบุคลากรแบบอ่านอย่างเดียว (ซิงก์จาก HOSOffice · ห้ามแก้ไขต้นทางจากหน้านี้)"
        footer={
          <div className="flex items-center justify-between gap-3 w-full">
            {onNavigate ? (
              <button
                type="button"
                onClick={() => {
                  setSelectedPersonnel(null);
                  onNavigate('hrAttendance');
                }}
                className="ent-btn-secondary"
              >
                <span>ดูประวัติการลงเวลา</span>
                <ArrowRight className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
              </button>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={() => setSelectedPersonnel(null)}
              className="ent-btn-primary"
            >
              ปิดหน้าต่าง
            </button>
          </div>
        }
      >
        {selectedPersonnel && (
          <div className="space-y-4">
            <div className="p-4 rounded-xl bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-[var(--iw-text-muted)]">สถานะการเชื่อมโยงรหัสสแกน</span>
                <StatusBadge
                  tone={selectedPersonnel.mapping_status === 'VALID' ? 'success' : 'danger'}
                  label={
                    selectedPersonnel.mapping_status === 'VALID'
                      ? 'พร้อมใช้งาน (VALID)'
                      : selectedPersonnel.mapping_status === 'EMPTY_FINGLE_ID'
                        ? 'ยังไม่มีรหัสสแกน (EMPTY_FINGLE_ID)'
                        : selectedPersonnel.mapping_status === 'DUPLICATE_FINGLE_ID'
                          ? 'รหัสสแกนซ้ำซ้อน (DUPLICATE_FINGLE_ID)'
                          : String(selectedPersonnel.mapping_status || '—')
                  }
                />
              </div>
              {selectedPersonnel.mapping_issue_detail && (
                <div className="text-[12.5px] text-[var(--iw-danger-fg)] font-medium">
                  {selectedPersonnel.mapping_issue_detail}
                </div>
              )}
            </div>

            <dl className="divide-y divide-[var(--iw-border)] text-[13.5px]">
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[var(--iw-text-muted)]">รหัสบุคลากร (PERSON_ID)</dt>
                <dd className="font-mono font-semibold text-[var(--iw-text)] tabular-nums">
                  {selectedPersonnel.person_id}
                </dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[var(--iw-text-muted)]">รหัสสแกนลายนิ้วมือ (FINGLE_ID)</dt>
                <dd className="font-mono font-semibold text-[var(--iw-primary-deep)] tabular-nums">
                  {selectedPersonnel.fingle_id || 'ยังไม่ระบุ'}
                </dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[var(--iw-text-muted)]">ตำแหน่ง</dt>
                <dd className="font-medium text-[var(--iw-text)] text-right">
                  {selectedPersonnel.position_name || '—'}
                </dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[var(--iw-text-muted)]">กลุ่มงาน / หน่วยงาน</dt>
                <dd className="font-medium text-[var(--iw-text)] text-right">
                  {selectedPersonnel.department_name || '—'}
                </dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[var(--iw-text-muted)]">ประเภทบุคลากร</dt>
                <dd className="font-medium text-[var(--iw-text)] text-right">
                  {selectedPersonnel.personnel_type_name || '—'}
                </dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[var(--iw-text-muted)]">สถานะปฏิบัติงาน</dt>
                <dd className="font-medium text-[var(--iw-text)]">
                  {Number(selectedPersonnel.is_active) === 0 ? 'ไม่ปฏิบัติงาน' : 'ปฏิบัติงานปกติ'}
                </dd>
              </div>
              {selectedPersonnel.synced_at && (
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-[var(--iw-text-muted)]">ซิงก์จาก HOSOffice ล่าสุด</dt>
                  <dd className="font-mono text-[12.5px] text-[var(--iw-text-secondary)] tabular-nums">
                    {formatThaiDateTime(selectedPersonnel.synced_at)}
                  </dd>
                </div>
              )}
            </dl>
          </div>
        )}
      </CenteredModal>
    </div>
  );
}
