/**
 * ============================================================================
 * ไฟล์: frontend/src/components/scanners/ScannerTimeManagementPanel.tsx
 * หน้าที่: ส่วนตรวจสอบและปรับเวลาเครื่องสแกนลายนิ้วมือให้ตรงกับเวลา Server (HOTFIX #24)
 * ============================================================================
 * หลักการ (B1–B3):
 * - Read Time -> Compare Time -> Set Time -> Verify Time ผ่าน ScannerTimeCli.exe
 * - แยกจาก ScannerSyncCli.exe เดิมอย่างชัดเจน
 * - แสดงสถานะเวลาของ Server (Asia/Bangkok, Windows Time Service w32time, Time Source)
 * - สรุปผล 5 การ์ด + ตารางเครื่องสแกนทุกเครื่อง (Desktop Table + Mobile Card)
 * - รองรับตรวจสอบเวลา 1 เครื่อง / ทุกเครื่อง (ADMIN, RESPONSIBLE_STAFF)
 * - รองรับปรับเวลา 1 เครื่อง / ทุกเครื่องที่คลาดเคลื่อน (ADMIN เท่านั้น)
 * - แสดงกล่องเตือนพิเศษและบังคับติ๊กยืนยันเมื่อเป็นการปรับเวลาย้อนหลัง (Scanner เร็วกว่า Server)
 * - แสดงประวัติการตรวจสอบและปรับเวลาจาก audit_logs
 * ============================================================================
 */
import React, { useState, useEffect, useCallback } from 'react';
import {
  Clock,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  HelpCircle,
  ShieldCheck,
  ShieldAlert,
  Radio,
  Wrench,
  Loader2,
  Info,
  LayoutGrid,
  Table as TableIcon,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { apiRequest, ApiClientError, type UserRole } from '../../services/api.ts';
import {
  SectionHeader,
  StatusBadge,
  SharedModal,
  TableEmptyState,
  TableLoadingSkeleton,
  AnimatedMetricCard,
  LiveStatusIndicator,
  WorkflowPipeline,
  type WorkflowStageItem,
} from '../common/SharedComponents.tsx';
import { useToast } from '../common/ToastContext.tsx';
import { formatThaiDateTime, formatThaiTimeOffset } from '../../utils/thaiFormat.ts';

export interface ServerTimeTrustReport {
  serverTimeBkk: string;
  timezone: string;
  timezoneValid: boolean;
  w32TimeServiceRunning: boolean;
  w32TimeSyncHealthy: boolean;
  timeSource: string;
  stratum: number | null;
  lastSuccessfulSync: string | null;
  trustedForScannerTimeSync: boolean;
  warningMessageTh: string | null;
  checkedAtBkk: string;
}

export interface ScannerDeviceTimeSnapshot {
  deviceId: number;
  machineNo: number;
  deviceName: string;
  ipAddress: string;
  devicePort: number;
  locationName: string;
  isEnabled: boolean;
  scannerTimeBkk: string | null;
  serverTimeBkk: string | null;
  offsetSeconds: number | null;
  driftDirection: 'AHEAD' | 'BEHIND' | 'EXACT' | 'UNKNOWN';
  offsetDisplayTh: string;
  status: 'IN_SYNC' | 'SLIGHT_DRIFT' | 'HIGH_DRIFT' | 'UNREACHABLE' | 'UNCHECKED' | 'DISABLED';
  statusLabelTh: string;
  lastCheckedAtBkk: string | null;
  lastCheckedBy: string | null;
  lastSyncedAtBkk: string | null;
  lastSyncedBy: string | null;
  lastErrorCode: string | null;
  lastErrorMessageTh: string | null;
}

export interface ScannerTimeSummaryCounts {
  totalDevices: number;
  inSyncCount: number;
  driftedCount: number;
  unreachableCount: number;
  uncheckedCount: number;
}

export interface ScannerTimeAuditHistoryItem {
  id: number;
  createdAt: string;
  actorUsername: string;
  actorRole: string;
  action: string;
  targetId: string;
  result: string;
  errorCode: string | null;
  detail: Record<string, unknown> | null;
}

interface ScannerTimeOverviewResponse {
  serverTimeStatus: ServerTimeTrustReport;
  toleranceSeconds: number;
  cliExecutablePath: string;
  cliBinaryPresent: boolean;
  summary: ScannerTimeSummaryCounts;
  devices: ScannerDeviceTimeSnapshot[];
  history: ScannerTimeAuditHistoryItem[];
}

function getTimeStatusBadgeProps(status: ScannerDeviceTimeSnapshot['status']): {
  tone: 'success' | 'warning' | 'danger' | 'neutral' | 'info';
  label: string;
} {
  switch (status) {
    case 'IN_SYNC':
      return { tone: 'success', label: 'ตรงกับ Server' };
    case 'SLIGHT_DRIFT':
      return { tone: 'warning', label: 'คลาดเคลื่อนเล็กน้อย' };
    case 'HIGH_DRIFT':
      return { tone: 'danger', label: 'คลาดเคลื่อนมาก' };
    case 'UNREACHABLE':
      return { tone: 'danger', label: 'เชื่อมต่อไม่ได้' };
    case 'DISABLED':
      return { tone: 'neutral', label: 'ปิดใช้งานเครื่อง' };
    case 'UNCHECKED':
    default:
      return { tone: 'neutral', label: 'ยังไม่ได้ตรวจสอบ' };
  }
}

function getReachabilityBadgeProps(d: ScannerDeviceTimeSnapshot): {
  tone: 'success' | 'danger' | 'neutral';
  label: string;
  online: boolean | null;
} {
  if (!d.isEnabled || d.status === 'DISABLED') {
    return { tone: 'neutral', label: 'ระงับการเชื่อมต่อ', online: null };
  }
  if (d.status === 'UNREACHABLE') {
    return { tone: 'danger', label: 'ออฟไลน์ (เชื่อมต่อไม่ได้)', online: false };
  }
  if (d.status === 'UNCHECKED') {
    return { tone: 'neutral', label: 'ยังไม่ทราบสถานะเครือข่าย', online: null };
  }
  return { tone: 'success', label: 'ออนไลน์ (เชื่อมต่อได้)', online: true };
}

function formatRawSignedSeconds(offsetSeconds: number | null | undefined): string | null {
  if (offsetSeconds === null || offsetSeconds === undefined || !Number.isFinite(offsetSeconds)) {
    return null;
  }
  const rounded = Math.round(offsetSeconds);
  if (rounded > 0) return `+${rounded} วินาที`;
  return `${rounded} วินาที`;
}

const SCANNER_VIEW_MODE_STORAGE_KEY = 'sam_att_scanner_time_view_mode';

function readStoredScannerViewMode(): 'card' | 'table' {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(SCANNER_VIEW_MODE_STORAGE_KEY);
      if (saved === 'table' || saved === 'card') return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'card';
}

function writeStoredScannerViewMode(mode: 'card' | 'table'): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(SCANNER_VIEW_MODE_STORAGE_KEY, mode);
    }
  } catch {
    // ignore storage errors
  }
}

function getAuditActionLabelTh(action: string): string {
  switch (action) {
    case 'SCANNER_TIME_CHECK':
      return 'ตรวจสอบเวลาเครื่องสแกน (1 เครื่อง)';
    case 'SCANNER_TIME_CHECK_ALL':
      return 'ตรวจสอบเวลาเครื่องสแกนทุกเครื่อง';
    case 'SCANNER_TIME_SYNC':
      return 'ปรับตั้งเวลาเครื่องสแกน (1 เครื่อง)';
    case 'SCANNER_TIME_SYNC_ALL':
      return 'ปรับตั้งเวลาเครื่องสแกนแบบกลุ่ม';
    case 'SCANNER_TIME_SYNC_DENIED':
      return 'ปฏิเสธคำขอปรับเวลา (ไม่มีสิทธิ์ ADMIN)';
    default:
      return action;
  }
}

