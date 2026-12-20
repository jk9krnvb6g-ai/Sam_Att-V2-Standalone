/**
 * ============================================================================
 * ศูนย์อัปเดตระบบจาก GitHub (GitHub Update Center & Safe Deployment Console)
 * ไฟล์: frontend/src/components/deployment/GitHubUpdateCenter.tsx
 * ============================================================================
 * แสดงผลเฉพาะผู้ดูแลระบบ (ADMIN Only):
 *   A. สถานะเวอร์ชันและเปรียบเทียบ Commit กับ GitHub จริง (Read-Only)
 *   B. รายละเอียดการเปลี่ยนแปลงภาษาไทยแบบ Evidence-Based (6 หมวดหมู่ + ประวัติ Commit)
 *   C. ตรวจสอบความพร้อมก่อนอัปเดต (Readiness Checklist & Migration Gate)
 *   D. ดำเนินการอัปเดตอย่างปลอดภัย + วิเคราะห์ข้อผิดพลาด + นโยบาย Rollback แยกโค้ด/ฐานข้อมูล
 *   E. ประวัติการอัปเดตระบบและประวัติ Database Migration พร้อมดู Log ที่ปกปิดข้อมูลลับแล้ว
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Database,
  ExternalLink,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  Info,
  Lock,
  PanelRightOpen,
  RefreshCw,
  Rocket,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react';
import { apiRequest, ApiClientError, type UserRole } from '../../services/api.ts';
import { ErrorBanner } from '../StatusText.tsx';
import {
  ConfirmDialog,
  NotificationBanner,
  PageHeader,
  ProgressDialog,
  CenteredModal,
  StatusBadge,
  TableEmptyState,
  TablePaginationBar,
  type PageSizeOption,
} from '../common/SharedComponents.tsx';
import { useToast } from '../common/ToastContext.tsx';
import { PageHelpAction } from '../common/ContextualHelp.tsx';
import type { NavViewKey } from '../layout/Sidebar.tsx';
import { formatThaiDateTime } from '../../utils/thaiFormat.ts';

interface DeploymentDiagnostics {
  failedStep: string;
  errorCode: string;
  detectedCause: string;
  remediationSteps: string[];
  exitCode: number;
  rolledBack: boolean;
  requiresAdminDatabaseRestore: boolean;
}

interface ReadinessItem {
  id: string;
  label: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  blocking: boolean;
  detail: string;
}

interface ChangelogItem {
  text: string;
  originalText: string;
  category: string;
  commitSha?: string | null;
  releaseTag?: string | null;
  date?: string | null;
  author?: string | null;
}

interface ChangelogCategory {
  key: string;
  labelThai: string;
  items: ChangelogItem[];
}

export function GitHubUpdateCenter({
  userRole,
  onNavigate,
  onUpdateBadgeChange,
}: {
  userRole?: UserRole;
  onNavigate?: (view: NavViewKey) => void;
  onUpdateBadgeChange?: (hasUpdate: boolean) => void;
}) {
  const toast = useToast();
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [deployStatus, setDeployStatus] = useState<any>(null);
  const [updateReport, setUpdateReport] = useState<any>(null);

  // Changelog UI expansion state
  const [showOriginalCommitList, setShowOriginalCommitList] = useState(false);
  const [showAppliedMigrations, setShowAppliedMigrations] = useState(false);
  const [selectedHistoryRow, setSelectedHistoryRow] = useState<any | null>(null);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyPageSize, setHistoryPageSize] = useState<PageSizeOption>(25);

  // Safe Update Execution (Application-Only 8 Steps + Re-Auth)
  const [confirmDeployOpen, setConfirmDeployOpen] = useState(false);
  const [deployImpactAck, setDeployImpactAck] = useState(false);
  const [deployConfirmPassword, setDeployConfirmPassword] = useState('');

  const [deployProgressOpen, setDeployProgressOpen] = useState(false);
  const [deployRunning, setDeployRunning] = useState(false);
  const [reconnectingRestart, setReconnectingRestart] = useState(false);
  const [deployStepLabel, setDeployStepLabel] = useState('เตรียมความพร้อมก่อนอัปเดตระบบ...');
  const [deployPercent, setDeployPercent] = useState<number | null>(null);
  const [deployResultState, setDeployResultState] = useState<'RUNNING' | 'SUCCESS' | 'FAILED'>(
    'RUNNING'
  );
  const [deploySummaryText, setDeploySummaryText] = useState<string | null>(null);
  const [deployErrorText, setDeployErrorText] = useState<string | null>(null);
  const [lastDeployOutput, setLastDeployOutput] = useState<string | null>(null);
  const [lastDiagnostics, setLastDiagnostics] = useState<DeploymentDiagnostics | null>(null);
  const [lastDeployMeta, setLastDeployMeta] = useState<{
    exitCode?: number;
    backupDir?: string | null;
    commitBefore?: string | null;
    commitAfter?: string | null;
    requiresAdminDatabaseRestore?: boolean;
  } | null>(null);

  const onUpdateBadgeChangeRef = useRef(onUpdateBadgeChange);
  useEffect(() => {
    onUpdateBadgeChangeRef.current = onUpdateBadgeChange;
  }, [onUpdateBadgeChange]);

  const toastRef = useRef(toast);
  useEffect(() => {
    toastRef.current = toast;
  }, [toast]);

  const mountedRef = useRef(true);
  const activeControllerRef = useRef<AbortController | null>(null);
  const inFlightCheckRef = useRef<Promise<void> | null>(null);
  const inFlightForceRef = useRef(false);
  const requestSeqRef = useRef(0);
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

  const refreshStatusAndCheck = useCallback(
    async (opts?: { showToast?: boolean; force?: boolean }) => {
      const force = Boolean(opts?.force);
      if (inFlightCheckRef.current) {
        if (!force || inFlightForceRef.current) {
          return inFlightCheckRef.current;
        }
        activeControllerRef.current?.abort();
      }

      const seq = ++requestSeqRef.current;
      const controller = new AbortController();
      activeControllerRef.current = controller;
      inFlightForceRef.current = force;

      setCheckingUpdates(true);
      setError(null);
      if (opts?.showToast) {
        setNotice(null);
      }

      let task!: Promise<void>;
      task = (async () => {
        try {
          const checkEndpoint = force
            ? '/deployment/check-updates?force=true'
            : '/deployment/check-updates';

          const [statusRes, checkRes] = await Promise.all([
            apiRequest('/deployment/status', { signal: controller.signal }),
            apiRequest(checkEndpoint, {
              method: 'POST',
              body: JSON.stringify({ force }),
              signal: controller.signal,
            }),
          ]);

          if (controller.signal.aborted || !mountedRef.current || seq !== requestSeqRef.current) {
            return;
          }

          setDeployStatus(statusRes);
          setUpdateReport(checkRes);

          const approvedUpdateAvailable = Boolean(checkRes?.approvedUpdateAvailable);
          const isInformationalGithubAhead =
            !approvedUpdateAvailable &&
            (Boolean(checkRes?.hasUpdates) || checkRes?.versionStatus === 'UPDATE_AVAILABLE');
          onUpdateBadgeChangeRef.current?.(approvedUpdateAvailable);

          if (opts?.showToast) {
            const currentToast = toastRef.current;
            if (checkRes?.versionStatus === 'GITHUB_UNREACHABLE' || checkRes?.githubReachable === false) {
              currentToast.warning(
                'ไม่สามารถตรวจสอบ GitHub ได้',
                checkRes?.githubError ||
                  checkRes?.statusDescriptionThai ||
                  'กรุณาตรวจสอบการเชื่อมต่ออินเทอร์เน็ตของเซิร์ฟเวอร์'
              );
            } else if (checkRes?.checksumMismatches?.length > 0) {
              currentToast.error(
                'พบ Checksum ของ Migration ไม่ตรงกัน',
                'ระบบระงับการอัปเดตเพื่อความปลอดภัย กรุณาตรวจสอบรายละเอียด'
              );
            } else if (checkRes?.pendingMigrations?.length > 0) {
              const msg = 'เวอร์ชันนี้ต้องมีการปรับปรุงโครงสร้างฐานข้อมูล กรุณาติดต่อผู้ดูแลระบบก่อนอัปเดต';
              setNotice(msg);
              currentToast.warning('พบการเปลี่ยนแปลงโครงสร้างฐานข้อมูล', msg);
            } else if (approvedUpdateAvailable && checkRes?.approvedUpdateCandidate) {
              const msg = `พบเวอร์ชันใหม่ที่ผ่านการอนุมัติแล้ว: ${checkRes.approvedUpdateCandidate.releaseTag}`;
              setNotice(msg);
              currentToast.info('พบเวอร์ชันใหม่ที่ผ่านการอนุมัติ', msg);
            } else if (isInformationalGithubAhead) {
              const msg = 'GitHub มี Commit ใหม่ แต่ยังไม่มีรุ่นที่ผ่านการอนุมัติใน approved-releases.json (แสดงข้อมูลอ้างอิงเท่านั้น)';
              setNotice(msg);
              currentToast.info('GitHub มีข้อมูลใหม่ (อ้างอิงเท่านั้น)', msg);
            } else if (checkRes?.versionStatus === 'UP_TO_DATE' || checkRes?.status === 'UP_TO_DATE') {
              setNotice('ระบบเป็นเวอร์ชันล่าสุดตรงกับ GitHub แล้ว');
              currentToast.success('ตรวจสอบเวอร์ชันแล้ว', 'ระบบเป็นเวอร์ชันล่าสุดแล้ว');
            } else {
              setNotice(checkRes?.statusDescriptionThai || 'ตรวจสอบสถานะระบบเรียบร้อยแล้ว');
              currentToast.info('ตรวจสอบเวอร์ชันแล้ว', checkRes?.statusLabelThai || 'ตรวจสอบเรียบร้อยแล้ว');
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
            setError({ message: 'ไม่สามารถโหลดข้อมูลศูนย์อัปเดตระบบได้' });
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
            setCheckingUpdates(false);
            setLoadingInitial(false);
          }
        }
      })();

      inFlightCheckRef.current = task;
      return task;
    },
    []
  );

  useEffect(() => {
    mountedRef.current = true;
    void refreshStatusAndCheck({ showToast: false, force: false });
    return () => {
      mountedRef.current = false;
      activeControllerRef.current?.abort();
      activeControllerRef.current = null;
      inFlightCheckRef.current = null;
      inFlightForceRef.current = false;
      stopJobPolling();
    };
  }, [refreshStatusAndCheck, stopJobPolling]);

  // Derived real values from backend response
  const github = updateReport?.github || null;
  const changelog = updateReport?.changelog || null;
  const readiness = updateReport?.readiness || null;
  const versionStatus: string = updateReport?.versionStatus || 'DIVERGED_OR_UNKNOWN';
  const releaseAvailability: string = updateReport?.releaseAvailability || 'NONE';

  const pendingMigrations: string[] = updateReport?.pendingMigrations || [];
  const pendingMigrationDetails: any[] = updateReport?.pendingMigrationDetails || [];
  const appliedMigrations: any[] = updateReport?.appliedMigrations || [];
  const checksumMismatches: any[] = updateReport?.checksumMismatches || [];
  const hasPendingMigrations = pendingMigrations.length > 0;
  const hasChecksumMismatch = checksumMismatches.length > 0;

  const installedVersion: string =
    github?.installed?.version || deployStatus?.packageVersion || '2.0.0';
  const currentCommitSha: string =
    updateReport?.currentCommit || github?.installed?.commitSha || 'unknown';
  const targetCommitSha: string =
    updateReport?.targetCommit || github?.remote?.targetCommitSha || 'unknown';
  const latestReleaseTag: string | null = github?.remote?.latestReleaseTag || null;
  const checkedAt: string | null = updateReport?.checkedAt || null;
  const repoFullName: string =
    github?.repository?.fullName ||
    deployStatus?.repository?.fullName ||
    'jk9krnvb6g-ai/Sam_Att-V2-Standalone';
  const repoBranch: string =
    github?.repository?.branch || deployStatus?.repository?.branch || 'main';
  const repoHtmlUrl: string =
    github?.repository?.htmlUrl || `https://github.com/${repoFullName}`;

  const readinessChecks: ReadinessItem[] = readiness?.checks || [];
  const releaseSelection = updateReport?.releaseSelection || deployStatus?.releaseSelection || null;
  const approvedUpdateAvailable: boolean = Boolean(
    updateReport?.approvedUpdateAvailable ?? deployStatus?.approvedUpdateAvailable
  );
  const informationalLatest = updateReport?.informationalLatest || deployStatus?.informationalLatest || null;
  const isUpToDate =
    (versionStatus === 'UP_TO_DATE' || releaseSelection?.selectionStatus === 'UP_TO_DATE') &&
    !approvedUpdateAvailable &&
    !hasPendingMigrations &&
    !hasChecksumMismatch;
  const webUpdateEnabled: boolean = Boolean(
    updateReport?.webUpdateEnabled ?? deployStatus?.webUpdateEnabled
  );
  const manualUpdateCommand: string =
    updateReport?.manualUpdateCommand || deployStatus?.manualUpdateCommand || '.\\Update.ps1';
  const modeStatus =
    updateReport?.modeStatus ?? deployStatus?.modeStatus ?? readiness?.modeStatus ?? null;
  const blockingReasons: string[] = Array.isArray(updateReport?.manualUpdateDisabledReasons) &&
    updateReport.manualUpdateDisabledReasons.length > 0
    ? updateReport.manualUpdateDisabledReasons
    : Array.isArray(modeStatus?.modeB_ManualWebUpdate?.blockingReasons) &&
        modeStatus.modeB_ManualWebUpdate.blockingReasons.length > 0
      ? modeStatus.modeB_ManualWebUpdate.blockingReasons
      : Array.isArray(readiness?.blockingReasons) && readiness.blockingReasons.length > 0
        ? readiness.blockingReasons
        : readinessChecks
            .filter((c) => c.status === 'FAIL' && c.blocking)
            .map((c) => `${c.label}: ${c.detail}`);
  const modeBAllowed =
    modeStatus?.modeB_ManualWebUpdate !== undefined
      ? Boolean(modeStatus.modeB_ManualWebUpdate.enabled)
      : Boolean(readiness?.canExecuteUpdate ?? readiness?.canDeploy);

  const canExecuteUpdate =
    webUpdateEnabled &&
    approvedUpdateAvailable &&
    releaseSelection?.selectionStatus !== 'ORDERING_UNPROVABLE' &&
    Boolean(readiness?.canExecuteUpdate ?? readiness?.canDeploy) &&
    modeBAllowed &&
    !isUpToDate &&
    !deployRunning &&
    !Boolean(deployStatus?.inProgress) &&
    !hasPendingMigrations &&
    !hasChecksumMismatch;

  const historyItems: any[] = deployStatus?.history || [];
  const pagedHistory = useMemo(() => {
    if (historyPageSize === 'ALL') return historyItems;
    const start = (historyPage - 1) * historyPageSize;
    return historyItems.slice(start, start + historyPageSize);
  }, [historyItems, historyPage, historyPageSize]);

  function startDetachedPolling(jobId: string) {
    if (!jobId || !mountedRef.current || pollingJobIdRef.current === jobId) return;
    stopJobPolling();
    pollingJobIdRef.current = jobId;
    let reconnectCount = 0;

    const tick = async () => {
      if (!mountedRef.current || pollingJobIdRef.current !== jobId) return;
      const controller = new AbortController();
      pollControllerRef.current = controller;
      try {
        const res = await apiRequest<any>(
          `/deployment/progress?jobId=${encodeURIComponent(jobId)}`,
          { signal: controller.signal }
        );
        if (!mountedRef.current || controller.signal.aborted || pollingJobIdRef.current !== jobId) {
          return;
        }
        reconnectCount = 0;
        setReconnectingRestart(false);
        const job = res?.job;
        if (job) {
          setDeployStepLabel(job.currentStepLabelThai || 'กำลังอัปเดต Application...');
          if (typeof job.progressPercent === 'number') setDeployPercent(job.progressPercent);
          if (Array.isArray(job.logTail) && job.logTail.length > 0) {
            setLastDeployOutput(job.logTail.join('\n'));
          }
          if (job.status === 'PENDING' || job.status === 'RUNNING') {
            pollTimeoutRef.current = setTimeout(() => void tick(), 2000);
            return;
          }
          stopJobPolling();
          setDeployRunning(false);
          if (job.status === 'SUCCESS' || job.status === 'NO_CHANGES') {
            setDeployPercent(100);
            setDeployResultState('SUCCESS');
            const okText =
              job.status === 'NO_CHANGES'
                ? 'เป็นเวอร์ชันล่าสุดแล้ว'
                : 'อัปเดต Application Sam_Att และตรวจสอบ Health Check สำเร็จแล้ว';
            setDeployStepLabel(okText);
            setDeploySummaryText(okText);
            setNotice(okText);
            toastRef.current.success('อัปเดตระบบสำเร็จ', okText);
            await refreshStatusAndCheck({ showToast: false });
          } else {
            const failMsg =
              job.errorMessage || 'การอัปเดตไม่สำเร็จ ระบบย้อนกลับ Application รุ่นเดิมแล้ว';
            setDeployResultState('FAILED');
            setDeployErrorText(failMsg);
            setError({ code: job.errorCode || 'DEPLOYMENT_FAILED', message: failMsg });
            await refreshStatusAndCheck({ showToast: false });
          }
          return;
        }
        pollTimeoutRef.current = setTimeout(() => void tick(), 2000);
      } catch (err) {
        if (!mountedRef.current || controller.signal.aborted || pollingJobIdRef.current !== jobId) {
          return;
        }
        const transient =
          !(err instanceof ApiClientError) ||
          err.status === 0 ||
          err.status === 502 ||
          err.status === 503 ||
          err.status === 504;
        if (transient && reconnectCount < 90) {
          reconnectCount++;
          setReconnectingRestart(true);
          setDeployStepLabel('กำลังเริ่มต้นระบบเวอร์ชันใหม่ กรุณารอสักครู่');
          pollTimeoutRef.current = setTimeout(() => void tick(), 2000);
          return;
        }
        stopJobPolling();
        setReconnectingRestart(false);
        setDeployRunning(false);
        setDeployResultState('FAILED');
        setDeployErrorText('ขาดการเชื่อมต่อกับเซิร์ฟเวอร์เกินกำหนด');
      }
    };
    void tick();
  }

  function handleClickPrimaryUpdateButton() {
    if (!canExecuteUpdate) {
      return;
    }
    if (hasChecksumMismatch) {
      setError({
        code: 'MIGRATION_CHECKSUM_MISMATCH',
        message: 'ไม่สามารถอัปเดตได้เนื่องจากพบ Checksum ของไฟล์ Migration เดิมไม่ตรงกับฐานข้อมูล',
      });
      return;
    }
    if (hasPendingMigrations) {
      setError({
        code: 'DB_SCHEMA_CHANGE_BLOCKED',
        message: 'เวอร์ชันนี้ต้องมีการปรับปรุงโครงสร้างฐานข้อมูล กรุณาติดต่อผู้ดูแลระบบก่อนอัปเดต',
      });
      return;
    }
    setConfirmDeployOpen(true);
  }

  async function handleExecuteSafeUpdate() {
    if (!deployImpactAck || !deployConfirmPassword.trim()) {
      setError({
        code: 'PASSWORD_CONFIRMATION_REQUIRED',
        message: 'กรุณายืนยันการรับทราบผลกระทบและกรอกรหัสผ่าน ADMIN ก่อนเริ่มอัปเดต',
      });
      return;
    }
    const submittedPassword = deployConfirmPassword;
    const submittedImpactAck = deployImpactAck;
    setDeployConfirmPassword('');
    setDeployImpactAck(false);
    setConfirmDeployOpen(false);
    setError(null);
    setNotice(null);
    setDeployRunning(true);
    setDeployProgressOpen(true);
    setDeployResultState('RUNNING');
    setReconnectingRestart(false);
    setDeployStepLabel('กำลังสร้าง Application Snapshot · อัปเดตโค้ด · Build · ตรวจ Health Check (ไม่แตะต้องฐานข้อมูล)...');
    setDeployPercent(10);
    setDeploySummaryText(null);
    setDeployErrorText(null);
    setLastDiagnostics(null);
    setLastDeployMeta(null);

    try {
      const res = await apiRequest<any>('/deployment/run-bat', {
        method: 'POST',
        body: JSON.stringify({
          confirmRun: true,
          confirmPassword: submittedPassword,
          impactAcknowledged: submittedImpactAck,
        }),
      });

      if (res.detached || res.status === 'RUNNING') {
        const jobId = res.jobId || res.job?.jobId;
        if (jobId) {
          startDetachedPolling(jobId);
          return;
        }
      }

      setDeployPercent(100);
      setDeployResultState('SUCCESS');
      setDeployStepLabel('อัปเดตระบบ Sam_Att และตรวจสอบหลังอัปเดตสำเร็จ');
      setDeploySummaryText(
        res.message || 'อัปเดต Application Sam_Att V2 Standalone สำเร็จเรียบร้อยแล้ว (Exit Code: 0)'
      );
      setLastDeployOutput(res.output || null);
      setLastDeployMeta({
        exitCode: res.exitCode ?? 0,
        backupDir: res.snapshotDir || res.backupDir || null,
        commitBefore: res.commitBefore || null,
        commitAfter: res.commitAfter || null,
        requiresAdminDatabaseRestore: false,
      });
      setNotice('อัปเดตระบบ Sam_Att สำเร็จเรียบร้อยแล้ว');
      toast.success('อัปเดตระบบ Sam_Att สำเร็จแล้ว', res.message);
      setDeployRunning(false);
      await refreshStatusAndCheck({ showToast: false });
    } catch (err) {
      setDeployRunning(false);
      setDeployPercent(null);

      if (err instanceof ApiClientError) {
        const d = err.data || {};
        setDeployResultState('FAILED');
        setDeployStepLabel(
          d.diagnostics?.failedStep ||
            `การอัปเดตระบบไม่สำเร็จ${typeof d.exitCode === 'number' ? ` (Exit Code: ${d.exitCode})` : ''}`
        );
        setDeployErrorText(err.message);
        if (d.diagnostics) {
          setLastDiagnostics(d.diagnostics);
        }
        if (d.output || d.errorOutput) {
          setLastDeployOutput([d.output, d.errorOutput].filter(Boolean).join('\n'));
        }
        setLastDeployMeta({
          exitCode: typeof d.exitCode === 'number' ? d.exitCode : 1,
          backupDir: d.snapshotDir || d.backupDir || null,
          requiresAdminDatabaseRestore: false,
        });
        setError({ code: err.code, message: err.message });
      } else {
        setDeployResultState('FAILED');
        setDeployStepLabel('การอัปเดตระบบไม่สำเร็จ');
        const msg = 'เกิดข้อผิดพลาดระหว่างรันสคริปต์อัปเดตระบบ';
        setDeployErrorText(msg);
        setError({ message: msg });
      }

      try {
        const statusRes = await apiRequest('/deployment/status');
        setDeployStatus(statusRes);
      } catch {
        // Keep last loaded status
      }
    }
  }

  function getStatusTone(st: string): 'success' | 'primary' | 'warning' | 'danger' {
    if (st === 'UP_TO_DATE') return 'success';
    if (st === 'UPDATE_AVAILABLE') return 'primary';
    if (st === 'GITHUB_UNREACHABLE') return 'danger';
    return 'warning';
  }

  function getCategoryTone(catKey: string): 'primary' | 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
    switch (catKey) {
      case 'features':
        return 'primary';
      case 'fixes':
        return 'info';
      case 'security':
        return 'warning';
      case 'database':
        return 'warning';
      case 'breaking':
        return 'danger';
      default:
        return 'neutral';
    }
  }

  const rawCategories = changelog?.categories;
  const changelogCategories: ChangelogCategory[] = Array.isArray(rawCategories)
    ? rawCategories
    : rawCategories && typeof rawCategories === 'object'
      ? Object.entries(rawCategories)
          .filter(([, items]) => Array.isArray(items) && items.length > 0)
          .map(([key, items]) => ({
            key,
            labelThai: key,
            items: items as any[],
          }))
      : [];
  const changelogCommits: any[] = Array.isArray(changelog?.commits) ? changelog.commits : [];
  const changelogReleases: any[] = Array.isArray(changelog?.releasesIncluded)
    ? changelog.releasesIncluded
    : [];

  return (
    <div className="space-y-6">
      <PageHeader
        category="ระบบและผู้ดูแล"
        title="ศูนย์อัปเดตระบบ (GitHub Update Center)"
        subtitle={`ตรวจสอบเวอร์ชันและรายละเอียดการเปลี่ยนแปลงจาก GitHub (${repoFullName} · branch ${repoBranch}) พร้อมตรวจสอบความพร้อมและอัปเดตเฉพาะ Sam_Att อย่างปลอดภัย`}
        actions={
          <>
            <PageHelpAction guideKey="deployment" userRole={userRole} onNavigate={onNavigate} />
            <button
              type="button"
              disabled={checkingUpdates || deployRunning}
              onClick={() => refreshStatusAndCheck({ showToast: true, force: true })}
              className="ent-btn-secondary"
            >
              <RefreshCw
                className={`w-4 h-4 ${checkingUpdates ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{checkingUpdates ? 'กำลังตรวจสอบ...' : 'ตรวจสอบเวอร์ชันอีกครั้ง'}</span>
            </button>
            <button
              type="button"
              disabled={!canExecuteUpdate}
              onClick={handleClickPrimaryUpdateButton}
              title={
                !canExecuteUpdate && blockingReasons.length > 0
                  ? blockingReasons[0]
                  : undefined
              }
              className="ent-btn-primary"
            >
              {hasPendingMigrations ? (
                <Lock className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Rocket className="w-4 h-4" aria-hidden="true" />
              )}
              <span>
                {deployRunning
                  ? 'กำลังอัปเดตระบบ...'
                  : isUpToDate
                    ? 'เป็นเวอร์ชันล่าสุดแล้ว'
                    : hasPendingMigrations
                      ? 'ต้องปรับปรุง DB ก่อนอัปเดต'
                      : 'อัปเดตระบบ'}
              </span>
            </button>
          </>
        }
      />

      <ErrorBanner error={error} onRetry={() => refreshStatusAndCheck({ showToast: false })} />
      <NotificationBanner message={notice} onClose={() => setNotice(null)} />
      {deployStatus && !webUpdateEnabled && (
        <div
          role="status"
          className="p-4 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/40 text-[var(--iw-warning-fg)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-[13px]"
        >
          <div className="flex items-start gap-2">
            <Lock className="w-4.5 h-4.5 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              ปิดการอัปเดตผ่านหน้าเว็บชั่วคราว (ค่าเริ่มต้น <span className="font-mono font-semibold">SAM_ATT_WEB_UPDATE_ENABLED=false</span> · ไม่ได้เกิดจาก <span className="font-mono">autoUpdate=false</span> ของ Mode C) — ใช้ Manual Update Fallback บนเซิร์ฟเวอร์:{' '}
              <code className="px-1.5 py-0.5 rounded bg-[var(--iw-surface)] border border-[var(--iw-warning)]/40 font-mono text-[12px]">{manualUpdateCommand}</code>
            </span>
          </div>
          <StatusBadge tone="warning">Web Update ปิดอยู่</StatusBadge>
        </div>
      )}
      <div className="p-3.5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] text-[12.5px] text-[var(--iw-text-secondary)] flex flex-wrap items-center justify-between gap-2">
        <span>
          <strong className="text-[var(--iw-text)]">นโยบาย 3 โหมด:</strong> Mode A (ตรวจเวอร์ชัน) เปิดใช้งาน · Mode B (Manual Web Update){' '}
          {canExecuteUpdate ? 'พร้อมอัปเดต' : 'ปิดปุ่มชั่วคราว'} · Mode C (Auto-Update){' '}
          <span className="font-mono">autoUpdate=false</span> (ไม่มีผลปิด Mode B)
        </span>
        <StatusBadge tone={canExecuteUpdate ? 'success' : 'neutral'}>
          {canExecuteUpdate ? 'Mode B Ready' : 'GitHub Release SHA-256'}
        </StatusBadge>
      </div>
      {reconnectingRestart && (
        <div role="status" className="p-4 rounded-xl bg-[var(--iw-primary-soft)] border border-[var(--iw-primary)]/40 text-[var(--iw-primary-deep)] font-medium text-[13.5px]">
          กำลังเริ่มต้นระบบเวอร์ชันใหม่ กรุณารอสักครู่
        </div>
      )}

      {/* =================================================================== */}
      {/* A. สถานะเวอร์ชัน (Version Status) */}
      {/* =================================================================== */}
      <section className="his-surface p-5 sm:p-6 space-y-5" aria-label="สถานะเวอร์ชันระบบ">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-[12.5px] font-semibold text-[var(--iw-primary)]">
              <span>A. สถานะเวอร์ชันและแหล่งข้อมูล GitHub</span>
              <span aria-hidden="true">·</span>
              <a
                href={repoHtmlUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 hover:underline font-mono text-[12px]"
              >
                <span>{repoFullName}</span>
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            </div>
            <h2 className="text-[17px] font-bold text-[var(--iw-text)]">
              {loadingInitial
                ? 'กำลังตรวจสอบเวอร์ชันจาก GitHub...'
                : updateReport?.statusLabelThai || 'ยังไม่ได้ตรวจสอบสถานะเวอร์ชัน'}
            </h2>
            {!loadingInitial && updateReport?.statusDescriptionThai && (
              <p className="text-[13.5px] text-[var(--iw-text-secondary)]">{updateReport.statusDescriptionThai}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <StatusBadge tone={loadingInitial ? 'neutral' : getStatusTone(versionStatus)}>
              {loadingInitial
                ? 'กำลังตรวจสอบ'
                : versionStatus === 'UP_TO_DATE'
                  ? 'เป็นเวอร์ชันล่าสุดแล้ว'
                  : versionStatus === 'UPDATE_AVAILABLE'
                    ? releaseAvailability === 'OFFICIAL_RELEASE'
                      ? 'มีเวอร์ชันใหม่ (Release)'
                      : 'มีอัปเดตใหม่ (Commit)'
                    : versionStatus === 'GITHUB_UNREACHABLE'
                      ? 'เชื่อมต่อ GitHub ไม่ได้'
                      : 'เวอร์ชันแตกต่าง / ไม่ตรงกัน'}
            </StatusBadge>
          </div>
        </div>

        {/* Version & Commit Comparison Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="p-4 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1">
            <div className="text-[12px] font-medium text-[var(--iw-text-muted)] flex items-center gap-1.5">
              <GitCommitHorizontal className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>เวอร์ชันที่ติดตั้งปัจจุบัน</span>
            </div>
            <div className="text-[16px] font-bold text-[var(--iw-text)] font-mono">
              v{installedVersion}
            </div>
            <div className="text-[12px] text-[var(--iw-text-secondary)] font-mono">
              Commit: {currentCommitSha !== 'unknown' ? currentCommitSha.slice(0, 8) : 'ไม่พบข้อมูล .git'}
            </div>
          </div>

          <div className="p-4 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1">
            <div className="text-[12px] font-medium text-[var(--iw-text-muted)] flex items-center gap-1.5">
              <Rocket className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>GitHub Latest (ข้อมูลอ้างอิงเท่านั้น)</span>
            </div>
            <div className="text-[16px] font-bold text-[var(--iw-primary-deep)] font-mono">
              {github?.remote?.reachable
                ? latestReleaseTag || 'ยังไม่มี Release Tag'
                : 'ไม่สามารถอ่านได้'}
            </div>
            <div className="text-[12px] text-[var(--iw-text-secondary)] font-mono">
              Target: {targetCommitSha !== 'unknown' ? targetCommitSha.slice(0, 8) : '—'}
              {typeof github?.remote?.aheadBy === 'number' && github.remote.aheadBy > 0
                ? ` (+${github.remote.aheadBy} commits)`
                : ''}
              {informationalLatest && !informationalLatest.approved && github?.remote?.reachable
                ? ' · ยังไม่อนุมัติใน Policy'
                : ''}
            </div>
          </div>

          <div className="p-4 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1">
            <div className="text-[12px] font-medium text-[var(--iw-text-muted)] flex items-center gap-1.5">
              <GitBranch className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>Branch เป้าหมาย / สภาพแวดล้อม</span>
            </div>
            <div className="text-[15px] font-bold text-[var(--iw-text)] font-mono">
              {repoBranch} · HTTPS :{deployStatus?.httpsPort || 4101}
            </div>
            <div className="text-[12px] text-[var(--iw-text-secondary)]">
              Node {deployStatus?.runtimeNodeVersion || '—'} ·{' '}
              {deployStatus?.isWindowsServer ? 'Windows Server' : deployStatus?.osPlatform || '—'}
            </div>
          </div>

          <div className="p-4 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1">
            <div className="text-[12px] font-medium text-[var(--iw-text-muted)] flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>ตรวจสอบล่าสุดเมื่อ</span>
            </div>
            <div className="text-[14.5px] font-bold text-[var(--iw-text)] tabular-nums">
              {checkedAt ? formatThaiDateTime(checkedAt) : '—'}
            </div>
            <div className="text-[12px] text-[var(--iw-text-secondary)]">
              {github?.repository?.tokenConfigured
                ? 'เชื่อมต่อผ่าน Server GITHUB_TOKEN'
                : 'เชื่อมต่อ GitHub Public Read-Only'}
            </div>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* B. รายละเอียดการเปลี่ยนแปลงภาษาไทย (Evidence-Based Thai Changelog) */}
      {/* =================================================================== */}
      <section className="his-surface p-5 sm:p-6 space-y-4" aria-label="รายละเอียดการเปลี่ยนแปลง">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <div className="text-[12.5px] font-semibold text-[var(--iw-primary)]">
              B. รายละเอียดการเปลี่ยนแปลงภาษาไทย (Changelog)
            </div>
            <h2 className="text-[16.5px] font-bold text-[var(--iw-text)]">
              {changelog?.sourceLabelThai || 'รายละเอียดการเปลี่ยนแปลงของเวอร์ชันเป้าหมาย'}
            </h2>
          </div>
          {changelog?.sourceType && changelog.sourceType !== 'NONE' && (
            <StatusBadge tone={changelog.hasOfficialReleaseNotes ? 'success' : 'info'}>
              {changelog.sourceType === 'GITHUB_RELEASE'
                ? 'แหล่งข้อมูล: GitHub Releases'
                : changelog.sourceType === 'CHANGELOG_MD'
                  ? 'แหล่งข้อมูล: CHANGELOG.md'
                  : 'แหล่งข้อมูล: ประวัติ Commit จริง'}
            </StatusBadge>
          )}
        </div>

        {changelog?.transparencyNotice && (
          <div className="p-3.5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] text-[13px] text-[var(--iw-text-secondary)] flex items-start gap-2.5">
            <Info className="w-4 h-4 text-[var(--iw-primary)] shrink-0 mt-0.5" aria-hidden="true" />
            <span>{changelog.transparencyNotice}</span>
          </div>
        )}

        {changelogReleases.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
            <span className="text-[var(--iw-text-muted)] font-medium">เวอร์ชันที่รวมในการอัปเดตนี้:</span>
            {changelogReleases.map((rel: any) => (
              <span
                key={rel.tagName}
                className="px-2.5 py-1 rounded-lg bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] font-mono font-semibold"
              >
                {rel.tagName}
                {rel.publishedAt ? ` (${formatThaiDateTime(rel.publishedAt).split(' ')[0]})` : ''}
              </span>
            ))}
          </div>
        )}

        {changelogCategories.length === 0 ? (
          <div className="p-5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] text-[13.5px] text-[var(--iw-text-muted)] text-center">
            {versionStatus === 'UP_TO_DATE'
              ? 'ไม่มีรายการเปลี่ยนแปลงเพิ่มเติม เนื่องจากระบบเป็นเวอร์ชันล่าสุดแล้ว'
              : versionStatus === 'GITHUB_UNREACHABLE'
                ? 'ไม่สามารถแสดงรายละเอียดการเปลี่ยนแปลงได้ เนื่องจากไม่สามารถเชื่อมต่อ GitHub'
                : 'ไม่พบรายการเปลี่ยนแปลงเพิ่มเติมระหว่างเวอร์ชันปัจจุบันกับเป้าหมาย'}
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {changelogCategories.map((cat) => (
              <div
                key={cat.key}
                className="p-4 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)] space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[14.5px] font-bold text-[var(--iw-text)]">{cat.labelThai}</h3>
                  <StatusBadge tone={getCategoryTone(cat.key)}>
                    {cat.items.length.toLocaleString('th-TH')} รายการ
                  </StatusBadge>
                </div>
                <ul className="space-y-2 text-[13.5px] text-[var(--iw-text)]">
                  {cat.items.map((item, idx) => (
                    <li
                      key={`${cat.key}-${idx}`}
                      className="pl-3 border-l-2 border-[var(--iw-border)] space-y-0.5"
                    >
                      <div className="leading-snug">{item.text}</div>
                      <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--iw-text-muted)] font-mono">
                        {item.releaseTag && <span>{item.releaseTag}</span>}
                        {item.commitSha && <span>#{item.commitSha}</span>}
                        {item.author && <span>โดย {item.author}</span>}
                        {item.originalText !== item.text && (
                          <span className="truncate max-w-full" title={item.originalText}>
                            ต้นฉบับ: {item.originalText}
                          </span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}

        {changelogCommits.length > 0 && (
          <div className="pt-2 border-t border-[var(--iw-border)]">
            <button
              type="button"
              onClick={() => setShowOriginalCommitList((v) => !v)}
              className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--iw-primary-deep)] hover:text-[var(--iw-primary)] cursor-pointer"
            >
              {showOriginalCommitList ? (
                <ChevronUp className="w-4 h-4" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
              )}
              <span>
                {showOriginalCommitList
                  ? 'ซ่อนรายการ Commit ต้นฉบับจาก GitHub'
                  : `ดูรายการ Commit ต้นฉบับทั้งหมด (${changelogCommits.length.toLocaleString('th-TH')} รายการ)`}
              </span>
            </button>

            {showOriginalCommitList && (
              <div className="mt-3 rounded-xl border border-[var(--iw-border)] overflow-x-auto">
                <table className="his-table">
                  <thead>
                    <tr>
                      <th>Commit</th>
                      <th>ข้อความต้นฉบับ</th>
                      <th>ผู้บันทึก</th>
                      <th>วันที่</th>
                    </tr>
                  </thead>
                  <tbody>
                    {changelogCommits.map((c) => (
                      <tr key={c.sha}>
                        <td className="font-mono font-bold text-[var(--iw-primary-deep)]">{c.shortSha}</td>
                        <td className="text-[13px] text-[var(--iw-text)]">{c.subject}</td>
                        <td className="text-[12.5px] text-[var(--iw-text-muted)]">{c.author || '—'}</td>
                        <td className="font-mono text-[12px] text-[var(--iw-text-muted)] tabular-nums whitespace-nowrap">
                          {c.date ? formatThaiDateTime(c.date) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      {/* =================================================================== */}
      {/* C. ตรวจสอบความพร้อมก่อนอัปเดต (Readiness Checklist & Migration Gate) */}
      {/* =================================================================== */}
      <section className="his-surface p-5 sm:p-6 space-y-4" aria-label="ตรวจสอบความพร้อมก่อนอัปเดต">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <div className="text-[12.5px] font-semibold text-[var(--iw-primary)]">
              C. ตรวจสอบความพร้อมก่อนอัปเดต (Readiness Checklist)
            </div>
            <h2 className="text-[16.5px] font-bold text-[var(--iw-text)]">
              เงื่อนไขความปลอดภัยและความพร้อมของเซิร์ฟเวอร์
            </h2>
          </div>
          <StatusBadge tone={isUpToDate || canExecuteUpdate ? 'success' : hasPendingMigrations ? 'danger' : 'warning'}>
            {isUpToDate
              ? 'เป็นเวอร์ชันล่าสุดแล้ว'
              : hasPendingMigrations
                ? 'ระงับการอัปเดต (ต้องปรับปรุงฐานข้อมูลก่อน)'
                : canExecuteUpdate
                  ? 'ผ่านเกณฑ์พร้อมอัปเดต'
                  : `ยังไม่พร้อมอัปเดต (${blockingReasons.length.toLocaleString('th-TH')} เงื่อนไข)`}
          </StatusBadge>
        </div>

        <div className="divide-y divide-[var(--iw-border)] rounded-xl border border-[var(--iw-border)] bg-[var(--iw-surface)] overflow-hidden">
          {readinessChecks.map((item) => (
            <div
              key={item.id}
              className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                {item.status === 'PASS' ? (
                  <CheckCircle2
                    className="w-4.5 h-4.5 text-[var(--iw-success-fg)] shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                ) : item.status === 'WARN' ? (
                  <AlertTriangle
                    className="w-4.5 h-4.5 text-[var(--iw-warning-fg)] shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                ) : (
                  <XCircle
                    className="w-4.5 h-4.5 text-[var(--iw-danger-fg)] shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                )}
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold text-[var(--iw-text)]">{item.label}</div>
                  <div className="text-[13px] text-[var(--iw-text-secondary)] break-words">{item.detail}</div>
                </div>
              </div>
              <div className="shrink-0">
                <StatusBadge
                  tone={
                    item.status === 'PASS'
                      ? 'success'
                      : item.status === 'WARN'
                        ? 'warning'
                        : 'danger'
                  }
                >
                  {item.status === 'PASS'
                    ? 'ผ่าน'
                    : item.status === 'WARN'
                      ? 'ต้องตรวจสอบ'
                      : 'ไม่ผ่าน (บล็อก)'}
                </StatusBadge>
              </div>
            </div>
          ))}
        </div>

        {/* Checksum Mismatch Critical Alert */}
        {hasChecksumMismatch && (
          <div className="p-4 sm:p-5 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/35 text-[var(--iw-danger-fg)] space-y-2">
            <div className="flex items-center gap-2 font-bold text-[14.5px]">
              <ShieldAlert className="w-5 h-5 shrink-0" aria-hidden="true" />
              <span>ระงับการอัปเดต: ตรวจพบไฟล์ Migration ที่เคยรันแล้วถูกแก้ไข (Checksum Mismatch)</span>
            </div>
            <ul className="list-disc pl-6 text-[13px] space-y-1 font-mono">
              {checksumMismatches.map((cm: any) => (
                <li key={cm.version}>
                  {cm.filename} (recorded: {String(cm.recordedChecksum || '').slice(0, 12)} ≠ current:{' '}
                  {String(cm.currentFileChecksum || '').slice(0, 12)})
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Pending DB Schema Block Details (Application-Only Hard Block) */}
        {hasPendingMigrations && !hasChecksumMismatch && (
          <div role="alert" className="rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/35 p-4 sm:p-5 space-y-3.5 text-[var(--iw-danger-fg)]">
            <div className="space-y-1">
              <div className="flex items-center gap-2 font-bold text-[14.5px]">
                <AlertTriangle className="w-4.5 h-4.5 shrink-0" aria-hidden="true" />
                <span>เวอร์ชันนี้ต้องมีการปรับปรุงโครงสร้างฐานข้อมูล กรุณาติดต่อผู้ดูแลระบบก่อนอัปเดต</span>
              </div>
              <p className="text-[13px] text-[var(--iw-text-secondary)]">
                ระบบอัปเดตหน้าเว็บเป็นโหมด Application-Only จึงระงับการอัปเดตอัตโนมัติ (DB_SCHEMA_CHANGE_BLOCKED) เพื่อความปลอดภัยของฐานข้อมูล
              </p>
            </div>

            <div className="rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-danger)]/35 divide-y divide-[var(--iw-border)]">
              {pendingMigrations.map((fname) => {
                const detail = pendingMigrationDetails.find((d: any) => d.filename === fname);
                return (
                  <div key={fname} className="p-3.5 space-y-1.5 text-[13px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-bold text-[var(--iw-primary-deep)]">{fname}</span>
                      <StatusBadge tone="danger">ระงับการอัปเดตผ่านเว็บ</StatusBadge>
                    </div>
                    {detail && (
                      <div className="text-[var(--iw-text-secondary)] space-y-1">
                        <div>
                          <strong className="text-[var(--iw-text)]">ผลกระทบโครงสร้าง:</strong> {detail.summaryText}
                        </div>
                        {detail.affectedTables?.length > 0 && (
                          <div>
                            <strong className="text-[var(--iw-text)]">ตารางที่เกี่ยวข้อง:</strong>{' '}
                            <span className="font-mono">{detail.affectedTables.join(', ')}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* =================================================================== */}
      {/* D. ดำเนินการอัปเดต วิเคราะห์ข้อผิดพลาด และนโยบาย Rollback */}
      {/* =================================================================== */}
      <section className="his-surface p-5 sm:p-6 space-y-5" aria-label="ดำเนินการอัปเดตและวิเคราะห์ข้อผิดพลาด">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div>
            <div className="text-[12.5px] font-semibold text-[var(--iw-primary)]">
              D. ดำเนินการอัปเดตอย่างปลอดภัยและนโยบายการย้อนกลับ
            </div>
            <h2 className="text-[16.5px] font-bold text-[var(--iw-text)]">
              ขั้นตอนอัปเดต Sam_Att V2 Standalone (แยกอิสระจาก Procurement / HOSOffice)
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={checkingUpdates || deployRunning}
              onClick={() => refreshStatusAndCheck({ showToast: true, force: true })}
              className="ent-btn-secondary"
            >
              <RefreshCw
                className={`w-4 h-4 ${checkingUpdates ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>ตรวจสอบเวอร์ชันอีกครั้ง</span>
            </button>
            <button
              type="button"
              disabled={!canExecuteUpdate}
              onClick={handleClickPrimaryUpdateButton}
              className="ent-btn-primary"
            >
              <Rocket className="w-4 h-4" aria-hidden="true" />
              <span>{deployRunning ? 'กำลังอัปเดตระบบ...' : 'อัปเดตระบบ'}</span>
            </button>
          </div>
        </div>

        {!canExecuteUpdate && blockingReasons.length > 0 && (
          <div className="p-4 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/40 text-[13px] text-[var(--iw-warning-fg)] space-y-1">
            <div className="font-bold">ปุ่ม "อัปเดตระบบ" ถูกปิดชั่วคราวเนื่องจากเงื่อนไขต่อไปนี้ยังไม่ผ่าน:</div>
            <ul className="list-disc pl-5 space-y-0.5">
              {blockingReasons.map((reason, idx) => (
                <li key={idx}>{reason}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Structured Failure Diagnostics Panel */}
        {lastDiagnostics && (
          <div className="p-4 sm:p-5 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/35 text-[var(--iw-danger-fg)] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-bold text-[15px]">
                <ShieldAlert className="w-5 h-5 shrink-0" aria-hidden="true" />
                <span>วิเคราะห์สาเหตุการอัปเดตไม่สำเร็จ ({lastDiagnostics.errorCode})</span>
              </div>
              <StatusBadge tone="danger">Exit Code: {lastDiagnostics.exitCode}</StatusBadge>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[13.5px] bg-[var(--iw-surface)] rounded-lg p-3.5 border border-[var(--iw-danger)]/30">
              <div>
                <div className="text-[12px] text-[var(--iw-text-muted)] font-medium">ขั้นตอนที่ล้มเหลว</div>
                <div className="font-semibold text-[var(--iw-text)]">{lastDiagnostics.failedStep}</div>
              </div>
              <div>
                <div className="text-[12px] text-[var(--iw-text-muted)] font-medium">สถานะการย้อนกลับโค้ด</div>
                <div className="font-semibold text-[var(--iw-text)]">
                  {lastDiagnostics.requiresAdminDatabaseRestore
                    ? 'ย้อนโค้ดแล้ว — ต้องให้ผู้ดูแลระบบตรวจสอบฐานข้อมูล'
                    : lastDiagnostics.rolledBack
                      ? 'ระบบย้อนซอร์สโค้ดกลับรุ่นเดิมเรียบร้อยแล้ว'
                      : 'หยุดก่อนแก้ไขระบบ (ไม่มีการเปลี่ยนแปลงไฟล์)'}
                </div>
              </div>
              <div className="md:col-span-2">
                <div className="text-[12px] text-[var(--iw-text-muted)] font-medium">สาเหตุที่ตรวจพบ</div>
                <div className="text-[var(--iw-text)]">{lastDiagnostics.detectedCause}</div>
              </div>
            </div>

            {lastDiagnostics.remediationSteps?.length > 0 && (
              <div className="text-[13px] space-y-1">
                <div className="font-bold">แนวทางแก้ไขที่แนะนำ:</div>
                <ol className="list-decimal pl-5 space-y-1 text-[var(--iw-danger-fg)]">
                  {lastDiagnostics.remediationSteps.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        )}

        {/* Source Code Rollback vs Database Restore Policy */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 text-[13px]">
          <div className="p-4 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1">
            <div className="font-bold text-[var(--iw-primary-deep)] flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>1. การย้อนกลับซอร์สโค้ด (Source Code Rollback)</span>
            </div>
            <p className="text-[var(--iw-text-secondary)] leading-relaxed">
              หากการติดตั้ง Dependencies, Typecheck, Test หรือ Build ล้มเหลว ระบบจะย้อน Git Commit และไฟล์{' '}
              <code className="font-mono">dist/</code> กลับรุ่นก่อนหน้าโดยอัตโนมัติ (ไม่ใช้{' '}
              <code className="font-mono">git reset --hard</code>) และรีสตาร์ทเฉพาะ Sam_Att พอร์ต 4101 โดยไม่รัน{' '}
              <code className="font-mono">iisreset</code>
            </p>
          </div>
          <div className="p-4 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-1">
            <div className="font-bold text-[var(--iw-primary-deep)] flex items-center gap-1.5">
              <Database className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>2. การแยกส่วนฐานข้อมูล (Database Boundary — Application-Only)</span>
            </div>
            <p className="text-[var(--iw-text-secondary)] leading-relaxed">
              ระบบอัปเดตหน้าเว็บจะไม่สำรองฐานข้อมูล, ไม่รัน Migration อัตโนมัติ, และไม่รัน <code className="font-mono">npm test</code> บน Production
              ฐานข้อมูล <code className="font-mono">samchuk_attendance_v2</code> และไฟล์ <code className="font-mono">.env</code> จะไม่ถูกแก้ไข
            </p>
          </div>
        </div>

        {/* Last Execution Output (Sanitized) */}
        {(lastDeployMeta || lastDeployOutput) && (
          <div className="space-y-3 pt-3 border-t border-[var(--iw-border)]">
            {lastDeployMeta && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[13px]">
                <div className="p-3 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)]">
                  <div className="text-[var(--iw-text-muted)] text-[12px]">Exit Code ล่าสุด</div>
                  <div
                    className={`font-mono font-bold ${
                      lastDeployMeta.exitCode === 0 ? 'text-[var(--iw-success-fg)]' : 'text-[var(--iw-danger-fg)]'
                    }`}
                  >
                    {lastDeployMeta.exitCode}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)]">
                  <div className="text-[var(--iw-text-muted)] text-[12px]">โฟลเดอร์ Application Snapshot</div>
                  <div className="font-mono text-[12px] text-[var(--iw-text)] break-all">
                    {lastDeployMeta.backupDir || 'ยังไม่ได้สร้างในรอบนี้'}
                  </div>
                </div>
              </div>
            )}

            {lastDeployOutput && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-[13.5px] font-bold text-[var(--iw-text)]">
                  <Terminal className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                  <span>ผลลัพธ์การอัปเดตล่าสุด (ปกปิดข้อมูลลับแล้ว)</span>
                </div>
                <pre className="p-4 rounded-xl bg-slate-950 text-slate-100 border border-[var(--iw-border)] font-mono text-[12px] overflow-x-auto leading-relaxed max-h-72">
                  {lastDeployOutput}
                </pre>
              </div>
            )}
          </div>
        )}
      </section>

      {/* =================================================================== */}
      {/* E. ประวัติการอัปเดตระบบ & ประวัติ Database Migration */}
      {/* =================================================================== */}
      <section className="his-surface overflow-hidden" aria-label="ประวัติการอัปเดตระบบ">
        <div className="px-5 py-4 border-b border-[var(--iw-border)] bg-[var(--iw-surface-2)] flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[12px] font-semibold text-[var(--iw-primary)]">
              E. ประวัติการอัปเดตระบบ (Deployment History)
            </div>
            <h3 className="text-[15.5px] font-bold text-[var(--iw-text)]">
              รายการอัปเดตและการตรวจสอบย้อนหลัง ({historyItems.length.toLocaleString('th-TH')} รายการ)
            </h3>
          </div>
          <button
            type="button"
            onClick={() => setShowAppliedMigrations((v) => !v)}
            className="ent-btn-secondary h-8 px-3 text-[12.5px]"
          >
            <Database className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
            <span>
              {showAppliedMigrations
                ? 'ซ่อนตาราง schema_migrations'
                : `ดูประวัติ Migration (${appliedMigrations.length.toLocaleString('th-TH')} รุ่น)`}
            </span>
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="his-table">
            <thead>
              <tr>
                <th>ครั้งที่ · เวอร์ชัน · Commit</th>
                <th>วันที่และเวลา</th>
                <th>ผู้ดำเนินการ</th>
                <th>ประเภท</th>
                <th>สถานะ</th>
                <th className="text-right">รายละเอียด / Log</th>
              </tr>
            </thead>
            <tbody>
              {pagedHistory.length === 0 ? (
                <TableEmptyState
                  colSpan={6}
                  title="ยังไม่มีประวัติการอัปเดตระบบ"
                  description="เมื่อมีการดำเนินการอัปเดตระบบ ประวัติและบันทึกที่ปลอดภัยจะแสดงที่นี่"
                />
              ) : (
                pagedHistory.map((h: any) => (
                  <tr key={h.id}>
                    <td className="font-mono font-bold text-[var(--iw-text)]">
                      #{h.id} · {h.release_version}{' '}
                      {h.commit_sha ? (
                        <span className="text-[12px] text-[var(--iw-text-muted)]">
                          ({String(h.commit_sha).slice(0, 8)})
                        </span>
                      ) : null}
                    </td>
                    <td className="font-mono text-[var(--iw-text-muted)] tabular-nums whitespace-nowrap">
                      {h.executed_at ? formatThaiDateTime(h.executed_at) : '—'}
                    </td>
                    <td className="font-mono text-[var(--iw-text)]">{h.executed_by}</td>
                    <td className="font-mono text-[12px] text-[var(--iw-text-secondary)]">{h.action_type || 'DEPLOY'}</td>
                    <td>
                      <StatusBadge tone={h.status === 'SUCCESS' ? 'success' : 'danger'}>
                        {h.status === 'SUCCESS' ? 'สำเร็จ' : h.status}
                      </StatusBadge>
                    </td>
                    <td className="text-right">
                      <button
                        type="button"
                        onClick={() => setSelectedHistoryRow(h)}
                        className="ent-btn-secondary h-8 px-3 text-[12.5px] whitespace-nowrap"
                      >
                        <PanelRightOpen className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                        <span>ดูบันทึก</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <TablePaginationBar
          currentPage={historyPage}
          pageSize={historyPageSize}
          totalItems={historyItems.length}
          onPageChange={setHistoryPage}
          onPageSizeChange={setHistoryPageSize}
        />
      </section>

      {/* Expandable Applied Migrations Table */}
      {showAppliedMigrations && (
        <div className="his-surface overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--iw-border)] bg-[var(--iw-surface-2)] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
              <h3 className="text-[15px] font-bold text-[var(--iw-text)]">
                ประวัติ Database Migration ที่ติดตั้งแล้ว (schema_migrations: {appliedMigrations.length.toLocaleString('th-TH')} รุ่น)
              </h3>
            </div>
            {updateReport?.schemaVerification && (
              <StatusBadge tone={updateReport.schemaVerification.ok ? 'success' : 'danger'}>
                {updateReport.schemaVerification.ok
                  ? 'โครงสร้างฐานข้อมูลตรงตาม Schema'
                  : `พบข้อผิดพลาด Schema (${(updateReport.schemaVerification.errors?.length || 0).toLocaleString('th-TH')})`}
              </StatusBadge>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="his-table">
              <thead>
                <tr>
                  <th>เวอร์ชัน</th>
                  <th>ชื่อไฟล์ Migration</th>
                  <th>SHA-256 Checksum</th>
                  <th>เวลาที่ติดตั้ง</th>
                </tr>
              </thead>
              <tbody>
                {appliedMigrations.length === 0 ? (
                  <TableEmptyState colSpan={4} title="ไม่พบประวัติ schema_migrations" />
                ) : (
                  appliedMigrations.map((m: any) => (
                    <tr key={`${m.version}-${m.filename}`}>
                      <td className="font-mono font-bold text-[var(--iw-primary-deep)]">{m.version}</td>
                      <td className="font-mono text-[var(--iw-text)]">{m.filename}</td>
                      <td>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[12px] text-[var(--iw-text-muted)]">
                            {String(m.checksum || '').slice(0, 14)}
                          </span>
                          <StatusBadge tone={m.checksumMatch ? 'success' : 'danger'}>
                            {m.checksumMatch ? 'ตรงกัน' : 'ไม่ตรงกัน'}
                          </StatusBadge>
                        </div>
                      </td>
                      <td className="font-mono text-[var(--iw-text-muted)] tabular-nums whitespace-nowrap">
                        {m.appliedAt ? formatThaiDateTime(m.appliedAt) : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* History Log Modal (reads real `notes` column, safely redacted on server) */}
      <CenteredModal
        open={Boolean(selectedHistoryRow)}
        onClose={() => setSelectedHistoryRow(null)}
        size="lg"
        testId="github-history-detail-modal"
        kickerText="รายละเอียดประวัติการอัปเดตระบบ"
        title={
          selectedHistoryRow
            ? `รายการ #${selectedHistoryRow.id} · ${selectedHistoryRow.release_version}`
            : ''
        }
        subtitle={
          selectedHistoryRow
            ? `${selectedHistoryRow.action_type || 'DEPLOY'} · ${selectedHistoryRow.status}`
            : ''
        }
      >
        {selectedHistoryRow && (
          <div className="space-y-4 text-[13.5px]">
            <div className="p-4 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-2 font-mono text-[12.5px] text-[var(--iw-text)]">
              <div>ผู้ดำเนินการ: {selectedHistoryRow.executed_by}</div>
              <div>
                เวลาที่ดำเนินการ:{' '}
                {selectedHistoryRow.executed_at
                  ? formatThaiDateTime(selectedHistoryRow.executed_at)
                  : '—'}
              </div>
              <div>Commit SHA: {selectedHistoryRow.commit_sha || '—'}</div>
              <div className="break-all">
                Backup Path: {selectedHistoryRow.backup_archive_path || '—'}
              </div>
            </div>
            <div>
              <div className="font-bold text-[var(--iw-text)] mb-2">บันทึกการทำงานและข้อผิดพลาด (Sanitized Log)</div>
              <pre className="p-4 rounded-xl bg-slate-950 text-slate-100 border border-[var(--iw-border)] font-mono text-[12px] overflow-x-auto whitespace-pre-wrap leading-relaxed">
                {selectedHistoryRow.notes || 'ไม่มีบันทึกข้อความเพิ่มเติม'}
              </pre>
            </div>
          </div>
        )}
      </CenteredModal>

      {/* ConfirmDialog ก่อนอัปเดต Application พร้อม Re-Auth */}
      <ConfirmDialog
        open={confirmDeployOpen}
        onCancel={() => {
          setConfirmDeployOpen(false);
          setDeployConfirmPassword('');
          setDeployImpactAck(false);
        }}
        onConfirm={handleExecuteSafeUpdate}
        title="ยืนยันการอัปเดตระบบ Sam_Att (Application Only)"
        description="ระบบจะสำรอง Application Snapshot (dist/ และ config) นอก Git Repo ก่อนดึงโค้ดล่าสุด ตรวจสอบ TypeScript + Build และรีสตาร์ทเฉพาะ Sam_Att โดยไม่แตะต้องฐานข้อมูล MySQL หรือไฟล์ .env"
        confirmLabel="ยืนยันอัปเดตระบบทันที"
        loading={deployRunning}
        confirmDisabled={!deployImpactAck || !deployConfirmPassword.trim()}
      >
        <div className="space-y-3 text-[13px] text-[var(--iw-text)]">
          <div className="p-4 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-2">
            <div className="font-bold text-[var(--iw-primary-deep)]">ขั้นตอน Application-Only 8 ขั้นตอน:</div>
            <ul className="list-disc pl-5 space-y-1 text-[var(--iw-text-secondary)]">
              <li>ตรวจความพร้อมและยืนยันว่าไม่มี Database Migration ค้างอยู่</li>
              <li>สำรอง Application Snapshot ไว้นอก Git Repo ก่อน git pull</li>
              <li>ตรวจสอบ lockfile (ข้าม npm ci หากไม่เปลี่ยน) · Typecheck · Build</li>
              <li>รีสตาร์ทเฉพาะเซอร์วิส Sam_Att บนพอร์ต 4101 โดยไม่กระทบ Procurement และไม่รัน iisreset</li>
            </ul>
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] cursor-pointer">
            <input
              type="checkbox"
              checked={deployImpactAck}
              onChange={(e) => setDeployImpactAck(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-[var(--iw-border-strong)] accent-[var(--iw-primary)]"
            />
            <span className="text-[12.5px] leading-relaxed text-[var(--iw-text)]">
              ข้าพเจ้ารับทราบว่าบริการ Sam_Att บนพอร์ต 4101 จะรีสตาร์ทชั่วคราว และฐานข้อมูลจะไม่ถูกแก้ไข
            </span>
          </label>

          <div className="space-y-1">
            <label htmlFor="gh-deploy-confirm-password" className="ent-label">
              รหัสผ่านบัญชี ADMIN ปัจจุบัน (Re-Authentication)
            </label>
            <input
              id="gh-deploy-confirm-password"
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

      {/* ProgressDialog แสดงความคืบหน้าจริงขณะอัปเดต */}
      <ProgressDialog
        open={deployProgressOpen}
        title="กำลังอัปเดตระบบ Sam_Att V2 Standalone"
        stepLabel={deployStepLabel}
        percent={deployPercent}
        status={deployResultState}
        summaryText={deploySummaryText}
        errorMessage={deployErrorText}
        onClose={() => setDeployProgressOpen(false)}
        details={
          lastDeployOutput ? (
            <pre className="p-3 rounded-lg bg-slate-950 text-slate-100 border border-[var(--iw-border)] font-mono text-[11.5px] max-h-48 overflow-auto">
              {lastDeployOutput}
            </pre>
          ) : null
        }
      />
    </div>
  );
}
