/**
 * ============================================================================
 * SAM-DEV V1.4 — Universal Update 3-Mode Selector & 21-Step Lifecycle Panel
 * ไฟล์: frontend/src/components/deployment/UniversalUpdateModesPanel.tsx
 * ============================================================================
 * รองรับ 3 ช่องทางอัปเดตอย่างเป็นเอกภาพภายใต้ Update Engine เดียวกัน:
 * - Mode A: GitHub Release (ใช้ UI เดิมด้านล่างทั้งหมด)
 * - Mode B: Upload ZIP Release Package (ป้องกัน ZIP-Slip, ตรวจ Manifest + Detached Trust Anchor)
 * - Mode C: Local Package ใน <ApplicationRoot>\Update\Downloads
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  FolderArchive,
  GitBranch,
  HardDriveDownload,
  ListChecks,
  Loader2,
  RefreshCw,
  Rocket,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { apiRequest, ApiClientError } from '../../services/api.ts';
import { StatusBadge } from '../common/SharedComponents.tsx';

export type UpdateSourceMode = 'GITHUB_RELEASE' | 'ZIP_UPLOAD' | 'LOCAL_PACKAGE';

export function UniversalUpdateModesPanel({
  onQueuedJob,
}: {
  onQueuedJob?: (jobId: string) => void;
}) {
  const [selectedMode, setSelectedMode] = useState<UpdateSourceMode>('GITHUB_RELEASE');
  const [localCatalog, setLocalCatalog] = useState<{
    downloadsDir: string;
    policyDir: string;
    packages: Array<{
      fileName: string;
      sizeBytes: number;
      modifiedAt: string;
      hasDetachedTrustFile: boolean;
      sha256: string | null;
    }>;
  } | null>(null);
  const [steps21, setSteps21] = useState<Array<{ stepNumber: number; id: string; titleThai: string; phase: string }>>([]);
  const [show21Steps, setShow21Steps] = useState(false);

  const [loadingLocal, setLoadingLocal] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [installing, setInstalling] = useState(false);

  const [selectedFileName, setSelectedFileName] = useState('');
  const [inspectionResult, setInspectionResult] = useState<any>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [panelSuccess, setPanelSuccess] = useState<string | null>(null);
  const [confirmPassword, setConfirmPassword] = useState('');
  const [impactAcknowledged, setImpactAcknowledged] = useState(false);

  const loadLocalPackages = useCallback(async () => {
    setLoadingLocal(true);
    setPanelError(null);
    try {
      const res = await apiRequest<any>('/management/packages/local');
      setLocalCatalog({
        downloadsDir: res.downloadsDir,
        policyDir: res.policyDir,
        packages: res.packages || [],
      });
      if (Array.isArray(res.canonical21UpdateSteps)) {
        setSteps21(res.canonical21UpdateSteps);
      }
      if (!selectedFileName && res.packages?.length > 0) {
        setSelectedFileName(res.packages[0].fileName);
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        setPanelError(err.message);
      }
    } finally {
      setLoadingLocal(false);
    }
  }, [selectedFileName]);

  useEffect(() => {
    void loadLocalPackages();
  }, [loadLocalPackages]);

  async function handleInspectPackage(fileName: string, mode: 'ZIP_UPLOAD' | 'LOCAL_PACKAGE') {
    if (!fileName) return;
    setInspecting(true);
    setPanelError(null);
    setPanelSuccess(null);
    try {
      const res = await apiRequest<any>('/management/packages/inspect', {
        method: 'POST',
        body: JSON.stringify({ fileName, mode }),
      });
      setInspectionResult(res.inspection);
    } catch (err) {
      setInspectionResult(null);
      setPanelError(err instanceof ApiClientError ? err.message : 'ไม่สามารถตรวจสอบแพ็กเกจได้');
    } finally {
      setInspecting(false);
    }
  }

  async function handleZipFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setPanelError(null);
    setPanelSuccess(null);
    setInspectionResult(null);

    try {
      const arrayBuf = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      let binary = '';
      const chunkSize = 0x8000;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
      }
      const zipBase64 = btoa(binary);

      const res = await apiRequest<any>('/management/packages/upload', {
        method: 'POST',
        body: JSON.stringify({
          fileName: file.name,
          zipBase64,
        }),
      });
      setSelectedFileName(res.fileName);
      setInspectionResult(res.inspection);
      setPanelSuccess(`อัปโหลดและตรวจสอบแพ็กเกจ ${res.fileName} ผ่านเกณฑ์ความปลอดภัยครบถ้วน`);
      await loadLocalPackages();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setPanelError(err.message);
        if ((err.data as any)?.inspection) {
          setInspectionResult((err.data as any).inspection);
        }
      } else {
        setPanelError('เกิดข้อผิดพลาดระหว่างอัปโหลดไฟล์ .zip');
      }
    } finally {
      setUploading(false);
    }
  }

  async function handleQueueUniversalInstall() {
    if (!selectedFileName || !inspectionResult?.valid) return;
    if (!impactAcknowledged || !confirmPassword.trim()) {
      setPanelError('กรุณายืนยันผลกระทบและกรอกรหัสผ่าน ADMIN ก่อนส่งคำขอติดตั้ง');
      return;
    }
    setInstalling(true);
    setPanelError(null);
    setPanelSuccess(null);
    try {
      const res = await apiRequest<any>('/management/packages/request-install', {
        method: 'POST',
        body: JSON.stringify({
          fileName: selectedFileName,
          mode: selectedMode === 'ZIP_UPLOAD' ? 'ZIP_UPLOAD' : 'LOCAL_PACKAGE',
          confirmPassword,
          impactAcknowledged,
        }),
      });
      setConfirmPassword('');
      setImpactAcknowledged(false);
      setPanelSuccess(
        `ส่งคำขอติดตั้ง ${selectedFileName} เข้าสู่คิว Update Worker แล้ว (Job ID: ${res.jobId})`
      );
      if (res.jobId && onQueuedJob) {
        onQueuedJob(res.jobId);
      }
    } catch (err) {
      setPanelError(err instanceof ApiClientError ? err.message : 'ไม่สามารถส่งคำขอติดตั้งแพ็กเกจได้');
    } finally {
      setInstalling(false);
    }
  }

  return (
    <section
      aria-label="ช่องทางการอัปเดตมาตรฐาน SAM-DEV V1.4 (3 โหมด)"
      className="his-surface p-5 space-y-4"
      data-testid="universal-update-modes-panel"
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--iw-primary)]">
            SAM-DEV V1.4 · Universal Update Engine (3 Modes · 21 Steps · autoUpdate: false)
          </div>
          <h2 className="text-[15.5px] font-bold text-[var(--iw-text)]">
            เลือกช่องทางการอัปเดตแพ็กเกจระบบ (GitHub Release / Upload ZIP / Local Offline Package)
          </h2>
        </div>

        <button
          type="button"
          onClick={() => setShow21Steps((v) => !v)}
          className="ent-btn-secondary h-8 px-3 text-[12px] self-start lg:self-auto"
        >
          <ListChecks className="w-3.5 h-3.5 text-[var(--iw-primary)]" />
          <span>{show21Steps ? 'ซ่อน 21 ขั้นตอนมาตรฐาน' : `ดู 21 ขั้นตอนมาตรฐาน (${steps21.length || 21})`}</span>
        </button>
      </div>

      {/* Mode Switcher */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <button
          type="button"
          onClick={() => setSelectedMode('GITHUB_RELEASE')}
          data-testid="update-mode-github"
          className={`p-3.5 rounded-lg border text-left transition-all cursor-pointer space-y-1 ${
            selectedMode === 'GITHUB_RELEASE'
              ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] text-[var(--iw-primary-deep)]'
              : 'bg-[var(--iw-surface)] border-[var(--iw-border)] text-[var(--iw-text-secondary)]'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="font-bold text-[13.5px] flex items-center gap-1.5">
              <GitBranch className="w-4 h-4" />
              Mode A: GitHub Release
            </span>
            <StatusBadge tone={selectedMode === 'GITHUB_RELEASE' ? 'primary' : 'neutral'} compact>
              Online
            </StatusBadge>
          </div>
          <p className="text-[12px]">ตรวจสอบและอัปเดตจาก GitHub Release ผ่าน Policy ที่อนุมัติ</p>
        </button>

        <button
          type="button"
          onClick={() => setSelectedMode('ZIP_UPLOAD')}
          data-testid="update-mode-upload"
          className={`p-3.5 rounded-lg border text-left transition-all cursor-pointer space-y-1 ${
            selectedMode === 'ZIP_UPLOAD'
              ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] text-[var(--iw-primary-deep)]'
              : 'bg-[var(--iw-surface)] border-[var(--iw-border)] text-[var(--iw-text-secondary)]'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="font-bold text-[13.5px] flex items-center gap-1.5">
              <Upload className="w-4 h-4" />
              Mode B: Upload ZIP
            </span>
            <StatusBadge tone={selectedMode === 'ZIP_UPLOAD' ? 'primary' : 'neutral'} compact>
              Air-Gap
            </StatusBadge>
          </div>
          <p className="text-[12px]">อัปโหลด Release .zip พร้อมตรวจ ZIP-Slip & Detached Trust Anchor</p>
        </button>

        <button
          type="button"
          onClick={() => setSelectedMode('LOCAL_PACKAGE')}
          data-testid="update-mode-local"
          className={`p-3.5 rounded-lg border text-left transition-all cursor-pointer space-y-1 ${
            selectedMode === 'LOCAL_PACKAGE'
              ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] text-[var(--iw-primary-deep)]'
              : 'bg-[var(--iw-surface)] border-[var(--iw-border)] text-[var(--iw-text-secondary)]'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="font-bold text-[13.5px] flex items-center gap-1.5">
              <HardDriveDownload className="w-4 h-4" />
              Mode C: Local Package
            </span>
            <StatusBadge tone={selectedMode === 'LOCAL_PACKAGE' ? 'primary' : 'neutral'} compact>
              {localCatalog?.packages?.length ?? 0} ไฟล์
            </StatusBadge>
          </div>
          <p className="text-[12px]">เลือกแพ็กเกจ .zip ในโฟลเดอร์ Update\Downloads บน Server</p>
        </button>
      </div>

      {/* 21-Step Collapsible Pipeline */}
      {show21Steps && steps21.length > 0 && (
        <div className="p-4 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-2">
          <div className="text-[13px] font-bold text-[var(--iw-text)]">
            ลำดับขั้นตอนมาตรฐาน 21 ขั้นตอน (SAM-DEV V1.4 Universal Update Pipeline)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-[11.5px]">
            {steps21.map((st) => (
              <div
                key={st.id}
                className="p-2 rounded bg-[var(--iw-surface)] border border-[var(--iw-border)] flex items-start gap-2"
              >
                <span className="font-mono font-bold text-[var(--iw-primary)]">{String(st.stepNumber).padStart(2, '0')}</span>
                <span className="text-[var(--iw-text)]">{st.titleThai}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {panelError && (
        <div role="alert" className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/30 text-[var(--iw-danger-fg)] text-[13px] flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>{panelError}</span>
        </div>
      )}
      {panelSuccess && (
        <div className="p-3 rounded-lg bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/30 text-[var(--iw-success-fg)] text-[13px] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{panelSuccess}</span>
        </div>
      )}

      {/* Mode B: ZIP Upload */}
      {selectedMode === 'ZIP_UPLOAD' && (
        <div className="p-4 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-3">
          <div className="text-[13px] font-bold text-[var(--iw-text)]">
            อัปโหลดไฟล์แพ็กเกจ Release (.zip) — บังคับตรวจ Detached Trust Anchor ใน Update\Policy
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="ent-btn-secondary cursor-pointer">
              {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
              <span>{uploading ? 'กำลังตรวจสอบแพ็กเกจ...' : 'เลือกไฟล์ .zip เพื่อตรวจและอัปโหลด'}</span>
              <input
                type="file"
                accept=".zip"
                disabled={uploading}
                onChange={(e) => void handleZipFileSelected(e)}
                className="hidden"
              />
            </label>
            <span className="text-[12px] text-[var(--iw-text-secondary)]">
              ไฟล์จะต้องตรงกับ <code className="font-mono">approved-releases.json</code> หรือมีไฟล์ <code className="font-mono">.trust.json</code> ภายนอกที่เซ็น HMAC-SHA256 แล้ว
            </span>
          </div>
        </div>
      )}

      {/* Mode C: Local Update\Downloads */}
      {selectedMode === 'LOCAL_PACKAGE' && (
        <div className="p-4 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-[12.5px] text-[var(--iw-text)]">
              โฟลเดอร์แพ็กเกจ: <code className="font-mono font-semibold">{localCatalog?.downloadsDir || 'Update\\Downloads'}</code>
            </div>
            <button type="button" onClick={() => void loadLocalPackages()} disabled={loadingLocal} className="ent-btn-secondary h-8 px-3 text-[12px]">
              <RefreshCw className={`w-3.5 h-3.5 ${loadingLocal ? 'animate-spin' : ''}`} />
              <span>สแกนใหม่</span>
            </button>
          </div>
          <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-end">
            <div className="flex-1">
              <label htmlFor="local-pkg-select" className="ent-label">เลือกไฟล์แพ็กเกจ .zip ในเครื่อง</label>
              <select
                id="local-pkg-select"
                value={selectedFileName}
                onChange={(e) => setSelectedFileName(e.target.value)}
                className="ent-input w-full font-mono text-[12.5px]"
              >
                {(!localCatalog?.packages || localCatalog.packages.length === 0) && (
                  <option value="">ไม่พบไฟล์ .zip ใน Update\Downloads</option>
                )}
                {localCatalog?.packages.map((p) => (
                  <option key={p.fileName} value={p.fileName}>
                    {p.fileName} ({(p.sizeBytes / 1024).toFixed(1)} KB)
                    {p.hasDetachedTrustFile ? ' [มี .trust.json]' : ''}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              disabled={!selectedFileName || inspecting}
              onClick={() => void handleInspectPackage(selectedFileName, 'LOCAL_PACKAGE')}
              className="ent-btn-primary"
            >
              <FolderArchive className="w-4 h-4" />
              <span>{inspecting ? 'กำลังตรวจ...' : 'ตรวจสอบ Manifest & Trust'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Inspection Report & Install Execution for Mode B / Mode C */}
      {(selectedMode === 'ZIP_UPLOAD' || selectedMode === 'LOCAL_PACKAGE') && inspectionResult && (
        <div className="p-4 rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface)] space-y-3 text-[12.5px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-bold text-[var(--iw-text)] flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[var(--iw-primary)]" />
              <span>ผลการตรวจแพ็กเกจ: {inspectionResult.packageFileName}</span>
            </div>
            <StatusBadge tone={inspectionResult.valid ? 'success' : 'danger'}>
              {inspectionResult.valid ? 'VERIFIED & TRUSTED' : 'REJECTED'}
            </StatusBadge>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 font-mono text-[11.5px]">
            <div>Version: {inspectionResult.version || 'unknown'} ({inspectionResult.releaseTag || '—'})</div>
            <div>Trust Anchor: {inspectionResult.trustAnchorStatus}</div>
            <div className="truncate">SHA-256: {inspectionResult.archiveSha256}</div>
            <div>Entries: {inspectionResult.entryCount} · AppId: {inspectionResult.applicationId || 'unknown'}</div>
          </div>

          <div className="text-[12px] text-[var(--iw-text-secondary)]">
            {inspectionResult.trustAnchorDetailThai}
          </div>

          {inspectionResult.valid && (
            <div className="pt-3 border-t border-[var(--iw-border)] space-y-2.5">
              <label className="inline-flex items-center gap-2 text-[12.5px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={impactAcknowledged}
                  onChange={(e) => setImpactAcknowledged(e.target.checked)}
                />
                <span>รับทราบว่าการติดตั้งจะหยุดเฉพาะบริการ SamAttV2Standalone ชั่วคราวโดยไม่กระทบฐานข้อมูล</span>
              </label>
              <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-end">
                <div className="flex-1">
                  <label htmlFor="pkg-install-pwd" className="ent-label">รหัสผ่าน ADMIN ยืนยันการอัปเดต</label>
                  <input
                    id="pkg-install-pwd"
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="กรอกรหัสผ่าน ADMIN"
                    className="ent-input w-full"
                  />
                </div>
                <button
                  type="button"
                  disabled={installing || !impactAcknowledged || !confirmPassword.trim()}
                  onClick={() => void handleQueueUniversalInstall()}
                  className="ent-btn-primary"
                >
                  <Rocket className="w-4 h-4" />
                  <span>{installing ? 'กำลังส่งคิว...' : 'ส่งคำขอติดตั้งเข้าคิว Worker'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
