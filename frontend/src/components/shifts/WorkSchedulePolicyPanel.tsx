import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ShieldCheck,
  Plus,
  History,
  Wand2,
  Pencil,
  Power,
  RotateCcw,
  AlertTriangle,
  CheckCircle2,
  Eye,
} from 'lucide-react';
import { apiRequest, ApiClientError } from '../../services/api.ts';
import {
  SectionHeader,
  StatusBadge,
  SharedModal,
  ConfirmDialog,
  TableEmptyState,
  TableLoadingSkeleton,
  RequiredMark,
} from '../common/SharedComponents.tsx';
import { useToast } from '../common/ToastContext.tsx';
import { WORKDAY_PRESETS, formatDefaultWorkdaysThai } from '../../utils/shiftTemplateForm.ts';
import { formatThaiDate, formatThaiDateTime, getCurrentBangkokDateParts } from '../../utils/thaiFormat.ts';

export interface WorkSchedulePolicyPanelProps {
  canEdit: boolean;
  departments: string[];
  personnel: Array<{
    person_id: string;
    full_name: string;
    department_name?: string;
    personnel_type_code?: string;
    personnel_type_name?: string;
  }>;
  shifts: any[];
  onPolicyChanged?: () => void;
}

const SCOPE_LABELS: Record<string, string> = {
  HOSPITAL: 'ทั้งโรงพยาบาล (HOSPITAL)',
  DEPARTMENT: 'ระดับหน่วยงาน (DEPARTMENT)',
  PERSONNEL: 'รายบุคคล (PERSONNEL)',
};

const MODE_LABELS: Record<string, string> = {
  FIXED: 'เวลาทำงานปกติ/คงที่ (FIXED)',
  SHIFT: 'ทำงานเป็นกะ / ขึ้นเวร (SHIFT)',
  LEGACY_UNCONFIRMED: 'รอยืนยันนโยบาย (LEGACY_UNCONFIRMED)',
};

const WEEKDAY_CHECKBOXES = [
  { day: '1', label: 'จ.' },
  { day: '2', label: 'อ.' },
  { day: '3', label: 'พ.' },
  { day: '4', label: 'พฤ.' },
  { day: '5', label: 'ศ.' },
  { day: '6', label: 'ส.' },
  { day: '0', label: 'อา.' },
];

