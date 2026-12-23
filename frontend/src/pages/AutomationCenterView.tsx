/**
 * ============================================================================
 * ศูนย์ควบคุมปฏิบัติการอัตโนมัติอัจฉริยะ (Intelligent Operations Command Center)
 * ไฟล์: frontend/src/pages/AutomationCenterView.tsx
 * ============================================================================
 * Master Hotfix #03 — Phases 3, 4 & 5:
 * - เชื่อมต่อ Real-Time Workflow Event Stream (SSE + Controlled Polling Fallback)
 * - แสดง Workflow Pipeline 6 ขั้นตอนจาก Server-Emitted Stage Events จริง 100%
 *   (ห้ามอนุมานขั้นตอนจาก progressPercent โดยเด็ดขาด)
 * - รองรับคลิกแต่ละ Stage เพื่อเปิด MotionDrawer แสดง durationMs, itemCount, summary, errorCode
 * - แสดงตัวชี้วัดครบทั้ง 10 Operations Command Center Metrics
 * - รองรับ Manual Pause / Resume และ Emergency Stop (ADMIN-only)
 * - Allowlisted Automation Rule Builder ครอบคลุม 12 งานที่ผ่านการอนุมัติ (Default OFF, Zero Arbitrary Script/SQL)
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Cpu,
  Play,
  Pause,
  OctagonAlert,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Clock,
  CheckCircle2,
  XCircle,
  Lock,
  FileText,
  Sliders,
  AlertTriangle,
  Activity,
  GitBranch,
  Percent,
  CalendarClock,
  Layers,
  UserCheck,
  Radio,
} from 'lucide-react';
import { apiRequest, type AuthUser } from '../services/api.ts';
import type { NavViewKey } from '../components/layout/Sidebar.tsx';
import { useToast } from '../components/common/ToastContext.tsx';
import { useAutomationEventStream } from '../hooks/useAutomationEventStream.ts';
import {
  PageHeader,
  AnimatedMetricCard,
  LiveStatusIndicator,
  WorkflowStage,
  AnimatedConnector,
  JobProgress,
  ActivityTimeline,
  ExpandablePanel,
  MotionDrawer,
  MotionDialog,
  TabBar,
  JobStatusCard,
  StatusBadge,
  EmptyState,
  ErrorState,
  type StatusTone,
  type RealStageStatus,
  type LiveIndicatorState,
} from '../components/common/SharedComponents.tsx';

type AutomationJobVisualStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'SUCCESS'
  | 'FAILED'
  | 'RETRYING'
  | 'CANCELLED'
  | 'CANCELLATION_PENDING'
  | 'TERMINATION_UNCONFIRMED'
  | 'SKIPPED'
  | 'WAITING_APPROVAL';

function getJobStatusMeta(status: AutomationJobVisualStatus): {
  label: string;
  tone: StatusTone;
} {
  switch (status) {
    case 'SUCCESS':
      return { label: 'สำเร็จ (SUCCESS)', tone: 'success' };
    case 'FAILED':
      return { label: 'ล้มเหลว (FAILED)', tone: 'danger' };
    case 'RUNNING':
      return { label: 'กำลังทำงาน (RUNNING)', tone: 'brand' };
    case 'RETRYING':
      return { label: 'กำลังลองใหม่ (RETRYING)', tone: 'warning' };
    case 'CANCELLATION_PENDING':
      return { label: 'กำลังรอการยุติ (CANCELLATION_PENDING)', tone: 'warning' };
    case 'TERMINATION_UNCONFIRMED':
      return { label: 'ยืนยันการยุติไม่ได้ (LOCK HELD)', tone: 'danger' };
    case 'QUEUED':
      return { label: 'รอคิว (QUEUED)', tone: 'info' };
    case 'WAITING_APPROVAL':
      return { label: 'รอ HR อนุมัติ', tone: 'warning' };
    case 'CANCELLED':
      return { label: 'ยกเลิกแล้ว (CANCELLED)', tone: 'neutral' };
    case 'SKIPPED':
      return { label: 'ข้ามการทำงาน (SKIPPED)', tone: 'neutral' };
    default:
      return { label: status, tone: 'neutral' };
  }
}

interface ServerWorkflowStageSnapshot {
  stageId: string;
  order: number;
  labelEn: string;
  labelThai: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'SKIPPED' | 'NOT_APPLICABLE';
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  itemCount: number | null;
  summary: string | null;
  errorCode: string | null;
}

interface AutomationRule {
  ruleKey: string;
  labelThai: string;
  descriptionThai: string;
  safetyClass: 'READ_ONLY_AUTOMATION' | 'CONTROLLED_AUTOMATION';
  lockGroup: string;
  isCoreRule?: boolean;
  category?: 'DATA_PIPELINE' | 'MONITORING' | 'HR_OPERATIONS' | 'MAINTENANCE';
  recommendedScheduleThai?: string;
  dependsOnRuleKey?: string | null;
  triggerOnParentSuccess?: boolean;
  notifyOnFailure?: boolean;
  enabled: boolean;
  intervalMinutes: number;
  maxRetries: number;
  timeoutMs: number;
  allowedRolesToRun: Array<'ADMIN' | 'RESPONSIBLE_STAFF'>;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastStatus: AutomationJobVisualStatus | null;
  nextRunAt: string | null;
  updatedBy: string;
  updatedAt: string | null;
}

interface AutomationControlState {
  schedulerPaused: boolean;
  pausedBy: string | null;
  pausedAt: string | null;
  pauseReason: string | null;
  emergencyStopActive: boolean;
  emergencyStoppedBy: string | null;
  emergencyStoppedAt: string | null;
  emergencyStopReason: string | null;
  schedulerHeartbeatAt: string | null;
  maxConcurrency: number;
}

interface AutomationJobLog {
  timestamp: string;
  level: 'INFO' | 'WARN' | 'ERROR';
  message: string;
}

interface AutomationJob {
  jobId: string;
  ruleKey: string;
  labelThai: string;
  safetyClass: string;
  lockGroup: string;
  status: AutomationJobVisualStatus;
  triggerMode: 'MANUAL' | 'SCHEDULED' | 'RETRY';
  actorUsername: string;
  actorRole: string;
  currentStep: string;
  progressCurrent: number | null;
  progressTotal: number | null;
  progressPercent: number | null;
  attemptCount: number;
  maxRetries: number;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  resultSummary: Record<string, unknown> | null;
  validatedPayload?: Record<string, unknown> | null;
  parentJobId?: string | null;
  originalJobId?: string | null;
  retriedFromJobId?: string | null;
  retryChainDepth?: number;
  uncertainWrite?: boolean;
  terminationAcknowledgedBy?: string | null;
  terminationAcknowledgedAt?: string | null;
  stages?: ServerWorkflowStageSnapshot[];
  lastEventSequence?: number;
  logs: AutomationJobLog[];
}

interface AutomationSummary {
  runningCount: number;
  queuedCount: number;
  failedCount: number;
  successCount: number;
  waitingApprovalCount: number;
  terminationUnconfirmedCount?: number;
  enabledRulesCount: number;
  totalRulesCount: number;
  enabledTaskRegistryCount?: number;
  totalTaskRegistryCount?: number;
  successRatePercent?: number | null;
  lastSuccessfulRunAt?: string | null;
  nextScheduledRunAt?: string | null;
  automationCoveragePercent?: number;
  humanActionRequiredCount?: number;
  latestEventSequence?: number;
  controlState?: AutomationControlState;
  persistenceHealth?: {
    healthy: boolean;
    stateFilePath: string;
    storageMode: string;
    lastLoadStatus: string;
    lastPersistError: string | null;
    quarantinedFilePath: string | null;
    unconfirmedLockCount: number;
  };
  activeLocks: Array<{
    lockGroup: string;
    jobId: string;
    ownerSource?: string;
    terminationUnconfirmed?: boolean;
    underlyingSettled?: boolean;
    blockedReason?: string | null;
  }>;
  humanApprovalOnlyActions: string[];
  recentJobs: AutomationJob[];
}

const CANONICAL_EMPTY_STAGES: ServerWorkflowStageSnapshot[] = [
  { stageId: 'preflight', order: 1, labelEn: 'Preflight', labelThai: 'ตรวจความพร้อม', status: 'PENDING', startedAt: null, finishedAt: null, durationMs: null, itemCount: null, summary: null, errorCode: null },
  { stageId: 'acquisition', order: 2, labelEn: 'Data Acquisition', labelThai: 'รับเข้าข้อมูล', status: 'PENDING', startedAt: null, finishedAt: null, durationMs: null, itemCount: null, summary: null, errorCode: null },
  { stageId: 'deduplication', order: 3, labelEn: 'Deduplication', labelThai: 'คัดกรองข้อมูลซ้ำ', status: 'PENDING', startedAt: null, finishedAt: null, durationMs: null, itemCount: null, summary: null, errorCode: null },
  { stageId: 'matching', order: 4, labelEn: 'Matching', labelThai: 'จับคู่บุคลากรและเวร', status: 'PENDING', startedAt: null, finishedAt: null, durationMs: null, itemCount: null, summary: null, errorCode: null },
  { stageId: 'calculation', order: 5, labelEn: 'Calculation', labelThai: 'ประมวลผลและวิเคราะห์', status: 'PENDING', startedAt: null, finishedAt: null, durationMs: null, itemCount: null, summary: null, errorCode: null },
  { stageId: 'completion', order: 6, labelEn: 'Completion', labelThai: 'สรุปและบันทึก Audit', status: 'PENDING', startedAt: null, finishedAt: null, durationMs: null, itemCount: null, summary: null, errorCode: null },
];

const HUMAN_APPROVAL_LABELS: Record<string, { title: string; reason: string }> = {
  HR_ATTENDANCE_APPROVAL: {
    title: 'การอนุมัติรับรองเวลาปฏิบัติงาน (HR Approval)',
    reason: 'ต้องตรวจสอบโดยเจ้าหน้าที่ HR หรือผู้รับผิดชอบก่อนรับรองผล',
  },
  HISTORICAL_ATTENDANCE_CORRECTION: {
    title: 'การแก้ไขผลเวลาปฏิบัติงานย้อนหลัง',
    reason: 'กระทบประวัติการทำงานและรายงาน ต้องมีเหตุผลและการยืนยันจากบุคคล',
  },
  HOLIDAY_APPROVAL_APPLY: {
    title: 'การอนุมัตินำเข้าและประกาศใช้วันหยุดโรงพยาบาล',
    reason: 'ต้องตรวจสอบพรีวิวผลต่าง (Diff Preview) และกดอนุมัติด้วยตนเองเสมอ',
  },
  SCANNER_CLOCK_ADJUSTMENT: {
    title: 'การตั้งเวลานาฬิกาเครื่องสแกนนิ้ว',
    reason: 'กระทบ Timestamp ของบันทึกสแกนจริง ต้องตรวจสอบและยืนยันทีละเครื่อง',
  },
  PERIOD_CLOSE_REOPEN: {
    title: 'การปิดรอบบัญชีเวลาหรือเปิดงวดย้อนหลัง (Period Lock)',
    reason: 'ล็อกข้อมูลทั้งเดือนและมีผลต่อการส่งออก HOSOffice',
  },
  HOSOFFICE_LIVE_PUSH: {
    title: 'การส่งข้อมูลเวลาปฏิบัติงานจริงกลับ HOSOffice',
    reason: 'ระบบปิดโหมด Live Push ไว้เพื่อความปลอดภัยของฐานข้อมูลโรงพยาบาล',
  },
  PRODUCTION_SYSTEM_UPDATE: {
    title: 'การอัปเดตเวอร์ชันระบบ Production',
    reason: 'ต้องอนุมัติรุ่นที่ตรวจสอบแล้วและสั่งดำเนินการตามขั้นตอนที่ควบคุม',
  },
  PRODUCTION_ROLLBACK: {
    title: 'การย้อนเวอร์ชันระบบ (Rollback)',
    reason: 'ต้องยืนยัน Snapshot เป้าหมายและรหัสผ่านผู้ดูแลระบบ',
  },
  DATABASE_MIGRATION_OR_RESTORE: {
    title: 'การรัน Database Migration หรือ Restore ฐานข้อมูล MySQL',
    reason: 'ห้ามรันอัตโนมัติจากหน้าเว็บเพื่อป้องกันข้อมูลสูญหาย',
  },
};

function mapServerStageToRealStatus(
  status: ServerWorkflowStageSnapshot['status'] | undefined,
  hasJob: boolean
): RealStageStatus {
  if (!hasJob) return 'PENDING';
  switch (status) {
    case 'COMPLETED':
      return 'COMPLETED';
    case 'RUNNING':
      return 'RUNNING';
    case 'FAILED':
      return 'FAILED';
    case 'SKIPPED':
      return 'SKIPPED';
    case 'NOT_APPLICABLE':
      return 'NOT_APPLICABLE';
    case 'PENDING':
      return 'PENDING';
    default:
      return 'UNKNOWN';
  }
}

export function AutomationCenterView({
  user,
  onNavigate,
  embedded = false,
}: {
  user: AuthUser;
  onNavigate: (view: NavViewKey) => void;
  embedded?: boolean;
}) {
  const { showSuccess, showError } = useToast();
  const isAdmin = user.role === 'ADMIN';

  const [tab, setTab] = useState<'jobs' | 'rules' | 'guardrails'>('jobs');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [summary, setSummary] = useState<AutomationSummary | null>(null);
  const [rules, setRules] = useState<AutomationRule[]>([]);
  const [taskRegistry, setTaskRegistry] = useState<AutomationRule[]>([]);
  const [jobs, setJobs] = useState<AutomationJob[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [runningRuleKey, setRunningRuleKey] = useState<string | null>(null);
  const [selectedJob, setSelectedJob] = useState<AutomationJob | null>(null);
  const [selectedStage, setSelectedStage] = useState<ServerWorkflowStageSnapshot | null>(null);
  const [pendingRunRule, setPendingRunRule] = useState<AutomationRule | null>(null);
  const [pendingCancelJobId, setPendingCancelJobId] = useState<string | null>(null);
  const [pendingEmergencyStop, setPendingEmergencyStop] = useState(false);
  const [controlBusy, setControlBusy] = useState(false);
  const [savingRuleKey, setSavingRuleKey] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setErrorMsg(null);
    try {
      const [rulesRes, jobsRes] = await Promise.all([
        apiRequest<{
          rules: AutomationRule[];
          taskRegistry?: AutomationRule[];
          summary: AutomationSummary;
        }>('/automation/rules'),
        apiRequest<{ items: AutomationJob[]; summary: AutomationSummary }>(
          `/automation/jobs${statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : ''}`
        ),
      ]);
      setRules(rulesRes.rules || []);
      setTaskRegistry(
        Array.isArray(rulesRes.taskRegistry) && rulesRes.taskRegistry.length > 0
          ? rulesRes.taskRegistry
          : rulesRes.rules || []
      );
      setJobs(jobsRes.items || []);
      setSummary(jobsRes.summary || rulesRes.summary || null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'ไม่สามารถโหลดข้อมูลศูนย์ระบบอัตโนมัติได้');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Debounced refresh triggered by authentic SSE workflow events
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleRefreshOnEvent = useCallback(() => {
    if (refreshTimerRef.current) return;
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      void loadData();
    }, 350);
  }, [loadData]);

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    };
  }, []);

  const stream = useAutomationEventStream({
    enabled: true,
    maxEvents: 60,
    onEvent: scheduleRefreshOnEvent,
  });

  const controlState = summary?.controlState;
  const allManagedTasks = taskRegistry.length > 0 ? taskRegistry : rules;

  const filteredTasks = useMemo(() => {
    if (categoryFilter === 'ALL') return allManagedTasks;
    return allManagedTasks.filter((t) => t.category === categoryFilter);
  }, [allManagedTasks, categoryFilter]);

  // Focus job for the real-time 6-stage pipeline
  const focusJob = useMemo(() => {
    return (
      jobs.find((j) => j.status === 'RUNNING' || j.status === 'RETRYING' || j.status === 'QUEUED') ||
      jobs[0] ||
      null
    );
  }, [jobs]);

  const pipelineStages: ServerWorkflowStageSnapshot[] = useMemo(() => {
    if (!focusJob) return CANONICAL_EMPTY_STAGES;
    if (Array.isArray(focusJob.stages) && focusJob.stages.length > 0) {
      return focusJob.stages;
    }
    // Honest fallback for legacy persisted jobs lacking stage events (NEVER inferred from progressPercent!)
    return CANONICAL_EMPTY_STAGES.map((s) => ({
      ...s,
      status: 'PENDING',
      summary: 'ไม่มีข้อมูล Stage Event สำหรับงานรุ่นก่อนหน้า (Unknown)',
    }));
  }, [focusJob]);

  async function executeRuleNow(rule: AutomationRule) {
    setRunningRuleKey(rule.ruleKey);
    try {
      const payload = rule.ruleKey === 'ATTENDANCE_PROCESS' ? { confirmed: true } : undefined;
      const res = await apiRequest<{ status: string; job: AutomationJob; deduplicated?: boolean }>(
        '/automation/jobs/run',
        {
          method: 'POST',
          body: JSON.stringify({
            ruleKey: rule.ruleKey,
            ...(payload ? { payload } : {}),
          }),
        }
      );
      const msg =
        res.job.status === 'SUCCESS'
          ? `ดำเนินการ "${rule.labelThai}" สำเร็จแล้ว`
          : res.job.status === 'SKIPPED'
            ? `ข้ามการทำงาน "${rule.labelThai}" (${res.job.currentStep})`
            : res.job.status === 'TERMINATION_UNCONFIRMED'
              ? `ไม่สามารถยืนยันการยุติงาน "${rule.labelThai}" — คงสิทธิ์ล็อกไว้เพื่อความปลอดภัย`
              : `สถานะงาน "${rule.labelThai}": ${res.job.status}`;
      if (res.job.status === 'FAILED' || res.job.status === 'TERMINATION_UNCONFIRMED') {
        showError('งานอัตโนมัติไม่สำเร็จ', msg);
      } else {
        showSuccess(msg);
      }
      setPendingRunRule(null);
      await loadData();
      setSelectedJob(res.job);
    } catch (err) {
      showError('ไม่สามารถเริ่มงานอัตโนมัติได้', err instanceof Error ? err.message : undefined);
    } finally {
      setRunningRuleKey(null);
    }
  }

  async function handleRetryJob(jobId: string) {
    try {
      const res = await apiRequest<{ job: AutomationJob }>(`/automation/jobs/${jobId}/retry`, {
        method: 'POST',
      });
      if (res.job.status === 'FAILED' || res.job.status === 'TERMINATION_UNCONFIRMED') {
        showError('สั่งรันงานซ้ำไม่สำเร็จ', `สถานะ: ${res.job.status}`);
      } else {
        showSuccess(`สั่งรันงานซ้ำด้วยพารามิเตอร์เดิมเรียบร้อย (${res.job.status})`);
      }
      await loadData();
      setSelectedJob(res.job);
    } catch (err) {
      showError('ไม่สามารถสั่งรันซ้ำได้', err instanceof Error ? err.message : undefined);
    }
  }

  async function handleCancelJob(jobId: string) {
    try {
      const res = await apiRequest<{ status: string; job: AutomationJob }>(
        `/automation/jobs/${jobId}/cancel`,
        { method: 'POST' }
      );
      if (res.job?.status === 'TERMINATION_UNCONFIRMED') {
        showError(
          'ไม่สามารถยืนยันการยุติงานได้',
          'ระบบคงสิทธิ์ล็อกไว้แบบ Fail-Closed กรุณาตรวจสอบและกดยืนยันการยุติงานเมื่อกระบวนการสิ้นสุด'
        );
      } else {
        showSuccess(`ส่งคำสั่งยกเลิกงานแล้ว (${res.job?.status || 'CANCELLED'})`);
      }
      setPendingCancelJobId(null);
      await loadData();
      if (res.job) setSelectedJob(res.job);
    } catch (err) {
      showError('ไม่สามารถยกเลิกงานได้', err instanceof Error ? err.message : undefined);
    }
  }

  async function handleAcknowledgeTermination(jobId: string) {
    if (!isAdmin) return;
    try {
      const res = await apiRequest<{ job: AutomationJob; lockReleased: boolean }>(
        `/automation/jobs/${jobId}/acknowledge-termination`,
        { method: 'POST' }
      );
      showSuccess(
        'ยืนยันการยุติงานและปลดล็อกเรียบร้อยแล้ว',
        res.lockReleased ? 'ปลดล็อกกลุ่มงานสำเร็จ' : 'บันทึกการตรวจสอบแล้ว'
      );
      await loadData();
      if (res.job) setSelectedJob(res.job);
    } catch (err) {
      showError('ยังไม่สามารถปลดล็อกได้', err instanceof Error ? err.message : undefined);
    }
  }

  async function handlePauseOrResume() {
    if (!isAdmin) return;
    setControlBusy(true);
    try {
      if (controlState?.schedulerPaused || controlState?.emergencyStopActive) {
        await apiRequest('/automation/control/resume', {
          method: 'POST',
          body: JSON.stringify({ clearEmergencyStop: true }),
        });
        showSuccess('เปิดใช้งาน Automation Scheduler ต่อเรียบร้อยแล้ว');
      } else {
        await apiRequest('/automation/control/pause', {
          method: 'POST',
          body: JSON.stringify({ reason: 'หยุดชั่วคราวจากศูนย์ควบคุมปฏิบัติการ' }),
        });
        showSuccess('หยุด Automation Scheduler ชั่วคราวแล้ว (Paused)');
      }
      await loadData();
    } catch (err) {
      showError('ไม่สามารถเปลี่ยนสถานะ Scheduler ได้', err instanceof Error ? err.message : undefined);
    } finally {
      setControlBusy(false);
    }
  }

  async function handleEmergencyStopConfirm() {
    if (!isAdmin) return;
    setControlBusy(true);
    try {
      const res = await apiRequest<{ inFlightJobsCount?: number }>(
        '/automation/control/emergency-stop',
        {
          method: 'POST',
          body: JSON.stringify({
            reason: 'Emergency Stop จากศูนย์ควบคุม — ระงับการสั่งงานใหม่ทั้งหมดอย่างปลอดภัย',
          }),
        }
      );
      setPendingEmergencyStop(false);
      showSuccess(
        'เปิดโหมด Emergency Stop แล้ว',
        `ระงับงานใหม่ทั้งหมดแล้ว (งานกำลังเขียน DB ${res.inFlightJobsCount ?? 0} งานจะจบอย่างปลอดภัย)`
      );
      await loadData();
    } catch (err) {
      showError('ไม่สามารถเปิดโหมด Emergency Stop ได้', err instanceof Error ? err.message : undefined);
    } finally {
      setControlBusy(false);
    }
  }

  async function handleUpdateRule(
    rule: AutomationRule,
    patch: Partial<{
      enabled: boolean;
      intervalMinutes: number;
      maxRetries: number;
      timeoutMs: number;
      triggerOnParentSuccess: boolean;
    }>
  ) {
    if (!isAdmin) return;
    setSavingRuleKey(rule.ruleKey);
    try {
      await apiRequest(`/automation/rules/${rule.ruleKey}`, {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      showSuccess(`บันทึกการตั้งค่า "${rule.labelThai}" เรียบร้อยแล้ว`);
      await loadData();
    } catch (err) {
      showError('ไม่สามารถอัปเดตกฎอัตโนมัติได้', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingRuleKey(null);
    }
  }

  const streamStateLabel =
    stream.connectionMode === 'SSE_LIVE'
      ? 'Live Event Stream (SSE)'
      : stream.connectionMode === 'POLLING_FALLBACK'
        ? 'Polling Fallback (15s)'
        : stream.connectionMode === 'STALE'
          ? 'สัญญาณล่าช้า (Stale)'
          : stream.connectionMode === 'RECONNECTING'
            ? 'กำลังเชื่อมต่อใหม่...'
            : 'กำลังเชื่อมต่อ...';

  const streamIndicatorState: LiveIndicatorState =
    stream.connectionMode === 'SSE_LIVE'
      ? 'live'
      : stream.connectionMode === 'POLLING_FALLBACK'
        ? 'polling'
        : stream.connectionMode === 'RECONNECTING'
          ? 'reconnecting'
          : stream.connectionMode === 'STALE'
            ? 'stale'
            : 'idle';

  return (
    <div className="space-y-5 iw-fade-in">
      {!embedded && (
        <PageHeader
          category="ศูนย์ควบคุมปฏิบัติการอัตโนมัติ"
          title="Intelligent Operations Command Center"
          subtitle="ควบคุมและติดตามการทำงานระบบอัตโนมัติแบบ Event-Driven Real-Time ภายใต้ขอบเขตความปลอดภัย SAM-DEV V1.4"
          meta={
            <LiveStatusIndicator
              state={streamIndicatorState}
              label={streamStateLabel}
              detail={stream.lastHeartbeatAt ? `Seq #${stream.lastSequence}` : undefined}
              testId="automation-live-stream-indicator"
            />
          }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {isAdmin && (
              <>
                <button
                  type="button"
                  disabled={controlBusy}
                  onClick={() => void handlePauseOrResume()}
                  data-testid="automation-pause-resume-btn"
                  className={`h-9 px-3 rounded-lg text-[13px] font-semibold border inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 ${
                    controlState?.schedulerPaused || controlState?.emergencyStopActive
                      ? 'bg-[var(--iw-success)] text-white border-transparent hover:opacity-90'
                      : 'bg-[var(--his-surface)] border-[var(--his-border)] text-[var(--his-text)] hover:border-[var(--his-warning)]'
                  }`}
                >
                  {controlState?.schedulerPaused || controlState?.emergencyStopActive ? (
                    <>
                      <Play className="w-3.5 h-3.5" />
                      <span>Resume Scheduler</span>
                    </>
                  ) : (
                    <>
                      <Pause className="w-3.5 h-3.5" />
                      <span>Pause Scheduler</span>
                    </>
                  )}
                </button>
                {!controlState?.emergencyStopActive && (
                  <button
                    type="button"
                    disabled={controlBusy}
                    onClick={() => setPendingEmergencyStop(true)}
                    data-testid="automation-emergency-stop-btn"
                    className="h-9 px-3 rounded-lg text-[13px] font-semibold bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/40 text-[var(--iw-danger)] hover:bg-[var(--iw-danger)] hover:text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <OctagonAlert className="w-4 h-4" />
                    <span>Emergency Stop</span>
                  </button>
                )}
              </>
            )}
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              className="h-9 px-3 rounded-lg text-[13px] font-semibold bg-[var(--his-primary)] text-white hover:bg-[var(--his-primary-hover)] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              <span>รีเฟรช</span>
            </button>
          </div>
        }
        />
      )}

      {errorMsg && <ErrorState message={errorMsg} onRetry={() => void loadData()} />}

      {/* Emergency Stop / Paused Safety Banner */}
      {controlState?.emergencyStopActive && (
        <div
          role="alert"
          data-testid="automation-emergency-stop-banner"
          className="p-4 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/45 text-[var(--iw-danger)] flex flex-wrap items-center justify-between gap-3"
        >
          <div className="space-y-0.5">
            <div className="font-bold text-[14px] flex items-center gap-2">
              <OctagonAlert className="w-4.5 h-4.5 shrink-0" />
              <span>โหมด Emergency Stop กำลังทำงาน — ระงับการสั่งงานใหม่ทั้งหมดแล้ว</span>
            </div>
            <p className="text-[12.5px] opacity-90">
              {controlState.emergencyStopReason || 'สั่งหยุดโดยผู้ดูแลระบบ'} · โดย{' '}
              {controlState.emergencyStoppedBy || 'ADMIN'} เมื่อ {controlState.emergencyStoppedAt || '-'}
            </p>
          </div>
          {isAdmin && (
            <button
              type="button"
              onClick={() => void handlePauseOrResume()}
              disabled={controlBusy}
              className="h-9 px-4 rounded-lg text-[13px] font-semibold bg-[var(--iw-danger)] text-white hover:opacity-90 cursor-pointer"
            >
              ปลด Emergency Stop และเปิดทำงานต่อ
            </button>
          )}
        </div>
      )}

      {!controlState?.emergencyStopActive && controlState?.schedulerPaused && (
        <div
          role="status"
          className="p-3.5 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/40 text-[var(--iw-warning)] flex flex-wrap items-center justify-between gap-3 text-[13px]"
        >
          <div className="font-semibold flex items-center gap-2">
            <Pause className="w-4 h-4 shrink-0" />
            <span>
              Scheduler ถูกหยุดชั่วคราว (Paused) โดย {controlState.pausedBy || 'ADMIN'} · งานตามรอบเวลาจะไม่เริ่มจนกว่าจะกด Resume
            </span>
          </div>
          {isAdmin && (
            <button
              type="button"
              onClick={() => void handlePauseOrResume()}
              className="h-8 px-3 rounded-lg text-[12px] font-semibold bg-[var(--iw-warning)] text-white cursor-pointer"
            >
              Resume
            </button>
          )}
        </div>
      )}

      {summary?.persistenceHealth && !summary.persistenceHealth.healthy && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-[var(--his-danger-soft)] border border-[var(--his-danger)]/35 text-[var(--his-danger)] text-[13px] space-y-1"
        >
          <div className="font-bold flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              เตือนภัยระบบจัดเก็บสถานะ Automation ({summary.persistenceHealth.lastLoadStatus}) — ระงับงานอัตโนมัติและงาน Controlled แบบ Fail-Closed
            </span>
          </div>
          <div className="text-[12px]">
            {summary.persistenceHealth.lastPersistError || 'ไม่สามารถบันทึกสถานะลงโฟลเดอร์ภายนอกได้'}
          </div>
        </div>
      )}

      {/* Row 1: 5 Core Operational KPI MetricCards */}
      <section
        aria-label="ตัวชี้วัดหลักศูนย์ระบบอัตโนมัติ"
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3.5"
      >
        <AnimatedMetricCard
          label="งานกำลังทำงาน (Active)"
          value={Number(summary?.runningCount ?? 0)}
          unit="งาน"
          subtitle={
            summary && summary.activeLocks.length > 0
              ? `Lock: ${summary.activeLocks.map((l) => l.lockGroup).join(', ')}`
              : `Concurrency Max: ${controlState?.maxConcurrency ?? 3}`
          }
          tone={(summary?.runningCount || 0) > 0 ? 'brand' : 'default'}
          icon={<Cpu className="w-4.5 h-4.5" />}
          testId="automation-kpi-running"
        />
        <AnimatedMetricCard
          label="รอคิวประมวลผล (Queued)"
          value={Number(summary?.queuedCount ?? 0)}
          unit="งาน"
          subtitle="จัดลำดับพร้อม Idempotency Guard"
          tone={(summary?.queuedCount || 0) > 0 ? 'info' : 'default'}
          icon={<Clock className="w-4.5 h-4.5" />}
          testId="automation-kpi-queued"
        />
        <AnimatedMetricCard
          label="กฎที่เปิดใช้งาน"
          value={`${summary?.enabledTaskRegistryCount ?? summary?.enabledRulesCount ?? 0} / ${summary?.totalTaskRegistryCount ?? 12}`}
          unit="งาน"
          subtitle={`กฎหลัก ${summary?.enabledRulesCount ?? 0}/${summary?.totalRulesCount ?? 6} · Default OFF`}
          tone="info"
          icon={<Sliders className="w-4.5 h-4.5" />}
          testId="automation-kpi-rules"
        />
        <AnimatedMetricCard
          label="งานสำเร็จ (Completed)"
          value={Number(summary?.successCount ?? 0)}
          unit="งาน"
          subtitle="บันทึกผลและ Audit Log ครบถ้วน"
          tone="success"
          icon={<CheckCircle2 className="w-4.5 h-4.5" />}
          testId="automation-kpi-success"
        />
        <AnimatedMetricCard
          label="ล้มเหลว (Failed)"
          value={Number(summary?.failedCount ?? 0)}
          unit="งาน"
          subtitle={
            (summary?.failedCount || 0) > 0
              ? `ล้มเหลว ${summary?.failedCount} งาน — กดตรวจสอบหรือรันซ้ำ`
              : 'ไม่พบงานล้มเหลว'
          }
          tone={(summary?.failedCount || 0) > 0 ? 'danger' : 'default'}
          icon={<AlertTriangle className="w-4.5 h-4.5" />}
          testId="automation-kpi-failed"
        />
      </section>

      {/* Row 2: 5 Extended Intelligence Metrics (Completing all 10 Required Metrics) */}
      <section
        aria-label="ตัวชี้วัดเชิงลึกและประสิทธิภาพระบบอัตโนมัติ"
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3.5"
      >
        <AnimatedMetricCard
          label="อัตราความสำเร็จ (Success Rate)"
          value={summary?.successRatePercent !== null && summary?.successRatePercent !== undefined ? summary.successRatePercent : '—'}
          unit={summary?.successRatePercent !== null && summary?.successRatePercent !== undefined ? '%' : ''}
          subtitle={
            summary?.successRatePercent !== null && summary?.successRatePercent !== undefined
              ? 'คำนวณจากงานที่เสร็จสิ้นจริงทั้งหมด'
              : 'ยังไม่มีประวัติงานเสร็จสิ้น'
          }
          tone={
            summary?.successRatePercent !== null && summary?.successRatePercent !== undefined
              ? summary.successRatePercent >= 90
                ? 'success'
                : 'warning'
              : 'default'
          }
          icon={<Percent className="w-4 h-4" />}
          testId="automation-kpi-success-rate"
        />
        <AnimatedMetricCard
          label="ความครอบคลุมอัตโนมัติ"
          value={Number(summary?.automationCoveragePercent ?? 0)}
          unit="%"
          subtitle={`เปิดใช้ ${summary?.enabledTaskRegistryCount ?? 0} จาก ${summary?.totalTaskRegistryCount ?? 12} งานอนุญาต`}
          tone="brand"
          icon={<Layers className="w-4 h-4" />}
          testId="automation-kpi-coverage"
        />
        <AnimatedMetricCard
          label="รอการตัดสินใจบุคคล"
          value={Number(summary?.humanActionRequiredCount ?? 0)}
          unit="รายการ"
          subtitle="รออนุมัติ HR / ค้างยืนยันยุติงาน"
          tone={(summary?.humanActionRequiredCount || 0) > 0 ? 'warning' : 'success'}
          icon={<UserCheck className="w-4 h-4" />}
          testId="automation-kpi-human-required"
        />
        <AnimatedMetricCard
          label="รันสำเร็จล่าสุด"
          value={summary?.lastSuccessfulRunAt ? summary.lastSuccessfulRunAt.slice(11, 19) : 'ยังไม่เคยรัน'}
          subtitle={summary?.lastSuccessfulRunAt ? summary.lastSuccessfulRunAt.slice(0, 10) : 'รอการรันงานแรก'}
          tone="default"
          icon={<Activity className="w-4 h-4" />}
          testId="automation-kpi-last-success"
        />
        <AnimatedMetricCard
          label="รอบถัดไปตามตาราง"
          value={
            controlState?.emergencyStopActive
              ? 'Emergency Stop'
              : controlState?.schedulerPaused
                ? 'Paused'
                : summary?.nextScheduledRunAt
                  ? summary.nextScheduledRunAt.slice(11, 16)
                  : 'ปิดตั้งเวลา'
          }
          subtitle={
            controlState?.schedulerHeartbeatAt
              ? `Heartbeat: ${controlState.schedulerHeartbeatAt.slice(11, 19)}`
              : 'Scheduler Standby'
          }
          tone={controlState?.emergencyStopActive ? 'danger' : 'info'}
          icon={<CalendarClock className="w-4 h-4" />}
          testId="automation-kpi-next-run"
        />
      </section>

      {/* Real-Time Server-Driven 6-Stage Interactive Pipeline (ZERO progressPercent inference!) */}
      <section
        className="iw-glow-card iw-surface-layered p-5 space-y-4"
        data-testid="automation-workflow-monitor"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[15.5px] font-bold text-[var(--iw-text)]">
                Real-Time Workflow Pipeline (6 Canonical Stages)
              </h2>
              <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-[var(--iw-surface-2)] text-[var(--iw-text-muted)] border border-[var(--iw-border)]">
                Event-Driven
              </span>
            </div>
            <p className="text-[12.5px] text-[var(--iw-text-muted)] mt-0.5">
              {focusJob
                ? `งานโฟกัส: ${focusJob.labelThai} (${focusJob.jobId}) · คลิกแต่ละขั้นตอนเพื่อดูระยะเวลา จำนวนรายการ และบันทึก Event จริง`
                : 'ระบบพร้อมทำงาน (Idle) — สถานะแต่ละขั้นตอนอัปเดตตรงจาก Server Events เมื่อมีการรันงาน'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {focusJob ? (
              <StatusBadge
                tone={getJobStatusMeta(focusJob.status).tone}
                label={getJobStatusMeta(focusJob.status).label}
                compact
              />
            ) : (
              <StatusBadge tone="neutral" label="พร้อมทำงาน (IDLE)" compact />
            )}
          </div>
        </div>

        <div
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-stretch"
          data-testid="automation-6stage-pipeline"
        >
          {pipelineStages.map((stage, idx) => {
            const hasRealStages = Boolean(focusJob && Array.isArray(focusJob.stages) && focusJob.stages.length > 0);
            const realStatus: RealStageStatus = !focusJob
              ? 'PENDING'
              : hasRealStages
                ? mapServerStageToRealStatus(stage.status, true)
                : 'UNKNOWN';

            return (
              <div key={stage.stageId} className="flex items-center gap-1.5 min-w-0">
                <div className="flex-1 min-w-0 h-full">
                  <WorkflowStage
                    stage={{
                      stageId: stage.stageId,
                      stepNumber: idx + 1,
                      label: `${stage.labelEn} · ${stage.labelThai}`,
                      status: realStatus,
                      startedAt: stage.startedAt,
                      finishedAt: stage.finishedAt,
                      durationMs: stage.durationMs,
                      itemCount: stage.itemCount,
                      summary: stage.summary,
                      errorCode: stage.errorCode,
                    }}
                    selected={selectedStage?.stageId === stage.stageId}
                    onSelect={() => setSelectedStage(stage)}
                  />
                </div>
                {idx < pipelineStages.length - 1 && (
                  <div className="hidden lg:block shrink-0">
                    <AnimatedConnector
                      active={realStatus === 'RUNNING'}
                      completed={realStatus === 'COMPLETED'}
                      failed={realStatus === 'FAILED'}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {focusJob && (focusJob.status === 'RUNNING' || focusJob.status === 'RETRYING' || focusJob.status === 'QUEUED') && (
          <div className="pt-2 border-t border-[var(--iw-border)]">
            <JobProgress
              percent={
                typeof focusJob.progressPercent === 'number' && Number.isFinite(focusJob.progressPercent)
                  ? focusJob.progressPercent
                  : null
              }
              indeterminate={
                !(typeof focusJob.progressPercent === 'number' && Number.isFinite(focusJob.progressPercent))
              }
              label={focusJob.currentStep || 'กำลังประมวลผลงานอัตโนมัติ...'}
              detail={
                typeof focusJob.progressPercent === 'number'
                  ? `${focusJob.progressPercent}%`
                  : 'Indeterminate (Real-Time Stage Events)'
              }
              tone="brand"
            />
          </div>
        )}
      </section>

      {/* Live Real-Time Event Feed (ExpandablePanel) */}
      <ExpandablePanel
        title="Live Workflow Event Feed (Real-Time SSE Stream)"
        subtitle={`เหตุการณ์ลำดับล่าสุด Seq #${stream.lastSequence} · แสดงเฉพาะเหตุการณ์ที่ออกโดยเซิร์ฟเวอร์จริง`}
        badge={
          <span className="inline-flex items-center gap-1 text-[11px] font-mono text-[var(--iw-primary)]">
            <Radio className="w-3.5 h-3.5" />
            {stream.events.length} events
          </span>
        }
        defaultOpen={false}
        testId="automation-live-event-feed"
      >
        <ActivityTimeline
          items={[...stream.events]
            .reverse()
            .slice(0, 15)
            .map((evt) => ({
              id: evt.eventId,
              timestamp: evt.timestamp,
              title: `#${evt.sequence} · ${evt.eventType} (${evt.ruleKey})`,
              description: [evt.stageLabel, evt.summary, evt.errorCode ? `Code: ${evt.errorCode}` : null]
                .filter(Boolean)
                .join(' — '),
              tone:
                evt.eventType.includes('FAILED') || evt.eventType === 'JOB_BLOCKED'
                  ? 'danger'
                  : evt.eventType.includes('COMPLETED')
                    ? 'success'
                    : evt.eventType.includes('RETRY') || evt.eventType.includes('SKIPPED')
                      ? 'warning'
                      : 'brand',
            }))}
          emptyMessage="ยังไม่มี Workflow Event ในรอบเซสชันนี้ — สั่งรันงานตรวจสอบด้านล่างเพื่อดู Real-Time Event Stream"
        />
      </ExpandablePanel>

      {/* Quick Manual Launch Strip for Core Approved Tasks */}
      <section className="iw-glow-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14.5px] font-bold text-[var(--his-text)]">
              สั่งทำงานทันที (Approved Automation Tasks)
            </h2>
            <p className="text-[12.5px] text-[var(--his-text-muted)]">
              งานตรวจสอบแบบ Read-Only และงานควบคุม (Controlled) ที่ผ่านการรับรองความปลอดภัยพร้อม Audit Log ครบถ้วน
            </p>
          </div>
          <span className="text-[12px] font-medium text-[var(--his-text-muted)]">
            งานควบคุม (Controlled) ต้องยืนยันก่อนเริ่มทุกครั้ง
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {rules.map((rule) => {
            const canRun =
              (isAdmin || rule.allowedRolesToRun.includes(user.role as 'ADMIN' | 'RESPONSIBLE_STAFF')) &&
              !controlState?.emergencyStopActive;
            const isBusy = runningRuleKey === rule.ruleKey;
            return (
              <div
                key={rule.ruleKey}
                className="rounded-xl border border-[var(--his-border)] bg-[var(--his-surface)] p-3.5 flex flex-col justify-between gap-3 iw-glow-card-interactive"
              >
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-[13.5px] font-bold text-[var(--his-text)] leading-snug">
                      {rule.labelThai}
                    </h3>
                    <StatusBadge
                      label={rule.safetyClass === 'READ_ONLY_AUTOMATION' ? 'READ-ONLY' : 'CONTROLLED'}
                      tone={rule.safetyClass === 'READ_ONLY_AUTOMATION' ? 'info' : 'warning'}
                      compact
                    />
                  </div>
                  <p className="text-[12px] text-[var(--his-text-muted)] leading-relaxed">
                    {rule.descriptionThai}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--his-border)]">
                  <div className="text-[11.5px] text-[var(--his-text-muted)] tabular-nums">
                    {rule.lastRunAt ? `ล่าสุด: ${rule.lastRunAt}` : 'ยังไม่เคยสั่งทำงาน'}
                  </div>
                  <button
                    type="button"
                    disabled={!canRun || isBusy}
                    onClick={() => {
                      if (rule.safetyClass === 'CONTROLLED_AUTOMATION') {
                        setPendingRunRule(rule);
                      } else {
                        void executeRuleNow(rule);
                      }
                    }}
                    className="h-8 px-3 rounded-lg text-[12.5px] font-semibold bg-[var(--his-primary-soft)] text-[var(--his-primary-deep)] hover:bg-[var(--his-primary)] hover:text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                    title={
                      controlState?.emergencyStopActive
                        ? 'ระงับชั่วคราวภายใต้โหมด Emergency Stop'
                        : !canRun
                          ? 'สงวนสิทธิ์เฉพาะผู้ดูแลระบบ (ADMIN)'
                          : `สั่งทำงาน ${rule.labelThai}`
                    }
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>{isBusy ? 'กำลังรัน...' : 'เริ่มงาน'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <TabBar
        activeKey={tab}
        onChange={(k) => setTab(k as 'jobs' | 'rules' | 'guardrails')}
        tabs={[
          { key: 'jobs', label: 'คิวงานและประวัติการทำงาน', count: jobs.length, icon: <Clock className="w-4 h-4" /> },
          {
            key: 'rules',
            label: 'Allowlisted Rule Builder (12 งาน)',
            count: allManagedTasks.length,
            icon: <Sliders className="w-4 h-4" />,
          },
          {
            key: 'guardrails',
            label: 'ข้อจำกัดความปลอดภัย (Human-Only)',
            count: summary?.humanApprovalOnlyActions.length ?? 9,
            icon: <ShieldAlert className="w-4 h-4" />,
          },
        ]}
      />

      {/* Tab 1: Jobs Queue & History */}
      {tab === 'jobs' && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { key: '', label: 'ทั้งหมด' },
                { key: 'RUNNING', label: 'กำลังทำงาน' },
                { key: 'SUCCESS', label: 'สำเร็จ' },
                { key: 'FAILED', label: 'ล้มเหลว' },
                { key: 'SKIPPED', label: 'ข้ามงาน' },
                { key: 'CANCELLED', label: 'ยกเลิก' },
              ].map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setStatusFilter(f.key)}
                  className={`h-8 px-3 rounded-lg text-[12.5px] font-semibold border transition-colors cursor-pointer ${
                    statusFilter === f.key
                      ? 'bg-[var(--his-primary)] text-white border-[var(--his-primary)]'
                      : 'bg-[var(--his-surface)] text-[var(--his-text-muted)] border-[var(--his-border)] hover:text-[var(--his-text)]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <span className="text-[12px] text-[var(--his-text-muted)]">
              แสดงสูงสุด 40 รายการล่าสุด (จัดเก็บสถานะลงดิสก์และกู้คืนอัตโนมัติเมื่อรีสตาร์ท)
            </span>
          </div>

          {jobs.length === 0 ? (
            <EmptyState
              icon={<Cpu className="w-8 h-8 text-[var(--iw-primary)]" />}
              title="ยังไม่มีประวัติงานอัตโนมัติตามเงื่อนไขที่เลือก"
              description="สามารถสั่งงานตรวจสอบความสมบูรณ์ข้อมูลหรือสุขภาพระบบได้จากแผงด้านบน"
            />
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {jobs.map((job) => {
                const st = getJobStatusMeta(job.status);
                return (
                  <JobStatusCard
                    key={job.jobId}
                    title={job.labelThai}
                    jobId={`${job.jobId} · ${job.actorUsername} (${job.triggerMode})${job.parentJobId ? ` · Chain` : ''} · รอบที่ ${job.attemptCount}`}
                    status={job.status}
                    statusLabel={st.label}
                    statusTone={st.tone}
                    safetyClassLabel={job.safetyClass}
                    progressPercent={job.progressPercent}
                    currentStep={job.currentStep}
                    lastRunAt={job.finishedAt || job.startedAt || job.queuedAt}
                    errorMessage={job.errorMessage}
                    actions={
                      <>
                        <button
                          type="button"
                          onClick={() => setSelectedJob(job)}
                          className="h-8 px-2.5 rounded-lg text-[12px] font-semibold border border-[var(--iw-border)] bg-[var(--iw-surface)] text-[var(--iw-text)] hover:border-[var(--iw-primary)]/50 cursor-pointer"
                        >
                          รายละเอียด
                        </button>
                        {(job.status === 'FAILED' || job.status === 'CANCELLED') && (
                          <button
                            type="button"
                            onClick={() => void handleRetryJob(job.jobId)}
                            className="h-8 px-2.5 rounded-lg text-[12px] font-semibold bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] hover:bg-[var(--iw-primary)] hover:text-white cursor-pointer"
                          >
                            รันซ้ำ
                          </button>
                        )}
                        {isAdmin &&
                          job.status === 'TERMINATION_UNCONFIRMED' &&
                          !job.terminationAcknowledgedAt && (
                            <button
                              type="button"
                              onClick={() => void handleAcknowledgeTermination(job.jobId)}
                              className="h-8 px-2.5 rounded-lg text-[12px] font-semibold border border-[var(--iw-danger)]/40 bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)] cursor-pointer"
                            >
                              ยืนยันยุติและปลดล็อก
                            </button>
                          )}
                        {isAdmin && (job.status === 'RUNNING' || job.status === 'QUEUED') && (
                          <button
                            type="button"
                            onClick={() => setPendingCancelJobId(job.jobId)}
                            className="h-8 px-2.5 rounded-lg text-[12px] font-semibold border border-[var(--iw-danger)]/30 text-[var(--iw-danger-fg)] hover:bg-[var(--iw-danger-soft)] cursor-pointer"
                          >
                            ยกเลิก
                          </button>
                        )}
                      </>
                    }
                  />
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Tab 2: Allowlisted Automation Rule Builder (All 12 Approved Tasks — Zero Arbitrary Scripts/SQL) */}
      {tab === 'rules' && (
        <section className="iw-glow-card overflow-hidden" data-testid="automation-rule-builder">
          <div className="px-4 py-3 border-b border-[var(--his-border)] flex flex-wrap items-center justify-between gap-2 bg-[var(--his-surface-2)]">
            <div>
              <div className="text-[14px] font-bold text-[var(--his-text)]">
                Allowlisted Automation Rule Builder (12 งานที่ผ่านการอนุมัติ · Default = ปิดทุกกฎ)
              </div>
              <div className="text-[12px] text-[var(--his-text-muted)]">
                กำหนดรอบเวลา การต่อสายงานเมื่อต้นทางสำเร็จ (Dependency Chaining) และนโยบาย Retry — ไม่อนุญาต Custom Script หรือ SQL
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { key: 'ALL', label: 'ทั้งหมด (12)' },
                { key: 'DATA_PIPELINE', label: 'Data Pipeline' },
                { key: 'MONITORING', label: 'Monitoring' },
                { key: 'HR_OPERATIONS', label: 'HR Operations' },
                { key: 'MAINTENANCE', label: 'Maintenance' },
              ].map((cat) => (
                <button
                  key={cat.key}
                  type="button"
                  onClick={() => setCategoryFilter(cat.key)}
                  className={`h-7 px-2.5 rounded-md text-[11.5px] font-semibold border cursor-pointer transition-colors ${
                    categoryFilter === cat.key
                      ? 'bg-[var(--iw-primary)] text-white border-[var(--iw-primary)]'
                      : 'bg-[var(--iw-surface)] text-[var(--iw-text-muted)] border-[var(--iw-border)]'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </div>
          {!isAdmin && (
            <div className="px-4 py-2 bg-[var(--iw-warning-soft)] text-[var(--iw-warning)] text-[12px] font-semibold flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5" />
              เฉพาะผู้ดูแลระบบ (ADMIN) เท่านั้นที่เปิด/ปิดกฎ ตั้งรอบเวลา หรือเปิด Dependency Chaining ได้
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[13px]">
              <thead>
                <tr className="border-b border-[var(--his-border)] text-[var(--his-text-muted)] text-[12px]">
                  <th className="py-2.5 px-4 font-semibold">งานอัตโนมัติ (Allowlisted)</th>
                  <th className="py-2.5 px-3 font-semibold">ความปลอดภัย</th>
                  <th className="py-2.5 px-3 font-semibold">รอบเวลา / Retry</th>
                  <th className="py-2.5 px-3 font-semibold">Dependency Chain</th>
                  <th className="py-2.5 px-4 font-semibold text-right">ควบคุม & รันทันที</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--his-border)]">
                {filteredTasks.map((rule) => {
                  const canRun =
                    (isAdmin || rule.allowedRolesToRun.includes(user.role as 'ADMIN' | 'RESPONSIBLE_STAFF')) &&
                    !controlState?.emergencyStopActive;
                  return (
                    <tr key={rule.ruleKey} className="hover:bg-[var(--his-surface-2)]/60">
                      <td className="py-3 px-4 max-w-[340px]">
                        <div className="font-semibold text-[var(--his-text)]">{rule.labelThai}</div>
                        <div className="text-[11.5px] text-[var(--his-text-muted)]">{rule.descriptionThai}</div>
                        {rule.recommendedScheduleThai && (
                          <div className="text-[11px] text-[var(--iw-primary)] mt-0.5">
                            รอบที่แนะนำ: {rule.recommendedScheduleThai}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="flex flex-col gap-1 items-start">
                          <StatusBadge
                            label={rule.safetyClass === 'READ_ONLY_AUTOMATION' ? 'READ-ONLY' : 'CONTROLLED'}
                            tone={rule.safetyClass === 'READ_ONLY_AUTOMATION' ? 'info' : 'warning'}
                            compact
                          />
                          <span className="font-mono text-[11px] text-[var(--his-text-muted)]">
                            Lock: {rule.lockGroup}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <select
                            value={rule.intervalMinutes}
                            disabled={!isAdmin || savingRuleKey === rule.ruleKey}
                            onChange={(e) =>
                              void handleUpdateRule(rule, { intervalMinutes: Number(e.target.value) })
                            }
                            aria-label={`รอบเวลา ${rule.labelThai}`}
                            className="h-8 px-2 rounded-lg border border-[var(--his-border)] bg-[var(--his-surface)] text-[12px] text-[var(--his-text)] tabular-nums disabled:opacity-60"
                          >
                            <option value={5}>ทุก 5 นาที</option>
                            <option value={15}>ทุก 15 นาที</option>
                            <option value={30}>ทุก 30 นาที</option>
                            <option value={60}>ทุก 60 นาที</option>
                            <option value={120}>ทุก 2 ชั่วโมง</option>
                            <option value={240}>ทุก 4 ชั่วโมง</option>
                            <option value={720}>ทุก 12 ชั่วโมง</option>
                            <option value={1440}>ทุก 24 ชั่วโมง</option>
                          </select>
                          <select
                            value={rule.maxRetries}
                            disabled={!isAdmin || savingRuleKey === rule.ruleKey}
                            onChange={(e) =>
                              void handleUpdateRule(rule, { maxRetries: Number(e.target.value) })
                            }
                            aria-label={`จำนวน Retry ${rule.labelThai}`}
                            className="h-8 px-2 rounded-lg border border-[var(--his-border)] bg-[var(--his-surface)] text-[12px] text-[var(--his-text)] tabular-nums disabled:opacity-60"
                          >
                            <option value={0}>Retry 0</option>
                            <option value={1}>Retry 1</option>
                            <option value={2}>Retry 2</option>
                            <option value={3}>Retry 3</option>
                          </select>
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {rule.dependsOnRuleKey ? (
                          <div className="space-y-1">
                            <div className="text-[11px] font-mono text-[var(--his-text-muted)] flex items-center gap-1">
                              <GitBranch className="w-3 h-3" />
                              <span>หลัง {rule.dependsOnRuleKey}</span>
                            </div>
                            <button
                              type="button"
                              disabled={!isAdmin || savingRuleKey === rule.ruleKey}
                              onClick={() =>
                                void handleUpdateRule(rule, {
                                  triggerOnParentSuccess: !rule.triggerOnParentSuccess,
                                })
                              }
                              className={`h-6 px-2 rounded text-[11px] font-semibold border cursor-pointer disabled:opacity-50 ${
                                rule.triggerOnParentSuccess
                                  ? 'bg-[var(--iw-accent-cyan-soft)] text-[var(--iw-info)] border-[var(--iw-accent-cyan)]/40'
                                  : 'bg-[var(--his-surface-2)] text-[var(--his-text-muted)] border-[var(--his-border)]'
                              }`}
                            >
                              {rule.triggerOnParentSuccess ? 'Auto-Chain: เปิด' : 'Auto-Chain: ปิด'}
                            </button>
                          </div>
                        ) : (
                          <span className="text-[11.5px] text-[var(--his-text-muted)]">อิสระ (Standalone)</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={!canRun || runningRuleKey === rule.ruleKey}
                            onClick={() => {
                              if (rule.safetyClass === 'CONTROLLED_AUTOMATION') {
                                setPendingRunRule(rule);
                              } else {
                                void executeRuleNow(rule);
                              }
                            }}
                            className="h-8 px-2.5 rounded-lg text-[12px] font-semibold bg-[var(--his-primary-soft)] text-[var(--his-primary-deep)] hover:bg-[var(--his-primary)] hover:text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
                          >
                            <Play className="w-3 h-3" />
                            <span>รัน</span>
                          </button>
                          <button
                            type="button"
                            disabled={!isAdmin || savingRuleKey === rule.ruleKey}
                            onClick={() => void handleUpdateRule(rule, { enabled: !rule.enabled })}
                            className={`h-8 px-3 rounded-lg text-[12px] font-semibold border transition-colors cursor-pointer disabled:opacity-50 ${
                              rule.enabled
                                ? 'bg-[var(--his-success-soft)] text-[var(--his-success)] border-[var(--his-success)]/30'
                                : 'bg-[var(--his-surface-2)] text-[var(--his-text-muted)] border-[var(--his-border)]'
                            }`}
                          >
                            {rule.enabled ? 'เปิดอยู่' : 'ปิดอยู่'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Tab 3: Human Approval Guardrails */}
      {tab === 'guardrails' && (
        <section className="iw-glow-card p-5 space-y-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-[var(--his-danger-soft)] text-[var(--his-danger)] flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-[15px] font-bold text-[var(--his-text)]">
                รายการที่ห้ามรันอัตโนมัติเด็ดขาด (HUMAN_APPROVAL_REQUIRED)
              </h2>
              <p className="text-[13px] text-[var(--his-text-muted)]">
                API ฝั่งเซิร์ฟเวอร์บังคับปฏิเสธด้วย HTTP 403 (`HUMAN_APPROVAL_REQUIRED`) และบันทึก Audit Log ทุกครั้งหากมีการพยายามสั่งรันรายการเหล่านี้ผ่านระบบอัตโนมัติ
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {(summary?.humanApprovalOnlyActions || Object.keys(HUMAN_APPROVAL_LABELS)).map((code) => {
              const meta = HUMAN_APPROVAL_LABELS[code] || {
                title: code,
                reason: 'ต้องได้รับการยืนยันและอนุมัติจากผู้มีสิทธิ์โดยตรง',
              };
              return (
                <div
                  key={code}
                  className="p-3.5 rounded-lg border border-[var(--his-border)] bg-[var(--his-surface-2)]/60 flex items-start gap-2.5"
                >
                  <XCircle className="w-4 h-4 text-[var(--his-danger)] shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-[13px] font-bold text-[var(--his-text)]">{meta.title}</div>
                    <div className="text-[12px] text-[var(--his-text-muted)] mt-0.5">{meta.reason}</div>
                    <div className="text-[11px] font-mono text-[var(--his-danger)] mt-1">{code}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Stage Detail MotionDrawer */}
      <MotionDrawer
        open={Boolean(selectedStage)}
        onClose={() => setSelectedStage(null)}
        title={selectedStage ? `${selectedStage.order}. ${selectedStage.labelEn} (${selectedStage.labelThai})` : ''}
        subtitle={focusJob ? `${focusJob.labelThai} · ${focusJob.jobId}` : 'ไม่มีงานโฟกัส'}
        widthClass="max-w-lg"
        testId="automation-stage-detail-drawer"
      >
        {selectedStage && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 text-[12.5px]">
              <div className="p-3 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)]">
                <div className="text-[var(--iw-text-muted)]">สถานะขั้นตอน</div>
                <div className="font-bold text-[var(--iw-text)] mt-0.5">{selectedStage.status}</div>
              </div>
              <div className="p-3 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)]">
                <div className="text-[var(--iw-text-muted)]">ระยะเวลาทำงาน</div>
                <div className="font-bold font-mono tabular-nums text-[var(--iw-text)] mt-0.5">
                  {typeof selectedStage.durationMs === 'number' ? `${selectedStage.durationMs} ms` : '—'}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)]">
                <div className="text-[var(--iw-text-muted)]">จำนวนรายการ</div>
                <div className="font-bold font-mono tabular-nums text-[var(--iw-text)] mt-0.5">
                  {typeof selectedStage.itemCount === 'number'
                    ? selectedStage.itemCount.toLocaleString('th-TH')
                    : '—'}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)]">
                <div className="text-[var(--iw-text-muted)]">Error Code</div>
                <div className="font-bold font-mono text-[var(--iw-danger)] mt-0.5">
                  {selectedStage.errorCode || '—'}
                </div>
              </div>
            </div>

            <div className="p-3.5 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1 text-[12.5px]">
              <div className="font-semibold text-[var(--iw-text)]">สรุปผลขั้นตอน</div>
              <div className="text-[var(--iw-text-muted)]">
                {selectedStage.summary || 'ยังไม่มีบันทึกเพิ่มเติมสำหรับขั้นตอนนี้'}
              </div>
              <div className="text-[11px] font-mono text-[var(--iw-text-subtle)] pt-1">
                เริ่ม: {selectedStage.startedAt || '—'} · เสร็จ: {selectedStage.finishedAt || '—'}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-[12.5px] font-bold text-[var(--iw-text)]">
                Real-Time Events ที่เกี่ยวข้องกับขั้นตอนนี้
              </div>
              <ActivityTimeline
                items={stream.events
                  .filter(
                    (e) =>
                      e.stageId === selectedStage.stageId &&
                      (!focusJob || e.jobId === focusJob.jobId)
                  )
                  .map((evt) => ({
                    id: evt.eventId,
                    timestamp: evt.timestamp,
                    title: `${evt.eventType} (${evt.status})`,
                    description: evt.summary || undefined,
                    tone: evt.eventType.includes('FAILED')
                      ? 'danger'
                      : evt.eventType.includes('COMPLETED')
                        ? 'success'
                        : 'brand',
                  }))}
                emptyMessage="ยังไม่มี Event เฉพาะสำหรับขั้นตอนนี้ในเซสชันปัจจุบัน"
              />
            </div>
          </div>
        )}
      </MotionDrawer>

      {/* Job Detail MotionDrawer */}
      <MotionDrawer
        open={Boolean(selectedJob)}
        onClose={() => setSelectedJob(null)}
        title={selectedJob?.labelThai || 'รายละเอียดงานอัตโนมัติ'}
        subtitle={selectedJob ? `${selectedJob.jobId} · ${selectedJob.safetyClass}` : undefined}
        widthClass="max-w-xl"
        testId="automation-job-detail-drawer"
      >
        {selectedJob && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 text-[12.5px]">
              <div className="p-3 rounded-lg bg-[var(--his-surface-2)]">
                <div className="text-[var(--his-text-muted)]">สถานะ</div>
                <div className="mt-1">
                  <StatusBadge
                    label={getJobStatusMeta(selectedJob.status).label}
                    tone={getJobStatusMeta(selectedJob.status).tone}
                  />
                </div>
              </div>
              <div className="p-3 rounded-lg bg-[var(--his-surface-2)]">
                <div className="text-[var(--his-text-muted)]">ผู้สั่ง / รูปแบบ</div>
                <div className="font-semibold text-[var(--his-text)] mt-1">
                  {selectedJob.actorUsername} ({selectedJob.triggerMode})
                </div>
              </div>
              <div className="p-3 rounded-lg bg-[var(--his-surface-2)]">
                <div className="text-[var(--his-text-muted)]">เริ่มทำงาน</div>
                <div className="font-mono text-[var(--his-text)] mt-1">
                  {selectedJob.startedAt || selectedJob.queuedAt}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-[var(--his-surface-2)]">
                <div className="text-[var(--his-text-muted)]">เสร็จสิ้น</div>
                <div className="font-mono text-[var(--his-text)] mt-1">
                  {selectedJob.finishedAt || '—'}
                </div>
              </div>
            </div>

            {selectedJob.errorMessage && (
              <div className="p-3 rounded-lg bg-[var(--his-danger-soft)] border border-[var(--his-danger)]/30 text-[12.5px] text-[var(--his-danger)]">
                <div className="font-bold">ข้อผิดพลาด ({selectedJob.errorCode})</div>
                <div className="mt-0.5">{selectedJob.errorMessage}</div>
              </div>
            )}

            {selectedJob.resultSummary && (
              <div className="space-y-1.5">
                <div className="text-[12.5px] font-bold text-[var(--his-text)] flex items-center gap-1.5">
                  <FileText className="w-4 h-4 text-[var(--his-primary)]" />
                  <span>สรุปผลการทำงาน (Result Summary)</span>
                </div>
                <pre className="p-3 rounded-lg bg-[var(--his-surface-2)] border border-[var(--his-border)] text-[11.5px] font-mono overflow-x-auto text-[var(--his-text)]">
                  {JSON.stringify(selectedJob.resultSummary, null, 2)}
                </pre>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="text-[12.5px] font-bold text-[var(--his-text)]">
                บันทึกขั้นตอนการทำงาน (Execution Logs)
              </div>
              <div className="space-y-1.5 max-h-60 overflow-y-auto">
                {selectedJob.logs.map((log, i) => (
                  <div
                    key={`${log.timestamp}-${i}`}
                    className="px-3 py-2 rounded-lg bg-[var(--his-surface-2)] text-[12px] font-mono flex items-start gap-2"
                  >
                    <span className="text-[var(--his-text-muted)] shrink-0">{log.timestamp}</span>
                    <span
                      className={
                        log.level === 'ERROR'
                          ? 'text-[var(--his-danger)] font-bold'
                          : log.level === 'WARN'
                            ? 'text-[var(--his-warning)] font-bold'
                            : 'text-[var(--his-primary)] font-bold'
                      }
                    >
                      [{log.level}]
                    </span>
                    <span className="text-[var(--his-text)] break-words">{log.message}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </MotionDrawer>

      {/* Confirm Controlled Job Launch */}
      <MotionDialog
        open={Boolean(pendingRunRule)}
        onClose={() => setPendingRunRule(null)}
        title="ยืนยันการเริ่มงานควบคุม (Controlled Automation)"
        maxWidthClass="max-w-lg"
        closeLabel="ยกเลิก"
        testId="automation-confirm-run-dialog"
        footer={
          <button
            type="button"
            disabled={Boolean(runningRuleKey)}
            onClick={() => {
              if (pendingRunRule) void executeRuleNow(pendingRunRule);
            }}
            className="ent-btn-primary w-full sm:w-auto"
          >
            {runningRuleKey ? 'กำลังเริ่มงาน...' : 'ยืนยันเริ่มงาน'}
          </button>
        }
      >
        <p className="text-[14px] text-[var(--iw-text)] leading-relaxed">
          {pendingRunRule
            ? `คุณกำลังสั่งทำงาน "${pendingRunRule.labelThai}" ภายใต้ล็อกกลุ่ม ${pendingRunRule.lockGroup} — ระบบจะเคารพงวดปิดรอบและบันทึก Audit Log ทุกขั้นตอน`
            : ''}
        </p>
      </MotionDialog>

      {/* Confirm Cancel Job */}
      <MotionDialog
        open={Boolean(pendingCancelJobId)}
        onClose={() => setPendingCancelJobId(null)}
        title="ยืนยันการยกเลิกงานอัตโนมัติ"
        maxWidthClass="max-w-lg"
        closeLabel="ปิด"
        testId="automation-confirm-cancel-dialog"
        footer={
          <button
            type="button"
            onClick={() => {
              if (pendingCancelJobId) void handleCancelJob(pendingCancelJobId);
            }}
            className="ent-btn-danger w-full sm:w-auto"
          >
            ยืนยันยกเลิกงาน
          </button>
        }
      >
        <p className="text-[14px] text-[var(--iw-text)] leading-relaxed">
          ระบบจะส่งสัญญาณยุติงานอย่างปลอดภัย (AbortSignal) และยืนยันการยุติก่อนปลดล็อกกลุ่มงาน
        </p>
      </MotionDialog>

      {/* Confirm Emergency Stop */}
      <MotionDialog
        open={pendingEmergencyStop}
        onClose={() => setPendingEmergencyStop(false)}
        title="ยืนยันเปิดโหมด Emergency Stop"
        maxWidthClass="max-w-lg"
        closeLabel="ยกเลิก"
        testId="automation-confirm-estop-dialog"
        footer={
          <button
            type="button"
            disabled={controlBusy}
            onClick={() => void handleEmergencyStopConfirm()}
            className="ent-btn-danger w-full sm:w-auto"
          >
            {controlBusy ? 'กำลังสั่งระงับ...' : 'ยืนยัน Emergency Stop'}
          </button>
        }
      >
        <p className="text-[14px] text-[var(--iw-text)] leading-relaxed">
          ระบบจะระงับการสั่งงานอัตโนมัติใหม่ทั้งหมด (Manual, Scheduled และ Dependency Chain) ทันที โดยปล่อยให้งานที่กำลังเขียนฐานข้อมูลในขณะนี้จบอย่างปลอดภัยเพื่อป้องกันข้อมูลเสียหาย
        </p>
      </MotionDialog>
    </div>
  );
}
