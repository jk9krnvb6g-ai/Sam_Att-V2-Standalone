/**
 * ============================================================================
 * คอนโซลจัดการระบบกลาง SAM-DEV V1.4 (Unified System Management Console — 6 กลุ่มงานหลัก)
 * ไฟล์: frontend/src/components/management/SystemManagementConsole.tsx
 * ============================================================================
 * รวมศูนย์การบริหารจัดการโครงสร้าง SAM-DEV V1.4 จากเดิม 10 ส่วน เหลือ 6 กลุ่มงานหลักภาษาไทย
 * โดยรักษาฟังก์ชันการทำงาน ความปลอดภัย และ Business Logic เดิมครบถ้วน 100%:
 * 1. สุขภาพระบบ           (ภาพรวมระบบ, 2D Topology, SAM-MONITOR, ตรวจสถานะองค์ประกอบ)
 * 2. ตั้งค่าระบบ           (ตั้งค่ากลาง, วันเริ่มใช้งานระบบจริง, นโยบายสำรองข้อมูล/Log)
 * 3. อัปเดตระบบ          (เวอร์ชันที่ติดตั้ง, รุ่นอนุมัติ, Pipeline 21 ขั้นตอน — Web Update DEFERRED / Auto-Update OFF)
 * 4. สำรองและกู้คืนข้อมูล  (สำรอง App/DB/Full/External, ตรวจสอบไฟล์ .sha256/GCM, จำลองกู้คืน Dry-Run Only)
 * 5. ระบบอัตโนมัติ         (สรุปศูนย์ควบคุมระบบอัตโนมัติ และลิงก์ไปยังหน้าจัดการหลัก)
 * 6. ข้อมูลและบันทึกระบบ   (ข้อมูลระบบ/Runtime, บันทึกระบบแยกจาก Audit Logs, แผนย้ายเซิร์ฟเวอร์ Dry-Run Only)
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Archive,
  ArrowRight,
  CalendarCheck2,
  CheckCircle2,
  ChevronDown,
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

export type ConsoleGroupKey =
  | 'health'
  | 'settings'
  | 'update'
  | 'backup'
  | 'automation'
  | 'infoLogs';

export type LegacyConsoleSectionKey =
  | ConsoleGroupKey
  | 'overview'
  | 'configuration'
  | 'restore'
  | 'logs'
  | 'migration'
  | 'info';

export function resolveConsoleGroupKey(section?: LegacyConsoleSectionKey | string | null): ConsoleGroupKey {
  switch (section) {
    case 'configuration':
    case 'settings':
      return 'settings';
    case 'update':
      return 'update';
    case 'backup':
    case 'restore':
      return 'backup';
    case 'automation':
      return 'automation';
    case 'logs':
    case 'migration':
    case 'info':
    case 'infoLogs':
      return 'infoLogs';
    case 'overview':
    case 'health':
    default:
      return 'health';
  }
}

export const CONSOLE_GROUP_TABS: Array<{
  key: ConsoleGroupKey;
  num: string;
  labelThai: string;
  subtitleThai: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    key: 'health',
    num: '01',
    labelThai: 'สุขภาพระบบ',
    subtitleThai: 'ภาพรวม, Topology & SAM-MONITOR',
    icon: Activity,
  },
  {
    key: 'settings',
    num: '02',
    labelThai: 'ตั้งค่าระบบ',
    subtitleThai: 'ตั้งค่ากลางและวันเริ่มใช้งานจริง',
    icon: Settings,
  },
  {
    key: 'update',
    num: '03',
    labelThai: 'อัปเดตระบบ',
    subtitleThai: 'เวอร์ชัน, ตรวจสอบความพร้อม & ประวัติ',
    icon: Rocket,
  },
  {
    key: 'backup',
    num: '04',
    labelThai: 'สำรองและกู้คืนข้อมูล',
    subtitleThai: 'สำรองข้อมูล, ตรวจไฟล์ & จำลองกู้คืน',
    icon: Archive,
  },
  {
    key: 'automation',
    num: '05',
    labelThai: 'ระบบอัตโนมัติ',
    subtitleThai: 'สรุปกฎและงานที่กำลังทำงาน',
    icon: Cpu,
  },
  {
    key: 'infoLogs',
    num: '06',
    labelThai: 'ข้อมูลและบันทึกระบบ',
    subtitleThai: 'ข้อมูลระบบ, Logs, Audit & ย้ายเครื่อง',
    icon: Info,
  },
];

function formatWorkerStatusThai(heartbeat: any): {
  label: string;
  tone: 'success' | 'warning' | 'danger' | 'neutral';
  rawCode: string;
} {
  if (!heartbeat) {
    return { label: 'ไม่มีข้อมูล (NOT_AVAILABLE)', tone: 'neutral', rawCode: 'NOT_AVAILABLE' };
  }
  const hasFreshHeartbeat = Boolean(heartbeat.heartbeatPresent && heartbeat.workerOnline);
  const raw = String(heartbeat.workerStatus || 'UNKNOWN').toUpperCase();
  if (hasFreshHeartbeat && (raw === 'ONLINE' || raw === 'BUSY')) {
    return {
      label: raw === 'BUSY' ? 'กำลังทำงาน (BUSY)' : 'ออนไลน์ (ONLINE)',
      tone: 'success',
      rawCode: raw,
    };
  }
  if (raw === 'STALE') {
    return { label: 'Heartbeat หมดอายุ (STALE)', tone: 'warning', rawCode: 'STALE' };
  }
  if (raw === 'STANDBY_ON_DEMAND') {
    return {
      label: 'รอรับคำสั่ง (ยังไม่พบ Heartbeat)',
      tone: 'neutral',
      rawCode: 'STANDBY_ON_DEMAND',
    };
  }
  if (raw === 'OFFLINE') {
    return { label: 'ออฟไลน์ (OFFLINE)', tone: 'danger', rawCode: 'OFFLINE' };
  }
  return { label: `ไม่ทราบสถานะ (${raw})`, tone: 'neutral', rawCode: raw };
}

function formatDbBackupReadinessThai(code?: string | null): {
  label: string;
  tone: 'success' | 'warning' | 'danger' | 'neutral';
} {
  switch (String(code || '').toUpperCase()) {
    case 'CHECKSUM_MISMATCH':
      return { label: 'ค่า SHA-256 ไม่ตรงกัน (FAILED)', tone: 'danger' };
    case 'INACCESSIBLE':
      return { label: 'ไม่สามารถเข้าถึงโฟลเดอร์ได้ (WARNING)', tone: 'warning' };
    case 'OUTDATED_UNVERIFIED':
      return { label: 'ไฟล์สำรองเก่าเกินเกณฑ์ (WARNING)', tone: 'warning' };
    case 'NO_FILES_FOUND':
      return { label: 'ยังไม่พบไฟล์สำรอง (NOT_AVAILABLE)', tone: 'warning' };
    case 'UNVERIFIED_FILE_ONLY':
      return { label: 'พบไฟล์สำรอง (ยังไม่ทดสอบ Restore)', tone: 'warning' };
    case 'NOT_CONFIGURED':
      return { label: 'ยังไม่ได้ตั้งค่า (NOT_CONFIGURED)', tone: 'neutral' };
    default:
      return { label: 'ไม่ทราบสถานะ (UNKNOWN)', tone: 'neutral' };
  }
}

export function SystemManagementConsole({
  onNavigate,
  onSwitchToTopology,
  initialSection,
}: {
  onNavigate?: (view: NavViewKey) => void;
  onSwitchToTopology?: () => void;
  initialSection?: LegacyConsoleSectionKey;
}) {
  const [activeGroup, setActiveGroup] = useState<ConsoleGroupKey>(() =>
    resolveConsoleGroupKey(initialSection)
  );

  useEffect(() => {
    if (initialSection) {
      setActiveGroup(resolveConsoleGroupKey(initialSection));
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
        setError({ message: 'ไม่สามารถโหลดข้อมูลคอนโซลจัดการระบบกลางได้' });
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
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถประเมินผลกระทบวันเริ่มใช้งานระบบจริงได้' });
      }
    } finally {
      setEffPreviewing(false);
    }
  }

  async function handleSaveEffectiveDate(e: React.FormEvent) {
    e.preventDefault();
    if (!effPassword.trim()) {
      setError({ message: 'กรุณากรอกรหัสผ่านผู้ดูแลระบบเพื่อยืนยันการเปลี่ยนแปลง' });
      return;
    }
    if (!effAck) {
      setError({ message: 'กรุณาติ๊กยืนยันการรับทราบผลกระทบก่อนบันทึก' });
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
      setEffPassword('');
      setEffAck(false);
      setEffPreviewData(null);
      if (res?.policy) {
        setEffectiveDatePolicyCache({
          effectiveDate: res.policy.effectiveDate,
          hidePreEffectiveData: Boolean(res.policy.hidePreEffectiveData),
          excludePreEffectiveProcessing: Boolean(res.policy.excludePreEffectiveProcessing),
          effectiveDateThaiLabel: res.policy.effectiveDateThaiLabel,
          initialFiscalYearBe: Number(res.policy.initialFiscalYearBe) || 2570,
        });
      }
      setNotice(
        `บันทึกวันเริ่มใช้งานระบบจริง (${res?.policy?.effectiveDateThaiLabel || effDateInput}) เรียบร้อยแล้ว`
      );
      await loadOverview();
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
      const res = await apiRequest<any>('/management/config', {
        method: 'PATCH',
        body: JSON.stringify({
          backup: {
            retentionCount: Number(retentionCount),
            externalDestination: externalBackupDir.trim(),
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
      setNotice(`บันทึกการตั้งค่าระบบ (เฉพาะค่าที่ไม่ใช่ความลับ) สำเร็จแล้ว (${res?.saved?.savedAt || 'ล่าสุด'})`);
      await loadOverview();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถบันทึกการตั้งค่าระบบได้' });
      }
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleVerifyArchive() {
    if (!selectedArchivePath) return;
    setRunningBackupAction(true);
    setError(null);
    setNotice(null);
    setVerifyResult(null);
    try {
      const res = await apiRequest<any>('/management/backups/verify', {
        method: 'POST',
        body: JSON.stringify({ relativePath: selectedArchivePath }),
      });
      setVerifyResult(res);
      setNotice(
        res?.verified
          ? `ตรวจสอบความสมบูรณ์ไฟล์สำรอง ${selectedArchivePath} ผ่านแล้ว (ไม่กระทบข้อมูลจริง)`
          : `ไฟล์สำรอง ${selectedArchivePath} ไม่ผ่านการตรวจสอบ`
      );
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถตรวจสอบไฟล์สำรองข้อมูลได้' });
      }
    } finally {
      setRunningBackupAction(false);
    }
  }

  async function handlePreviewRestore() {
    if (!selectedArchivePath) return;
    setRunningBackupAction(true);
    setError(null);
    setPreviewResult(null);
    try {
      const res = await apiRequest<any>('/management/restore/preview', {
        method: 'POST',
        body: JSON.stringify({
          relativePath: selectedArchivePath,
          mode: restoreMode,
        }),
      });
      setPreviewResult(res);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถสร้างแผนจำลองการกู้คืนได้' });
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
      const res = await apiRequest<any>('/management/migration/plan', {
        method: 'POST',
        body: JSON.stringify({ targetRoot: migrationTargetRoot }),
      });
      setMigrationPlan(res);
      setNotice('สร้างแผนจำลองการย้ายเซิร์ฟเวอร์แบบไม่ทำลายข้อมูลเดิม (Dry-Run) เรียบร้อยแล้ว');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถสร้างแผนการย้ายเซิร์ฟเวอร์ได้' });
      }
    } finally {
      setPlanningMigration(false);
    }
  }

  const central = overview?.centralConfig;
  const monitor = overview?.samMonitor;
  const backups = overview?.backups;
  const localPackages = overview?.localPackages;

  const envMode =
    monitor?.application?.environmentMode ||
    (central?.domains?.application?.dataMode === 'DEMO' ? 'DEMO' : 'PRODUCTION');
  const workerDisplay = formatWorkerStatusThai(monitor?.worker?.heartbeat);
  const dbBackupDisplay = formatDbBackupReadinessThai(monitor?.backup?.databaseReadiness);
  const webUpdateEnabled = Boolean(central?.domains?.update?.webUpdateEnabled);

  const hasUnsavedCentralConfig = Boolean(
    savedConfigSnapshot &&
      (retentionCount !== savedConfigSnapshot.retentionCount ||
        externalBackupDir !== savedConfigSnapshot.externalBackupDir ||
        backupEncryption !== savedConfigSnapshot.backupEncryption ||
        samMonitorEnabled !== savedConfigSnapshot.samMonitorEnabled ||
        logLevel !== savedConfigSnapshot.logLevel)
  );

  return (
    <div className="space-y-5" data-testid="sam-dev-management-console">
      {/* Header Banner */}
      <div className="his-surface p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2 py-0.5 rounded bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] text-[11px] font-bold font-mono">
              SAM-DEV V1.4
            </span>
            <StatusBadge
              tone={envMode === 'DEMO' ? 'warning' : 'success'}
              compact
              label={envMode === 'DEMO' ? 'โหมดทดสอบ (DEMO)' : 'โหมดปฏิบัติงานจริง (PRODUCTION)'}
            />
            {central?.layoutMode && (
              <StatusBadge
                tone={central.layoutMode === 'SAM_DEV_V1_4_UNIFIED' ? 'success' : 'brand'}
                compact
                label={
                  central.layoutMode === 'SAM_DEV_V1_4_UNIFIED'
                    ? 'โฟลเดอร์หลักรวมศูนย์ (Unified Root)'
                    : 'โครงสร้างมาตรฐานเดิม (Compat)'
                }
              />
            )}
          </div>
          <h2 className="text-[18px] font-bold text-[var(--iw-text)]">
            คอนโซลจัดการระบบกลาง (6 กลุ่มงานหลัก)
          </h2>
          <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
            รวมศูนย์การตรวจสอบสุขภาพ ตั้งค่าระบบ อัปเดต สำรองและกู้คืน ระบบอัตโนมัติ และข้อมูลบันทึกในหน้าเดียว
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onSwitchToTopology && (
            <button type="button" onClick={onSwitchToTopology} className="ent-btn-secondary">
              <Activity className="w-4 h-4 text-[var(--iw-primary)]" />
              <span>กลับหน้า 2D Topology</span>
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadOverview()}
            className="ent-btn-primary"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span>รีเฟรชข้อมูล</span>
          </button>
        </div>
      </div>

      {/* 6-Group Navigation Bar */}
      <nav
        aria-label="กลุ่มงานหลักของคอนโซลจัดการระบบกลาง 6 กลุ่ม"
        data-testid="console-6-group-nav"
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-2.5"
      >
        {CONSOLE_GROUP_TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeGroup === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveGroup(tab.key)}
              data-testid={`console-tab-${tab.key}`}
              aria-current={isActive ? 'page' : undefined}
              className={`px-3 py-2.5 rounded-xl border text-left transition-all cursor-pointer flex flex-col gap-1 ${
                isActive
                  ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] text-[var(--iw-primary-deep)] shadow-xs'
                  : 'bg-[var(--iw-surface)] border-[var(--iw-border)] text-[var(--iw-text)] hover:border-[var(--iw-primary)]/40 hover:bg-[var(--iw-surface-hover)]'
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                <span className={isActive ? 'font-bold text-[var(--iw-primary-deep)]' : 'text-[var(--iw-text-muted)]'}>
                  กลุ่ม {tab.num}
                </span>
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    isActive ? 'text-[var(--iw-primary)]' : 'text-[var(--iw-text-secondary)]'
                  }`}
                />
              </div>
              <span className="text-[13px] font-bold leading-snug">{tab.labelThai}</span>
              <span className="text-[11px] text-[var(--iw-text-secondary)] leading-snug line-clamp-1">
                {tab.subtitleThai}
              </span>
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

      {/* ====================================================================
          GROUP 1: สุขภาพระบบ (Overview + 2D Topology Link + SAM-MONITOR + Diagnostics)
         ==================================================================== */}
      {activeGroup === 'health' && (
        <section className="space-y-4" data-testid="console-group-health">
          {central && (
            <div className="his-surface p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-[16px] font-bold text-[var(--iw-text)]">
                    1. ภาพรวมสุขภาพระบบและสภาพแวดล้อมการทำงาน
                  </h3>
                  <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                    แสดงสถานะจริงจากเครื่องเซิร์ฟเวอร์ ฐานข้อมูล พื้นที่ดิสก์ และระบบติดตาม SAM-MONITOR
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge
                    tone={
                      monitor?.overallStatus === 'HEALTHY'
                        ? 'success'
                        : monitor?.overallStatus === 'CRITICAL'
                          ? 'danger'
                          : 'warning'
                    }
                  >
                    คะแนนสุขภาพระบบ: {monitor?.healthScore ?? 0}/100 ({monitor?.overallStatus || 'UNKNOWN'})
                  </StatusBadge>
                  {onSwitchToTopology && (
                    <button type="button" onClick={onSwitchToTopology} className="ent-btn-secondary">
                      <Activity className="w-4 h-4 text-[var(--iw-primary)]" />
                      <span>เปิดแผนผัง 2D Topology</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[12.5px]">
                <div className="p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-1">
                  <div className="text-[var(--iw-text-secondary)]">โหมดการทำงานและรุ่นที่ติดตั้ง</div>
                  <div className="font-bold text-[var(--iw-text)]">
                    {envMode === 'DEMO' ? 'ข้อมูลตัวอย่าง (DEMO)' : 'ใช้งานจริง (PRODUCTION)'} · v
                    {monitor?.application?.version || '2.0.0'}
                  </div>
                  <div className="text-[11.5px] text-[var(--iw-text-secondary)]">
                    สถานะยืนยันตัวตนรุ่น:{' '}
                    <span className="font-mono font-semibold">
                      {monitor?.application?.manifestStatus || 'UNKNOWN'}
                    </span>
                  </div>
                </div>

                <div className="p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-1">
                  <div className="text-[var(--iw-text-secondary)]">เอนจินรันไทม์ (Node.js)</div>
                  <div className="font-mono font-bold text-[var(--iw-text)]">
                    {central.privateRuntime?.activeNodeVersion} (
                    {central.privateRuntime?.privateRuntimePresent
                      ? 'Private Runtime'
                      : 'Host Node ปัจจุบัน'}
                    )
                  </div>
                  <div className="text-[11.5px] text-[var(--iw-text-secondary)]">
                    ความเข้ากันได้:{' '}
                    {central.privateRuntime?.nodeVersionCompatible ? 'ผ่านเกณฑ์ (>=22 <27)' : 'ต้องตรวจสอบ'}
                  </div>
                </div>

                <div className="p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-1">
                  <div className="text-[var(--iw-text-secondary)]">ฐานข้อมูลและพื้นที่ดิสก์</div>
                  <div className="font-mono font-bold text-[var(--iw-text)]">
                    {monitor?.database?.connected
                      ? `เชื่อมต่อปกติ (${monitor.database.latencyMs} ms)`
                      : 'ไม่สามารถเชื่อมต่อได้'}
                  </div>
                  <div className="text-[11.5px] text-[var(--iw-text-secondary)]">
                    พื้นที่ว่าง:{' '}
                    {monitor?.storage?.diskFreeGb !== null && monitor?.storage?.diskFreeGb !== undefined
                      ? `${monitor.storage.diskFreeGb} GB`
                      : 'ไม่ทราบค่า (NOT_AVAILABLE)'}
                  </div>
                </div>
              </div>
            </div>
          )}

          {monitor && (
            <div className="his-surface p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-[15px] font-bold text-[var(--iw-text)]">
                    ตัวตรวจวัดอิสระ (SAM-MONITOR &amp; องค์ประกอบหลัก)
                  </h4>
                  <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                    ทำงานแบบแยกอิสระและรายงานสถานะตามหลักฐานการตรวจวัดจริงเท่านั้น
                  </p>
                </div>
                <StatusBadge tone={workerDisplay.tone} compact label={`Update Worker: ${workerDisplay.label}`} />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[12.5px]">
                <div className="p-3.5 rounded-lg border border-[var(--iw-border)] space-y-1.5">
                  <div className="font-bold text-[var(--iw-text)]">บริการหลักและ Update Worker</div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--iw-text-secondary)]">สถานะ Worker Heartbeat</span>
                    <StatusBadge tone={workerDisplay.tone} compact label={workerDisplay.label} />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--iw-text-secondary)]">คำขออัปเดตที่รอดำเนินการ</span>
                    <span className="font-mono font-semibold">{monitor.worker?.queue?.pendingCount ?? 0} รายการ</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--iw-text-secondary)]">ระยะเวลาทำงานต่อเนื่อง (Uptime)</span>
                    <span className="font-mono">{monitor.application?.uptimeSeconds ?? 0} วินาที</span>
                  </div>
                </div>

                <div className="p-3.5 rounded-lg border border-[var(--iw-border)] space-y-1.5">
                  <div className="font-bold text-[var(--iw-text)]">การสำรองข้อมูลและตัวอ่านเครื่องสแกน</div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--iw-text-secondary)]">ความพร้อมไฟล์สำรองฐานข้อมูล</span>
                    <StatusBadge tone={dbBackupDisplay.tone} compact label={dbBackupDisplay.label} />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--iw-text-secondary)]">กุญแจเข้ารหัส AES-256-GCM</span>
                    <span className="font-mono font-semibold">
                      {monitor.backup?.encryptionKeyConfigured ? 'ตั้งค่าแล้ว' : 'ยังไม่ตั้งค่า (NOT_CONFIGURED)'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--iw-text-secondary)]">ตัวอ่านเครื่องสแกน (ScannerSyncCli)</span>
                    <span className="font-mono font-semibold">
                      {monitor.runtime?.scannerSyncCliPresent ? 'พร้อมใช้งาน' : 'ไม่พบไฟล์ (NOT_AVAILABLE)'}
                    </span>
                  </div>
                </div>
              </div>

              <details className="rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface-subtle)] p-3 text-[12px]">
                <summary className="cursor-pointer font-semibold text-[var(--iw-text)] flex items-center justify-between">
                  <span>รายละเอียดทางเทคนิคขั้นสูง (Endpoint, Root Path &amp; Heartbeat Diagnostics)</span>
                  <ChevronDown className="w-4 h-4 text-[var(--iw-text-muted)]" />
                </summary>
                <div className="mt-2.5 pt-2.5 border-t border-[var(--iw-border)] space-y-1 font-mono text-[11.5px] text-[var(--iw-text-secondary)] break-all">
                  <div>SAM-MONITOR Endpoint: /api/Sam_Att/monitoring/sam-monitor</div>
                  <div>Application Root: {central?.applicationRoot || '—'}</div>
                  <div>Windows Service: {central?.domains?.server?.windowsServiceName || '—'}</div>
                  <div>
                    Worker Raw Status: {workerDisplay.rawCode} · Heartbeat Present:{' '}
                    {String(Boolean(monitor.worker?.heartbeat?.heartbeatPresent))} · Last Heartbeat:{' '}
                    {monitor.worker?.heartbeat?.lastHeartbeatAt || 'NONE'}
                  </div>
                </div>
              </details>
            </div>
          )}
        </section>
      )}

      {/* ====================================================================
          GROUP 2: ตั้งค่าระบบ (Central Configuration + System Effective Date Policy)
         ==================================================================== */}
      {activeGroup === 'settings' && central && (
        <section className="his-surface p-5 space-y-5" data-testid="console-group-settings">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[16px] font-bold text-[var(--iw-text)]">
                2. ตั้งค่าระบบ (Central Configuration &amp; นโยบายระบบ)
              </h3>
              <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                จัดการค่าตั้งค่าที่ไม่เป็นความลับและนโยบายวันเริ่มใช้งานระบบจริง (รหัสผ่านและคีย์ความปลอดภัยยังคงถูกปกปิดทั้งหมด)
              </p>
            </div>
            <StatusBadge tone="brand">อัปเดตอัตโนมัติ: ปิดถาวร (autoUpdate: false)</StatusBadge>
          </div>

          <form
            onSubmit={handleSaveNonSecretConfig}
            className="grid grid-cols-1 md:grid-cols-3 gap-4 p-4 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)]"
          >
            <div>
              <label htmlFor="cfg-retention" className="ent-label">
                จำนวนชุดสำรองข้อมูลที่เก็บไว้ (ชุด)
              </label>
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
              <label htmlFor="cfg-external-backup" className="ent-label">
                ปลายทางสำรองข้อมูลภายนอก (ถ้ามี)
              </label>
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
              <label htmlFor="cfg-log-level" className="ent-label">
                ระดับการบันทึกระบบ (Log Level)
              </label>
              <select
                id="cfg-log-level"
                value={logLevel}
                onChange={(e) => setLogLevel(e.target.value as 'info' | 'warn' | 'error' | 'debug')}
                className="ent-input w-full"
              >
                <option value="info">ปกติ (info)</option>
                <option value="warn">เฉพาะคำเตือน (warn)</option>
                <option value="error">เฉพาะข้อผิดพลาด (error)</option>
                <option value="debug">ละเอียดสำหรับตรวจสอบ (debug)</option>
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
                  <span>เข้ารหัสไฟล์สำรองข้อมูล (AES-256-GCM)</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={samMonitorEnabled}
                    onChange={(e) => setSamMonitorEnabled(e.target.checked)}
                  />
                  <span>เปิดใช้งานช่องทางตรวจวัด SAM-MONITOR</span>
                </label>
              </div>
              <button type="submit" disabled={savingConfig} className="ent-btn-primary">
                <Save className="w-4 h-4" />
                <span>{savingConfig ? 'กำลังบันทึก...' : 'บันทึกการตั้งค่าระบบ'}</span>
              </button>
            </div>

            {hasUnsavedCentralConfig && savedConfigSnapshot && (
              <div className="md:col-span-3">
                <BeforeAfterDiff
                  title="สรุปรายการค่าตั้งค่าที่มีการแก้ไข (ก่อน / หลัง)"
                  changes={[
                    ...(retentionCount !== savedConfigSnapshot.retentionCount
                      ? [{ field: 'จำนวนชุดสำรองข้อมูล', before: savedConfigSnapshot.retentionCount, after: retentionCount }]
                      : []),
                    ...(externalBackupDir !== savedConfigSnapshot.externalBackupDir
                      ? [{ field: 'ปลายทางสำรองภายนอก', before: savedConfigSnapshot.externalBackupDir || '—', after: externalBackupDir || '—' }]
                      : []),
                    ...(backupEncryption !== savedConfigSnapshot.backupEncryption
                      ? [{ field: 'เข้ารหัส AES-256-GCM', before: savedConfigSnapshot.backupEncryption ? 'เปิด' : 'ปิด', after: backupEncryption ? 'เปิด' : 'ปิด' }]
                      : []),
                    ...(samMonitorEnabled !== savedConfigSnapshot.samMonitorEnabled
                      ? [{ field: 'SAM-MONITOR', before: savedConfigSnapshot.samMonitorEnabled ? 'เปิด' : 'ปิด', after: samMonitorEnabled ? 'เปิด' : 'ปิด' }]
                      : []),
                    ...(logLevel !== savedConfigSnapshot.logLevel
                      ? [{ field: 'ระดับ Log', before: savedConfigSnapshot.logLevel, after: logLevel }]
                      : []),
                  ]}
                />
              </div>
            )}
          </form>

          {/* REQ-04: System Effective Date Admin Policy Panel */}
          <div className="pt-4 border-t border-[var(--iw-border)] space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h4 className="text-[15px] font-bold text-[var(--iw-text)] flex items-center gap-2">
                  <CalendarCheck2 className="w-4.5 h-4.5 text-[var(--iw-primary)]" />
                  <span>วันเริ่มใช้งานระบบลงเวลาจริง (System Effective Date Policy)</span>
                </h4>
                <p className="text-[12.5px] text-[var(--iw-text-secondary)] mt-0.5">
                  ค่าเริ่มต้น 1 ตุลาคม 2569 (ปีงบประมาณ 2570) · ซ่อนและงดประมวลผลข้อมูลก่อนวันเริ่มใช้โดยไม่ลบข้อมูลต้นฉบับ
                </p>
              </div>
              {effectivePolicyData?.policy && (
                <StatusBadge tone="brand">
                  ปัจจุบัน: {effectivePolicyData.policy.effectiveDateThaiLabel} (ปีงบ{' '}
                  {effectivePolicyData.policy.initialFiscalYearBe})
                </StatusBadge>
              )}
            </div>

            {effectivePolicyData?.impact && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 text-[12px]">
                <div className="p-2.5 rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface-subtle)]">
                  <div className="text-[var(--iw-text-secondary)]">ผลลงเวลาก่อนวันเริ่มใช้ (เก็บไว้)</div>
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
                    วันเริ่มใช้งานระบบจริง (YYYY-MM-DD)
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
                    <span>งดประมวลผลย้อนหลังก่อนวันเริ่มใช้</span>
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
                  <span>{effPreviewing ? 'กำลังประเมินผลกระทบ...' : 'ตรวจสอบผลกระทบก่อนบันทึก'}</span>
                </button>
              </div>

              {effPreviewData && (
                <div className="p-3.5 rounded-lg border border-[var(--iw-primary)]/30 bg-[var(--iw-primary-soft)]/50 text-[12.5px] space-y-1.5">
                  <div className="font-bold text-[var(--iw-primary-deep)]">
                    ผลการประเมินผลกระทบ: วันเริ่มใช้ใหม่ {effPreviewData.proposedEffectiveDateThaiLabel} (ปีงบประมาณเริ่มต้น{' '}
                    {effPreviewData.proposedInitialFiscalYearBe})
                  </div>
                  <div className="text-[var(--iw-text)]">
                    • ผลลงเวลาก่อนวันเริ่มใช้:{' '}
                    <strong>{Number(effPreviewData.impact?.preEffectiveAttendanceCount || 0).toLocaleString('th-TH')}</strong>{' '}
                    รายการ · สแกนดิบก่อนวันเริ่มใช้:{' '}
                    <strong>{Number(effPreviewData.impact?.preEffectiveRawScanCount || 0).toLocaleString('th-TH')}</strong>{' '}
                    รายการ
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
                        field: 'วันเริ่มใช้งานจริง',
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
                        before: effectivePolicyData.policy.excludePreEffectiveProcessing
                          ? 'งดประมวลผล'
                          : 'ประมวลผลปกติ',
                        after: effExcludePreProc ? 'งดประมวลผล' : 'ประมวลผลปกติ',
                      },
                    ]}
                  />
                )}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end pt-2 border-t border-[var(--iw-border)]">
                <div>
                  <label htmlFor="cfg-eff-password" className="ent-label flex items-center gap-1">
                    <ShieldAlert className="w-3.5 h-3.5 text-[var(--iw-warning-fg)]" />
                    <span>ยืนยันรหัสผ่านผู้ดูแลระบบ</span>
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
                    <span>รับทราบผลกระทบ (ไม่ลบข้อมูลเดิม)</span>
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

          <details className="rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface-subtle)] p-3 text-[12px]">
            <summary className="cursor-pointer font-semibold text-[var(--iw-text)] flex items-center justify-between">
              <span>รายละเอียดทางเทคนิคขั้นสูง (สถานะคีย์ความลับและไฟล์คอนฟิก)</span>
              <ChevronDown className="w-4 h-4 text-[var(--iw-text-muted)]" />
            </summary>
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="p-2.5 rounded bg-[var(--iw-surface)] border border-[var(--iw-border)] flex items-center justify-between gap-2">
                <span className="text-[var(--iw-text-secondary)]">รหัสผ่านฐานข้อมูล (.env)</span>
                <span className="font-mono font-semibold flex items-center gap-1">
                  <Lock className="w-3.5 h-3.5" />
                  {central.domains?.database?.passwordConfigured ? 'CONFIGURED (MASKED)' : 'NOT_CONFIGURED'}
                </span>
              </div>
              <div className="p-2.5 rounded bg-[var(--iw-surface)] border border-[var(--iw-border)] flex items-center justify-between gap-2">
                <span className="text-[var(--iw-text-secondary)]">JWT Secret (.env)</span>
                <span className="font-mono font-semibold flex items-center gap-1">
                  <Lock className="w-3.5 h-3.5" />
                  {central.domains?.security?.jwtSecretConfigured ? 'CONFIGURED (MASKED)' : 'EPHEMERAL'}
                </span>
              </div>
              <div className="p-2.5 rounded bg-[var(--iw-surface)] border border-[var(--iw-border)] flex items-center justify-between gap-2">
                <span className="text-[var(--iw-text-secondary)]">GitHub Token</span>
                <span className="font-mono font-semibold">
                  {central.domains?.github?.tokenConfigured
                    ? central.domains.github.tokenMaskedHint
                    : 'NOT_CONFIGURED (PUBLIC)'}
                </span>
              </div>
            </div>
            <div className="mt-2 font-mono text-[11.5px] text-[var(--iw-text-secondary)] break-all">
              Config Path: {central.paths?.centralConfigPath || 'Config/application.config.json'} · แก้ไขค่าความลับผ่าน Configure.ps1 บนเซิร์ฟเวอร์เท่านั้น
            </div>
          </details>

          <StickyActionBar
            open={hasUnsavedCentralConfig}
            message="มีการแก้ไขการตั้งค่าระบบที่ยังไม่ได้บันทึก"
            confirmLabel={savingConfig ? 'กำลังบันทึก...' : 'บันทึกการตั้งค่าระบบ'}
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

      {/* ====================================================================
          GROUP 3: อัปเดตระบบ (Summary + Primary Destination Link to ศูนย์อัปเดตระบบ)
         ==================================================================== */}
      {activeGroup === 'update' && (
        <section className="his-surface p-5 space-y-4" data-testid="console-group-update">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-[16px] font-bold text-[var(--iw-text)]">
                3. ศูนย์อัปเดตระบบ (เวอร์ชัน, ตรวจสอบความพร้อม &amp; ประวัติ)
              </h3>
              <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                ตรวจสอบเวอร์ชันที่ติดตั้ง นโยบายการอัปเดต และความพร้อมของระบบ (ศูนย์จัดการหลักอยู่ที่เมนู &ldquo;ศูนย์อัปเดตระบบ&rdquo;)
              </p>
            </div>
            {onNavigate && (
              <button type="button" onClick={() => onNavigate('deployment')} className="ent-btn-primary">
                <Rocket className="w-4 h-4" />
                <span>ไปที่ศูนย์อัปเดตระบบ</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="p-3.5 rounded-lg bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/30 text-[var(--iw-warning-fg)] text-[12.5px] flex items-start gap-2.5">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold">นโยบายความปลอดภัยการอัปเดต:</span>{' '}
              การอัปเดตผ่านหน้าเว็บอยู่ในสถานะ{' '}
              <strong>{webUpdateEnabled ? 'เปิดตามสิทธิ์ผู้ดูแลระบบ' : 'ปิดชั่วคราว (DEFERRED)'}</strong>{' '}
              และการอัปเดตอัตโนมัติถูกปิดถาวร (<strong>Auto-Update: OFF</strong>)
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[12.5px]">
            <div className="p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-1">
              <div className="text-[var(--iw-text-secondary)]">เวอร์ชันที่ติดตั้งปัจจุบัน</div>
              <div className="font-mono font-bold text-[15px] text-[var(--iw-text)]">
                v{monitor?.application?.version || '2.0.0'}
              </div>
              <div className="text-[11.5px] text-[var(--iw-text-secondary)] font-mono">
                Release: {monitor?.application?.releaseId || 'UNKNOWN'}
              </div>
            </div>

            <div className="p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-1">
              <div className="text-[var(--iw-text-secondary)]">ขั้นตอนตรวจสอบความพร้อมและอัปเดต</div>
              <div className="font-mono font-bold text-[15px] text-[var(--iw-text)]">
                {overview?.canonical21UpdateSteps?.length ?? 21} ขั้นตอนมาตรฐาน
              </div>
              <div className="text-[11.5px] text-[var(--iw-text-secondary)]">
                สถานะ Worker: {workerDisplay.label}
              </div>
            </div>

            <div className="p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-1">
              <div className="text-[var(--iw-text-secondary)]">แพ็กเกจอัปเดตในเครื่อง</div>
              <div className="font-mono font-bold text-[15px] text-[var(--iw-text)]">
                {localPackages?.packages?.length ?? 0} ไฟล์ (.zip)
              </div>
              <div className="text-[11.5px] text-[var(--iw-text-secondary)]">
                ประวัติอัปเดตล่าสุด:{' '}
                {monitor?.lastUpdate?.status ? String(monitor.lastUpdate.status) : 'ยังไม่มีประวัติ'}
              </div>
            </div>
          </div>

          <details className="rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface-subtle)] p-3 text-[12px]">
            <summary className="cursor-pointer font-semibold text-[var(--iw-text)] flex items-center justify-between">
              <span>รายละเอียดทางเทคนิคขั้นสูง (Release Manifest, Trust Anchor &amp; Update Directory)</span>
              <ChevronDown className="w-4 h-4 text-[var(--iw-text-muted)]" />
            </summary>
            <div className="mt-2.5 pt-2.5 border-t border-[var(--iw-border)] space-y-1 font-mono text-[11.5px] text-[var(--iw-text-secondary)] break-all">
              <div>Manifest Status: {monitor?.application?.manifestStatus || 'UNKNOWN'} (Identity Valid: {String(Boolean(monitor?.application?.identityValid))})</div>
              <div>Update Directory: {central?.paths?.updateDir || '—'}</div>
              <div>Local Downloads Path: {localPackages?.downloadsDir || 'Update\\Downloads'}</div>
              <div>Require Detached Trust Anchor: {String(central?.domains?.update?.requireDetachedTrustAnchor ?? true)} · autoUpdate: false</div>
            </div>
          </details>
        </section>
      )}

      {/* ====================================================================
          GROUP 4: สำรองและกู้คืนข้อมูล (Backup Verify + Restore Dry-Run Preview)
         ==================================================================== */}
      {activeGroup === 'backup' && (
        <section className="space-y-4" data-testid="console-group-backup">
          {backups && (
            <div className="his-surface p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-[16px] font-bold text-[var(--iw-text)]">
                    4. ศูนย์สำรองข้อมูลและตรวจสอบความสมบูรณ์ไฟล์สำรอง
                  </h3>
                  <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                    แยกสำรองโปรแกรม ฐานข้อมูล และสำรองแบบเต็มรูปแบบ — ตรวจสอบความถูกต้องได้โดยไม่กระทบระบบใช้งานจริง
                  </p>
                </div>
                <div className="flex flex-wrap gap-2 font-mono text-[12px]">
                  <StatusBadge tone="neutral">โปรแกรม: {backups.counts?.application ?? 0}</StatusBadge>
                  <StatusBadge tone="neutral">ฐานข้อมูล: {backups.counts?.database ?? 0}</StatusBadge>
                  <StatusBadge tone="neutral">เต็มชุด: {backups.counts?.full ?? 0}</StatusBadge>
                  <StatusBadge tone={dbBackupDisplay.tone}>{dbBackupDisplay.label}</StatusBadge>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-end">
                <div className="flex-1">
                  <label htmlFor="backup-verify-select" className="ent-label">
                    เลือกไฟล์สำรองข้อมูลเพื่อตรวจสอบความสมบูรณ์ (อ่านอย่างเดียว)
                  </label>
                  <select
                    id="backup-verify-select"
                    value={selectedArchivePath}
                    onChange={(e) => setSelectedArchivePath(e.target.value)}
                    className="ent-input w-full font-mono text-[12.5px]"
                  >
                    {backups.items?.length === 0 && (
                      <option value="">ยังไม่พบไฟล์สำรองในโฟลเดอร์สำรองข้อมูล</option>
                    )}
                    {backups.items?.map((item: any) => (
                      <option key={item.relativePath} value={item.relativePath}>
                        {item.relativePath} ({(Number(item.sizeBytes || 0) / 1024).toFixed(1)} KB)
                        {item.encrypted ? ' [AES-256-GCM]' : ''}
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
                  <span>ตรวจสอบความสมบูรณ์ (.sha256 + GCM)</span>
                </button>
              </div>

              {verifyResult && (
                <div
                  className={`p-4 rounded-lg border text-[12.5px] space-y-1 ${
                    verifyResult.verified
                      ? 'bg-[var(--iw-success-soft)] border-[var(--iw-success)]/30 text-[var(--iw-success-fg)]'
                      : 'bg-[var(--iw-danger-soft)] border-[var(--iw-danger)]/30 text-[var(--iw-danger-fg)]'
                  }`}
                >
                  <div className="font-bold">
                    ผลการตรวจไฟล์สำรอง:{' '}
                    {verifyResult.verified ? 'ผ่านการตรวจสอบ (Integrity & ZIP ถูกต้อง)' : 'ไม่ผ่านการตรวจสอบ (FAILED)'}
                  </div>
                  <div className="font-mono text-[11.5px] break-all">SHA-256: {verifyResult.sha256}</div>
                  <div>
                    เข้ารหัส: {verifyResult.encrypted ? 'ใช่ (AES-256-GCM)' : 'ไม่เข้ารหัส'} · จำนวนรายการใน ZIP:{' '}
                    {verifyResult.zipEntryCount ?? 'ไม่ระบุ'} · กระทบระบบจริง: ไม่กระทบ
                  </div>
                </div>
              )}

              <details className="rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface-subtle)] p-3 text-[12px]">
                <summary className="cursor-pointer font-semibold text-[var(--iw-text)] flex items-center justify-between">
                  <span>รายละเอียดทางเทคนิคขั้นสูง (โฟลเดอร์สำรองและคำสั่ง PowerShell)</span>
                  <ChevronDown className="w-4 h-4 text-[var(--iw-text-muted)]" />
                </summary>
                <div className="mt-2.5 pt-2.5 border-t border-[var(--iw-border)] space-y-1.5 font-mono text-[11.5px]">
                  <div className="text-[var(--iw-text-secondary)] break-all">
                    Backup Directory: {backups.backupsRoot} · Encryption:{' '}
                    {backups.encryptionEnabled ? 'AES-256-GCM' : 'Plain ZIP'}
                  </div>
                  <code className="block text-[var(--iw-primary-deep)] bg-[var(--iw-surface)] p-2 rounded border border-[var(--iw-border)]">
                    .\Backup.ps1 -Type Full -Encrypt
                  </code>
                </div>
              </details>
            </div>
          )}

          {/* Restore Dry-Run Preview (Zero Auto-Restore) */}
          <div className="his-surface p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-[15px] font-bold text-[var(--iw-text)] flex items-center gap-2">
                  <RotateCcw className="w-4 h-4 text-[var(--iw-primary)]" />
                  <span>ศูนย์กู้คืนข้อมูล — จำลองแผนกู้คืนก่อนดำเนินการจริง (Dry-Run Preview)</span>
                </h4>
                <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                  ระบบเว็บใช้สำหรับจำลองแผนการกู้คืนและตรวจสอบไฟล์เท่านั้น การกู้คืนจริงต้องรันผ่านคำสั่งผู้ดูแลระบบบนเครื่องเซิร์ฟเวอร์
                </p>
              </div>
              <StatusBadge tone="warning">ปิดการกู้คืนอัตโนมัติ (Auto-Restore Disabled)</StatusBadge>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
              <div className="md:col-span-2">
                <label htmlFor="restore-preview-archive" className="ent-label">
                  ไฟล์สำรองที่จะทดสอบจำลองแผนกู้คืน
                </label>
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
                <label htmlFor="restore-preview-mode" className="ent-label">
                  รูปแบบการกู้คืน
                </label>
                <select
                  id="restore-preview-mode"
                  value={restoreMode}
                  onChange={(e) => setRestoreMode(e.target.value as any)}
                  className="ent-input w-full"
                >
                  <option value="RestoreFull">กู้คืนเต็มรูปแบบ (RestoreFull)</option>
                  <option value="RestoreApplication">กู้คืนเฉพาะโปรแกรม (RestoreApplication)</option>
                  <option value="RestoreConfig">กู้คืนเฉพาะไฟล์ตั้งค่า (RestoreConfig)</option>
                  <option value="RestoreDatabase">กู้คืนเฉพาะฐานข้อมูล (RestoreDatabase)</option>
                  <option value="Rollback">ย้อนกลับเวอร์ชันก่อนหน้า (Rollback)</option>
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
              <span>สร้างแผนจำลองการกู้คืน (Dry-Run Preview)</span>
            </button>

            {previewResult && (
              <div className="p-4 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-2 text-[12.5px]">
                <div className="font-bold text-[var(--iw-text)]">{previewResult.impactSummaryThai}</div>
                <ol className="list-decimal pl-5 space-y-1 text-[var(--iw-text-secondary)]">
                  {previewResult.plannedSteps?.map((s: string, idx: number) => (
                    <li key={idx}>{s}</li>
                  ))}
                </ol>
                <code className="block font-mono text-[12px] p-2.5 rounded bg-[var(--iw-surface)] border border-[var(--iw-border)] text-[var(--iw-primary-deep)] break-all">
                  {previewResult.manualCliCommand}
                </code>
              </div>
            )}
          </div>
        </section>
      )}

      {/* ====================================================================
          GROUP 5: ระบบอัตโนมัติ (Summary Card + Shortcut to Primary Destination)
         ==================================================================== */}
      {activeGroup === 'automation' && (
        <section className="his-surface p-5 space-y-4" data-testid="console-group-automation">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-[16px] font-bold text-[var(--iw-text)]">
                5. ระบบอัตโนมัติ (ศูนย์ควบคุมการทำงานอัตโนมัติ)
              </h3>
              <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                สรุปสถานะกฎและงานอัตโนมัติปัจจุบัน — การสั่งงาน แก้ไขกฎ และตรวจสอบ Pipeline ดำเนินการที่หน้าหลัก &ldquo;ศูนย์ควบคุมระบบอัตโนมัติ&rdquo;
              </p>
            </div>
            {onNavigate && (
              <button type="button" onClick={() => onNavigate('automation')} className="ent-btn-primary">
                <Cpu className="w-4 h-4" />
                <span>เปิดศูนย์ควบคุมระบบอัตโนมัติ</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-[12.5px]">
            <div className="p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-1">
              <div className="text-[var(--iw-text-secondary)]">สถานะจัดเก็บสถานะงาน</div>
              <StatusBadge
                tone={
                  monitor?.automation
                    ? monitor.automation.persistenceHealthy
                      ? 'success'
                      : 'danger'
                    : 'neutral'
                }
                compact
                label={
                  monitor?.automation
                    ? monitor.automation.persistenceHealthy
                      ? 'ปกติ (HEALTHY)'
                      : 'ระงับอัตโนมัติ (FAIL-CLOSED)'
                    : 'ไม่ทราบสถานะ (UNKNOWN)'
                }
              />
            </div>
            <div className="p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)]">
              <div className="text-[var(--iw-text-secondary)]">กฎที่เปิดใช้งาน</div>
              <div className="font-mono font-bold text-[16px] text-[var(--iw-text)] mt-0.5">
                {monitor?.automation?.enabledRulesCount ?? 0} กฎ
              </div>
            </div>
            <div className="p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)]">
              <div className="text-[var(--iw-text-secondary)]">งานที่กำลังทำงาน</div>
              <div className="font-mono font-bold text-[16px] text-[var(--iw-primary-deep)] mt-0.5">
                {monitor?.automation?.runningCount ?? 0} งาน
              </div>
            </div>
            <div className="p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)]">
              <div className="text-[var(--iw-text-secondary)]">งานที่ล้มเหลว</div>
              <div className="font-mono font-bold text-[16px] text-[var(--iw-danger-fg)] mt-0.5">
                {monitor?.automation?.failedCount ?? 0} งาน
              </div>
            </div>
          </div>
        </section>
      )}

      {/* ====================================================================
          GROUP 6: ข้อมูลและบันทึกระบบ (System Info + System Logs vs Audit Logs + Migration Dry-Run)
         ==================================================================== */}
      {activeGroup === 'infoLogs' && (
        <section className="space-y-4" data-testid="console-group-infoLogs">
          {/* 6.1 System Logs vs Audit Logs (clearly separated by function/role) */}
          {central && (
            <div className="his-surface p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-[16px] font-bold text-[var(--iw-text)]">
                    6. ข้อมูลระบบ บันทึกระบบ และบันทึกการตรวจสอบ (Audit Logs)
                  </h3>
                  <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                    แยกหน้าที่ชัดเจนระหว่างบันทึกการทำงานของระบบ (System Logs) และบันทึกการใช้งาน/การเปลี่ยนแปลงข้อมูล (Audit Logs)
                  </p>
                </div>
                {onNavigate && (
                  <button type="button" onClick={() => onNavigate('systemLogs')} className="ent-btn-primary">
                    <FileText className="w-4 h-4" />
                    <span>เปิดหน้าบันทึก Audit Logs</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[12.5px]">
                <div className="p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-1.5">
                  <div className="font-bold text-[var(--iw-text)]">บันทึกระบบ (System Logs · ฝั่งเซิร์ฟเวอร์)</div>
                  <div>
                    ระดับการบันทึก:{' '}
                    <span className="font-mono font-semibold">{central.domains?.logging?.level}</span> · เก็บย้อนหลัง{' '}
                    <span className="font-mono font-semibold">{central.domains?.logging?.retentionDays} วัน</span>
                  </div>
                  <div className="text-[11.5px] text-[var(--iw-text-secondary)]">
                    ซ่อนข้อมูลความลับอัตโนมัติ (Secret Redaction: เปิดใช้งาน)
                  </div>
                </div>

                <div className="p-3.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-1.5">
                  <div className="font-bold text-[var(--iw-text)]">บันทึกการตรวจสอบ (Audit Logs · ระดับผู้ใช้งาน)</div>
                  <div className="text-[var(--iw-text-secondary)]">
                    บันทึกการเข้าสู่ระบบ การปรับแก้เวร การรับรอง HR และการเปลี่ยนแปลงนโยบายพร้อมผู้ดำเนินการและเวลา
                  </div>
                  {onNavigate && (
                    <button
                      type="button"
                      onClick={() => onNavigate('systemLogs')}
                      className="text-[12px] font-semibold text-[var(--iw-primary-deep)] hover:underline cursor-pointer inline-flex items-center gap-1"
                    >
                      <span>ตรวจสอบรายการ Audit Logs ทั้งหมด</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <details className="rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface-subtle)] p-3 text-[12px]">
                <summary className="cursor-pointer font-semibold text-[var(--iw-text)] flex items-center justify-between">
                  <span>ข้อมูลระบบและโครงสร้างโฟลเดอร์จริง (Runtime Information &amp; Application Paths)</span>
                  <ChevronDown className="w-4 h-4 text-[var(--iw-text-muted)]" />
                </summary>
                <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-2 font-mono text-[11.5px]">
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
                    <div
                      key={label}
                      className="p-2 rounded bg-[var(--iw-surface)] border border-[var(--iw-border)] flex justify-between gap-2"
                    >
                      <span className="text-[var(--iw-text-secondary)] shrink-0">{label}</span>
                      <span className="text-[var(--iw-text)] truncate" title={String(val || '')}>
                        {val || '—'}
                      </span>
                    </div>
                  ))}
                </div>
              </details>
            </div>
          )}

          {/* 6.2 Server Migration Planner (Strictly Dry-Run Only) */}
          {migrationPlan && (
            <div className="his-surface p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-[15px] font-bold text-[var(--iw-text)] flex items-center gap-2">
                    <FolderSync className="w-4 h-4 text-[var(--iw-primary)]" />
                    <span>วางแผนย้ายเซิร์ฟเวอร์แบบรวมศูนย์โฟลเดอร์ (Server Migration Planner)</span>
                  </h4>
                  <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                    จำลองแผนเท่านั้น ไม่ลบข้อมูลเดิม และห้ามรันบริการเดิมพร้อมบริการใหม่บนฐานข้อมูลเดียวกัน
                  </p>
                </div>
                <StatusBadge tone="brand">จำลองแผนเท่านั้น (Dry-Run Only)</StatusBadge>
              </div>

              <form
                onSubmit={handleGenerateMigrationPlan}
                className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-end"
              >
                <div className="flex-1">
                  <label htmlFor="mig-target-root" className="ent-label">
                    โฟลเดอร์หลักปลายทาง (รองรับทุก Drive และชื่อโฟลเดอร์ที่มีช่องว่าง)
                  </label>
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
                  <span>จำลองแผนย้ายเซิร์ฟเวอร์</span>
                </button>
              </form>

              <details className="rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface-subtle)] p-3 text-[12px]">
                <summary className="cursor-pointer font-semibold text-[var(--iw-text)] flex items-center justify-between">
                  <span>ผลสำรวจโครงสร้างเดิมและคำสั่ง PowerShell สำหรับผู้ดูแลระบบ</span>
                  <ChevronDown className="w-4 h-4 text-[var(--iw-text-muted)]" />
                </summary>
                <div className="mt-3 space-y-3">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {migrationPlan.discovery?.items?.map((item: any) => (
                      <div
                        key={item.key}
                        className="p-3 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)] space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2 font-bold">
                          <span className="font-mono break-all">{item.legacyPath}</span>
                          <StatusBadge tone={item.exists ? 'warning' : 'neutral'} compact>
                            {item.exists ? 'พบในเครื่อง' : 'ไม่พบ'}
                          </StatusBadge>
                        </div>
                        <div className="text-[var(--iw-text-secondary)]">
                          ปลายทาง: <span className="font-mono">{item.recommendedTargetSubpath}</span>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="p-3 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)] space-y-1.5">
                    <div className="font-bold text-[var(--iw-text)]">
                      คำสั่ง PowerShell Migration (ผู้ดูแลระบบรันบน Server):
                    </div>
                    <code className="block font-mono text-[var(--iw-primary-deep)] break-all">
                      {migrationPlan.cliCommands?.dryRunPlan}
                    </code>
                    <code className="block font-mono text-[var(--iw-text)] break-all">
                      {migrationPlan.cliCommands?.executeLegacyToUnified}
                    </code>
                  </div>
                </div>
              </details>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
