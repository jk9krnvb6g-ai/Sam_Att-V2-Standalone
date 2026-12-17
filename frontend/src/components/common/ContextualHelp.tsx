/**
 * ============================================================================
 * คอมโพเนนต์กลางสำหรับคู่มือการใช้งานประจำหน้า (Central Contextual Help Component)
 * ไฟล์: frontend/src/components/common/ContextualHelp.tsx
 * ============================================================================
 * - ใช้งานร่วมกันทุกหน้าในระบบ Sam_Att V2 Standalone
 * - เปิด-ปิดแบบ Slide-Over Drawer ด้านข้างโดยไม่รีเซ็ตหรือทำให้ข้อมูลในฟอร์มที่กรอกไว้สูญหาย
 * - รองรับการเปลี่ยนเนื้อหาตาม Tab ที่กำลังใช้งาน (activeTabKey)
 * - ไม่มีการเรียก API ที่เปลี่ยนแปลงข้อมูลใด ๆ (Read-Only Pure Guidance)
 * - ตรวจสอบสิทธิ์ผู้ใช้งาน (userRole) ก่อนแสดงลิงก์นำทางไปยังหน้าอื่นทุกครั้ง
 */

import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  HelpCircle,
  X,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  AlertTriangle,
  ArrowRight,
  Compass,
  Info,
  Wrench,
} from 'lucide-react';
import { type UserRole } from '../../services/api.ts';
import { SIDEBAR_GROUPS, type NavViewKey } from '../layout/Sidebar.tsx';
import {
  getGuideEntry,
  type GuideContextKey,
  type GuideStep,
} from '../../data/helpGuides.ts';

export function canRoleAccessView(view: NavViewKey, role?: UserRole | null): boolean {
  if (!role) return false;
  for (const group of SIDEBAR_GROUPS) {
    for (const item of group.items) {
      if (item.key === view) {
        return item.roles.includes(role);
      }
    }
  }
  return false;
}

/**
 * ปุ่มมาตรฐาน "วิธีใช้งานหน้านี้" สำหรับวางบริเวณ Header ของทุกหน้า
 */
export function PageHelpAction({
  guideKey,
  activeTabKey,
  userRole,
  onNavigate,
  label = 'วิธีใช้งานหน้านี้',
  iconType = 'book',
  compact = false,
}: {
  guideKey: GuideContextKey;
  activeTabKey?: string;
  userRole?: UserRole | null;
  onNavigate?: (view: NavViewKey) => void;
  label?: string;
  iconType?: 'book' | 'help';
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid={`contextual-help-btn-${guideKey}`}
        className={`${
          compact ? 'h-9 px-3 text-[13px]' : 'min-h-[38px] px-3.5 py-1.5 text-[13.5px]'
        } rounded-lg border border-[var(--iw-border)] bg-[var(--iw-primary-soft)] hover:border-[var(--iw-primary)]/45 text-[var(--iw-primary-deep)] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer`}
        title={`เปิดคู่มือวิธีใช้งานหน้านี้ (${label})`}
      >
        {iconType === 'help' ? (
          <HelpCircle className="w-4 h-4 text-[var(--iw-primary)] shrink-0" aria-hidden="true" />
        ) : (
          <BookOpen className="w-4 h-4 text-[var(--iw-primary)] shrink-0" aria-hidden="true" />
        )}
        <span>{label}</span>
      </button>

      <ContextualHelpDrawer
        open={open}
        onClose={() => setOpen(false)}
        guideKey={guideKey}
        activeTabKey={activeTabKey}
        userRole={userRole}
        onNavigate={onNavigate}
      />
    </>
  );
}

/**
 * รายการขั้นตอนแบบหมายเลขที่กดขยาย/ย่อคำอธิบายได้
 */
