/**
 * ============================================================================
 * ศูนย์ควบคุมระบบอัตโนมัติ (Central Automation Engine Workspace — Phase 3)
 * ไฟล์: frontend/src/pages/AutomationCenterView.tsx
 * ============================================================================
 * ออกแบบตาม SAM-DEV V1.3:
 * - แสดงสถานะงานจริงทั้ง 8 สถานะ (QUEUED..WAITING_APPROVAL) ไม่ปลอม % ความคืบหน้า
 * - แยกงาน 3 ระดับความปลอดภัยชัดเจน: READ_ONLY_AUTOMATION, CONTROLLED_AUTOMATION,
 *   และ HUMAN_APPROVAL_REQUIRED (ห้ามทำงานอัตโนมัติเด็ดขาด)
 * - ทุกกฎอัตโนมัติปิดเป็นค่าเริ่มต้น (Explicit Opt-in โดย ADMIN เท่านั้น)
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  Cpu,
  Play,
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
} from 'lucide-react';
import { apiRequest, type AuthUser } from '../services/api.ts';
import type { NavViewKey } from '../components/layout/Sidebar.tsx';
import { useToast } from '../components/common/ToastContext.tsx';
import {
  PageHeader,
  MetricCard,
  WorkflowPipeline,
  JobProgress,
  DetailDrawer,
  TabBar,
  JobStatusCard,
  StatusBadge,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  type StatusTone,
  type WorkflowStageItem,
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

interface AutomationRule {
  ruleKey: string;
  labelThai: string;
  descriptionThai: string;
  safetyClass: 'READ_ONLY_AUTOMATION' | 'CONTROLLED_AUTOMATION';
  lockGroup: string;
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
  originalJobId?: string | null;
  retriedFromJobId?: string | null;
  retryChainDepth?: number;
  uncertainWrite?: boolean;
  terminationAcknowledgedBy?: string | null;
  terminationAcknowledgedAt?: string | null;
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

export function AutomationCenterView({
  user,
  onNavigate,
}: {
  user: AuthUser;
  onNavigate: (view: NavViewKey) => void;
}) {
  const { showSuccess, showError } = useToast();
  const isAdmin = user.role === 'ADMIN';

  const [tab, setTab] = useState<'jobs' | 'rules' | 'guardrails'>('jobs');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [summary, setSummary] = useState<AutomationSummary | null>(null);
  const [rules, setRules] = useState<AutomationRule[]>([]);
  const [jobs, setJobs] = useState<AutomationJob[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [runningRuleKey, setRunningRuleKey] = useState<string | null>(null);
  const [selectedJob, setSelectedJob] = useState<AutomationJob | null>(null);
  const [pendingRunRule, setPendingRunRule] = useState<AutomationRule | null>(null);
  const [pendingCancelJobId, setPendingCancelJobId] = useState<string | null>(null);
  const [savingRuleKey, setSavingRuleKey] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setErrorMsg(null);
    try {
      const [rulesRes, jobsRes] = await Promise.all([
        apiRequest<{ rules: AutomationRule[]; summary: AutomationSummary }>('/automation/rules'),
        apiRequest<{ items: AutomationJob[]; summary: AutomationSummary }>(
          `/automation/jobs${statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : ''}`
        ),
      ]);
      setRules(rulesRes.rules || []);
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

  // Auto-poll ONLY when there are active running/queued jobs
  useEffect(() => {
    const hasActive = (summary?.runningCount || 0) + (summary?.queuedCount || 0) > 0;
    if (!hasActive) return;
    const timer = window.setInterval(() => {
      void loadData();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [summary?.runningCount, summary?.queuedCount, loadData]);

  async function executeRuleNow(rule: AutomationRule) {
    setRunningRuleKey(rule.ruleKey);
    try {
      const payload =
        rule.ruleKey === 'ATTENDANCE_PROCESS' ? { confirmed: true } : undefined;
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
      showError(
        'ไม่สามารถเริ่มงานอัตโนมัติได้',
        err instanceof Error ? err.message : undefined
      );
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

  async function handleToggleRule(rule: AutomationRule, nextEnabled: boolean) {
    if (!isAdmin) return;
    setSavingRuleKey(rule.ruleKey);
    try {
      await apiRequest(`/automation/rules/${rule.ruleKey}`, {
        method: 'PUT',
        body: JSON.stringify({
          enabled: nextEnabled,
          intervalMinutes: rule.intervalMinutes,
          maxRetries: rule.maxRetries,
        }),
      });
      showSuccess(`${nextEnabled ? 'เปิด' : 'ปิด'}กำหนดเวลาอัตโนมัติสำหรับ "${rule.labelThai}" แล้ว`);
      await loadData();
    } catch (err) {
      showError('ไม่สามารถอัปเดตกฎอัตโนมัติได้', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingRuleKey(null);
    }
  }

  async function handleIntervalChange(rule: AutomationRule, nextInterval: number) {
    if (!isAdmin || !Number.isFinite(nextInterval) || nextInterval < 5) return;
    setSavingRuleKey(rule.ruleKey);
    try {
      await apiRequest(`/automation/rules/${rule.ruleKey}`, {
        method: 'PUT',
        body: JSON.stringify({
          enabled: rule.enabled,
          intervalMinutes: nextInterval,
          maxRetries: rule.maxRetries,
        }),
      });
      showSuccess(`บันทึกรอบเวลาใหม่ (${nextInterval} นาที) แล้ว`);
      await loadData();
    } catch (err) {
      showError('ไม่สามารถบันทึกช่วงเวลาได้', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingRuleKey(null);
    }
  }

  return (
    <div className="space-y-5 iw-fade-in">
      <PageHeader
        category="ศูนย์ควบคุมระบบอัตโนมัติ"
        title="ศูนย์ควบคุมระบบอัตโนมัติ (Automation Center)"
        subtitle="จัดการคิวงานประมวลผล งานตรวจสอบความสมบูรณ์ และตารางเวลาอัตโนมัติภายใต้ขอบเขตความปลอดภัย SAM-DEV V1.3"
        actions={
          <div className="flex items-center gap-2">
            {isAdmin && (
              <button
                type="button"
                onClick={() => onNavigate('systemHealth')}
                className="h-9 px-3 rounded-lg text-[13px] font-semibold bg-[var(--his-surface)] border border-[var(--his-border)] text-[var(--his-text)] hover:border-[var(--his-primary)]/50 transition-colors cursor-pointer"
              >
                สุขภาพระบบ
              </button>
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

      {errorMsg && <ErrorState message={errorMsg} onRetry={() => void loadData()} />}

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

      {/* 5 Prominent Automation KPI MetricCards */}
      <section
        aria-label="ตัวชี้วัดศูนย์ระบบอัตโนมัติ"
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4"
      >
        <MetricCard
          label="กำลังทำงาน (Running)"
          value={Number(summary?.runningCount ?? 0)}
          unit="งาน"
          subtitle={
            summary && summary.activeLocks.length > 0
              ? `Lock: ${summary.activeLocks.map((l) => l.lockGroup).join(', ')}`
              : 'ไม่มี Lock ที่ถือครองอยู่'
          }
          tone={(summary?.runningCount || 0) > 0 ? 'brand' : 'default'}
          icon={<Cpu className="w-4.5 h-4.5" />}
          testId="automation-kpi-running"
        />
        <MetricCard
          label="รอคิวประมวลผล (Queued)"
          value={Number(summary?.queuedCount ?? 0)}
          unit="งาน"
          subtitle="จัดลำดับแบบป้องกันซ้ำซ้อน"
          tone={(summary?.queuedCount || 0) > 0 ? 'info' : 'default'}
          icon={<Clock className="w-4.5 h-4.5" />}
          testId="automation-kpi-queued"
        />
        <MetricCard
          label="กฎที่เปิดใช้งาน"
          value={`${summary?.enabledRulesCount ?? 0} / ${summary?.totalRulesCount ?? 6}`}
          unit="กฎ"
          subtitle="ค่าเริ่มต้นปิดทุกกฎ (Explicit Opt-in)"
          tone="info"
          icon={<Sliders className="w-4.5 h-4.5" />}
          testId="automation-kpi-rules"
        />
        <MetricCard
          label="งานสำเร็จ (ประวัติ)"
          value={Number(summary?.successCount ?? 0)}
          unit="งาน"
          subtitle="บันทึกผลและ Audit Log ครบถ้วน"
          tone="success"
          icon={<CheckCircle2 className="w-4.5 h-4.5" />}
          testId="automation-kpi-success"
        />
        <MetricCard
          label="ล้มเหลว / ต้องตรวจ"
          value={Number(summary?.failedCount ?? 0) + Number(summary?.waitingApprovalCount ?? 0)}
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

      {/* Prominent 6-Stage Automation Workflow Monitor (Phase 3.10) */}
      {(() => {
        const focusJob =
          jobs.find((j) => j.status === 'RUNNING' || j.status === 'RETRYING' || j.status === 'QUEUED') ||
          jobs[0] ||
          null;
        const jobIsRunning =
          focusJob?.status === 'RUNNING' || focusJob?.status === 'RETRYING';
        const jobIsSuccess = focusJob?.status === 'SUCCESS';
        const jobIsFailed =
          focusJob?.status === 'FAILED' || focusJob?.status === 'TERMINATION_UNCONFIRMED';
        const jobIsQueued = focusJob?.status === 'QUEUED';
        const hasRealPercent =
          typeof focusJob?.progressPercent === 'number' && Number.isFinite(focusJob.progressPercent);

        const stageDefs = [
          { id: 'preconditions', title: '1. ตรวจสอบเงื่อนไข & Lock', desc: 'ตรวจสิทธิ์ Lock และสถานะงวด' },
          { id: 'retrieval', title: '2. ดึงข้อมูลเครื่องสแกน', desc: 'อ่านข้อมูลจากเครื่องหรือแหล่งข้อมูล' },
          { id: 'dedup', title: '3. คัดกรองรายการซ้ำ', desc: 'Deduplication & ตรวจความสมบูรณ์' },
          { id: 'matching', title: '4. จับคู่บุคลากร & เวร', desc: 'เชื่อมรหัสสแกนกับตารางเวร' },
          { id: 'calc', title: '5. คำนวณเวลาปฏิบัติงาน', desc: 'ประเมินมาสาย/ออกก่อน/ขาดสแกน' },
          { id: 'audit', title: '6. สรุปผล & Audit Log', desc: 'บันทึกสรุปผลอย่างโปร่งใส' },
        ];

        const activeStageIndex = (() => {
          if (!focusJob) return -1;
          if (jobIsSuccess) return stageDefs.length;
          if (jobIsQueued) return 0;
          if (hasRealPercent) {
            return Math.min(stageDefs.length - 1, Math.floor((focusJob.progressPercent! / 100) * stageDefs.length));
          }
          const stepText = String(focusJob.currentStep || '').toLowerCase();
          if (stepText.includes('audit') || stepText.includes('สรุป')) return 5;
          if (stepText.includes('คำนวณ') || stepText.includes('process')) return 4;
          if (stepText.includes('จับคู่') || stepText.includes('match')) return 3;
          if (stepText.includes('ซ้ำ') || stepText.includes('dedup')) return 2;
          if (stepText.includes('สแกน') || stepText.includes('scanner') || stepText.includes('read')) return 1;
          return 0;
        })();

        const stages: WorkflowStageItem[] = stageDefs.map((s, idx) => {
          let status: WorkflowStageItem['status'] = 'idle';
          if (focusJob) {
            if (jobIsSuccess) {
              status = 'completed';
            } else if (jobIsFailed) {
              status = idx < activeStageIndex ? 'completed' : idx === activeStageIndex ? 'failed' : 'idle';
            } else if (jobIsRunning) {
              status = idx < activeStageIndex ? 'completed' : idx === activeStageIndex ? 'active' : 'pending';
            } else if (jobIsQueued) {
              status = idx === 0 ? 'pending' : 'idle';
            } else if (focusJob.status === 'SKIPPED' || focusJob.status === 'CANCELLED') {
              status = idx === 0 ? 'skipped' : 'idle';
            }
          }
          return {
            id: s.id,
            title: s.title,
            description: s.desc,
            status,
          };
        });

        return (
          <div className="space-y-3" data-testid="automation-workflow-monitor">
            <WorkflowPipeline
              title="Workflow Monitor — ลำดับการทำงานระบบอัตโนมัติ 6 ขั้นตอน"
              subtitle={
                focusJob
                  ? `งานล่าสุด: ${focusJob.labelThai} (${focusJob.jobId}) · สถานะ ${focusJob.status}`
                  : 'ยังไม่มีงานกำลังทำงานในขณะนี้ (Idle) — ขั้นตอนจะอัปเดตตามสถานะงานจริงเมื่อมีการรัน'
              }
              stages={stages}
              statusBadge={
                focusJob ? (
                  <StatusBadge
                    tone={getJobStatusMeta(focusJob.status).tone}
                    label={getJobStatusMeta(focusJob.status).label}
                    compact
                  />
                ) : (
                  <StatusBadge tone="neutral" label="พร้อมทำงาน (IDLE)" compact />
                )
              }
              testId="automation-6stage-pipeline"
            />
            {focusJob && (jobIsRunning || jobIsQueued) && (
              <div className="his-surface px-5 py-3.5">
                <JobProgress
                  percent={hasRealPercent ? focusJob.progressPercent : null}
                  indeterminate={!hasRealPercent}
                  label={focusJob.currentStep || 'กำลังประมวลผลงานอัตโนมัติ...'}
                  detail={
                    hasRealPercent
                      ? `${focusJob.progressPercent}%`
                      : 'กำลังดำเนินการ (Indeterminate — ไม่มี % ย่อยจาก Worker)'
                  }
                  tone="brand"
                />
              </div>
            )}
          </div>
        );
      })()}

      {/* Quick Manual Launch Strip for Approved Tasks */}
      <section className="his-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14.5px] font-bold text-[var(--his-text)]">
              สั่งทำงานทันที (Approved Automation Tasks)
            </h2>
            <p className="text-[12.5px] text-[var(--his-text-muted)]">
              เลือกงานที่ผ่านการรับรองความปลอดภัยเพื่อสั่งทำงานแบบควบคุม (มีระบบป้องกันการทำงานซ้ำซ้อนและ Audit Log)
            </p>
          </div>
          <span className="text-[12px] font-medium text-[var(--his-text-muted)]">
            งานควบคุม (Controlled) ต้องยืนยันก่อนเริ่ม
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {rules.map((rule) => {
            const canRun = isAdmin || rule.allowedRolesToRun.includes(user.role as 'ADMIN' | 'RESPONSIBLE_STAFF');
            const isBusy = runningRuleKey === rule.ruleKey;
            return (
              <div
                key={rule.ruleKey}
                className="rounded-lg border border-[var(--his-border)] bg-[var(--his-surface)] p-3.5 flex flex-col justify-between gap-3"
              >
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-[13.5px] font-bold text-[var(--his-text)] leading-snug">
                      {rule.labelThai}
                    </h3>
                    <StatusBadge
                      label={rule.safetyClass === 'READ_ONLY_AUTOMATION' ? 'READ-ONLY' : 'CONTROLLED'}
                      tone={rule.safetyClass === 'READ_ONLY_AUTOMATION' ? 'info' : 'warning'}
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
                    title={!canRun ? 'สงวนสิทธิ์เฉพาะผู้ดูแลระบบ (ADMIN)' : `สั่งทำงาน ${rule.labelThai}`}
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
          { key: 'rules', label: 'ตั้งเวลากฎอัตโนมัติ', count: rules.length, icon: <Sliders className="w-4 h-4" /> },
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
              icon={<Cpu className="w-8 h-8 text-[#8066B5]" />}
              title="ยังไม่มีประวัติงานอัตโนมัติตามเงื่อนไขที่เลือก"
              description="สามารถทดสอบสั่งงานตรวจสอบความสมบูรณ์ข้อมูลหรือสุขภาพระบบได้จากแผงด้านบน"
            />
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {jobs.map((job) => {
                const st = getJobStatusMeta(job.status);
                return (
                  <JobStatusCard
                    key={job.jobId}
                    title={job.labelThai}
                    jobId={`${job.jobId} · ${job.actorUsername} (${job.triggerMode}) · รอบที่ ${job.attemptCount}`}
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
                          className="h-8 px-2.5 rounded-lg text-[12px] font-semibold border border-[var(--his-border)] bg-[var(--his-surface)] text-[var(--his-text)] hover:border-[var(--his-primary)]/50 cursor-pointer"
                        >
                          รายละเอียด
                        </button>
                        {(job.status === 'FAILED' || job.status === 'CANCELLED') && (
                          <button
                            type="button"
                            onClick={() => void handleRetryJob(job.jobId)}
                            className="h-8 px-2.5 rounded-lg text-[12px] font-semibold bg-[var(--his-primary-soft)] text-[var(--his-primary-deep)] hover:bg-[var(--his-primary)] hover:text-white cursor-pointer"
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
                              className="h-8 px-2.5 rounded-lg text-[12px] font-semibold border border-[#C74455]/40 bg-[var(--his-danger-soft)] text-[var(--his-danger)] cursor-pointer"
                            >
                              ยืนยันยุติและปลดล็อก
                            </button>
                          )}
                        {isAdmin && (job.status === 'RUNNING' || job.status === 'QUEUED') && (
                          <button
                            type="button"
                            onClick={() => setPendingCancelJobId(job.jobId)}
                            className="h-8 px-2.5 rounded-lg text-[12px] font-semibold border border-[#C74455]/30 text-[#C74455] hover:bg-[#FDF2F4] cursor-pointer"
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

      {/* Tab 2: Automation Rules & Schedules */}
      {tab === 'rules' && (
        <section className="his-surface overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--his-border)] flex flex-wrap items-center justify-between gap-2 bg-[var(--his-surface-2)]">
            <div className="text-[13.5px] font-bold text-[var(--his-text)]">
              การตั้งค่ากฎและรอบเวลาอัตโนมัติ (Default = ปิดทุกกฎ)
            </div>
            {!isAdmin && (
              <span className="text-[12px] text-[var(--his-warning)] font-semibold inline-flex items-center gap-1">
                <Lock className="w-3.5 h-3.5" />
                เฉพาะผู้ดูแลระบบ (ADMIN) เท่านั้นที่เปิด/ปิดหรือปรับรอบเวลาได้
              </span>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[13px]">
              <thead>
                <tr className="border-b border-[var(--his-border)] text-[var(--his-text-muted)] text-[12px]">
                  <th className="py-2.5 px-4 font-semibold">งานอัตโนมัติ</th>
                  <th className="py-2.5 px-3 font-semibold">ระดับความปลอดภัย</th>
                  <th className="py-2.5 px-3 font-semibold">กลุ่ม Lock</th>
                  <th className="py-2.5 px-3 font-semibold">รอบเวลา (นาที)</th>
                  <th className="py-2.5 px-3 font-semibold">สถานะล่าสุด</th>
                  <th className="py-2.5 px-4 font-semibold text-right">ตั้งเวลาอัตโนมัติ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--his-border)]">
                {rules.map((rule) => (
                  <tr key={rule.ruleKey} className="hover:bg-[var(--his-surface-2)]/60">
                    <td className="py-3 px-4">
                      <div className="font-semibold text-[var(--his-text)]">{rule.labelThai}</div>
                      <div className="text-[11.5px] text-[var(--his-text-muted)]">{rule.descriptionThai}</div>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <StatusBadge
                        label={rule.safetyClass === 'READ_ONLY_AUTOMATION' ? 'READ-ONLY' : 'CONTROLLED'}
                        tone={rule.safetyClass === 'READ_ONLY_AUTOMATION' ? 'info' : 'warning'}
                      />
                    </td>
                    <td className="py-3 px-3 font-mono text-[12px] text-[var(--his-text-muted)]">
                      {rule.lockGroup}
                    </td>
                    <td className="py-3 px-3">
                      <select
                        value={rule.intervalMinutes}
                        disabled={!isAdmin || savingRuleKey === rule.ruleKey}
                        onChange={(e) => void handleIntervalChange(rule, Number(e.target.value))}
                        aria-label={`รอบเวลา ${rule.labelThai}`}
                        className="h-8 px-2 rounded-lg border border-[var(--his-border)] bg-[var(--his-surface)] text-[12.5px] text-[var(--his-text)] tabular-nums disabled:opacity-60"
                      >
                        <option value={15}>ทุก 15 นาที</option>
                        <option value={30}>ทุก 30 นาที</option>
                        <option value={60}>ทุก 60 นาที</option>
                        <option value={180}>ทุก 3 ชั่วโมง</option>
                        <option value={360}>ทุก 6 ชั่วโมง</option>
                        <option value={720}>ทุก 12 ชั่วโมง</option>
                        <option value={1440}>ทุก 24 ชั่วโมง</option>
                      </select>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap text-[12px] text-[var(--his-text-muted)] tabular-nums">
                      {rule.lastStatus ? `${rule.lastStatus} · ${rule.lastRunAt || '-'}` : 'ยังไม่เคยรัน'}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        disabled={!isAdmin || savingRuleKey === rule.ruleKey}
                        onClick={() => void handleToggleRule(rule, !rule.enabled)}
                        className={`h-8 px-3 rounded-lg text-[12px] font-semibold border transition-colors cursor-pointer disabled:opacity-50 ${
                          rule.enabled
                            ? 'bg-[var(--his-success-soft)] text-[var(--his-success)] border-[var(--his-success)]/30'
                            : 'bg-[var(--his-surface-2)] text-[var(--his-text-muted)] border-[var(--his-border)]'
                        }`}
                      >
                        {rule.enabled ? 'เปิดอยู่ (คลิกเพื่อปิด)' : 'ปิดอยู่ (คลิกเพื่อเปิด)'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Tab 3: Human Approval Guardrails */}
      {tab === 'guardrails' && (
        <section className="his-surface p-5 space-y-4">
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
                    <div className="text-[11px] font-mono text-[var(--his-text-muted)] mt-1">{code}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Job Detail Drawer */}
      <DetailDrawer
        open={Boolean(selectedJob)}
        onClose={() => setSelectedJob(null)}
        kicker="Automation Execution Inspector"
        title={selectedJob ? selectedJob.labelThai : 'รายละเอียดงานอัตโนมัติ'}
        subtitle={selectedJob ? `${selectedJob.jobId} · ${selectedJob.ruleKey}` : undefined}
      >
        {selectedJob && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge
                label={selectedJob.status}
                tone={
                  selectedJob.status === 'SUCCESS'
                    ? 'success'
                    : selectedJob.status === 'FAILED'
                      ? 'danger'
                      : selectedJob.status === 'RUNNING' || selectedJob.status === 'RETRYING'
                        ? 'primary'
                        : 'neutral'
                }
              />
              <span className="text-[12px] text-[var(--iw-text-secondary)]">
                สั่งโดย {selectedJob.actorUsername} ({selectedJob.triggerMode})
              </span>
            </div>

            <JobProgress
              percent={selectedJob.progressPercent}
              indeterminate={
                (selectedJob.status === 'RUNNING' || selectedJob.status === 'RETRYING') &&
                (selectedJob.progressPercent === null || selectedJob.progressPercent === undefined)
              }
              label={selectedJob.currentStep}
              tone={
                selectedJob.status === 'FAILED'
                  ? 'danger'
                  : selectedJob.status === 'SUCCESS'
                    ? 'success'
                    : 'brand'
              }
            />

            {selectedJob.errorMessage && (
              <div className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 text-[12.5px] text-[var(--iw-danger-fg)]">
                <strong>{selectedJob.errorCode || 'ERROR'}:</strong> {selectedJob.errorMessage}
              </div>
            )}

            {(selectedJob.originalJobId || selectedJob.retriedFromJobId) && (
              <div className="p-2.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] text-[12px] text-[var(--iw-text-secondary)] space-y-0.5 font-mono">
                {selectedJob.originalJobId && <div>Original Job: {selectedJob.originalJobId}</div>}
                {selectedJob.retriedFromJobId && (
                  <div>
                    Retried From: {selectedJob.retriedFromJobId} (Depth: {selectedJob.retryChainDepth ?? 0}/3)
                  </div>
                )}
              </div>
            )}

            {selectedJob.validatedPayload &&
              Object.keys(selectedJob.validatedPayload).length > 0 && (
                <div className="space-y-1">
                  <div className="text-[12px] font-bold text-[var(--iw-text)]">
                    พารามิเตอร์ที่ผ่านการตรวจสอบ (Validated Payload)
                  </div>
                  <pre className="p-2.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] text-[11.5px] font-mono text-[var(--iw-text)] overflow-x-auto whitespace-pre-wrap">
                    {JSON.stringify(selectedJob.validatedPayload, null, 2)}
                  </pre>
                </div>
              )}

            {selectedJob.resultSummary && (
              <div className="space-y-1.5">
                <div className="text-[12.5px] font-bold text-[var(--iw-text)] flex items-center gap-1.5">
                  <FileText className="w-4 h-4 text-[var(--iw-primary)]" />
                  <span>สรุปผลลัพธ์ (Result Summary)</span>
                </div>
                <pre className="p-3 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] text-[11.5px] font-mono text-[var(--iw-text)] overflow-x-auto whitespace-pre-wrap">
                  {JSON.stringify(selectedJob.resultSummary, null, 2)}
                </pre>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="text-[12.5px] font-bold text-[var(--iw-text)]">บันทึกขั้นตอนการทำงาน (Execution Logs)</div>
              <div className="space-y-1.5">
                {selectedJob.logs.map((log, idx) => (
                  <div
                    key={`${log.timestamp}-${idx}`}
                    className="p-2.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] text-[12px]"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[var(--iw-text-secondary)]">
                      <span>{log.timestamp}</span>
                      <span
                        className={
                          log.level === 'ERROR'
                            ? 'text-[var(--iw-danger-fg)] font-bold'
                            : log.level === 'WARN'
                              ? 'text-[var(--iw-warning-fg)] font-bold'
                              : 'text-[var(--iw-info-fg)] font-bold'
                        }
                      >
                        {log.level}
                      </span>
                    </div>
                    <div className="text-[var(--iw-text)] mt-0.5">{log.message}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </DetailDrawer>

      {/* Confirm Controlled Automation Run */}
      <ConfirmDialog
        open={Boolean(pendingRunRule)}
        onCancel={() => setPendingRunRule(null)}
        onConfirm={() => pendingRunRule && void executeRuleNow(pendingRunRule)}
        title={`ยืนยันการเริ่มงานควบคุม: ${pendingRunRule?.labelThai || ''}`}
        description="งานนี้อยู่ในกลุ่ม CONTROLLED_AUTOMATION ซึ่งจะประมวลผลข้อมูลปฏิบัติการจริงภายใต้ Lock ป้องกันการทำงานซ้ำซ้อนและบันทึก Audit Log ต้องการดำเนินการต่อหรือไม่?"
        confirmLabel="ยืนยันเริ่มงาน"
        cancelLabel="ยกเลิก"
        variant="primary"
        loading={Boolean(runningRuleKey)}
      />

      {/* Confirm Safe Cancellation */}
      <ConfirmDialog
        open={Boolean(pendingCancelJobId)}
        onCancel={() => setPendingCancelJobId(null)}
        onConfirm={() => pendingCancelJobId && void handleCancelJob(pendingCancelJobId)}
        title="ยืนยันการยกเลิกงานอัตโนมัติ"
        description={`ต้องการส่งสัญญาณยกเลิกงาน ${pendingCancelJobId || ''} อย่างปลอดภัยใช่หรือไม่?`}
        confirmLabel="ยืนยันยกเลิกงาน"
        cancelLabel="ปล่อยให้ทำงานต่อ"
        variant="danger"
      />
    </div>
  );
}
