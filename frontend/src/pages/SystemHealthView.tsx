/**
 * ============================================================================
 * หน้า: ศูนย์ตรวจสอบสุขภาพระบบและสำรองข้อมูล — Master Hotfix #02 Phase 3.11
 * ไฟล์: frontend/src/pages/SystemHealthView.tsx
 * ============================================================================
 * - Interactive 2D SystemTopology graph (Frontend -> Backend -> DB / Scanner / Automation / Backup / HOSOffice / Updater / Disk)
 * - คลิกที่โหนดใดก็ได้เพื่อเปิด DetailDrawer แสดงรายละเอียดและ Metrics จริง
 * - แยกสถานะชัดเจน: Healthy / Warning / Critical / Unknown / Disabled / Stale
 * - คงโหมดอ่านอย่างเดียว (Read-Only Diagnostics) และห้าม Auto-Restore ผ่านหน้าเว็บ
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Database,
  Radio,
  Layers,
  Server,
  Rocket,
  HardDrive,
  Archive,
  RefreshCw,
  ShieldAlert,
  Cpu,
  ArrowRight,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  Monitor,
} from 'lucide-react';
import { apiRequest, ApiClientError, type UserRole } from '../services/api.ts';
import { ErrorBanner } from '../components/StatusText.tsx';
import {
  PageHeader,
  AnimatedMetricCard,
  InteractiveTopology,
  LiveStatusIndicator,
  normalizeTopologyHealthState,
  MotionDrawer,
  StatusBadge,
  SkeletonLoader,
  type TopologyNodeData,
} from '../components/common/SharedComponents.tsx';
import { PageHelpAction } from '../components/common/ContextualHelp.tsx';
import type { NavViewKey } from '../components/layout/Sidebar.tsx';
import { formatThaiDateTime } from '../utils/thaiFormat.ts';
import { SystemManagementConsole } from '../components/management/SystemManagementConsole.tsx';

function getHealthBadgeProps(status: string): {
  tone: 'success' | 'warning' | 'danger' | 'neutral';
  label: string;
} {
  const s = String(status || '').toUpperCase();
  if (s === 'HEALTHY') return { tone: 'success', label: 'ปกติ (HEALTHY)' };
  if (s === 'WARNING') return { tone: 'warning', label: 'ต้องตรวจสอบ (WARNING)' };
  if (s === 'CRITICAL') return { tone: 'danger', label: 'วิกฤต (CRITICAL)' };
  if (s === 'STALE') return { tone: 'warning', label: 'ข้อมูลเก่า (STALE)' };
  if (s === 'DISABLED') return { tone: 'neutral', label: 'ปิดใช้งาน (DISABLED)' };
  if (s === 'NOT_CONFIGURED') return { tone: 'neutral', label: 'ยังไม่ได้ตั้งค่า' };
  return { tone: 'neutral', label: 'ไม่ทราบสถานะ (UNKNOWN)' };
}

function getComponentIcon(key: string) {
  switch (key) {
    case 'frontend':
      return Monitor;
    case 'backend':
      return Activity;
    case 'database':
      return Database;
    case 'scanner':
      return Radio;
    case 'processingBacklog':
      return Layers;
    case 'hosoffice':
      return Server;
    case 'githubUpdater':
      return Rocket;
    case 'diskSpace':
      return HardDrive;
    case 'backup':
      return Archive;
    case 'automationEngine':
      return Cpu;
    default:
      return Activity;
  }
}

export function SystemHealthView({
  userRole,
  onNavigate,
  initialSection,
  embedded = false,
}: {
  userRole?: UserRole;
  onNavigate?: (view: NavViewKey) => void;
  initialSection?: 'topology' | 'console' | 'configuration';
  embedded?: boolean;
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [health, setHealth] = useState<any>(null);
  const [backupStatus, setBackupStatus] = useState<any>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'topology' | 'console'>(
    initialSection === 'console' || initialSection === 'configuration' ? 'console' : 'topology'
  );

  useEffect(() => {
    if (initialSection === 'console' || initialSection === 'configuration') {
      setViewMode('console');
    } else if (initialSection === 'topology') {
      setViewMode('topology');
    }
  }, [initialSection]);

  const loadHealth = useCallback(async () => {
    if (userRole !== 'ADMIN') {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [healthRes, backupRes] = await Promise.all([
        apiRequest('/system/health-center'),
        apiRequest('/backup-recovery/status').catch(() => null),
      ]);
      setHealth(healthRes);
      setBackupStatus(backupRes);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถโหลดข้อมูลสุขภาพระบบได้' });
      }
    } finally {
      setLoading(false);
    }
  }, [userRole]);

  useEffect(() => {
    loadHealth();
  }, [loadHealth]);

  const [componentStatusFilter, setComponentStatusFilter] = useState<
    'ALL' | 'HEALTHY' | 'WARNING' | 'CRITICAL' | 'OTHER'
  >('ALL');

  const components: any[] = useMemo(() => health?.components || [], [health?.components]);
  const filteredComponents: any[] = useMemo(() => {
    if (componentStatusFilter === 'ALL') return components;
    if (componentStatusFilter === 'OTHER') {
      return components.filter(
        (c) => c.status === 'UNKNOWN' || c.status === 'NOT_CONFIGURED' || c.status === 'NOT_AVAILABLE'
      );
    }
    return components.filter((c) => c.status === componentStatusFilter);
  }, [components, componentStatusFilter]);

  // Build interactive 2D SystemTopology nodes strictly from real backend health checks
  const topologyNodes: TopologyNodeData[] = useMemo(() => {
    const byKey = new Map<string, any>();
    for (const c of components) {
      byKey.set(String(c.key), c);
    }

    const frontendNode: TopologyNodeData = {
      id: 'frontend',
      label: 'Frontend Workspace',
      sublabel: 'React · Intelligent Workspace UI',
      tier: 'client',
      state: error ? 'WARNING' : 'HEALTHY',
      detail: 'เบราว์เซอร์ทำงานและเชื่อมต่อหน้าแดชบอร์ดปัจจุบันได้ปกติ',
      checkedAt: health?.checkedAt ? formatThaiDateTime(health.checkedAt) : undefined,
      icon: <Monitor className="w-4 h-4" />,
    };

    const backendComp = byKey.get('backend');
    const backendNode: TopologyNodeData = {
      id: 'backend',
      label: backendComp?.labelThai || 'Backend API Server',
      sublabel: 'Node.js / Express Runtime',
      tier: 'core',
      state: normalizeTopologyHealthState(backendComp?.status),
      detail: backendComp?.detailThai || 'ไม่พบข้อมูลสถานะ Backend',
      metrics: backendComp?.metrics,
      checkedAt: health?.checkedAt ? formatThaiDateTime(health.checkedAt) : undefined,
      icon: <Activity className="w-4 h-4" />,
    };

    const infraOrder = [
      { key: 'database', fallback: 'MySQL Database' },
      { key: 'scanner', fallback: 'Scanner Integration' },
      { key: 'automationEngine', fallback: 'Automation Worker' },
      { key: 'backup', fallback: 'Backup Subsystem' },
      { key: 'hosoffice', fallback: 'HOSOffice Connector' },
      { key: 'processingBacklog', fallback: 'Attendance Queue' },
      { key: 'githubUpdater', fallback: 'Update Center' },
      { key: 'diskSpace', fallback: 'Server Storage' },
    ];

    const infraNodes: TopologyNodeData[] = infraOrder
      .filter((item) => byKey.has(item.key))
      .map((item) => {
        const comp = byKey.get(item.key);
        const Icon = getComponentIcon(item.key);
        return {
          id: item.key,
          label: comp.labelThai || item.fallback,
          sublabel: item.key,
          tier: 'infra' as const,
          state: normalizeTopologyHealthState(comp.status),
          detail: comp.detailThai,
          metrics: comp.metrics,
          checkedAt: health?.checkedAt ? formatThaiDateTime(health.checkedAt) : undefined,
          icon: <Icon className="w-4 h-4" />,
        };
      });

    return [frontendNode, backendNode, ...infraNodes];
  }, [components, error, health?.checkedAt]);

  const selectedNode = useMemo(
    () => topologyNodes.find((n) => n.id === selectedNodeId) || null,
    [topologyNodes, selectedNodeId]
  );

  if (userRole !== 'ADMIN') {
    return (
      <div className="his-surface p-8 text-center space-y-2">
        <ShieldAlert className="w-8 h-8 text-[var(--iw-danger-fg)] mx-auto" />
        <div className="text-[16px] font-bold text-[var(--iw-text)]">
          หน้านี้สงวนสิทธิ์เฉพาะผู้ดูแลระบบ (ADMIN) เท่านั้น
        </div>
        <p className="text-[13.5px] text-[var(--iw-text-secondary)]">
          บัญชีของท่านไม่มีสิทธิ์เข้าถึงศูนย์ตรวจสอบสุขภาพเซิร์ฟเวอร์และฐานข้อมูล
        </p>
      </div>
    );
  }

  const overallBadge = getHealthBadgeProps(health?.overallStatus || 'UNKNOWN');
  const summary = health?.summary;
  const isHealthStale = useMemo(() => {
    if (!health?.checkedAt) return false;
    const ms = new Date(health.checkedAt).getTime();
    return Number.isFinite(ms) && Date.now() - ms > 5 * 60 * 1000;
  }, [health?.checkedAt]);

  return (
    <div className="space-y-6" data-testid="system-health-workspace">
      {!embedded ? (
        <PageHeader
          category="บริหารจัดการระบบ · System Health"
          title="ศูนย์ตรวจสอบสุขภาพระบบและสำรองข้อมูล"
          subtitle="แผนผัง 2D System Topology แสดงสถานะองค์ประกอบหลักทั้งหมดแบบอ่านอย่างเดียว พร้อมศูนย์สำรองและกู้คืนข้อมูล (ไม่มี Auto-Restore)"
          actions={
            <>
              <PageHelpAction
                guideKey="systemHealth"
                userRole={userRole}
                onNavigate={onNavigate}
              />
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('automation')}
                  className="ent-btn-secondary"
                >
                  <Cpu className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                  <span>ศูนย์ระบบอัตโนมัติ</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setViewMode((v) => (v === 'topology' ? 'console' : 'topology'))}
                data-testid="toggle-sam-dev-console"
                className="ent-btn-secondary"
              >
                <Server className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                <span>
                  {viewMode === 'topology'
                    ? 'คอนโซลจัดการระบบกลาง (6 กลุ่มงาน)'
                    : 'ศูนย์สุขภาพระบบ & Topology'}
                </span>
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={loadHealth}
                className="ent-btn-primary"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                <span>ตรวจสอบสุขภาพระบบอีกครั้ง</span>
              </button>
            </>
          }
        />
      ) : (
        <div className="his-surface px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[15.5px] font-bold text-[var(--iw-text)]">
              สุขภาพระบบ 2D Topology &amp; คอนโซลจัดการกลาง
            </h2>
            <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
              แสดงสถานะองค์ประกอบหลักทั้งหมดแบบอ่านอย่างเดียว พร้อมตรวจความพร้อมระบบอัตโนมัติ
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <PageHelpAction
              guideKey="systemHealth"
              userRole={userRole}
              onNavigate={onNavigate}
            />
            <button
              type="button"
              onClick={() => setViewMode((v) => (v === 'topology' ? 'console' : 'topology'))}
              data-testid="toggle-sam-dev-console"
              className="ent-btn-secondary h-9 px-3 text-[13px]"
            >
              <Server className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>
                {viewMode === 'topology'
                  ? 'คอนโซลจัดการระบบกลาง (6 กลุ่มงาน)'
                  : 'ศูนย์สุขภาพระบบ & Topology'}
              </span>
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={loadHealth}
              className="ent-btn-primary h-9 px-3.5 text-[13px]"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              <span>ตรวจสอบสุขภาพอีกครั้ง</span>
            </button>
          </div>
        </div>
      )}

      {viewMode === 'console' ? (
        <SystemManagementConsole
          onNavigate={onNavigate}
          onSwitchToTopology={() => setViewMode('topology')}
          initialSection={initialSection === 'configuration' ? 'configuration' : undefined}
        />
      ) : (
        <>

      <ErrorBanner error={error} onRetry={loadHealth} />

      {health && (
        <section className="iw-glow-card p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="text-[12px] text-[var(--iw-text-secondary)]">
              สถานะรวมของระบบ (Overall System Health)
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <StatusBadge tone={overallBadge.tone} label={overallBadge.label} />
              <LiveStatusIndicator
                state={
                  isHealthStale
                    ? 'stale'
                    : health.overallStatus === 'CRITICAL'
                      ? 'error'
                      : health.overallStatus === 'WARNING'
                        ? 'paused'
                        : 'live'
                }
                label={
                  isHealthStale
                    ? 'ข้อมูลเก่า (STALE)'
                    : health.overallStatus === 'CRITICAL'
                      ? 'พบจุดวิกฤต'
                      : 'ตรวจวัดเรียลไทม์'
                }
                detail={`ตรวจล่าสุด ${formatThaiDateTime(health.checkedAt)}`}
                testId="system-health-live-indicator"
              />
            </div>
          </div>
          <span className="text-[12px] font-semibold text-[var(--iw-primary-deep)] bg-[var(--iw-primary-soft)] px-3 py-1.5 rounded-lg border border-[var(--iw-primary)]/20">
            โหมดอ่านอย่างเดียว (Read-Only Diagnostics)
          </span>
        </section>
      )}

      {summary && (
        <section
          aria-label="สรุปจำนวนสถานะสุขภาพระบบ"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 2xl:grid-cols-5 gap-4"
        >
          <AnimatedMetricCard
            label="รายการตรวจทั้งหมด"
            numericValue={Number(summary.totalChecks ?? 0)}
            unit="องค์ประกอบ"
            tone="brand"
            icon={<Activity className="w-4.5 h-4.5" />}
            active={componentStatusFilter === 'ALL'}
            onClick={() => setComponentStatusFilter('ALL')}
          />
          <AnimatedMetricCard
            label="สถานะปกติ (Healthy)"
            numericValue={Number(summary.healthyCount ?? 0)}
            unit="รายการ"
            tone="success"
            icon={<CheckCircle2 className="w-4.5 h-4.5" />}
            active={componentStatusFilter === 'HEALTHY'}
            onClick={() =>
              setComponentStatusFilter((prev) => (prev === 'HEALTHY' ? 'ALL' : 'HEALTHY'))
            }
          />
          <AnimatedMetricCard
            label="ต้องตรวจสอบ (Warning)"
            numericValue={Number(summary.warningCount ?? 0)}
            unit="รายการ"
            tone={summary.warningCount > 0 ? 'warning' : 'success'}
            icon={<AlertTriangle className="w-4.5 h-4.5" />}
            active={componentStatusFilter === 'WARNING'}
            onClick={() =>
              setComponentStatusFilter((prev) => (prev === 'WARNING' ? 'ALL' : 'WARNING'))
            }
          />
          <AnimatedMetricCard
            label="วิกฤต (Critical)"
            numericValue={Number(summary.criticalCount ?? 0)}
            unit="รายการ"
            tone={summary.criticalCount > 0 ? 'danger' : 'success'}
            icon={<ShieldAlert className="w-4.5 h-4.5" />}
            active={componentStatusFilter === 'CRITICAL'}
            onClick={() =>
              setComponentStatusFilter((prev) => (prev === 'CRITICAL' ? 'ALL' : 'CRITICAL'))
            }
          />
          <AnimatedMetricCard
            label="ไม่ทราบ / ยังไม่ตั้งค่า"
            numericValue={Number(summary.unknownCount ?? 0) + Number(summary.notConfiguredCount ?? 0)}
            unit="รายการ"
            tone="default"
            icon={<Server className="w-4.5 h-4.5" />}
            active={componentStatusFilter === 'OTHER'}
            onClick={() =>
              setComponentStatusFilter((prev) => (prev === 'OTHER' ? 'ALL' : 'OTHER'))
            }
          />
        </section>
      )}

      {/* Interactive 2D System Topology Graph (Smart Motion Engine) */}
      {loading ? (
        <SkeletonLoader variant="card" count={2} />
      ) : (
        <>
          <InteractiveTopology
            nodes={topologyNodes}
            selectedNodeId={selectedNodeId}
            onSelectNode={(node) => setSelectedNodeId(node.id || node.key || null)}
            testId="system-health-topology"
          />

          {componentStatusFilter !== 'ALL' && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-lg bg-[var(--iw-primary-soft)] border border-[var(--iw-primary)]/30 text-[12.5px] text-[var(--iw-primary-deep)]">
              <span>
                กำลังกรององค์ประกอบระบบ:{' '}
                <strong>
                  {componentStatusFilter === 'HEALTHY'
                    ? 'สถานะปกติ'
                    : componentStatusFilter === 'WARNING'
                      ? 'ต้องตรวจสอบ'
                      : componentStatusFilter === 'CRITICAL'
                        ? 'วิกฤต'
                        : 'ไม่ทราบ / ยังไม่ตั้งค่า'}
                </strong>{' '}
                (พบ {filteredComponents.length} จาก {components.length} รายการ)
              </span>
              <button
                type="button"
                onClick={() => setComponentStatusFilter('ALL')}
                className="font-semibold underline hover:opacity-80 cursor-pointer"
              >
                แสดงทั้งหมด
              </button>
            </div>
          )}

          {/* Detailed Component Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filteredComponents.map((comp) => {
              const Icon = getComponentIcon(comp.key);
              const badge = getHealthBadgeProps(comp.status);
              const metricEntries = Object.entries(comp.metrics || {}).filter(
                ([, v]) => v !== null && v !== undefined && typeof v !== 'object'
              );

              return (
                <section
                  key={comp.key}
                  className="his-surface iw-card-hover p-5 space-y-3 flex flex-col justify-between"
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-lg bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] flex items-center justify-center shrink-0">
                          <Icon className="w-4.5 h-4.5" aria-hidden="true" />
                        </div>
                        <h2 className="text-[15px] font-bold text-[var(--iw-text)] leading-snug">
                          {comp.labelThai}
                        </h2>
                      </div>
                      <StatusBadge tone={badge.tone} label={badge.label} compact />
                    </div>

                    <p className="text-[13px] text-[var(--iw-text-secondary)] leading-relaxed">
                      {comp.detailThai}
                    </p>

                    {metricEntries.length > 0 && (
                      <div className="pt-2.5 border-t border-[var(--iw-border)] grid grid-cols-2 gap-x-4 gap-y-1.5 text-[12px]">
                        {metricEntries.slice(0, 6).map(([k, v]) => (
                          <div key={k} className="flex items-center justify-between gap-2 min-w-0">
                            <span className="text-[var(--iw-text-secondary)] truncate font-mono">
                              {k}
                            </span>
                            <span className="font-mono font-semibold text-[var(--iw-text)] tabular-nums truncate">
                              {String(v)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="pt-2.5 border-t border-[var(--iw-border)] flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedNodeId(comp.key)}
                      className="text-[12px] font-semibold text-[var(--iw-primary)] hover:underline cursor-pointer"
                    >
                      ดูรายละเอียดโหนด
                    </button>
                    {comp.key === 'automationEngine' && onNavigate && (
                      <button
                        type="button"
                        onClick={() => onNavigate('automation')}
                        className="text-[12px] font-semibold text-[var(--iw-primary-deep)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <span>เปิด Automation</span>
                        <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        </>
      )}

      {/* Backup & Recovery Center (Read-Only, Strictly Separating App Snapshots vs DB Backups) */}
      {backupStatus && (
        <section
          aria-label="ศูนย์สำรองและกู้คืนข้อมูล"
          className="his-surface overflow-hidden"
        >
          <div className="px-5 py-4 bg-[var(--iw-surface-subtle)] border-b border-[var(--iw-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] flex items-center justify-center shrink-0 mt-0.5">
                <Archive className="w-4.5 h-4.5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-[16px] font-bold text-[var(--iw-text)]">
                  ศูนย์สำรองและกู้คืนข้อมูล (Backup & Recovery Center)
                </h2>
                <p className="text-[12.5px] text-[var(--iw-text-secondary)] mt-0.5">
                  แยกสถานะ Application Snapshots ออกจาก Database Backups อย่างชัดเจน — ไม่อนุญาตให้ Auto-Restore ผ่านหน้าเว็บ
                </p>
              </div>
            </div>
            <StatusBadge
              tone="brand"
              compact
              label="Auto-Restore: ปิด (Manual CLI Only)"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[var(--iw-border)]">
            {/* 1. Application Snapshots */}
            <div className="p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                  <h3 className="text-[14.5px] font-bold text-[var(--iw-text)]">
                    1. Application Snapshots & Last Known Good
                  </h3>
                </div>
                <StatusBadge
                  tone={backupStatus.applicationSnapshots?.rollbackReady ? 'success' : 'warning'}
                  compact
                  label={
                    backupStatus.applicationSnapshots?.rollbackReady
                      ? 'พร้อม Rollback'
                      : 'ยังไม่พบ Snapshot ที่ยืนยัน'
                  }
                />
              </div>

              <dl className="divide-y divide-[var(--iw-border)] text-[12.5px]">
                <div className="py-2 flex justify-between gap-3">
                  <dt className="text-[var(--iw-text-secondary)]">โฟลเดอร์ Snapshot</dt>
                  <dd className="font-mono text-[var(--iw-text)] truncate max-w-[260px]">
                    {backupStatus.applicationSnapshots?.snapshotRoot || 'ไม่ได้กำหนด'}
                  </dd>
                </div>
                <div className="py-2 flex justify-between gap-3">
                  <dt className="text-[var(--iw-text-secondary)]">จำนวน Snapshot / ผ่านตรวจ Integrity</dt>
                  <dd className="font-mono font-semibold text-[var(--iw-text)] tabular-nums">
                    {backupStatus.applicationSnapshots?.verifiedRollbackEligibleCount ?? 0} /{' '}
                    {backupStatus.applicationSnapshots?.totalCount ?? 0} ชุด
                  </dd>
                </div>
                <div className="py-2 flex justify-between gap-3">
                  <dt className="text-[var(--iw-text-secondary)]">Last Known Good Snapshot</dt>
                  <dd className="font-mono text-[var(--iw-text-secondary)] tabular-nums truncate max-w-[240px]">
                    {backupStatus.applicationSnapshots?.lastKnownGood?.snapshotName || 'ยังไม่มีข้อมูล'}
                  </dd>
                </div>
              </dl>

              <div className="p-3 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] text-[12px] text-[var(--iw-text-secondary)] space-y-1">
                <div className="font-semibold text-[var(--iw-text)]">
                  คำสั่งกู้คืนแอปพลิเคชันแบบ Manual (PowerShell บน Server):
                </div>
                <code className="block font-mono text-[11.5px] text-[var(--iw-primary-deep)] bg-[var(--iw-surface)] px-2.5 py-1.5 rounded border border-[var(--iw-border)]">
                  {backupStatus.applicationSnapshots?.manualRollbackCommand || '.\\Update.ps1 -Rollback'}
                </code>
              </div>
            </div>

            {/* 2. Database Backups */}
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
                    backupStatus.databaseBackups?.recoveryReadiness === 'CHECKSUM_MISMATCH'
                      ? 'danger'
                      : backupStatus.databaseBackups?.recoveryReadiness === 'OUTDATED_UNVERIFIED' ||
                          backupStatus.databaseBackups?.recoveryReadiness === 'INACCESSIBLE' ||
                          backupStatus.databaseBackups?.recoveryReadiness === 'UNVERIFIED_FILE_ONLY'
                        ? 'warning'
                        : 'neutral'
                  }
                  compact
                  label={
                    backupStatus.databaseBackups?.recoveryReadiness === 'CHECKSUM_MISMATCH'
                      ? 'SHA-256 ไม่ตรงกัน'
                      : backupStatus.databaseBackups?.recoveryReadiness === 'OUTDATED_UNVERIFIED'
                        ? 'ไฟล์สำรองเก่าเกินเกณฑ์'
                        : backupStatus.databaseBackups?.recoveryReadiness === 'INACCESSIBLE'
                          ? 'เข้าถึงโฟลเดอร์ไม่ได้ (สิทธิ์จำกัด)'
                          : backupStatus.databaseBackups?.recoveryReadiness === 'UNVERIFIED_FILE_ONLY'
                            ? 'พบไฟล์ (ยังไม่ทดสอบ Restore)'
                            : backupStatus.databaseBackups?.recoveryReadiness === 'NO_FILES_FOUND'
                              ? 'ไม่พบไฟล์ .sql'
                              : 'ยังไม่ได้กำหนดโฟลเดอร์'
                  }
                />
              </div>

              <div className="p-3 rounded-lg bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/30 text-[12px] text-[var(--iw-warning-fg)] flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  {backupStatus.databaseBackups?.honestLimitationThai ||
                    'การพบไฟล์ .sql เพียงอย่างเดียวไม่ได้ยืนยันความพร้อมในการกู้คืนฐานข้อมูล ต้องทดสอบกู้คืนลงฐานข้อมูลแยกต่างหาก (Isolated Restore Drill)'}
                </span>
              </div>

              <dl className="divide-y divide-[var(--iw-border)] text-[12.5px]">
                <div className="py-2 flex justify-between gap-3">
                  <dt className="text-[var(--iw-text-secondary)]">โฟลเดอร์สำรองฐานข้อมูล</dt>
                  <dd className="font-mono text-[var(--iw-text)] truncate max-w-[260px]">
                    {backupStatus.databaseBackups?.backupDir || 'ไม่ได้กำหนด (SAM_ATT_BACKUP_DIR)'}
                  </dd>
                </div>
                <div className="py-2 flex justify-between gap-3">
                  <dt className="text-[var(--iw-text-secondary)]">จำนวนไฟล์สำรอง / ยืนยัน Restore แล้ว</dt>
                  <dd className="font-mono font-semibold text-[var(--iw-text)] tabular-nums">
                    {backupStatus.databaseBackups?.fileCount ?? 0} ไฟล์ ·{' '}
                    <span className="text-[var(--iw-warning-fg)]">
                      Restore Verified: {backupStatus.databaseBackups?.recoveryVerified ? 'YES' : 'NO'}
                    </span>
                  </dd>
                </div>
              </dl>

              {Array.isArray(backupStatus.databaseBackups?.files) &&
                backupStatus.databaseBackups.files.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11.5px] font-semibold text-[var(--iw-text-secondary)]">
                      ไฟล์สำรองล่าสุด:
                    </div>
                    <div className="divide-y divide-[var(--iw-border)] border border-[var(--iw-border)] rounded-lg bg-[var(--iw-surface)]">
                      {backupStatus.databaseBackups.files.slice(0, 4).map((f: any) => (
                        <div
                          key={f.name}
                          className="px-3 py-2 flex items-center justify-between gap-2 text-[12px]"
                        >
                          <div className="min-w-0">
                            <div className="font-mono font-medium text-[var(--iw-text)] truncate">
                              {f.name}
                            </div>
                            <div className="text-[11px] text-[var(--iw-text-secondary)] font-mono tabular-nums">
                              {(Number(f.sizeBytes || 0) / 1024).toFixed(1)} KB ·{' '}
                              {f.modifiedAt ? formatThaiDateTime(f.modifiedAt) : '—'}
                              {f.isOutdated ? ' · เก่าเกินเกณฑ์' : ''}
                            </div>
                          </div>
                          {f.checksumStatus === 'VERIFIED_MATCH' ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--iw-success-fg)]">
                              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                              SHA-256 ตรง
                            </span>
                          ) : f.checksumStatus === 'CHECKSUM_MISMATCH' ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--iw-danger-fg)]">
                              <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                              SHA-256 ไม่ตรง
                            </span>
                          ) : f.checksumStatus === 'UNREADABLE_LEAST_PRIVILEGE' ? (
                            <span className="text-[11px] text-[var(--iw-warning-fg)]">สิทธิ์จำกัด</span>
                          ) : (
                            <span className="text-[11px] text-[var(--iw-text-secondary)]">ไม่มี .sha256</span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
            </div>
          </div>
        </section>
      )}

      {/* Topology Node Inspector Centered Modal (MotionDrawer -> DetailDrawer) */}
      <MotionDrawer
        open={Boolean(selectedNode)}
        onClose={() => setSelectedNodeId(null)}
        kicker="System Topology Component Inspector"
        title={selectedNode?.label || 'รายละเอียดองค์ประกอบระบบ'}
        subtitle={selectedNode?.sublabel}
        testId="topology-node-drawer"
      >
        {selectedNode && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <StatusBadge
                tone={getHealthBadgeProps(selectedNode.state).tone}
                label={getHealthBadgeProps(selectedNode.state).label}
              />
              {selectedNode.checkedAt && (
                <span className="text-[12px] font-mono text-[var(--iw-text-secondary)]">
                  ตรวจเมื่อ {selectedNode.checkedAt}
                </span>
              )}
            </div>

            {selectedNode.detail && (
              <div className="p-3.5 rounded-xl bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] text-[13.5px] text-[var(--iw-text)] leading-relaxed">
                {selectedNode.detail}
              </div>
            )}

            {selectedNode.metrics && Object.keys(selectedNode.metrics).length > 0 ? (
              <div className="space-y-2">
                <div className="text-[12.5px] font-bold text-[var(--iw-text)]">
                  ค่าตรวจวัดจริง (Runtime Diagnostics)
                </div>
                <dl className="divide-y divide-[var(--iw-border)] rounded-xl border border-[var(--iw-border)] bg-[var(--iw-surface)]">
                  {Object.entries(selectedNode.metrics).map(([k, v]) => (
                    <div key={k} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-[12.5px]">
                      <dt className="font-mono text-[var(--iw-text-secondary)] truncate">{k}</dt>
                      <dd className="font-mono font-semibold text-[var(--iw-text)] text-right break-all">
                        {typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? '—')}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ) : (
              <div className="text-[12.5px] text-[var(--iw-text-secondary)]">
                ไม่มีค่า Metric ย่อยเพิ่มเติมสำหรับองค์ประกอบนี้
              </div>
            )}
          </div>
        )}
      </MotionDrawer>
        </>
      )}
    </div>
  );
}