export function ScannerTimeManagementPanel({
  userRole,
  externalSyncBusy,
}: {
  userRole: UserRole;
  externalSyncBusy?: boolean;
}) {
  const toast = useToast();
  const isAdmin = userRole === 'ADMIN';

  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<ScannerTimeOverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'card' | 'table'>(() => readStoredScannerViewMode());

  // Per-device or bulk active operation state
  const [checkingDeviceId, setCheckingDeviceId] = useState<number | null>(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [syncingDeviceId, setSyncingDeviceId] = useState<number | null>(null);
  const [syncingOperation, setSyncingOperation] = useState(false);

  // Sync confirmation modal state
  const [syncConfirmModal, setSyncConfirmModal] = useState<{
    mode: 'SINGLE' | 'BULK';
    targetDevices: ScannerDeviceTimeSnapshot[];
  } | null>(null);
  const [backwardAcknowledged, setBackwardAcknowledged] = useState(false);
  const [syncModalError, setSyncModalError] = useState<string | null>(null);

  // Last bulk operation result banner
  const [lastBulkBanner, setLastBulkBanner] = useState<{
    type: 'CHECK_ALL' | 'SYNC_ALL' | 'SINGLE_SYNC';
    title: string;
    totalDevices: number;
    successCount: number;
    failedCount: number;
    skippedCount: number;
    details: Array<{
      machineNo: number;
      deviceName: string;
      ok: boolean;
      message: string;
    }>;
  } | null>(null);

  const loadOverview = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<ScannerTimeOverviewResponse>('/scanners/time/status');
      setOverview(res);
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถโหลดข้อมูลสถานะเวลาเครื่องสแกนได้';
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview(true);
  }, [loadOverview]);

  const anyOperationBusy =
    Boolean(externalSyncBusy) ||
    checkingAll ||
    checkingDeviceId !== null ||
    syncingDeviceId !== null ||
    syncingOperation;

  function handleChangeViewMode(nextMode: 'card' | 'table') {
    setViewMode(nextMode);
    writeStoredScannerViewMode(nextMode);
  }

  const serverTimeStatus = overview?.serverTimeStatus;
  const serverTrusted = Boolean(serverTimeStatus?.trustedForScannerTimeSync);
  const devices = overview?.devices || [];
  const summary = overview?.summary || {
    totalDevices: devices.length,
    inSyncCount: 0,
    driftedCount: 0,
    unreachableCount: 0,
    uncheckedCount: devices.length,
  };
  const driftedEnabledDevices = devices.filter(
    (d) =>
      d.isEnabled &&
      (d.status === 'SLIGHT_DRIFT' || d.status === 'HIGH_DRIFT' || d.status === 'UNCHECKED')
  );
  const strictlyDriftedDevices = devices.filter(
    (d) => d.isEnabled && (d.status === 'SLIGHT_DRIFT' || d.status === 'HIGH_DRIFT')
  );

  async function handleCheckSingleDevice(device: ScannerDeviceTimeSnapshot) {
    if (anyOperationBusy) return;
    setCheckingDeviceId(device.deviceId);
    setError(null);
    try {
      const res = await apiRequest<{
        snapshot: ScannerDeviceTimeSnapshot;
        serverTimeStatus: ServerTimeTrustReport;
      }>(`/scanners/${device.deviceId}/time/check`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await loadOverview(false);
      if (res.snapshot.status === 'UNREACHABLE') {
        toast.showError(
          `เชื่อมต่อเครื่อง #${device.machineNo} ไม่ได้`,
          res.snapshot.lastErrorMessageTh || 'กรุณาตรวจสอบสายแลนและ IP ของเครื่องสแกน'
        );
      } else {
        const formattedOffset = formatThaiTimeOffset(res.snapshot.offsetSeconds, {
          status: res.snapshot.status,
          toleranceSeconds: overview?.toleranceSeconds,
        });
        toast.showSuccess(
          `ตรวจสอบเวลาเครื่อง #${device.machineNo} สำเร็จ`,
          `เวลาเครื่อง: ${res.snapshot.scannerTimeBkk || '-'} (${formattedOffset})`
        );
      }
    } catch (err) {
      const msg =
        err instanceof ApiClientError ? err.message : 'ไม่สามารถตรวจสอบเวลาเครื่องสแกนได้';
      setError(msg);
      toast.showError('ตรวจสอบเวลาไม่สำเร็จ', msg);
    } finally {
      setCheckingDeviceId(null);
    }
  }

  async function handleCheckAllDevices() {
    if (anyOperationBusy) return;
    setCheckingAll(true);
    setError(null);
    try {
      const res = await apiRequest<{
        totalDevices: number;
        checkedCount: number;
        inSyncCount: number;
        driftedCount: number;
        unreachableCount: number;
        skippedDisabledCount: number;
        results: ScannerDeviceTimeSnapshot[];
      }>('/scanners/time/check-all', {
        method: 'POST',
        body: JSON.stringify({}),
      });

      await loadOverview(false);
      setLastBulkBanner({
        type: 'CHECK_ALL',
        title: 'ผลการตรวจสอบเวลาเครื่องสแกนทุกเครื่อง',
        totalDevices: res.totalDevices,
        successCount: res.checkedCount,
        failedCount: res.unreachableCount,
        skippedCount: res.skippedDisabledCount,
        details: (res.results || []).map((r) => ({
          machineNo: r.machineNo,
          deviceName: r.deviceName,
          ok: r.status !== 'UNREACHABLE',
          message:
            r.status === 'UNREACHABLE'
              ? r.lastErrorMessageTh || 'เชื่อมต่อไม่ได้'
              : `${r.statusLabelTh} (${formatThaiTimeOffset(r.offsetSeconds, {
                  status: r.status,
                  toleranceSeconds: overview?.toleranceSeconds,
                })})`,
        })),
      });

      toast.showSuccess(
        'ตรวจสอบเวลาทุกเครื่องเสร็จสิ้น',
        `ตรงเวลา ${res.inSyncCount} เครื่อง · คลาดเคลื่อน ${res.driftedCount} เครื่อง · เชื่อมต่อไม่ได้ ${res.unreachableCount} เครื่อง`
      );
    } catch (err) {
      const msg =
        err instanceof ApiClientError ? err.message : 'ไม่สามารถตรวจสอบเวลาทุกเครื่องได้';
      setError(msg);
      toast.showError('ตรวจสอบเวลาทุกเครื่องไม่สำเร็จ', msg);
    } finally {
      setCheckingAll(false);
    }
  }

  function handleOpenSingleSyncConfirm(device: ScannerDeviceTimeSnapshot) {
    if (!isAdmin || anyOperationBusy) return;
    setBackwardAcknowledged(false);
    setSyncModalError(null);
    setSyncConfirmModal({
      mode: 'SINGLE',
      targetDevices: [device],
    });
  }

  function handleOpenBulkSyncConfirm() {
    if (!isAdmin || anyOperationBusy) return;
    const targets =
      strictlyDriftedDevices.length > 0 ? strictlyDriftedDevices : driftedEnabledDevices;
    if (targets.length === 0) return;
    setBackwardAcknowledged(false);
    setSyncModalError(null);
    setSyncConfirmModal({
      mode: 'BULK',
      targetDevices: targets,
    });
  }

  const modalRequiresBackwardWarning = Boolean(
    syncConfirmModal?.targetDevices.some(
      (d) => typeof d.offsetSeconds === 'number' && d.offsetSeconds > 0
    )
  );

  async function handleExecuteConfirmedSync() {
    if (!syncConfirmModal || syncingOperation) return;
    if (modalRequiresBackwardWarning && !backwardAcknowledged) {
      setSyncModalError(
        'กรุณาติ๊กยืนยันรับทราบผลกระทบของการปรับเวลาเครื่องสแกนย้อนหลังก่อนดำเนินการ'
      );
      return;
    }

    setSyncingOperation(true);
    if (syncConfirmModal.mode === 'SINGLE' && syncConfirmModal.targetDevices[0]) {
      setSyncingDeviceId(syncConfirmModal.targetDevices[0].deviceId);
    }
    setSyncModalError(null);
    setError(null);

    try {
      if (syncConfirmModal.mode === 'SINGLE') {
        const target = syncConfirmModal.targetDevices[0];
        const res = await apiRequest<{
          snapshot: ScannerDeviceTimeSnapshot;
          timeBeforeBkk: string | null;
          timeAfterBkk: string | null;
          offsetBeforeSeconds: number | null;
          offsetAfterSeconds: number | null;
          verified: boolean;
        }>(`/scanners/${target.deviceId}/time/sync`, {
          method: 'POST',
          body: JSON.stringify({
            acknowledgeBackwardAdjustment: true,
          }),
        });

        setSyncConfirmModal(null);
        await loadOverview(false);
        const postOffsetTh = formatThaiTimeOffset(res.offsetAfterSeconds ?? 0, {
          status: res.snapshot?.status,
          toleranceSeconds: overview?.toleranceSeconds,
        });
        setLastBulkBanner({
          type: 'SINGLE_SYNC',
          title: `ผลการปรับเวลาเครื่องสแกน #${target.machineNo} (${target.deviceName})`,
          totalDevices: 1,
          successCount: 1,
          failedCount: 0,
          skippedCount: 0,
          details: [
            {
              machineNo: target.machineNo,
              deviceName: target.deviceName,
              ok: true,
              message: `เวลาเดิม: ${res.timeBeforeBkk || '-'} -> เวลา Server/ใหม่หลังยืนยัน: ${res.timeAfterBkk || '-'} (${postOffsetTh} · ${res.verified ? 'อ่านค่ายืนยันผ่าน' : 'รอตรวจซ้ำ'})`,
            },
          ],
        });
        toast.showSuccess(
          `ปรับเวลาเครื่อง #${target.machineNo} สำเร็จ`,
          `เวลาหลังปรับและอ่านยืนยัน: ${res.timeAfterBkk || '-'} (${postOffsetTh})`
        );
      } else {
        const targetIds = syncConfirmModal.targetDevices.map((d) => d.deviceId);
        const res = await apiRequest<{
          totalDevices: number;
          syncedCount: number;
          skippedInSyncCount: number;
          skippedDisabledCount: number;
          failedCount: number;
          results: Array<{
            deviceId: number;
            machineNo: number;
            deviceName: string;
            ipAddress: string;
            outcome: 'SYNCED' | 'SKIPPED_IN_SYNC' | 'SKIPPED_DISABLED' | 'FAILED';
            timeBeforeBkk: string | null;
            timeAfterBkk: string | null;
            offsetBeforeSeconds: number | null;
            offsetAfterSeconds: number | null;
            errorCode: string | null;
            messageTh: string;
          }>;
        }>('/scanners/time/sync-all', {
          method: 'POST',
          body: JSON.stringify({
            acknowledgeBackwardAdjustment: true,
            onlyDrifted: true,
            deviceIds: targetIds,
          }),
        });

        setSyncConfirmModal(null);
        await loadOverview(false);
        setLastBulkBanner({
          type: 'SYNC_ALL',
          title: 'ผลการปรับเวลาเครื่องสแกนแบบกลุ่ม',
          totalDevices: res.totalDevices,
          successCount: res.syncedCount,
          failedCount: res.failedCount,
          skippedCount: res.skippedInSyncCount + res.skippedDisabledCount,
          details: (res.results || []).map((r) => ({
            machineNo: r.machineNo,
            deviceName: r.deviceName,
            ok: r.outcome === 'SYNCED' || r.outcome === 'SKIPPED_IN_SYNC',
            message: r.messageTh,
          })),
        });

        if (res.failedCount > 0) {
          toast.showError(
            'ปรับเวลาเสร็จสิ้นบางส่วน',
            `ปรับสำเร็จ ${res.syncedCount} เครื่อง · ไม่สำเร็จ ${res.failedCount} เครื่อง`
          );
        } else {
          toast.showSuccess(
            'ปรับเวลาเครื่องสแกนสำเร็จ',
            `ปรับเวลาและอ่านค่ายืนยันสำเร็จ ${res.syncedCount} เครื่อง`
          );
        }
      }
    } catch (err) {
      const msg =
        err instanceof ApiClientError ? err.message : 'ไม่สามารถปรับเวลาเครื่องสแกนได้';
      setSyncModalError(msg);
      await loadOverview(false);
      toast.showError('ปรับเวลาเครื่องสแกนไม่สำเร็จ', msg);
    } finally {
      setSyncingOperation(false);
      setSyncingDeviceId(null);
    }
  }

  return (
    <div className="divide-y divide-[var(--iw-border)]">
      {/* =====================================================================
          1. ส่วนบน: สถานะเวลาของ Server อ้างอิง (Server Time Trust Banner)
         ===================================================================== */}
      <div className="p-5 sm:p-6 space-y-4 bg-[var(--iw-surface-2)]">
        <SectionHeader
          kicker="เวลาอ้างอิงมาตรฐาน (Server Reference Clock)"
          title="ตรวจสอบและปรับเวลาเครื่องสแกนลายนิ้วมือ"
          subtitle="เปรียบเทียบและตั้งเวลาเครื่องสแกนให้ตรงกับเวลา Server ของโรงพยาบาลผ่านโปรแกรม ScannerTimeCli.exe (Read → Compare → Set → Verify)"
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={anyOperationBusy}
                onClick={handleCheckAllDevices}
                className="ent-btn-secondary"
              >
                <RefreshCw className={`w-4 h-4 ${checkingAll ? 'animate-spin' : ''}`} />
                <span>
                  {checkingAll ? 'กำลังตรวจสอบทุกเครื่อง...' : 'ตรวจสอบเวลาทุกเครื่อง'}
                </span>
              </button>

              {isAdmin && (
                <button
                  type="button"
                  disabled={
                    anyOperationBusy ||
                    !serverTrusted ||
                    strictlyDriftedDevices.length === 0
                  }
                  onClick={handleOpenBulkSyncConfirm}
                  className="ent-btn-primary"
                  title={
                    !serverTrusted
                      ? 'ไม่สามารถปรับเวลาได้เนื่องจากสถานะเวลาของ Server ยังไม่น่าเชื่อถือ'
                      : strictlyDriftedDevices.length === 0
                        ? 'กรุณาตรวจสอบเวลาเครื่องสแกนก่อน หรือทุกเครื่องมีเวลาตรงกับ Server แล้ว'
                        : `ปรับเวลาเครื่องสแกนที่คลาดเคลื่อน (${strictlyDriftedDevices.length.toLocaleString('th-TH')} เครื่อง)`
                  }
                >
                  <Wrench className="w-4 h-4" />
                  <span>
                    ปรับเวลาทุกเครื่องที่คลาดเคลื่อน
                    {strictlyDriftedDevices.length > 0
                      ? ` (${strictlyDriftedDevices.length.toLocaleString('th-TH')})`
                      : ''}
                  </span>
                </button>
              )}
            </div>
          }
        />

        {/* Server Time Trust Info Card */}
        <div className="p-4 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)] grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="space-y-1">
            <div className="text-[12px] font-semibold text-[var(--iw-text-muted)]">
              เวลาปัจจุบันของ Server
            </div>
            <div className="font-mono text-[16px] font-bold text-[var(--iw-text)] tabular-nums">
              {serverTimeStatus?.serverTimeBkk || '-'}
            </div>
            <div className="text-[12px] text-[var(--iw-primary-deep)] font-medium">
              เขตเวลา: {serverTimeStatus?.timezone || 'Asia/Bangkok (UTC+07:00)'}
            </div>
          </div>

          <div className="space-y-1">
            <div className="text-[12px] font-semibold text-[var(--iw-text-muted)]">
              สถานะ Windows Time Sync (w32time)
            </div>
            <div className="flex items-center gap-2">
              {serverTrusted ? (
                <StatusBadge
                  tone="success"
                  label="เวลาของ Server ปกติและพร้อมใช้อ้างอิง"
                  compact
                />
              ) : (
                <StatusBadge
                  tone="danger"
                  label="ระงับการปรับเวลา (Server Time Untrusted)"
                  compact
                />
              )}
            </div>
            <div className="text-[12px] text-[var(--iw-text-muted)]">
              แหล่งเวลา: <span className="font-mono text-[var(--iw-text)]">{serverTimeStatus?.timeSource || '-'}</span>
            </div>
          </div>

          <div className="space-y-1">
            <div className="text-[12px] font-semibold text-[var(--iw-text-muted)]">
              โปรแกรมจัดการเวลาแยกเฉพาะ
            </div>
            <div className="font-mono text-[13.5px] font-bold text-[var(--iw-primary-deep)]">
              ScannerTimeCli.exe (.NET 10 x86)
            </div>
            <div className="text-[12px] text-[var(--iw-text-muted)]">
              เกณฑ์ยอมรับความต่าง: ±{overview?.toleranceSeconds ?? 5} วินาที
            </div>
          </div>

          <div className="space-y-1">
            <div className="text-[12px] font-semibold text-[var(--iw-text-muted)]">
              ตรวจสอบสถานะล่าสุด
            </div>
            <div className="font-mono text-[13.5px] font-semibold text-[var(--iw-text)] tabular-nums">
              {serverTimeStatus?.checkedAtBkk
                ? formatThaiDateTime(serverTimeStatus.checkedAtBkk)
                : 'ยังไม่ได้ตรวจสอบ'}
            </div>
            <div className="text-[12px] text-[var(--iw-text-muted)]">
              {isAdmin
                ? 'สิทธิ์ของคุณ (ADMIN): ตรวจสอบและปรับเวลาได้'
                : 'สิทธิ์ของคุณ (RESPONSIBLE_STAFF): ตรวจสอบเวลาอย่างเดียว'}
            </div>
          </div>
        </div>

        {/* Untrusted Server Time Warning Banner */}
        {serverTimeStatus && !serverTimeStatus.trustedForScannerTimeSync && (
          <div className="p-4 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/30 text-[var(--iw-danger-fg)] flex items-start gap-3">
            <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
            <div className="space-y-1 text-[13.5px]">
              <div className="font-bold">
                ระงับการปรับเวลาเครื่องสแกนชั่วคราว เนื่องจากสถานะเวลาของ Server ไม่ผ่านเกณฑ์ความปลอดภัย
              </div>
              <div>
                {serverTimeStatus.warningMessageTh ||
                  'กรุณาตรวจสอบบริการ Windows Time (w32time) และเขตเวลา Asia/Bangkok บนเครื่อง Server ก่อนปรับเวลาเครื่องสแกน (ยังสามารถกดอ่านเวลาเครื่องสแกนแบบ Read-Only ได้)'}
              </div>
            </div>
          </div>
        )}

        {error && (
          <div className="p-4 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/30 text-[var(--iw-danger-fg)] flex items-center justify-between gap-3 text-[13.5px]">
            <div className="flex items-center gap-2.5 font-medium">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => loadOverview(true)}
              className="text-[12.5px] font-semibold underline shrink-0 cursor-pointer"
            >
              ลองใหม่
            </button>
          </div>
        )}
      </div>

      {/* =====================================================================
          2. การ์ดสรุปสถานะเวลาเครื่องสแกน 5 การ์ด + 5-Stage Scanner Time Workflow
         ===================================================================== */}
      <div className="p-5 sm:p-6 space-y-5">
        <div className="iw-surface-layered px-4 py-3 flex flex-wrap items-center justify-between gap-2.5">
          <LiveStatusIndicator
            state={
              checkingAll || checkingDeviceId !== null || syncingOperation || syncingDeviceId !== null
                ? 'active'
                : summary.unreachableCount > 0
                  ? 'error'
                  : summary.driftedCount > 0
                    ? 'paused'
                    : summary.inSyncCount > 0
                      ? 'live'
                      : 'idle'
            }
            label={
              syncingOperation || syncingDeviceId !== null
                ? 'กำลังปรับและยืนยันเวลาเครื่องสแกน'
                : checkingAll || checkingDeviceId !== null
                  ? 'กำลังอ่านเวลาเครื่องสแกน'
                  : summary.driftedCount > 0
                    ? `พบเวลาคลาดเคลื่อน ${summary.driftedCount.toLocaleString('th-TH')} เครื่อง`
                    : summary.inSyncCount > 0
                      ? `เวลาตรงกัน ${summary.inSyncCount.toLocaleString('th-TH')}/${summary.totalDevices.toLocaleString('th-TH')} เครื่อง`
                      : 'รอตรวจสอบเวลาเครื่องสแกน'
            }
            detail={`เกณฑ์คลาดเคลื่อน ±${overview?.toleranceSeconds ?? 5} วินาที`}
            testId="scanner-time-live-indicator"
          />
          <StatusBadge
            tone="brand"
            compact
            label="Automation Clock Check: Read-Only · ห้ามปรับเวลาอัตโนมัติ (ต้องยืนยันโดยผู้ดูแลระบบ)"
          />
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-4">
          <AnimatedMetricCard
            label="เครื่องสแกนทั้งหมด"
            numericValue={summary.totalDevices}
            unit="เครื่อง"
            subtitle="ในทะเบียน scanner_devices"
            tone="default"
            icon={<Radio className="w-4.5 h-4.5" />}
          />
          <AnimatedMetricCard
            label="เวลาใกล้เคียง Server"
            numericValue={summary.inSyncCount}
            unit="เครื่อง"
            subtitle={`คลาดเคลื่อนไม่เกิน ±${overview?.toleranceSeconds ?? 5} วินาที`}
            tone="success"
            icon={<CheckCircle2 className="w-4.5 h-4.5" />}
          />
          <AnimatedMetricCard
            label="เวลาคลาดเคลื่อน"
            numericValue={summary.driftedCount}
            unit="เครื่อง"
            subtitle={`เกินเกณฑ์ ±${overview?.toleranceSeconds ?? 5} วินาที`}
            tone={summary.driftedCount > 0 ? 'warning' : 'default'}
            icon={<AlertTriangle className="w-4.5 h-4.5" />}
          />
          <AnimatedMetricCard
            label="เชื่อมต่อไม่ได้"
            numericValue={summary.unreachableCount}
            unit="เครื่อง"
            subtitle="ออฟไลน์หรือเครือข่ายขัดข้อง"
            tone={summary.unreachableCount > 0 ? 'danger' : 'default'}
            icon={<XCircle className="w-4.5 h-4.5" />}
          />
          <AnimatedMetricCard
            label="ยังไม่ได้ตรวจสอบ"
            numericValue={summary.uncheckedCount}
            unit="เครื่อง"
            subtitle="กดตรวจสอบเวลาเพื่ออ่านค่าจริง"
            tone="default"
            icon={<HelpCircle className="w-4.5 h-4.5" />}
          />
        </div>

        {/* 5-Stage Scanner Time Workflow Indicator (Read -> Compare -> Confirm -> Set -> Verify) */}
        {(() => {
          const isReading = checkingAll || checkingDeviceId !== null;
          const isConfirming = Boolean(syncConfirmModal);
          const isSetting = syncingOperation || syncingDeviceId !== null;
          const hasVerifiedResult = Boolean(
            lastBulkBanner &&
              (lastBulkBanner.type === 'SINGLE_SYNC' || lastBulkBanner.type === 'SYNC_ALL') &&
              lastBulkBanner.successCount > 0
          );
          const hasCompared = devices.some((d) => d.status !== 'UNCHECKED');

          const timeStages: WorkflowStageItem[] = [
            {
              id: 'read',
              title: '1. Read Time',
              description: 'อ่านเวลาเครื่องผ่าน ScannerTimeCli.exe',
              status: isReading ? 'active' : hasCompared ? 'completed' : 'idle',
            },
            {
              id: 'compare',
              title: '2. Compare',
              description: 'เทียบกับเวลา Server (Asia/Bangkok)',
              status: isReading ? 'pending' : hasCompared ? 'completed' : 'idle',
            },
            {
              id: 'confirm',
              title: '3. Human Confirm',
              description: 'ผู้ดูแลระบบตรวจสอบและยืนยัน',
              status: isConfirming
                ? 'active'
                : isSetting || hasVerifiedResult
                  ? 'completed'
                  : 'idle',
            },
            {
              id: 'set',
              title: '4. Set Time',
              description: 'เขียนเวลาใหม่ลงเครื่องสแกน',
              status: isSetting ? 'active' : hasVerifiedResult ? 'completed' : 'idle',
            },
            {
              id: 'verify',
              title: '5. Verify Read-Back',
              description: 'อ่านกลับเพื่อยืนยันความถูกต้อง',
              status: isSetting ? 'pending' : hasVerifiedResult ? 'completed' : 'idle',
            },
          ];

          return (
            <WorkflowPipeline
              title="Scanner Time Workflow — ขั้นตอนตรวจและปรับเวลาเครื่องสแกนอย่างปลอดภัย"
              subtitle="แยกการทำงานผ่าน ScannerTimeCli.exe ออกจาก ScannerSyncCli.exe และบังคับยืนยันโดยมนุษย์ก่อนปรับเวลา"
              stages={timeStages}
              statusBadge={
                <StatusBadge
                  tone={isSetting || isReading ? 'brand' : hasVerifiedResult ? 'success' : 'info'}
                  label={
                    isSetting
                      ? 'กำลังปรับและตรวจยืนยัน'
                      : isReading
                        ? 'กำลังอ่านเวลาเครื่อง'
                        : isConfirming
                          ? 'รอยืนยันโดยผู้ดูแลระบบ'
                          : 'ScannerTimeCli.exe Ready'
                  }
                  compact
                />
              }
              testId="scanner-time-5stage-workflow"
            />
          );
        })()}

        {/* Last Bulk Operation Result Banner */}
        {lastBulkBanner && (
          <div className="p-4 rounded-xl border border-[var(--iw-border-strong)] bg-[var(--iw-surface-2)] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[var(--iw-primary-deep)]" />
                <span className="font-bold text-[14px] text-[var(--iw-text)]">
                  {lastBulkBanner.title}
                </span>
              </div>
              <div className="flex items-center gap-3 text-[12.5px] font-mono tabular-nums">
                <span className="text-[var(--iw-text)]">
                  ทั้งหมด <strong>{lastBulkBanner.totalDevices.toLocaleString('th-TH')}</strong> เครื่อง
                </span>
                <span className="text-[var(--iw-success-fg)]">
                  สำเร็จ <strong>{lastBulkBanner.successCount.toLocaleString('th-TH')}</strong>
                </span>
                {lastBulkBanner.skippedCount > 0 && (
                  <span className="text-[var(--iw-text-muted)]">
                    ข้าม <strong>{lastBulkBanner.skippedCount.toLocaleString('th-TH')}</strong>
                  </span>
                )}
                {lastBulkBanner.failedCount > 0 && (
                  <span className="text-[var(--iw-danger-fg)]">
                    ไม่สำเร็จ <strong>{lastBulkBanner.failedCount.toLocaleString('th-TH')}</strong>
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setLastBulkBanner(null)}
                  className="text-[var(--iw-primary)] hover:text-[var(--iw-primary-deep)] font-sans font-semibold underline cursor-pointer ml-2"
                >
                  ซ่อนสรุปผล
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              {lastBulkBanner.details.map((item) => (
                <div
                  key={item.machineNo}
                  className={`p-3 rounded-lg border text-[12.5px] ${
                    item.ok
                      ? 'bg-[var(--iw-surface)] border-[var(--iw-border)] text-[var(--iw-text)]'
                      : 'bg-[var(--iw-danger-soft)] border-[var(--iw-danger)]/30 text-[var(--iw-danger-fg)]'
                  }`}
                >
                  <div className="font-bold">
                    เครื่อง #{item.machineNo} · {item.deviceName}
                  </div>
                  <div className="mt-0.5 text-[12px] opacity-90">{item.message}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ===================================================================
            3. รายการเครื่องสแกนและสถานะเวลา (Card View Default + Optional Table View)
           =================================================================== */}
        <div className="space-y-3" data-testid="scanner-time-devices-section">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[13px] font-semibold text-[var(--iw-text)]">
              รายการเครื่องสแกนทั้งหมด ({devices.length.toLocaleString('th-TH')} เครื่อง)
              <span className="ml-2 text-[12px] font-normal text-[var(--iw-text-secondary)]">
                · แยกสถานะ "การเปิดใช้งาน" และ "สถานะเครือข่าย (ออนไลน์/ออฟไลน์)" ชัดเจน
              </span>
            </div>

            <div
              className="inline-flex items-center p-1 rounded-lg bg-[var(--iw-primary-soft)] border border-[var(--iw-border)]"
              role="group"
              aria-label="เลือกรูปแบบการแสดงผลเครื่องสแกน"
            >
              <button
                type="button"
                data-testid="scanner-view-card-btn"
                aria-pressed={viewMode === 'card'}
                onClick={() => handleChangeViewMode('card')}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-[12.5px] font-semibold transition-colors cursor-pointer ${
                  viewMode === 'card'
                    ? 'bg-[var(--iw-surface)] text-[var(--iw-primary-deep)] shadow-xs'
                    : 'text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)]'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" aria-hidden="true" />
                <span>มุมมองการ์ด (แนะนำ)</span>
              </button>
              <button
                type="button"
                data-testid="scanner-view-table-btn"
                aria-pressed={viewMode === 'table'}
                onClick={() => handleChangeViewMode('table')}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-[12.5px] font-semibold transition-colors cursor-pointer ${
                  viewMode === 'table'
                    ? 'bg-[var(--iw-surface)] text-[var(--iw-primary-deep)] shadow-xs'
                    : 'text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)]'
                }`}
              >
                <TableIcon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>มุมมองตาราง</span>
              </button>
            </div>
          </div>

          {viewMode === 'card' ? (
            <div data-testid="scanner-card-grid">
              {loading ? (
                <div className="his-surface p-4">
                  <TableLoadingSkeleton rows={3} cols={3} />
                </div>
              ) : devices.length === 0 ? (
                <div className="his-surface p-8 text-center text-[13.5px] text-[var(--iw-text-secondary)]">
                  ยังไม่มีเครื่องสแกนที่ลงทะเบียนในระบบ
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {devices.map((d) => {
                    const timeBadge = getTimeStatusBadgeProps(d.status);
                    const reachBadge = getReachabilityBadgeProps(d);
                    const formattedOffset = formatThaiTimeOffset(d.offsetSeconds, {
                      status: d.status,
                      toleranceSeconds: overview?.toleranceSeconds,
                    });
                    const rawSignedSec = formatRawSignedSeconds(d.offsetSeconds);
                    const isCheckingThis = checkingDeviceId === d.deviceId;
                    const isSyncingThis = syncingDeviceId === d.deviceId;

                    return (
                      <article
                        key={d.deviceId}
                        data-testid={`scanner-card-${d.deviceId}`}
                        className="his-surface p-4 flex flex-col justify-between gap-3.5 min-w-0"
                      >
                        <div className="space-y-2.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-bold text-[15px] text-[var(--iw-text)] truncate">
                                เครื่อง #{d.machineNo} · {d.deviceName}
                              </div>
                              <div className="font-mono text-[12px] text-[var(--iw-text-secondary)] tabular-nums truncate mt-0.5">
                                {d.ipAddress}:{d.devicePort} · {d.locationName}
                              </div>
                            </div>
                          </div>

                          {/* Distinct Enablement + Online/Reachability + Time Sync Badges */}
                          <div className="flex flex-wrap items-center gap-1.5" data-testid={`scanner-badges-${d.deviceId}`}>
                            <StatusBadge
                              tone={d.isEnabled ? 'info' : 'neutral'}
                              label={d.isEnabled ? 'เปิดใช้งาน' : 'ปิดใช้งานเครื่อง'}
                              compact
                            />
                            <StatusBadge
                              tone={reachBadge.tone}
                              label={reachBadge.label}
                              icon={
                                reachBadge.online === true ? (
                                  <Wifi className="w-3 h-3 shrink-0" aria-hidden="true" />
                                ) : reachBadge.online === false ? (
                                  <WifiOff className="w-3 h-3 shrink-0" aria-hidden="true" />
                                ) : undefined
                              }
                              compact
                            />
                            <StatusBadge tone={timeBadge.tone} label={timeBadge.label} compact />
                          </div>

                          {/* Clock Comparison Box */}
                          <div className="grid grid-cols-2 gap-2.5 p-3 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)] text-[12.5px]">
                            <div className="min-w-0">
                              <div className="text-[11.5px] text-[var(--iw-text-secondary)]">
                                เวลาเครื่องสแกน
                              </div>
                              <div className="font-mono font-bold text-[var(--iw-text)] tabular-nums mt-0.5 truncate">
                                {d.scannerTimeBkk || '-'}
                              </div>
                            </div>
                            <div className="min-w-0">
                              <div className="text-[11.5px] text-[var(--iw-text-secondary)]">
                                เวลาอ้างอิง Server
                              </div>
                              <div className="font-mono font-semibold text-[var(--iw-primary-deep)] tabular-nums mt-0.5 truncate">
                                {d.serverTimeBkk || '-'}
                              </div>
                            </div>
                            <div className="col-span-2 pt-2 border-t border-[var(--iw-border)] space-y-1">
                              <div className="text-[11.5px] text-[var(--iw-text-secondary)]">
                                ความต่างของเวลาเทียบกับ Server
                              </div>
                              <div
                                data-testid={`scanner-offset-${d.deviceId}`}
                                className={`font-semibold text-[13px] tabular-nums ${
                                  d.status === 'HIGH_DRIFT' || d.status === 'UNREACHABLE'
                                    ? 'text-[var(--iw-danger-fg)]'
                                    : d.status === 'SLIGHT_DRIFT'
                                      ? 'text-[var(--iw-warning-fg)]'
                                      : d.status === 'IN_SYNC'
                                        ? 'text-[var(--iw-success-fg)]'
                                        : 'text-[var(--iw-text-secondary)]'
                                }`}
                              >
                                {formattedOffset}
                                {rawSignedSec && d.status !== 'UNREACHABLE' && d.status !== 'DISABLED' && (
                                  <span className="ml-1.5 font-mono text-[11.5px] opacity-80">
                                    ({rawSignedSec})
                                  </span>
                                )}
                              </div>
                              {typeof d.offsetSeconds === 'number' && d.offsetSeconds > 0 && (
                                <div className="text-[11.5px] text-[var(--iw-warning-fg)] font-medium">
                                  การปรับเวลาจะย้อนเวลาเครื่องกลับให้ตรง Server
                                </div>
                              )}
                            </div>
                          </div>

                          {d.lastErrorMessageTh && (
                            <div className="p-2.5 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 text-[12px] text-[var(--iw-danger-fg)] font-medium break-words">
                              สาเหตุ: {d.lastErrorMessageTh}
                            </div>
                          )}

                          <div className="grid grid-cols-2 gap-2 text-[11.5px] text-[var(--iw-text-secondary)]">
                            <div className="truncate">
                              ตรวจล่าสุด:{' '}
                              <span className="font-mono text-[var(--iw-text)] tabular-nums">
                                {d.lastCheckedAtBkk ? formatThaiDateTime(d.lastCheckedAtBkk) : '-'}
                              </span>
                            </div>
                            <div className="truncate text-right">
                              ปรับล่าสุด:{' '}
                              <span className="font-mono text-[var(--iw-primary-deep)] tabular-nums">
                                {d.lastSyncedAtBkk ? formatThaiDateTime(d.lastSyncedAtBkk) : '-'}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[var(--iw-border)]">
                          <button
                            type="button"
                            data-testid={`scanner-check-btn-${d.deviceId}`}
                            disabled={anyOperationBusy || !d.isEnabled}
                            onClick={() => handleCheckSingleDevice(d)}
                            className="ent-btn-secondary h-8 px-3 text-[12.5px]"
                          >
                            {isCheckingThis ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--iw-primary)]" />
                            ) : (
                              <Clock className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                            )}
                            <span>{isCheckingThis ? 'กำลังอ่านเวลา...' : 'ตรวจเวลา'}</span>
                          </button>

                          {isAdmin && (
                            <button
                              type="button"
                              data-testid={`scanner-sync-btn-${d.deviceId}`}
                              disabled={anyOperationBusy || !d.isEnabled || !serverTrusted}
                              onClick={() => handleOpenSingleSyncConfirm(d)}
                              className="ent-btn-primary h-8 px-3 text-[12.5px]"
                              title={
                                !serverTrusted
                                  ? 'ระงับการปรับเวลาเนื่องจากเวลาของ Server ยังไม่น่าเชื่อถือ'
                                  : `ปรับตั้งเวลาเครื่อง #${d.machineNo} ให้ตรงกับเวลา Server`
                              }
                            >
                              {isSyncingThis ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Wrench className="w-3.5 h-3.5" />
                              )}
                              <span>{isSyncingThis ? 'กำลังปรับเวลา...' : 'ปรับเวลา'}</span>
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="ent-table-wrapper" data-testid="scanner-table-view">
              <div className="overflow-x-auto">
                <table className="ent-table">
                  <thead>
                    <tr>
                      <th>เครื่อง</th>
                      <th>ชื่อเครื่องสแกน · สถานที่</th>
                      <th>IP Address / Port</th>
                      <th>เปิดใช้งาน / เครือข่าย</th>
                      <th>เวลาเครื่องสแกน</th>
                      <th>เวลา Server</th>
                      <th>ความต่างของเวลา</th>
                      <th>สถานะเวลา</th>
                      <th>ตรวจสอบ / ปรับเวลาล่าสุด</th>
                      <th className="text-right sticky right-0 bg-[var(--iw-surface-2)] border-l border-[var(--iw-border)] z-10">
                        การดำเนินการ
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading ? (
                      <tr>
                        <td colSpan={10} className="p-4">
                          <TableLoadingSkeleton rows={3} cols={6} />
                        </td>
                      </tr>
                    ) : devices.length === 0 ? (
                      <TableEmptyState
                        colSpan={10}
                        title="ยังไม่มีเครื่องสแกนที่ลงทะเบียนในระบบ"
                      />
                    ) : (
                      devices.map((d) => {
                        const badge = getTimeStatusBadgeProps(d.status);
                        const reachBadge = getReachabilityBadgeProps(d);
                        const formattedOffset = formatThaiTimeOffset(d.offsetSeconds, {
                          status: d.status,
                          toleranceSeconds: overview?.toleranceSeconds,
                        });
                        const rawSignedSec = formatRawSignedSeconds(d.offsetSeconds);
                        const isCheckingThis = checkingDeviceId === d.deviceId;
                        const isSyncingThis = syncingDeviceId === d.deviceId;
                        return (
                          <tr key={d.deviceId}>
                            <td className="font-mono font-bold text-[var(--iw-primary-deep)] whitespace-nowrap tabular-nums">
                              #{d.machineNo}
                            </td>
                            <td>
                              <div className="font-semibold text-[var(--iw-text)]">{d.deviceName}</div>
                              <div className="text-[12px] text-[var(--iw-text-secondary)]">{d.locationName}</div>
                            </td>
                            <td className="font-mono text-[13px] text-[var(--iw-text)] whitespace-nowrap tabular-nums">
                              {d.ipAddress}:{d.devicePort}
                            </td>
                            <td className="whitespace-nowrap">
                              <div className="flex flex-col items-start gap-1">
                                <StatusBadge
                                  tone={d.isEnabled ? 'info' : 'neutral'}
                                  label={d.isEnabled ? 'เปิดใช้งาน' : 'ปิดใช้งานเครื่อง'}
                                  compact
                                />
                                <StatusBadge
                                  tone={reachBadge.tone}
                                  label={reachBadge.label}
                                  compact
                                />
                              </div>
                            </td>
                            <td className="font-mono text-[13px] font-bold text-[var(--iw-text)] whitespace-nowrap tabular-nums">
                              {d.scannerTimeBkk || '-'}
                            </td>
                            <td className="font-mono text-[13px] text-[var(--iw-primary-deep)] whitespace-nowrap tabular-nums">
                              {d.serverTimeBkk || '-'}
                            </td>
                            <td className="whitespace-nowrap">
                              <div
                                className={`font-semibold text-[13px] tabular-nums ${
                                  d.status === 'HIGH_DRIFT' || d.status === 'UNREACHABLE'
                                    ? 'text-[var(--iw-danger-fg)]'
                                    : d.status === 'SLIGHT_DRIFT'
                                      ? 'text-[var(--iw-warning-fg)]'
                                      : d.status === 'IN_SYNC'
                                        ? 'text-[var(--iw-success-fg)]'
                                        : 'text-[var(--iw-text-secondary)]'
                                }`}
                              >
                                {formattedOffset}
                              </div>
                              {rawSignedSec && d.status !== 'UNREACHABLE' && d.status !== 'DISABLED' && (
                                <div className="font-mono text-[11.5px] text-[var(--iw-text-secondary)] tabular-nums">
                                  ({rawSignedSec})
                                </div>
                              )}
                              {typeof d.offsetSeconds === 'number' && d.offsetSeconds > 0 && (
                                <div className="text-[11.5px] text-[var(--iw-warning-fg)] font-medium">
                                  ปรับเวลาจะย้อนเวลาเครื่องกลับ
                                </div>
                              )}
                            </td>
                            <td className="whitespace-nowrap">
                              <StatusBadge tone={badge.tone} label={badge.label} compact />
                              {d.lastErrorMessageTh && (
                                <div className="text-[11.5px] text-[var(--iw-danger-fg)] mt-1 max-w-[220px] truncate" title={d.lastErrorMessageTh}>
                                  {d.lastErrorMessageTh}
                                </div>
                              )}
                            </td>
                            <td className="text-[12px] text-[var(--iw-text-secondary)] whitespace-nowrap">
                              <div>
                                ตรวจ:{' '}
                                <span className="font-mono text-[var(--iw-text)] tabular-nums">
                                  {d.lastCheckedAtBkk
                                    ? formatThaiDateTime(d.lastCheckedAtBkk)
                                    : '-'}
                                </span>
                              </div>
                              <div>
                                ปรับ:{' '}
                                <span className="font-mono text-[var(--iw-primary-deep)] tabular-nums">
                                  {d.lastSyncedAtBkk
                                    ? formatThaiDateTime(d.lastSyncedAtBkk)
                                    : '-'}
                                </span>
                              </div>
                            </td>
                            <td className="text-right whitespace-nowrap sticky right-0 bg-[var(--iw-surface)] border-l border-[var(--iw-border)] z-10">
                              <div className="inline-flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  data-testid={`scanner-check-btn-${d.deviceId}`}
                                  disabled={anyOperationBusy || !d.isEnabled}
                                  onClick={() => handleCheckSingleDevice(d)}
                                  className="ent-btn-secondary h-8 px-3 text-[12.5px]"
                                >
                                  {isCheckingThis ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--iw-primary)]" />
                                  ) : (
                                    <Clock className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
                                  )}
                                  <span>{isCheckingThis ? 'กำลังอ่าน...' : 'ตรวจเวลา'}</span>
                                </button>

                                {isAdmin && (
                                  <button
                                    type="button"
                                    data-testid={`scanner-sync-btn-${d.deviceId}`}
                                    disabled={anyOperationBusy || !d.isEnabled || !serverTrusted}
                                    onClick={() => handleOpenSingleSyncConfirm(d)}
                                    className="ent-btn-primary h-8 px-3 text-[12.5px]"
                                    title={
                                      !serverTrusted
                                        ? 'ระงับการปรับเวลาเนื่องจากเวลาของ Server ยังไม่น่าเชื่อถือ'
                                        : `ปรับตั้งเวลาเครื่อง #${d.machineNo} ให้ตรงกับเวลา Server`
                                    }
                                  >
                                    {isSyncingThis ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <Wrench className="w-3.5 h-3.5" />
                                    )}
                                    <span>{isSyncingThis ? 'กำลังปรับ...' : 'ปรับเวลา'}</span>
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* =====================================================================
          4. ประวัติการตรวจสอบและปรับเวลา (Operation History from audit_logs)
         ===================================================================== */}
      <div className="p-5 sm:p-6 space-y-4">
        <SectionHeader
          kicker="บันทึกความปลอดภัย (Audit Trail)"
          title="ประวัติการตรวจสอบและปรับเวลาเครื่องสแกน"
          subtitle="บันทึกทุกคำสั่งตรวจสอบและปรับตั้งเวลาลงตาราง audit_logs พร้อมเวลาเครื่องสแกนก่อนปรับ หลังปรับ และผลการยืนยัน"
        />

        <div className="ent-table-wrapper overflow-x-auto">
          <table className="ent-table">
            <thead>
              <tr>
                <th>วันและเวลา</th>
                <th>ผู้ดำเนินการ</th>
                <th>กิจกรรม</th>
                <th>เครื่องเป้าหมาย</th>
                <th>ผลลัพธ์</th>
                <th>รายละเอียดเวลา (ก่อนปรับ → หลังปรับ)</th>
              </tr>
            </thead>
            <tbody>
              {!overview?.history || overview.history.length === 0 ? (
                <TableEmptyState
                  colSpan={6}
                  title="ยังไม่มีประวัติการตรวจสอบหรือปรับเวลาเครื่องสแกน"
                />
              ) : (
                overview.history.map((h) => {
                  const detail = h.detail || {};
                  const beforeBkk =
                    (detail.scannerTimeBeforeBkk as string) ||
                    (detail.scannerTimeBkk as string) ||
                    null;
                  const afterBkk = (detail.scannerTimeAfterBkk as string) || null;
                  const offsetSec =
                    typeof detail.offsetAfterSeconds === 'number'
                      ? detail.offsetAfterSeconds
                      : typeof detail.offsetSeconds === 'number'
                        ? detail.offsetSeconds
                        : null;

                  return (
                    <tr key={h.id}>
                      <td className="font-mono text-[12.5px] text-[var(--iw-text)] whitespace-nowrap tabular-nums">
                        {formatThaiDateTime(h.createdAt)}
                      </td>
                      <td className="whitespace-nowrap">
                        <span className="font-semibold text-[var(--iw-text)]">
                          {h.actorUsername}
                        </span>
                        <span className="text-[11.5px] text-[var(--iw-text-muted)] ml-1.5">
                          ({h.actorRole})
                        </span>
                      </td>
                      <td className="font-medium text-[var(--iw-text)]">
                        {getAuditActionLabelTh(h.action)}
                      </td>
                      <td className="font-mono text-[12.5px] text-[var(--iw-primary-deep)] whitespace-nowrap">
                        {h.targetId === 'ALL' ? 'ทุกเครื่อง' : `เครื่อง #${h.targetId}`}
                      </td>
                      <td className="whitespace-nowrap">
                        <StatusBadge
                          tone={
                            h.result === 'SUCCESS'
                              ? 'success'
                              : h.result === 'PARTIAL_SUCCESS'
                                ? 'warning'
                                : 'danger'
                          }
                          label={
                            h.result === 'SUCCESS'
                              ? 'สำเร็จ'
                              : h.result === 'PARTIAL_SUCCESS'
                                ? 'สำเร็จบางส่วน'
                                : h.result === 'DENIED'
                                  ? 'ถูกปฏิเสธสิทธิ์'
                                  : 'ไม่สำเร็จ'
                          }
                          compact
                        />
                      </td>
                      <td className="text-[12.5px] text-[var(--iw-text-muted)]">
                        {afterBkk ? (
                          <span className="font-mono text-[var(--iw-text)]">
                            {beforeBkk || '-'} →{' '}
                            <strong className="text-[var(--iw-success-fg)]">{afterBkk}</strong>
                            {offsetSec !== null ? ` (ต่าง ${offsetSec} วินาที)` : ''}
                          </span>
                        ) : beforeBkk ? (
                          <span className="font-mono text-[var(--iw-text)]">
                            เวลาเครื่อง: {beforeBkk}
                            {offsetSec !== null ? ` (ต่าง ${offsetSec} วินาที)` : ''}
                          </span>
                        ) : h.errorCode ? (
                          <span className="text-[var(--iw-danger-fg)] font-medium">
                            {h.errorCode}
                          </span>
                        ) : (
                          <span>
                            {typeof detail.checkedCount === 'number'
                              ? `ตรวจสำเร็จ ${Number(detail.checkedCount).toLocaleString('th-TH')}/${Number(detail.totalDevices).toLocaleString('th-TH')} เครื่อง`
                              : typeof detail.syncedCount === 'number'
                                ? `ปรับเวลาสำเร็จ ${Number(detail.syncedCount).toLocaleString('th-TH')}/${Number(detail.totalDevices).toLocaleString('th-TH')} เครื่อง`
                                : 'บันทึกเรียบร้อย'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* =====================================================================
          5. Confirmation Modal ก่อนปรับเวลาเครื่องสแกน (Single & Bulk)
         ===================================================================== */}
      <SharedModal
        open={Boolean(syncConfirmModal)}
        onClose={() => {
          if (!syncingOperation) setSyncConfirmModal(null);
        }}
        title={
          syncConfirmModal?.mode === 'SINGLE'
            ? `ยืนยันการปรับตั้งเวลาเครื่องสแกน #${syncConfirmModal.targetDevices[0]?.machineNo}`
            : `ยืนยันการปรับตั้งเวลาเครื่องสแกนที่คลาดเคลื่อน (${(syncConfirmModal?.targetDevices.length || 0).toLocaleString('th-TH')} เครื่อง)`
        }
        subtitle="ระบบจะอ่านเวลาปัจจุบันของเครื่อง ตั้งเวลาใหม่ตามเวลา Server (Asia/Bangkok) และอ่านค่ากลับเพื่อยืนยันผลทันที"
        maxWidthClass="max-w-xl"
        footer={
          <div className="flex items-center justify-end gap-2.5 w-full">
            <button
              type="button"
              disabled={syncingOperation}
              onClick={() => setSyncConfirmModal(null)}
              className="ent-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="button"
              disabled={
                syncingOperation ||
                (modalRequiresBackwardWarning && !backwardAcknowledged)
              }
              onClick={handleExecuteConfirmedSync}
              className="ent-btn-primary"
            >
              {syncingOperation ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>กำลังตั้งเวลาและอ่านค่ายืนยัน...</span>
                </>
              ) : (
                <>
                  <Wrench className="w-4 h-4" />
                  <span>ยืนยันการปรับตั้งเวลาเครื่องสแกน</span>
                </>
              )}
            </button>
          </div>
        }
      >
        {syncConfirmModal && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-2 text-[13px]">
              <div className="flex items-center justify-between">
                <span className="text-[var(--iw-text-muted)]">เวลาอ้างอิงของ Server (Asia/Bangkok):</span>
                <span className="font-mono font-bold text-[var(--iw-primary-deep)]">
                  {serverTimeStatus?.serverTimeBkk || '-'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--iw-text-muted)]">เกณฑ์ตรวจสอบหลังตั้งเวลา (Read-back Verify):</span>
                <span className="font-mono font-semibold text-[var(--iw-success-fg)]">
                  ไม่เกิน ±{overview?.toleranceSeconds ?? 5} วินาที
                </span>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-[13px] font-bold text-[var(--iw-text)]">
                เครื่องสแกนเป้าหมาย ({syncConfirmModal.targetDevices.length.toLocaleString('th-TH')} เครื่อง):
              </div>
              <div className="max-h-56 overflow-y-auto divide-y divide-[var(--iw-border)] border border-[var(--iw-border)] rounded-xl bg-[var(--iw-surface)]">
                {syncConfirmModal.targetDevices.map((d) => {
                  const modalOffsetTh = formatThaiTimeOffset(d.offsetSeconds, {
                    status: d.status,
                    toleranceSeconds: overview?.toleranceSeconds,
                  });
                  const modalRawSec = formatRawSignedSeconds(d.offsetSeconds);
                  return (
                    <div key={d.deviceId} className="p-3 text-[12.5px] space-y-1">
                      <div className="flex items-center justify-between font-bold text-[var(--iw-text)]">
                        <span>
                          เครื่อง #{d.machineNo} · {d.deviceName}
                        </span>
                        <span className="font-mono text-[var(--iw-text-muted)] tabular-nums">
                          {d.ipAddress}:{d.devicePort}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                        <span className="text-[var(--iw-text-muted)]">
                          เวลาเครื่องปัจจุบัน:{' '}
                          <strong className="font-mono text-[var(--iw-text)] tabular-nums">
                            {d.scannerTimeBkk || 'ยังไม่ได้อ่านค่า'}
                          </strong>
                        </span>
                        <span
                          className={`font-semibold tabular-nums ${
                            typeof d.offsetSeconds === 'number' && d.offsetSeconds > 0
                              ? 'text-[var(--iw-warning-fg)]'
                              : 'text-[var(--iw-danger-fg)]'
                          }`}
                        >
                          {modalOffsetTh}
                          {modalRawSec ? ` (${modalRawSec})` : ''}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {modalRequiresBackwardWarning && (
              <div className="p-4 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/40 space-y-3">
                <div className="flex items-start gap-2.5 text-[var(--iw-warning-fg)] text-[13px]">
                  <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="font-bold">
                      คำเตือนสำคัญ: พบเครื่องสแกนที่เวลาเดินเร็วกว่า Server (การปรับเวลาจะย้อนเวลาเครื่องสแกนกลับ)
                    </div>
                    <div>
                      การปรับเวลาเครื่องสแกนย้อนหลังจะมีผลเฉพาะเหตุการณ์สแกนใหม่ที่จะเกิดขึ้นหลังจากนี้เท่านั้น ข้อมูลสแกนเดิมในตาราง{' '}
                      <code className="font-mono font-bold">raw_scans</code>{' '}
                      จะไม่ถูกแก้ไข แต่การสแกนที่เกิดขึ้นทันทีหลังย้อนเวลาจะมี Timestamp ตามเวลาที่ปรับใหม่
                    </div>
                  </div>
                </div>

                <label className="flex items-start gap-2.5 pt-2 border-t border-[var(--iw-warning)]/25 cursor-pointer select-none text-[13px] font-semibold text-[var(--iw-text)]">
                  <input
                    type="checkbox"
                    checked={backwardAcknowledged}
                    onChange={(e) => setBackwardAcknowledged(e.target.checked)}
                    className="mt-0.5 w-4 h-4 accent-[var(--iw-primary)]"
                  />
                  <span>
                    ข้าพเจ้ารับทราบว่าการปรับครั้งนี้จะย้อนเวลาเครื่องสแกนที่เดินเร็วกว่า Server กลับมาให้ตรงกับเวลา Server มาตรฐาน
                  </span>
                </label>
              </div>
            )}

            <div className="p-3 rounded-lg bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/30 text-[12.5px] text-[var(--iw-success-fg)] flex items-start gap-2">
              <Info className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                การปรับเวลาเครื่องสแกนจะไม่แก้ไขหรือลบข้อมูลสแกนต้นฉบับ (raw_scans) และไม่คำนวณสรุปเวลาทำงานย้อนหลัง
              </span>
            </div>

            {syncModalError && (
              <div className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/30 text-[12.5px] text-[var(--iw-danger-fg)] font-medium">
                {syncModalError}
              </div>
            )}
          </div>
        )}
      </SharedModal>
    </div>
  );
}
