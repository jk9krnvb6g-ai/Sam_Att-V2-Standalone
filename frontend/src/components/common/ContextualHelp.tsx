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

import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  HelpCircle,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  AlertTriangle,
  ArrowRight,
  Compass,
  Info,
  Wrench,
  Search,
  X,
  PhoneCall,
} from 'lucide-react';
import { type UserRole } from '../../services/api.ts';
import { CenteredModal, StatusBadge } from './SharedComponents.tsx';
import {
  resolveSafeNavView,
  type NavAccessOptions,
  type NavViewKey,
} from '../layout/Sidebar.tsx';
import {
  getGuideEntry,
  getVisibleFaqsForRole,
  getVisibleGuidesForRole,
  getVisibleManualCategoriesForRole,
  ROLE_DISPLAY_NAMES,
  type GuideContextKey,
  type GuideStep,
  type ManualCategoryId,
} from '../../data/helpGuides.ts';
import { getVisibleWorkflowCategories } from '../../data/workflowConfig.ts';

export function canRoleAccessView(
  view: NavViewKey,
  role?: UserRole | null,
  options?: NavAccessOptions
): boolean {
  if (!role) return false;
  return resolveSafeNavView(view, role, options) === view;
}

/**
 * ปุ่มมาตรฐาน "วิธีใช้งานหน้านี้" สำหรับวางบริเวณ Header ของทุกหน้า (Help Level 2)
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
 * หน้าต่างกลางสำหรับคู่มือการใช้งานประจำหน้า (Contextual Help Center Modal — Help Level 2)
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
    <CenteredModal
      open={open}
      onClose={onClose}
      size="lg"
      kickerText={`วิธีใช้งานหน้านี้ · ${guide.menuLabel}`}
      title={guide.title}
      subtitle="เปิดอ่านและปิดกลับไปทำงานต่อได้ทันที ข้อมูลที่กรอกค้างไว้ในหน้าจอจะไม่สูญหาย"
      testId="contextual-help-drawer"
      hideDefaultCloseButton
      footerHint="กด Esc เพื่อปิดคู่มือและทำงานต่อ"
      footer={
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 w-full">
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
                <span>เปิดศูนย์คู่มือเต็มจอ</span>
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
      }
    >
      <div className="space-y-5 text-[14px]">
        {guide.readinessStatus === 'CONDITIONAL' && guide.readinessNote && (
          <div className="p-3.5 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/25 text-[var(--iw-warning-fg)] flex items-start gap-2.5 text-[13px] leading-relaxed">
            <Info className="w-4.5 h-4.5 shrink-0 mt-0.5 text-[var(--iw-warning-fg)]" aria-hidden="true" />
            <div>
              <div className="font-bold">{guide.readinessLabel}</div>
              <p className="mt-0.5 text-[var(--iw-text)]">{guide.readinessNote}</p>
            </div>
          </div>
        )}

        <div className="his-surface divide-y divide-[var(--iw-border)]">
          <div className="p-4">
            <h3 className="text-[14px] font-bold text-[var(--iw-primary-deep)]">1. หน้านี้ใช้ทำอะไร</h3>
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
    </CenteredModal>
  );
}

/**
 * หน้าต่างศูนย์ช่วยเหลือและคู่มือระบบแบบ Center Modal (Help Level 1)
 * เปิดจากไอคอนช่วยเหลือ (?) บน Top Header — ครอบคลุมคู่มือ, FAQ, ผังขั้นตอน, ข้อมูลระบบ/ติดต่อ
 * แสดงเฉพาะเนื้อหาและลิงก์ที่ตรงตามบทบาทสิทธิ์จริง (Role-Based Help)
 */