export function WorkSchedulePolicyPanel({
  canEdit,
  departments,
  personnel,
  shifts,
  onPolicyChanged,
}: WorkSchedulePolicyPanelProps) {
  const toast = useToast();
  const initialBkk = useMemo(() => getCurrentBangkokDateParts(), []);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [policies, setPolicies] = useState<any[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [legacyCandidates, setLegacyCandidates] = useState<any[]>([]);
  const [coverageSummary, setCoverageSummary] = useState<{
    totalActivePersonnel: number;
    FIXED: number;
    SHIFT: number;
    LEGACY_UNCONFIRMED: number;
    LEGACY_RULE_FALLBACK: number;
    UNCONFIGURED: number;
  } | null>(null);

  const [scopeFilter, setScopeFilter] = useState<string>('ALL');
  const [showHistoryModal, setShowHistoryModal] = useState(false);

  // Policy Create / Edit Modal
  const [policyModalOpen, setPolicyModalOpen] = useState(false);
  const [editingPolicy, setEditingPolicy] = useState<any | null>(null);
  const [scopeLevel, setScopeLevel] = useState<'HOSPITAL' | 'DEPARTMENT' | 'PERSONNEL'>('DEPARTMENT');
  const [departmentName, setDepartmentName] = useState('');
  const [personId, setPersonId] = useState('');
  const [scheduleMode, setScheduleMode] = useState<'FIXED' | 'SHIFT' | 'LEGACY_UNCONFIRMED'>('FIXED');
  const [defaultShiftId, setDefaultShiftId] = useState<string>('');
  const [workdaysList, setWorkdaysList] = useState<string[]>(['1', '2', '3', '4', '5']);
  const [respectHolidays, setRespectHolidays] = useState(true);
  const [effectiveFrom, setEffectiveFrom] = useState(initialBkk.todayYmd);
  const [effectiveTo, setEffectiveTo] = useState('');
  const [notes, setNotes] = useState('');
  const [previewData, setPreviewData] = useState<any | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // Deactivate / Revert Confirm
  const [deactivateTarget, setDeactivateTarget] = useState<any | null>(null);
  const [revertTarget, setRevertTarget] = useState<any | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  // Legacy Transition Wizard Modal
  const [legacyOpen, setLegacyOpen] = useState(false);
  const [legacyDrafts, setLegacyDrafts] = useState<
    Array<{
      personnelTypeCode: string;
      personnelTypeName: string;
      uncoveredPersonnel: number;
      scheduleMode: 'FIXED' | 'SHIFT';
      defaultShiftId: string;
      workdays: string;
      respectHospitalHolidays: boolean;
      effectiveFrom: string;
      include: boolean;
    }>
  >([]);
  const [legacyPreview, setLegacyPreview] = useState<any | null>(null);
  const [legacyBusy, setLegacyBusy] = useState(false);
  const [legacyError, setLegacyError] = useState<string | null>(null);

  const activeShifts = useMemo(
    () => shifts.filter((s) => Number(s.is_active ?? 1) === 1),
    [shifts]
  );

  const loadPolicies = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest('/shifts/work-policies');
      setPolicies(res.items || []);
      setHistory(res.history || []);
      setLegacyCandidates(res.legacyCandidates || []);
      setCoverageSummary(res.coverageSummary || null);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถโหลดข้อมูลนโยบายรูปแบบการทำงานได้'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPolicies();
  }, [loadPolicies]);

  function openCreatePolicyModal() {
    setEditingPolicy(null);
    setScopeLevel('DEPARTMENT');
    setDepartmentName(departments[0] || '');
    setPersonId('');
    setScheduleMode('FIXED');
    setDefaultShiftId(activeShifts[0] ? String(activeShifts[0].id) : '');
    setWorkdaysList(['1', '2', '3', '4', '5']);
    setRespectHolidays(true);
    setEffectiveFrom(initialBkk.todayYmd);
    setEffectiveTo('');
    setNotes('');
    setPreviewData(null);
    setModalError(null);
    setPolicyModalOpen(true);
  }

  function openEditPolicyModal(p: any) {
    setEditingPolicy(p);
    setScopeLevel((p.scope_level || 'DEPARTMENT') as 'HOSPITAL' | 'DEPARTMENT' | 'PERSONNEL');
    setDepartmentName(String(p.department_name || ''));
    setPersonId(String(p.person_id || ''));
    setScheduleMode((p.schedule_mode || 'FIXED') as 'FIXED' | 'SHIFT' | 'LEGACY_UNCONFIRMED');
    setDefaultShiftId(p.default_shift_id ? String(p.default_shift_id) : '');
    const parsedDays = String(p.workdays || '1,2,3,4,5')
      .split(',')
      .map((d) => d.trim())
      .filter((d) => /^[0-6]$/.test(d));
    setWorkdaysList(parsedDays.length > 0 ? parsedDays : ['1', '2', '3', '4', '5']);
    setRespectHolidays(Number(p.respect_hospital_holidays ?? 1) === 1);
    setEffectiveFrom(String(p.effective_from || initialBkk.todayYmd).slice(0, 10));
    setEffectiveTo(p.effective_to ? String(p.effective_to).slice(0, 10) : '');
    setNotes(String(p.notes || ''));
    setPreviewData(null);
    setModalError(null);
    setPolicyModalOpen(true);
  }

  function toggleWorkdayToken(day: string) {
    setPreviewData(null);
    setWorkdaysList((prev) =>
      prev.includes(day) ? prev.filter((x) => x !== day) : [...prev, day]
    );
  }

  function buildPolicyPayload(confirmPolicyChange: boolean) {
    const ordered = ['1', '2', '3', '4', '5', '6', '0'].filter((d) =>
      workdaysList.includes(d)
    );
    return {
      policyId: editingPolicy ? Number(editingPolicy.id) : undefined,
      scopeLevel,
      departmentName: scopeLevel === 'DEPARTMENT' ? departmentName : null,
      personId: scopeLevel === 'PERSONNEL' ? personId.trim() : null,
      scheduleMode,
      defaultShiftId:
        scheduleMode === 'FIXED' && defaultShiftId ? Number(defaultShiftId) : null,
      workdays: scheduleMode === 'SHIFT' ? '' : ordered.join(','),
      respectHospitalHolidays: scheduleMode === 'SHIFT' ? false : respectHolidays,
      effectiveFrom,
      effectiveTo: effectiveTo.trim() || null,
      notes: notes.trim() || null,
      confirmPolicyChange,
      ...(editingPolicy && editingPolicy.updated_at
        ? { expectedUpdatedAt: String(editingPolicy.updated_at) }
        : {}),
      ...(confirmPolicyChange && previewData?.previewDigest
        ? { previewDigest: String(previewData.previewDigest) }
        : {}),
    };
  }

  async function handlePreviewPolicy() {
    setModalError(null);
    setPreviewBusy(true);
    setPreviewData(null);
    try {
      const res = await apiRequest('/shifts/work-policies/preview', {
        method: 'POST',
        body: JSON.stringify(buildPolicyPayload(false)),
      });
      setPreviewData(res);
    } catch (err) {
      setModalError(
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถตรวจสอบผลกระทบของนโยบายได้'
      );
    } finally {
      setPreviewBusy(false);
    }
  }

  async function handleConfirmSavePolicy() {
    if (!previewData || !previewData.canProceed) return;
    setSaveBusy(true);
    setModalError(null);
    try {
      const payload = buildPolicyPayload(true);
      if (editingPolicy) {
        await apiRequest(`/shifts/work-policies/${editingPolicy.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        toast.showSuccess('อัปเดตนโยบายเวลาทำงานเรียบร้อยแล้ว');
      } else {
        await apiRequest('/shifts/work-policies', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        toast.showSuccess('บันทึกนโยบายเวลาทำงานใหม่เรียบร้อยแล้ว');
      }
      setPolicyModalOpen(false);
      await loadPolicies();
      onPolicyChanged?.();
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถบันทึกนโยบายเวลาทำงานได้';
      setModalError(msg);
      toast.showError('บันทึกนโยบายไม่สำเร็จ', msg);
    } finally {
      setSaveBusy(false);
    }
  }

  async function handleConfirmDeactivate() {
    if (!deactivateTarget) return;
    setActionBusy(true);
    try {
      await apiRequest(`/shifts/work-policies/${deactivateTarget.id}/deactivate`, {
        method: 'POST',
        body: JSON.stringify({
          reason: 'ปิดการใช้งานนโยบายจากหน้าจัดการแม่แบบกะ',
          ...(deactivateTarget.updated_at
            ? { expectedUpdatedAt: String(deactivateTarget.updated_at) }
            : {}),
        }),
      });
      toast.showSuccess('ปิดการใช้งานนโยบายเรียบร้อยแล้ว');
      setDeactivateTarget(null);
      await loadPolicies();
      onPolicyChanged?.();
    } catch (err) {
      toast.showError(
        'ปิดใช้งานนโยบายไม่สำเร็จ',
        err instanceof ApiClientError ? err.message : undefined
      );
    } finally {
      setActionBusy(false);
    }
  }

  async function handleConfirmRevertToParent() {
    if (!revertTarget) return;
    setActionBusy(true);
    try {
      await apiRequest('/shifts/work-policies/revert-to-parent', {
        method: 'POST',
        body: JSON.stringify({
          scopeLevel: revertTarget.scope_level,
          departmentName: revertTarget.department_name,
          personId: revertTarget.person_id,
          reason: 'คืนค่าการสืบทอดนโยบายตามระดับแม่',
        }),
      });
      toast.showSuccess('คืนค่านโยบายกลับสู่ระดับแม่เรียบร้อยแล้ว');
      setRevertTarget(null);
      await loadPolicies();
      onPolicyChanged?.();
    } catch (err) {
      toast.showError(
        'คืนค่าสืบทอดนโยบายไม่สำเร็จ',
        err instanceof ApiClientError ? err.message : undefined
      );
    } finally {
      setActionBusy(false);
    }
  }

  function openLegacyWizard() {
    const drafts = legacyCandidates
      .filter((c) => Number(c.totalPersonnel || 0) > 0)
      .map((c) => ({
        personnelTypeCode: c.personnelTypeCode,
        personnelTypeName: c.personnelTypeName,
        uncoveredPersonnel: Number(c.uncoveredPersonnel || 0),
        scheduleMode: (c.legacyDefaultShiftId ? 'FIXED' : 'SHIFT') as 'FIXED' | 'SHIFT',
        defaultShiftId: c.legacyDefaultShiftId
          ? String(c.legacyDefaultShiftId)
          : activeShifts[0]
            ? String(activeShifts[0].id)
            : '',
        workdays: String(c.legacyDefaultWorkdays || '1,2,3,4,5'),
        respectHospitalHolidays: true,
        effectiveFrom: initialBkk.todayYmd,
        include: Number(c.uncoveredPersonnel || 0) > 0,
      }));
    setLegacyDrafts(drafts);
    setLegacyPreview(null);
    setLegacyError(null);
    setLegacyOpen(true);
  }

  async function handlePreviewLegacyTransition() {
    const selected = legacyDrafts.filter((d) => d.include);
    if (selected.length === 0) {
      setLegacyError('กรุณาเลือกประเภทบุคลากรที่ต้องการแปลงอย่างน้อย 1 รายการ');
      return;
    }
    setLegacyBusy(true);
    setLegacyError(null);
    setLegacyPreview(null);
    try {
      const res = await apiRequest('/shifts/work-policies/legacy-transition/preview', {
        method: 'POST',
        body: JSON.stringify({
          items: selected.map((s) => ({
            personnelTypeCode: s.personnelTypeCode,
            scheduleMode: s.scheduleMode,
            defaultShiftId: s.scheduleMode === 'FIXED' && s.defaultShiftId ? Number(s.defaultShiftId) : null,
            workdays: s.workdays,
            respectHospitalHolidays: s.respectHospitalHolidays,
            effectiveFrom: s.effectiveFrom,
          })),
        }),
      });
      setLegacyPreview(res);
    } catch (err) {
      setLegacyError(
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถวิเคราะห์แผนการแปลงกติกาเดิมได้'
      );
    } finally {
      setLegacyBusy(false);
    }
  }

  async function handleConfirmLegacyTransition() {
    const selected = legacyDrafts.filter((d) => d.include);
    if (!legacyPreview || !legacyPreview.canProceed || selected.length === 0) return;
    setLegacyBusy(true);
    setLegacyError(null);
    try {
      const res = await apiRequest('/shifts/work-policies/legacy-transition/confirm', {
        method: 'POST',
        body: JSON.stringify({
          confirmTransition: true,
          items: selected.map((s) => ({
            personnelTypeCode: s.personnelTypeCode,
            scheduleMode: s.scheduleMode,
            defaultShiftId: s.scheduleMode === 'FIXED' && s.defaultShiftId ? Number(s.defaultShiftId) : null,
            workdays: s.workdays,
            respectHospitalHolidays: s.respectHospitalHolidays,
            effectiveFrom: s.effectiveFrom,
          })),
        }),
      });
      toast.showSuccess(
        'แปลงนโยบายจากกติกาเดิมเรียบร้อยแล้ว',
        `สร้างนโยบายรายบุคคล ${res.createdCount || 0} รายการ`
      );
      setLegacyOpen(false);
      await loadPolicies();
      onPolicyChanged?.();
    } catch (err) {
      setLegacyError(
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถบันทึกการแปลงนโยบายได้'
      );
    } finally {
      setLegacyBusy(false);
    }
  }

  const filteredPolicies = useMemo(() => {
    if (scopeFilter === 'ALL') return policies;
    return policies.filter((p) => p.scope_level === scopeFilter);
  }, [policies, scopeFilter]);

  return (
    <div className="his-surface p-4 sm:p-5 space-y-4">
      <SectionHeader
        title="นโยบายรูปแบบการทำงาน (Work Schedule Policies)"
        subtitle="แยกบุคลากรเวลาทำงานประจำ (FIXED) จากผู้ขึ้นเวรหมุนเวียน (SHIFT) ลำดับการมีผล: รายบุคคล > หน่วยงาน > โรงพยาบาล"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowHistoryModal(true)}
              className="ent-btn-secondary whitespace-nowrap shrink-0"
            >
              <History className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
              <span>ประวัตินโยบาย ({history.length.toLocaleString('th-TH')})</span>
            </button>
            {canEdit && legacyCandidates.some((c) => Number(c.uncoveredPersonnel || 0) > 0) && (
              <button
                type="button"
                onClick={openLegacyWizard}
                className="ent-btn-soft whitespace-nowrap shrink-0"
              >
                <Wand2 className="w-4 h-4 text-[var(--iw-primary-deep)]" aria-hidden="true" />
                <span>ผู้ช่วยแปลงจากกติกาเดิม</span>
              </button>
            )}
            {canEdit && (
              <button
                type="button"
                onClick={openCreatePolicyModal}
                className="ent-btn-primary whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>เพิ่มนโยบายใหม่</span>
              </button>
            )}
          </div>
        }
      />

      {coverageSummary && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] rounded-xl p-3">
          <div>
            <div className="text-[11.5px] text-[var(--iw-text-secondary)]">บุคลากรที่ใช้งาน</div>
            <div className="text-[18px] font-bold font-mono text-[var(--iw-text)] tabular-nums">
              {coverageSummary.totalActivePersonnel.toLocaleString('th-TH')} คน
            </div>
          </div>
          <div>
            <div className="text-[11.5px] text-[var(--iw-text-secondary)]">โหมดคงที่ (FIXED)</div>
            <div className="text-[18px] font-bold font-mono text-[var(--iw-success-fg)] tabular-nums">
              {coverageSummary.FIXED.toLocaleString('th-TH')} คน
            </div>
          </div>
          <div>
            <div className="text-[11.5px] text-[var(--iw-text-secondary)]">โหมดขึ้นเวร (SHIFT)</div>
            <div className="text-[18px] font-bold font-mono text-[var(--iw-primary-deep)] tabular-nums">
              {coverageSummary.SHIFT.toLocaleString('th-TH')} คน
            </div>
          </div>
          <div>
            <div className="text-[11.5px] text-[var(--iw-text-secondary)]">กติกาเดิม (Fallback)</div>
            <div className="text-[18px] font-bold font-mono text-[var(--iw-warning-fg)] tabular-nums">
              {coverageSummary.LEGACY_RULE_FALLBACK.toLocaleString('th-TH')} คน
            </div>
          </div>
          <div>
            <div className="text-[11.5px] text-[var(--iw-text-secondary)]">รอตั้งค่านโยบาย</div>
            <div className="text-[18px] font-bold font-mono text-[var(--iw-text-secondary)] tabular-nums">
              {(coverageSummary.LEGACY_UNCONFIRMED + coverageSummary.UNCONFIGURED).toLocaleString('th-TH')} คน
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="ent-tab-bar">
          {[
            { key: 'ALL', label: `ทั้งหมด (${policies.length.toLocaleString('th-TH')})` },
            { key: 'PERSONNEL', label: 'รายบุคคล' },
            { key: 'DEPARTMENT', label: 'ระดับหน่วยงาน' },
            { key: 'HOSPITAL', label: 'ทั้งโรงพยาบาล' },
          ].map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setScopeFilter(item.key)}
              className={`ent-tab-btn ${scopeFilter === item.key ? 'ent-tab-btn-active' : ''}`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 text-[13px] text-[var(--iw-danger-fg)] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <TableLoadingSkeleton rows={4} cols={6} />
      ) : (
        <div className="border border-[var(--iw-border)] rounded-xl overflow-x-auto">
          <table className="his-table">
            <thead>
              <tr>
                <th>ลำดับชั้น / ขอบเขต</th>
                <th>รูปแบบการทำงาน</th>
                <th>กะเริ่มต้น & วันทำงาน</th>
                <th>วันหยุดโรงพยาบาล</th>
                <th>ช่วงวันที่มีผล</th>
                {canEdit && <th className="text-right">จัดการ</th>}
              </tr>
            </thead>
            <tbody>
              {filteredPolicies.length === 0 ? (
                <TableEmptyState
                  colSpan={canEdit ? 6 : 5}
                  title="ยังไม่มีนโยบายรูปแบบการทำงานในตัวกรองนี้"
                  description="คลิก “เพิ่มนโยบายใหม่” เพื่อกำหนดโหมด FIXED หรือ SHIFT แยกตามโรงพยาบาล หน่วยงาน หรือรายบุคคล"
                />
              ) : (
                filteredPolicies.map((p) => {
                  const targetDisplay =
                    p.scope_level === 'HOSPITAL'
                      ? 'ทั้งโรงพยาบาลสามชุก'
                      : p.scope_level === 'DEPARTMENT'
                        ? p.department_name
                        : `${p.person_id}`;
                  return (
                    <tr key={p.id}>
                      <td>
                        <div className="font-semibold text-[var(--iw-primary-deep)] text-[12.5px]">
                          {SCOPE_LABELS[p.scope_level] || p.scope_level}
                        </div>
                        <div className="font-bold text-[var(--iw-text)] text-[13.5px]">
                          {targetDisplay}
                        </div>
                      </td>
                      <td>
                        <StatusBadge
                          tone={
                            p.schedule_mode === 'FIXED'
                              ? 'success'
                              : p.schedule_mode === 'SHIFT'
                                ? 'brand'
                                : 'warning'
                          }
                          label={MODE_LABELS[p.schedule_mode] || p.schedule_mode}
                          compact
                        />
                      </td>
                      <td className="text-[13px]">
                        {p.schedule_mode === 'FIXED' ? (
                          <div className="space-y-0.5">
                            <div className="font-semibold text-[var(--iw-text)]">
                              {p.default_shift_name || `กะ #${p.default_shift_id}`}
                              {p.default_shift_code ? ` (${p.default_shift_code})` : ''}
                            </div>
                            <div className="text-[12px] text-[var(--iw-text-secondary)]">
                              {formatDefaultWorkdaysThai(p.workdays)}
                            </div>
                          </div>
                        ) : p.schedule_mode === 'SHIFT' ? (
                          <span className="text-[12.5px] text-[var(--iw-primary-deep)]">
                            จัดเวรรายคนเท่านั้น (ไม่สร้างกะอัตโนมัติ)
                          </span>
                        ) : (
                          <span className="text-[12.5px] text-[var(--iw-text-secondary)]">รอยืนยันการตั้งค่า</span>
                        )}
                      </td>
                      <td className="text-[12.5px] text-[var(--iw-text)]">
                        {p.schedule_mode === 'SHIFT'
                          ? 'จัดเวรตามตาราง (ไม่หยุดอัตโนมัติ)'
                          : Number(p.respect_hospital_holidays) === 1
                            ? 'หยุดตามปฏิทิน รพ.'
                            : 'ทำงานแม้วันหยุด รพ.'}
                      </td>
                      <td className="font-mono text-[12.5px] tabular-nums whitespace-nowrap text-[var(--iw-text)]">
                        <div>{formatThaiDate(p.effective_from)}</div>
                        <div className="text-[11.5px] text-[var(--iw-text-secondary)]">
                          ถึง {p.effective_to ? formatThaiDate(p.effective_to) : 'ไม่มีกำหนด'}
                        </div>
                      </td>
                      {canEdit && (
                        <td className="text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            onClick={() => openEditPolicyModal(p)}
                            className="ent-btn-secondary h-8 px-2.5 text-[12px]"
                          >
                            <Pencil className="w-3.5 h-3.5 text-[var(--iw-primary-deep)]" aria-hidden="true" />
                            <span>แก้ไข</span>
                          </button>
                          {(p.scope_level === 'PERSONNEL' || p.scope_level === 'DEPARTMENT') && (
                            <button
                              type="button"
                              onClick={() => setRevertTarget(p)}
                              className="ent-btn-secondary h-8 px-2.5 text-[12px]"
                              title="ยกเลิกข้อยกเว้นและสืบทอดจากระดับแม่"
                            >
                              <RotateCcw className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                              <span>คืนค่าระดับแม่</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setDeactivateTarget(p)}
                            className="h-8 px-2.5 rounded-md border border-[var(--iw-danger)]/25 bg-[var(--iw-danger-soft)] hover:opacity-90 text-[var(--iw-danger-fg)] text-[12px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Power className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>ปิดใช้</span>
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Create / Edit Work Policy Modal (Preview -> Confirm) */}
      <SharedModal
        open={policyModalOpen}
        onClose={() => !saveBusy && setPolicyModalOpen(false)}
        kickerText="นโยบายรูปแบบการทำงาน"
        title={editingPolicy ? 'แก้ไขนโยบายรูปแบบการทำงาน' : 'สร้างนโยบายรูปแบบการทำงานใหม่'}
        maxWidthClass="max-w-xl"
      >
        <div className="space-y-4 text-[13.5px]">
          {modalError && (
            <div className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 text-[13px] text-[var(--iw-danger-fg)] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{modalError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
                ลำดับชั้นนโยบาย <RequiredMark />
              </label>
              <select
                value={scopeLevel}
                disabled={Boolean(editingPolicy)}
                onChange={(e) => {
                  setPreviewData(null);
                  setScopeLevel(e.target.value as 'HOSPITAL' | 'DEPARTMENT' | 'PERSONNEL');
                }}
                className="ent-input w-full"
              >
                <option value="HOSPITAL">ทั้งโรงพยาบาล (HOSPITAL)</option>
                <option value="DEPARTMENT">ระดับหน่วยงาน (DEPARTMENT)</option>
                <option value="PERSONNEL">รายบุคคล (PERSONNEL)</option>
              </select>
            </div>

            <div>
              <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
                รูปแบบการทำงาน <RequiredMark />
              </label>
              <select
                value={scheduleMode}
                onChange={(e) => {
                  setPreviewData(null);
                  setScheduleMode(e.target.value as 'FIXED' | 'SHIFT' | 'LEGACY_UNCONFIRMED');
                }}
                className="ent-input w-full"
              >
                <option value="FIXED">เวลาทำงานปกติ / คงที่ (FIXED)</option>
                <option value="SHIFT">ทำงานเป็นกะ / ขึ้นเวร (SHIFT)</option>
                <option value="LEGACY_UNCONFIRMED">รอยืนยัน (LEGACY_UNCONFIRMED)</option>
              </select>
            </div>
          </div>

          {scopeLevel === 'DEPARTMENT' && (
            <div>
              <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
                กลุ่มงาน / หน่วยงาน <RequiredMark />
              </label>
              <select
                value={departmentName}
                disabled={Boolean(editingPolicy)}
                onChange={(e) => {
                  setPreviewData(null);
                  setDepartmentName(e.target.value);
                }}
                className="ent-input w-full"
              >
                <option value="">-- เลือกหน่วยงาน --</option>
                {departments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
          )}

          {scopeLevel === 'PERSONNEL' && (
            <div>
              <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
                เลือกบุคลากร <RequiredMark />
              </label>
              <select
                value={personId}
                disabled={Boolean(editingPolicy)}
                onChange={(e) => {
                  setPreviewData(null);
                  setPersonId(e.target.value);
                }}
                className="ent-input w-full"
              >
                <option value="">-- เลือกบุคลากร --</option>
                {personnel.map((p) => (
                  <option key={p.person_id} value={p.person_id}>
                    {p.person_id} · {p.full_name} ({p.department_name || '-'})
                  </option>
                ))}
              </select>
            </div>
          )}

          {scheduleMode === 'FIXED' && (
            <div className="p-3.5 rounded-xl bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-3">
              <div>
                <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
                  แม่แบบกะทำงานประจำ <RequiredMark />
                </label>
                <select
                  value={defaultShiftId}
                  onChange={(e) => {
                    setPreviewData(null);
                    setDefaultShiftId(e.target.value);
                  }}
                  className="ent-input w-full"
                >
                  <option value="">-- เลือกแม่แบบกะ --</option>
                  {activeShifts.map((s) => (
                    <option key={s.id} value={String(s.id)}>
                      {s.shift_name} ({s.shift_code}) · {s.start_time}–{s.end_time} น.
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <label className="text-[13px] font-semibold text-[var(--iw-text)]">
                    วันทำงานประจำสัปดาห์ <RequiredMark />
                  </label>
                  <div className="flex flex-wrap gap-1">
                    {WORKDAY_PRESETS.map((preset) => (
                      <button
                        key={preset.key}
                        type="button"
                        onClick={() => {
                          setPreviewData(null);
                          setWorkdaysList(preset.csv.split(','));
                        }}
                        className="px-2 py-0.5 rounded border border-[var(--iw-border-strong)] bg-[var(--iw-surface)] text-[11.5px] text-[var(--iw-primary-deep)] hover:bg-[var(--iw-primary-soft)]"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {WEEKDAY_CHECKBOXES.map((w) => {
                    const checked = workdaysList.includes(w.day);
                    return (
                      <label
                        key={w.day}
                        className={`px-3 py-1.5 rounded-lg border text-[12.5px] font-semibold cursor-pointer inline-flex items-center gap-1.5 ${
                          checked
                            ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] text-[var(--iw-primary-deep)]'
                            : 'bg-[var(--iw-surface)] border-[var(--iw-border)] text-[var(--iw-text-secondary)]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleWorkdayToken(w.day)}
                          className="accent-[var(--iw-primary)]"
                        />
                        <span>{w.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-[13px] text-[var(--iw-text)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={respectHolidays}
                  onChange={(e) => {
                    setPreviewData(null);
                    setRespectHolidays(e.target.checked);
                  }}
                  className="accent-[var(--iw-primary)] w-4 h-4"
                />
                <span>หยุดอัตโนมัติในวันหยุดโรงพยาบาล/นักขัตฤกษ์</span>
              </label>
            </div>
          )}

          {scheduleMode === 'SHIFT' && (
            <div className="p-3 rounded-lg bg-[var(--iw-primary-soft)] border border-[var(--iw-border-strong)] text-[12.5px] text-[var(--iw-primary-deep)]">
              โหมดขึ้นเวร (SHIFT): ระบบจะไม่สร้างกะเช้าอัตโนมัติ วันที่ยังไม่จัดเวรจะแสดงเป็น “รอจัดเวร” และไม่ถือเป็นขาดงาน
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
                วันที่มีผลเริ่มต้น <RequiredMark />
              </label>
              <input
                type="date"
                value={effectiveFrom}
                onChange={(e) => {
                  setPreviewData(null);
                  setEffectiveFrom(e.target.value);
                }}
                className="ent-input w-full"
              />
            </div>
            <div>
              <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
                วันที่สิ้นสุด (ไม่บังคับ)
              </label>
              <input
                type="date"
                value={effectiveTo}
                onChange={(e) => {
                  setPreviewData(null);
                  setEffectiveTo(e.target.value);
                }}
                className="ent-input w-full"
              />
            </div>
          </div>

          <div>
            <label className="block text-[13px] font-semibold text-[var(--iw-text)] mb-1">
              หมายเหตุ / เลขที่คำสั่ง
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="เหตุผลการปรับนโยบายเวลาทำงาน..."
              className="ent-input w-full"
            />
          </div>

          {previewData && (
            <div
              className={`p-3.5 rounded-xl border space-y-2 ${
                previewData.canProceed
                  ? 'bg-[var(--iw-surface-subtle)] border-[var(--iw-primary)]/40'
                  : 'bg-[var(--iw-danger-soft)] border-[var(--iw-danger)]/35'
              }`}
            >
              <div className="font-bold text-[13.5px] text-[var(--iw-text)] flex items-center gap-1.5">
                {previewData.canProceed ? (
                  <CheckCircle2 className="w-4 h-4 text-[var(--iw-success-fg)]" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-[var(--iw-danger-fg)]" />
                )}
                <span>
                  {previewData.canProceed
                    ? `ผลกระทบ: มีผลกับบุคลากร ${(previewData.impact?.affectedCount ?? 0).toLocaleString('th-TH')} คน`
                    : 'พบช่วงวันที่มีผลทับซ้อนกับนโยบายเดิมในขอบเขตเดียวกัน'}
                </span>
              </div>
              <p className="text-[12px] text-[var(--iw-text-secondary)]">{previewData.notice}</p>
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-[var(--iw-border)]">
            <button
              type="button"
              disabled={saveBusy}
              onClick={() => setPolicyModalOpen(false)}
              className="ent-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="button"
              disabled={previewBusy || saveBusy}
              onClick={handlePreviewPolicy}
              className="ent-btn-soft"
            >
              <Eye className="w-4 h-4" />
              <span>{previewBusy ? 'กำลังตรวจสอบ...' : '1. ตรวจสอบผลกระทบ'}</span>
            </button>
            <button
              type="button"
              disabled={!previewData?.canProceed || saveBusy}
              onClick={handleConfirmSavePolicy}
              className="ent-btn-primary"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>{saveBusy ? 'กำลังบันทึก...' : '2. ยืนยันบันทึกนโยบาย'}</span>
            </button>
          </div>
        </div>
      </SharedModal>

      {/* Policy History Modal */}
      <SharedModal
        open={showHistoryModal}
        onClose={() => setShowHistoryModal(false)}
        kickerText="ประวัติการเปลี่ยนแปลงนโยบาย"
        title="บันทึกประวัติและผู้แก้ไขนโยบายรูปแบบการทำงาน"
        maxWidthClass="max-w-3xl"
      >
        <div className="max-h-96 overflow-y-auto border border-[var(--iw-border)] rounded-xl">
          <table className="his-table">
            <thead>
              <tr>
                <th>วันเวลาที่แก้ไข</th>
                <th>การดำเนินการ</th>
                <th>ขอบเขต</th>
                <th>โหมดใหม่</th>
                <th>มีผลกับ</th>
                <th>ผู้บันทึก</th>
              </tr>
            </thead>
            <tbody>
              {history.length === 0 ? (
                <TableEmptyState colSpan={6} title="ยังไม่มีประวัตินโยบาย" />
              ) : (
                history.map((h) => (
                  <tr key={h.id}>
                    <td className="font-mono text-[12px] whitespace-nowrap">
                      {formatThaiDateTime(h.changed_at)}
                    </td>
                    <td className="font-semibold text-[12.5px] text-[var(--iw-primary-deep)]">{h.action_type}</td>
                    <td className="text-[12.5px]">
                      {h.scope_level}
                      {h.department_name ? `: ${h.department_name}` : ''}
                      {h.person_id ? `: ${h.person_id}` : ''}
                    </td>
                    <td className="font-mono text-[12px]">{h.new_schedule_mode}</td>
                    <td className="font-mono text-[12px] tabular-nums">
                      {(h.affected_personnel_count ?? 0).toLocaleString('th-TH')} คน
                    </td>
                    <td className="font-mono text-[12px] text-[var(--iw-text-secondary)]">{h.changed_by}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </SharedModal>

      {/* Legacy Transition Wizard Modal */}
      <SharedModal
        open={legacyOpen}
        onClose={() => !legacyBusy && setLegacyOpen(false)}
        kickerText="ผู้ช่วยแปลงนโยบายจากกติกาเดิม"
        title="แปลงกติกาตามประเภทบุคลากรเป็นนโยบายทางการ (FIXED / SHIFT)"
        maxWidthClass="max-w-3xl"
      >
        <div className="space-y-4 text-[13px]">
          {legacyError && (
            <div className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 text-[var(--iw-danger-fg)]">
              {legacyError}
            </div>
          )}

          <div className="border border-[var(--iw-border)] rounded-xl overflow-x-auto max-h-72">
            <table className="his-table">
              <thead>
                <tr>
                  <th>เลือก</th>
                  <th>ประเภทบุคลากร</th>
                  <th>ยังไม่กำหนดนโยบาย</th>
                  <th>โหมดการทำงาน</th>
                  <th>กะเริ่มต้น (ถ้า FIXED)</th>
                </tr>
              </thead>
              <tbody>
                {legacyDrafts.map((d, idx) => (
                  <tr key={d.personnelTypeCode}>
                    <td>
                      <input
                        type="checkbox"
                        checked={d.include}
                        onChange={(e) => {
                          setLegacyPreview(null);
                          setLegacyDrafts((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, include: e.target.checked } : x))
                          );
                        }}
                        className="accent-[var(--iw-primary)]"
                      />
                    </td>
                    <td className="font-semibold text-[var(--iw-text)]">{d.personnelTypeName}</td>
                    <td className="font-mono tabular-nums">{d.uncoveredPersonnel.toLocaleString('th-TH')} คน</td>
                    <td>
                      <select
                        value={d.scheduleMode}
                        onChange={(e) => {
                          setLegacyPreview(null);
                          setLegacyDrafts((prev) =>
                            prev.map((x, i) =>
                              i === idx
                                ? { ...x, scheduleMode: e.target.value as 'FIXED' | 'SHIFT' }
                                : x
                            )
                          );
                        }}
                        className="ent-input h-8 text-[12px]"
                      >
                        <option value="FIXED">คงที่ (FIXED)</option>
                        <option value="SHIFT">ขึ้นเวร (SHIFT)</option>
                      </select>
                    </td>
                    <td>
                      <select
                        disabled={d.scheduleMode !== 'FIXED'}
                        value={d.defaultShiftId}
                        onChange={(e) => {
                          setLegacyPreview(null);
                          setLegacyDrafts((prev) =>
                            prev.map((x, i) =>
                              i === idx ? { ...x, defaultShiftId: e.target.value } : x
                            )
                          );
                        }}
                        className="ent-input h-8 text-[12px] disabled:opacity-50"
                      >
                        <option value="">-- เลือกกะ --</option>
                        {activeShifts.map((s) => (
                          <option key={s.id} value={String(s.id)}>
                            {s.shift_name}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {legacyPreview && (
            <div className="p-3 rounded-xl bg-[var(--iw-surface-subtle)] border border-[var(--iw-border-strong)] space-y-1">
              <div className="font-bold text-[var(--iw-primary-deep)]">
                จำนวนที่จะสร้างนโยบายรายบุคคล: {Number(legacyPreview.totalWillCreate ?? 0).toLocaleString('th-TH')} รายการ
              </div>
              <div className="text-[12px] text-[var(--iw-text-secondary)]">{legacyPreview.notice}</div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-[var(--iw-border)]">
            <button
              type="button"
              disabled={legacyBusy}
              onClick={() => setLegacyOpen(false)}
              className="ent-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="button"
              disabled={legacyBusy}
              onClick={handlePreviewLegacyTransition}
              className="ent-btn-soft"
            >
              <span>{legacyBusy ? 'กำลังตรวจสอบ...' : '1. ตรวจสอบผลกระทบ'}</span>
            </button>
            <button
              type="button"
              disabled={!legacyPreview?.canProceed || legacyBusy}
              onClick={handleConfirmLegacyTransition}
              className="ent-btn-primary"
            >
              <span>2. ยืนยันแปลงนโยบาย</span>
            </button>
          </div>
        </div>
      </SharedModal>

      <ConfirmDialog
        open={Boolean(deactivateTarget)}
        onCancel={() => !actionBusy && setDeactivateTarget(null)}
        onConfirm={handleConfirmDeactivate}
        loading={actionBusy}
        variant="danger"
        title="ยืนยันปิดการใช้งานนโยบาย"
        description="ต้องการปิดการใช้งานนโยบายนี้ใช่หรือไม่? การปิดใช้งานไม่มีผลย้อนหลังกับตารางเวรและบันทึกเวลาเดิม"
        confirmLabel="ยืนยันปิดใช้งาน"
      />

      <ConfirmDialog
        open={Boolean(revertTarget)}
        onCancel={() => !actionBusy && setRevertTarget(null)}
        onConfirm={handleConfirmRevertToParent}
        loading={actionBusy}
        variant="warning"
        title="คืนค่าสืบทอดนโยบายจากระดับแม่"
        description="การดำเนินการนี้จะปิดนโยบายเฉพาะส่วนนี้เพื่อให้บุคลากรกลับไปใช้นโยบายของหน่วยงานหรือโรงพยาบาลโดยอัตโนมัติ"
        confirmLabel="ยืนยันคืนค่า"
      />
    </div>
  );
}
