/**
 * ============================================================================
 * หน้า: ศูนย์ตรวจสอบสุขภาพระบบ (ADMIN-Only Read-Only Diagnostics Center) (B9)
 * ไฟล์: frontend/src/pages/SystemHealthView.tsx
 * ============================================================================
 */
import React, { useCallback, useEffect, useState } from 'react';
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
} from 'lucide-react';
import { apiRequest, ApiClientError, type UserRole } from '../services/api.ts';
import { ErrorBanner } from '../components/StatusText.tsx';
import {
  PageHeader,
  MetricStrip,
  StatusBadge,
  TableLoadingSkeleton,
} from '../components/common/SharedComponents.tsx';
import { PageHelpAction } from '../components/common/ContextualHelp.tsx';
import type { NavViewKey } from '../components/layout/Sidebar.tsx';
import { formatThaiDateTime } from '../utils/thaiFormat.ts';

function getHealthBadgeProps(status: string): {
  tone: 'success' | 'warning' | 'danger' | 'neutral';
  label: string;
} {
  const s = String(status || '').toUpperCase();
  if (s === 'HEALTHY') return { tone: 'success', label: 'ปกติ (HEALTHY)' };
  if (s === 'WARNING') return { tone: 'warning', label: 'ต้องตรวจสอบ (WARNING)' };
  if (s === 'CRITICAL') return { tone: 'danger', label: 'วิกฤต (CRITICAL)' };
  if (s === 'NOT_CONFIGURED') return { tone: 'neutral', label: 'ยังไม่ได้ตั้งค่า' };
  return { tone: 'neutral', label: 'ไม่ทราบสถานะ (UNKNOWN)' };
}

