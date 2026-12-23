/**
 * ============================================================================
 * Dev Mock Data Center Modal (Development / AI Studio Preview Mode Only)
 * ไฟล์: frontend/src/components/dev/DevMockDataCenterModal.tsx
 * ============================================================================
 * กฎความปลอดภัย:
 * - แสดงเฉพาะใน Development / Preview Sandbox (isProduction=false && previewModeAvailable=true)
 * - ห้ามเพิ่มในเมนู Production Navigation เด็ดขาด
 * - ใช้ Modal First Policy (SharedModal + ConfirmDialog + ProgressDialog)
 */
import React, { useEffect, useState } from 'react';
import {
  Database,
  RefreshCw,
  RotateCcw,
  Trash2,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Users,
  CalendarDays,
  FileSpreadsheet,
  Server,
  FileCheck2,
  ScrollText,
} from 'lucide-react';
import {
  SharedModal,
  ConfirmDialog,
  ProgressDialog,
  StatusBadge,
} from '../common/SharedComponents.tsx';
import {
  clearDevMockDataset,
  generateDevMockDataset,
  getDevMockSummary,
  randomizeDevMockDataset,
  resetDevMockDataset,
  subscribeMockEngine,
  verifyDevMockIntegrity,
  type IntegrityCheckResult,
  type MockDatasetScale,
  type MockDatasetScenario,
  type MockDatasetSummaryReport,
  type PreviewRoleKey,
} from '../../services/previewSandbox.ts';

const SCALE_OPTIONS: Array<{ value: MockDatasetScale; label: string }> = [
  { value: 1000, label: '1,000 รายการ' },
  { value: 5000, label: '5,000 รายการ (ค่าเริ่มต้น)' },
  { value: 10000, label: '10,000 รายการ' },
  { value: 50000, label: '50,000 รายการ' },
];

const SCENARIO_OPTIONS: Array<{ value: MockDatasetScenario; label: string; hint: string }> = [
  { value: 'NORMAL', label: 'Normal', hint: 'ข้อมูลปกติเป็นหลัก (~92%)' },
  { value: 'MIXED', label: 'Mixed', hint: 'ผสมกรณีปกติ สาย ลืมสแกน และส่งแก้ไข' },
  { value: 'EDGE_CASES', label: 'Edge Cases', hint: 'กรณีผิดปกติสูง ซ้ำซ้อน งวดปิด HOSOffice ล้มเหลว' },
];

const ROLE_OPTIONS: Array<{ key: PreviewRoleKey; label: string; desc: string }> = [
  { key: 'ADMIN', label: 'ADMIN (ผู้ดูแลระบบ)', desc: 'เข้าถึงทุกโมดูลและตั้งค่าระบบกลาง' },
  { key: 'RESPONSIBLE_STAFF', label: 'RESPONSIBLE_STAFF (HR)', desc: 'ศูนย์ปฏิบัติการ HR ครบ 7 ขั้นตอน' },
  { key: 'DEPT_SUBMITTER', label: 'ผู้ส่งตารางเวรหน่วยงาน', desc: 'GENERAL_USER + สิทธิ์ส่งเวร OPD01' },
  { key: 'GENERAL_USER', label: 'GENERAL_USER (ทั่วไป)', desc: 'ดูเฉพาะตนเอง + ทดสอบ Permission Denied' },
];