export function ExpandableStepList({
  steps,
  defaultExpandedAll = true,
}: {
  steps: GuideStep[];
  defaultExpandedAll?: boolean;
}) {
  const [expandedIndices, setExpandedIndices] = useState<Record<number, boolean>>(() => {
    const init: Record<number, boolean> = {};
    steps.forEach((_, idx) => {
      init[idx] = defaultExpandedAll || idx === 0;
    });
    return init;
  });

  useEffect(() => {
    const next: Record<number, boolean> = {};
    steps.forEach((_, idx) => {
      next[idx] = defaultExpandedAll || idx === 0;
    });
    setExpandedIndices(next);
  }, [steps, defaultExpandedAll]);

  const allExpanded = steps.length > 0 && steps.every((_, i) => expandedIndices[i]);

  function toggleOne(idx: number) {
    setExpandedIndices((prev) => ({ ...prev, [idx]: !prev[idx] }));
  }

  function toggleAll() {
    const target = !allExpanded;
    const next: Record<number, boolean> = {};
    steps.forEach((_, idx) => {
      next[idx] = target;
    });
    setExpandedIndices(next);
  }

  return (
    <div className="space-y-2.5">
      {steps.length > 1 && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={toggleAll}
            className="text-[12.5px] font-semibold text-[var(--iw-primary)] hover:text-[var(--iw-primary-deep)] hover:underline cursor-pointer"
          >
            {allExpanded ? 'ย่อคำอธิบายทั้งหมด' : 'ขยายคำอธิบายทุกขั้นตอน'}
          </button>
        </div>
      )}

      <ol className="his-surface divide-y divide-[var(--iw-border)] overflow-hidden">
        {steps.map((step, idx) => {
          const isOpen = Boolean(expandedIndices[idx]);
          return (
            <li key={`${step.title}-${idx}`} className="bg-[var(--iw-surface)]">
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => toggleOne(idx)}
                className="w-full px-4 py-3 flex items-start justify-between gap-3 text-left hover:bg-[var(--iw-surface-hover)] transition-colors cursor-pointer"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <span className="w-6 h-6 rounded-full bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] font-mono text-[12px] font-bold flex items-center justify-center shrink-0 mt-0.5 tabular-nums">
                    {idx + 1}
                  </span>
                  <span className="text-[14px] font-semibold text-[var(--iw-text)] leading-snug">
                    {step.title}
                  </span>
                </div>
                {isOpen ? (
                  <ChevronUp className="w-4 h-4 text-[var(--iw-primary)] shrink-0 mt-1" aria-hidden="true" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-[var(--iw-text-secondary)] shrink-0 mt-1" aria-hidden="true" />
                )}
              </button>

              {isOpen && (
                <div className="px-4 pb-3.5 pt-1 pl-[3.25rem] space-y-2 text-[13.5px] text-[var(--iw-text-secondary)] leading-relaxed">
                  <p className="text-[var(--iw-text)]">{step.detail}</p>
                  {step.uiLocation && (
                    <div className="text-[12.5px] text-[var(--iw-primary-deep)] bg-[var(--iw-surface-2)] border border-[var(--iw-border)] rounded-lg px-3 py-1.5">
                      <span className="font-semibold">ตำแหน่งบนหน้าจอ:</span> {step.uiLocation}
                    </div>
                  )}
                  {step.note && (
                    <div className="text-[12.5px] text-[var(--iw-warning-fg)] bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/25 rounded-lg px-3 py-1.5">
                      <span className="font-semibold">หมายเหตุ:</span> {step.note}
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/**
 * แผงลิ้นชักคู่มือการใช้งานประจำหน้า (Slide-Over Contextual Help Drawer)
 */
export function ContextualHelpDrawer({
  open,
  onClose,
  guideKey,
  activeTabKey,
  userRole,
  onNavigate,
}: {
  open: boolean;
  onClose: () => void;
  guideKey: GuideContextKey;
  activeTabKey?: string;
  userRole?: UserRole | null;
  onNavigate?: (view: NavViewKey) => void;
}) {
  const guide = getGuideEntry(guideKey);
  const [selectedTaskGroupId, setSelectedTaskGroupId] = useState<string>('ALL');

  useEffect(() => {
    if (!open) return;
    if (activeTabKey && guide.taskGroups?.length) {
      const matched = guide.taskGroups.find((tg) => tg.tabKey === activeTabKey);
      if (matched) {
        setSelectedTaskGroupId(matched.id);
        return;
      }
    }
    setSelectedTaskGroupId('ALL');
  }, [open, activeTabKey, guideKey, guide.taskGroups]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const activeTaskGroup =
    selectedTaskGroupId !== 'ALL'
      ? guide.taskGroups?.find((tg) => tg.id === selectedTaskGroupId) || null
      : null;

  const visibleRelatedLinks = (guide.relatedLinks || []).filter((link) =>
    canRoleAccessView(link.view, userRole)
  );

  function handleSafeNavigate(view: NavViewKey) {
    if (!onNavigate || !canRoleAccessView(view, userRole)) return;
    onClose();
    onNavigate(view);
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex justify-end"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="contextual-help-drawer-title"
      data-testid="contextual-help-drawer"
    >
      <div
        className="bg-[var(--iw-bg)] border-l border-[var(--iw-border)] w-full max-w-2xl h-full shadow-xl flex flex-col overflow-hidden text-[var(--iw-text)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 sm:px-6 py-4 bg-[var(--iw-surface)] border-b border-[var(--iw-border)] flex items-start justify-between gap-3 shrink-0">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-[12.5px] font-semibold text-[var(--iw-primary-deep)]">
              <span>คู่มือการใช้งานประจำหน้า</span>
              <span aria-hidden="true" className="text-[var(--iw-border-strong)]">·</span>
              <span className="text-[var(--iw-primary)]">{guide.menuLabel}</span>
            </div>
            <h2
              id="contextual-help-drawer-title"
              className="text-[17.5px] sm:text-[19px] font-bold text-[var(--iw-text)] tracking-tight leading-snug"
            >
              {guide.title}
            </h2>
            <p className="text-[13px] text-[var(--iw-text-secondary)]">
              เปิดอ่านและปิดกลับไปทำงานต่อได้ทันที ข้อมูลที่กรอกค้างไว้ในหน้าจอจะไม่สูญหาย
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)] hover:bg-[var(--iw-primary-soft)] transition-colors shrink-0 cursor-pointer"
            title="ปิดคู่มือ (Esc)"
            aria-label="ปิดคู่มือการใช้งาน"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-5 text-[14px]">
          {guide.readinessStatus === 'CONDITIONAL' && guide.readinessNote && (
            <div className="p-3.5 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/25 text-[var(--iw-warning-fg)] flex items-start gap-2.5 text-[13px] leading-relaxed">
              <Info className="w-4.5 h-4.5 shrink-0 mt-0.5 text-[var(--iw-warning-fg)]" aria-hidden="true" />
              <div>
                <div className="font-bold">{guide.readinessLabel}</div>
                <p className="mt-0.5 text-[var(--iw-text)]">{guide.readinessNote}</p>
              </div>
            </div>
          )}

          {/* 1-3 รวมในพื้นผิวเดียวคั่นด้วย hairline divider */}
          <div className="his-surface divide-y divide-[var(--iw-border)]">
            <div className="p-4">
              <h3 className="text-[14px] font-bold text-[var(--iw-primary-deep)]">1. เมนูนี้ใช้ทำอะไร</h3>
              <p className="mt-1 text-[13.5px] text-[var(--iw-text)] leading-relaxed">
                {guide.whatItDoes}
              </p>
            </div>
            <div className="p-4">
              <h3 className="text-[14px] font-bold text-[var(--iw-primary-deep)]">2. ผู้ใช้งานที่มีสิทธิ์</h3>
              <p className="mt-1 text-[13.5px] text-[var(--iw-text)] leading-relaxed">
                {guide.allowedRolesSummary}
              </p>
            </div>
            <div className="p-4 space-y-2">
              <h3 className="text-[14px] font-bold text-[var(--iw-primary-deep)]">3. สิ่งที่ต้องเตรียมก่อนเริ่ม</h3>
              <ul className="space-y-1.5 text-[13.5px] text-[var(--iw-text)]">
                {guide.prerequisites.map((item, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <CheckCircle2
                      className="w-4 h-4 text-[var(--iw-success-fg)] shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex flex-col gap-2">
              <h3 className="text-[14.5px] font-bold text-[var(--iw-primary-deep)]">
                4. ขั้นตอนการใช้งานจริงตามลำดับ
              </h3>
              {guide.taskGroups && guide.taskGroups.length > 0 && (
                <div className="ent-tab-bar w-full">
                  <button
                    type="button"
                    onClick={() => setSelectedTaskGroupId('ALL')}
                    className={`ent-tab-btn text-[12.5px] ${
                      selectedTaskGroupId === 'ALL' ? 'ent-tab-btn-active' : ''
                    }`}
                  >
                    ภาพรวมทั้งหมด
                  </button>
                  {guide.taskGroups.map((tg) => (
                    <button
                      key={tg.id}
                      type="button"
                      onClick={() => setSelectedTaskGroupId(tg.id)}
                      className={`ent-tab-btn text-[12.5px] text-left ${
                        selectedTaskGroupId === tg.id ? 'ent-tab-btn-active' : ''
                      }`}
                    >
                      {tg.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {activeTaskGroup ? (
              <div className="space-y-2.5">
                <div className="p-3 rounded-xl bg-[var(--iw-primary-soft)] border border-[var(--iw-border)] text-[13px] text-[var(--iw-text)]">
                  <span className="font-bold text-[var(--iw-primary-deep)]">{activeTaskGroup.label}:</span>{' '}
                  {activeTaskGroup.summary}
                </div>
                <ExpandableStepList steps={activeTaskGroup.steps} defaultExpandedAll />
              </div>
            ) : (
              <ExpandableStepList steps={guide.steps} defaultExpandedAll />
            )}
          </div>

          <div className="his-surface p-4 space-y-2.5">
            <h3 className="text-[14px] font-bold text-[var(--iw-primary-deep)]">5. ตัวอย่างการใช้งานจริง</h3>
            <div className="space-y-1.5 text-[13.5px] text-[var(--iw-text)] leading-relaxed">
              <div>
                <span className="font-semibold text-[var(--iw-text-secondary)]">สถานการณ์:</span>{' '}
                {guide.example.scenario}
              </div>
              <div>
                <span className="font-semibold text-[var(--iw-text-secondary)]">วิธีทำ:</span>{' '}
                {guide.example.action}
              </div>
              <div>
                <span className="font-semibold text-[var(--iw-success-fg)]">ผลที่ได้:</span>{' '}
                {guide.example.outcome}
              </div>
            </div>
          </div>

          <div className="rounded-xl bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/25 p-4 space-y-2">
            <h3 className="text-[14px] font-bold text-[var(--iw-success-fg)]">
              6. ผลลัพธ์ที่ควรปรากฏหลังดำเนินการสำเร็จ
            </h3>
            <ul className="space-y-1.5 text-[13.5px] text-[var(--iw-text)]">
              {guide.expectedResults.map((res, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <CheckCircle2
                    className="w-4 h-4 text-[var(--iw-success-fg)] shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <span>{res}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/25 p-4 space-y-2">
            <h3 className="text-[14px] font-bold text-[var(--iw-warning-fg)] flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-[var(--iw-warning-fg)] shrink-0" aria-hidden="true" />
              <span>7. ข้อควรระวัง</span>
            </h3>
            <ul className="space-y-1.5 text-[13.5px] text-[var(--iw-text)] list-disc pl-5">
              {guide.precautions.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          </div>

          <div className="his-surface overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--iw-border)] flex items-center gap-1.5">
              <Wrench className="w-4 h-4 text-[var(--iw-primary)] shrink-0" aria-hidden="true" />
              <h3 className="text-[14px] font-bold text-[var(--iw-primary-deep)]">
                8. ปัญหาที่พบบ่อยและแนวทางแก้ไข
              </h3>
            </div>
            <div className="divide-y divide-[var(--iw-border)]">
              {guide.troubleshooting.map((tb, idx) => (
                <div key={idx} className="px-4 py-3 space-y-1 text-[13.5px]">
                  <div className="font-semibold text-[var(--iw-text)]">ปัญหา: {tb.problem}</div>
                  <div className="text-[var(--iw-text-secondary)]">แนวทางแก้ไข: {tb.solution}</div>
                </div>
              ))}
            </div>
          </div>

          {onNavigate && visibleRelatedLinks.length > 0 && (
            <div className="his-surface overflow-hidden">
              <div className="px-4 py-3 border-b border-[var(--iw-border)]">
                <h3 className="text-[14px] font-bold text-[var(--iw-primary-deep)]">เมนูที่เกี่ยวข้อง</h3>
              </div>
              <div className="divide-y divide-[var(--iw-border)]">
                {visibleRelatedLinks.map((link) => (
                  <button
                    key={link.view}
                    type="button"
                    onClick={() => handleSafeNavigate(link.view)}
                    className="w-full px-4 py-3 hover:bg-[var(--iw-surface-hover)] flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-bold text-[var(--iw-primary-deep)]">{link.label}</div>
                      <div className="text-[12.5px] text-[var(--iw-text-secondary)]">{link.reason}</div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-[var(--iw-primary)] shrink-0" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="px-4 sm:px-6 py-3.5 bg-[var(--iw-surface)] border-t border-[var(--iw-border)] flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            {onNavigate && canRoleAccessView('workflowGuide', userRole) && guideKey !== 'workflowGuide' && (
              <button
                type="button"
                onClick={() => handleSafeNavigate('workflowGuide')}
                className="px-3 py-2 rounded-lg text-[13px] font-semibold text-[var(--iw-primary-deep)] bg-[var(--iw-primary-soft)] hover:opacity-90 inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Compass className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>ผังขั้นตอนการทำงาน</span>
              </button>
            )}
            {onNavigate && canRoleAccessView('userManual', userRole) && guideKey !== 'userManual' && (
              <button
                type="button"
                onClick={() => handleSafeNavigate('userManual')}
                className="px-3 py-2 rounded-lg text-[13px] font-semibold text-[var(--iw-primary-deep)] bg-[var(--iw-surface)] border border-[var(--iw-border)] hover:bg-[var(--iw-surface-hover)] inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <BookOpen className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>เปิดศูนย์คู่มือทั้งหมด</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="ent-btn-primary w-full sm:w-auto"
          >
            ปิดคู่มือและทำงานต่อ
          </button>
        </div>
      </div>
    </div>
  );
}