function getComponentIcon(key: string) {
  switch (key) {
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
}: {
  userRole?: UserRole;
  onNavigate?: (view: NavViewKey) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [health, setHealth] = useState<any>(null);
  const [backupStatus, setBackupStatus] = useState<any>(null);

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

  if (userRole !== 'ADMIN') {
    return (
      <div className="his-surface p-8 text-center space-y-2">
        <ShieldAlert className="w-8 h-8 text-[#C74455] mx-auto" />
        <div className="text-[16px] font-bold text-[#292638]">
          หน้านี้สงวนสิทธิ์เฉพาะผู้ดูแลระบบ (ADMIN) เท่านั้น
        </div>
        <p className="text-[13.5px] text-[#777287]">
          บัญชีของท่านไม่มีสิทธิ์เข้าถึงศูนย์ตรวจสอบสุขภาพเซิร์ฟเวอร์และฐานข้อมูล
        </p>
      </div>
    );
  }

  const overallBadge = getHealthBadgeProps(health?.overallStatus || 'UNKNOWN');
  const summary = health?.summary;
  const components: any[] = health?.components || [];

  return (
    <div className="space-y-6">
      <PageHeader
        category="ระบบและผู้ดูแล"
        title="ศูนย์ตรวจสอบสุขภาพระบบและสำรองข้อมูล (System Health & Backup Center)"
        subtitle="ตรวจสอบสถานะ 9 องค์ประกอบหลัก (รวมระบบอัตโนมัติ) และศูนย์สำรอง/กู้คืนข้อมูลแบบอ่านอย่างเดียว (ไม่มี Auto-Restore และไม่มี Auto-Polling)"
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
                <Cpu className="w-4 h-4 text-[#8066B5]" aria-hidden="true" />
                <span>ศูนย์ระบบอัตโนมัติ</span>
              </button>
            )}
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

      <ErrorBanner error={error} onRetry={loadHealth} />

      {health && (
        <section className="his-surface p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="text-[12px] text-[#777287]">สถานะรวมของระบบ (Overall System Health)</div>
            <div className="flex flex-wrap items-center gap-2.5">
              <StatusBadge tone={overallBadge.tone} label={overallBadge.label} />
              <span className="text-[12.5px] font-mono tabular-nums text-[#777287]">
                ตรวจล่าสุด: {formatThaiDateTime(health.checkedAt)}
              </span>
            </div>
          </div>
          <span className="text-[12.5px] font-medium text-[#4E3978] bg-[#F1ECFA] px-3 py-1.5 rounded-lg border border-[#E8E4EF]">
            โหมดอ่านอย่างเดียว (Read-Only Diagnostics)
          </span>
        </section>
      )}

      {summary && (
        <MetricStrip
          columns={5}
          items={[
            {
              id: 'total',
              label: 'รายการตรวจทั้งหมด',
              value: summary.totalChecks,
              unit: 'องค์ประกอบ',
              tone: 'brand',
            },
            {
              id: 'healthy',
              label: 'สถานะปกติ (HEALTHY)',
              value: summary.healthyCount,
              unit: 'รายการ',
              tone: 'success',
            },
            {
              id: 'warning',
              label: 'ต้องตรวจสอบ (WARNING)',
              value: summary.warningCount,
              unit: 'รายการ',
              tone: summary.warningCount > 0 ? 'warning' : 'success',
            },
            {
              id: 'critical',
              label: 'วิกฤต (CRITICAL)',
              value: summary.criticalCount,
              unit: 'รายการ',
              tone: summary.criticalCount > 0 ? 'danger' : 'success',
            },
            {
              id: 'unknown',
              label: 'ไม่ทราบ / ยังไม่ตั้งค่า',
              value: summary.unknownCount + summary.notConfiguredCount,
              unit: 'รายการ',
              tone: 'default',
            },
          ]}
        />
      )}

      {loading ? (
        <div className="his-surface p-6">
          <TableLoadingSkeleton rows={4} cols={3} />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {components.map((comp) => {
            const Icon = getComponentIcon(comp.key);
            const badge = getHealthBadgeProps(comp.status);
            const metricEntries = Object.entries(comp.metrics || {}).filter(
              ([, v]) => v !== null && v !== undefined && typeof v !== 'object'
            );

            return (
              <section key={comp.key} className="his-surface p-5 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-lg bg-[#F1ECFA] text-[#4E3978] flex items-center justify-center shrink-0">
                      <Icon className="w-4.5 h-4.5" aria-hidden="true" />
                    </div>
                    <h2 className="text-[15px] font-bold text-[#292638] leading-snug">
                      {comp.labelThai}
                    </h2>
                  </div>
                  <StatusBadge tone={badge.tone} label={badge.label} compact />
                </div>

                <p className="text-[13.5px] text-[#292638] leading-relaxed">{comp.detailThai}</p>

                {metricEntries.length > 0 && (
                  <div className="pt-2.5 border-t border-[#E8E4EF] grid grid-cols-2 gap-x-4 gap-y-1.5 text-[12px]">
                    {metricEntries.slice(0, 6).map(([k, v]) => (
                      <div key={k} className="flex items-center justify-between gap-2 min-w-0">
                        <span className="text-[#777287] truncate font-mono">{k}</span>
                        <span className="font-mono font-semibold text-[#292638] tabular-nums truncate">
                          {String(v)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {comp.key === 'automationEngine' && onNavigate && (
                  <div className="pt-2 border-t border-[#E8E4EF]">
                    <button
                      type="button"
                      onClick={() => onNavigate('automation')}
                      className="text-[12.5px] font-semibold text-[#8066B5] hover:text-[#4E3978] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <span>เปิดศูนย์ควบคุมระบบอัตโนมัติ</span>
                      <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {/* Phase 5: Backup & Recovery Center (Read-Only, Strictly Separating App Snapshots vs DB Backups) */}
      {backupStatus && (
        <section
          aria-label="ศูนย์สำรองและกู้คืนข้อมูล"
          className="his-surface overflow-hidden"
        >
          <div className="px-5 py-4 bg-[#F8F7FC] border-b border-[#E8E4EF] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-[#F1ECFA] text-[#4E3978] flex items-center justify-center shrink-0 mt-0.5">
                <Archive className="w-4.5 h-4.5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-[16px] font-bold text-[#292638]">
                  ศูนย์สำรองและกู้คืนข้อมูล (Backup & Recovery Center)
                </h2>
                <p className="text-[12.5px] text-[#777287] mt-0.5">
                  แยกสถานะ Application Snapshots ออกจาก Database Backups อย่างชัดเจน — ไม่อนุญาตให้ Auto-Restore ผ่านหน้าเว็บ
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge
                tone="brand"
                compact
                label="Auto-Restore: ปิด (Manual CLI Only)"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[#E8E4EF]">
            {/* 1. Application Snapshots */}
            <div className="p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#8066B5]" aria-hidden="true" />
                  <h3 className="text-[14.5px] font-bold text-[#292638]">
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

              <dl className="divide-y divide-[#E8E4EF] text-[12.5px]">
                <div className="py-2 flex justify-between gap-3">
                  <dt className="text-[#777287]">โฟลเดอร์ Snapshot</dt>
                  <dd className="font-mono text-[#292638] truncate max-w-[260px]">
                    {backupStatus.applicationSnapshots?.snapshotRoot || 'ไม่ได้กำหนด'}
                  </dd>
                </div>
                <div className="py-2 flex justify-between gap-3">
                  <dt className="text-[#777287]">จำนวน Snapshot / ผ่านตรวจ Integrity</dt>
                  <dd className="font-mono font-semibold text-[#292638] tabular-nums">
                    {backupStatus.applicationSnapshots?.verifiedRollbackEligibleCount ?? 0} /{' '}
                    {backupStatus.applicationSnapshots?.totalCount ?? 0} ชุด
                  </dd>
                </div>
                <div className="py-2 flex justify-between gap-3">
                  <dt className="text-[#777287]">Last Known Good Snapshot</dt>
                  <dd className="font-mono text-[#5D576E] tabular-nums truncate max-w-[240px]">
                    {backupStatus.applicationSnapshots?.lastKnownGood?.snapshotName || 'ยังไม่มีข้อมูล'}
                  </dd>
                </div>
              </dl>

              <div className="p-3 rounded-lg bg-[#F8F7FC] border border-[#E8E4EF] text-[12px] text-[#5D576E] space-y-1">
                <div className="font-semibold text-[#292638]">คำสั่งกู้คืนแอปพลิเคชันแบบ Manual (PowerShell บน Server):</div>
                <code className="block font-mono text-[11.5px] text-[#4E3978] bg-white px-2.5 py-1.5 rounded border border-[#E8E4EF]">
                  {backupStatus.applicationSnapshots?.manualRollbackCommand || '.\\Update.ps1 -Rollback'}
                </code>
              </div>
            </div>

            {/* 2. Database Backups */}
            <div className="p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Database className="w-4 h-4 text-[#8066B5]" aria-hidden="true" />
                  <h3 className="text-[14.5px] font-bold text-[#292638]">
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

              <div className="p-3 rounded-lg bg-[#FDF8EC] dark:bg-amber-950/35 border border-[#F3D79E] dark:border-amber-800/50 text-[12px] text-[#9A5B0C] dark:text-amber-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#B87516] dark:text-amber-300" aria-hidden="true" />
                <span>
                  {backupStatus.databaseBackups?.honestLimitationThai ||
                    'การพบไฟล์ .sql เพียงอย่างเดียวไม่ได้ยืนยันความพร้อมในการกู้คืนฐานข้อมูล ต้องทดสอบกู้คืนลงฐานข้อมูลแยกต่างหาก (Isolated Restore Drill)'}
                </span>
              </div>

              <dl className="divide-y divide-[#E8E4EF] dark:divide-[#2F2A45] text-[12.5px]">
                <div className="py-2 flex justify-between gap-3">
                  <dt className="text-[#777287] dark:text-[#A8A1BF]">โฟลเดอร์สำรองฐานข้อมูล</dt>
                  <dd className="font-mono text-[#292638] dark:text-[#F1EEF9] truncate max-w-[260px]">
                    {backupStatus.databaseBackups?.backupDir || 'ไม่ได้กำหนด (SAM_ATT_BACKUP_DIR)'}
                  </dd>
                </div>
                <div className="py-2 flex justify-between gap-3">
                  <dt className="text-[#777287] dark:text-[#A8A1BF]">จำนวนไฟล์สำรอง / ยืนยัน Restore แล้ว</dt>
                  <dd className="font-mono font-semibold text-[#292638] dark:text-[#F1EEF9] tabular-nums">
                    {backupStatus.databaseBackups?.fileCount ?? 0} ไฟล์ ·{' '}
                    <span className="text-[#9A5B0C] dark:text-amber-300">
                      Restore Verified: {backupStatus.databaseBackups?.recoveryVerified ? 'YES' : 'NO'}
                    </span>
                  </dd>
                </div>
              </dl>

              {Array.isArray(backupStatus.databaseBackups?.files) &&
                backupStatus.databaseBackups.files.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11.5px] font-semibold text-[#777287] dark:text-[#A8A1BF]">ไฟล์สำรองล่าสุด:</div>
                    <div className="divide-y divide-[#E8E4EF] dark:divide-[#2F2A45] border border-[#E8E4EF] dark:border-[#2F2A45] rounded-lg bg-white dark:bg-[#191625]">
                      {backupStatus.databaseBackups.files.slice(0, 4).map((f: any) => (
                        <div
                          key={f.name}
                          className="px-3 py-2 flex items-center justify-between gap-2 text-[12px]"
                        >
                          <div className="min-w-0">
                            <div className="font-mono font-medium text-[#292638] dark:text-[#F1EEF9] truncate">
                              {f.name}
                            </div>
                            <div className="text-[11px] text-[#777287] dark:text-[#A8A1BF] font-mono tabular-nums">
                              {(Number(f.sizeBytes || 0) / 1024).toFixed(1)} KB ·{' '}
                              {f.modifiedAt ? formatThaiDateTime(f.modifiedAt) : '—'}
                              {f.isOutdated ? ' · เก่าเกินเกณฑ์' : ''}
                            </div>
                          </div>
                          {f.checksumStatus === 'VERIFIED_MATCH' ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#116952] dark:text-emerald-300">
                              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                              SHA-256 ตรง
                            </span>
                          ) : f.checksumStatus === 'CHECKSUM_MISMATCH' ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#C74455] dark:text-rose-300">
                              <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                              SHA-256 ไม่ตรง
                            </span>
                          ) : f.checksumStatus === 'UNREADABLE_LEAST_PRIVILEGE' ? (
                            <span className="text-[11px] text-[#9A5B0C] dark:text-amber-300">สิทธิ์จำกัด</span>
                          ) : (
                            <span className="text-[11px] text-[#777287] dark:text-[#A8A1BF]">ไม่มี .sha256</span>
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
    </div>
  );
}