export function SystemHelpModal({
  open,
  onClose,
  userRole,
  canSubmitDepartmentShift = false,
  onNavigate,
}: {
  open: boolean;
  onClose: () => void;
  userRole: UserRole;
  canSubmitDepartmentShift?: boolean;
  onNavigate: (view: NavViewKey) => void;
}) {
  const allVisibleGuides = useMemo(() => getVisibleGuidesForRole(userRole), [userRole]);
  const allVisibleFaqs = useMemo(() => getVisibleFaqsForRole(userRole), [userRole]);
  const visibleCategories = useMemo(() => getVisibleManualCategoriesForRole(userRole), [userRole]);
  const visibleWorkflows = useMemo(() => getVisibleWorkflowCategories(userRole), [userRole]);

  const [tab, setTab] = useState<'GUIDES' | 'FAQ' | 'WORKFLOW'>('GUIDES');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<'ALL' | ManualCategoryId>('ALL');
  const [selectedGuideKey, setSelectedGuideKey] = useState<GuideContextKey>(
    () => allVisibleGuides[0]?.key || 'myAttendance'
  );
  const [openFaqIds, setOpenFaqIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!open) return;
    if (!allVisibleGuides.some((g) => g.key === selectedGuideKey) && allVisibleGuides[0]) {
      setSelectedGuideKey(allVisibleGuides[0].key);
    }
  }, [open, allVisibleGuides, selectedGuideKey]);

  const q = searchQuery.trim().toLowerCase();

  const filteredGuides = useMemo(() => {
    return allVisibleGuides.filter((g) => {
      if (selectedCategory !== 'ALL' && g.manualCategory !== selectedCategory) return false;
      if (!q) return true;
      const hay = [
        g.title,
        g.menuLabel,
        g.shortDesc,
        g.whatItDoes,
        ...g.searchKeywords,
        ...g.steps.map((s) => `${s.title} ${s.detail}`),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [allVisibleGuides, selectedCategory, q]);

  const filteredFaqs = useMemo(() => {
    if (!q) return allVisibleFaqs;
    return allVisibleFaqs.filter((f) =>
      `${f.question} ${f.answer} ${f.keywords.join(' ')}`.toLowerCase().includes(q)
    );
  }, [allVisibleFaqs, q]);

  const activeGuide =
    filteredGuides.find((g) => g.key === selectedGuideKey) || filteredGuides[0] || null;

  function handleSafeNav(view: NavViewKey) {
    if (!canRoleAccessView(view, userRole, { canSubmitDepartmentShift })) return;
    onClose();
    onNavigate(view);
  }

  return (
    <CenteredModal
      open={open}
      onClose={onClose}
      size="xl"
      kickerText={`ศูนย์ช่วยเหลือระบบ · สิทธิ์ ${ROLE_DISPLAY_NAMES[userRole]}`}
      title="คู่มือการใช้งาน ผังขั้นตอน และคำถามที่พบบ่อย"
      subtitle="เลือกอ่านคู่มือทีละขั้นตอน ค้นหาวิธีแก้ไขปัญหา หรือเปิดดูผังลำดับงานตามสิทธิ์ของคุณ"
      testId="system-help-modal"
      footerHint="กด Esc เพื่อปิดหน้าต่างช่วยเหลือและกลับไปทำงานต่อ"
      footer={
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 w-full">
          <div className="flex flex-wrap items-center gap-2">
            {canRoleAccessView('workflowGuide', userRole) && (
              <button
                type="button"
                onClick={() => handleSafeNav('workflowGuide')}
                className="ent-btn-secondary text-[13px]"
              >
                <Compass className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                <span>เปิดผังขั้นตอนเต็มจอ</span>
              </button>
            )}
            {canRoleAccessView('userManual', userRole) && (
              <button
                type="button"
                onClick={() => handleSafeNav('userManual')}
                className="ent-btn-secondary text-[13px]"
              >
                <BookOpen className="w-4 h-4 text-[var(--iw-primary)]" aria-hidden="true" />
                <span>เปิดคู่มือเต็มจอ</span>
              </button>
            )}
          </div>
          <button type="button" onClick={onClose} className="ent-btn-primary">
            ปิดหน้าต่างช่วยเหลือ
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Search & Mode Tabs */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="ent-tab-bar">
            <button
              type="button"
              onClick={() => setTab('GUIDES')}
              className={`ent-tab-btn text-[13px] ${tab === 'GUIDES' ? 'ent-tab-btn-active' : ''}`}
            >
              คู่มือตามโมดูล ({filteredGuides.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('FAQ')}
              className={`ent-tab-btn text-[13px] ${tab === 'FAQ' ? 'ent-tab-btn-active' : ''}`}
            >
              คำถามที่พบบ่อย ({filteredFaqs.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('WORKFLOW')}
              className={`ent-tab-btn text-[13px] ${tab === 'WORKFLOW' ? 'ent-tab-btn-active' : ''}`}
            >
              ผังขั้นตอน & ติดต่อ IT/HR
            </button>
          </div>

          {tab !== 'WORKFLOW' && (
            <div className="relative w-full md:w-80">
              <Search
                className="w-4 h-4 text-[var(--iw-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ค้นหาคู่มือหรือปัญหา เช่น NO_SCAN..."
                aria-label="ค้นหาคู่มือและคำถามที่พบบ่อย"
                className="ent-input ent-input-with-icon pr-8 w-full h-9 text-[13px]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="ล้างคำค้นหา"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[var(--iw-text-muted)] hover:text-[var(--iw-text)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* Tab 1: Role-Scoped Guides */}
        {tab === 'GUIDES' && (
          <div className="space-y-3">
            {visibleCategories.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedCategory('ALL')}
                  className={`px-2.5 py-1 rounded-lg text-[12px] font-semibold border transition-colors cursor-pointer ${
                    selectedCategory === 'ALL'
                      ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] border-[var(--iw-primary)]/40'
                      : 'bg-[var(--iw-surface)] text-[var(--iw-text-secondary)] border-[var(--iw-border)] hover:text-[var(--iw-text)]'
                  }`}
                >
                  ทั้งหมด ({allVisibleGuides.length})
                </button>
                {visibleCategories.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCategory(cat.id)}
                    className={`px-2.5 py-1 rounded-lg text-[12px] font-semibold border transition-colors cursor-pointer ${
                      selectedCategory === cat.id
                        ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] border-[var(--iw-primary)]/40'
                        : 'bg-[var(--iw-surface)] text-[var(--iw-text-secondary)] border-[var(--iw-border)] hover:text-[var(--iw-text)]'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              <div className="lg:col-span-4 his-surface divide-y divide-[var(--iw-border)] max-h-[52vh] overflow-y-auto">
                {filteredGuides.length === 0 ? (
                  <div className="p-6 text-center text-[13px] text-[var(--iw-text-muted)]">
                    ไม่พบหัวข้อคู่มือที่ตรงกับคำค้นหา
                  </div>
                ) : (
                  filteredGuides.map((g, idx) => {
                    const selected = activeGuide?.key === g.key;
                    return (
                      <button
                        key={g.key}
                        type="button"
                        onClick={() => setSelectedGuideKey(g.key)}
                        className={`w-full px-3.5 py-2.5 text-left transition-colors flex items-start gap-2.5 cursor-pointer ${
                          selected
                            ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
                            : 'hover:bg-[var(--iw-surface-hover)] text-[var(--iw-text)]'
                        }`}
                      >
                        <span
                          className={`w-5.5 h-5.5 rounded-full font-mono text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5 tabular-nums ${
                            selected
                              ? 'bg-[var(--iw-primary)] text-white'
                              : 'bg-[var(--iw-surface-subtle)] text-[var(--iw-text-secondary)]'
                          }`}
                        >
                          {idx + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-bold leading-snug">{g.menuLabel}</div>
                          <div className="text-[11.5px] text-[var(--iw-text-muted)] line-clamp-1 mt-0.5">
                            {g.shortDesc}
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              <div className="lg:col-span-8">
                {activeGuide ? (
                  <div className="his-surface p-4 sm:p-5 space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-3 border-b border-[var(--iw-border)]">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--iw-primary-deep)]">
                          <span>{activeGuide.menuLabel}</span>
                          <StatusBadge
                            tone={activeGuide.readinessStatus === 'READY' ? 'success' : 'warning'}
                          >
                            {activeGuide.readinessLabel}
                          </StatusBadge>
                        </div>
                        <h3 className="text-[16.5px] font-bold text-[var(--iw-text)] leading-snug">
                          {activeGuide.title}
                        </h3>
                        <p className="text-[13px] text-[var(--iw-text-secondary)] leading-relaxed">
                          {activeGuide.whatItDoes}
                        </p>
                      </div>
                      {activeGuide.targetView &&
                        activeGuide.targetView !== 'userManual' &&
                        canRoleAccessView(activeGuide.targetView, userRole, {
                          canSubmitDepartmentShift,
                        }) && (
                          <button
                            type="button"
                            onClick={() => handleSafeNav(activeGuide.targetView!)}
                            className="ent-btn-primary text-[12.5px] shrink-0"
                          >
                            <span>เปิดหน้านี้</span>
                            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        )}
                    </div>

                    <ExpandableStepList steps={activeGuide.steps} defaultExpandedAll={false} />

                    {activeGuide.precautions.length > 0 && (
                      <div className="rounded-lg bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/25 p-3 text-[12.5px] text-[var(--iw-text)] space-y-1">
                        <div className="font-bold text-[var(--iw-warning-fg)] flex items-center gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>ข้อควรระวังสำคัญ</span>
                        </div>
                        <ul className="list-disc pl-5 space-y-0.5">
                          {activeGuide.precautions.slice(0, 3).map((p, i) => (
                            <li key={i}>{p}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="his-surface p-8 text-center text-[13px] text-[var(--iw-text-muted)]">
                    เลือกหัวข้อคู่มือจากรายการด้านซ้ายเพื่ออ่านรายละเอียด
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Tab 2: FAQ */}
        {tab === 'FAQ' && (
          <div className="his-surface divide-y divide-[var(--iw-border)] max-h-[56vh] overflow-y-auto">
            {filteredFaqs.length === 0 ? (
              <div className="p-8 text-center text-[13.5px] text-[var(--iw-text-muted)]">
                ไม่พบคำถามที่ตรงกับคำค้นหา
              </div>
            ) : (
              filteredFaqs.map((faq, idx) => {
                const isOpen = Boolean(openFaqIds[faq.id]) || Boolean(q);
                const canGo =
                  faq.relatedView &&
                  canRoleAccessView(faq.relatedView, userRole, { canSubmitDepartmentShift });
                return (
                  <div key={faq.id}>
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() =>
                        setOpenFaqIds((prev) => ({ ...prev, [faq.id]: !prev[faq.id] }))
                      }
                      className="w-full px-4 py-3.5 flex items-start justify-between gap-3 text-left hover:bg-[var(--iw-surface-hover)] cursor-pointer"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <span className="w-6 h-6 rounded-full bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] font-mono text-[11.5px] font-bold flex items-center justify-center shrink-0 mt-0.5 tabular-nums">
                          {idx + 1}
                        </span>
                        <span className="text-[13.5px] font-semibold text-[var(--iw-text)]">
                          {faq.question}
                        </span>
                      </div>
                      {isOpen ? (
                        <ChevronUp className="w-4 h-4 text-[var(--iw-primary)] shrink-0 mt-0.5" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-[var(--iw-text-muted)] shrink-0 mt-0.5" />
                      )}
                    </button>
                    {isOpen && (
                      <div className="px-4 pb-3.5 pl-12 space-y-2 text-[13px] text-[var(--iw-text-secondary)]">
                        <p className="text-[var(--iw-text)] leading-relaxed">{faq.answer}</p>
                        <div className="flex flex-wrap gap-2">
                          {faq.relatedGuideKey && (
                            <button
                              type="button"
                              onClick={() => {
                                setTab('GUIDES');
                                setSelectedCategory('ALL');
                                setSelectedGuideKey(faq.relatedGuideKey!);
                              }}
                              className="text-[12.5px] font-semibold text-[var(--iw-primary-deep)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                            >
                              <BookOpen className="w-3.5 h-3.5" />
                              <span>อ่านคู่มือที่เกี่ยวข้อง</span>
                            </button>
                          )}
                          {canGo && (
                            <button
                              type="button"
                              onClick={() => handleSafeNav(faq.relatedView!)}
                              className="ent-btn-soft h-7 px-2.5 text-[12px]"
                            >
                              <span>ไปยังเมนูจริง</span>
                              <ArrowRight className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Tab 3: Workflow Overview & Support Info */}
        {tab === 'WORKFLOW' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {visibleWorkflows.map((cat) => (
                <div key={cat.id} className="his-surface p-4 flex flex-col justify-between gap-2.5">
                  <div>
                    <div className="text-[11.5px] font-bold text-[var(--iw-primary-deep)] tabular-nums">
                      ขั้นตอนกลุ่มที่ {cat.number} · {cat.steps.length} ขั้นตอน
                    </div>
                    <h4 className="text-[14px] font-bold text-[var(--iw-text)] mt-0.5">
                      {cat.title}
                    </h4>
                    <p className="text-[12.5px] text-[var(--iw-text-secondary)] mt-1 leading-relaxed">
                      {cat.shortDesc}
                    </p>
                  </div>
                  {cat.steps[0] &&
                    canRoleAccessView(cat.steps[0].targetView, userRole, {
                      canSubmitDepartmentShift,
                    }) && (
                    <button
                      type="button"
                      onClick={() => handleSafeNav(cat.steps[0].targetView)}
                      className="text-[12.5px] font-semibold text-[var(--iw-primary-deep)] hover:underline inline-flex items-center gap-1 self-start cursor-pointer"
                    >
                      <span>ไปที่ {cat.steps[0].targetMenuLabel}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div className="his-surface p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[var(--iw-surface-2)]">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-lg bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] flex items-center justify-center shrink-0">
                  <PhoneCall className="w-4.5 h-4.5" aria-hidden="true" />
                </div>
                <div className="space-y-0.5 text-[13px]">
                  <div className="font-bold text-[var(--iw-text)]">
                    ข้อมูลระบบและการติดต่อช่วยเหลือ · Sam_Att V2 Standalone (v2.0.0)
                  </div>
                  <p className="text-[12.5px] text-[var(--iw-text-secondary)]">
                    หากบัญชีผู้ใช้ยังไม่ผูกชื่อบุคลากร ลืมรหัสผ่าน หรือพบปัญหาเครื่องสแกน กรุณาติดต่อกลุ่มงานบริหารงานทั่วไป (งานบุคคล HR) หรือศูนย์คอมพิวเตอร์/IT โรงพยาบาลสามชุก
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </CenteredModal>
  );
}
