import React, { useMemo, useState } from 'react';
import {
  Copy,
  Repeat,
  Download,
  AlertTriangle,
  CheckCircle2,
  Plus,
  Trash2,
  Eye,
} from 'lucide-react';
import { apiRequest, ApiClientError, downloadShiftAssignmentsXlsx } from '../../services/api.ts';
import { SharedModal, StatusBadge, RequiredMark } from '../common/SharedComponents.tsx';
import { useToast } from '../common/ToastContext.tsx';
import { getCurrentBangkokDateParts } from '../../utils/thaiFormat.ts';

export interface SmartSchedulingToolsProps {
  selectedMonth: string;
  monthDateFrom: string;
  monthDateTo: string;
  departments: string[];
  personnel: Array<{ person_id: string; full_name: string; department_name?: string }>;
  shifts: any[];
  canEdit: boolean;
  onScheduleMutated: () => void;
}

function shiftMonth(ym: string, delta: number): string {
  const [yStr, mStr] = ym.split('-');
  const dt = new Date(Date.UTC(Number(yStr), Number(mStr) - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function SmartSchedulingTools({
  selectedMonth,
  monthDateFrom,
  monthDateTo,
  departments,
  personnel,
  shifts,
  canEdit,
  onScheduleMutated,
}: SmartSchedulingToolsProps) {
  const toast = useToast();
  const initialBkk = useMemo(() => getCurrentBangkokDateParts(), []);
  const activeShifts = useMemo(
    () => shifts.filter((s) => Number(s.is_active ?? 1) === 1),
    [shifts]
  );

  // Copy Month Modal State
  const [copyOpen, setCopyOpen] = useState(false);
  const [sourceMonth, setSourceMonth] = useState(() => shiftMonth(selectedMonth, -1));
  const [targetMonth, setTargetMonth] = useState(() => selectedMonth);
  const [copyDept, setCopyDept] = useState('ALL');
  const [mappingMode, setMappingMode] = useState<'DAY_OF_MONTH' | 'WEEKDAY_ALIGNED'>('DAY_OF_MONTH');
  const [copyConflictStrategy, setCopyConflictStrategy] = useState<'SKIP_CONFLICTS' | 'REPLACE_EXISTING'>('SKIP_CONFLICTS');
  const [copyPreview, setCopyPreview] = useState<any | null>(null);
  const [copyBusy, setCopyBusy] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  // Rotating Shift Pattern Modal State
  const [rotateOpen, setRotateOpen] = useState(false);
  const [rotateDept, setRotateDept] = useState('ALL');
  const [rotatePersonIds, setRotatePersonIds] = useState<string[]>([]);
  const [rotateStartDate, setRotateStartDate] = useState(monthDateFrom || initialBkk.todayYmd);
  const [rotateEndDate, setRotateEndDate] = useState(monthDateTo || initialBkk.todayYmd);
  const [steps, setSteps] = useState<Array<{ type: 'SHIFT' | 'OFF'; shiftId: string; days: number }>>(() => [
    { type: 'SHIFT', shiftId: activeShifts[0] ? String(activeShifts[0].id) : '', days: 2 },
    { type: 'OFF', shiftId: '', days: 1 },
  ]);
  const [staggerOffset, setStaggerOffset] = useState(0);
  const [clearOffDays, setClearOffDays] = useState(true);
  const [rotateConflictStrategy, setRotateConflictStrategy] = useState<'SKIP_CONFLICTS' | 'REPLACE_EXISTING'>('SKIP_CONFLICTS');
  const [rotatePreview, setRotatePreview] = useState<any | null>(null);
  const [rotateBusy, setRotateBusy] = useState(false);
  const [rotateError, setRotateError] = useState<string | null>(null);

  const [exportingXlsx, setExportingXlsx] = useState(false);

  const rotateFilteredPersonnel = useMemo(() => {
    if (rotateDept === 'ALL') return personnel;
    return personnel.filter((p) => p.department_name === rotateDept);
  }, [personnel, rotateDept]);

  async function handleExportXlsx() {
    setExportingXlsx(true);
    try {
      await downloadShiftAssignmentsXlsx({
        dateFrom: monthDateFrom,
        dateTo: monthDateTo,
      });
      toast.showSuccess('ส่งออกตารางเวร Excel (.xlsx) เรียบร้อยแล้ว');
    } catch (err) {
      toast.showError(
        'ส่งออกตารางเวรไม่สำเร็จ',
        err instanceof ApiClientError ? err.message : undefined
      );
    } finally {
      setExportingXlsx(false);
    }
  }

  async function handleCopyPreview() {
    setCopyBusy(true);
    setCopyError(null);
    setCopyPreview(null);
    try {
      const res = await apiRequest('/shift-assignments/copy-month/preview', {
        method: 'POST',
        body: JSON.stringify({
          sourceMonth,
          targetMonth,
          departmentName: copyDept === 'ALL' ? null : copyDept,
          mappingMode,
          conflictStrategy: copyConflictStrategy,
        }),
      });
      setCopyPreview(res);
    } catch (err) {
      setCopyError(
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถพรีวิวการคัดลอกตารางเวรข้ามเดือนได้'
      );
    } finally {
      setCopyBusy(false);
    }
  }

  async function handleCopyConfirm() {
    if (!copyPreview) return;
    setCopyBusy(true);
    setCopyError(null);
    try {
      const res = await apiRequest('/shift-assignments/copy-month/confirm', {
        method: 'POST',
        body: JSON.stringify({
          sourceMonth,
          targetMonth,
          departmentName: copyDept === 'ALL' ? null : copyDept,
          mappingMode,
          conflictStrategy: copyConflictStrategy,
        }),
      });
      toast.showSuccess(
        'คัดลอกตารางเวรข้ามเดือนสำเร็จ',
        res.message || `บันทึก ${res.insertedCount ?? 0} รายการ`
      );
      setCopyOpen(false);
      onScheduleMutated();
    } catch (err) {
      setCopyError(
        err instanceof ApiClientError ? err.message : 'คัดลอกตารางเวรข้ามเดือนไม่สำเร็จ'
      );
    } finally {
      setCopyBusy(false);
    }
  }

  async function handleRotatePreview() {
    setRotateBusy(true);
    setRotateError(null);
    setRotatePreview(null);
    try {
      const res = await apiRequest('/shift-assignments/rotating-pattern/preview', {
        method: 'POST',
        body: JSON.stringify({
          personIds: rotatePersonIds.length > 0 ? rotatePersonIds : undefined,
          departmentName:
            rotatePersonIds.length === 0 && rotateDept !== 'ALL' ? rotateDept : undefined,
          startDate: rotateStartDate,
          endDate: rotateEndDate,
          steps: steps.map((s) => ({
            type: s.type,
            shiftId: s.type === 'SHIFT' && s.shiftId ? Number(s.shiftId) : null,
            days: Number(s.days) || 1,
          })),
          staggerOffsetDaysPerPerson: staggerOffset,
          conflictStrategy: rotateConflictStrategy,
          clearOffDays,
        }),
      });
      setRotatePreview(res);
    } catch (err) {
      setRotateError(
        err instanceof ApiClientError
          ? err.message
          : 'ไม่สามารถพรีวิวรอบเวรหมุนเวียนได้'
      );
    } finally {
      setRotateBusy(false);
    }
  }

  async function handleRotateConfirm() {
    if (!rotatePreview) return;
    setRotateBusy(true);
    setRotateError(null);
    try {
      const res = await apiRequest('/shift-assignments/rotating-pattern/confirm', {
        method: 'POST',
        body: JSON.stringify({
          personIds: rotatePersonIds.length > 0 ? rotatePersonIds : undefined,
          departmentName:
            rotatePersonIds.length === 0 && rotateDept !== 'ALL' ? rotateDept : undefined,
          startDate: rotateStartDate,
          endDate: rotateEndDate,
          steps: steps.map((s) => ({
            type: s.type,
            shiftId: s.type === 'SHIFT' && s.shiftId ? Number(s.shiftId) : null,
            days: Number(s.days) || 1,
          })),
          staggerOffsetDaysPerPerson: staggerOffset,
          conflictStrategy: rotateConflictStrategy,
          clearOffDays,
        }),
      });
      toast.showSuccess(
        'สร้างตารางเวรหมุนเวียนสำเร็จ',
        res.message || `บันทึก ${res.insertedCount ?? 0} กะ`
      );
      setRotateOpen(false);
      onScheduleMutated();
    } catch (err) {
      setRotateError(
        err instanceof ApiClientError ? err.message : 'ไม่สามารถสร้างตารางเวรหมุนเวียนได้'
      );
    } finally {
      setRotateBusy(false);
    }
  }

  return (
    <div className="his-surface p-4 sm:p-5 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-bold text-[var(--iw-text)]">
            เครื่องมือจัดเวรอัจฉริยะ (Smart Scheduling Tools)
          </h3>
          <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
            ลดงานจัดเวรซ้ำทุกเดือนด้วยคัดลอกข้ามเดือน, สร้างรอบเวรหมุนเวียน พร้อมส่งออกตารางเวร Excel (.xlsx)
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <button
          type="button"
          disabled={!canEdit}
          onClick={() => {
            setSourceMonth(shiftMonth(selectedMonth, -1));
            setTargetMonth(selectedMonth);
            setCopyPreview(null);
            setCopyError(null);
            setCopyOpen(true);
          }}
          className="p-3.5 rounded-xl border border-[var(--iw-border)] bg-[var(--iw-surface)] hover:border-[var(--iw-primary)] hover:bg-[var(--iw-surface-subtle)] text-left transition-colors flex items-start gap-3 disabled:opacity-50 cursor-pointer"
        >
          <div className="w-9 h-9 rounded-lg bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] flex items-center justify-center shrink-0">
            <Copy className="w-4 h-4" />
          </div>
          <div>
            <div className="font-bold text-[13.5px] text-[var(--iw-text)]">คัดลอกตารางเวรข้ามเดือน</div>
            <div className="text-[12px] text-[var(--iw-text-secondary)] mt-0.5">
              พรีวิววันที่ 28–31 และวันชนกันก่อนบันทึกจริง
            </div>
          </div>
        </button>

        <button
          type="button"
          disabled={!canEdit}
          onClick={() => {
            setRotateStartDate(monthDateFrom || initialBkk.todayYmd);
            setRotateEndDate(monthDateTo || initialBkk.todayYmd);
            setRotatePreview(null);
            setRotateError(null);
            setRotateOpen(true);
          }}
          className="p-3.5 rounded-xl border border-[var(--iw-border)] bg-[var(--iw-surface)] hover:border-[var(--iw-primary)] hover:bg-[var(--iw-surface-subtle)] text-left transition-colors flex items-start gap-3 disabled:opacity-50 cursor-pointer"
        >
          <div className="w-9 h-9 rounded-lg bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] flex items-center justify-center shrink-0">
            <Repeat className="w-4 h-4" />
          </div>
          <div>
            <div className="font-bold text-[13.5px] text-[var(--iw-text)]">สร้างรอบเวรหมุนเวียน (Pattern)</div>
            <div className="text-[12px] text-[var(--iw-text-secondary)] mt-0.5">
              เช่น เช้า-บ่าย-ดึก-หยุด พร้อมเตือนชั่วโมงพักต่ำกว่า 11 ชม.
            </div>
          </div>
        </button>

        <button
          type="button"
          disabled={exportingXlsx}
          onClick={handleExportXlsx}
          className="p-3.5 rounded-xl border border-[var(--iw-border)] bg-[var(--iw-surface)] hover:border-[var(--iw-primary)] hover:bg-[var(--iw-surface-subtle)] text-left transition-colors flex items-start gap-3 cursor-pointer"
        >
          <div className="w-9 h-9 rounded-lg bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] flex items-center justify-center shrink-0">
            <Download className="w-4 h-4" />
          </div>
          <div>
            <div className="font-bold text-[13.5px] text-[var(--iw-text)]">
              {exportingXlsx ? 'กำลังสร้างไฟล์ .xlsx...' : 'ส่งออกตารางเวร Excel (.xlsx)'}
            </div>
            <div className="text-[12px] text-[var(--iw-text-secondary)] mt-0.5">
              ส่งออกช่วง {monthDateFrom} ถึง {monthDateTo} พร้อมแหล่งนโยบาย
            </div>
          </div>
        </button>
      </div>

      {/* Copy Month Modal */}
      <SharedModal
        open={copyOpen}
        onClose={() => !copyBusy && setCopyOpen(false)}
        kickerText="Smart Shift Copy"
        title="คัดลอกตารางเวรข้ามเดือน (Copy Month)"
        maxWidthClass="max-w-2xl"
      >
        <div className="space-y-4 text-[13px]">
          {copyError && (
            <div className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 text-[var(--iw-danger-fg)]">
              {copyError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                เดือนต้นทาง (YYYY-MM) <RequiredMark />
              </label>
              <input
                type="month"
                value={sourceMonth}
                onChange={(e) => {
                  setCopyPreview(null);
                  setSourceMonth(e.target.value);
                }}
                className="ent-input w-full"
              />
            </div>
            <div>
              <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                เดือนปลายทาง (YYYY-MM) <RequiredMark />
              </label>
              <input
                type="month"
                value={targetMonth}
                onChange={(e) => {
                  setCopyPreview(null);
                  setTargetMonth(e.target.value);
                }}
                className="ent-input w-full"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                กรองหน่วยงาน
              </label>
              <select
                value={copyDept}
                onChange={(e) => {
                  setCopyPreview(null);
                  setCopyDept(e.target.value);
                }}
                className="ent-input w-full"
              >
                <option value="ALL">ทุกหน่วยงาน</option>
                {departments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                วิธีเทียบวันที่
              </label>
              <select
                value={mappingMode}
                onChange={(e) => {
                  setCopyPreview(null);
                  setMappingMode(e.target.value as 'DAY_OF_MONTH' | 'WEEKDAY_ALIGNED');
                }}
                className="ent-input w-full"
              >
                <option value="DAY_OF_MONTH">ตรงตามวันที่ของเดือน</option>
                <option value="WEEKDAY_ALIGNED">ตรงตามวันในสัปดาห์</option>
              </select>
            </div>
            <div>
              <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                เมื่อพบเวรเดิมในปลายทาง
              </label>
              <select
                value={copyConflictStrategy}
                onChange={(e) => {
                  setCopyPreview(null);
                  setCopyConflictStrategy(e.target.value as 'SKIP_CONFLICTS' | 'REPLACE_EXISTING');
                }}
                className="ent-input w-full"
              >
                <option value="SKIP_CONFLICTS">ข้ามวันที่ซ้ำ/ทับซ้อน</option>
                <option value="REPLACE_EXISTING">แทนที่เวรเดิม</option>
              </select>
            </div>
          </div>

          {copyPreview && (
            <div className="space-y-3 pt-2 border-t border-[var(--iw-border)]">
              {copyPreview.note && (
                <div className="p-2.5 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] text-[12px] text-[var(--iw-text-secondary)]">
                  {copyPreview.note}
                </div>
              )}
              {copyPreview.closedTargetMonth && (
                <div className="p-2.5 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 text-[12px] text-[var(--iw-danger-fg)]">
                  เดือนปลายทางปิดรอบบัญชีเวลาแล้ว ไม่สามารถบันทึกได้
                </div>
              )}

              <div className="grid grid-cols-4 gap-2 text-center">
                <div className="p-2 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)]">
                  <div className="text-[11px] text-[var(--iw-text-secondary)]">เวรต้นทาง</div>
                  <div className="font-mono font-bold text-[16px] text-[var(--iw-text)] tabular-nums">
                    {(copyPreview.summary?.sourceAssignmentCount ?? 0).toLocaleString('th-TH')}
                  </div>
                </div>
                <div className="p-2 rounded-lg bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/25">
                  <div className="text-[11px] text-[var(--iw-success-fg)]">พร้อมคัดลอก</div>
                  <div className="font-mono font-bold text-[16px] text-[var(--iw-success-fg)] tabular-nums">
                    {(copyPreview.summary?.readyCount ?? 0).toLocaleString('th-TH')}
                  </div>
                </div>
                <div className="p-2 rounded-lg bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/30">
                  <div className="text-[11px] text-[var(--iw-warning-fg)]">ข้าม (ไม่มีวันที่)</div>
                  <div className="font-mono font-bold text-[16px] text-[var(--iw-warning-fg)] tabular-nums">
                    {(copyPreview.summary?.skippedInvalidDayCount ?? 0).toLocaleString('th-TH')}
                  </div>
                </div>
                <div className="p-2 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25">
                  <div className="text-[11px] text-[var(--iw-danger-fg)]">ซ้ำ / ทับซ้อน</div>
                  <div className="font-mono font-bold text-[16px] text-[var(--iw-danger-fg)] tabular-nums">
                    {(copyPreview.summary?.conflictCount ?? 0).toLocaleString('th-TH')}
                  </div>
                </div>
              </div>
              {Number(copyPreview.summary?.replaceCount || 0) > 0 && (
                <div className="text-[12px] text-[var(--iw-warning-fg)] font-medium">
                  * จะแทนที่เวรเดิมในเดือนปลายทางจำนวน {Number(copyPreview.summary.replaceCount).toLocaleString('th-TH')} รายการ
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-[var(--iw-border)]">
            <button
              type="button"
              disabled={copyBusy}
              onClick={() => setCopyOpen(false)}
              className="ent-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="button"
              disabled={copyBusy}
              onClick={handleCopyPreview}
              className="ent-btn-soft"
            >
              <Eye className="w-4 h-4" />
              <span>{copyBusy ? 'กำลังตรวจสอบ...' : '1. ตรวจสอบพรีวิว'}</span>
            </button>
            <button
              type="button"
              disabled={
                copyBusy ||
                !copyPreview ||
                copyPreview.closedTargetMonth ||
                Number(copyPreview.summary?.readyCount || 0) === 0
              }
              onClick={handleCopyConfirm}
              className="ent-btn-primary"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>2. ยืนยันคัดลอกเวร</span>
            </button>
          </div>
        </div>
      </SharedModal>

      {/* Rotating Pattern Builder Modal */}
      <SharedModal
        open={rotateOpen}
        onClose={() => !rotateBusy && setRotateOpen(false)}
        kickerText="Rotating Shift Pattern Builder"
        title="สร้างตารางเวรหมุนเวียนตามรูปแบบ (Pattern)"
        maxWidthClass="max-w-3xl"
      >
        <div className="space-y-4 text-[13px]">
          {rotateError && (
            <div className="p-3 rounded-lg bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 text-[var(--iw-danger-fg)]">
              {rotateError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                หน่วยงาน / กลุ่มงาน
              </label>
              <select
                value={rotateDept}
                onChange={(e) => {
                  setRotateDept(e.target.value);
                  setRotatePersonIds([]);
                  setRotatePreview(null);
                }}
                className="ent-input w-full"
              >
                <option value="ALL">ทุกหน่วยงาน (ระบุรายคนด้านล่าง)</option>
                {departments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                วันที่เริ่ม <RequiredMark />
              </label>
              <input
                type="date"
                value={rotateStartDate}
                onChange={(e) => {
                  setRotatePreview(null);
                  setRotateStartDate(e.target.value);
                }}
                className="ent-input w-full"
              />
            </div>
            <div>
              <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
                วันที่สิ้นสุด <RequiredMark />
              </label>
              <input
                type="date"
                value={rotateEndDate}
                onChange={(e) => {
                  setRotatePreview(null);
                  setRotateEndDate(e.target.value);
                }}
                className="ent-input w-full"
              />
            </div>
          </div>

          <div>
            <label className="block text-[12.5px] font-semibold text-[var(--iw-text)] mb-1">
              ระบุบุคลากร (เว้นว่างเพื่อใช้ทั้งหน่วยงานที่เลือกด้านบน)
            </label>
            <div className="max-h-28 overflow-y-auto border border-[var(--iw-border)] rounded-lg p-2 grid grid-cols-1 sm:grid-cols-2 gap-1 bg-[var(--iw-surface-subtle)]">
              {rotateFilteredPersonnel.slice(0, 60).map((p) => {
                const checked = rotatePersonIds.includes(p.person_id);
                return (
                  <label key={p.person_id} className="inline-flex items-center gap-2 text-[12px] text-[var(--iw-text)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        setRotatePreview(null);
                        setRotatePersonIds((prev) =>
                          prev.includes(p.person_id)
                            ? prev.filter((x) => x !== p.person_id)
                            : [...prev, p.person_id]
                        );
                      }}
                      className="accent-[var(--iw-primary)]"
                    />
                    <span className="truncate">
                      {p.person_id} · {p.full_name}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="p-3 rounded-xl bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-bold text-[var(--iw-text)]">ลำดับรอบเวรหมุนเวียน (Pattern Steps)</span>
              <button
                type="button"
                onClick={() => {
                  setRotatePreview(null);
                  setSteps((prev) => [
                    ...prev,
                    {
                      type: 'SHIFT',
                      shiftId: activeShifts[0] ? String(activeShifts[0].id) : '',
                      days: 1,
                    },
                  ]);
                }}
                className="ent-btn-secondary h-8 px-2.5 text-[12px]"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>เพิ่มขั้นตอน</span>
              </button>
            </div>

            <div className="space-y-2">
              {steps.map((st, idx) => (
                <div key={idx} className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[12px] text-[var(--iw-text-secondary)] w-6">{idx + 1}.</span>
                  <select
                    value={st.type}
                    onChange={(e) => {
                      setRotatePreview(null);
                      setSteps((prev) =>
                        prev.map((x, i) =>
                          i === idx ? { ...x, type: e.target.value as 'SHIFT' | 'OFF' } : x
                        )
                      );
                    }}
                    className="ent-input h-9 w-28"
                  >
                    <option value="SHIFT">ขึ้นเวร</option>
                    <option value="OFF">วันหยุด (OFF)</option>
                  </select>
                  {st.type === 'SHIFT' && (
                    <select
                      value={st.shiftId}
                      onChange={(e) => {
                        setRotatePreview(null);
                        setSteps((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, shiftId: e.target.value } : x))
                        );
                      }}
                      className="ent-input h-9 flex-1 min-w-[180px]"
                    >
                      <option value="">-- เลือกแม่แบบกะ --</option>
                      {activeShifts.map((s) => (
                        <option key={s.id} value={String(s.id)}>
                          {s.shift_name} ({s.start_time}–{s.end_time})
                        </option>
                      ))}
                    </select>
                  )}
                  <input
                    type="number"
                    min={1}
                    max={31}
                    value={st.days}
                    onChange={(e) => {
                      setRotatePreview(null);
                      setSteps((prev) =>
                        prev.map((x, i) =>
                          i === idx ? { ...x, days: Math.max(1, Number(e.target.value)) } : x
                        )
                      );
                    }}
                    className="ent-input h-9 w-20 text-center font-mono"
                  />
                  <span className="text-[12px] text-[var(--iw-text-secondary)]">วัน</span>
                  {steps.length > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        setRotatePreview(null);
                        setSteps((prev) => prev.filter((_, i) => i !== idx));
                      }}
                      className="text-[var(--iw-danger-fg)] hover:underline p-1"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-[var(--iw-border)]">
              <div>
                <label className="block text-[12px] text-[var(--iw-text-secondary)] mb-1">
                  เลื่อนรอบต่อคน (วัน)
                </label>
                <input
                  type="number"
                  min={0}
                  max={14}
                  value={staggerOffset}
                  onChange={(e) => {
                    setRotatePreview(null);
                    setStaggerOffset(Math.max(0, Number(e.target.value)));
                  }}
                  className="ent-input h-9 w-full font-mono"
                />
              </div>
              <div>
                <label className="block text-[12px] text-[var(--iw-text-secondary)] mb-1">
                  เมื่อชนเวรเดิม
                </label>
                <select
                  value={rotateConflictStrategy}
                  onChange={(e) => {
                    setRotatePreview(null);
                    setRotateConflictStrategy(e.target.value as 'SKIP_CONFLICTS' | 'REPLACE_EXISTING');
                  }}
                  className="ent-input h-9 w-full"
                >
                  <option value="SKIP_CONFLICTS">ข้ามวันที่ทับซ้อน</option>
                  <option value="REPLACE_EXISTING">แทนที่เวรเดิม</option>
                </select>
              </div>
              <label className="inline-flex items-center gap-2 text-[12.5px] text-[var(--iw-text)] pt-5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={clearOffDays}
                  onChange={(e) => setClearOffDays(e.target.checked)}
                  className="accent-[var(--iw-primary)]"
                />
                <span>บันทึกวัน OFF เป็นไม่มีเวรชัดเจน</span>
              </label>
            </div>
          </div>

          {rotatePreview && (
            <div className="space-y-2.5 pt-2 border-t border-[var(--iw-border)]">
              <div className="flex flex-wrap gap-3 text-[12.5px]">
                <StatusBadge
                  tone="success"
                  label={`พร้อมสร้าง ${rotatePreview.summary?.shiftCellsReady ?? 0} เวร`}
                  compact
                />
                <StatusBadge
                  tone="neutral"
                  label={`วันหยุด OFF ${rotatePreview.summary?.offCellsCount ?? 0} วัน`}
                  compact
                />
                <StatusBadge
                  tone={Number(rotatePreview.summary?.conflictCount || 0) > 0 ? 'danger' : 'success'}
                  label={`ขัดแย้ง/ปิดงวด ${rotatePreview.summary?.conflictCount ?? 0}`}
                  compact
                />
              </div>

              {Array.isArray(rotatePreview.advisoryWarnings) &&
                rotatePreview.advisoryWarnings.length > 0 && (
                  <div className="p-3 rounded-lg bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/30 text-[12px] text-[var(--iw-warning-fg)] space-y-1 max-h-36 overflow-y-auto">
                    <div className="font-bold flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>คำแนะนำชั่วโมงพัก / ชั่วโมงสะสม ({rotatePreview.advisoryWarnings.length.toLocaleString('th-TH')} รายการ — ไม่บล็อกการบันทึก)</span>
                    </div>
                    {rotatePreview.advisoryWarnings.slice(0, 8).map((w: any, i: number) => (
                      <div key={i}>• {w.fullName}: {w.message}</div>
                    ))}
                  </div>
                )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-[var(--iw-border)]">
            <button
              type="button"
              disabled={rotateBusy}
              onClick={() => setRotateOpen(false)}
              className="ent-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="button"
              disabled={rotateBusy}
              onClick={handleRotatePreview}
              className="ent-btn-soft"
            >
              <Eye className="w-4 h-4" />
              <span>{rotateBusy ? 'กำลังคำนวณ...' : '1. พรีวิวรอบเวร'}</span>
            </button>
            <button
              type="button"
              disabled={
                rotateBusy ||
                !rotatePreview ||
                (Array.isArray(rotatePreview.closedPeriods) &&
                  rotatePreview.closedPeriods.length > 0) ||
                Number(rotatePreview.summary?.shiftCellsReady || 0) === 0
              }
              onClick={handleRotateConfirm}
              className="ent-btn-primary"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>2. ยืนยันสร้างเวรหมุนเวียน</span>
            </button>
          </div>
        </div>
      </SharedModal>
    </div>
  );
}