export function DevMockDataCenterModal({
  open,
  onClose,
  activeRoleKey,
  onSwitchRole,
  onDatasetMutated,
}: {
  open: boolean;
  onClose: () => void;
  activeRoleKey: PreviewRoleKey;
  onSwitchRole: (roleKey: PreviewRoleKey) => void;
  onDatasetMutated: () => void;
}) {
  const [summary, setSummary] = useState<MockDatasetSummaryReport | null>(() => {
    try {
      return getDevMockSummary();
    } catch {
      return null;
    }
  });
  const [selectedScale, setSelectedScale] = useState<MockDatasetScale>(summary?.scale || 5000);
  const [selectedScenario, setSelectedScenario] = useState<MockDatasetScenario>(
    summary?.scenario || 'MIXED'
  );
  const [integrityReport, setIntegrityReport] = useState<IntegrityCheckResult | null>(null);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);

  const [progressOpen, setProgressOpen] = useState(false);
  const [progressTitle, setProgressTitle] = useState('กำลังดำเนินการ (Preview Sandbox)');
  const [progressStep, setProgressStep] = useState('');
  const [progressStatus, setProgressStatus] = useState<'RUNNING' | 'SUCCESS' | 'FAILED'>('RUNNING');
  const [progressPercent, setProgressPercent] = useState<number | null>(null);
  const [progressSummary, setProgressSummary] = useState<string | null>(null);
  const [progressError, setProgressError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    try {
      const current = getDevMockSummary();
      setSummary(current);
      setSelectedScale(current.scale);
      setSelectedScenario(current.scenario);
    } catch {
      // ignore if outside dev sandbox
    }
    return subscribeMockEngine(() => {
      try {
        setSummary(getDevMockSummary());
      } catch {
        // ignore
      }
    });
  }, [open]);

  function runSandboxTask(title: string, task: () => { message: string }) {
    setProgressTitle(`${title} — ข้อมูลจำลอง (Preview Sandbox)`);
    setProgressStep('กำลังสร้างความเชื่อมโยงข้อมูลระหว่างโมดูล...');
    setProgressStatus('RUNNING');
    setProgressPercent(40);
    setProgressSummary(null);
    setProgressError(null);
    setProgressOpen(true);

    window.setTimeout(() => {
      try {
        const res = task();
        setSummary(getDevMockSummary());
        setProgressStatus('SUCCESS');
        setProgressPercent(100);
        setProgressStep('ดำเนินการสำเร็จ (ข้อมูลจำลอง Preview Sandbox)');
        setProgressSummary(res.message);
        onDatasetMutated();
      } catch (err) {
        setProgressStatus('FAILED');
        setProgressPercent(null);
        setProgressStep('เกิดข้อผิดพลาดระหว่างสร้างข้อมูลจำลอง');
        setProgressError(err instanceof Error ? err.message : 'ไม่สามารถดำเนินการได้');
      }
    }, 120);
  }

  return (
    <>
      <SharedModal
        open={open}
        onClose={onClose}
        kickerText="Development & AI Studio Preview Only · Strict Non-Production Isolation"
        title="Dev Mock Data Center V1.0"
        subtitle="ศูนย์จัดการข้อมูลจำลองแบบเชื่อมโยงความสัมพันธ์ทุกโมดูล (In-Memory Sandbox — ไม่เชื่อมต่อ Production)"
        maxWidthClass="max-w-4xl"
        data-testid="dev-mock-data-center-modal"
      >
        <div className="space-y-5">
          {/* Active Summary Strip */}
          {summary && (
            <div className="p-4 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[13.5px] font-bold text-[var(--iw-text)]">
                  สถานะชุดข้อมูลจำลองปัจจุบัน
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[12px] font-mono text-[var(--iw-text-secondary)]">
                  <StatusBadge
                    tone={summary.cleared ? 'warning' : 'brand'}
                    label={summary.cleared ? 'ล้างข้อมูลธุรกรรมแล้ว' : `${summary.scenario} · Seed #${summary.seed}`}
                    compact
                  />
                  <span>ช่วงวันที่ {summary.dateRangeStart} – {summary.dateRangeEnd}</span>
                </div>
              </div>

              {/* Master Data Summary */}
              <div className="text-[12.5px] text-[var(--iw-text-secondary)] flex flex-wrap items-center gap-x-4 gap-y-1">
                <span>
                  <strong className="text-[var(--iw-text)]">Master Data:</strong> บุคลากร {summary.masterCounts.personnel.toLocaleString('th-TH')} คน
                </span>
                <span aria-hidden="true">·</span>
                <span>{summary.masterCounts.departments} หน่วยงาน</span>
                <span aria-hidden="true">·</span>
                <span>{summary.masterCounts.scanners} เครื่องสแกน</span>
                <span aria-hidden="true">·</span>
                <span>{summary.masterCounts.shifts} กะการทำงาน</span>
                <span aria-hidden="true">·</span>
                <span>{summary.periodMonths.length} เดือน ({summary.periodMonths.join(', ')})</span>
              </div>

              {/* 6 Transaction Modules Counts */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                  <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--iw-text-muted)]">
                    <Database className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                    <span>Scanner Scans</span>
                  </div>
                  <div className="font-mono tabular-nums text-[16px] font-bold text-[var(--iw-text)] mt-1">
                    {summary.transactionCounts.rawScans.toLocaleString('th-TH')}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                  <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--iw-text-muted)]">
                    <CalendarDays className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                    <span>Shift Assign</span>
                  </div>
                  <div className="font-mono tabular-nums text-[16px] font-bold text-[var(--iw-text)] mt-1">
                    {summary.transactionCounts.shiftAssignments.toLocaleString('th-TH')}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                  <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--iw-text-muted)]">
                    <FileCheck2 className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                    <span>Attendance</span>
                  </div>
                  <div className="font-mono tabular-nums text-[16px] font-bold text-[var(--iw-text)] mt-1">
                    {summary.transactionCounts.attendanceRecords.toLocaleString('th-TH')}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                  <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--iw-text-muted)]">
                    <FileSpreadsheet className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                    <span>Dept Shifts</span>
                  </div>
                  <div className="font-mono tabular-nums text-[16px] font-bold text-[var(--iw-text)] mt-1">
                    {summary.transactionCounts.submissionRecords.toLocaleString('th-TH')}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                  <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--iw-text-muted)]">
                    <Server className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                    <span>HOSOffice</span>
                  </div>
                  <div className="font-mono tabular-nums text-[16px] font-bold text-[var(--iw-text)] mt-1">
                    {summary.transactionCounts.hosofficeRecords.toLocaleString('th-TH')}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)]">
                  <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--iw-text-muted)]">
                    <ScrollText className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                    <span>Audit Logs</span>
                  </div>
                  <div className="font-mono tabular-nums text-[16px] font-bold text-[var(--iw-text)] mt-1">
                    {summary.transactionCounts.auditLogs.toLocaleString('th-TH')}
                  </div>
                </div>
              </div>

              <div className="text-[12.5px] font-semibold text-[var(--iw-primary-deep)] font-mono tabular-nums">
                รวมข้อมูลธุรกรรมทั้งหมด: {summary.transactionCounts.totalTransactions.toLocaleString('th-TH')} รายการ (ไม่รวม Master Data)
              </div>
            </div>
          )}

          {/* Scale & Scenario Controls */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="text-[13px] font-semibold text-[var(--iw-text)]">
                1. จำนวนข้อมูลธุรกรรม (Scale)
              </div>
              <div className="grid grid-cols-2 gap-2">
                {SCALE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    data-testid={`mock-scale-${opt.value}`}
                    onClick={() => setSelectedScale(opt.value)}
                    className={`px-3 py-2 rounded-lg text-[12.5px] font-semibold border text-left transition-colors cursor-pointer ${
                      selectedScale === opt.value
                        ? 'bg-[var(--iw-primary)] text-white border-[var(--iw-primary)]'
                        : 'bg-[var(--iw-surface)] text-[var(--iw-text)] border-[var(--iw-border)] hover:border-[var(--iw-primary)]/50'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-[13px] font-semibold text-[var(--iw-text)]">
                2. รูปแบบสถานการณ์ทดสอบ (Scenario)
              </div>
              <div className="grid grid-cols-1 gap-1.5">
                {SCENARIO_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    data-testid={`mock-scenario-${opt.value}`}
                    onClick={() => setSelectedScenario(opt.value)}
                    className={`px-3 py-2 rounded-lg text-[12.5px] border flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      selectedScenario === opt.value
                        ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] border-[var(--iw-primary)] font-semibold'
                        : 'bg-[var(--iw-surface)] text-[var(--iw-text)] border-[var(--iw-border)] hover:border-[var(--iw-primary)]/50'
                    }`}
                  >
                    <span>{opt.label}</span>
                    <span className="text-[11.5px] opacity-80">{opt.hint}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 5 Action Buttons */}
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--iw-border)]">
            <button
              type="button"
              data-testid="mock-action-generate"
              onClick={() =>
                runSandboxTask('สร้างข้อมูลจำลอง', () => {
                  const s = generateDevMockDataset({ scale: selectedScale, scenario: selectedScenario });
                  return {
                    message: `สร้างข้อมูลจำลองสำเร็จ: บุคลากร ${s.masterCounts.personnel} คน · ธุรกรรมรวม ${s.transactionCounts.totalTransactions.toLocaleString('th-TH')} รายการ (Scenario: ${s.scenario})`,
                  };
                })
              }
              className="ent-btn-primary h-9 px-3.5 text-[13px]"
            >
              <Sparkles className="w-4 h-4" aria-hidden="true" />
              <span>สร้างข้อมูลจำลอง</span>
            </button>

            <button
              type="button"
              data-testid="mock-action-randomize"
              onClick={() =>
                runSandboxTask('สุ่มข้อมูลชุดใหม่', () => {
                  const s = randomizeDevMockDataset(selectedScale, selectedScenario);
                  return {
                    message: `สุ่มชุดข้อมูลใหม่ Seed #${s.seed} สำเร็จ (${s.transactionCounts.totalTransactions.toLocaleString('th-TH')} รายการ)`,
                  };
                })
              }
              className="ent-btn-secondary h-9 px-3.5 text-[13px]"
            >
              <RefreshCw className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>สุ่มข้อมูลชุดใหม่</span>
            </button>

            <button
              type="button"
              data-testid="mock-action-reset"
              onClick={() =>
                runSandboxTask('คืนค่าข้อมูลตั้งต้น', () => {
                  const s = resetDevMockDataset();
                  setSelectedScale(s.scale);
                  setSelectedScenario(s.scenario);
                  return {
                    message: `คืนค่าข้อมูลตั้งต้น (Default 5,000 · Mixed · Seed #${s.seed}) สำเร็จ`,
                  };
                })
              }
              className="ent-btn-secondary h-9 px-3.5 text-[13px]"
            >
              <RotateCcw className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>คืนค่าข้อมูลตั้งต้น</span>
            </button>

            <button
              type="button"
              data-testid="mock-action-verify"
              onClick={() =>
                runSandboxTask('ตรวจสอบความสมบูรณ์ของข้อมูล', () => {
                  const res = verifyDevMockIntegrity();
                  setIntegrityReport(res);
                  return {
                    message: res.passed
                      ? `ผ่านการตรวจสอบความสมบูรณ์ครบทั้ง ${res.checks.length} หัวข้อ (0 Dangling Foreign Keys)`
                      : 'พบข้อผิดพลาดด้านความเชื่อมโยงข้อมูล กรุณาตรวจสอบรายละเอียด',
                  };
                })
              }
              className="ent-btn-secondary h-9 px-3.5 text-[13px]"
            >
              <ShieldCheck className="w-4 h-4 text-[var(--iw-success)]" aria-hidden="true" />
              <span>ตรวจสอบความสมบูรณ์ของข้อมูล</span>
            </button>

            <button
              type="button"
              data-testid="mock-action-clear"
              onClick={() => setClearConfirmOpen(true)}
              className="ent-btn-secondary h-9 px-3.5 text-[13px] text-[var(--iw-danger-fg)] border-[var(--iw-danger)]/35 hover:border-[var(--iw-danger)]"
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" />
              <span>ล้างข้อมูลจำลองทั้งหมด</span>
            </button>
          </div>

          {/* Integrity Report Panel */}
          {integrityReport && (
            <div
              data-testid="mock-integrity-report"
              className="p-3.5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[13px] font-bold text-[var(--iw-text)]">
                  {integrityReport.passed ? (
                    <CheckCircle2 className="w-4 h-4 text-[var(--iw-success)]" aria-hidden="true" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-[var(--iw-danger)]" aria-hidden="true" />
                  )}
                  <span>ผลการตรวจสอบ Referential Integrity</span>
                </div>
                <StatusBadge
                  tone={integrityReport.passed ? 'success' : 'danger'}
                  label={integrityReport.passed ? 'PASS (สมบูรณ์ 100%)' : 'FAIL'}
                  compact
                />
              </div>
              <div className="space-y-1 text-[12px]">
                {integrityReport.checks.map((chk) => (
                  <div key={chk.key} className="flex flex-wrap items-center justify-between gap-2 py-1 border-b border-[var(--iw-border)]/60 last:border-b-0">
                    <span className="font-medium text-[var(--iw-text)]">{chk.labelThai}</span>
                    <span className={chk.passed ? 'text-[var(--iw-success-fg)]' : 'text-[var(--iw-danger-fg)]'}>
                      {chk.detailThai}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Role Preview Switcher */}
          <div className="pt-3 border-t border-[var(--iw-border)] space-y-2">
            <div className="flex items-center gap-2 text-[13px] font-bold text-[var(--iw-text)]">
              <Users className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>สลับสิทธิ์ทดลองใช้งาน (Role Preview — ใช้ชุดข้อมูลจำลองร่วมกัน)</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {ROLE_OPTIONS.map((r) => {
                const active = activeRoleKey === r.key;
                return (
                  <button
                    key={r.key}
                    type="button"
                    data-testid={`mock-role-${r.key}`}
                    onClick={() => {
                      onSwitchRole(r.key);
                      onClose();
                    }}
                    className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                      active
                        ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] text-[var(--iw-primary-deep)]'
                        : 'bg-[var(--iw-surface)] border-[var(--iw-border)] hover:border-[var(--iw-primary)]/45'
                    }`}
                  >
                    <div className="text-[12.5px] font-bold">{r.label}</div>
                    <div className="text-[11.5px] text-[var(--iw-text-secondary)]">{r.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </SharedModal>

      <ConfirmDialog
        open={clearConfirmOpen}
        onCancel={() => setClearConfirmOpen(false)}
        onConfirm={() => {
          setClearConfirmOpen(false);
          runSandboxTask('ล้างข้อมูลจำลองทั้งหมด', () => {
            clearDevMockDataset();
            setIntegrityReport(null);
            return {
              message: 'ล้างข้อมูลธุรกรรมจำลองทั้งหมดใน Sandbox สำเร็จ (ไม่กระทบ Production DB)',
            };
          });
        }}
        title="ยืนยันการล้างข้อมูลจำลองทั้งหมด"
        description="คำสั่งนี้จะล้างเฉพาะข้อมูลธุรกรรมในหน่วยความจำ Preview Sandbox เท่านั้น ไม่เชื่อมต่อหรือลบข้อมูลใน Production Database"
        confirmLabel="ล้างข้อมูลจำลอง"
        cancelLabel="ยกเลิก"
        variant="danger"
      />

      <ProgressDialog
        open={progressOpen}
        onClose={() => setProgressOpen(false)}
        title={progressTitle}
        stepLabel={progressStep}
        status={progressStatus}
        percent={progressPercent}
        summaryText={progressSummary}
        errorMessage={progressError}
      />
    </>
  );
}
