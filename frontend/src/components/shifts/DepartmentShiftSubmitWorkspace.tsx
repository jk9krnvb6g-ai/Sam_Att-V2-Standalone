/**
 * ============================================================================
 * Page 01: Workspace ส่งข้อมูลตารางเวรของหน่วยงาน (Department Shift Submission)
 * ไฟล์: frontend/src/components/shifts/DepartmentShiftSubmitWorkspace.tsx
 * ============================================================================
 * หลักการออกแบบ:
 * - รองรับเฉพาะผู้ใช้ที่มีสิทธิ์ canSubmitDepartmentShift และผูกบุคลากรที่มีหน่วยงานชัดเจน
 * - อัปโหลดไฟล์ Excel (.xlsx) เพื่อประมวลผลเป็นฉบับร่าง (Draft) แยกต่างหาก
 * - ปิดหน้าต่างผลลัพธ์ได้โดยไม่ทับข้อมูลที่เคยส่งให้ HR ไปแล้ว
 * - Modal-first ไม่ซ้อน Modal หลายชั้น ไม่ใช้ Auto-scroll และไม่จำลอง % ปลอม
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Eye,
  FileSpreadsheet,
  History,
  Info,
  Loader2,
  Send,
  Upload,
  AlertTriangle,
  AlertCircle,
  Lock,
} from 'lucide-react';
import {
  apiRequest,
  ApiClientError,
  downloadDepartmentShiftTemplateXlsx,
  type AuthUser,
} from '../../services/api.ts';
import {
  createMockSampleXlsxFile,
  isPreviewModeActive,
} from '../../services/previewSandbox.ts';
import {
  CenteredModal,
  ConfirmDialog,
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

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = res.indexOf(',');
      resolve(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
    };
    reader.onerror = () => reject(new Error('ไม่สามารถอ่านไฟล์ที่เลือกได้'));
    reader.readAsDataURL(file);
  });
}

function renderSubmissionStatusBadge(status?: string) {
  switch (status) {
    case 'SUBMITTED':
      return <StatusBadge tone="success" label="ส่งแล้ว" compact />;
    case 'REVISION_SUBMITTED':
      return <StatusBadge tone="success" label="ส่งแก้ไขแล้ว" compact />;
    case 'SUPERSEDED':
      return <StatusBadge tone="neutral" label="ถูกแทนที่โดยฉบับใหม่" compact />;
    case 'DRAFT_PROCESSED':
      return <StatusBadge tone="brand" label="ฉบับร่าง (ผ่านการตรวจ)" compact />;
    case 'DRAFT_ISSUE':
      return <StatusBadge tone="warning" label="ฉบับร่าง (พบปัญหา)" compact />;
    default:
      return <StatusBadge tone="neutral" label="ยังไม่ส่ง" compact />;
  }
}

function renderProcessingStatusBadge(processingStatus?: string, invalidRows = 0) {
  switch (processingStatus) {
    case 'HR_PROCESSED':
      return <StatusBadge tone="success" label="HR ตรวจผ่าน · พร้อมยืนยัน" compact />;
    case 'CONFIRMED':
      return <StatusBadge tone="brand" label="HR ยืนยันนำเข้าแล้ว" compact />;
    case 'ISSUE_FOUND':
      return (
        <StatusBadge
          tone="danger"
          label={invalidRows > 0 ? `พบปัญหา (${invalidRows} รายการ)` : 'พบปัญหาในข้อมูล'}
          compact
        />
      );
    case 'NOT_PROCESSED':
      return <StatusBadge tone="warning" label="รอ HR ประมวลผล" compact />;
    default:
      return <StatusBadge tone="neutral" label="—" compact />;
  }
}

function renderConflictActionLabel(action?: string | null, valid?: boolean) {
  if (!valid) return 'ไม่ผ่านการตรวจสอบ';
  switch (action) {
    case 'INSERT':
      return 'เพิ่มกะใหม่';
    case 'REPLACE_DATE':
      return 'แทนที่กะเดิมของวันที่นี้';
    case 'UNCHANGED':
      return 'ข้อมูลตรงกับตารางเดิม';
    case 'PROTECTED_BLOCKED':
      return 'ติดการป้องกัน (รับรองเวลาแล้ว)';
    default:
      return 'พร้อมนำเข้า';
  }
}

interface SubmissionBatchSummary {
  id: number;
  periodYm: string;
  departmentCode: string;
  departmentName: string;
  revisionNo: number;
  submittedByUsername: string;
  fileName: string;
  fileSizeBytes: number;
  status: string;
  processingStatus: string;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  newShiftsCount: number;
  replacedShiftsCount: number;
  unchangedCount: number;
  protectedCount: number;
  processedAt: string | null;
  submittedAt: string | null;
  confirmedAt: string | null;
  confirmedBy: string | null;
  createdAt: string | null;
}

interface SubmissionItemRow {
  id: number;
  rowNumber: number;
  personId: string;
  fullName: string | null;
  workDate: string;
  shiftCode: string;
  shiftName: string | null;
  startTime: string | null;
  endTime: string | null;
  isClearDayOff: boolean;
  valid: boolean;
  status: string;
  errorCode: string | null;
  errorMessage: string | null;
  conflictAction: string | null;
}

type DeptModalState = 'NONE' | 'PROCESSING' | 'RESULT' | 'CONFIRM_SUBMIT' | 'SUBMIT_SUCCESS';

export function DepartmentShiftSubmitWorkspace({
  user,
  onBackToAttendance,
}: {
  user: AuthUser;
  onBackToAttendance?: () => void;
}) {
  const initialBkk = useMemo(() => getCurrentBangkokDateParts(), []);
  const toast = useToast();

  const [selectedMonth, setSelectedMonth] = useState<string>(initialBkk.currentYearMonth);
  const [innerTab, setInnerTab] = useState<'SUBMIT' | 'HISTORY'>('SUBMIT');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusData, setStatusData] = useState<{
    periodYm: string;
    periodClosed: boolean;
    department: { departmentCode: string; departmentName: string };
    activeSubmission: SubmissionBatchSummary | null;
    latestDraft: SubmissionBatchSummary | null;
    history: SubmissionBatchSummary[];
  } | null>(null);

  const [downloadingTemplate, setDownloadingTemplate] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [activeModal, setActiveModal] = useState<DeptModalState>('NONE');
  const [modalMode, setModalMode] = useState<'DRAFT' | 'HISTORY'>('DRAFT');
  const [resultFilter, setResultFilter] = useState<'ALL' | 'INVALID'>('ALL');
  const [resultPayload, setResultPayload] = useState<{
    batch: SubmissionBatchSummary;
    items: SubmissionItemRow[];
    canSubmitToHr: boolean;
  } | null>(null);
  const [submittingToHr, setSubmittingToHr] = useState(false);
  const [submitSuccessBatch, setSubmitSuccessBatch] = useState<SubmissionBatchSummary | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [yearVal, monthVal] = useMemo(() => {
    const [y, m] = selectedMonth.split('-');
    return [Number(y) || Number(initialBkk.currentYear), Number(m) || 1];
  }, [selectedMonth, initialBkk.currentYear]);

  const selectableYears = useMemo(() => {
    const curY = Number(initialBkk.currentYear) || 2026;
    return [curY - 1, curY, curY + 1];
  }, [initialBkk.currentYear]);

  const loadDepartmentStatus = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiRequest<any>(
        `/shift-submissions/my-department/status?periodYm=${encodeURIComponent(selectedMonth)}`
      );
      setStatusData({
        periodYm: res.periodYm,
        periodClosed: Boolean(res.periodClosed),
        department: res.department,
        activeSubmission: res.activeSubmission || null,
        latestDraft: res.latestDraft || null,
        history: res.history || [],
      });
    } catch (err) {
      setLoadError(
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถโหลดสถานะการส่งข้อมูลตารางเวรของหน่วยงานได้'
      );
    } finally {
      setLoading(false);
    }
  }, [selectedMonth]);

  useEffect(() => {
    void loadDepartmentStatus();
  }, [loadDepartmentStatus]);

  async function handleDownloadTemplate() {
    setDownloadingTemplate(true);
    try {
      await downloadDepartmentShiftTemplateXlsx(selectedMonth);
      toast.showSuccess('ดาวน์โหลดไฟล์ Template ตารางเวรหน่วยงาน (.xlsx) เรียบร้อยแล้ว');
    } catch (err) {
      toast.showError(
        'ไม่สามารถดาวน์โหลดไฟล์ Template ได้',
        err instanceof ApiClientError ? err.message : undefined
      );
    } finally {
      setDownloadingTemplate(false);
    }
  }

  function handleSelectFile(file: File | null) {
    setActionError(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (!file.name.toLowerCase().endsWith('.xlsx')) {
      setActionError('รองรับเฉพาะไฟล์ Excel นามสกุล .xlsx เท่านั้น');
      setSelectedFile(null);
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setActionError('ขนาดไฟล์ต้องไม่เกิน 5 MB');
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  }

  async function handleProcessDraftFile() {
    if (!selectedFile) return;
    setActionError(null);
    setActiveModal('PROCESSING');
    try {
      const contentBase64 = await readFileAsBase64(selectedFile);
      const res = await apiRequest<any>('/shift-submissions/my-department/process', {
        method: 'POST',
        body: JSON.stringify({
          periodYm: selectedMonth,
          filename: selectedFile.name,
          fileBase64: contentBase64,
        }),
      });
      setModalMode('DRAFT');
      setResultFilter(Number(res.batch?.invalidRows || 0) > 0 ? 'INVALID' : 'ALL');
      setResultPayload({
        batch: res.batch,
        items: res.items || [],
        canSubmitToHr: Boolean(res.canSubmitToHr),
      });
      setActiveModal('RESULT');
      await loadDepartmentStatus();
    } catch (err) {
      setActiveModal('NONE');
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถตรวจสอบไฟล์ตารางเวรได้ กรุณาลองใหม่อีกครั้ง';
      setActionError(msg);
      toast.showError('ประมวลผลไฟล์ไม่สำเร็จ', msg);
    }
  }

  async function handleOpenBatchResult(batchId: number) {
    setActionError(null);
    try {
      const res = await apiRequest<any>(`/shift-submissions/${batchId}/result`);
      setModalMode('HISTORY');
      setResultFilter(Number(res.batch?.invalidRows || 0) > 0 ? 'INVALID' : 'ALL');
      setResultPayload({
        batch: res.batch,
        items: res.items || [],
        canSubmitToHr: Boolean(res.canSubmitToHr),
      });
      setActiveModal('RESULT');
    } catch (err) {
      toast.showError(
        'ไม่สามารถเปิดดูผลการตรวจสอบได้',
        err instanceof ApiClientError ? err.message : undefined
      );
    }
  }

  async function handleConfirmSubmitToHr() {
    if (!resultPayload?.batch?.id) return;
    setSubmittingToHr(true);
    setActionError(null);
    try {
      const idempotencyKey = `dept-submit-${resultPayload.batch.id}-${Date.now()}`;
      const res = await apiRequest<any>('/shift-submissions/my-department/submit', {
        method: 'POST',
        body: JSON.stringify({
          draftBatchId: resultPayload.batch.id,
          idempotencyKey,
        }),
      });
      setSubmitSuccessBatch(res.batch);
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setActiveModal('SUBMIT_SUCCESS');
      toast.showSuccess('ส่งข้อมูลตารางเวรให้ HR เรียบร้อยแล้ว');
      await loadDepartmentStatus();
    } catch (err) {
      setActiveModal('RESULT');
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถยืนยันส่งข้อมูลตารางเวรให้ HR ได้';
      setActionError(msg);
      toast.showError('ส่งข้อมูลตารางเวรไม่สำเร็จ', msg);
    } finally {
      setSubmittingToHr(false);
    }
  }

  const displayedItems = useMemo(() => {
    if (!resultPayload?.items) return [];
    if (resultFilter === 'INVALID') {
      return resultPayload.items.filter((it) => !it.valid);
    }
    return resultPayload.items;
  }, [resultPayload, resultFilter]);

  const activeSub = statusData?.activeSubmission;
  const deptName =
    statusData?.department?.departmentName ||
    user.departmentSubmitEligibility?.departmentName ||
    user.personProfile?.department_name ||
    'หน่วยงานของฉัน';
  const deptCode =
    statusData?.department?.departmentCode ||
    user.departmentSubmitEligibility?.departmentCode ||
    user.personProfile?.department_code ||
    '';

  return (
    <div className="space-y-6" data-testid="department-shift-submit-workspace">
      {/* Header strip */}
      <header className="flex flex-col gap-3 pb-4 border-b border-[var(--iw-border)]">
        <div className="flex flex-col xl:flex-row xl:items-start xl:justify-between gap-3.5">
          <div className="space-y-1 min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-[12px] font-semibold text-[var(--iw-primary)]">
              <span>ส่งข้อมูลตารางเวรหน่วยงาน</span>
              {deptCode && (
                <StatusBadge tone="brand" label={`${deptName} (${deptCode})`} compact />
              )}
            </div>
            <h1 className="text-[24px] sm:text-[26px] font-bold text-[var(--iw-text)] tracking-tight leading-[1.24]">
              ส่งข้อมูลตารางเวรของหน่วยงานให้ HR
            </h1>
            <p className="text-[13.5px] text-[var(--iw-text-secondary)] leading-relaxed max-w-3xl">
              ดาวน์โหลดไฟล์แม่แบบประจำเดือน ตรวจสอบความถูกต้องในระบบ แล้วกดยืนยันส่งให้เจ้าหน้าที่งานบุคคล (HR) ประมวลผลต่อได้ทันที
            </p>
          </div>
          <div className="flex flex-wrap items-center xl:justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={handleDownloadTemplate}
              disabled={downloadingTemplate}
              className="ent-btn-soft whitespace-nowrap"
            >
              {downloadingTemplate ? (
                <Loader2 className="w-4 h-4 animate-spin text-[var(--iw-primary)]" aria-hidden="true" />
              ) : (
                <Download className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
              )}
              <span>ดาวน์โหลด Template (.xlsx)</span>
            </button>
            {onBackToAttendance && (
              <button
                type="button"
                onClick={onBackToAttendance}
                className="ent-btn-secondary whitespace-nowrap"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                <span>กลับหน้าเวลาปฏิบัติงาน</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Month Picker + Inner Tabs */}
      <div className="his-surface p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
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
              aria-label="เลือกเดือนภาษาไทย"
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
              aria-label="เลือกปี พ.ศ."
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

        <TabBar
          variant="segmented"
          activeKey={innerTab}
          onChange={(k) => setInnerTab(k as 'SUBMIT' | 'HISTORY')}
          items={[
            {
              key: 'SUBMIT',
              label: 'ส่งตารางเวร',
              icon: <Upload className="w-4 h-4" />,
            },
            {
              key: 'HISTORY',
              label: 'ประวัติการส่ง',
              count: statusData?.history?.length || 0,
              icon: <History className="w-4 h-4" />,
            },
          ]}
        />
      </div>

      {loadError && (
        <div
          role="alert"
          className="p-4 rounded-xl border border-[var(--iw-danger)]/30 bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)] flex items-center justify-between gap-3 text-[13.5px]"
        >
          <span>{loadError}</span>
          <button type="button" onClick={() => void loadDepartmentStatus()} className="ent-btn-secondary h-8 px-3 text-[12.5px]">
            ลองใหม่
          </button>
        </div>
      )}

      {statusData?.periodClosed && (
        <div
          role="status"
          className="p-4 rounded-xl border border-[var(--iw-warning)]/35 bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)] flex items-start gap-3 text-[13.5px]"
        >
          <Lock className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <div className="font-bold">รอบเดือน {formatThaiMonthTitle(selectedMonth)} ปิดรอบบัญชีเวลาแล้ว</div>
            <div className="text-[12.5px] opacity-90 mt-0.5">
              ไม่สามารถอัปโหลดหรือส่งข้อมูลตารางเวรเพิ่มเติมสำหรับรอบเดือนที่ปิดบัญชีแล้วได้
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <div className="his-surface p-4">
          <TableLoadingSkeleton rows={4} cols={4} />
        </div>
      ) : innerTab === 'SUBMIT' ? (
        <div className="space-y-6">
          {/* Current Month Submission Status Banner */}
          {activeSub ? (
            <section
              data-testid="dept-active-submission-banner"
              className={`his-surface p-5 border-l-4 ${
                activeSub.processingStatus === 'ISSUE_FOUND'
                  ? 'border-l-[var(--iw-danger)] bg-[var(--iw-danger-soft)]/35'
                  : 'border-l-[var(--iw-success)] bg-[var(--iw-success-soft)]/35'
              }`}
            >
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="flex items-start gap-3.5 min-w-0">
                  <div
                    className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                      activeSub.processingStatus === 'ISSUE_FOUND'
                        ? 'bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)]'
                        : 'bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)]'
                    }`}
                  >
                    {activeSub.processingStatus === 'ISSUE_FOUND' ? (
                      <AlertTriangle className="w-5 h-5" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
                    )}
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {renderSubmissionStatusBadge(activeSub.status)}
                      {renderProcessingStatusBadge(activeSub.processingStatus, activeSub.invalidRows)}
                      <span className="text-[12px] font-mono text-[var(--iw-text-secondary)]">
                        ครั้งที่ {activeSub.revisionNo}
                      </span>
                    </div>
                    <div className="text-[15.5px] font-bold text-[var(--iw-text)] truncate">
                      {activeSub.fileName}
                    </div>
                    <div className="text-[12.5px] text-[var(--iw-text-secondary)] flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>ส่งเมื่อ: {activeSub.submittedAt ? formatThaiDateTime(activeSub.submittedAt) : '—'}</span>
                      <span>ผ่าน {activeSub.validRows.toLocaleString('th-TH')} / {activeSub.totalRows.toLocaleString('th-TH')} รายการ</span>
                      {activeSub.confirmedAt && (
                        <span>HR ยืนยันเมื่อ: {formatThaiDateTime(activeSub.confirmedAt)}</span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleOpenBatchResult(activeSub.id)}
                    className="ent-btn-secondary whitespace-nowrap"
                  >
                    <Eye className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                    <span>ดูรายละเอียดที่ส่งไว้</span>
                  </button>
                </div>
              </div>
            </section>
          ) : (
            <section
              data-testid="dept-not-submitted-banner"
              className="his-surface p-5 border-l-4 border-l-[var(--iw-primary)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] flex items-center justify-center shrink-0">
                  <Clock className="w-5 h-5" aria-hidden="true" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <StatusBadge tone="neutral" label="ยังไม่ส่ง" compact />
                    <span className="text-[12.5px] text-[var(--iw-text-secondary)]">
                      รอบเดือน {formatThaiMonthTitle(selectedMonth)}
                    </span>
                  </div>
                  <div className="text-[15px] font-bold text-[var(--iw-text)] mt-1">
                    ยังไม่มีการยืนยันส่งตารางเวรของหน่วยงานในเดือนนี้
                  </div>
                  <div className="text-[12.5px] text-[var(--iw-text-secondary)] mt-0.5">
                    กรุณาดาวน์โหลด Template ด้านบน กรอกข้อมูล แล้วอัปโหลดไฟล์ .xlsx เพื่อตรวจสอบก่อนกดส่งให้ HR
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* 4-Step Guide */}
          <section className="his-surface p-5 space-y-4">
            <div className="text-[14px] font-bold text-[var(--iw-text)] flex items-center gap-2">
              <Info className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>ขั้นตอนการส่งข้อมูลตารางเวร (4 ขั้นตอนง่าย ๆ)</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {[
                {
                  step: '1',
                  title: 'ดาวน์โหลด Template',
                  desc: 'ใช้ไฟล์แม่แบบ .xlsx ประจำเดือนที่มีรายชื่อบุคลากรและรหัสกะมาตรฐาน',
                },
                {
                  step: '2',
                  title: 'อัปโหลดไฟล์ Excel',
                  desc: 'เลือกไฟล์ .xlsx ของหน่วยงานที่กรอกข้อมูลครบถ้วนแล้ว',
                },
                {
                  step: '3',
                  title: 'ตรวจสอบผลลัพธ์',
                  desc: 'ดูรายการที่ผ่านและรายการที่พบปัญหา (การอัปโหลดยังไม่ทับข้อมูลที่ส่งไว้แล้ว)',
                },
                {
                  step: '4',
                  title: 'ยืนยันส่งให้ HR',
                  desc: 'เมื่อข้อมูลถูกต้องครบถ้วน กดยืนยันส่งให้ HR เพื่อรอนำเข้าตารางเวร',
                },
              ].map((s) => (
                <div
                  key={s.step}
                  className="p-3.5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1.5"
                >
                  <div className="flex items-center gap-2">
                    <span className="w-6 h-6 rounded-full bg-[var(--iw-primary)] text-white font-mono text-[12px] font-bold inline-flex items-center justify-center shrink-0">
                      {s.step}
                    </span>
                    <span className="text-[13.5px] font-bold text-[var(--iw-text)]">{s.title}</span>
                  </div>
                  <p className="text-[12px] text-[var(--iw-text-secondary)] leading-relaxed">
                    {s.desc}
                  </p>
                </div>
              ))}
            </div>
          </section>

          {/* Upload Zone */}
          <section className="his-surface p-5 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-[16px] font-bold text-[var(--iw-text)]">
                  อัปโหลดไฟล์ตารางเวรประจำเดือน {formatThaiMonthTitle(selectedMonth)}
                </h2>
                <p className="text-[12.5px] text-[var(--iw-text-secondary)] mt-0.5">
                  รองรับเฉพาะไฟล์ .xlsx ขนาดไม่เกิน 5 MB · เฉพาะรายชื่อบุคลากรในสังกัด {deptName}
                </p>
              </div>
              {activeSub && (
                <span className="text-[12px] text-[var(--iw-text-secondary)]">
                  หากต้องการแก้ไข สามารถอัปโหลดไฟล์ใหม่เพื่อตรวจและส่งเป็นฉบับแก้ไขได้
                </span>
              )}
            </div>

            {actionError && (
              <div
                role="alert"
                className="p-3.5 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/30 text-[var(--iw-danger-fg)] text-[13px] font-medium flex items-start gap-2.5"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{actionError}</span>
              </div>
            )}

            <div
              onDragOver={(e) => {
                e.preventDefault();
                if (!statusData?.periodClosed) setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                if (statusData?.periodClosed) return;
                const file = e.dataTransfer.files?.[0] || null;
                handleSelectFile(file);
              }}
              className={`rounded-xl border-2 border-dashed p-6 sm:p-8 text-center transition-colors ${
                statusData?.periodClosed
                  ? 'border-[var(--iw-border)] bg-[var(--iw-surface-2)] opacity-60 cursor-not-allowed'
                  : dragActive
                    ? 'border-[var(--iw-primary)] bg-[var(--iw-primary-soft)]/50'
                    : 'border-[var(--iw-border-strong)] bg-[var(--iw-surface-2)] hover:border-[var(--iw-primary)]'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                disabled={Boolean(statusData?.periodClosed)}
                onChange={(e) => handleSelectFile(e.target.files?.[0] || null)}
                className="hidden"
                id="dept-shift-xlsx-input"
              />

              <div className="flex flex-col items-center justify-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-[var(--iw-primary-soft)] text-[var(--iw-primary)] flex items-center justify-center">
                  <FileSpreadsheet className="w-6 h-6" aria-hidden="true" />
                </div>

                {selectedFile ? (
                  <div className="space-y-1">
                    <div className="text-[14.5px] font-bold text-[var(--iw-text)]">
                      {selectedFile.name}
                    </div>
                    <div className="text-[12.5px] font-mono text-[var(--iw-text-secondary)]">
                      ขนาด {formatFileSize(selectedFile.size)} · พร้อมตรวจสอบความถูกต้อง
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <div className="text-[14.5px] font-semibold text-[var(--iw-text)]">
                      ลากไฟล์ Excel (.xlsx) มาวางที่นี่ หรือคลิกปุ่มด้านล่างเพื่อเลือกไฟล์
                    </div>
                    <div className="text-[12.5px] text-[var(--iw-text-secondary)]">
                      ระบบจะตรวจสอบข้อมูลให้ดูก่อน ยังไม่ส่งให้ HR จนกว่าท่านจะกดยืนยัน
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                  <label
                    htmlFor="dept-shift-xlsx-input"
                    className={`ent-btn-secondary ${
                      statusData?.periodClosed ? 'pointer-events-none opacity-50' : 'cursor-pointer'
                    }`}
                  >
                    <Upload className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                    <span>{selectedFile ? 'เปลี่ยนไฟล์ .xlsx' : 'เลือกไฟล์ Excel (.xlsx)'}</span>
                  </label>

                  {isPreviewModeActive() && (
                    <button
                      type="button"
                      disabled={Boolean(statusData?.periodClosed)}
                      onClick={() => handleSelectFile(createMockSampleXlsxFile(selectedMonth))}
                      data-testid="preview-attach-sample-xlsx-btn"
                      className="ent-btn-secondary"
                    >
                      <FileSpreadsheet className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                      <span>ใช้ไฟล์ตัวอย่างเพื่อทดลอง</span>
                    </button>
                  )}

                  {selectedFile && (
                    <button
                      type="button"
                      disabled={Boolean(statusData?.periodClosed) || activeModal === 'PROCESSING'}
                      onClick={() => void handleProcessDraftFile()}
                      className="ent-btn-primary"
                    >
                      <Send className="w-4 h-4" aria-hidden="true" />
                      <span>อัปโหลดและประมวลผล</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </section>
        </div>
      ) : (
        /* History Tab */
        <section className="his-surface overflow-hidden">
          <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--iw-border)] bg-[var(--iw-surface-2)]">
            <h2 className="text-[15.5px] font-bold text-[var(--iw-text)]">
              ประวัติการส่งข้อมูลตารางเวร — {formatThaiMonthTitle(selectedMonth)}
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="his-table">
              <thead>
                <tr>
                  <th>ครั้งที่</th>
                  <th>ชื่อไฟล์ที่ส่ง</th>
                  <th>จำนวนรายการ (ผ่าน / ทั้งหมด)</th>
                  <th>วันที่และเวลาส่ง</th>
                  <th>สถานะการส่ง</th>
                  <th>ผลการประมวลผล HR</th>
                  <th className="text-right">ตรวจสอบผล</th>
                </tr>
              </thead>
              <tbody>
                {!statusData?.history?.length ? (
                  <TableEmptyState
                    colSpan={7}
                    title="ยังไม่มีประวัติการส่งข้อมูลในรอบเดือนนี้"
                    description="เมื่อยืนยันส่งไฟล์ตารางเวรให้ HR แล้ว ประวัติการส่งทุกรอบจะแสดงที่นี่"
                  />
                ) : (
                  statusData.history.map((b) => (
                    <tr key={b.id}>
                      <td className="font-mono font-bold text-[var(--iw-primary-deep)] tabular-nums">
                        Rev.{b.revisionNo}
                      </td>
                      <td>
                        <div className="font-semibold text-[var(--iw-text)]">{b.fileName}</div>
                        <div className="text-[12px] text-[var(--iw-text-secondary)] font-mono">
                          โดย {b.submittedByUsername}
                        </div>
                      </td>
                      <td className="font-mono tabular-nums">
                        <span className="font-bold text-[var(--iw-success-fg)]">
                          {b.validRows.toLocaleString('th-TH')}
                        </span>{' '}
                        /{' '}
                        <span className="text-[var(--iw-text)]">
                          {b.totalRows.toLocaleString('th-TH')}
                        </span>
                        {b.invalidRows > 0 && (
                          <span className="ml-2 text-[12px] font-semibold text-[var(--iw-danger-fg)]">
                            (ปัญหา {b.invalidRows})
                          </span>
                        )}
                      </td>
                      <td className="font-mono tabular-nums text-[var(--iw-text-secondary)] whitespace-nowrap">
                        {b.submittedAt ? formatThaiDateTime(b.submittedAt) : '—'}
                      </td>
                      <td>{renderSubmissionStatusBadge(b.status)}</td>
                      <td>{renderProcessingStatusBadge(b.processingStatus, b.invalidRows)}</td>
                      <td className="text-right">
                        <button
                          type="button"
                          onClick={() => void handleOpenBatchResult(b.id)}
                          className="ent-btn-secondary h-8 px-3 text-[12.5px]"
                        >
                          <Eye className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                          <span>ดูผล</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* =====================================================================
          Modal 1: กำลังประมวลผลไฟล์ (Indeterminate Progress — ห้ามจำลอง %)
         ===================================================================== */}
      <CenteredModal
        open={activeModal === 'PROCESSING'}
        onClose={() => {}}
        disableClose
        hideDefaultCloseButton
        size="sm"
        testId="dept-processing-modal"
        kickerText="กำลังตรวจสอบไฟล์ Excel"
        title="กำลังประมวลผลข้อมูลตารางเวร..."
        subtitle="ระบบกำลังตรวจสอบรายชื่อบุคลากร วันที่ รหัสกะ และผลกระทบกับตารางเวรเดิม"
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
            กรุณารอสักครู่ ระบบกำลังตรวจสอบความถูกต้องของข้อมูลทุกแถว...
          </p>
        </div>
      </CenteredModal>

      {/* =====================================================================
          Modal 2: ผลการตรวจสอบข้อมูลตารางเวร (Draft / History Result Modal)
         ===================================================================== */}
      <CenteredModal
        open={activeModal === 'RESULT' && Boolean(resultPayload)}
        onClose={() => setActiveModal('NONE')}
        size="xl"
        testId="dept-result-modal"
        kickerText={
          modalMode === 'DRAFT'
            ? 'ผลการตรวจสอบไฟล์ก่อนส่งให้ HR (ฉบับร่าง)'
            : 'รายละเอียดผลการตรวจสอบข้อมูลตารางเวร'
        }
        title={resultPayload ? `ไฟล์: ${resultPayload.batch.fileName}` : ''}
        subtitle={
          resultPayload
            ? `รอบเดือน ${formatThaiMonthTitle(resultPayload.batch.periodYm)} · ${resultPayload.batch.departmentName}`
            : ''
        }
        footer={
          modalMode === 'DRAFT' && resultPayload?.canSubmitToHr && !statusData?.periodClosed ? (
            <button
              type="button"
              onClick={() => setActiveModal('CONFIRM_SUBMIT')}
              className="ent-btn-primary w-full sm:w-auto"
            >
              <Send className="w-4 h-4" aria-hidden="true" />
              <span>ยืนยันส่งข้อมูลให้ HR</span>
            </button>
          ) : undefined
        }
        closeLabel="ปิด"
      >
        {resultPayload && (
          <div className="space-y-4">
            <MetricStrip
              columns={4}
              items={[
                {
                  label: 'รายการทั้งหมดในไฟล์',
                  value: `${resultPayload.batch.totalRows.toLocaleString('th-TH')} แถว`,
                  tone: 'brand',
                },
                {
                  label: 'ตรวจสอบผ่าน',
                  value: `${resultPayload.batch.validRows.toLocaleString('th-TH')} แถว`,
                  tone: 'success',
                },
                {
                  label: 'พบปัญหา',
                  value: `${resultPayload.batch.invalidRows.toLocaleString('th-TH')} แถว`,
                  tone: resultPayload.batch.invalidRows > 0 ? 'danger' : 'neutral',
                },
                {
                  label: 'ผลกระทบ (ใหม่ / แทนที่ / คงเดิม)',
                  value: `${resultPayload.batch.newShiftsCount} / ${resultPayload.batch.replacedShiftsCount} / ${resultPayload.batch.unchangedCount}`,
                  sublabel:
                    resultPayload.batch.protectedCount > 0
                      ? `ติดป้องกัน ${resultPayload.batch.protectedCount} รายการ`
                      : 'นโยบาย REPLACE_DATE',
                  tone: 'default',
                },
              ]}
            />

            {resultPayload.batch.invalidRows > 0 ? (
              <div className="p-3.5 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/30 text-[var(--iw-danger-fg)] text-[13px] flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <span className="font-bold">พบข้อมูลที่ไม่ถูกต้อง {resultPayload.batch.invalidRows} รายการ:</span>{' '}
                  ไม่สามารถยืนยันส่งข้อมูลให้ HR ได้จนกว่าจะแก้ไขไฟล์ Excel และอัปโหลดใหม่ (ข้อมูลที่เคยส่งไว้ก่อนหน้านี้ยังคงอยู่ครบถ้วน)
                </div>
              </div>
            ) : modalMode === 'DRAFT' ? (
              <div className="p-3.5 rounded-xl bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/30 text-[var(--iw-success-fg)] text-[13px] flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  ข้อมูลถูกต้องครบถ้วนทั้ง {resultPayload.batch.validRows.toLocaleString('th-TH')} รายการ สามารถกดปุ่ม{' '}
                  <strong>&ldquo;ยืนยันส่งข้อมูลให้ HR&rdquo;</strong> ด้านล่างได้เลย
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="ent-tab-bar" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={resultFilter === 'ALL'}
                  onClick={() => setResultFilter('ALL')}
                  className={`ent-tab-btn text-[12.5px] ${
                    resultFilter === 'ALL' ? 'ent-tab-btn-active' : ''
                  }`}
                >
                  ทั้งหมด ({resultPayload.items.length.toLocaleString('th-TH')})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={resultFilter === 'INVALID'}
                  onClick={() => setResultFilter('INVALID')}
                  className={`ent-tab-btn text-[12.5px] ${
                    resultFilter === 'INVALID' ? 'ent-tab-btn-active' : ''
                  }`}
                >
                  เฉพาะที่มีปัญหา ({resultPayload.batch.invalidRows.toLocaleString('th-TH')})
                </button>
              </div>
            </div>

            <div className="his-surface overflow-x-auto max-h-[380px]">
              <table className="his-table">
                <thead>
                  <tr>
                    <th>แถว</th>
                    <th>รหัส / ชื่อบุคลากร</th>
                    <th>วันที่ปฏิบัติงาน</th>
                    <th>รหัสกะ</th>
                    <th>สถานะ / ผลกระทบ</th>
                    <th>รายละเอียด</th>
                  </tr>
                </thead>
                <tbody>
                  {displayedItems.length === 0 ? (
                    <TableEmptyState
                      colSpan={6}
                      title={
                        resultFilter === 'INVALID'
                          ? 'ไม่พบรายการที่มีปัญหา'
                          : 'ไม่มีรายการในไฟล์'
                      }
                      description="ทุกแถวในไฟล์ผ่านการตรวจสอบเบื้องต้นเรียบร้อยแล้ว"
                    />
                  ) : (
                    displayedItems.map((it) => (
                      <tr
                        key={it.id}
                        className={!it.valid ? 'bg-[var(--iw-danger-soft)]/55' : undefined}
                      >
                        <td className="font-mono tabular-nums font-semibold">{it.rowNumber}</td>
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
                          {it.shiftName ? (
                            <div className="text-[12px] font-sans font-normal text-[var(--iw-text-secondary)]">
                              {it.shiftName}
                            </div>
                          ) : null}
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
                              {renderConflictActionLabel(it.conflictAction, true)}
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
          </div>
        )}
      </CenteredModal>

      {/* =====================================================================
          Modal 3: ยืนยันส่งข้อมูลให้ HR (Non-stacked)
         ===================================================================== */}
      <ConfirmDialog
        open={activeModal === 'CONFIRM_SUBMIT' && Boolean(resultPayload)}
        onCancel={() => {
          if (!submittingToHr) setActiveModal('RESULT');
        }}
        onConfirm={() => void handleConfirmSubmitToHr()}
        loading={submittingToHr}
        variant="primary"
        title="ยืนยันส่งข้อมูลตารางเวรให้ HR"
        description="เมื่อยืนยันแล้ว ข้อมูลชุดนี้จะถูกส่งเข้าสู่รายการติดตามของ HR เพื่อประมวลผลและยืนยันลงตารางเวรจริง"
        cancelLabel="กลับไปดูผล"
        confirmLabel={submittingToHr ? 'กำลังส่งข้อมูล...' : 'ยืนยันส่งให้ HR'}
      >
        {resultPayload && (
          <div className="space-y-3 text-[13.5px]">
            <div className="p-3.5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1.5">
              <div>
                หน่วยงาน: <strong>{deptName}</strong>
              </div>
              <div>
                รอบเดือน: <strong>{formatThaiMonthTitle(resultPayload.batch.periodYm)}</strong>
              </div>
              <div>
                ไฟล์ที่ส่ง: <strong className="font-mono">{resultPayload.batch.fileName}</strong>
              </div>
              <div>
                จำนวนรายการที่ผ่าน:{' '}
                <strong className="font-mono text-[var(--iw-success-fg)]">
                  {resultPayload.batch.validRows.toLocaleString('th-TH')}
                </strong>{' '}
                รายการ
              </div>
            </div>
            {activeSub && (
              <div className="p-3 rounded-lg bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/30 text-[var(--iw-warning-fg)] text-[12.5px]">
                หมายเหตุ: หน่วยงานเคยส่งข้อมูลรอบเดือนนี้แล้ว (Rev.{activeSub.revisionNo}) การกดยืนยันจะบันทึกฉบับนี้เป็นฉบับล่าสุดแทนที่ฉบับเดิม
              </div>
            )}
          </div>
        )}
      </ConfirmDialog>

      {/* =====================================================================
          Modal 4: ส่งข้อมูลเรียบร้อยแล้ว (Success Modal)
         ===================================================================== */}
      <CenteredModal
        open={activeModal === 'SUBMIT_SUCCESS' && Boolean(submitSuccessBatch)}
        onClose={() => setActiveModal('NONE')}
        size="sm"
        testId="dept-submit-success-modal"
        kickerText="ส่งข้อมูลตารางเวรเสร็จสมบูรณ์"
        title="ส่งข้อมูลตารางเวรให้ HR เรียบร้อยแล้ว"
        closeLabel="ปิดหน้าต่าง"
      >
        {submitSuccessBatch && (
          <div className="space-y-4 text-center py-2">
            <div className="w-12 h-12 rounded-full bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)] flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-6 h-6" aria-hidden="true" />
            </div>
            <div className="flex justify-center">
              {renderSubmissionStatusBadge(submitSuccessBatch.status)}
            </div>
            <div className="text-[14px] font-bold text-[var(--iw-text)]">
              {submitSuccessBatch.fileName}
            </div>
            <div className="text-[12.5px] text-[var(--iw-text-secondary)] space-y-1">
              <div>ครั้งที่ส่ง: Rev.{submitSuccessBatch.revisionNo}</div>
              <div>
                เวลาที่ส่ง:{' '}
                {submitSuccessBatch.submittedAt
                  ? formatThaiDateTime(submitSuccessBatch.submittedAt)
                  : 'เมื่อสักครู่'}
              </div>
            </div>
          </div>
        )}
      </CenteredModal>
    </div>
  );
}
