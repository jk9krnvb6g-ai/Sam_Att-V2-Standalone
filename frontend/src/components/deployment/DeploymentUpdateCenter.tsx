/**
 * ============================================================================
 * ศูนย์อัปเดตระบบจาก GitHub (Application-Only Safe Update & Rollback Center)
 * ไฟล์: frontend/src/components/deployment/DeploymentUpdateCenter.tsx
 * ============================================================================
 * สถาปัตยกรรม HIS โรงพยาบาลสามชุก (Application-Only 8 Steps):
 * A. สถานะเวอร์ชัน (Installed vs Latest GitHub, Commit SHA, เวลาที่ตรวจสอบล่าสุด)
 * B. รายละเอียดการเปลี่ยนแปลง (Thai Changelog 6 หมวดหมู่จากแหล่งข้อมูลจริง)
 * C. ตรวจสอบความพร้อมก่อนอัปเดต (Readiness Gate Checklist + DB Schema Block)
 * D. ดำเนินการอัปเดต 8 ขั้นตอน (Detached Survival Polling + Log Viewer + App Rollback)
 * E. ประวัติการอัปเดตและ Log ที่ปกปิดข้อมูลความลับ
 *
 * นโยบายความปลอดภัย:
 * - ไม่อนุญาตให้แก้ไข .env หรือจัดการฐานข้อมูล/Migration ผ่านตัวอัปเดตหน้าเว็บ
 * - หากพบ Pending DB Migration ระบบจะระงับการอัปเดตทันทีและแจ้งให้ติดต่อผู้ดูแลระบบก่อน
 * - ระหว่าง Sam_Att รีสตาร์ทพอร์ต 4101 UI จะรอเชื่อมต่อใหม่อัตโนมัติโดยไม่แจ้งเตือนผิดพลาด
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  GitBranch,
  GitCommitHorizontal,
  History,
  Info,
  KeyRound,
  Loader2,
  Lock,
  PanelRightOpen,
  RefreshCw,
  Rocket,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  WifiOff,
  Wrench,
  XCircle,
} from 'lucide-react';
import { apiRequest, ApiClientError, type UserRole } from '../../services/api.ts';
import { ErrorBanner } from '../StatusText.tsx';
import {
  ConfirmDialog,
  DeploymentTimeline,
  ExpandablePanel,
  LiveStatusIndicator,
  MetricStrip,
  NotificationBanner,
  PageHeader,
  ProgressDialog,
  CenteredModal,
  StatusBadge,
  TableEmptyState,
  TableLoadingSkeleton,
  type DeploymentStageData,
} from '../common/SharedComponents.tsx';
import { useToast } from '../common/ToastContext.tsx';
import { PageHelpAction } from '../common/ContextualHelp.tsx';
import type { NavViewKey, SidebarUpdateBadge } from '../layout/Sidebar.tsx';
import { formatThaiDateTime } from '../../utils/thaiFormat.ts';
import { UniversalUpdateModesPanel } from './UniversalUpdateModesPanel.tsx';
import { SystemHealthView } from '../../pages/SystemHealthView.tsx';

type ChangelogCategoryKey =
  | 'features'
  | 'fixes'
  | 'improvements'
  | 'security'
  | 'database'
  | 'breaking';

interface ChangelogEntry {
  id: string;
  category: ChangelogCategoryKey;
  title: string;
  rawText: string;
  sourceRef: string;
  author?: string | null;
  date?: string | null;
  url?: string | null;
  isAutoCategorized: boolean;
}

interface ThaiChangelogResult {
  sourceType: 'GITHUB_RELEASES' | 'CHANGELOG_MD' | 'COMMIT_HISTORY' | 'NONE';
  sourceLabelThai: string;
  hasOfficialReleaseNotes: boolean;
  isAutomatedThaiSummary: boolean;
  noticeThai: string;
  versionRangeLabel: string;
  isMultiVersionJump: boolean;
  includedReleases: Array<{
    tagName: string;
    name: string;
    publishedAt: string | null;
    url: string | null;
  }>;
  totalEntries: number;
  categories: Record<ChangelogCategoryKey, ChangelogEntry[]>;
}

interface ReadinessCheckItem {
  id: string;
  label: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  blocking: boolean;
  detail: string;
  remediation?: string | null;
}

interface DeploymentReadinessReport {
  canDeploy: boolean;
  canExecuteUpdate?: boolean;
  checkedAt: string;
  blockingFailures: number;
  blockingReasons?: string[];
  warnings: number;
  passedCount: number;
  totalChecks: number;
  checks: ReadinessCheckItem[];
  modeStatus?: any;
  artifactDelivery?: any;
}

interface DeploymentFailureDiagnostic {
  exitCode: number;
  failedStepNumber: number | null;
  failedStepName: string;
  errorCode: string;
  detectedCause: string;
  remediation: string;
  rollbackStatus: string;
  rollbackStatusThai: string;
}

interface PersistentDeployStep {
  stepNumber: number;
  stepName: string;
  stepLabelThai: string;
  status: 'PENDING' | 'RUNNING' | 'PASS' | 'FAIL' | 'SKIP';
  detail?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
}

interface PersistentDeployJob {
  jobId: string;
  jobType: 'APP_UPDATE' | 'APP_ROLLBACK';
  status: 'PENDING' | 'RUNNING' | 'SUCCESS' | 'FAILED' | 'ROLLED_BACK' | 'NO_CHANGES';
  actorUsername: string;
  startedAt: string;
  updatedAt: string;
  completedAt?: string | null;
  currentStepNumber: number;
  currentStepName: string;
  currentStepLabelThai: string;
  progressPercent: number;
  commitBefore?: string | null;
  commitAfter?: string | null;
  targetCommit?: string | null;
  snapshotDir?: string | null;
  rollbackSnapshotDir?: string | null;
  npmCiAction?: 'SKIPPED_LOCKFILE_UNCHANGED' | 'EXECUTED' | 'NOT_REACHED' | null;
  rolledBack?: boolean;
  errorCode?: string | null;
  errorMessage?: string | null;
  logTail?: string[];
  steps: PersistentDeployStep[];
}

interface AppSnapshotInfo {
  snapshotName: string;
  snapshotDir: string;
  createdAt: string;
  commitBefore: string | null;
  targetCommit: string | null;
  commitSha?: string | null;
  version?: string | null;
  releaseId?: string | null;
  fileCount?: number;
  integrityStatus?: 'VERIFIED' | 'INVALID';
  integrityError?: string | null;
  isLastKnownGood?: boolean;
  rollbackApproved?: boolean;
  minSchemaVersion?: string | null;
  dbCompatible?: boolean;
  rollbackEligible?: boolean;
  ineligibleReason?: string | null;
}

interface Canonical9StageItem {
  stageNumber: number;
  stageCode: string;
  labelThai: string;
  status: 'PENDING' | 'RUNNING' | 'PASS' | 'FAIL' | 'SKIP';
  detail?: string | null;
}

const CHANGELOG_CATEGORY_META: Array<{
  key: ChangelogCategoryKey;
  label: string;
  tone: 'primary' | 'success' | 'warning' | 'danger' | 'info' | 'neutral';
}> = [
  { key: 'features', label: 'ฟีเจอร์ใหม่', tone: 'primary' },
  { key: 'fixes', label: 'แก้ไขข้อผิดพลาด', tone: 'success' },
  { key: 'improvements', label: 'ปรับปรุงระบบ', tone: 'info' },
  { key: 'security', label: 'การเปลี่ยนแปลงด้านความปลอดภัย', tone: 'warning' },
  { key: 'database', label: 'การเปลี่ยนแปลงฐานข้อมูล', tone: 'warning' },
  { key: 'breaking', label: 'การเปลี่ยนแปลงที่อาจกระทบการใช้งาน', tone: 'danger' },
];

const DEFAULT_8_STEPS_DISPLAY: PersistentDeployStep[] = [
  { stepNumber: 1, stepName: 'Preflight Check', stepLabelThai: '1. ตรวจสอบความพร้อมก่อนอัปเดต (Preflight Check)', status: 'PENDING' },
  { stepNumber: 2, stepName: 'GitHub Verification', stepLabelThai: '2. ตรวจสอบเวอร์ชันล่าสุดจาก GitHub', status: 'PENDING' },
  { stepNumber: 3, stepName: 'Impact & App Snapshot', stepLabelThai: '3. ตรวจผลกระทบ DB และสำรอง App Snapshot', status: 'PENDING' },
  { stepNumber: 4, stepName: 'Install Dependencies', stepLabelThai: '4. ตรวจสอบ Lockfile และติดตั้ง Dependencies', status: 'PENDING' },
  { stepNumber: 5, stepName: 'Check & Build', stepLabelThai: '5. ตรวจสอบ TypeScript และ Build แอปพลิเคชัน', status: 'PENDING' },
  { stepNumber: 6, stepName: 'Deploy Application', stepLabelThai: '6. อัปเดตและเริ่มระบบ Sam_Att ใหม่ (Port 4101)', status: 'PENDING' },
  { stepNumber: 7, stepName: 'Health Check', stepLabelThai: '7. ตรวจสอบสถานะการทำงานหลังอัปเดต', status: 'PENDING' },
  { stepNumber: 8, stepName: 'Final Report', stepLabelThai: '8. สรุปผลการอัปเดตระบบ', status: 'PENDING' },
];

const DEFAULT_CANONICAL_9_STAGES_THAI: Canonical9StageItem[] = [
  { stageNumber: 1, stageCode: 'CHECK_READINESS', labelThai: '1. ตรวจสอบความพร้อม', status: 'PENDING' },
  { stageNumber: 2, stageCode: 'VERIFY_RELEASE_ARTIFACT', labelThai: '2. ตรวจสอบรุ่นและ Artifact', status: 'PENDING' },
  { stageNumber: 3, stageCode: 'PREPARE_STAGING', labelThai: '3. เตรียม Staging', status: 'PENDING' },
  { stageNumber: 4, stageCode: 'BUILD_AND_TEST', labelThai: '4. ทดสอบและ Build', status: 'PENDING' },
  { stageNumber: 5, stageCode: 'BACKUP_BEFORE_UPDATE', labelThai: '5. สำรองข้อมูลก่อนอัปเดต', status: 'PENDING' },
  { stageNumber: 6, stageCode: 'ACTIVATE_NEW_VERSION', labelThai: '6. สลับเวอร์ชันและรีสตาร์ทบริการ', status: 'PENDING' },
  { stageNumber: 7, stageCode: 'VERIFY_POST_UPDATE_HEALTH', labelThai: '7. ตรวจสอบสุขภาพระบบหลังอัปเดต', status: 'PENDING' },
  { stageNumber: 8, stageCode: 'COMPLETE', labelThai: '8. เสร็จสมบูรณ์', status: 'PENDING' },
  { stageNumber: 9, stageCode: 'AUTOMATIC_ROLLBACK', labelThai: '9. ย้อนกลับอัตโนมัติ (กรณีล้มเหลว)', status: 'SKIP' },
];

function getStatusBadgeProps(status: string | undefined): {
  tone: 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'primary';
  label: string;
} {
  switch (status) {
    case 'UP_TO_DATE':
      return { tone: 'success', label: 'เป็นเวอร์ชันล่าสุดแล้ว' };
    case 'UPDATE_AVAILABLE':
      return { tone: 'primary', label: 'มีเวอร์ชันใหม่พร้อมอัปเดต' };
    case 'COMMIT_AHEAD_NO_RELEASE':
      return { tone: 'info', label: 'มี Commit ใหม่ (ยังไม่มี Release Tag)' };
    case 'HISTORY_DIVERGED':
      return { tone: 'warning', label: 'ประวัติ Commit แยกสายจาก GitHub' };
    case 'LOCAL_GIT_UNAVAILABLE':
      return { tone: 'warning', label: 'ไม่พบ .git ในเครื่องปัจจุบัน' };
    case 'GITHUB_UNREACHABLE':
      return { tone: 'danger', label: 'ไม่สามารถเชื่อมต่อ GitHub ได้' };
    default:
      return { tone: 'neutral', label: 'รอตรวจสอบเวอร์ชัน' };
  }
}

function getStepStatusLabelThai(status: PersistentDeployStep['status']): {
  label: string;
  tone: 'neutral' | 'info' | 'success' | 'danger' | 'warning';
} {
  switch (status) {
    case 'RUNNING':
      return { label: 'กำลังดำเนินการ', tone: 'info' };
    case 'PASS':
      return { label: 'สำเร็จ', tone: 'success' };
    case 'FAIL':
      return { label: 'ไม่สำเร็จ', tone: 'danger' };
    case 'SKIP':
      return { label: 'ข้าม', tone: 'neutral' };
    default:
      return { label: 'รอดำเนินการ', tone: 'neutral' };
  }
}

export function DeploymentUpdateCenter({
  userRole,
  onNavigate,
  onNotificationChange,
  embedded = false,
}: {
  userRole?: UserRole;
  onNavigate?: (view: NavViewKey) => void;
  onNotificationChange?: (badge?: SidebarUpdateBadge | null) => void;
  embedded?: boolean;
}) {
  const { showToast } = useToast();

  const [workspaceGTab, setWorkspaceGTab] = useState<'UPDATES' | 'BACKUP' | 'HEALTH'>('UPDATES');
  const [backupStatus, setBackupStatus] = useState<any>(null);
  const [backupLoading, setBackupLoading] = useState(false);

  const [loading, setLoading] = useState(true);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [deployStatus, setDeployStatus] = useState<any>(null);
  const [checkResult, setCheckResult] = useState<any>(null);
  const [readiness, setReadiness] = useState<DeploymentReadinessReport | null>(null);

  const loadBackupStatus = useCallback(async () => {
    setBackupLoading(true);
    try {
      const res = await apiRequest('/backup-recovery/status');
      setBackupStatus(res);
    } catch {
      setBackupStatus(null);
    } finally {
      setBackupLoading(false);
    }
  }, []);

  useEffect(() => {
    if (workspaceGTab === 'BACKUP' && !backupStatus && !backupLoading) {
      void loadBackupStatus();
    }
  }, [workspaceGTab, backupStatus, backupLoading, loadBackupStatus]);

  // Expandable changelog categories
  const [expandedCategories, setExpandedCategories] = useState<Record<string, boolean>>({
    features: true,
    fixes: true,
    improvements: true,
    security: true,
    database: true,
    breaking: true,
  });

  // Deployment execution & detached polling state
  const [deployRunning, setDeployRunning] = useState(false);
  const [deployResult, setDeployResult] = useState<any>(null);
  const [activeJob, setActiveJob] = useState<PersistentDeployJob | null>(null);
  const [reconnectingRestart, setReconnectingRestart] = useState(false);
  const [deployConfirmOpen, setDeployConfirmOpen] = useState(false);
  const [deployProgressOpen, setDeployProgressOpen] = useState(false);
  const [deployProgressStatus, setDeployProgressStatus] = useState<'RUNNING' | 'SUCCESS' | 'FAILED'>('RUNNING');
  const [deployProgressStep, setDeployProgressStep] = useState('');
  const [deployProgressPercent, setDeployProgressPercent] = useState<number | null>(null);
  const [deployProgressError, setDeployProgressError] = useState<string | null>(null);

  // Application-Only Manual Rollback & SAM-DEV V1.2 Re-Authentication state
  const [rollbackConfirmOpen, setRollbackConfirmOpen] = useState(false);
  const [selectedSnapshotDir, setSelectedSnapshotDir] = useState<string>('');
  const [rollbackRunning, setRollbackRunning] = useState(false);
  const [selectedApprovedReleaseId, setSelectedApprovedReleaseId] = useState<string>('');
  const [deployImpactAck, setDeployImpactAck] = useState(false);
  const [deployConfirmPassword, setDeployConfirmPassword] = useState('');
  const [rollbackImpactAck, setRollbackImpactAck] = useState(false);
  const [rollbackConfirmPassword, setRollbackConfirmPassword] = useState('');

  // GitHub Token configuration state (Admin-only .env persistence)
  const [tokenPanelOpen, setTokenPanelOpen] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [showTokenInput, setShowTokenInput] = useState(false);
  const [savingToken, setSavingToken] = useState(false);
  const [tokenFormError, setTokenFormError] = useState<string | null>(null);

  // History Detail Drawer
  const [selectedHistoryRow, setSelectedHistoryRow] = useState<any | null>(null);

  // Lifecycle, Concurrency & Stale-Response Protection Refs
  const onNotificationChangeRef = useRef(onNotificationChange);
  useEffect(() => {
    onNotificationChangeRef.current = onNotificationChange;
  }, [onNotificationChange]);

  const mountedRef = useRef(true);
  const activeControllerRef = useRef<AbortController | null>(null);
  const inFlightCheckRef = useRef<Promise<void> | null>(null);
  const inFlightForceRef = useRef(false);
  const requestSeqRef = useRef(0);

  // Detached progress polling refs (with clean unmount cancellation)
  const pollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollControllerRef = useRef<AbortController | null>(null);
  const pollingJobIdRef = useRef<string | null>(null);

  const stopJobPolling = useCallback(() => {
    if (pollTimeoutRef.current !== null) {
      clearTimeout(pollTimeoutRef.current);
      pollTimeoutRef.current = null;
    }
    pollControllerRef.current?.abort();
    pollControllerRef.current = null;
    pollingJobIdRef.current = null;
  }, []);

  const runVersionCheck = useCallback(
    async (opts: { force: boolean; showToastOnResult: boolean; isInitial: boolean }) => {
      if (inFlightCheckRef.current) {
        if (!opts.force || inFlightForceRef.current) {
          return inFlightCheckRef.current;
        }
        activeControllerRef.current?.abort();
      }

      const seq = ++requestSeqRef.current;
      const controller = new AbortController();
      activeControllerRef.current = controller;
      inFlightForceRef.current = opts.force;

      if (opts.isInitial) {
        setLoading(true);
      } else {
        setCheckingUpdates(true);
        setNotice(null);
      }
      setError(null);

      let task!: Promise<void>;
      task = (async () => {
        try {
          const checkEndpoint = opts.force
            ? '/deployment/check-updates?force=true'
            : '/deployment/check-updates';

          const [statusRes, checkRes] = await Promise.all([
            apiRequest('/deployment/status', { signal: controller.signal }),
            apiRequest(checkEndpoint, {
              method: 'POST',
              body: JSON.stringify({ force: opts.force }),
              signal: controller.signal,
            }).catch((checkErr) => {
              if (
                opts.force ||
                controller.signal.aborted ||
                (checkErr instanceof Error && checkErr.name === 'AbortError')
              ) {
                throw checkErr;
              }
              return null;
            }),
          ]);

          if (controller.signal.aborted || !mountedRef.current || seq !== requestSeqRef.current) {
            return;
          }

          setDeployStatus(statusRes);
          if (statusRes?.availableSnapshots?.length > 0 && !selectedSnapshotDir) {
            setSelectedSnapshotDir(statusRes.availableSnapshots[0].snapshotDir || '');
          }

          const runningDiskJob: PersistentDeployJob | null =
            statusRes?.activeJob &&
            (statusRes.activeJob.status === 'PENDING' || statusRes.activeJob.status === 'RUNNING')
              ? statusRes.activeJob
              : null;

          if (runningDiskJob) {
            setActiveJob(runningDiskJob);
            setDeployRunning(true);
            setDeployProgressOpen(true);
            setDeployProgressStatus('RUNNING');
            setDeployProgressStep(runningDiskJob.currentStepLabelThai || 'กำลังอัปเดต Application...');
            setDeployProgressPercent(runningDiskJob.progressPercent ?? null);
          } else if (statusRes?.latestJob && !activeJob) {
            setActiveJob(statusRes.latestJob);
          }

          if (checkRes) {
            setCheckResult(checkRes);
            const forwardCandidates: any[] = Array.isArray(checkRes.eligibleForwardCandidates)
              ? checkRes.eligibleForwardCandidates
              : [];
            const preferredForwardId =
              checkRes.approvedUpdateCandidate?.id ||
              checkRes.latestApprovedRelease?.id ||
              forwardCandidates[0]?.id ||
              '';
            setSelectedApprovedReleaseId((prev) => {
              if (prev && forwardCandidates.some((c: any) => c.id === prev)) return prev;
              return preferredForwardId;
            });
            if (checkRes.readiness) {
              setReadiness(checkRes.readiness);
            }
            if (
              checkRes.githubReachable === false &&
              (checkRes.githubErrorCode === 'GITHUB_RATE_LIMITED' ||
                checkRes.githubErrorCode === 'GITHUB_UNAUTHORIZED' ||
                checkRes.githubErrorCode === 'GITHUB_NOT_FOUND')
            ) {
              setTokenPanelOpen(true);
            }
            onNotificationChangeRef.current?.({
              hasUpdate: Boolean(checkRes.approvedUpdateAvailable),
              label: checkRes.statusLabelThai,
              githubReachable: checkRes.githubReachable,
            });
          } else {
            const statusCandidates: any[] = Array.isArray(statusRes?.eligibleForwardCandidates)
              ? statusRes.eligibleForwardCandidates
              : [];
            const preferredStatusId =
              statusRes?.approvedUpdateCandidate?.id ||
              statusRes?.latestApprovedRelease?.id ||
              statusCandidates[0]?.id ||
              '';
            setSelectedApprovedReleaseId((prev) => {
              if (prev && statusCandidates.some((c: any) => c.id === prev)) return prev;
              return preferredStatusId;
            });
            const readRes = await apiRequest<DeploymentReadinessReport>('/deployment/readiness', {
              signal: controller.signal,
            }).catch(() => null);
            if (controller.signal.aborted || !mountedRef.current || seq !== requestSeqRef.current) {
              return;
            }
            if (readRes) setReadiness(readRes);
          }

          if (opts.showToastOnResult && checkRes) {
            if (!checkRes.githubReachable) {
              showToast({
                type: 'error',
                title: checkRes.statusLabelThai || 'เชื่อมต่อ GitHub ไม่สำเร็จ',
                message: checkRes.githubError || 'ไม่สามารถดึงข้อมูลจาก GitHub ได้ในขณะนี้',
              });
            } else if (checkRes.pendingMigrations?.length > 0) {
              showToast({
                type: 'warning',
                title: 'เวอร์ชันนี้มีการปรับปรุงโครงสร้างฐานข้อมูล',
                message: 'เวอร์ชันนี้ต้องมีการปรับปรุงโครงสร้างฐานข้อมูล กรุณาติดต่อผู้ดูแลระบบก่อนอัปเดต',
              });
            } else if (checkRes.approvedUpdateAvailable && checkRes.approvedUpdateCandidate) {
              showToast({
                type: 'info',
                title: 'พบเวอร์ชันใหม่ที่ผ่านการอนุมัติแล้ว',
                message: `${checkRes.approvedUpdateCandidate.releaseTag} (${String(checkRes.approvedUpdateCandidate.commitSha || '').slice(0, 8)})`,
              });
            } else if (checkRes.hasUpdates) {
              showToast({
                type: 'info',
                title: 'GitHub มี Commit ใหม่ (แสดงข้อมูลอ้างอิงเท่านั้น)',
                message: 'ยังไม่มีรุ่นที่ผ่านการอนุมัติใหม่กว่าปัจจุบันใน approved-releases.json',
              });
            } else {
              showToast({
                type: 'success',
                title: checkRes.statusLabelThai || 'ตรวจสอบเวอร์ชันเรียบร้อย',
                message: `ตรวจสอบล่าสุดเมื่อ ${formatThaiDateTime(checkRes.checkedAt)}`,
              });
            }
          }
        } catch (err) {
          if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
            return;
          }
          if (!mountedRef.current || seq !== requestSeqRef.current) {
            return;
          }
          if (err instanceof ApiClientError) {
            setError({ code: err.code, message: err.message });
          } else {
            setError({
              message: opts.isInitial
                ? 'ไม่สามารถโหลดข้อมูลศูนย์อัปเดตระบบได้'
                : 'เกิดข้อผิดพลาดขณะตรวจสอบเวอร์ชันจาก GitHub',
            });
          }
        } finally {
          if (inFlightCheckRef.current === task) {
            inFlightCheckRef.current = null;
            inFlightForceRef.current = false;
          }
          if (activeControllerRef.current === controller) {
            activeControllerRef.current = null;
          }
          if (mountedRef.current && seq === requestSeqRef.current) {
            setLoading(false);
            setCheckingUpdates(false);
          }
        }
      })();

      inFlightCheckRef.current = task;
      return task;
    },
    [showToast]
  );

  const startDetachedJobPolling = useCallback(
    (jobId: string, isRollback = false) => {
      if (!jobId || !mountedRef.current) return;
      if (pollingJobIdRef.current === jobId) return;

      stopJobPolling();
      pollingJobIdRef.current = jobId;
      let reconnectAttempts = 0;

      const pollOnce = async () => {
        if (!mountedRef.current || pollingJobIdRef.current !== jobId) return;
        const controller = new AbortController();
        pollControllerRef.current = controller;

        try {
          const progressRes = await apiRequest<any>(
            `/deployment/progress?jobId=${encodeURIComponent(jobId)}`,
            { signal: controller.signal }
          );
          if (!mountedRef.current || controller.signal.aborted || pollingJobIdRef.current !== jobId) {
            return;
          }

          // Backend reachable — clear reconnection banner
          reconnectAttempts = 0;
          setReconnectingRestart(false);

          const job: PersistentDeployJob | null = progressRes?.job || null;
          if (job) {
            setActiveJob(job);
            setDeployProgressStep(
              job.currentStepLabelThai ||
                (isRollback ? 'กำลังย้อนกลับ Application...' : 'กำลังอัปเดต Application...')
            );
            setDeployProgressPercent(typeof job.progressPercent === 'number' ? job.progressPercent : null);

            if (job.status === 'PENDING' || job.status === 'RUNNING') {
              pollTimeoutRef.current = setTimeout(() => {
                void pollOnce();
              }, 2000);
              return;
            }

            // Terminal job state reached!
            stopJobPolling();
            setDeployRunning(false);
            setRollbackRunning(false);

            if (job.status === 'SUCCESS' || job.status === 'NO_CHANGES') {
              const successMsg =
                job.status === 'NO_CHANGES'
                  ? 'เป็นเวอร์ชันล่าสุดแล้ว (ไม่มีการเปลี่ยนแปลงเพิ่มเติม)'
                  : isRollback
                    ? 'ย้อนกลับ Application ไปยังเวอร์ชันก่อนหน้าสำเร็จแล้ว (ไม่แตะต้องฐานข้อมูล)'
                    : 'อัปเดต Application และตรวจสอบ Health Check สำเร็จเรียบร้อยแล้ว';
              setDeployProgressStatus('SUCCESS');
              setDeployProgressPercent(100);
              setDeployProgressStep(successMsg);
              setDeployResult({
                status: job.status,
                exitCode: 0,
                backupDir: job.snapshotDir || job.rollbackSnapshotDir || null,
                output: (job.logTail || []).join('\n'),
                message: successMsg,
              });
              setNotice(successMsg);
              showToast({
                type: 'success',
                title: isRollback ? 'ย้อนกลับ Application สำเร็จ' : 'อัปเดตระบบสำเร็จ',
                message: successMsg,
              });
              await runVersionCheck({ force: false, showToastOnResult: false, isInitial: false });
              return;
            }

            // FAILED or ROLLED_BACK
            const failMsg =
              job.errorMessage ||
              (job.rolledBack
                ? 'การอัปเดตล้มเหลว แต่ระบบย้อนกลับ Application รุ่นเดิมอัตโนมัติแล้ว (ฐานข้อมูลไม่ถูกกระทบ)'
                : 'การดำเนินการไม่สำเร็จ กรุณาตรวจสอบ Log');
            setDeployProgressStatus('FAILED');
            setDeployProgressStep(
              job.rolledBack
                ? 'ไม่สำเร็จ — ย้อนกลับ Application รุ่นเดิมอัตโนมัติแล้ว'
                : `ไม่สำเร็จที่ขั้นตอน: ${job.currentStepName}`
            );
            setDeployProgressError(failMsg);
            setDeployResult({
              status: job.status,
              exitCode: 1,
              error: job.errorCode || 'DEPLOYMENT_FAILED',
              diagnostic: progressRes?.diagnostic || null,
              backupDir: job.snapshotDir || null,
              output: (job.logTail || []).join('\n'),
              message: failMsg,
            });
            setError({ code: job.errorCode || 'DEPLOYMENT_FAILED', message: failMsg });
            showToast({
              type: 'error',
              title: job.rolledBack ? 'อัปเดตไม่สำเร็จ (ย้อนกลับ Application แล้ว)' : 'อัปเดตระบบไม่สำเร็จ',
              message: failMsg,
            });
            await runVersionCheck({ force: false, showToastOnResult: false, isInitial: false });
            return;
          }

          // Fallback if job object wasn't returned yet
          if (progressRes?.inProgress) {
            pollTimeoutRef.current = setTimeout(() => {
              void pollOnce();
            }, 2000);
          } else {
            stopJobPolling();
            setDeployRunning(false);
            setRollbackRunning(false);
          }
        } catch (err) {
          if (!mountedRef.current || controller.signal.aborted || pollingJobIdRef.current !== jobId) {
            return;
          }
          // Transient network/502/503/504 during Sam_Att service restart -> keep waiting calmly!
          const isTransientRestartErr =
            !(err instanceof ApiClientError) ||
            err.status === 0 ||
            err.status === 502 ||
            err.status === 503 ||
            err.status === 504;

          if (isTransientRestartErr && reconnectAttempts < 90) {
            reconnectAttempts++;
            setReconnectingRestart(true);
            setDeployProgressStatus('RUNNING');
            setDeployProgressStep('กำลังเริ่มต้นระบบเวอร์ชันใหม่ กรุณารอสักครู่');
            pollTimeoutRef.current = setTimeout(() => {
              void pollOnce();
            }, 2000);
            return;
          }

          stopJobPolling();
          setReconnectingRestart(false);
          setDeployRunning(false);
          setRollbackRunning(false);
          const msg =
            err instanceof ApiClientError
              ? err.message
              : 'ขาดการเชื่อมต่อกับเซิร์ฟเวอร์เกินกำหนด กรุณาตรวจสอบสถานะบริการ Sam_Att';
          setDeployProgressStatus('FAILED');
          setDeployProgressError(msg);
          setError({ message: msg });
        }
      };

      void pollOnce();
    },
    [runVersionCheck, showToast, stopJobPolling]
  );

  // Resume polling automatically ONLY if backend explicitly reported an active PENDING/RUNNING job
  useEffect(() => {
    const diskJob = deployStatus?.activeJob as PersistentDeployJob | null | undefined;
    if (
      diskJob?.jobId &&
      (diskJob.status === 'PENDING' || diskJob.status === 'RUNNING') &&
      pollingJobIdRef.current !== diskJob.jobId
    ) {
      startDetachedJobPolling(diskJob.jobId, diskJob.jobType === 'APP_ROLLBACK');
    }
  }, [deployStatus?.activeJob, startDetachedJobPolling]);

  const loadInitialData = useCallback(async () => {
    return runVersionCheck({ force: false, showToastOnResult: false, isInitial: true });
  }, [runVersionCheck]);

  useEffect(() => {
    mountedRef.current = true;
    void loadInitialData();
    return () => {
      mountedRef.current = false;
      activeControllerRef.current?.abort();
      activeControllerRef.current = null;
      inFlightCheckRef.current = null;
      inFlightForceRef.current = false;
      stopJobPolling();
    };
  }, [loadInitialData, stopJobPolling]);

  async function handleRecheckVersion() {
    await runVersionCheck({ force: true, showToastOnResult: true, isInitial: false });
  }

  async function handleSaveGitHubToken(e: React.FormEvent) {
    e.preventDefault();
    setTokenFormError(null);
    const trimmed = tokenInput.trim();
    if (!trimmed) {
      setTokenFormError('กรุณากรอก GITHUB_TOKEN (เช่น ghp_... หรือ github_pat_...) ก่อนบันทึก');
      return;
    }
    setSavingToken(true);
    try {
      const res = await apiRequest<any>('/deployment/github-token', {
        method: 'POST',
        body: JSON.stringify({ token: trimmed }),
      });
      if (!mountedRef.current) return;
      setTokenInput('');
      setShowTokenInput(false);
      setDeployStatus((prev: any) => ({
        ...(prev || {}),
        tokenConfigured: Boolean(res.tokenConfigured),
        tokenMaskedHint: res.tokenMaskedHint || null,
        envFileExists: true,
      }));
      if (res.checkResult) {
        setCheckResult(res.checkResult);
        onNotificationChangeRef.current?.({
          hasUpdate: Boolean(res.checkResult.hasUpdates),
          label: res.checkResult.statusLabelThai,
          githubReachable: res.checkResult.githubReachable,
        });
      }
      if (res.readiness) {
        setReadiness(res.readiness);
      }

      if (res.checkResult?.githubReachable) {
        setNotice(res.message || 'บันทึก GITHUB_TOKEN และเชื่อมต่อ GitHub สำเร็จแล้ว');
        setTokenPanelOpen(false);
        showToast({
          type: 'success',
          title: 'บันทึก GITHUB_TOKEN สำเร็จ',
          message: 'โหลดค่าใหม่และเชื่อมต่อ GitHub API เรียบร้อยแล้ว (โควตา 5,000 ครั้ง/ชั่วโมง)',
        });
      } else {
        setTokenFormError(
          res.checkResult?.githubError ||
            'บันทึก GITHUB_TOKEN ลงไฟล์ .env แล้ว แต่การเชื่อมต่อ GitHub ยังไม่สำเร็จ'
        );
        showToast({
          type: 'warning',
          title: 'บันทึก Token แล้ว แต่ยังเชื่อมต่อ GitHub ไม่ผ่าน',
          message: res.checkResult?.statusLabelThai || 'กรุณาตรวจสอบ Token หรือเครือข่ายเซิร์ฟเวอร์',
        });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiClientError) {
        setTokenFormError(err.message);
        showToast({ type: 'error', title: 'ไม่สามารถบันทึก GITHUB_TOKEN ได้', message: err.message });
      } else {
        setTokenFormError('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์เพื่อบันทึก GITHUB_TOKEN ได้');
      }
    } finally {
      if (mountedRef.current) {
        setSavingToken(false);
      }
    }
  }

  async function handleClearGitHubToken() {
    setTokenFormError(null);
    setSavingToken(true);
    try {
      const res = await apiRequest<any>('/deployment/github-token', {
        method: 'POST',
        body: JSON.stringify({ clear: true }),
      });
      if (!mountedRef.current) return;
      setTokenInput('');
      setShowTokenInput(false);
      setDeployStatus((prev: any) => ({
        ...(prev || {}),
        tokenConfigured: false,
        tokenMaskedHint: null,
      }));
      if (res.checkResult) {
        setCheckResult(res.checkResult);
        onNotificationChangeRef.current?.({
          hasUpdate: Boolean(res.checkResult.hasUpdates),
          label: res.checkResult.statusLabelThai,
          githubReachable: res.checkResult.githubReachable,
        });
      }
      if (res.readiness) {
        setReadiness(res.readiness);
      }
      setNotice('ล้างค่า GITHUB_TOKEN จากไฟล์ .env เรียบร้อยแล้ว (สลับกลับเป็นโหมดสาธารณะ 60 ครั้ง/ชั่วโมง)');
      showToast({
        type: 'info',
        title: 'ล้างค่า GITHUB_TOKEN แล้ว',
        message: 'ระบบใช้การตรวจสอบแบบไม่ระบุตัวตน (เฉพาะ Public Repository)',
      });
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiClientError) {
        setTokenFormError(err.message);
      } else {
        setTokenFormError('ไม่สามารถล้างค่า GITHUB_TOKEN ได้');
      }
    } finally {
      if (mountedRef.current) {
        setSavingToken(false);
      }
    }
  }

  async function executeSafeDeployment() {
    if (!deployImpactAck || !deployConfirmPassword.trim()) {
      setError({
        code: 'PASSWORD_CONFIRMATION_REQUIRED',
        message: 'กรุณายืนยันการรับทราบผลกระทบและกรอกรหัสผ่าน ADMIN ก่อนเริ่มอัปเดต',
      });
      return;
    }

    const submittedPassword = deployConfirmPassword;
    const submittedImpactAck = deployImpactAck;
    const forwardPool: any[] = Array.isArray(checkResult?.eligibleForwardCandidates)
      ? checkResult.eligibleForwardCandidates
      : Array.isArray(deployStatus?.eligibleForwardCandidates)
        ? deployStatus.eligibleForwardCandidates
        : [];
    const useApprovedWorkerQueue = Boolean(
      selectedApprovedReleaseId && forwardPool.some((r: any) => r.id === selectedApprovedReleaseId)
    );

    setDeployConfirmPassword('');
    setDeployImpactAck(false);
    setDeployRunning(true);
    setDeployConfirmOpen(false);
    setDeployProgressOpen(true);
    setDeployProgressStatus('RUNNING');
    setDeployProgressPercent(5);
    setDeployProgressError(null);
    setReconnectingRestart(false);
    setDeployProgressStep(
      useApprovedWorkerQueue
        ? 'กำลังส่งคำขออัปเดตไปยัง Update Worker (รุ่นที่ผ่านการอนุมัติแล้ว)...'
        : 'กำลังเริ่มต้นการอัปเดต Application 8 ขั้นตอน (ไม่แตะต้องฐานข้อมูลและ .env)...'
    );
    setError(null);
    setNotice(null);

    try {
      const res = await apiRequest<any>(
        useApprovedWorkerQueue ? '/deployment/request-update' : '/deployment/run-bat',
        {
          method: 'POST',
          body: JSON.stringify(
            useApprovedWorkerQueue
              ? {
                  approvedReleaseId: selectedApprovedReleaseId,
                  confirmPassword: submittedPassword,
                  impactAcknowledged: submittedImpactAck,
                }
              : {
                  confirmRun: true,
                  confirmPassword: submittedPassword,
                  impactAcknowledged: submittedImpactAck,
                }
          ),
        }
      );

      if (res.job) {
        setActiveJob(res.job);
      }

      // Detached Windows execution (HTTP 202) -> survive Sam_Att restart via polling!
      if (res.detached || res.status === 'RUNNING' || res.status === 'PENDING') {
        const jobId = res.jobId || res.job?.jobId;
        if (jobId) {
          startDetachedJobPolling(jobId, false);
          return;
        }
      }

      // Synchronous completion (e.g. test double or instant finish)
      setDeployResult(res);
      setDeployProgressStatus('SUCCESS');
      setDeployProgressPercent(100);
      setDeployProgressStep(res.message || 'อัปเดต Application และตรวจสอบ Health Check สำเร็จ');
      setNotice(
        `${res.message || 'อัปเดต Application สำเร็จ'}${res.snapshotDir || res.backupDir ? ` · Snapshot: ${res.snapshotDir || res.backupDir}` : ''}`
      );
      showToast({
        type: 'success',
        title: 'อัปเดต Application สำเร็จ',
        message: 'สำรอง Snapshot อัปเดตซอร์สโค้ด และตรวจสอบ Health Check เรียบร้อยแล้ว',
      });
      setDeployRunning(false);
      await loadInitialData();
    } catch (err) {
      setDeployRunning(false);
      if (err instanceof ApiClientError) {
        const body = err.data as any;
        if (body?.job) {
          setActiveJob(body.job);
        }
        setDeployResult({
          status: 'FAILED',
          error: err.code,
          exitCode: body?.exitCode ?? 1,
          diagnostic: body?.diagnostic || null,
          output: body?.output || '',
          errorOutput: body?.errorOutput || '',
          backupDir: body?.snapshotDir || body?.backupDir || null,
          message: err.message,
        });
        setDeployProgressStatus('FAILED');
        setDeployProgressStep(
          body?.diagnostic?.failedStepName
            ? `ล้มเหลวที่ขั้นตอน ${body.diagnostic.failedStepName} (${body.diagnostic.errorCode})`
            : 'การอัปเดตระบบไม่สำเร็จ'
        );
        setDeployProgressError(err.message);
        setError({ code: err.code, message: err.message });
        showToast({ type: 'error', title: 'อัปเดตระบบไม่สำเร็จ', message: err.message });
        await loadInitialData();
      } else {
        setDeployProgressStatus('FAILED');
        setDeployProgressStep('การอัปเดตระบบไม่สำเร็จ');
        setDeployProgressError('เกิดข้อผิดพลาดขณะเชื่อมต่อเซิร์ฟเวอร์อัปเดต');
        setError({ message: 'เกิดข้อผิดพลาดขณะสั่งอัปเดตระบบ' });
      }
    }
  }

  async function executeAppRollback() {
    if (!rollbackImpactAck || !rollbackConfirmPassword.trim()) {
      setError({
        code: 'PASSWORD_CONFIRMATION_REQUIRED',
        message: 'กรุณายืนยันการรับทราบผลกระทบและกรอกรหัสผ่าน ADMIN ก่อนย้อนกลับเวอร์ชัน',
      });
      return;
    }

    const submittedPassword = rollbackConfirmPassword;
    const submittedImpactAck = rollbackImpactAck;
    setRollbackConfirmPassword('');
    setRollbackImpactAck(false);
    setRollbackRunning(true);
    setDeployRunning(true);
    setRollbackConfirmOpen(false);
    setDeployProgressOpen(true);
    setDeployProgressStatus('RUNNING');
    setDeployProgressPercent(10);
    setDeployProgressError(null);
    setReconnectingRestart(false);
    setDeployProgressStep('กำลังเริ่มต้นการย้อนกลับ Application (ไม่แตะต้องฐานข้อมูล MySQL และ .env)...');
    setError(null);
    setNotice(null);

    try {
      const res = await apiRequest<any>('/deployment/rollback-app', {
        method: 'POST',
        body: JSON.stringify({
          confirmRollback: true,
          snapshotDir: selectedSnapshotDir || undefined,
          confirmPassword: submittedPassword,
          impactAcknowledged: submittedImpactAck,
        }),
      });

      if (res.job) {
        setActiveJob(res.job);
      }

      if (res.detached || res.status === 'RUNNING' || res.status === 'PENDING') {
        const jobId = res.jobId || res.job?.jobId;
        if (jobId) {
          startDetachedJobPolling(jobId, true);
          return;
        }
      }

      setDeployResult(res);
      setDeployProgressStatus('SUCCESS');
      setDeployProgressPercent(100);
      setDeployProgressStep(res.message || 'ย้อนกลับ Application สำเร็จแล้ว');
      setNotice(res.message || 'ย้อนกลับ Application ไปยังเวอร์ชันก่อนหน้าสำเร็จแล้ว (ไม่แตะต้องฐานข้อมูล)');
      showToast({
        type: 'success',
        title: 'ย้อนกลับ Application สำเร็จ',
        message: 'กู้คืน dist/ และซอร์สโค้ดพร้อมตรวจ Health Check เรียบร้อยแล้ว',
      });
      setRollbackRunning(false);
      setDeployRunning(false);
      await loadInitialData();
    } catch (err) {
      setRollbackRunning(false);
      setDeployRunning(false);
      if (err instanceof ApiClientError) {
        setDeployProgressStatus('FAILED');
        setDeployProgressStep('การย้อนกลับ Application ไม่สำเร็จ');
        setDeployProgressError(err.message);
        setError({ code: err.code, message: err.message });
        showToast({ type: 'error', title: 'ย้อนกลับ Application ไม่สำเร็จ', message: err.message });
      } else {
        setDeployProgressStatus('FAILED');
        setDeployProgressError('เกิดข้อผิดพลาดขณะสั่งย้อนกลับ Application');
        setError({ message: 'เกิดข้อผิดพลาดขณะสั่งย้อนกลับ Application' });
      }
    }
  }

  async function handleCopyLogs(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      showToast({
        type: 'success',
        title: 'คัดลอก Log แล้ว',
        message: 'คัดลอกบันทึกการทำงาน (ที่ปกปิดรหัสผ่านแล้ว) ลงคลิปบอร์ดเรียบร้อย',
      });
    } catch {
      showToast({
        type: 'warning',
        title: 'ไม่สามารถคัดลอกอัตโนมัติได้',
        message: 'กรุณาเลือกข้อความ Log เพื่อคัดลอกด้วยตนเอง',
      });
    }
  }

  function handleClickUpdateButton() {
    if (!canRunUpdate) return;
    setDeployConfirmOpen(true);
  }

  const repository = checkResult?.repository || deployStatus?.repository || 'jk9krnvb6g-ai/Sam_Att-V2-Standalone';
  const repositoryUrl = checkResult?.repositoryUrl || deployStatus?.repositoryUrl || `https://github.com/${repository}`;
  const branch = checkResult?.branch || deployStatus?.branch || 'main';
  const installedRelease = checkResult?.installedRelease || deployStatus?.installedRelease || null;
  const installedVersion =
    installedRelease?.version || checkResult?.installedVersion || deployStatus?.installedVersion || '2.0.0';
  const latestVersion = checkResult?.latestVersion || null;
  const currentCommitSha =
    installedRelease?.commitSha && installedRelease.commitSha !== 'unknown'
      ? installedRelease.commitSha
      : checkResult?.currentCommit || deployStatus?.currentCommit || 'unknown';
  const currentCommitShort =
    installedRelease?.commitShort && installedRelease.commitShort !== 'unknown'
      ? installedRelease.commitShort
      : checkResult?.currentCommitShort || deployStatus?.currentCommitShort || 'unknown';
  const targetCommitSha = checkResult?.targetCommit || currentCommitSha;
  const targetCommitShort = checkResult?.targetCommitShort || currentCommitShort;
  const updateStatus: string | undefined = checkResult?.status;
  const statusBadge = getStatusBadgeProps(updateStatus);
  const changelog: ThaiChangelogResult | null = checkResult?.changelog || null;
  const pendingMigrations: string[] = checkResult?.pendingMigrations || [];
  const pendingMigrationDetails: any[] = checkResult?.pendingMigrationDetails || [];
  const checksumMismatches: any[] = checkResult?.checksumMismatches || [];
  const schemaDrift = checkResult?.schemaDrift || null;
  const approvedPolicy = checkResult?.approvedPolicy || deployStatus?.approvedPolicy || null;
  const approvedReleases: any[] = Array.isArray(approvedPolicy?.approvedReleases)
    ? approvedPolicy.approvedReleases
    : [];
  const releaseSelection = checkResult?.releaseSelection || deployStatus?.releaseSelection || null;
  const approvedUpdateCandidate =
    checkResult?.approvedUpdateCandidate ??
    checkResult?.latestApprovedRelease ??
    deployStatus?.approvedUpdateCandidate ??
    deployStatus?.latestApprovedRelease ??
    null;
  const approvedUpdateAvailable: boolean = Boolean(
    checkResult?.approvedUpdateAvailable ??
      deployStatus?.approvedUpdateAvailable ??
      Boolean(approvedUpdateCandidate)
  );
  const eligibleForwardCandidates: any[] = Array.isArray(checkResult?.eligibleForwardCandidates)
    ? checkResult.eligibleForwardCandidates
    : Array.isArray(deployStatus?.eligibleForwardCandidates)
      ? deployStatus.eligibleForwardCandidates
      : [];
  const historicalApprovedReleases: any[] = Array.isArray(checkResult?.historicalApprovedReleases)
    ? checkResult.historicalApprovedReleases
    : Array.isArray(deployStatus?.historicalApprovedReleases)
      ? deployStatus.historicalApprovedReleases
      : [];
  const installedReleaseApproval =
    checkResult?.installedReleaseApproval || deployStatus?.installedReleaseApproval || null;
  const informationalLatest =
    checkResult?.informationalLatest || deployStatus?.informationalLatest || null;
  const updateWorkerQueue = checkResult?.updateWorker || deployStatus?.updateWorker || null;
  const hasChecksumMismatch = checksumMismatches.length > 0;
  const hasDbSchemaBlock = pendingMigrations.length > 0 || hasChecksumMismatch;
  const historyRows: any[] = deployStatus?.history || [];
  const availableSnapshots: AppSnapshotInfo[] = deployStatus?.availableSnapshots || [];
  const rollbackAvailable = Boolean(deployStatus?.rollbackAvailable && availableSnapshots.length > 0);
  const snapshotRoot =
    checkResult?.backupPolicy?.defaultBackupRoot ||
    deployStatus?.snapshotRootPolicy ||
    'D:\\Backups\\Sam_Att';

  const isAlreadyUpToDate =
    updateStatus === 'UP_TO_DATE' ||
    releaseSelection?.selectionStatus === 'UP_TO_DATE' ||
    Boolean(
      checkResult &&
        checkResult.githubReachable === true &&
        !checkResult.hasUpdates &&
        !approvedUpdateAvailable &&
        !hasDbSchemaBlock &&
        currentCommitSha !== 'unknown' &&
        targetCommitSha !== 'unknown' &&
        currentCommitSha === targetCommitSha
    );

  const blockingReasons = useMemo(() => {
    if (!readiness || !Array.isArray(readiness.checks)) return [];
    return readiness.checks.filter((c) => c.status === 'FAIL' && c.blocking);
  }, [readiness]);

  const webUpdateEnabled: boolean = Boolean(
    checkResult?.webUpdateEnabled ?? deployStatus?.webUpdateEnabled
  );
  const manualUpdateCommand: string =
    checkResult?.manualUpdateCommand || deployStatus?.manualUpdateCommand || '.\\Update.ps1';
  const manualRollbackCommand: string =
    checkResult?.manualRollbackCommand || deployStatus?.manualRollbackCommand || '.\\Update.ps1 -Rollback';

  const installationIdentity =
    checkResult?.installationIdentity || deployStatus?.installationIdentity || null;
  const manifestStatus: string =
    installationIdentity?.manifestStatus ||
    checkResult?.manifestStatus ||
    deployStatus?.manifestStatus ||
    'VALID';
  const identityValid: boolean =
    installationIdentity?.identityValid !== undefined
      ? Boolean(installationIdentity.identityValid)
      : true;
  const workerHeartbeat = checkResult?.workerHeartbeat || deployStatus?.workerHeartbeat || null;
  const lastKnownGood = checkResult?.lastKnownGood || deployStatus?.lastKnownGood || null;
  const releaseComparison = checkResult?.releaseComparison || null;

  const hasOrderingUnprovable = releaseSelection?.selectionStatus === 'ORDERING_UNPROVABLE';
  const hasPolicyError = approvedPolicy?.policyValid === false;
  const modeStatus =
    checkResult?.modeStatus ?? deployStatus?.modeStatus ?? readiness?.modeStatus ?? null;
  const artifactDelivery =
    checkResult?.artifactDelivery ??
    deployStatus?.artifactDelivery ??
    readiness?.artifactDelivery ??
    modeStatus?.artifactDelivery ??
    null;

  const manualUpdateDisabledReasons: string[] = useMemo(() => {
    const backendReasons: string[] = Array.isArray(checkResult?.manualUpdateDisabledReasons)
      ? checkResult.manualUpdateDisabledReasons
      : Array.isArray(modeStatus?.modeB_ManualWebUpdate?.blockingReasons)
        ? modeStatus.modeB_ManualWebUpdate.blockingReasons
        : Array.isArray(deployStatus?.manualUpdateDisabledReasons)
          ? deployStatus.manualUpdateDisabledReasons
          : [];
    if (backendReasons.length > 0) {
      return backendReasons;
    }
    const derived = blockingReasons.map((b) => `${b.label}: ${b.detail}`);
    if (hasPolicyError && approvedPolicy?.policyError) {
      derived.push(approvedPolicy.policyError);
    }
    if (hasOrderingUnprovable) {
      derived.push('ORDERING_UNPROVABLE: ไม่สามารถพิสูจน์ลำดับ Commit เทียบกับรุ่นปัจจุบันได้');
    }
    if (!approvedUpdateAvailable && !hasDbSchemaBlock) {
      derived.push(
        isAlreadyUpToDate
          ? 'เครื่องทำงานบนรุ่นล่าสุดแล้ว (ไม่มีรุ่นใหม่กว่าให้ติดตั้ง)'
          : 'ยังไม่มีรุ่นใหม่กว่าปัจจุบันที่ผ่านการอนุมัติใน approved-releases.json'
      );
    }
    return derived;
  }, [
    approvedPolicy?.policyError,
    approvedUpdateAvailable,
    blockingReasons,
    checkResult?.manualUpdateDisabledReasons,
    deployStatus?.manualUpdateDisabledReasons,
    hasDbSchemaBlock,
    hasOrderingUnprovable,
    hasPolicyError,
    isAlreadyUpToDate,
    modeStatus?.modeB_ManualWebUpdate?.blockingReasons,
  ]);

  const modeBPolicyAllowed =
    modeStatus?.modeB_ManualWebUpdate !== undefined
      ? Boolean(modeStatus.modeB_ManualWebUpdate.enabled)
      : Boolean(readiness?.canDeploy);

  const canRunUpdate =
    webUpdateEnabled &&
    identityValid &&
    !hasPolicyError &&
    !hasOrderingUnprovable &&
    approvedUpdateAvailable &&
    eligibleForwardCandidates.length > 0 &&
    Boolean(readiness?.canDeploy) &&
    modeBPolicyAllowed &&
    !isAlreadyUpToDate &&
    !hasDbSchemaBlock &&
    !deployRunning &&
    !Boolean(deployStatus?.inProgress);

  const diagnostic: DeploymentFailureDiagnostic | null = deployResult?.diagnostic || null;

  const tokenConfigured: boolean = Boolean(
    checkResult?.tokenConfigured ?? deployStatus?.tokenConfigured
  );
  const tokenMaskedHint: string | null =
    checkResult?.tokenMaskedHint ?? deployStatus?.tokenMaskedHint ?? null;
  const rateLimit = checkResult?.rateLimit || null;

  const displayedSteps: PersistentDeployStep[] =
    activeJob?.steps && activeJob.steps.length > 0 ? activeJob.steps : DEFAULT_8_STEPS_DISPLAY;

  const canonical9Stages: Canonical9StageItem[] =
    (deployStatus?.canonical9Stages && deployStatus.canonical9Stages.length === 9
      ? deployStatus.canonical9Stages
      : DEFAULT_CANONICAL_9_STAGES_THAI) as Canonical9StageItem[];

  const displayedLogText = useMemo(() => {
    if (activeJob?.logTail && activeJob.logTail.length > 0) {
      return activeJob.logTail.join('\n');
    }
    if (deployResult && (deployResult.output || deployResult.errorOutput)) {
      return [deployResult.output, deployResult.errorOutput].filter(Boolean).join('\n--- STDERR ---\n');
    }
    return '';
  }, [activeJob?.logTail, deployResult]);

  const primaryUpdateButtonLabel = deployRunning
    ? 'กำลังอัปเดตระบบ...'
    : isAlreadyUpToDate
      ? 'เป็นเวอร์ชันล่าสุดแล้ว'
      : hasDbSchemaBlock
        ? 'ต้องปรับปรุง DB ก่อนอัปเดต'
        : hasOrderingUnprovable
          ? 'ไม่สามารถพิสูจน์ลำดับ Commit ได้'
          : !approvedUpdateAvailable
            ? 'ยังไม่มีรุ่นอัปเดตที่ผ่านการอนุมัติ'
            : 'อัปเดตระบบ';

  return (
    <div className="space-y-6">
      {!embedded && (
        <PageHeader
          category="ระบบและผู้ดูแล"
          title="ศูนย์อัปเดตระบบ (GitHub Update Center)"
          subtitle="อัปเดต Application จาก GitHub ผ่านหน้าเว็บแบบ 8 ขั้นตอน (ไม่แตะต้องฐานข้อมูล MySQL หรือ .env พร้อม Snapshot และ App Rollback)"
          actions={
            <>
              <PageHelpAction guideKey="deployment" userRole={userRole} onNavigate={onNavigate} />
              <button
                type="button"
                disabled={checkingUpdates || deployRunning}
                onClick={handleRecheckVersion}
                className="ent-btn-secondary"
              >
                <RefreshCw
                  className={`w-4 h-4 ${checkingUpdates ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>{checkingUpdates ? 'กำลังตรวจสอบ...' : 'ตรวจสอบเวอร์ชันล่าสุดใหม่'}</span>
              </button>
              <button
                type="button"
                disabled={!canRunUpdate}
                onClick={handleClickUpdateButton}
                title={
                  isAlreadyUpToDate
                    ? 'ระบบเป็นเวอร์ชันล่าสุดแล้ว'
                    : hasDbSchemaBlock
                      ? 'เวอร์ชันนี้ต้องมีการปรับปรุงโครงสร้างฐานข้อมูล กรุณาติดต่อผู้ดูแลระบบก่อนอัปเดต'
                      : !canRunUpdate && blockingReasons.length > 0
                        ? `ยังไม่พร้อมอัปเดต: ${blockingReasons[0].label}`
                        : 'เริ่มขั้นตอนอัปเดต Application 8 ขั้นตอน'
                }
                className="ent-btn-primary"
              >
                {hasDbSchemaBlock ? (
                  <Lock className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Rocket className="w-4 h-4" aria-hidden="true" />
                )}
                <span>{primaryUpdateButtonLabel}</span>
              </button>
            </>
          }
        />
      )}

      <ErrorBanner error={error} onRetry={handleRecheckVersion} />
      <NotificationBanner message={notice} onClose={() => setNotice(null)} />

      <div
        data-testid="workspace-g-tabs"
        role="tablist"
        aria-label="ศูนย์บำรุงรักษา อัปเดต สำรองข้อมูล และสุขภาพระบบ"
        className="ent-tab-bar"
      >
        <button
          type="button"
          role="tab"
          aria-selected={workspaceGTab === 'UPDATES'}
          onClick={() => setWorkspaceGTab('UPDATES')}
          className={`ent-tab-btn whitespace-nowrap ${
            workspaceGTab === 'UPDATES' ? 'ent-tab-btn-active' : ''
          }`}
        >
          1. เวอร์ชันและ Pipeline อัปเดต
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={workspaceGTab === 'BACKUP'}
          onClick={() => setWorkspaceGTab('BACKUP')}
          className={`ent-tab-btn whitespace-nowrap ${
            workspaceGTab === 'BACKUP' ? 'ent-tab-btn-active' : ''
          }`}
        >
          2. สำรองและกู้คืนข้อมูล
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={workspaceGTab === 'HEALTH'}
          onClick={() => setWorkspaceGTab('HEALTH')}
          className={`ent-tab-btn whitespace-nowrap ${
            workspaceGTab === 'HEALTH' ? 'ent-tab-btn-active' : ''
          }`}
        >
          3. สุขภาพระบบ (Topology &amp; Console)
        </button>
      </div>

      {workspaceGTab === 'HEALTH' ? (
        <SystemHealthView embedded userRole={userRole} onNavigate={onNavigate} />
      ) : workspaceGTab === 'BACKUP' ? (
        <section
          aria-label="ศูนย์สำรองและกู้คืนข้อมูล"
          className="his-surface overflow-hidden"
        >
          <div className="px-5 py-4 bg-[var(--iw-surface-subtle)] border-b border-[var(--iw-border)] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] flex items-center justify-center shrink-0 mt-0.5">
                <Archive className="w-4.5 h-4.5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-[16px] font-bold text-[var(--iw-text)]">
                  ศูนย์สำรองและกู้คืนข้อมูล (Backup &amp; Recovery Status)
                </h2>
                <p className="text-[12.5px] text-[var(--iw-text-secondary)] mt-0.5">
                  แยก Application Snapshots ออกจาก Database Backups (.sql) อย่างชัดเจน — ปิด Auto-Restore บนหน้าเว็บเพื่อความปลอดภัย
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <StatusBadge tone="brand" compact label="Auto-Restore: ปิด (Manual CLI Only)" />
              <button
                type="button"
                disabled={backupLoading}
                onClick={loadBackupStatus}
                className="ent-btn-secondary h-8 px-3 text-[12.5px]"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${backupLoading ? 'animate-spin' : ''}`} />
                <span>รีเฟรช</span>
              </button>
            </div>
          </div>

          {backupLoading && !backupStatus ? (
            <div className="p-5">
              <TableLoadingSkeleton rows={4} cols={2} />
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[var(--iw-border)]">
              <div className="p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                    <h3 className="text-[14.5px] font-bold text-[var(--iw-text)]">
                      1. Application Snapshots &amp; Last Known Good
                    </h3>
                  </div>
                  <StatusBadge
                    tone={backupStatus?.applicationSnapshots?.rollbackReady ? 'success' : 'warning'}
                    compact
                    label={
                      backupStatus?.applicationSnapshots?.rollbackReady
                        ? 'พร้อม Rollback'
                        : 'ยังไม่พบ Snapshot ที่ยืนยัน'
                    }
                  />
                </div>
                <dl className="divide-y divide-[var(--iw-border)] text-[12.5px]">
                  <div className="py-2 flex justify-between gap-3">
                    <dt className="text-[var(--iw-text-secondary)]">โฟลเดอร์ Snapshot</dt>
                    <dd className="font-mono text-[var(--iw-text)] truncate max-w-[260px]">
                      {backupStatus?.applicationSnapshots?.snapshotRoot || 'ไม่ได้กำหนด'}
                    </dd>
                  </div>
                  <div className="py-2 flex justify-between gap-3">
                    <dt className="text-[var(--iw-text-secondary)]">จำนวน Snapshot / ผ่าน Integrity</dt>
                    <dd className="font-mono font-semibold text-[var(--iw-text)] tabular-nums">
                      {backupStatus?.applicationSnapshots?.verifiedRollbackEligibleCount ?? 0} /{' '}
                      {backupStatus?.applicationSnapshots?.totalCount ?? 0} ชุด
                    </dd>
                  </div>
                  <div className="py-2 flex justify-between gap-3">
                    <dt className="text-[var(--iw-text-secondary)]">Last Known Good Snapshot</dt>
                    <dd className="font-mono text-[var(--iw-text-secondary)] tabular-nums truncate max-w-[240px]">
                      {backupStatus?.applicationSnapshots?.lastKnownGood?.snapshotName || 'ยังไม่มีข้อมูล'}
                    </dd>
                  </div>
                </dl>
                <div className="p-3 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] text-[12px] text-[var(--iw-text-secondary)] space-y-1">
                  <div className="font-semibold text-[var(--iw-text)]">
                    คำสั่งกู้คืนแบบ Manual (PowerShell บน Server):
                  </div>
                  <code className="block font-mono text-[11.5px] text-[var(--iw-primary-deep)] bg-[var(--iw-surface)] px-2.5 py-1.5 rounded border border-[var(--iw-border)]">
                    {backupStatus?.applicationSnapshots?.manualRollbackCommand || '.\\Update.ps1 -Rollback'}
                  </code>
                </div>
              </div>

              <div className="p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Database className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                    <h3 className="text-[14.5px] font-bold text-[var(--iw-text)]">
                      2. Database Backups (MySQL .sql)
                    </h3>
                  </div>
                  <StatusBadge
                    tone={
                      backupStatus?.databaseBackups?.recoveryReadiness === 'CHECKSUM_MISMATCH'
                        ? 'danger'
                        : backupStatus?.databaseBackups?.recoveryReadiness === 'UNVERIFIED_FILE_ONLY'
                          ? 'warning'
                          : 'neutral'
                    }
                    compact
                    label={backupStatus?.databaseBackups?.recoveryReadiness || 'ยังไม่ได้กำหนดโฟลเดอร์'}
                  />
                </div>
                <div className="p-3 rounded-lg bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/30 text-[12px] text-[var(--iw-warning-fg)] flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    {backupStatus?.databaseBackups?.honestLimitationThai ||
                      'การพบไฟล์ .sql เพียงอย่างเดียวไม่ได้ยืนยันความพร้อมในการกู้คืนฐานข้อมูล ต้องทดสอบกู้คืนลงฐานข้อมูลแยกต่างหาก (Isolated Restore Drill)'}
                  </span>
                </div>
                <dl className="divide-y divide-[var(--iw-border)] text-[12.5px]">
                  <div className="py-2 flex justify-between gap-3">
                    <dt className="text-[var(--iw-text-secondary)]">โฟลเดอร์สำรองฐานข้อมูล</dt>
                    <dd className="font-mono text-[var(--iw-text)] truncate max-w-[260px]">
                      {backupStatus?.databaseBackups?.backupDir || 'ไม่ได้กำหนด (SAM_ATT_BACKUP_DIR)'}
                    </dd>
                  </div>
                  <div className="py-2 flex justify-between gap-3">
                    <dt className="text-[var(--iw-text-secondary)]">จำนวนไฟล์สำรอง / ยืนยัน Restore</dt>
                    <dd className="font-mono font-semibold text-[var(--iw-text)] tabular-nums">
                      {backupStatus?.databaseBackups?.fileCount ?? 0} ไฟล์ ·{' '}
                      <span className="text-[var(--iw-warning-fg)]">
                        Restore Verified: {backupStatus?.databaseBackups?.recoveryVerified ? 'YES' : 'NO'}
                      </span>
                    </dd>
                  </div>
                </dl>
              </div>
            </div>
          )}
        </section>
      ) : (
        <>

      {/* Invalid Installation Identity Alert (HF23-06: Corrupt/Missing release-manifest.json blocks update & rollback) */}
      {!identityValid && (
        <div
          role="alert"
          className="p-4 sm:p-5 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/35 text-[var(--iw-danger-fg)] space-y-2"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-bold text-[15px]">
              <ShieldAlert className="w-5 h-5 shrink-0" aria-hidden="true" />
              <span>Invalid Installation Identity ({manifestStatus}) — ระงับการอัปเดตและ Rollback ผ่านหน้าเว็บ</span>
            </div>
            <StatusBadge tone="danger">Invalid Installation Identity</StatusBadge>
          </div>
          <p className="text-[13.5px] leading-relaxed">
            {installationIdentity?.errorMessage ||
              'ไฟล์ release-manifest.json เสียหายหรือสูญหาย ระบบจะไม่อ้างอิง .git/HEAD ที่ล้าสมัยแทน กรุณากู้คืนผ่าน Manual Rollback (.\\Rollback.bat) บนเซิร์ฟเวอร์'}
          </p>
        </div>
      )}

      {/* Fail-Closed Web Update Gate Notice + Manual Update Fallback */}
      {deployStatus && !webUpdateEnabled && (
        <div
          role="status"
          className="p-4 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/40 text-[var(--iw-warning-fg)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <Lock className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1 text-[13px]">
              <div className="font-bold text-[14px]">
                ปิดการอัปเดตผ่านหน้าเว็บชั่วคราว (SAM_ATT_WEB_UPDATE_ENABLED=false)
              </div>
              <p>
                ตั้งค่า <span className="font-mono font-semibold">SAM_ATT_WEB_UPDATE_ENABLED=false</span> โดยค่าเริ่มต้นเพื่อความปลอดภัย (ไม่ได้เกิดจาก{' '}
                <span className="font-mono">autoUpdate=false</span> ของ Mode C) กรุณาใช้ Manual Update Fallback บนเซิร์ฟเวอร์:{' '}
                <code className="px-1.5 py-0.5 rounded bg-[var(--iw-surface)] border border-[var(--iw-warning)]/40 font-mono text-[12px]">{manualUpdateCommand}</code>{' '}
                หรือ{' '}
                <code className="px-1.5 py-0.5 rounded bg-[var(--iw-surface)] border border-[var(--iw-warning)]/40 font-mono text-[12px]">{manualRollbackCommand}</code>
              </p>
            </div>
          </div>
          <StatusBadge tone="warning">Web Update ปิดอยู่</StatusBadge>
        </div>
      )}

      {/* 3-Mode Policy Breakdown & GitHub Release Artifact Delivery Transparency */}
      <div
        aria-label="สรุปโหมดการทำงานและแหล่งดาวน์โหลด Artifact"
        className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[12.5px]"
      >
        <div className="p-3.5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1">
          <div className="flex items-center justify-between gap-2 font-bold text-[var(--iw-text)]">
            <span>Mode A: ตรวจสอบเวอร์ชัน</span>
            <StatusBadge tone="success">เปิดใช้งาน (Read-Only)</StatusBadge>
          </div>
          <p className="text-[var(--iw-text-secondary)]">
            ตรวจสอบเวอร์ชันและ Changelog จาก GitHub API โดยไม่แก้ไขไฟล์ระบบหรือฐานข้อมูล
          </p>
        </div>

        <div className="p-3.5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1">
          <div className="flex items-center justify-between gap-2 font-bold text-[var(--iw-text)]">
            <span>Mode B: สั่งอัปเดตผ่านหน้าเว็บ</span>
            <StatusBadge tone={canRunUpdate ? 'success' : 'warning'}>
              {canRunUpdate ? 'พร้อมอัปเดต (Manual)' : 'ปิดปุ่มชั่วคราว'}
            </StatusBadge>
          </div>
          <p className="text-[var(--iw-text-secondary)]">
            ขึ้นกับ <span className="font-mono">SAM_ATT_WEB_UPDATE_ENABLED</span>, รุ่นที่อนุมัติ และ Readiness Gate —{' '}
            <strong>ค่า <span className="font-mono">autoUpdate=false</span> จะไม่ปิด Mode B</strong>
          </p>
          {!canRunUpdate && manualUpdateDisabledReasons.length > 0 && (
            <ul className="list-disc pl-4 text-[12px] text-[var(--iw-danger-fg)] space-y-0.5 pt-1">
              {manualUpdateDisabledReasons.slice(0, 3).map((reason, idx) => (
                <li key={idx}>{reason}</li>
              ))}
            </ul>
          )}
        </div>

        <div className="p-3.5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1">
          <div className="flex items-center justify-between gap-2 font-bold text-[var(--iw-text)]">
            <span>Mode C &amp; Release Artifact</span>
            <StatusBadge tone="neutral">autoUpdate: false</StatusBadge>
          </div>
          <p className="text-[var(--iw-text-secondary)]">
            ปิดการอัปเดตอัตโนมัติไร้คนควบคุมถาวร · Mode B ดาวน์โหลดจาก GitHub Releases HTTPS พร้อมตรวจ{' '}
            <span className="font-mono">
              {artifactDelivery?.requiresSha256Sidecar ? '.sha256' : 'SHA-256'}
            </span>
            , <span className="font-mono">build-provenance.json</span> และ{' '}
            <span className="font-mono">ScannerTimeCli.manifest.json</span>
          </p>
        </div>
      </div>

      {/* Calm Reconnection Banner while Sam_Att restarts on Port 4101 */}
      {reconnectingRestart && (
        <div
          role="status"
          className="p-4 rounded-xl bg-[var(--iw-primary-soft)] border border-[var(--iw-primary)]/40 text-[var(--iw-primary-deep)] flex items-center gap-3"
        >
          <Loader2 className="w-5 h-5 animate-spin shrink-0 text-[var(--iw-primary)]" aria-hidden="true" />
          <div>
            <div className="font-bold text-[14px]">กำลังเริ่มต้นระบบเวอร์ชันใหม่ กรุณารอสักครู่</div>
            <div className="text-[12.5px] text-[var(--iw-text-secondary)]">
              สคริปต์อัปเดตกำลังรีสตาร์ทเฉพาะบริการ Sam_Att บนพอร์ต 4101 — หน้าจอนี้จะเชื่อมต่อและสรุปผลอัตโนมัติทันทีที่บริการพร้อม
            </div>
          </div>
        </div>
      )}

      {/* SAM-DEV V1.4 Universal Update Engine (3 Modes + 21 Steps) */}
      <UniversalUpdateModesPanel
        onQueuedJob={(jobId) => {
          setDeployRunning(true);
          setDeployProgressOpen(true);
          setDeployProgressStatus('RUNNING');
          setDeployProgressStep('กำลังส่งคำขอเข้าสู่คิว Update Worker (21-Step Universal Engine)...');
          startDetachedJobPolling(jobId, false);
        }}
      />

      {/* ===================================================================
          ส่วน A: สถานะเวอร์ชัน (Version Status & GitHub Token / Cache)
         =================================================================== */}
      <section aria-labelledby="section-version-status" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="section-version-status" className="text-[16px] font-bold text-[var(--iw-text)]">
              1. สถานะเวอร์ชันและการเชื่อมต่อ GitHub
            </h2>
            <StatusBadge tone={statusBadge.tone}>{statusBadge.label}</StatusBadge>
            {checkResult?.fromCache && (
              <StatusBadge tone="info">
                จาก Cache เซิร์ฟเวอร์ (ไม่เสียโควตา)
              </StatusBadge>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[12.5px] text-[var(--iw-text-muted)]">
            <a
              href={repositoryUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-mono text-[var(--iw-primary-deep)] hover:underline"
            >
              <GitBranch className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{repository}</span>
              <span>({branch})</span>
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
            {checkResult?.checkedAt && (
              <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                <span>ตรวจล่าสุด: {formatThaiDateTime(checkResult.checkedAt)}</span>
              </span>
            )}
          </div>
        </div>

        {/* Auth Mode, Rate Limit Quota & Cache Status Strip + Token Setup Toggle */}
        <div className="p-3.5 sm:px-4 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 text-[13px]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[var(--iw-text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <KeyRound className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
              <span className="font-semibold text-[var(--iw-text)]">สิทธิ์เชื่อมต่อ GitHub:</span>
              {tokenConfigured ? (
                <StatusBadge tone="success">
                  ตั้งค่า GITHUB_TOKEN แล้ว (5,000 ครั้ง/ชม.{tokenMaskedHint ? ` · ${tokenMaskedHint}` : ''})
                </StatusBadge>
              ) : (
                <StatusBadge tone="warning">
                  โหมดไม่ระบุตัวตน (60 ครั้ง/ชม.)
                </StatusBadge>
              )}
            </span>

            {rateLimit && (rateLimit.limit !== null || rateLimit.remaining !== null) && (
              <span className="font-mono text-[12.5px] text-[var(--iw-primary-deep)] tabular-nums">
                โควตาคงเหลือ: {rateLimit.remaining ?? '?'} / {rateLimit.limit ?? '?'}
                {rateLimit.resetAtThai ? ` · รีเซ็ต ${rateLimit.resetAtThai}` : ''}
              </span>
            )}

            {checkResult?.cacheTtlMinutes && (
              <span className="text-[12px] text-[var(--iw-text-muted)]">
                แคชอัตโนมัติ {checkResult.cacheTtlMinutes} นาที + ETag (ประหยัดโควตาเมื่อรีเฟรชหน้า)
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              setTokenFormError(null);
              setTokenPanelOpen((prev) => !prev);
            }}
            className="ent-btn-secondary h-8 px-3 text-[12.5px] shrink-0 self-start lg:self-auto"
          >
            <KeyRound className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
            <span>
              {tokenPanelOpen
                ? 'ซ่อนการตั้งค่า GITHUB_TOKEN'
                : tokenConfigured
                  ? 'เปลี่ยน / ล้าง GITHUB_TOKEN'
                  : 'ตั้งค่า GITHUB_TOKEN'}
            </span>
          </button>
        </div>

        {/* GitHub Unreachable Explicit Alert */}
        {checkResult && checkResult.githubReachable === false && (
          <div
            role="alert"
            className="p-4 sm:p-5 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/35 text-[var(--iw-danger-fg)] space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-bold text-[14.5px]">
                {checkResult.githubErrorCode === 'GITHUB_TIMEOUT' ||
                checkResult.githubErrorCode === 'GITHUB_NETWORK_ERROR' ? (
                  <WifiOff className="w-5 h-5 shrink-0" aria-hidden="true" />
                ) : (
                  <XCircle className="w-5 h-5 shrink-0" aria-hidden="true" />
                )}
                <span>
                  {checkResult.statusLabelThai || 'ไม่สามารถเชื่อมต่อ GitHub เพื่อตรวจสอบเวอร์ชันล่าสุดได้'}
                  {checkResult.githubErrorCode ? ` (${checkResult.githubErrorCode})` : ''}
                </span>
              </div>
              {(checkResult.cooldownUntilThai || rateLimit?.resetAtThai) &&
                checkResult.githubErrorCode === 'GITHUB_RATE_LIMITED' && (
                  <StatusBadge tone="warning">
                    รีเซ็ตโควตาเวลา {checkResult.cooldownUntilThai || rateLimit.resetAtThai}
                  </StatusBadge>
                )}
            </div>
            <p className="text-[13.5px] leading-relaxed">{checkResult.githubError}</p>
            {checkResult.isStale && checkResult.staleWarningThai && (
              <div className="text-[13px] bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/40 rounded-lg px-3.5 py-2.5 text-[var(--iw-warning-fg)]">
                <span className="font-bold">ข้อมูลแคชล่าสุด: </span>
                {checkResult.staleWarningThai}
              </div>
            )}
            {checkResult.remediationThai && (
              <div className="text-[13px] bg-[var(--iw-surface)] border border-[var(--iw-danger)]/30 rounded-lg px-3.5 py-2.5 text-[var(--iw-primary-deep)]">
                <span className="font-bold">แนวทางแก้ไข: </span>
                {checkResult.remediationThai}
              </div>
            )}
          </div>
        )}

        {/* Admin UI Form to Save / Update / Clear GITHUB_TOKEN */}
        {tokenPanelOpen && (
          <form
            onSubmit={handleSaveGitHubToken}
            className="p-4 sm:p-5 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border-strong)] shadow-xs space-y-3.5"
          >
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <h3 className="text-[14.5px] font-bold text-[var(--iw-text)] flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                  <span>ตั้งค่า GITHUB_TOKEN (บันทึกลงไฟล์ .env ฝั่ง Server และโหลดทันที)</span>
                </h3>
                <p className="text-[12.5px] text-[var(--iw-text-muted)] mt-0.5">
                  ใช้สิทธิ์แบบอ่านอย่างเดียว (<span className="font-mono">Contents: Read-only</span> หรือ{' '}
                  <span className="font-mono">repo</span> สำหรับ Private Repository) เพื่อเพิ่มโควตาเป็น 5,000 ครั้ง/ชั่วโมง — Token จะถูกเก็บเฉพาะฝั่ง Server ไม่ส่งกลับไปยังเบราว์เซอร์
                </p>
              </div>
            </div>

            {tokenFormError && (
              <div
                role="alert"
                className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/35 text-[var(--iw-danger-fg)] text-[13px]"
              >
                {tokenFormError}
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-end">
              <div className="flex-1">
                <label htmlFor="github-token-input" className="ent-label">
                  GitHub Personal Access Token (GITHUB_TOKEN)
                </label>
                <div className="relative">
                  <input
                    id="github-token-input"
                    type={showTokenInput ? 'text' : 'password'}
                    autoComplete="off"
                    spellCheck={false}
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder={
                      tokenConfigured
                        ? `กำลังใช้งาน (${tokenMaskedHint || 'ตั้งค่าแล้ว'}) — วาง Token ใหม่เพื่อแทนที่`
                        : 'วาง Token เช่น github_pat_... หรือ ghp_...'
                    }
                    className="ent-input ent-input-with-trailing-icon w-full font-mono text-[13px]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowTokenInput((prev) => !prev)}
                    aria-label={showTokenInput ? 'ซ่อน Token' : 'แสดง Token'}
                    className="absolute inset-y-0 right-0 px-3 flex items-center text-[var(--iw-text-muted)] hover:text-[var(--iw-text)]"
                  >
                    {showTokenInput ? (
                      <EyeOff className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Eye className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={savingToken || !tokenInput.trim()}
                  className="ent-btn-primary whitespace-nowrap"
                >
                  {savingToken ? (
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <KeyRound className="w-4 h-4" aria-hidden="true" />
                  )}
                  <span>{savingToken ? 'กำลังบันทึก...' : 'บันทึกและตรวจสอบทันที'}</span>
                </button>
                {tokenConfigured && (
                  <button
                    type="button"
                    disabled={savingToken}
                    onClick={handleClearGitHubToken}
                    className="ent-btn-danger whitespace-nowrap"
                  >
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                    <span>ล้าง Token</span>
                  </button>
                )}
              </div>
            </div>
          </form>
        )}

        {/* 7-Stage Deployment Governance Pipeline (Master Hotfix #02 Phase 3.12 — Real State Only, Never Simulated) */}
        {(() => {
          const jobRunning = activeJob?.status === 'RUNNING' || activeJob?.status === 'PENDING';
          const jobSuccess = activeJob?.status === 'SUCCESS';
          const jobFailed = activeJob?.status === 'FAILED' || activeJob?.status === 'ROLLED_BACK';
          const stepNum = Number(activeJob?.currentStepNumber ?? 0);
          const availableSnapshots = deployStatus?.availableSnapshots || [];
          const hasSnapshot = Boolean(lastKnownGood?.present || availableSnapshots.length > 0);
          const readinessPassed = Boolean(readiness?.canDeploy && readiness?.blockingFailures === 0);

          const governanceStages: DeploymentStageData[] = [
            {
              key: 'security-gate',
              label: 'Security Gate',
              detail: readiness
                ? readinessPassed
                  ? `ผ่าน ${readiness.passedCount}/${readiness.totalChecks}`
                  : `ติดเงื่อนไข ${readiness.blockingFailures} ข้อ`
                : 'รอตรวจสอบความพร้อม',
              status: readiness
                ? readinessPassed
                  ? 'pass'
                  : 'blocked'
                : 'pending',
            },
            {
              key: 'backup',
              label: 'Backup & Snapshot',
              detail: hasSnapshot ? `${availableSnapshots.length} ชุดในระบบ` : 'รอสร้าง Snapshot',
              status: jobRunning && stepNum === 2
                ? 'running'
                : hasSnapshot || jobSuccess
                  ? 'pass'
                  : 'pending',
            },
            {
              key: 'recovery-verify',
              label: 'Recovery Verification',
              detail: lastKnownGood?.present ? 'ยืนยัน LKG แล้ว' : 'รอตรวจ Integrity',
              status: lastKnownGood?.present ? 'pass' : 'pending',
            },
            {
              key: 'staging',
              label: 'Staging & Verify',
              detail: jobRunning && stepNum >= 3 && stepNum <= 5
                ? activeJob?.currentStepLabelThai || 'กำลัง Staging'
                : jobSuccess
                  ? 'ผ่านการตรวจสอบ Staging'
                  : 'รอดำเนินการ',
              status: jobRunning && stepNum >= 3 && stepNum <= 5
                ? 'running'
                : jobSuccess
                  ? 'pass'
                  : jobFailed && stepNum <= 5
                    ? 'fail'
                    : 'pending',
            },
            {
              key: 'activation',
              label: 'Activation',
              detail: jobRunning && stepNum >= 6 && stepNum <= 7
                ? 'กำลังสลับรุ่นทำงาน'
                : jobSuccess
                  ? 'เปิดใช้งานแล้ว'
                  : 'ปิดอัปเดตผ่านเว็บ (Controlled)',
              status: jobRunning && stepNum >= 6 && stepNum <= 7
                ? 'running'
                : jobSuccess
                  ? 'pass'
                  : jobFailed && stepNum >= 6
                    ? 'fail'
                    : 'pending',
            },
            {
              key: 'health-verify',
              label: 'Health Verification',
              detail: jobSuccess
                ? 'ตรวจสุขภาพหลังอัปเดตผ่าน'
                : jobRunning && stepNum >= 8
                  ? 'กำลังตรวจสุขภาพ'
                  : 'รอหลังเปิดใช้งาน',
              status: jobRunning && stepNum >= 8
                ? 'running'
                : jobSuccess
                  ? 'pass'
                  : 'pending',
            },
            {
              key: 'sign-off',
              label: 'Human Sign-off',
              detail: jobSuccess
                ? `ยืนยันโดย ${activeJob?.actorUsername || 'ADMIN'}`
                : 'ต้องยืนยันโดยผู้ดูแลระบบ',
              status: jobSuccess ? 'pass' : 'pending',
            },
          ];

          return (
            <div className="space-y-3">
              <DeploymentTimeline
                stages={governanceStages}
                testId="deployment-7stage-timeline"
              />
              <ExpandablePanel
                title="มาตรฐานความปลอดภัยการอัปเดตและจุดกู้คืน (Manual Approval & LKG Governance)"
                subtitle="ยืนยันตัวตนรุ่นติดตั้ง · ตรวจสอบ approved-releases.json · บังคับอนุมัติโดยผู้ดูแลระบบ (autoUpdate: false)"
                badge={
                  <LiveStatusIndicator
                    state={
                      jobRunning
                        ? 'active'
                        : !identityValid || approvedPolicy?.policyValid === false
                          ? 'error'
                          : jobSuccess
                            ? 'live'
                            : 'idle'
                    }
                    label={
                      jobRunning
                        ? 'กำลังดำเนินขั้นตอนอัปเดต'
                        : !identityValid
                          ? 'บล็อก: Identity ไม่สมบูรณ์'
                          : 'Manual Approval Only'
                    }
                    testId="deployment-governance-live-indicator"
                  />
                }
                testId="deployment-governance-panel"
              >
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[12.5px]">
                  <div className="p-3 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1">
                    <div className="font-bold text-[var(--iw-text)]">1. Forward-Only Release Policy</div>
                    <p className="text-[var(--iw-text-secondary)]">
                      รุ่นที่ติดตั้งต้องผ่านการอนุมัติใน <code className="font-mono">approved-releases.json</code> และพิสูจน์ลำดับ Commit ได้เท่านั้น
                    </p>
                  </div>
                  <div className="p-3 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1">
                    <div className="font-bold text-[var(--iw-text)]">2. No Autonomous Production Deploy</div>
                    <p className="text-[var(--iw-text-secondary)]">
                      ระบบอัตโนมัติไม่สามารถสั่ง Update, Rollback หรือเปลี่ยน Schema ฐานข้อมูลได้ ต้องยืนยันโดย ADMIN เท่านั้น
                    </p>
                  </div>
                  <div className="p-3 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1">
                    <div className="font-bold text-[var(--iw-text)]">3. Last Known Good (LKG) Rollback</div>
                    <p className="text-[var(--iw-text-secondary)]">
                      สร้าง Snapshot ก่อนสลับรุ่นทำงานทุกครั้ง พร้อมตรวจสอบ Health Check หลังเปิดใช้งาน
                    </p>
                  </div>
                </div>
              </ExpandablePanel>
            </div>
          );
        })()}

        <MetricStrip
          items={[
            {
              label: 'Installed Release (รุ่นที่ทำงานอยู่)',
              value: !identityValid
                ? 'Invalid Installation Identity'
                : installedRelease?.releaseId
                  ? `${installedRelease.releaseId} (v${installedVersion})`
                  : checkResult?.installedReleaseTag
                    ? `${checkResult.installedReleaseTag} (v${installedVersion})`
                    : `v${installedVersion}`,
              subtext: !identityValid
                ? `Manifest: ${manifestStatus} (บล็อกการอัปเดต)`
                : [
                    currentCommitShort !== 'unknown'
                      ? `Commit: ${currentCommitShort} (${installedRelease?.source || 'release-manifest.json'} · ${manifestStatus})`
                      : 'ไม่พบ .git หรือ release-manifest.json',
                    installedReleaseApproval?.approved ? 'อนุมัติแล้วใน Policy' : null,
                  ]
                    .filter(Boolean)
                    .join(' · '),
              tone: !identityValid ? 'danger' : 'primary',
            },
            {
              label: 'GitHub Latest (ข้อมูลอ้างอิงเท่านั้น)',
              value: checkResult?.githubReachable
                ? latestVersion || targetCommitShort
                : 'เชื่อมต่อไม่ได้',
              subtext: checkResult?.githubReachable
                ? informationalLatest?.approved
                  ? `ตรงกับรุ่นที่อนุมัติแล้ว (${targetCommitShort})`
                  : checkResult?.hasUpdates
                    ? `แสดงข้อมูลอ้างอิงเท่านั้น · ยังไม่อนุมัติใน approved-releases.json (${targetCommitShort})`
                    : checkResult?.latestRelease?.publishedAt
                      ? `Release เมื่อ ${formatThaiDateTime(checkResult.latestRelease.publishedAt)} (ข้อมูลอ้างอิงเท่านั้น)`
                      : `Branch ${branch} (ข้อมูลอ้างอิงเท่านั้น)`
                : 'ไม่สามารถดึงข้อมูลจาก GitHub',
              tone: !checkResult?.githubReachable
                ? 'danger'
                : informationalLatest?.approved
                  ? 'success'
                  : checkResult?.hasUpdates
                    ? 'warning'
                    : 'success',
            },
            {
              label: 'Approved Update Candidate (พร้อมอัปเดต)',
              value: approvedUpdateCandidate
                ? `${approvedUpdateCandidate.releaseTag} (${String(approvedUpdateCandidate.commitSha || '').slice(0, 8)})`
                : hasOrderingUnprovable
                  ? 'พิสูจน์ลำดับ Commit ไม่ได้'
                  : 'ยังไม่มีรุ่นอัปเดตที่ผ่านการอนุมัติ',
              subtext: approvedPolicy?.policyError
                ? approvedPolicy.policyError
                : releaseSelection?.selectionNoticeThai
                  ? releaseSelection.selectionNoticeThai
                  : `autoUpdate: false · พร้อมอัปเดต ${eligibleForwardCandidates.length} รุ่น · ประวัติ/Rollback ${historicalApprovedReleases.length} รุ่น`,
              tone:
                approvedPolicy?.policyValid === false || hasOrderingUnprovable
                  ? 'danger'
                  : approvedUpdateAvailable
                    ? 'info'
                    : 'neutral',
            },
            {
              label: 'Last Known Good & Update Worker',
              value: lastKnownGood?.present
                ? `${lastKnownGood.releaseId || lastKnownGood.snapshotName || 'Verified Backup'}`
                : workerHeartbeat?.heartbeatPresent && workerHeartbeat?.workerOnline
                  ? `Worker ออนไลน์`
                  : `รอคำสั่ง (ยังไม่พบ Heartbeat)`,
              subtext: [
                lastKnownGood?.present
                  ? `LKG: ${lastKnownGood.integrityVerified ? 'VERIFIED' : 'INVALID'}`
                  : 'LKG: รอสร้าง Snapshot แรก',
                workerHeartbeat
                  ? `Worker: ${
                      workerHeartbeat.heartbeatPresent && workerHeartbeat.workerOnline
                        ? 'ONLINE'
                        : workerHeartbeat.workerStatus === 'STANDBY_ON_DEMAND'
                          ? 'STANDBY (ยังไม่พบ Heartbeat)'
                          : workerHeartbeat.reasonCode || workerHeartbeat.workerStatus || 'NOT_AVAILABLE'
                    }`
                  : 'Worker: NOT_AVAILABLE',
                updateWorkerQueue
                  ? `คิว: รอ ${updateWorkerQueue.pendingCount} · สำเร็จ ${updateWorkerQueue.processedCount}`
                  : null,
              ]
                .filter(Boolean)
                .join(' · '),
              tone:
                hasChecksumMismatch ||
                pendingMigrations.length > 0 ||
                (lastKnownGood?.present && !lastKnownGood?.integrityVerified)
                  ? 'danger'
                  : lastKnownGood?.present && lastKnownGood?.integrityVerified
                    ? 'success'
                    : 'neutral',
            },
          ]}
        />

        {/* Module 01.2: 4-Way Release Separation Summary Bar */}
        {releaseComparison && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-[12.5px]">
            <div className="p-3 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)] space-y-1">
              <div className="font-bold text-[var(--iw-text)] flex items-center justify-between gap-1">
                <span>1. Installed Release</span>
                <StatusBadge tone={identityValid ? 'primary' : 'danger'}>
                  {manifestStatus}
                </StatusBadge>
              </div>
              <div className="font-mono text-[var(--iw-primary-deep)]">
                {releaseComparison.installedRelease?.releaseId || installedVersion} ·{' '}
                {releaseComparison.installedRelease?.commitShort || currentCommitShort}
              </div>
              <div className="text-[11.5px] text-[var(--iw-text-muted)]">
                แหล่งอ้างอิง: {releaseComparison.installedRelease?.source || 'release-manifest.json'}
                {installedReleaseApproval?.approved ? ' · อนุมัติแล้วใน Policy' : ''}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)] space-y-1">
              <div className="font-bold text-[var(--iw-text)] flex items-center justify-between gap-1">
                <span>2. Approved Update Candidate</span>
                <StatusBadge
                  tone={
                    hasOrderingUnprovable
                      ? 'danger'
                      : approvedUpdateCandidate
                        ? 'success'
                        : 'neutral'
                  }
                >
                  {hasOrderingUnprovable
                    ? 'ORDERING_UNPROVABLE'
                    : approvedUpdateCandidate
                      ? 'พร้อมอัปเดต'
                      : 'ไม่มีรุ่นใหม่'}
                </StatusBadge>
              </div>
              <div className="font-mono text-[var(--iw-primary-deep)]">
                {approvedUpdateCandidate
                  ? `${approvedUpdateCandidate.releaseTag} · ${String(approvedUpdateCandidate.commitSha || '').slice(0, 8)}`
                  : 'ยังไม่มีรุ่นอัปเดตที่ผ่านการอนุมัติ'}
              </div>
              <div className="text-[11.5px] text-[var(--iw-text-muted)]">
                {approvedUpdateCandidate
                  ? `minSchema: ${approvedUpdateCandidate.minSchemaVersion} · SHA-256 64-hex`
                  : historicalApprovedReleases.length > 0
                    ? `พบรุ่นประวัติศาสตร์ ${historicalApprovedReleases.length.toLocaleString('th-TH')} รุ่น (ใช้ได้เฉพาะ Rollback)`
                    : 'ตรวจจาก approved-releases.json + Git Ancestry'}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)] space-y-1">
              <div className="font-bold text-[var(--iw-text)] flex items-center justify-between gap-1">
                <span>3. GitHub Latest</span>
                <StatusBadge tone={informationalLatest?.approved ? 'success' : 'info'}>
                  {informationalLatest?.approved ? 'อนุมัติแล้ว · อ้างอิง' : 'ข้อมูลอ้างอิงเท่านั้น'}
                </StatusBadge>
              </div>
              <div className="font-mono text-[var(--iw-primary-deep)]">
                {releaseComparison.githubLatest?.version || releaseComparison.githubLatest?.commitShort || targetCommitShort}
              </div>
              <div className="text-[11.5px] text-[var(--iw-text-muted)]">
                {informationalLatest?.approved
                  ? 'ตรงกับรายการใน approved-releases.json'
                  : 'แสดงข้อมูลอ้างอิงเท่านั้น (ไม่อนุญาตให้อัปเดตหากยังไม่อนุมัติใน Policy)'}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)] space-y-1">
              <div className="font-bold text-[var(--iw-text)] flex items-center justify-between gap-1">
                <span>4. Last Known Good</span>
                <StatusBadge
                  tone={
                    releaseComparison.lastKnownGoodRelease?.integrityVerified
                      ? 'success'
                      : releaseComparison.lastKnownGoodRelease
                        ? 'danger'
                        : 'neutral'
                  }
                >
                  {releaseComparison.lastKnownGoodRelease
                    ? releaseComparison.lastKnownGoodRelease.integrityVerified
                      ? 'VERIFIED'
                      : 'INVALID'
                    : 'ยังไม่มี'}
                </StatusBadge>
              </div>
              <div className="font-mono text-[var(--iw-primary-deep)] truncate">
                {releaseComparison.lastKnownGoodRelease
                  ? `${releaseComparison.lastKnownGoodRelease.snapshotName} (${releaseComparison.lastKnownGoodRelease.commitShort})`
                  : 'รอสำรอง Snapshot แรกก่อนอัปเดต'}
              </div>
              <div className="text-[11.5px] text-[var(--iw-text-muted)]">
                ใช้สำหรับ Automatic &amp; Manual Rollback ที่ตรวจสอบ SHA-256 แล้ว
              </div>
            </div>
          </div>
        )}

        {/* Historical Approved Releases (Read-Only / Rollback Only, never forward update) */}
        {historicalApprovedReleases.length > 0 && (
          <div className="p-3.5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-2 text-[12.5px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-[var(--iw-primary-deep)]">
                ประวัติรุ่นที่เคยอนุมัติในนโยบาย (Historical / Rollback History — ไม่นับเป็นอัปเดตใหม่)
              </span>
              <StatusBadge tone="neutral">{historicalApprovedReleases.length.toLocaleString('th-TH')} รุ่น</StatusBadge>
            </div>
            <div className="flex flex-wrap gap-2">
              {historicalApprovedReleases.map((item: any) => (
                <div
                  key={item.release?.id}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)] font-mono text-[12px] text-[var(--iw-text)] flex items-center gap-2"
                >
                  <span>
                    {item.release?.releaseTag} ({String(item.release?.commitSha || '').slice(0, 8)})
                  </span>
                  <StatusBadge tone={item.classification === 'INSTALLED' ? 'primary' : 'neutral'}>
                    {item.classification === 'INSTALLED' ? 'ติดตั้งอยู่ปัจจุบัน' : 'รุ่นเก่ากว่า (Rollback เท่านั้น)'}
                  </StatusBadge>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* ===================================================================
          ส่วน B: รายละเอียดการเปลี่ยนแปลง (Thai Changelog)
         =================================================================== */}
      <section aria-labelledby="section-changelog" className="his-surface overflow-hidden">
        <div className="px-5 py-4 bg-[var(--iw-surface-2)] border-b border-[var(--iw-border)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 id="section-changelog" className="text-[15.5px] font-bold text-[var(--iw-text)]">
              2. รายละเอียดการเปลี่ยนแปลง (Changelog ภาษาไทย)
            </h2>
            <p className="text-[13px] text-[var(--iw-text-muted)] mt-0.5">
              {changelog?.noticeThai || 'กด "ตรวจสอบเวอร์ชันล่าสุดใหม่" เพื่อดึงรายการเปลี่ยนแปลงจาก GitHub'}
            </p>
          </div>
          {changelog && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <StatusBadge tone={changelog.hasOfficialReleaseNotes ? 'success' : 'info'}>
                แหล่งข้อมูล: {changelog.sourceLabelThai}
              </StatusBadge>
              {changelog.isMultiVersionJump && (
                <StatusBadge tone="primary">สรุปรวมหลายเวอร์ชัน</StatusBadge>
              )}
            </div>
          )}
        </div>

        <div className="p-5 space-y-4">
          {loading ? (
            <TableLoadingSkeleton rows={3} cols={3} />
          ) : !changelog || changelog.totalEntries === 0 ? (
            <div className="p-4 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] text-[13.5px] text-[var(--iw-text-secondary)] flex items-start gap-3">
              <Info className="w-5 h-5 text-[var(--iw-primary)] shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <div className="font-semibold text-[var(--iw-text)]">
                  {isAlreadyUpToDate
                    ? 'ไม่มีรายการเปลี่ยนแปลงเพิ่มเติม — ระบบเป็นเวอร์ชันล่าสุดแล้ว'
                    : 'ยังไม่มีรายการเปลี่ยนแปลงที่สามารถสรุปได้'}
                </div>
                <p className="text-[13px] text-[var(--iw-text-muted)]">
                  {changelog?.noticeThai || 'กดปุ่ม "ตรวจสอบเวอร์ชันล่าสุดใหม่" เพื่อดึงข้อมูลล่าสุดจาก GitHub'}
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {changelog.isAutomatedThaiSummary && (
                <div className="px-3.5 py-2.5 rounded-lg bg-[var(--iw-primary-soft)] border border-[var(--iw-border)] text-[12.5px] text-[var(--iw-primary-deep)] flex items-center gap-2">
                  <Info className="w-4 h-4 shrink-0 text-[var(--iw-primary)]" aria-hidden="true" />
                  <span>
                    {changelog.hasOfficialReleaseNotes
                      ? 'รายการบางส่วนถูกจัดหมวดหมู่ภาษาไทยอัตโนมัติจาก Release Notes ต้นฉบับ (แสดงข้อความต้นฉบับและรหัสอ้างอิงกำกับทุกข้อ)'
                      : 'ยังไม่มี Release Notes อย่างเป็นทางการ — รายการด้านล่างสร้างจากประวัติ Commit จริงบน GitHub พร้อมจัดหมวดหมู่ภาษาไทยอัตโนมัติ'}
                  </span>
                </div>
              )}

              {CHANGELOG_CATEGORY_META.map((cat) => {
                const items = changelog.categories[cat.key] || [];
                if (items.length === 0) return null;
                const isOpen = expandedCategories[cat.key] !== false;
                return (
                  <div key={cat.key} className="border border-[var(--iw-border)] rounded-xl overflow-hidden bg-[var(--iw-surface)]">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedCategories((prev) => ({ ...prev, [cat.key]: !isOpen }))
                      }
                      className="w-full px-4 py-3 bg-[var(--iw-surface-2)] hover:bg-[var(--iw-surface-hover)] flex items-center justify-between gap-2 text-left transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5">
                        {isOpen ? (
                          <ChevronDown className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-[var(--iw-text-muted)]" aria-hidden="true" />
                        )}
                        <span className="font-bold text-[14px] text-[var(--iw-text)]">{cat.label}</span>
                        <StatusBadge tone={cat.tone}>{items.length.toLocaleString('th-TH')} รายการ</StatusBadge>
                      </div>
                    </button>
                    {isOpen && (
                      <ul className="divide-y divide-[var(--iw-border)] px-4 py-1">
                        {items.map((item) => (
                          <li key={item.id} className="py-2.5 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                            <div className="space-y-0.5 min-w-0">
                              <div className="text-[13.5px] font-medium text-[var(--iw-text)] leading-snug">
                                {item.title}
                              </div>
                              {item.rawText !== item.title && (
                                <div className="text-[12px] font-mono text-[var(--iw-text-muted)] break-words">
                                  ต้นฉบับ: {item.rawText}
                                </div>
                              )}
                            </div>
                            <div className="flex items-center gap-2 shrink-0 text-[12px] font-mono text-[var(--iw-text-muted)]">
                              {item.url ? (
                                <a
                                  href={item.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] hover:opacity-85"
                                >
                                  <GitCommitHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>{item.sourceRef}</span>
                                </a>
                              ) : (
                                <span className="px-2 py-0.5 rounded bg-[var(--iw-surface-2)] border border-[var(--iw-border)]">
                                  {item.sourceRef}
                                </span>
                              )}
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* ===================================================================
          ส่วน C: ตรวจสอบความพร้อมก่อนอัปเดต (Readiness Gate Checklist)
         =================================================================== */}
      <section aria-labelledby="section-readiness" className="his-surface overflow-hidden">
        <div className="px-5 py-4 bg-[var(--iw-surface-2)] border-b border-[var(--iw-border)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 id="section-readiness" className="text-[15.5px] font-bold text-[var(--iw-text)] flex items-center gap-2">
              <ShieldCheck className="w-4.5 h-4.5 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>3. ตรวจสอบความพร้อมก่อนอัปเดต (Readiness Gate)</span>
            </h2>
            <p className="text-[13px] text-[var(--iw-text-muted)] mt-0.5">
              ปุ่ม "อัปเดตระบบ" จะเปิดใช้งานได้เมื่อเงื่อนไขความปลอดภัยหลักผ่านครบทุกข้อและมีเวอร์ชันใหม่พร้อมอัปเดต
            </p>
          </div>
          {readiness && (
            <StatusBadge
              tone={
                isAlreadyUpToDate
                  ? 'success'
                  : readiness.canDeploy && !hasDbSchemaBlock
                    ? 'success'
                    : 'danger'
              }
            >
              {isAlreadyUpToDate
                ? 'เป็นเวอร์ชันล่าสุดแล้ว'
                : readiness.canDeploy && !hasDbSchemaBlock
                  ? `ผ่านเกณฑ์พร้อมอัปเดต (${readiness.passedCount}/${readiness.totalChecks})`
                  : `ยังไม่พร้อมอัปเดต (ติดเงื่อนไข ${Math.max(1, readiness.blockingFailures).toLocaleString('th-TH')} ข้อ)`}
            </StatusBadge>
          )}
        </div>

        <div className="divide-y divide-[var(--iw-border)]">
          {!readiness || !Array.isArray(readiness.checks) ? (
            <div className="p-5 text-[13.5px] text-[var(--iw-text-muted)]">กำลังประเมินความพร้อมของระบบ...</div>
          ) : (
            readiness.checks.map((chk) => (
              <div
                key={chk.id}
                className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5 bg-[var(--iw-surface)]"
              >
                <div className="flex items-start gap-3 min-w-0">
                  {chk.status === 'PASS' && (
                    <CheckCircle2 className="w-5 h-5 text-[var(--iw-success-fg)] shrink-0 mt-0.5" aria-hidden="true" />
                  )}
                  {chk.status === 'WARN' && (
                    <AlertTriangle className="w-5 h-5 text-[var(--iw-warning-fg)] shrink-0 mt-0.5" aria-hidden="true" />
                  )}
                  {chk.status === 'FAIL' && (
                    <XCircle className="w-5 h-5 text-[var(--iw-danger-fg)] shrink-0 mt-0.5" aria-hidden="true" />
                  )}
                  <div className="space-y-0.5 min-w-0">
                    <div className="font-semibold text-[14px] text-[var(--iw-text)]">{chk.label}</div>
                    <div className="text-[13px] text-[var(--iw-text-secondary)]">{chk.detail}</div>
                    {chk.remediation && (
                      <div className="text-[12.5px] text-[var(--iw-primary-deep)] pt-0.5">
                        แนวทางแก้ไข: {chk.remediation}
                      </div>
                    )}
                  </div>
                </div>
                <div className="shrink-0 self-start">
                  <StatusBadge
                    tone={chk.status === 'PASS' ? 'success' : chk.status === 'WARN' ? 'warning' : 'danger'}
                  >
                    {chk.status === 'PASS'
                      ? 'ผ่าน'
                      : chk.status === 'WARN'
                        ? 'ต้องตรวจสอบ'
                        : chk.blocking
                          ? 'ระงับการอัปเดต'
                          : 'ไม่ผ่าน'}
                  </StatusBadge>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Checksum Mismatch Alert */}
      {hasChecksumMismatch && (
        <div
          role="alert"
          className="p-4 sm:p-5 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/35 text-[var(--iw-danger-fg)] space-y-2"
        >
          <div className="flex items-center gap-2 font-bold text-[15px]">
            <ShieldAlert className="w-5 h-5 shrink-0" aria-hidden="true" />
            <span>ระงับการอัปเดต: ตรวจพบไฟล์ Migration ที่เคยรันแล้วถูกแก้ไข (Checksum Mismatch)</span>
          </div>
          <ul className="list-disc pl-6 text-[13px] font-mono space-y-1">
            {checksumMismatches.map((cm: any) => (
              <li key={cm.version}>
                {cm.filename} (recorded: {String(cm.recordedChecksum || '').slice(0, 12)} ≠ current:{' '}
                {String(cm.currentFileChecksum || '').slice(0, 12)})
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Database Schema Change Hard Block Banner (Zero Web Migration Execution) */}
      {pendingMigrations.length > 0 && !hasChecksumMismatch && (
        <div
          role="alert"
          className="rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/35 p-5 space-y-4 text-[var(--iw-danger-fg)]"
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-bold text-[15px]">
              <Database className="w-5 h-5 shrink-0" aria-hidden="true" />
              <span>เวอร์ชันนี้ต้องมีการปรับปรุงโครงสร้างฐานข้อมูล กรุณาติดต่อผู้ดูแลระบบก่อนอัปเดต</span>
            </div>
            <p className="text-[13.5px] text-[var(--iw-text-secondary)]">
              ระบบอัปเดตผ่านหน้าเว็บเป็นโหมด Application-Only จึงระงับการอัปเดตอัตโนมัติ (DB_SCHEMA_CHANGE_BLOCKED) เพื่อปกป้องฐานข้อมูล{' '}
              <span className="font-mono font-semibold">samchuk_attendance_v2</span> — ผู้ดูแลระบบ/DBA ต้องตรวจสอบและดำเนินการฐานข้อมูลแยกต่างหากก่อน
            </p>
          </div>
          <div className="bg-[var(--iw-surface)] rounded-lg border border-[var(--iw-danger)]/25 divide-y divide-[var(--iw-border)]">
            {pendingMigrations.map((filename) => {
              const detail = pendingMigrationDetails.find((d: any) => d.filename === filename);
              return (
                <div key={filename} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div>
                    <div className="font-mono font-bold text-[13.5px] text-[var(--iw-text)]">{filename}</div>
                    {detail?.affectedTables?.length > 0 && (
                      <div className="text-[12.5px] text-[var(--iw-text-muted)]">
                        ตารางที่เกี่ยวข้อง: {detail.affectedTables.join(', ')}
                      </div>
                    )}
                  </div>
                  <StatusBadge tone="danger">ระงับการอัปเดตผ่านเว็บ</StatusBadge>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Schema Drift Banner (Live MariaDB matches migration schema, but schema_migrations is missing records) */}
      {schemaDrift?.detected && (
        <div
          role="status"
          className="rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/35 p-4 sm:p-5 space-y-2 text-[var(--iw-warning-fg)]"
        >
          <div className="flex items-center gap-2 font-bold text-[14.5px]">
            <AlertTriangle className="w-5 h-5 shrink-0" aria-hidden="true" />
            <span>ตรวจพบ Schema Drift ระหว่างไฟล์ Migration กับประวัติ schema_migrations</span>
          </div>
          <p className="text-[13px] leading-relaxed">
            ฐานข้อมูลจริงมีตารางและคอลัมน์ตรงตามไฟล์ Migration แล้ว แต่ยังไม่มีการบันทึกประวัติในตาราง{' '}
            <span className="font-mono font-semibold">schema_migrations</span> ({(schemaDrift.exactMatchFiles || []).join(', ')}){' '}
            — กรุณาให้ผู้ดูแลระบบตรวจสอบฐานข้อมูลและรันคำสั่ง{' '}
            <span className="font-mono font-semibold">npm run db:reconcile -- --confirm</span> บนเครื่องเซิร์ฟเวอร์ (ห้ามแก้ไขฐานข้อมูลผ่านหน้าเว็บ)
          </p>
        </div>
      )}

      {/* ===================================================================
          ส่วน D: ดำเนินการอัปเดต 8 ขั้นตอน, Log, และ Application-Only Rollback
         =================================================================== */}
      <section aria-labelledby="section-deploy-action" className="his-surface p-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 id="section-deploy-action" className="text-[15.5px] font-bold text-[var(--iw-text)]">
              4. ดำเนินการอัปเดต Application 8 ขั้นตอน และย้อนกลับเวอร์ชัน (App-Only Rollback)
            </h2>
            <p className="text-[13px] text-[var(--iw-text-secondary)] mt-0.5">
              สำรองเฉพาะ Application Snapshot (<span className="font-mono">dist/</span> และ config) ไว้ที่{' '}
              <span className="font-mono">{snapshotRoot}</span> ก่อน <span className="font-mono">git pull</span> — ไม่แตะต้อง MySQL, <span className="font-mono">.env</span>, Procurement และไม่รัน <span className="font-mono">iisreset</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={checkingUpdates || deployRunning}
              onClick={handleRecheckVersion}
              className="ent-btn-secondary"
            >
              <RefreshCw className={`w-4 h-4 ${checkingUpdates ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>ตรวจสอบเวอร์ชันล่าสุดใหม่</span>
            </button>
            <button
              type="button"
              disabled={!canRunUpdate}
              onClick={handleClickUpdateButton}
              className="ent-btn-primary"
            >
              {hasDbSchemaBlock ? (
                <Lock className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Rocket className="w-4 h-4" aria-hidden="true" />
              )}
              <span>{primaryUpdateButtonLabel}</span>
            </button>
          </div>
        </div>

        {/* Clear explanation when Update button is disabled */}
        {!canRunUpdate &&
          (isAlreadyUpToDate ||
            hasDbSchemaBlock ||
            hasOrderingUnprovable ||
            !approvedUpdateAvailable ||
            blockingReasons.length > 0 ||
            manualUpdateDisabledReasons.length > 0) && (
            <div className="p-3.5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] text-[13px] text-[var(--iw-text-secondary)] space-y-1.5">
              {isAlreadyUpToDate ? (
                <span>
                  <span className="font-semibold text-[var(--iw-success-fg)]">เป็นเวอร์ชันล่าสุดแล้ว: </span>
                  Commit ปัจจุบัน ({currentCommitShort}) ตรงกับรุ่นล่าสุดและ Branch {branch} แล้ว จึงปิดปุ่มอัปเดตเพื่อป้องกันการรันซ้ำ
                </span>
              ) : hasDbSchemaBlock ? (
                <span className="text-[var(--iw-danger-fg)]">
                  <span className="font-semibold">ระงับการอัปเดตผ่านหน้าเว็บ: </span>
                  เวอร์ชันนี้ต้องมีการปรับปรุงโครงสร้างฐานข้อมูล กรุณาติดต่อผู้ดูแลระบบก่อนอัปเดต
                </span>
              ) : hasOrderingUnprovable ? (
                <span className="text-[var(--iw-danger-fg)]">
                  <span className="font-semibold">ระงับการอัปเดตอัตโนมัติ (ORDERING_UNPROVABLE): </span>
                  {releaseSelection?.selectionNoticeThai ||
                    'ไม่สามารถพิสูจน์ลำดับ Commit เทียบกับรุ่นที่ติดตั้งอยู่ได้ จึงปิดปุ่มอัปเดตแบบ Fail-Closed'}
                </span>
              ) : !approvedUpdateAvailable && webUpdateEnabled ? (
                <span>
                  <span className="font-semibold text-[var(--iw-primary-deep)]">ยังไม่มีรุ่นอัปเดตที่ผ่านการอนุมัติ: </span>
                  {releaseSelection?.selectionNoticeThai ||
                    'ยังไม่มีรุ่นใหม่กว่าปัจจุบันใน approved-releases.json (ข้อมูล GitHub Latest แสดงเพื่ออ้างอิงเท่านั้น)'}
                </span>
              ) : (
                <div className="space-y-1">
                  <div className="font-semibold text-[var(--iw-text)]">
                    ปุ่มอัปเดตผ่านหน้าเว็บ (Mode B) ถูกปิดชั่วคราวเนื่องจาก:
                  </div>
                  <ul className="list-disc pl-5 space-y-0.5 text-[var(--iw-danger-fg)]">
                    {(manualUpdateDisabledReasons.length > 0
                      ? manualUpdateDisabledReasons
                      : blockingReasons.map((b) => `${b.label}: ${b.detail}`)
                    ).map((reason, idx) => (
                      <li key={idx}>{reason}</li>
                    ))}
                  </ul>
                  {!webUpdateEnabled && (
                    <div className="text-[12px] text-[var(--iw-text-secondary)] pt-0.5">
                      คำสั่งทางเลือกบน Windows Server:{' '}
                      <code className="px-1.5 py-0.5 rounded bg-[var(--iw-surface)] border border-[var(--iw-border)] font-mono text-[var(--iw-text)]">
                        {manualUpdateCommand}
                      </code>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

        {/* Real 8-Step Progress Checklist (Live during detached execution or showing latest job) */}
        {(activeJob || deployRunning) && (
          <div className="rounded-xl border border-[var(--iw-border-strong)] bg-[var(--iw-surface-2)] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-bold text-[14px] text-[var(--iw-text)]">
                {activeJob?.status === 'RUNNING' || activeJob?.status === 'PENDING' ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--iw-primary)]" aria-hidden="true" />
                ) : activeJob?.status === 'SUCCESS' || activeJob?.status === 'NO_CHANGES' ? (
                  <CheckCircle2 className="w-4 h-4 text-[var(--iw-success-fg)]" aria-hidden="true" />
                ) : (
                  <XCircle className="w-4 h-4 text-[var(--iw-danger-fg)]" aria-hidden="true" />
                )}
                <span>
                  {activeJob?.jobType === 'APP_ROLLBACK'
                    ? 'สถานะการย้อนกลับ Application'
                    : 'สถานะการอัปเดต Application 8 ขั้นตอน'}
                </span>
              </div>
              {activeJob && (
                <div className="flex items-center gap-2 text-[12px] font-mono text-[var(--iw-primary-deep)]">
                  <span>Job: {activeJob.jobId}</span>
                  <StatusBadge
                    tone={
                      activeJob.status === 'SUCCESS' || activeJob.status === 'NO_CHANGES'
                        ? 'success'
                        : activeJob.status === 'RUNNING' || activeJob.status === 'PENDING'
                          ? 'info'
                          : 'danger'
                    }
                  >
                    {activeJob.status} ({activeJob.progressPercent}%)
                  </StatusBadge>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {displayedSteps.map((step) => {
                const badge = getStepStatusLabelThai(step.status);
                return (
                  <div
                    key={step.stepNumber}
                    className="px-3 py-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)] flex items-center justify-between gap-2 text-[12.5px]"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-[var(--iw-text)] truncate">{step.stepLabelThai}</div>
                      {step.detail && (
                        <div className="text-[11.5px] text-[var(--iw-text-muted)] truncate" title={step.detail}>
                          {step.detail}
                        </div>
                      )}
                    </div>
                    <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                  </div>
                );
              })}
            </div>

            {/* Module 09: Canonical 9-Stage Thai Update Progress Summary */}
            <div className="pt-2 border-t border-[var(--iw-border)] space-y-1.5">
              <div className="text-[12px] font-bold text-[var(--iw-primary-deep)]">
                ลำดับความคืบหน้ามาตรฐาน SAM-DEV V1.4 (9 ขั้นตอน):
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                {canonical9Stages.map((stg) => {
                  const stgBadge = getStepStatusLabelThai(stg.status);
                  return (
                    <div
                      key={stg.stageNumber}
                      className="px-2.5 py-1.5 rounded bg-[var(--iw-surface)] border border-[var(--iw-border)] flex items-center justify-between gap-1.5 text-[11.5px]"
                    >
                      <span className="truncate font-medium text-[var(--iw-text)]">{stg.labelThai}</span>
                      <StatusBadge tone={stgBadge.tone}>{stgBadge.label}</StatusBadge>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Structured Failure Diagnostic Panel */}
        {diagnostic && (
          <div
            role="alert"
            className="rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/35 p-4 sm:p-5 space-y-3 text-[var(--iw-text)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[var(--iw-danger-fg)] font-bold text-[15px]">
                <Wrench className="w-5 h-5 shrink-0" aria-hidden="true" />
                <span>
                  วิเคราะห์สาเหตุการอัปเดตไม่สำเร็จ (Exit Code: {diagnostic.exitCode} · {diagnostic.errorCode})
                </span>
              </div>
              <StatusBadge tone="danger">
                ขั้นตอนที่ {diagnostic.failedStepNumber ?? '?'}: {diagnostic.failedStepName}
              </StatusBadge>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[13.5px]">
              <div className="p-3.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-danger)]/25 space-y-1">
                <div className="text-[12px] font-bold text-[var(--iw-danger-fg)]">สาเหตุที่ตรวจพบ</div>
                <div className="text-[var(--iw-text)] leading-relaxed">{diagnostic.detectedCause}</div>
              </div>
              <div className="p-3.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-danger)]/25 space-y-1">
                <div className="text-[12px] font-bold text-[var(--iw-primary-deep)]">แนวทางแก้ไขที่แนะนำ</div>
                <div className="text-[var(--iw-text)] leading-relaxed">{diagnostic.remediation}</div>
              </div>
            </div>
            <div className="text-[13px] text-[var(--iw-text-secondary)] bg-[var(--iw-surface)] px-3.5 py-2.5 rounded-lg border border-[var(--iw-danger)]/25">
              <span className="font-semibold text-[var(--iw-text)]">สถานะการย้อนกลับ: </span>
              {diagnostic.rollbackStatusThai}
              {(deployResult?.snapshotDir || deployResult?.backupDir) && (
                <span className="block font-mono text-[12px] text-[var(--iw-primary-deep)] mt-1">
                  Snapshot Path: {deployResult.snapshotDir || deployResult.backupDir}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Masked Execution Console Output + Copy Log */}
        {displayedLogText && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13px] font-bold text-[var(--iw-primary-deep)]">
                <Terminal className="w-4 h-4" aria-hidden="true" />
                <span>บันทึกการทำงานล่าสุด (ปกปิดรหัสผ่านและ Token อัตโนมัติ)</span>
              </div>
              <button
                type="button"
                onClick={() => handleCopyLogs(displayedLogText)}
                className="ent-btn-secondary h-7 px-2.5 text-[12px]"
              >
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                <span>คัดลอก Log</span>
              </button>
            </div>
            <pre className="p-4 rounded-xl bg-slate-950 text-slate-100 border border-[var(--iw-border)] text-[12px] font-mono overflow-x-auto max-h-64 whitespace-pre-wrap">
              {displayedLogText}
            </pre>
          </div>
        )}

        {/* Application-Only Rollback Card & Safety Separation */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-[var(--iw-border)]">
          <div className="p-4 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="font-bold text-[13.5px] text-[var(--iw-primary-deep)]">
                ย้อนกลับ Application รุ่นก่อนหน้า (Application-Only Rollback)
              </div>
              <StatusBadge tone={rollbackAvailable ? 'info' : 'neutral'}>
                {rollbackAvailable
                  ? `${availableSnapshots.length.toLocaleString('th-TH')} Snapshot`
                  : 'ยังไม่มี Snapshot'}
              </StatusBadge>
            </div>
            <p className="text-[13px] text-[var(--iw-text-secondary)] leading-relaxed">
              หากพบปัญหาหลังอัปเดต Application สามารถสั่งย้อนกลับเฉพาะโค้ดและโฟลเดอร์{' '}
              <span className="font-mono">dist/</span> จาก{' '}
              <span className="font-mono">{snapshotRoot}</span> ได้ทันที —{' '}
              <strong>ไม่แตะต้องฐานข้อมูล MySQL หรือไฟล์ .env</strong>
            </p>

            {availableSnapshots.length > 0 && (
              <div className="space-y-2">
                <select
                  aria-label="เลือก Application Snapshot สำหรับย้อนกลับ"
                  value={selectedSnapshotDir}
                  onChange={(e) => setSelectedSnapshotDir(e.target.value)}
                  disabled={deployRunning || rollbackRunning}
                  className="ent-input w-full text-[12.5px] font-mono"
                >
                  {availableSnapshots.map((snap) => (
                    <option
                      key={snap.snapshotDir}
                      value={snap.snapshotDir}
                      disabled={snap.rollbackEligible === false}
                    >
                      {snap.snapshotName}
                      {snap.commitBefore ? ` (${snap.commitBefore.slice(0, 8)})` : ''}
                      {snap.isLastKnownGood ? ' [Last Known Good]' : ''}
                      {snap.integrityStatus === 'VERIFIED' ? ' [SHA-256 Verified]' : ''}
                      {snap.integrityStatus === 'INVALID' ? ' [CORRUPT]' : ''}
                      {snap.rollbackEligible === false && snap.ineligibleReason
                        ? ` — ${snap.ineligibleReason}`
                        : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <button
              type="button"
              disabled={
                !webUpdateEnabled ||
                !identityValid ||
                !rollbackAvailable ||
                deployRunning ||
                rollbackRunning ||
                Boolean(deployStatus?.inProgress)
              }
              onClick={() => setRollbackConfirmOpen(true)}
              title={
                !webUpdateEnabled
                  ? `ปิดการสั่ง Rollback ผ่านหน้าเว็บชั่วคราว — ใช้ ${manualRollbackCommand}`
                  : !identityValid
                    ? 'Invalid Installation Identity: กรุณาใช้ Manual Rollback บนเซิร์ฟเวอร์'
                    : undefined
              }
              className="ent-btn-secondary w-full justify-center"
            >
              <RotateCcw className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>ย้อนกลับเวอร์ชันก่อนหน้า (Application Only)</span>
            </button>
          </div>

          <div className="p-4 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1.5">
            <div className="font-bold text-[13.5px] text-[var(--iw-primary-deep)]">
              การแยกส่วนฐานข้อมูลและการกู้คืน (Database Safety Boundary)
            </div>
            <p className="text-[13px] text-[var(--iw-text-secondary)] leading-relaxed">
              ระบบอัปเดตหน้าเว็บจะไม่สำรองฐานข้อมูล (mysqldump), ไม่รัน Migration อัตโนมัติ, และไม่รัน{' '}
              <span className="font-mono">npm test</span> บน Production หากมีไฟล์ปรับโครงสร้างฐานข้อมูลใหม่ ผู้ดูแลระบบ/DBA ต้องตรวจและรัน{' '}
              <span className="font-mono">npm run db:migrate</span> แยกต่างหากก่อนสั่งอัปเดต Application
            </p>
          </div>
        </div>
      </section>

      {/* ===================================================================
          ส่วน E: ประวัติการอัปเดต (Update History)
         =================================================================== */}
      <section aria-labelledby="section-history" className="his-surface overflow-hidden">
        <div className="px-5 py-4 bg-[var(--iw-surface-2)] border-b border-[var(--iw-border)] flex items-center justify-between gap-2">
          <h2 id="section-history" className="text-[15.5px] font-bold text-[var(--iw-text)] flex items-center gap-2">
            <History className="w-4.5 h-4.5 text-[var(--iw-primary)]" aria-hidden="true" />
            <span>5. ประวัติการอัปเดตระบบ ({historyRows.length.toLocaleString('th-TH')} รายการล่าสุด)</span>
          </h2>
        </div>

        {loading ? (
          <TableLoadingSkeleton rows={4} cols={6} />
        ) : (
          <>
            {/* Mobile Card View */}
            <div className="md:hidden divide-y divide-[var(--iw-border)]">
              {historyRows.length === 0 ? (
                <div className="p-8 text-center text-[13.5px] text-[var(--iw-text-muted)]">
                  ยังไม่มีประวัติการอัปเดตระบบ
                </div>
              ) : (
                historyRows.map((row) => (
                  <div key={row.id} className="p-4 space-y-2 bg-[var(--iw-surface)]">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-mono font-bold text-[13.5px] text-[var(--iw-text)]">
                          v{row.release_version} · {String(row.commit_sha || '').slice(0, 8)}
                        </div>
                        <div className="text-[12.5px] font-mono text-[var(--iw-text-muted)]">
                          {row.executed_at ? formatThaiDateTime(row.executed_at) : '—'}
                        </div>
                      </div>
                      <StatusBadge tone={row.status === 'SUCCESS' ? 'success' : 'danger'}>
                        {row.status === 'SUCCESS' ? 'สำเร็จ' : row.status}
                      </StatusBadge>
                    </div>
                    <div className="text-[12.5px] text-[var(--iw-text-secondary)]">
                      ผู้ดำเนินการ: <span className="font-semibold text-[var(--iw-text)]">{row.executed_by}</span>
                    </div>
                    {row.backup_archive_path && (
                      <div className="text-[12px] font-mono text-[var(--iw-text-muted)] break-all">
                        Snapshot: {row.backup_archive_path}
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => setSelectedHistoryRow(row)}
                      className="ent-btn-secondary w-full h-8 text-[12.5px]"
                    >
                      <PanelRightOpen className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                      <span>ดูรายละเอียดและ Log</span>
                    </button>
                  </div>
                ))
              )}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="his-table">
                <thead>
                  <tr>
                    <th>วันและเวลา</th>
                    <th>ผู้ดำเนินการ</th>
                    <th>เวอร์ชัน / Commit</th>
                    <th>ประเภท</th>
                    <th>สถานะ</th>
                    <th>Snapshot Path</th>
                    <th className="text-right">รายละเอียด</th>
                  </tr>
                </thead>
                <tbody>
                  {historyRows.length === 0 ? (
                    <TableEmptyState colSpan={7} title="ยังไม่มีประวัติการอัปเดตระบบ" />
                  ) : (
                    historyRows.map((row) => (
                      <tr key={row.id}>
                        <td className="font-mono text-[13px] tabular-nums whitespace-nowrap">
                          {row.executed_at ? formatThaiDateTime(row.executed_at) : '—'}
                        </td>
                        <td className="font-semibold text-[var(--iw-text)] font-mono">{row.executed_by}</td>
                        <td className="font-mono text-[13px]">
                          <div className="font-bold text-[var(--iw-text)]">{row.release_version}</div>
                          <div className="text-[12px] text-[var(--iw-text-muted)]">
                            {String(row.commit_sha || '').slice(0, 10)}
                          </div>
                        </td>
                        <td className="text-[12.5px] text-[var(--iw-text-secondary)]">{row.action_type}</td>
                        <td>
                          <StatusBadge tone={row.status === 'SUCCESS' ? 'success' : 'danger'}>
                            {row.status === 'SUCCESS' ? 'สำเร็จ' : row.status}
                          </StatusBadge>
                        </td>
                        <td className="font-mono text-[12px] text-[var(--iw-text-muted)] max-w-[260px] truncate" title={row.backup_archive_path || ''}>
                          {row.backup_archive_path || '—'}
                        </td>
                        <td className="text-right">
                          <button
                            type="button"
                            onClick={() => setSelectedHistoryRow(row)}
                            className="ent-btn-secondary h-8 px-3 text-[12.5px] whitespace-nowrap"
                          >
                            <PanelRightOpen className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                            <span>ดู Log</span>
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Confirm Application-Only Update Dialog with SAM-DEV V1.2 Password Re-Auth */}
      <ConfirmDialog
        open={deployConfirmOpen}
        onCancel={() => {
          if (!deployRunning) {
            setDeployConfirmOpen(false);
            setDeployConfirmPassword('');
            setDeployImpactAck(false);
          }
        }}
        onConfirm={executeSafeDeployment}
        title="ยืนยันการอัปเดต Application Sam_Att V2 Standalone"
        description={`ระบบจะสร้าง Application Snapshot (dist/ และ config) นอก Git Repository (${snapshotRoot}) ก่อนอัปเดตไปยัง Commit ${targetCommitShort} และรีสตาร์ทเฉพาะบริการ Sam_Att บนพอร์ต 4101 — ไม่แตะต้องฐานข้อมูล MariaDB, ไฟล์ .env, Procurement และไม่รัน iisreset`}
        confirmLabel={deployRunning ? 'กำลังดำเนินการ...' : 'ยืนยันอัปเดตระบบ'}
        cancelLabel="ยกเลิก"
        variant="primary"
        loading={deployRunning}
        confirmDisabled={!deployImpactAck || !deployConfirmPassword.trim()}
      >
        <div className="space-y-3 text-[13px] text-[var(--iw-text)]">
          {eligibleForwardCandidates.length > 0 ? (
            <div className="space-y-1">
              <label htmlFor="approved-release-select" className="ent-label">
                เลือกรุ่นใหม่ที่ผ่านการอนุมัติ (Forward Update Candidates)
              </label>
              <select
                id="approved-release-select"
                value={selectedApprovedReleaseId}
                onChange={(e) => setSelectedApprovedReleaseId(e.target.value)}
                className="ent-input w-full font-mono text-[12.5px]"
              >
                {eligibleForwardCandidates.map((rel: any) => (
                  <option key={rel.id} value={rel.id}>
                    {rel.releaseTag} · {String(rel.commitSha || '').slice(0, 8)} (minSchema {rel.minSchemaVersion})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="p-3 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] text-[12.5px] text-[var(--iw-text-secondary)]">
              {approvedReleases.length > 0
                ? 'ไม่มีรุ่นใหม่กว่าเวอร์ชันปัจจุบันใน approved-releases.json (รุ่นเดิมทั้งหมดถูกจำแนกเป็นประวัติ/Rollback)'
                : 'ยังไม่มีรายการรุ่นอัปเดตที่ผ่านการอนุมัติใน approved-releases.json'}
            </div>
          )}

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] cursor-pointer">
            <input
              type="checkbox"
              checked={deployImpactAck}
              onChange={(e) => setDeployImpactAck(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-[var(--iw-border-strong)] accent-[var(--iw-primary)]"
            />
            <span className="text-[12.5px] leading-relaxed text-[var(--iw-text)]">
              ข้าพเจ้ารับทราบว่าบริการ <span className="font-mono font-semibold">SamAttV2Standalone</span> บนพอร์ต 4101 จะรีสตาร์ทชั่วคราวประมาณ 15–60 วินาที และฐานข้อมูลจะไม่ถูกแก้ไข
            </span>
          </label>

          <div className="space-y-1">
            <label htmlFor="deploy-confirm-password" className="ent-label">
              รหัสผ่านบัญชี ADMIN ปัจจุบัน (Re-Authentication)
            </label>
            <input
              id="deploy-confirm-password"
              type="password"
              autoComplete="current-password"
              value={deployConfirmPassword}
              onChange={(e) => setDeployConfirmPassword(e.target.value)}
              placeholder="กรอกรหัสผ่าน ADMIN เพื่อยืนยันคำสั่งอัปเดต"
              className="ent-input w-full text-[13px]"
            />
          </div>
        </div>
      </ConfirmDialog>

      {/* Confirm Application-Only Rollback Dialog with SAM-DEV V1.2 Password Re-Auth */}
      <ConfirmDialog
        open={rollbackConfirmOpen}
        onCancel={() => {
          if (!rollbackRunning) {
            setRollbackConfirmOpen(false);
            setRollbackConfirmPassword('');
            setRollbackImpactAck(false);
          }
        }}
        onConfirm={executeAppRollback}
        title="ยืนยันการย้อนกลับเวอร์ชัน Application (Application Only)"
        description={`ระบบจะคืนค่าซอร์สโค้ดและโฟลเดอร์ dist/ จาก Snapshot (${selectedSnapshotDir || 'ล่าสุด'}) และรีสตาร์ทเฉพาะบริการ Sam_Att บนพอร์ต 4101 — ฐานข้อมูล MariaDB samchuk_attendance_v2 และไฟล์ .env จะไม่ถูกแก้ไข`}
        confirmLabel={rollbackRunning ? 'กำลังย้อนกลับ...' : 'ยืนยันย้อนกลับ Application'}
        cancelLabel="ยกเลิก"
        variant="danger"
        loading={rollbackRunning}
        confirmDisabled={!rollbackImpactAck || !rollbackConfirmPassword.trim()}
      >
        <div className="space-y-3 text-[13px] text-[var(--iw-text)]">
          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/35 cursor-pointer">
            <input
              type="checkbox"
              checked={rollbackImpactAck}
              onChange={(e) => setRollbackImpactAck(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-[var(--iw-danger)]/40 accent-[var(--iw-danger)]"
            />
            <span className="text-[12.5px] leading-relaxed text-[var(--iw-text)]">
              ข้าพเจ้ารับทราบว่าจะคืนค่าเฉพาะ Application จาก Snapshot ที่เลือกและรีสตาร์ทบริการ Sam_Att โดยไม่แตะต้องฐานข้อมูล
            </span>
          </label>

          <div className="space-y-1">
            <label htmlFor="rollback-confirm-password" className="ent-label">
              รหัสผ่านบัญชี ADMIN ปัจจุบัน (Re-Authentication)
            </label>
            <input
              id="rollback-confirm-password"
              type="password"
              autoComplete="current-password"
              value={rollbackConfirmPassword}
              onChange={(e) => setRollbackConfirmPassword(e.target.value)}
              placeholder="กรอกรหัสผ่าน ADMIN เพื่อยืนยันการย้อนกลับ"
              className="ent-input w-full text-[13px]"
            />
          </div>
        </div>
      </ConfirmDialog>

      {/* Live 8-Step Progress Dialog (Detached Survival) */}
      <ProgressDialog
        open={deployProgressOpen}
        title={
          activeJob?.jobType === 'APP_ROLLBACK'
            ? 'กำลังย้อนกลับ Application Sam_Att'
            : 'กำลังดำเนินการอัปเดต Application Sam_Att'
        }
        stageLabel={reconnectingRestart ? 'กำลังรอ Sam_Att รีสตาร์ท' : 'Application-Only 8 Steps'}
        stepLabel={deployProgressStep}
        percent={deployProgressPercent}
        status={deployProgressStatus}
        summaryText={deployProgressStatus === 'SUCCESS' ? deployProgressStep : null}
        errorMessage={deployProgressError}
        onClose={() => setDeployProgressOpen(false)}
        details={
          <div className="space-y-3">
            {reconnectingRestart && (
              <div className="p-2.5 rounded-lg bg-[var(--iw-primary-soft)] border border-[var(--iw-border-strong)] text-[12px] text-[var(--iw-primary-deep)] font-medium">
                กำลังเริ่มต้นระบบเวอร์ชันใหม่ กรุณารอสักครู่ (ไม่ต้องรีเฟรชหน้าเว็บ)
              </div>
            )}
            <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
              {displayedSteps.map((step) => {
                const badge = getStepStatusLabelThai(step.status);
                return (
                  <div
                    key={step.stepNumber}
                    className="px-3 py-2 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)] flex items-center justify-between gap-2 text-[12px]"
                  >
                    <span className="font-medium text-[var(--iw-text)] truncate">{step.stepLabelThai}</span>
                    <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                  </div>
                );
              })}
            </div>
            {displayedLogText && (
              <pre className="p-3 rounded-lg bg-slate-950 text-slate-100 border border-[var(--iw-border)] font-mono text-[11px] max-h-40 overflow-auto whitespace-pre-wrap">
                {displayedLogText}
              </pre>
            )}
          </div>
        }
      />

      {/* History Detail Centered Modal */}
      <CenteredModal
        open={Boolean(selectedHistoryRow)}
        onClose={() => setSelectedHistoryRow(null)}
        size="lg"
        testId="deployment-history-detail-modal"
        kickerText="รายละเอียดประวัติการอัปเดตระบบ"
        title={
          selectedHistoryRow
            ? `รุ่น ${selectedHistoryRow.release_version} (${selectedHistoryRow.status})`
            : ''
        }
        subtitle={
          selectedHistoryRow
            ? `รหัสรายการ #${selectedHistoryRow.id} · โดย ${selectedHistoryRow.executed_by}`
            : ''
        }
      >
        {selectedHistoryRow && (
          <div className="space-y-4 text-[13.5px]">
            <div className="p-4 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] text-[var(--iw-text)] space-y-2 font-mono text-[12.5px]">
              <div>
                เวลาดำเนินการ:{' '}
                {selectedHistoryRow.executed_at
                  ? formatThaiDateTime(selectedHistoryRow.executed_at)
                  : '—'}
              </div>
              <div>ผู้ดำเนินการ: {selectedHistoryRow.executed_by}</div>
              <div>ประเภท: {selectedHistoryRow.action_type}</div>
              <div>Commit SHA: {selectedHistoryRow.commit_sha}</div>
              <div>Snapshot Path: {selectedHistoryRow.backup_archive_path || '—'}</div>
              <div>Artifact Verification: {selectedHistoryRow.artifact_sha256 || '—'}</div>
            </div>
            <div>
              <div className="font-bold text-[var(--iw-text)] mb-2">
                บันทึกการทำงาน / สาเหตุข้อผิดพลาด (Masked Log)
              </div>
              <pre className="p-4 rounded-xl bg-slate-950 text-slate-100 border border-[var(--iw-border)] font-mono text-[12px] overflow-x-auto whitespace-pre-wrap">
                {selectedHistoryRow.notes || 'ไม่มีบันทึกเพิ่มเติม'}
              </pre>
            </div>
          </div>
        )}
      </CenteredModal>
        </>
      )}
    </div>
  );
}
