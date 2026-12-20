/**
 * ============================================================================
 * SAM-DEV V1.4 — Unified System Management Console (10 Integrated Sections)
 * ไฟล์: frontend/src/components/management/SystemManagementConsole.tsx
 * ============================================================================
 * รวมศูนย์การบริหารจัดการโครงสร้าง SAM-DEV V1.4 ทั้ง 10 ส่วนภายใต้หน้าจอเดียว:
 * 1. System Overview        6. Restore Center (Dry-Run Preview)
 * 2. System Health          7. Automation
 * 3. Configuration (Safe)   8. System Logs
 * 4. Update Center (3-Mode) 9. Server Migration (Non-Destructive)
 * 5. Backup Center          10. System Information
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Archive,
  ArrowRight,
  CalendarCheck2,
  CheckCircle2,
  Cpu,
  Eye,
  FileText,
  FolderSync,
  Info,
  Lock,
  RefreshCw,
  Rocket,
  RotateCcw,
  Save,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { apiRequest, ApiClientError } from '../../services/api.ts';
import { setEffectiveDatePolicyCache } from '../../hooks/useEffectiveDatePolicy.ts';
import { ErrorBanner } from '../StatusText.tsx';
import { BeforeAfterDiff, StatusBadge, StickyActionBar } from '../common/SharedComponents.tsx';
import type { NavViewKey } from '../layout/Sidebar.tsx';

type ConsoleSectionKey =
  | 'overview'
  | 'health'
  | 'configuration'
  | 'update'
  | 'backup'
  | 'restore'
  | 'automation'
  | 'logs'
  | 'migration'
  | 'info';

const SECTION_TABS: Array<{
  key: ConsoleSectionKey;
  num: string;
  labelThai: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { key: 'overview', num: '01', labelThai: 'ภาพรวมระบบ', icon: Server },
  { key: 'health', num: '02', labelThai: 'SAM-MONITOR', icon: Activity },
  { key: 'configuration', num: '03', labelThai: 'ตั้งค่ากลาง', icon: Settings },
  { key: 'update', num: '04', labelThai: 'อัปเดต 3 โหมด', icon: Rocket },
  { key: 'backup', num: '05', labelThai: 'สำรองข้อมูล', icon: Archive },
  { key: 'restore', num: '06', labelThai: 'จำลองกู้คืน', icon: RotateCcw },
  { key: 'automation', num: '07', labelThai: 'Automation', icon: Cpu },
  { key: 'logs', num: '08', labelThai: 'System Logs', icon: FileText },
  { key: 'migration', num: '09', labelThai: 'ย้ายเซิร์ฟเวอร์', icon: FolderSync },
  { key: 'info', num: '10', labelThai: 'ข้อมูลสถาปัตยกรรม', icon: Info },
];

export function SystemManagementConsole({
  onNavigate,
  onSwitchToTopology,
  initialSection,
}: {
  onNavigate?: (view: NavViewKey) => void;
  onSwitchToTopology?: () => void;
  initialSection?: ConsoleSectionKey;
}) {
  const [activeSection, setActiveSection] = useState<ConsoleSectionKey>(initialSection || 'overview');

  useEffect(() => {
    if (initialSection) {
      setActiveSection(initialSection);
    }
  }, [initialSection]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [overview, setOverview] = useState<any>(null);

  // Safe non-secret config editor state
  const [retentionCount, setRetentionCount] = useState<number>(10);
  const [externalBackupDir, setExternalBackupDir] = useState<string>('');
  const [backupEncryption, setBackupEncryption] = useState<boolean>(true);
  const [samMonitorEnabled, setSamMonitorEnabled] = useState<boolean>(true);
  const [logLevel, setLogLevel] = useState<'info' | 'warn' | 'error' | 'debug'>('info');
  const [savedConfigSnapshot, setSavedConfigSnapshot] = useState<{
    retentionCount: number;
    externalBackupDir: string;
    backupEncryption: boolean;
    samMonitorEnabled: boolean;
    logLevel: 'info' | 'warn' | 'error' | 'debug';
  } | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);

  // Backup Verify & Restore Preview state
  const [selectedArchivePath, setSelectedArchivePath] = useState<string>('');
  const [restoreMode, setRestoreMode] = useState<
    'RestoreApplication' | 'RestoreConfig' | 'RestoreDatabase' | 'RestoreFull' | 'Rollback'
  >('RestoreFull');
  const [verifyResult, setVerifyResult] = useState<any>(null);
  const [previewResult, setPreviewResult] = useState<any>(null);
  const [runningBackupAction, setRunningBackupAction] = useState(false);

  // Migration planner state
  const [migrationTargetRoot, setMigrationTargetRoot] = useState<string>('');
  const [migrationPlan, setMigrationPlan] = useState<any>(null);
  const [planningMigration, setPlanningMigration] = useState(false);

  // REQ-04: System Effective Date Admin Configuration state
  const [effectivePolicyData, setEffectivePolicyData] = useState<any>(null);
  const [effDateInput, setEffDateInput] = useState<string>('2026-10-01');
  const [effHidePreData, setEffHidePreData] = useState<boolean>(true);
  const [effExcludePreProc, setEffExcludePreProc] = useState<boolean>(true);
  const [effPreviewData, setEffPreviewData] = useState<any>(null);
  const [effPreviewing, setEffPreviewing] = useState<boolean>(false);
  const [effPassword, setEffPassword] = useState<string>('');
  const [effAck, setEffAck] = useState<boolean>(false);
  const [effSaving, setEffSaving] = useState<boolean>(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<any>('/management/overview');
      setOverview(data);
      const domains = data?.centralConfig?.domains;
      if (domains) {
        const nextRetention = Number(domains.backup?.retentionCount || 10);
        const nextExt = String(domains.backup?.externalDestination || '');
        const nextEnc = Boolean(domains.backup?.encryptionEnabled);
        const nextMon = Boolean(domains.monitoring?.samMonitorEnabled);
        const nextLevel = (domains.logging?.level || 'info') as 'info' | 'warn' | 'error' | 'debug';
        setRetentionCount(nextRetention);
        setExternalBackupDir(nextExt);
        setBackupEncryption(nextEnc);
        setSamMonitorEnabled(nextMon);
        setLogLevel(nextLevel);
        setSavedConfigSnapshot({
          retentionCount: nextRetention,
          externalBackupDir: nextExt,
          backupEncryption: nextEnc,
          samMonitorEnabled: nextMon,
          logLevel: nextLevel,
        });
      }
      if (!selectedArchivePath && data?.backups?.items?.length > 0) {
        setSelectedArchivePath(data.backups.items[0].relativePath);
      }
      if (!migrationTargetRoot && data?.centralConfig?.applicationRoot) {
        setMigrationTargetRoot(data.centralConfig.applicationRoot);
      }
      if (data?.migration) {
        setMigrationPlan(data.migration);
      }
      try {
        const effRes = await apiRequest<any>('/attendance/system-effective-date');
        if (effRes?.policy) {
          setEffectivePolicyData(effRes);
          setEffDateInput(effRes.policy.effectiveDate || '2026-10-01');
          setEffHidePreData(Boolean(effRes.policy.hidePreEffectiveData));
          setEffExcludePreProc(Boolean(effRes.policy.excludePreEffectiveProcessing));
          setEffectiveDatePolicyCache({
            effectiveDate: effRes.policy.effectiveDate,
            hidePreEffectiveData: Boolean(effRes.policy.hidePreEffectiveData),
            excludePreEffectiveProcessing: Boolean(effRes.policy.excludePreEffectiveProcessing),
            effectiveDateThaiLabel: effRes.policy.effectiveDateThaiLabel,
            initialFiscalYearBe: Number(effRes.policy.initialFiscalYearBe) || 2570,
          });
        }
      } catch (effErr) {
        setEffectivePolicyData(null);
        setEffPreviewData(null);
        if (effErr instanceof ApiClientError) {
          setError({ code: effErr.code, message: effErr.message });
        } else {
          setError({ message: 'ไม่สามารถโหลดนโยบายวันเริ่มใช้งานระบบจริงได้' });
        }
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถโหลดข้อมูลศูนย์จัดการระบบกลาง SAM-DEV V1.4 ได้' });
      }
    } finally {
      setLoading(false);
    }
  }, [migrationTargetRoot, selectedArchivePath]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  async function handlePreviewEffectiveDate() {
    setEffPreviewing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<any>('/attendance/system-effective-date/preview', {
        method: 'POST',
        body: JSON.stringify({
          systemEffectiveDate: effDateInput,
          hidePreEffectiveData: effHidePreData,
          excludePreEffectiveProcessing: effExcludePreProc,
        }),
      });
      setEffPreviewData(res);
    } catch (err) {
      setEffPreviewData(null);
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถจำลองผลกระทบวันเริ่มใช้งานระบบจริงได้' });
      }
    } finally {
      setEffPreviewing(false);
    }
  }

  async function handleSaveEffectiveDate(e: React.FormEvent) {
    e.preventDefault();
    if (!effPassword.trim() || !effAck) {
      setError({
        code: 'CONFIRMATION_REQUIRED',
        message: 'กรุณายืนยันรหัสผ่านผู้ดูแลระบบและทำเครื่องหมายรับทราบผลกระทบก่อนบันทึก',
      });
      return;
    }
    setEffSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<any>('/attendance/system-effective-date', {
        method: 'PUT',
        body: JSON.stringify({
          systemEffectiveDate: effDateInput,
          hidePreEffectiveData: effHidePreData,
          excludePreEffectiveProcessing: effExcludePreProc,
          confirmPassword: effPassword,
          impactAcknowledged: effAck,
        }),
      });
      if (res?.policy) {
        setEffectivePolicyData(res);
        setEffectiveDatePolicyCache({
          effectiveDate: res.policy.effectiveDate,
          hidePreEffectiveData: Boolean(res.policy.hidePreEffectiveData),
          excludePreEffectiveProcessing: Boolean(res.policy.excludePreEffectiveProcessing),
          effectiveDateThaiLabel: res.policy.effectiveDateThaiLabel,
          initialFiscalYearBe: Number(res.policy.initialFiscalYearBe) || 2570,
        });
      }
      setEffPassword('');
      setEffAck(false);
      setEffPreviewData(null);
      setNotice(
        `อัปเดตวันเริ่มใช้งานระบบจริงเป็น ${res?.policy?.effectiveDateThaiLabel || effDateInput} (ปีงบประมาณเริ่มต้น ${res?.policy?.initialFiscalYearBe || 2570}) สำเร็จ โดยข้อมูลเดิมทั้งหมดยังคงถูกเก็บรักษาไว้ครบถ้วน`
      );
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถบันทึกวันเริ่มใช้งานระบบจริงได้' });
      }
    } finally {
      setEffSaving(false);
    }
  }

  async function handleSaveNonSecretConfig(e: React.FormEvent) {
    e.preventDefault();
    setSavingConfig(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/management/config', {
        method: 'PATCH',
        body: JSON.stringify({
          backup: {
            retentionCount,
            externalDestination: externalBackupDir,
            encryptionEnabled: backupEncryption,
          },
          monitoring: {
            samMonitorEnabled,
          },
          logging: {
            level: logLevel,
          },
        }),
      });
      setNotice('บันทึกการตั้งค่าที่ไม่ใช่ความลับลง Config/application.config.json เรียบร้อยแล้ว');
      await loadOverview();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถบันทึกการตั้งค่ากลางได้' });
      }
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleVerifyArchive() {
    if (!selectedArchivePath) return;
    setRunningBackupAction(true);
    setError(null);
    try {
      const res = await apiRequest('/management/backup/verify', {
        method: 'POST',
        body: JSON.stringify({ archiveRelativePath: selectedArchivePath }),
      });
      setVerifyResult(res);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      }
    } finally {
      setRunningBackupAction(false);
    }
  }

  async function handlePreviewRestore() {
    if (!selectedArchivePath) return;
    setRunningBackupAction(true);
    setError(null);
    try {
      const res = await apiRequest('/management/restore/preview', {
        method: 'POST',
        body: JSON.stringify({
          archiveRelativePath: selectedArchivePath,
          mode: restoreMode,
        }),
      });
      setPreviewResult(res);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      }
    } finally {
      setRunningBackupAction(false);
    }
  }

  async function handleGenerateMigrationPlan(e: React.FormEvent) {
    e.preventDefault();
    setPlanningMigration(true);
    setError(null);
    try {
      const res = await apiRequest('/management/migration/plan', {
        method: 'POST',
        body: JSON.stringify({ targetRoot: migrationTargetRoot }),
      });
      setMigrationPlan(res);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      }
    } finally {
      setPlanningMigration(false);
    }
  }

  const central = overview?.centralConfig;
  const monitor = overview?.samMonitor;
  const backups = overview?.backups;
  const localPackages = overview?.localPackages;

  return (
    <div className="space-y-5" data-testid="system-management-console">
      <div className="his-surface p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <div className="text-[11.5px] font-bold uppercase tracking-wider text-[var(--iw-primary)]">
            SAM-DEV V1.4 · ONE APPLICATION — ONE ROOT FOLDER — ONE MANAGEMENT STANDARD
          </div>
          <h2 className="text-[17px] font-bold text-[var(--iw-text)]">
            คอนโซลจัดการระบบกลาง 10 ส่วน (Unified System Management Console)
          </h2>
          <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
            Root ปัจจุบัน: <span className="font-mono font-semibold">{central?.applicationRoot || 'กำลังโหลด...'}</span>{' '}
            · Layout: <span className="font-mono">{central?.layoutMode || '—'}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onSwitchToTopology && (
            <button type="button" onClick={onSwitchToTopology} className="ent-btn-secondary">
              <Activity className="w-4 h-4 text-[var(--iw-primary)]" />
              <span>กลับหน้า Topology</span>
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadOverview()}
            className="ent-btn-primary"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span>รีเฟรชข้อมูลทั้ง 10 ส่วน</span>
          </button>
        </div>
      </div>

      {/* 10-Section Navigation Strip */}
      <nav aria-label="หมวดหมู่การจัดการระบบ 10 ส่วน" className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-10 gap-2">
        {SECTION_TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeSection === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveSection(tab.key)}
              data-testid={`console-tab-${tab.key}`}
              className={`px-2.5 py-2.5 rounded-lg border text-left transition-all cursor-pointer flex flex-col gap-1 ${
                isActive
                  ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] text-[var(--iw-primary-deep)] font-bold shadow-xs'
                  : 'bg-[var(--iw-surface)] border-[var(--iw-border)] text-[var(--iw-text-secondary)] hover:border-[var(--iw-primary)]/40'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-mono">
                <span>{tab.num}</span>
                <Icon className="w-3.5 h-3.5" />
              </div>
              <span className="text-[12px] leading-tight truncate">{tab.labelThai}</span>
            </button>
          );
        })}
      </nav>

      <ErrorBanner error={error} onRetry={loadOverview} />
      {notice && (
        <div className="p-3.5 rounded-lg bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/30 text-[var(--iw-success-fg)] text-[13px] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* 1. System Overview */}
      {activeSection === 'overview' && central && (
        <section className="his-surface p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[15.5px] font-bold text-[var(--iw-text)]">
              1. System Overview — สถานะ Unified Standalone Framework
            </h3>
            <StatusBadge tone={monitor?.overallStatus === 'HEALTHY' ? 'success' : 'warning'}>
              Health Score: {monitor?.healthScore ?? 0}/100
            </StatusBadge>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[12.5px]">
            <div className="p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-1">
              <div className="text-[var(--iw-text-secondary)]">Application Root (Zero Hardcoded Paths)</div>
              <div className="font-mono font-bold text-[var(--iw-text)] break-all">{central.applicationRoot}</div>
              <div className="text-[11.5px] text-[var(--iw-text-secondary)]">Service: {central.domains?.server?.windowsServiceName}</div>
            </div>
            <div className="p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-1">
              <div className="text-[var(--iw-text-secondary)]">Private Node.js Runtime</div>
              <div className="font-mono font-bold text-[var(--iw-text)]">
                {central.privateRuntime?.activeNodeVersion} ({central.privateRuntime?.privateRuntimePresent ? 'Private Bundled' : 'Host Node Fallback'})
              </div>
              <div className="text-[11.5px] text-[var(--iw-text-secondary)]">
                Compatibility: {central.privateRuntime?.nodeVersionCompatible ? 'PASS (>=22 <27)' : 'WARN'}
              </div>
            </div>
            <div className="p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-1">
              <div className="text-[var(--iw-text-secondary)]">Database & Storage</div>
              <div className="font-mono font-bold text-[var(--iw-text)]">
                {monitor?.database?.connected ? `Connected (${monitor.database.latencyMs}ms)` : 'Disconnected'}
              </div>
              <div className="text-[11.5px] text-[var(--iw-text-secondary)]">
                Free Space: {monitor?.storage?.diskFreeGb !== null && monitor?.storage?.diskFreeGb !== undefined ? `${monitor.storage.diskFreeGb} GB` : 'N/A'}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* 2. SAM-MONITOR */}
      {activeSection === 'health' && monitor && (
        <section className="his-surface p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[15.5px] font-bold text-[var(--iw-text)]">
                2. System Health & SAM-MONITOR Independent Telemetry
              </h3>
              <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                Endpoint: <code className="font-mono">/api/Sam_Att/monitoring/sam-monitor</code> (ทำงานแบบ Fail-Soft ไม่พึ่งพา UI)
              </p>
            </div>
            <StatusBadge tone={monitor.overallStatus === 'HEALTHY' ? 'success' : monitor.overallStatus === 'WARNING' ? 'warning' : 'danger'}>
              {monitor.overallStatus} · {monitor.healthScore}%
            </StatusBadge>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[12.5px]">
            <div className="p-3.5 rounded-lg border border-[var(--iw-border)] space-y-1.5">
              <div className="font-bold text-[var(--iw-text)]">Service & Update Worker</div>
              <div>Worker Status: <span className="font-mono font-semibold">{monitor.worker?.heartbeat?.workerStatus || 'UNKNOWN'}</span></div>
              <div>Pending Queue: <span className="font-mono">{monitor.worker?.queue?.pendingCount ?? 0}</span></div>
              <div>App Uptime: <span className="font-mono">{monitor.application?.uptimeSeconds ?? 0}s</span></div>
            </div>
            <div className="p-3.5 rounded-lg border border-[var(--iw-border)] space-y-1.5">
              <div className="font-bold text-[var(--iw-text)]">Backup & Scanner Diagnostics</div>
              <div>DB Backup Readiness: <span className="font-mono">{monitor.backup?.databaseReadiness}</span></div>
              <div>AES-256-GCM Key: <span className="font-mono">{monitor.backup?.encryptionKeyConfigured ? 'CONFIGURED' : 'NOT_SET'}</span></div>
              <div>ScannerSyncCli: <span className="font-mono">{monitor.runtime?.scannerSyncCliPresent ? 'PRESENT' : 'MISSING'}</span></div>
            </div>
          </div>
        </section>
      )}

      {/* 3. Configuration (17-Domain Secret-Masked + Non-Secret Editor) */}
      {activeSection === 'configuration' && central && (
        <section className="his-surface p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[15.5px] font-bold text-[var(--iw-text)]">
                3. Central Configuration (17-Domain Schema · Zero Secrets Exposed)
              </h3>
              <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                แก้ไขได้เฉพาะค่าที่ไม่ใช่ความลับผ่าน <code className="font-mono">Config/application.config.json</code> (รหัสผ่านและคีย์ต้องจัดการผ่าน Configure.ps1 เท่านั้น)
              </p>
            </div>
            <StatusBadge tone="brand">autoUpdate: false (Locked)</StatusBadge>
          </div>

          <form onSubmit={handleSaveNonSecretConfig} className="grid grid-cols-1 md:grid-cols-3 gap-4 p-4 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)]">
            <div>
              <label htmlFor="cfg-retention" className="ent-label">จำนวนชุด Backup ที่เก็บไว้ (Retention)</label>
              <input
                id="cfg-retention"
                type="number"
                min={1}
                max={365}
                value={retentionCount}
                onChange={(e) => setRetentionCount(Number(e.target.value))}
                className="ent-input w-full"
              />
            </div>
            <div>
              <label htmlFor="cfg-external-backup" className="ent-label">External Backup Destination (Optional)</label>
              <input
                id="cfg-external-backup"
                type="text"
                placeholder="เช่น \\\\NAS01\\HospitalBackups\\Sam_Att"
                value={externalBackupDir}
                onChange={(e) => setExternalBackupDir(e.target.value)}
                className="ent-input w-full font-mono text-[12.5px]"
              />
            </div>
            <div>
              <label htmlFor="cfg-log-level" className="ent-label">ระดับการบันทึก Log (Log Level)</label>
              <select
                id="cfg-log-level"
                value={logLevel}
                onChange={(e) => setLogLevel(e.target.value as 'info' | 'warn' | 'error' | 'debug')}
                className="ent-input w-full"
              >
                <option value="info">info</option>
                <option value="warn">warn</option>
                <option value="error">error</option>
                <option value="debug">debug</option>
              </select>
            </div>

            <div className="md:col-span-3 flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--iw-border)]">
              <div className="flex flex-wrap items-center gap-4 text-[13px]">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={backupEncryption}
                    onChange={(e) => setBackupEncryption(e.target.checked)}
                  />
                  <span>เข้ารหัส Backup (AES-256-GCM)</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={samMonitorEnabled}
                    onChange={(e) => setSamMonitorEnabled(e.target.checked)}
                  />
                  <span>เปิดใช้งาน SAM-MONITOR Endpoint</span>
                </label>
              </div>
              <button type="submit" disabled={savingConfig} className="ent-btn-primary">
                <Save className="w-4 h-4" />
                <span>{savingConfig ? 'กำลังบันทึก...' : 'บันทึกค่าตั้งค่าที่ไม่ใช่ความลับ'}</span>
              </button>
            </div>
            {savedConfigSnapshot &&
              (retentionCount !== savedConfigSnapshot.retentionCount ||
                externalBackupDir !== savedConfigSnapshot.externalBackupDir ||
                backupEncryption !== savedConfigSnapshot.backupEncryption ||
                samMonitorEnabled !== savedConfigSnapshot.samMonitorEnabled ||
                logLevel !== savedConfigSnapshot.logLevel) && (
                <div className="md:col-span-3">
                  <BeforeAfterDiff
                    title="รายการค่าตั้งค่าที่มีการแก้ไข (Before / After)"
                    changes={[
                      ...(retentionCount !== savedConfigSnapshot.retentionCount
                        ? [{ field: 'Backup Retention', before: savedConfigSnapshot.retentionCount, after: retentionCount }]
                        : []),
                      ...(externalBackupDir !== savedConfigSnapshot.externalBackupDir
                        ? [{ field: 'External Backup Dir', before: savedConfigSnapshot.externalBackupDir || '—', after: externalBackupDir || '—' }]
                        : []),
                      ...(backupEncryption !== savedConfigSnapshot.backupEncryption
                        ? [{ field: 'AES-256-GCM Encryption', before: savedConfigSnapshot.backupEncryption ? 'เปิด' : 'ปิด', after: backupEncryption ? 'เปิด' : 'ปิด' }]
                        : []),
                      ...(samMonitorEnabled !== savedConfigSnapshot.samMonitorEnabled
                        ? [{ field: 'SAM-MONITOR Endpoint', before: savedConfigSnapshot.samMonitorEnabled ? 'เปิด' : 'ปิด', after: samMonitorEnabled ? 'เปิด' : 'ปิด' }]
                        : []),
                      ...(logLevel !== savedConfigSnapshot.logLevel
                        ? [{ field: 'Log Level', before: savedConfigSnapshot.logLevel, after: logLevel }]
                        : []),
                    ]}
                  />
                </div>
              )}
          </form>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-[12px]">
            <div className="p-3 rounded border border-[var(--iw-border)] flex items-center justify-between">
              <span className="text-[var(--iw-text-secondary)]">DB Password (.env)</span>
              <span className="font-mono font-semibold flex items-center gap-1">
                <Lock className="w-3.5 h-3.5" />
                {central.domains?.database?.passwordConfigured ? 'CONFIGURED (MASKED)' : 'NOT_SET'}
              </span>
            </div>
            <div className="p-3 rounded border border-[var(--iw-border)] flex items-center justify-between">
              <span className="text-[var(--iw-text-secondary)]">JWT Secret (.env)</span>
              <span className="font-mono font-semibold flex items-center gap-1">
                <Lock className="w-3.5 h-3.5" />
                {central.domains?.security?.jwtSecretConfigured ? 'CONFIGURED (MASKED)' : 'EPHEMERAL'}
              </span>
            </div>
            <div className="p-3 rounded border border-[var(--iw-border)] flex items-center justify-between">
              <span className="text-[var(--iw-text-secondary)]">GitHub Token</span>
              <span className="font-mono font-semibold">
                {central.domains?.github?.tokenConfigured ? central.domains.github.tokenMaskedHint : 'PUBLIC_UNAUTHENTICATED'}
              </span>
            </div>
          </div>

          {/* REQ-04: System Effective Date Admin Policy Panel */}
          <div className="pt-4 border-t border-[var(--iw-border)] space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h4 className="text-[14.5px] font-bold text-[var(--iw-text)] flex items-center gap-2">
                  <CalendarCheck2 className="w-4.5 h-4.5 text-[var(--iw-primary)]" />
                  <span>วันเริ่มใช้งานระบบลงเวลาจริง (System Effective Date Policy)</span>
                </h4>
                <p className="text-[12.5px] text-[var(--iw-text-secondary)] mt-0.5">
                  ค่าเริ่มต้น 1 ตุลาคม 2569 (เริ่มต้นปีงบประมาณ 2570) · ซ่อนข้อมูลก่อนวันเริ่มใช้และงดประมวลผลย้อนหลังโดยไม่ลบข้อมูลต้นฉบับ (<code className="font-mono">raw_scans</code>, <code className="font-mono">attendance</code>)
                </p>
              </div>
              {effectivePolicyData?.policy && (
                <StatusBadge tone="brand">
                  ปัจจุบัน: {effectivePolicyData.policy.effectiveDateThaiLabel} (ปีงบ {effectivePolicyData.policy.initialFiscalYearBe})
                </StatusBadge>
              )}
            </div>

            {effectivePolicyData?.impact && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 text-[12px]">
                <div className="p-2.5 rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface-subtle)]">
                  <div className="text-[var(--iw-text-secondary)]">ผลลงเวลาก่อนวันเริ่มใช้ (ซ่อน/เก็บไว้)</div>
                  <div className="font-mono font-bold text-[14px] text-[var(--iw-text)]">
                    {Number(effectivePolicyData.impact.preEffectiveAttendanceCount || 0).toLocaleString('th-TH')} รายการ
                  </div>
                </div>
                <div className="p-2.5 rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface-subtle)]">
                  <div className="text-[var(--iw-text-secondary)]">ตารางเวรก่อนวันเริ่มใช้ (เก็บไว้)</div>
                  <div className="font-mono font-bold text-[14px] text-[var(--iw-text)]">
                    {Number(effectivePolicyData.impact.preEffectiveShiftAssignmentCount || 0).toLocaleString('th-TH')} รายการ
                  </div>
                </div>
                <div className="p-2.5 rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface-subtle)]">
                  <div className="text-[var(--iw-text-secondary)]">สแกนดิบก่อนวันเริ่มใช้ (รักษา 100%)</div>
                  <div className="font-mono font-bold text-[14px] text-[var(--iw-text)]">
                    {Number(effectivePolicyData.impact.preEffectiveRawScanCount || 0).toLocaleString('th-TH')} รายการ
                  </div>
                </div>
                <div className="p-2.5 rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface-subtle)]">
                  <div className="text-[var(--iw-text-secondary)]">ผลลงเวลาตั้งแต่วันเริ่มใช้</div>
                  <div className="font-mono font-bold text-[14px] text-[var(--iw-primary-deep)]">
                    {Number(effectivePolicyData.impact.fromEffectiveAttendanceCount || 0).toLocaleString('th-TH')} รายการ
                  </div>
                </div>
              </div>
            )}

            <form
              onSubmit={handleSaveEffectiveDate}
              className="p-4 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-3"
            >
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                <div>
                  <label htmlFor="cfg-effective-date" className="ent-label">
                    วันเริ่มใช้งานระบบจริง (YYYY-MM-DD, Asia/Bangkok)
                  </label>
                  <input
                    id="cfg-effective-date"
                    type="date"
                    value={effDateInput}
                    onChange={(e) => {
                      setEffDateInput(e.target.value);
                      setEffPreviewData(null);
                    }}
                    className="ent-input font-mono tabular-nums w-full"
                  />
                </div>
                <div className="md:col-span-2 flex flex-wrap items-center gap-4 text-[13px] pb-1.5">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={effHidePreData}
                      onChange={(e) => {
                        setEffHidePreData(e.target.checked);
                        setEffPreviewData(null);
                      }}
                    />
                    <span>ซ่อนข้อมูลลงเวลาก่อนวันเริ่มใช้งานจริง</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={effExcludePreProc}
                      onChange={(e) => {
                        setEffExcludePreProc(e.target.checked);
                        setEffPreviewData(null);
                      }}
                    />
                    <span>งดประมวลผล Attendance / Default Shift / Mapping ย้อนหลังก่อนวันเริ่มใช้</span>
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={effPreviewing || !effDateInput}
                  onClick={() => void handlePreviewEffectiveDate()}
                  className="ent-btn-secondary"
                >
                  <Eye className="w-4 h-4 text-[var(--iw-primary)]" />
                  <span>{effPreviewing ? 'กำลังประเมินผลกระทบ...' : 'ตรวจสอบผลกระทบ (Impact Preview)'}</span>
                </button>
              </div>

              {effPreviewData && (
                <div className="p-3.5 rounded-lg border border-[var(--iw-primary)]/30 bg-[var(--iw-primary-soft)]/50 text-[12.5px] space-y-1.5">
                  <div className="font-bold text-[var(--iw-primary-deep)]">
                    ผลการจำลองผลกระทบ: วันเริ่มใช้ใหม่ {effPreviewData.proposedEffectiveDateThaiLabel} (ปีงบประมาณเริ่มต้น {effPreviewData.proposedInitialFiscalYearBe})
                  </div>
                  <div className="text-[var(--iw-text)]">
                    • Attendance ก่อนวันเริ่มใช้: <strong>{Number(effPreviewData.impact?.preEffectiveAttendanceCount || 0).toLocaleString('th-TH')}</strong> รายการ · Raw Scans ก่อนวันเริ่มใช้: <strong>{Number(effPreviewData.impact?.preEffectiveRawScanCount || 0).toLocaleString('th-TH')}</strong> รายการ
                  </div>
                  <div className="text-[var(--iw-success-fg)] font-semibold">
                    ✓ {effPreviewData.nonDestructiveGuarantee}
                  </div>
                </div>
              )}

              {effectivePolicyData?.policy &&
                (effDateInput !== (effectivePolicyData.policy.effectiveDate || '2026-10-01') ||
                  effHidePreData !== Boolean(effectivePolicyData.policy.hidePreEffectiveData) ||
                  effExcludePreProc !== Boolean(effectivePolicyData.policy.excludePreEffectiveProcessing)) && (
                  <BeforeAfterDiff
                    title="สรุปการเปลี่ยนแปลงนโยบายวันเริ่มใช้งานระบบจริง"
                    changes={[
                      {
                        field: 'Effective Date',
                        before: effectivePolicyData.policy.effectiveDate || '2026-10-01',
                        after: effDateInput,
                      },
                      {
                        field: 'ซ่อนข้อมูลก่อนวันเริ่มใช้',
                        before: effectivePolicyData.policy.hidePreEffectiveData ? 'ซ่อน' : 'แสดง',
                        after: effHidePreData ? 'ซ่อน' : 'แสดง',
                      },
                      {
                        field: 'งดประมวลผลย้อนหลัง',
                        before: effectivePolicyData.policy.excludePreEffectiveProcessing ? 'งดประมวลผล' : 'ประมวลผลปกติ',
                        after: effExcludePreProc ? 'งดประมวลผล' : 'ประมวลผลปกติ',
                      },
                    ]}
                  />
                )}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end pt-2 border-t border-[var(--iw-border)]">
                <div>
                  <label htmlFor="cfg-eff-password" className="ent-label flex items-center gap-1">
                    <ShieldAlert className="w-3.5 h-3.5 text-[var(--iw-warning-fg)]" />
                    <span>ยืนยันรหัสผ่าน ADMIN (Reauthentication)</span>
                  </label>
                  <input
                    id="cfg-eff-password"
                    type="password"
                    value={effPassword}
                    onChange={(e) => setEffPassword(e.target.value)}
                    placeholder="กรอกรหัสผ่านผู้ดูแลระบบ..."
                    className="ent-input w-full"
                    autoComplete="current-password"
                  />
                </div>
                <div className="flex items-center pb-1.5">
                  <label className="inline-flex items-center gap-2 text-[12.5px] cursor-pointer text-[var(--iw-text)]">
                    <input
                      type="checkbox"
                      checked={effAck}
                      onChange={(e) => setEffAck(e.target.checked)}
                    />
                    <span>รับทราบผลกระทบการแสดงผลและประมวลผล (ไม่ลบข้อมูลเดิม)</span>
                  </label>
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={effSaving || !effPassword.trim() || !effAck}
                    className="ent-btn-primary w-full md:w-auto"
                  >
                    <Save className="w-4 h-4" />
                    <span>{effSaving ? 'กำลังบันทึก...' : 'บันทึกวันเริ่มใช้งานระบบจริง'}</span>
                  </button>
                </div>
              </div>
            </form>
          </div>

          <StickyActionBar
            open={Boolean(
              savedConfigSnapshot &&
                (retentionCount !== savedConfigSnapshot.retentionCount ||
                  externalBackupDir !== savedConfigSnapshot.externalBackupDir ||
                  backupEncryption !== savedConfigSnapshot.backupEncryption ||
                  samMonitorEnabled !== savedConfigSnapshot.samMonitorEnabled ||
                  logLevel !== savedConfigSnapshot.logLevel)
            )}
            message="มีการแก้ไขค่าตั้งค่ากลางของระบบที่ยังไม่ได้บันทึก"
            confirmLabel={savingConfig ? 'กำลังบันทึก...' : 'บันทึกการตั้งค่ากลาง'}
            cancelLabel="คืนค่าเดิม"
            loading={savingConfig}
            onCancel={() => {
              if (!savedConfigSnapshot) return;
              setRetentionCount(savedConfigSnapshot.retentionCount);
              setExternalBackupDir(savedConfigSnapshot.externalBackupDir);
              setBackupEncryption(savedConfigSnapshot.backupEncryption);
              setSamMonitorEnabled(savedConfigSnapshot.samMonitorEnabled);
              setLogLevel(savedConfigSnapshot.logLevel);
            }}
            onConfirm={() => {
              void handleSaveNonSecretConfig({ preventDefault: () => {} } as React.FormEvent);
            }}
            testId="system-config-sticky-bar"
          />
        </section>
      )}

      {/* 4. Update Center Summary */}
      {activeSection === 'update' && (
        <section className="his-surface p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-[15.5px] font-bold text-[var(--iw-text)]">
                4. Universal Update Center (3-Mode + 21-Step Standard)
              </h3>
              <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                รองรับ GitHub Release (Mode A), Upload Release ZIP (Mode B) และ Local Update\Downloads (Mode C) พร้อม Detached Trust Anchor
              </p>
            </div>
            {onNavigate && (
              <button type="button" onClick={() => onNavigate('deployment')} className="ent-btn-primary">
                <Rocket className="w-4 h-4" />
                <span>เปิดศูนย์อัปเดตเต็มรูปแบบ</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            )}
          </div>
          <div className="text-[12.5px] p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-1">
            <div>Local Downloads Path: <code className="font-mono">{localPackages?.downloadsDir || 'Update\\Downloads'}</code></div>
            <div>พบแพ็กเกจ .zip ในเครื่อง: <span className="font-mono font-bold">{localPackages?.packages?.length ?? 0} ไฟล์</span></div>
            <div>Pipeline มาตรฐาน: <span className="font-mono font-bold">{overview?.canonical21UpdateSteps?.length ?? 21} ขั้นตอน</span> (autoUpdate: false)</div>
          </div>
        </section>
      )}

      {/* 5. Backup Center */}
      {activeSection === 'backup' && backups && (
        <section className="his-surface p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[15.5px] font-bold text-[var(--iw-text)]">
                5. Unified Backup Center (App / Database / Full / External)
              </h3>
              <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                Root: <code className="font-mono">{backups.backupsRoot}</code> · Encryption: {backups.encryptionEnabled ? 'AES-256-GCM' : 'Plain ZIP'}
              </p>
            </div>
            <div className="flex gap-2 font-mono text-[12px]">
              <StatusBadge tone="neutral">App: {backups.counts?.application ?? 0}</StatusBadge>
              <StatusBadge tone="neutral">DB: {backups.counts?.database ?? 0}</StatusBadge>
              <StatusBadge tone="neutral">Full: {backups.counts?.full ?? 0}</StatusBadge>
            </div>
          </div>

          <div className="p-3 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] text-[12px] space-y-1">
            <div className="font-semibold">คำสั่งสำรองข้อมูลมาตรฐาน (PowerShell บน Server):</div>
            <code className="block font-mono text-[var(--iw-primary-deep)]">
              .\Backup.ps1 -Type Full -Encrypt
            </code>
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-end">
            <div className="flex-1">
              <label htmlFor="backup-verify-select" className="ent-label">เลือกไฟล์สำรองเพื่อตรวจสอบความสมบูรณ์ (Read-Only Verify)</label>
              <select
                id="backup-verify-select"
                value={selectedArchivePath}
                onChange={(e) => setSelectedArchivePath(e.target.value)}
                className="ent-input w-full font-mono text-[12.5px]"
              >
                {backups.items?.length === 0 && <option value="">ยังไม่พบไฟล์สำรองใน Backups\</option>}
                {backups.items?.map((item: any) => (
                  <option key={item.relativePath} value={item.relativePath}>
                    {item.relativePath} ({(Number(item.sizeBytes || 0) / 1024).toFixed(1)} KB){item.encrypted ? ' [AES-256-GCM]' : ''}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              disabled={!selectedArchivePath || runningBackupAction}
              onClick={() => void handleVerifyArchive()}
              className="ent-btn-primary"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>Verify Archive (.sha256 + GCM)</span>
            </button>
          </div>

          {verifyResult && (
            <div className={`p-4 rounded-lg border text-[12.5px] space-y-1 ${verifyResult.verified ? 'bg-[var(--iw-success-soft)] border-[var(--iw-success)]/30 text-[var(--iw-success-fg)]' : 'bg-[var(--iw-danger-soft)] border-[var(--iw-danger)]/30 text-[var(--iw-danger-fg)]'}`}>
              <div className="font-bold">
                ผลการตรวจไฟล์สำรอง: {verifyResult.verified ? 'PASS — Integrity & ZIP Structure Valid' : 'FAILED'}
              </div>
              <div className="font-mono text-[11.5px]">SHA-256: {verifyResult.sha256}</div>
              <div>Encrypted: {String(verifyResult.encrypted)} · ZIP Entries: {verifyResult.zipEntryCount ?? 'N/A'} · Live System Modified: false</div>
            </div>
          )}
        </section>
      )}

      {/* 6. Restore Center (Dry-Run Preview Only) */}
      {activeSection === 'restore' && (
        <section className="his-surface p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[15.5px] font-bold text-[var(--iw-text)]">
                6. Restore Center — Dry-Run Preview Only (Zero Auto-Restore)
              </h3>
              <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                ระบบเว็บจำลองแผนการกู้คืนและตรวจไฟล์สำรองเท่านั้น การกู้คืนจริงต้องรัน <code className="font-mono">.\Restore.ps1 -ConfirmRestore</code> โดยผู้ดูแลระบบบน Server
              </p>
            </div>
            <StatusBadge tone="warning">Auto-Restore Disabled</StatusBadge>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
            <div className="md:col-span-2">
              <label htmlFor="restore-preview-archive" className="ent-label">ไฟล์สำรองที่จะทดสอบ Preview</label>
              <select
                id="restore-preview-archive"
                value={selectedArchivePath}
                onChange={(e) => setSelectedArchivePath(e.target.value)}
                className="ent-input w-full font-mono text-[12.5px]"
              >
                {backups?.items?.length === 0 && <option value="">ยังไม่พบไฟล์สำรอง</option>}
                {backups?.items?.map((item: any) => (
                  <option key={item.relativePath} value={item.relativePath}>
                    {item.relativePath}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="restore-preview-mode" className="ent-label">โหมดการกู้คืน</label>
              <select
                id="restore-preview-mode"
                value={restoreMode}
                onChange={(e) => setRestoreMode(e.target.value as any)}
                className="ent-input w-full"
              >
                <option value="RestoreFull">RestoreFull</option>
                <option value="RestoreApplication">RestoreApplication</option>
                <option value="RestoreConfig">RestoreConfig</option>
                <option value="RestoreDatabase">RestoreDatabase</option>
                <option value="Rollback">Rollback</option>
              </select>
            </div>
          </div>

          <button
            type="button"
            disabled={!selectedArchivePath || runningBackupAction}
            onClick={() => void handlePreviewRestore()}
            className="ent-btn-primary"
          >
            <Terminal className="w-4 h-4" />
            <span>สร้าง Dry-Run Restore Preview</span>
          </button>

          {previewResult && (
            <div className="p-4 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-2 text-[12.5px]">
              <div className="font-bold text-[var(--iw-text)]">{previewResult.impactSummaryThai}</div>
              <ol className="list-decimal pl-5 space-y-1 text-[var(--iw-text-secondary)]">
                {previewResult.plannedSteps?.map((s: string, idx: number) => (
                  <li key={idx}>{s}</li>
                ))}
              </ol>
              <code className="block font-mono text-[12px] p-2.5 rounded bg-[var(--iw-surface)] border border-[var(--iw-border)] text-[var(--iw-primary-deep)]">
                {previewResult.manualCliCommand}
              </code>
            </div>
          )}
        </section>
      )}

      {/* 7. Automation */}
      {activeSection === 'automation' && (
        <section className="his-surface p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[15.5px] font-bold text-[var(--iw-text)]">7. Automation Center Integration</h3>
            {onNavigate && (
              <button type="button" onClick={() => onNavigate('automation')} className="ent-btn-primary">
                <Cpu className="w-4 h-4" />
                <span>เปิดศูนย์ Automation</span>
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-[12.5px]">
            <div className="p-3 rounded border border-[var(--iw-border)]">
              <div className="text-[var(--iw-text-secondary)]">Persistence</div>
              <div className="font-bold">{monitor?.automation?.persistenceHealthy ? 'HEALTHY' : 'FAIL-CLOSED'}</div>
            </div>
            <div className="p-3 rounded border border-[var(--iw-border)]">
              <div className="text-[var(--iw-text-secondary)]">Enabled Rules</div>
              <div className="font-mono font-bold">{monitor?.automation?.enabledRulesCount ?? 0}</div>
            </div>
            <div className="p-3 rounded border border-[var(--iw-border)]">
              <div className="text-[var(--iw-text-secondary)]">Running Jobs</div>
              <div className="font-mono font-bold">{monitor?.automation?.runningCount ?? 0}</div>
            </div>
            <div className="p-3 rounded border border-[var(--iw-border)]">
              <div className="text-[var(--iw-text-secondary)]">Failed Jobs</div>
              <div className="font-mono font-bold">{monitor?.automation?.failedCount ?? 0}</div>
            </div>
          </div>
        </section>
      )}

      {/* 8. System Logs */}
      {activeSection === 'logs' && central && (
        <section className="his-surface p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[15.5px] font-bold text-[var(--iw-text)]">8. System & Audit Logs</h3>
            {onNavigate && (
              <button type="button" onClick={() => onNavigate('systemLogs')} className="ent-btn-primary">
                <FileText className="w-4 h-4" />
                <span>เปิดบันทึก Audit Logs</span>
              </button>
            )}
          </div>
          <div className="p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] text-[12.5px] space-y-1">
            <div>Logs Directory: <code className="font-mono">{central.paths?.logsDir}</code></div>
            <div>Log Level: <span className="font-mono font-semibold">{central.domains?.logging?.level}</span> · Retention: {central.domains?.logging?.retentionDays} วัน · Secret Redaction: ON</div>
          </div>
        </section>
      )}

      {/* 9. Server Migration */}
      {activeSection === 'migration' && migrationPlan && (
        <section className="his-surface p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[15.5px] font-bold text-[var(--iw-text)]">
                9. Server & Multi-Root Migration Planner (COPY → CONFIGURE → REGISTER → START)
              </h3>
              <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                Non-Destructive: ไม่ลบข้อมูลเดิม และห้ามรัน Legacy Service พร้อมกับ Unified Service บนฐานข้อมูลจริง
              </p>
            </div>
            <StatusBadge tone="brand">Dry-Run Only</StatusBadge>
          </div>

          <form onSubmit={handleGenerateMigrationPlan} className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-end">
            <div className="flex-1">
              <label htmlFor="mig-target-root" className="ent-label">Target Unified ApplicationRoot (รองรับทุก Drive และพาธที่มีช่องว่าง)</label>
              <input
                id="mig-target-root"
                type="text"
                value={migrationTargetRoot}
                onChange={(e) => setMigrationTargetRoot(e.target.value)}
                className="ent-input w-full font-mono text-[12.5px]"
                placeholder="เช่น D:\Apps\Sam_Att_V2 หรือ C:\Hospital Apps\Sam Att V2"
              />
            </div>
            <button type="submit" disabled={planningMigration} className="ent-btn-primary">
              <FolderSync className="w-4 h-4" />
              <span>จำลองแผน Migration</span>
            </button>
          </form>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-[12px]">
            {migrationPlan.discovery?.items?.map((item: any) => (
              <div key={item.key} className="p-3 rounded-lg border border-[var(--iw-border)] space-y-1">
                <div className="flex items-center justify-between font-bold">
                  <span className="font-mono">{item.legacyPath}</span>
                  <StatusBadge tone={item.exists ? 'warning' : 'neutral'} compact>
                    {item.exists ? 'พบในเครื่อง' : 'ไม่พบ'}
                  </StatusBadge>
                </div>
                <div className="text-[var(--iw-text-secondary)]">ปลายทาง: <span className="font-mono">{item.recommendedTargetSubpath}</span></div>
              </div>
            ))}
          </div>

          <div className="p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-1.5 text-[12px]">
            <div className="font-bold text-[var(--iw-text)]">คำสั่ง PowerShell Migration (ผู้ดูแลระบบรันบน Server):</div>
            <code className="block font-mono text-[var(--iw-primary-deep)]">{migrationPlan.cliCommands?.dryRunPlan}</code>
            <code className="block font-mono text-[var(--iw-text)]">{migrationPlan.cliCommands?.executeLegacyToUnified}</code>
          </div>
        </section>
      )}

      {/* 10. System Information */}
      {activeSection === 'info' && central && (
        <section className="his-surface p-5 space-y-3">
          <h3 className="text-[15.5px] font-bold text-[var(--iw-text)]">
            10. System Information — SAM-DEV V1.4 Compliance & Paths
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-[12px] font-mono">
            {[
              ['ApplicationRoot', central.applicationRoot],
              ['AppDir', central.paths?.appDir],
              ['ConfigDir', central.paths?.configDir],
              ['RuntimeNodeDir', central.paths?.runtimeNodeDir],
              ['ServiceDir', central.paths?.serviceDir],
              ['CertsDir', central.paths?.certsDir],
              ['StateDir', central.paths?.stateDir],
              ['LogsDir', central.paths?.logsDir],
              ['UpdateDir', central.paths?.updateDir],
              ['BackupsDir', central.paths?.backupsDir],
            ].map(([label, val]) => (
              <div key={label} className="p-2.5 rounded border border-[var(--iw-border)] flex justify-between gap-2">
                <span className="text-[var(--iw-text-secondary)]">{label}</span>
                <span className="text-[var(--iw-text)] truncate">{val}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
