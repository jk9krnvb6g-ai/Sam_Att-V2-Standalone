/**
 * ============================================================================
 * SAM_ATT V2 — INTELLIGENT WORKSPACE SHARED DESIGN SYSTEM KIT (MASTER HOTFIX #02)
 * File: frontend/src/components/workspace/IntelligentWorkspaceKit.tsx
 * ============================================================================
 * Reusable enterprise components enforcing:
 * - Master Hotfix #02 design tokens (#7965B2 primary, #F5F6FA canvas, #FFFFFF surface)
 * - Noto Sans Thai typography scale (26-28px page heading, 18-20px section, 28-32px KPI)
 * - Tabular numerals, accessible WCAG AA contrast in Light & Dark modes
 * - Smart Motion (compositor-only, respects prefers-reduced-motion & user toggle)
 * - Honest runtime visualization (zero fabricated progress or inferred online states)
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  XCircle,
  Clock,
  Loader2,
  HelpCircle,
  Ban,
  RefreshCw,
  SlidersHorizontal,
  ChevronRight,
  Radio,
  Wifi,
  WifiOff,
  MapPin,
  Server,
  ShieldCheck,
  Database,
  Cpu,
  HardDrive,
  Monitor,
  Activity,
} from 'lucide-react';
import { useTheme } from '../common/ThemeContext.tsx';
import { CenteredModal, StatusBadge, type StatusTone } from '../common/SharedComponents.tsx';

/* -------------------------------------------------------------------------- */
/* 1. Smart Motion Hook — KPI Count-Up (only for real loaded numeric values)  */
/* -------------------------------------------------------------------------- */
export function useAnimatedNumber(target: number | null | undefined, durationMs = 520): number {
  const { motionReduced } = useTheme();
  const safeTarget = typeof target === 'number' && Number.isFinite(target) ? target : 0;
  const [display, setDisplay] = useState<number>(safeTarget);
  const prevRef = useRef<number>(safeTarget);

  useEffect(() => {
    if (motionReduced || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      prevRef.current = safeTarget;
      setDisplay(safeTarget);
      return;
    }
    const startVal = prevRef.current;
    const delta = safeTarget - startVal;
    if (delta === 0) {
      setDisplay(safeTarget);
      return;
    }
    let rafId = 0;
    const startedAt = performance.now();

    const step = (now: number) => {
      const elapsed = now - startedAt;
      const ratio = Math.min(1, elapsed / durationMs);
      const eased = 1 - Math.pow(1 - ratio, 3);
      const nextVal = Math.round(startVal + delta * eased);
      setDisplay(nextVal);
      if (ratio < 1) {
        rafId = window.requestAnimationFrame(step);
      } else {
        prevRef.current = safeTarget;
        setDisplay(safeTarget);
      }
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      prevRef.current = safeTarget;
    };
  }, [safeTarget, durationMs, motionReduced]);

  return display;
}

/* -------------------------------------------------------------------------- */
/* 2. MetricCard — Prominent 28-32px Tabular KPI Card with Optional Drilldown */
/* -------------------------------------------------------------------------- */
export type MetricTone =
  | 'primary'
  | 'brand'
  | 'neutral'
  | 'default'
  | 'success'
  | 'warning'
  | 'error'
  | 'danger'
  | 'special'
  | 'info';

export type MetricCardTone = MetricTone;

function normalizeMetricTone(
  tone: MetricTone | undefined
): 'primary' | 'neutral' | 'success' | 'warning' | 'error' | 'special' | 'info' {
  if (!tone || tone === 'primary' || tone === 'brand') return 'primary';
  if (tone === 'default' || tone === 'neutral') return 'neutral';
  if (tone === 'danger' || tone === 'error') return 'error';
  if (tone === 'special') return 'special';
  return tone;
}

export function MetricCard({
  label,
  value,
  numericValue,
  unit,
  supportingText,
  subtitle,
  icon,
  tone = 'primary',
  loading = false,
  onClick,
  active = false,
  actionLabel,
  testId,
}: {
  label: string;
  value?: React.ReactNode;
  numericValue?: number | null;
  unit?: string;
  supportingText?: React.ReactNode;
  subtitle?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: MetricTone;
  loading?: boolean;
  onClick?: () => void;
  active?: boolean;
  actionLabel?: string;
  testId?: string;
}) {
  const effectiveNumeric =
    numericValue !== undefined
      ? numericValue
      : typeof value === 'number' && Number.isFinite(value)
        ? value
        : null;
  const animatedVal = useAnimatedNumber(effectiveNumeric ?? 0);
  const resolvedTone = normalizeMetricTone(tone);
  const resolvedSupport = supportingText ?? subtitle;

  const iconBgMap: Record<'primary' | 'neutral' | 'success' | 'warning' | 'error' | 'special' | 'info', string> = {
    primary: 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]',
    neutral: 'bg-[var(--iw-surface-2)] text-[var(--iw-text-secondary)]',
    success: 'bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)]',
    warning: 'bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)]',
    error: 'bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)]',
    special: 'bg-[var(--iw-special-soft)] text-[var(--iw-special-fg)]',
    info: 'bg-[var(--iw-info-soft)] text-[var(--iw-info-fg)]',
  };

  const valueColorMap: Record<'primary' | 'neutral' | 'success' | 'warning' | 'error' | 'special' | 'info', string> = {
    primary: 'text-[var(--iw-primary-deep)]',
    neutral: 'text-[var(--iw-text)]',
    success: 'text-[var(--iw-success-fg)]',
    warning: 'text-[var(--iw-warning-fg)]',
    error: 'text-[var(--iw-danger-fg)]',
    special: 'text-[var(--iw-special-fg)]',
    info: 'text-[var(--iw-info-fg)]',
  };

  const renderedValue =
    loading ? (
      <span className="inline-block h-8 w-20 rounded-md bg-[var(--iw-border)] animate-pulse" />
    ) : effectiveNumeric !== null && effectiveNumeric !== undefined ? (
      animatedVal.toLocaleString('th-TH')
    ) : value !== undefined ? (
      value
    ) : (
      '—'
    );

  const body = (
    <div className="flex flex-col justify-between h-full gap-3">
      <div className="flex items-start justify-between gap-3">
        <span className="text-[13px] font-semibold text-[var(--iw-text-secondary)] leading-snug">
          {label}
        </span>
        {icon && (
          <div
            className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${iconBgMap[resolvedTone]}`}
            aria-hidden="true"
          >
            {icon}
          </div>
        )}
      </div>

      <div className="space-y-1">
        <div className="flex items-baseline gap-1.5">
          <span
            className={`text-[28px] sm:text-[30px] font-bold tracking-tight leading-none tabular-nums ${valueColorMap[resolvedTone]}`}
          >
            {renderedValue}
          </span>
          {unit && !loading && (
            <span className="text-[13px] font-medium text-[var(--iw-text-muted)]">{unit}</span>
          )}
        </div>
        {resolvedSupport && (
          <div className="text-[12.5px] text-[var(--iw-text-muted)] leading-snug">
            {resolvedSupport}
          </div>
        )}
      </div>

      {onClick && (
        <div className="pt-2 border-t border-[var(--iw-border)] flex items-center justify-between text-[12px] font-semibold text-[var(--iw-primary)]">
          <span>{active ? 'กำลังกรอง · คลิกเพื่อล้าง' : actionLabel || 'ดูรายละเอียด'}</span>
          <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
        </div>
      )}
    </div>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-pressed={Boolean(active)}
        data-testid={testId}
        className={`iw-card iw-card-interactive p-5 text-left w-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--iw-primary)] ${
          active
            ? 'ring-2 ring-[var(--iw-primary)] border-[var(--iw-primary)] bg-[var(--iw-primary-soft)]/50'
            : ''
        }`}
      >
        {body}
      </button>
    );
  }

  return (
    <div data-testid={testId} className="iw-card p-5">
      {body}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. SkeletonLoader — Clean Surface Skeleton matching Target Geometry        */
/* -------------------------------------------------------------------------- */
export function SkeletonLoader({
  variant = 'cards',
  count = 4,
}: {
  variant?: 'cards' | 'card' | 'kpi' | 'rows' | 'table' | 'panel';
  count?: number;
}) {
  if (variant === 'cards' || variant === 'kpi') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4" aria-busy="true" aria-label="กำลังโหลดข้อมูล">
        {Array.from({ length: count }).map((_, i) => (
          <div key={i} className="iw-card p-5 space-y-3 animate-pulse">
            <div className="flex items-center justify-between">
              <div className="h-3.5 w-24 rounded bg-[var(--iw-border)]" />
              <div className="h-9 w-9 rounded-lg bg-[var(--iw-border)]" />
            </div>
            <div className="h-8 w-20 rounded bg-[var(--iw-border)]" />
            <div className="h-3 w-32 rounded bg-[var(--iw-border)]" />
          </div>
        ))}
      </div>
    );
  }

  if (variant === 'rows' || variant === 'table') {
    return (
      <div className="iw-card p-5 space-y-3 animate-pulse" aria-busy="true" aria-label="กำลังโหลดรายการ">
        {Array.from({ length: count }).map((_, i) => (
          <div key={i} className="flex items-center justify-between gap-4 py-2 border-b border-[var(--iw-border)] last:border-b-0">
            <div className="space-y-1.5 flex-1">
              <div className="h-3.5 w-48 rounded bg-[var(--iw-border)]" />
              <div className="h-3 w-72 max-w-full rounded bg-[var(--iw-border)]" />
            </div>
            <div className="h-7 w-24 rounded-md bg-[var(--iw-border)] shrink-0" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="iw-card p-6 space-y-4 animate-pulse" aria-busy="true" aria-label="กำลังโหลดแผงข้อมูล">
      <div className="h-5 w-48 rounded bg-[var(--iw-border)]" />
      <div className="h-32 w-full rounded-lg bg-[var(--iw-surface-2)]" />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. FilterBar — Consistent Compact Horizontal Filter Toolbar                */
/* -------------------------------------------------------------------------- */
export function FilterBar({
  children,
  actions,
  className = '',
}: {
  children: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`iw-card px-4 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${className}`}
      aria-label="แถบตัวกรองข้อมูล"
    >
      <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-0">{children}</div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 5. SmartDataTable — Responsive Enterprise Table Wrapper                    */
/* -------------------------------------------------------------------------- */
export interface SmartTableColumn<T = Record<string, unknown>> {
  key: string;
  header: string;
  align?: 'left' | 'center' | 'right';
  width?: string;
  render?: (row: T, index: number) => React.ReactNode;
}

export function SmartDataTable({
  title,
  subtitle,
  toolbar,
  children,
  footer,
  loading = false,
  empty = false,
  emptyTitle = 'ไม่พบข้อมูลตามเงื่อนไขที่เลือก',
  emptyDescription = 'ลองปรับเปลี่ยนช่วงวันที่หรือเงื่อนไขตัวกรองด้านบน',
  emptyAction,
}: {
  title?: string;
  subtitle?: string;
  toolbar?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  loading?: boolean;
  empty?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: React.ReactNode;
}) {
  return (
    <div className="ent-table-wrapper">
      {(title || toolbar) && (
        <div className="px-5 py-4 border-b border-[var(--iw-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          {title && (
            <div className="min-w-0">
              <h3 className="text-[16px] font-bold text-[var(--iw-text)]">{title}</h3>
              {subtitle && (
                <p className="text-[12.5px] text-[var(--iw-text-muted)] mt-0.5">{subtitle}</p>
              )}
            </div>
          )}
          {toolbar && <div className="flex flex-wrap items-center gap-2 shrink-0">{toolbar}</div>}
        </div>
      )}

      {loading ? (
        <div className="p-5">
          <SkeletonLoader variant="rows" count={5} />
        </div>
      ) : empty ? (
        <div className="px-6 py-12 text-center space-y-2">
          <div className="text-[15px] font-semibold text-[var(--iw-text)]">{emptyTitle}</div>
          <p className="text-[13px] text-[var(--iw-text-muted)] max-w-md mx-auto">
            {emptyDescription}
          </p>
          {emptyAction && <div className="pt-2">{emptyAction}</div>}
        </div>
      ) : (
        <div className="overflow-x-auto">{children}</div>
      )}

      {footer && (
        <div className="px-5 py-3 border-t border-[var(--iw-border)] bg-[var(--iw-surface-2)]">
          {footer}
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 6. ActionCenter — Prioritized Operational Action Queue (Executive Panel)   */
/* -------------------------------------------------------------------------- */
export interface ActionCenterItem {
  id: string;
  title: string;
  description: string;
  count?: number;
  unit?: string;
  severity?: 'error' | 'warning' | 'info' | 'success';
  priority?: 'critical' | 'high' | 'medium' | 'low' | 'normal';
  ctaLabel?: string;
  actionLabel?: string;
  onAction: () => void;
}

export function ActionCenter({
  title = 'ศูนย์รายการที่ต้องดำเนินการ',
  subtitle = 'จัดลำดับความสำคัญตามข้อมูลจริงในระบบ',
  items,
  headerAction,
  loading = false,
  emptyText = 'ไม่มีรายการค้างที่ต้องดำเนินการเร่งด่วนในขณะนี้',
}: {
  title?: string;
  subtitle?: string;
  items: ActionCenterItem[];
  headerAction?: React.ReactNode;
  loading?: boolean;
  emptyText?: string;
}) {
  const resolveTone = (item: ActionCenterItem): StatusTone => {
    if (item.severity === 'error' || item.priority === 'critical' || item.priority === 'high') {
      return 'danger';
    }
    if (item.severity === 'warning' || item.priority === 'medium') {
      return 'warning';
    }
    if (item.severity === 'success') {
      return 'success';
    }
    return 'info';
  };

  return (
    <section className="iw-card p-5 flex flex-col h-full">
      <div className="flex items-start justify-between gap-2 pb-4 border-b border-[var(--iw-border)]">
        <div className="min-w-0">
          <h2 className="text-[18px] font-bold text-[var(--iw-text)] leading-snug">{title}</h2>
          <p className="text-[12.5px] text-[var(--iw-text-muted)] mt-0.5">{subtitle}</p>
        </div>
        {headerAction ? (
          <div className="shrink-0">{headerAction}</div>
        ) : (
          <SlidersHorizontal className="w-4 h-4 text-[var(--iw-text-muted)] mt-1 shrink-0" aria-hidden="true" />
        )}
      </div>

      {loading ? (
        <div className="pt-4 space-y-3 animate-pulse">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-16 rounded-lg bg-[var(--iw-surface-2)]" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center py-8 gap-2">
          <CheckCircle2 className="w-8 h-8 text-[var(--iw-success)]" aria-hidden="true" />
          <div className="text-[14px] font-semibold text-[var(--iw-text)]">{emptyText}</div>
        </div>
      ) : (
        <div className="divide-y divide-[var(--iw-border)] flex-1">
          {items.map((item) => (
            <div key={item.id} className="py-3.5 flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[14px] font-semibold text-[var(--iw-text)]">
                    {item.title}
                  </span>
                  {item.count !== undefined && (
                    <StatusBadge
                      compact
                      tone={resolveTone(item)}
                      label={`${item.count.toLocaleString('th-TH')} ${item.unit || 'รายการ'}`}
                    />
                  )}
                </div>
                <p className="text-[12.5px] text-[var(--iw-text-muted)] leading-snug">
                  {item.description}
                </p>
              </div>
              <button
                type="button"
                onClick={item.onAction}
                className="ent-btn-secondary !min-h-[34px] !px-3 !text-[12.5px] shrink-0"
              >
                <span>{item.ctaLabel || item.actionLabel || 'ดำเนินการ'}</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 7. DetailDrawer & EvidenceDrawer — Semantic Drawers with Smart Motion      */
/* -------------------------------------------------------------------------- */
export function DetailDrawer({
  open,
  onClose,
  title,
  subtitle,
  kicker,
  footer,
  testId,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  kicker?: string;
  widthClass?: string;
  footer?: React.ReactNode;
  testId?: string;
  children: React.ReactNode;
}) {
  return (
    <CenteredModal
      open={open}
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      kickerText={kicker}
      footer={footer}
      size="lg"
      testId={testId || 'detail-centered-modal'}
    >
      <div className="iw-drawer-enter">
        {children}
      </div>
    </CenteredModal>
  );
}

export function EvidenceDrawer(props: React.ComponentProps<typeof DetailDrawer>) {
  return <DetailDrawer {...props} />;
}

/* -------------------------------------------------------------------------- */
/* 8. JobProgress — Honest Determinate / Indeterminate Progress Bar           */
/* -------------------------------------------------------------------------- */
export function JobProgress({
  status,
  current,
  total,
  percent,
  indeterminate,
  label,
  detail,
  tone,
}: {
  status?: string;
  current?: number | null;
  total?: number | null;
  percent?: number | null;
  indeterminate?: boolean;
  label?: string;
  detail?: string;
  tone?: string;
}) {
  const effectiveStatus = String(status || '').toUpperCase();
  const isRunning =
    Boolean(indeterminate) ||
    effectiveStatus === 'RUNNING' ||
    effectiveStatus === 'RETRYING' ||
    effectiveStatus === 'CANCELLATION_PENDING';
  const hasGranular =
    typeof current === 'number' && typeof total === 'number' && total > 0 && current >= 0;
  const hasPercent = typeof percent === 'number' && Number.isFinite(percent);
  const pct = hasGranular
    ? Math.min(100, Math.round((current! / total!) * 100))
    : hasPercent
      ? Math.max(0, Math.min(100, Math.round(percent!)))
      : null;

  const barColor =
    effectiveStatus === 'SUCCESS' || tone === 'success'
      ? 'bg-[var(--iw-success-accent)]'
      : effectiveStatus === 'FAILED' || effectiveStatus === 'TERMINATION_UNCONFIRMED' || tone === 'danger' || tone === 'error'
        ? 'bg-[var(--iw-error-accent)]'
        : effectiveStatus === 'WAITING_APPROVAL' || effectiveStatus === 'SKIPPED' || tone === 'warning'
          ? 'bg-[var(--iw-warning-accent)]'
          : 'bg-[var(--iw-primary)]';

  return (
    <div className="space-y-1.5">
      {(label || detail || pct !== null) && (
        <div className="flex items-center justify-between gap-2 text-[12px]">
          <span className="text-[var(--iw-text-secondary)] truncate">
            {label || 'ความคืบหน้า'}
            {detail ? ` · ${detail}` : ''}
          </span>
          <span className="font-mono tabular-nums text-[var(--iw-text-muted)] shrink-0">
            {hasGranular
              ? `${current}/${total} (${pct}%)`
              : pct !== null
                ? `${pct}%`
                : isRunning
                  ? 'กำลังทำงาน...'
                  : effectiveStatus === 'SUCCESS' || tone === 'success'
                    ? 'เสร็จสมบูรณ์'
                    : effectiveStatus || 'พร้อมทำงาน'}
          </span>
        </div>
      )}
      <div
        className="h-2 w-full rounded-full bg-[var(--iw-surface-2)] border border-[var(--iw-border)] overflow-hidden relative"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct !== null ? pct : effectiveStatus === 'SUCCESS' ? 100 : undefined}
      >
        {isRunning && pct === null ? (
          <div className="h-full rounded-full bg-[var(--iw-primary)] iw-indeterminate-bar" />
        ) : (
          <div
            className={`h-full rounded-full transition-[width] duration-300 ${barColor}`}
            style={{
              width: `${pct !== null ? pct : effectiveStatus === 'SUCCESS' || tone === 'success' ? 100 : effectiveStatus === 'QUEUED' ? 8 : isRunning ? 35 : 0}%`,
            }}
          />
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 9. WorkflowPipeline — Prominent Multi-Stage Operational Monitor            */
/* -------------------------------------------------------------------------- */
export type PipelineStageState =
  | 'idle'
  | 'pending'
  | 'active'
  | 'completed'
  | 'failed'
  | 'warning'
  | 'skipped';

export type WorkflowStageStatus =
  | PipelineStageState
  | 'pass'
  | 'running'
  | 'fail'
  | 'blocked';

export interface WorkflowStageItem {
  id: string;
  stepNumber?: number;
  title: string;
  detail?: string;
  description?: string;
  state?: PipelineStageState;
  status?: WorkflowStageStatus;
}

function normalizePipelineState(raw: WorkflowStageStatus | undefined): PipelineStageState {
  if (!raw) return 'idle';
  if (raw === 'pass' || raw === 'completed') return 'completed';
  if (raw === 'running' || raw === 'active') return 'active';
  if (raw === 'fail' || raw === 'failed') return 'failed';
  if (raw === 'blocked' || raw === 'warning') return 'warning';
  return raw;
}

export function WorkflowPipeline({
  title,
  subtitle,
  stages,
  statusBadge,
  footerNote,
  testId,
}: {
  title: string;
  subtitle?: string;
  stages: WorkflowStageItem[];
  statusBadge?: React.ReactNode;
  footerNote?: React.ReactNode;
  testId?: string;
}) {
  const stageStyles: Record<PipelineStageState, { box: string; num: string; label: string }> = {
    idle: {
      box: 'bg-[var(--iw-surface-2)] border-[var(--iw-border)]',
      num: 'bg-[var(--iw-border)] text-[var(--iw-text-secondary)]',
      label: 'รอดำเนินการ',
    },
    pending: {
      box: 'bg-[var(--iw-surface-2)] border-[var(--iw-border)]',
      num: 'bg-[var(--iw-border)] text-[var(--iw-text-secondary)]',
      label: 'รอคิว',
    },
    active: {
      box: 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)] shadow-sm',
      num: 'bg-[var(--iw-primary)] text-white',
      label: 'กำลังทำงาน',
    },
    completed: {
      box: 'bg-[var(--iw-success-soft)] border-[var(--iw-success)]/35',
      num: 'bg-[var(--iw-success-accent)] text-white',
      label: 'เสร็จสิ้น',
    },
    failed: {
      box: 'bg-[var(--iw-error-soft)] border-[var(--iw-error)]/40',
      num: 'bg-[var(--iw-error-accent)] text-white',
      label: 'ล้มเหลว',
    },
    warning: {
      box: 'bg-[var(--iw-warning-soft)] border-[var(--iw-warning)]/40',
      num: 'bg-[var(--iw-warning-accent)] text-white',
      label: 'รอตรวจสอบ',
    },
    skipped: {
      box: 'bg-[var(--iw-surface-2)] border-[var(--iw-border)] opacity-80',
      num: 'bg-[var(--iw-text-muted)] text-white',
      label: 'ข้ามขั้นตอน',
    },
  };

  const gridCols =
    stages.length === 5
      ? 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5'
      : 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6';

  return (
    <section data-testid={testId} className="iw-card p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div>
          <h2 className="text-[18px] font-bold text-[var(--iw-text)]">{title}</h2>
          {subtitle && (
            <p className="text-[13px] text-[var(--iw-text-muted)] mt-0.5">{subtitle}</p>
          )}
        </div>
        {statusBadge && <div className="shrink-0">{statusBadge}</div>}
      </div>

      <div className={`grid ${gridCols} gap-3`}>
        {stages.map((stage, idx) => {
          const resolvedState = normalizePipelineState(stage.state ?? stage.status);
          const st = stageStyles[resolvedState];
          const textDetail = stage.detail ?? stage.description;
          const num = stage.stepNumber ?? idx + 1;
          return (
            <div
              key={stage.id}
              className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 transition-colors duration-200 ${st.box}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`w-6 h-6 rounded-md text-[12px] font-bold font-mono tabular-nums flex items-center justify-center shrink-0 ${st.num}`}
                >
                  {resolvedState === 'active' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : resolvedState === 'completed' ? (
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : resolvedState === 'failed' ? (
                    <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    num
                  )}
                </span>
                <span className="text-[11.5px] font-semibold text-[var(--iw-text-secondary)]">
                  {st.label}
                </span>
              </div>

              <div className="space-y-1">
                <div className="text-[13.5px] font-bold text-[var(--iw-text)] leading-snug">
                  {stage.title}
                </div>
                {textDetail && (
                  <p className="text-[12px] text-[var(--iw-text-secondary)] leading-snug">
                    {textDetail}
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {footerNote && (
        <div className="pt-2 border-t border-[var(--iw-border)] text-[12.5px] text-[var(--iw-text-muted)]">
          {footerNote}
        </div>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 10. DeviceCard — Biometric Scanner Device Card (Real Runtime State Only)   */
/* -------------------------------------------------------------------------- */
export interface ScannerDeviceCardData {
  id: number | string;
  machineNo: number | string;
  deviceName: string;
  model?: string | null;
  location?: string | null;
  locationName?: string | null;
  ipAddress?: string;
  port?: number | null;
  devicePort?: number | null;
  hideNetworkAddress?: boolean;
  isEnabled: boolean;
  networkState?: 'ONLINE' | 'OFFLINE' | 'UNKNOWN' | 'DISABLED';
  networkStatus?: 'ONLINE' | 'OFFLINE' | 'UNKNOWN' | 'DISABLED' | 'online' | 'offline' | 'unknown' | 'disabled';
  lastSuccessfulSync?: string | null;
  lastSyncAt?: string | null;
  lastTimeCheck?: string | null;
  clockDiffLabel?: string | null;
  hasClockDrift?: boolean;
  busy?: boolean;
  actions?: React.ReactNode;
  onInspect?: () => void;
}

export type DeviceCardData = ScannerDeviceCardData;

export function DeviceCard({
  device,
  onReadTime,
  onAdjustTime,
  canAdjustTime = false,
  onSyncDevice,
  onInspect,
}: {
  device: ScannerDeviceCardData;
  onReadTime?: () => void;
  onAdjustTime?: () => void;
  canAdjustTime?: boolean;
  onSyncDevice?: () => void;
  onInspect?: () => void;
}) {
  const effectiveOnInspect = onInspect ?? device.onInspect;
  const displayLocation = device.location ?? device.locationName;
  const effectiveNetwork = String(device.networkState ?? device.networkStatus ?? 'UNKNOWN').toUpperCase();
  const effectiveLastSync = device.lastSuccessfulSync ?? device.lastSyncAt;
  const networkTone: StatusTone =
    effectiveNetwork === 'ONLINE'
      ? 'success'
      : effectiveNetwork === 'OFFLINE'
        ? 'danger'
        : 'neutral';

  const networkLabel =
    effectiveNetwork === 'ONLINE'
      ? 'ออนไลน์'
      : effectiveNetwork === 'OFFLINE'
        ? 'ออฟไลน์'
        : effectiveNetwork === 'DISABLED'
          ? 'ปิดใช้งาน'
          : 'ยังไม่ตรวจสอบเครือข่าย';

  return (
    <article
      role={effectiveOnInspect ? 'button' : undefined}
      tabIndex={effectiveOnInspect ? 0 : undefined}
      onClick={effectiveOnInspect}
      onKeyDown={
        effectiveOnInspect
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                effectiveOnInspect();
              }
            }
          : undefined
      }
      className={`iw-card iw-card-interactive p-5 flex flex-col justify-between gap-4 ${
        effectiveOnInspect
          ? 'cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--iw-primary)]'
          : ''
      }`}
    >
      <div className="space-y-3">
        {/* Header: Title + Distinct Enabled vs Network State */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] font-mono text-[12px] font-bold shrink-0">
                #{device.machineNo}
              </span>
              <h3 className="text-[15.5px] font-bold text-[var(--iw-text)] truncate">
                {device.deviceName}
              </h3>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] text-[var(--iw-text-muted)]">
              <span>{device.model || 'ไม่ระบุรุ่น'}</span>
              {displayLocation && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="w-3 h-3" aria-hidden="true" />
                    {displayLocation}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-col items-end gap-1 shrink-0">
            <StatusBadge
              compact
              tone={device.isEnabled ? 'brand' : 'neutral'}
              label={device.isEnabled ? 'เปิดใช้งาน' : 'ปิดใช้งานเครื่อง'}
            />
            <StatusBadge
              compact
              tone={networkTone}
              icon={
                effectiveNetwork === 'ONLINE' ? (
                  <Wifi className="w-3 h-3" aria-hidden="true" />
                ) : effectiveNetwork === 'OFFLINE' ? (
                  <WifiOff className="w-3 h-3" aria-hidden="true" />
                ) : (
                  <HelpCircle className="w-3 h-3" aria-hidden="true" />
                )
              }
              label={networkLabel}
            />
          </div>
        </div>

        {/* Network Endpoint & Real Telemetry */}
        <div className="rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)] p-3 grid grid-cols-2 gap-2.5 text-[12.5px]">
          <div>
            {device.hideNetworkAddress ? (
              <>
                <div className="text-[var(--iw-text-muted)]">รหัสเครื่อง / รุ่น</div>
                <div className="font-mono font-semibold text-[var(--iw-text)] tabular-nums mt-0.5">
                  #{device.machineNo} · {device.model || 'เครื่องสแกน'}
                </div>
              </>
            ) : (
              <>
                <div className="text-[var(--iw-text-muted)]">ที่อยู่ IP : พอร์ต</div>
                <div className="font-mono font-semibold text-[var(--iw-text)] tabular-nums mt-0.5">
                  {device.ipAddress}
                  {(device.port ?? device.devicePort) ? `:${device.port ?? device.devicePort}` : ' (ไม่ระบุพอร์ต)'}
                </div>
              </>
            )}
          </div>
          <div>
            <div className="text-[var(--iw-text-muted)]">ส่วนต่างเวลาเครื่อง</div>
            <div
              className={`font-semibold mt-0.5 tabular-nums ${
                device.hasClockDrift
                  ? 'text-[var(--iw-warning)]'
                  : device.clockDiffLabel
                    ? 'text-[var(--iw-success)]'
                    : 'text-[var(--iw-text-muted)]'
              }`}
            >
              {device.clockDiffLabel || 'ยังไม่อ่านเวลา'}
            </div>
          </div>
          <div>
            <div className="text-[var(--iw-text-muted)]">ซิงก์สำเร็จล่าสุด</div>
            <div className="font-mono text-[12px] text-[var(--iw-text)] tabular-nums mt-0.5">
              {effectiveLastSync || '—'}
            </div>
          </div>
          <div>
            <div className="text-[var(--iw-text-muted)]">ตรวจเวลาล่าสุด</div>
            <div className="font-mono text-[12px] text-[var(--iw-text)] tabular-nums mt-0.5">
              {device.lastTimeCheck || '—'}
            </div>
          </div>
        </div>
      </div>

      {/* Actions */}
      <div
        className="pt-2 border-t border-[var(--iw-border)] flex flex-wrap items-center gap-2"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        {device.actions}
        {onReadTime && (
          <button
            type="button"
            disabled={device.busy || !device.isEnabled}
            onClick={onReadTime}
            className="ent-btn-secondary !min-h-[36px] !px-3 !text-[12.5px] flex-1"
          >
            {device.busy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Clock className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>อ่านเวลา</span>
          </button>
        )}
        {canAdjustTime && onAdjustTime && (
          <button
            type="button"
            disabled={device.busy || !device.isEnabled}
            onClick={onAdjustTime}
            className="ent-btn-primary !min-h-[36px] !px-3 !text-[12.5px] flex-1"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>ปรับเวลา</span>
          </button>
        )}
        {onSyncDevice && (
          <button
            type="button"
            disabled={device.busy || !device.isEnabled}
            onClick={onSyncDevice}
            className="ent-btn-secondary !min-h-[36px] !px-3 !text-[12.5px]"
            title="ซิงก์ข้อมูลสแกนจากเครื่องนี้"
          >
            <Radio className="w-3.5 h-3.5" aria-hidden="true" />
            <span>ซิงก์</span>
          </button>
        )}
      </div>
    </article>
  );
}

/* -------------------------------------------------------------------------- */
/* 11. SystemTopology — Interactive 2D Architecture Health Graph              */
/* -------------------------------------------------------------------------- */
export type TopologyHealthState =
  | 'HEALTHY'
  | 'WARNING'
  | 'CRITICAL'
  | 'UNKNOWN'
  | 'DISABLED'
  | 'STALE';

export interface TopologyComponentNode {
  id?: string;
  key?: string;
  label: string;
  sublabel?: string;
  category?: 'frontend' | 'backend' | 'database' | 'scanner' | 'automation' | 'backup' | 'other';
  tier?: 'client' | 'frontend' | 'core' | 'backend' | 'infra';
  state: TopologyHealthState;
  summary?: string;
  detail?: string;
  metrics?: Record<string, unknown>;
  checkedAt?: string | null;
  icon?: React.ReactNode;
}

export type TopologyNodeData = TopologyComponentNode;

export function normalizeTopologyHealthState(rawStatus: string | undefined | null): TopologyHealthState {
  const s = String(rawStatus || '').toUpperCase();
  if (s === 'HEALTHY' || s === 'OK' || s === 'READY') return 'HEALTHY';
  if (s === 'WARNING' || s === 'DEGRADED' || s === 'WARN') return 'WARNING';
  if (s === 'CRITICAL' || s === 'ERROR' || s === 'FAILED' || s === 'DOWN') return 'CRITICAL';
  if (s === 'DISABLED' || s === 'STANDBY' || s === 'OFF') return 'DISABLED';
  if (s === 'STALE' || s === 'OUTDATED') return 'STALE';
  return 'UNKNOWN';
}

export function SystemTopology({
  nodes,
  selectedKey,
  selectedNodeId,
  onSelectNode,
  testId = 'system-topology-graph',
}: {
  nodes: TopologyComponentNode[];
  selectedKey?: string | null;
  selectedNodeId?: string | null;
  onSelectNode: (node: TopologyComponentNode) => void;
  testId?: string;
}) {
  const activeSelection = selectedKey ?? selectedNodeId ?? null;

  const stateConfig: Record<
    TopologyHealthState,
    { label: string; border: string; bg: string; badgeTone: StatusTone }
  > = {
    HEALTHY: {
      label: 'ปกติ (Healthy)',
      border: 'border-[var(--iw-success)]/45',
      bg: 'bg-[var(--iw-success-soft)]/55',
      badgeTone: 'success',
    },
    WARNING: {
      label: 'เฝ้าระวัง (Warning)',
      border: 'border-[var(--iw-warning)]/50',
      bg: 'bg-[var(--iw-warning-soft)]/60',
      badgeTone: 'warning',
    },
    CRITICAL: {
      label: 'วิกฤต (Critical)',
      border: 'border-[var(--iw-error)]/60',
      bg: 'bg-[var(--iw-error-soft)]/65',
      badgeTone: 'danger',
    },
    DISABLED: {
      label: 'ปิดใช้งาน (Disabled)',
      border: 'border-[var(--iw-border-strong)]',
      bg: 'bg-[var(--iw-surface-2)]',
      badgeTone: 'neutral',
    },
    STALE: {
      label: 'ข้อมูลเก่า (Stale)',
      border: 'border-[var(--iw-warning)]/45',
      bg: 'bg-[var(--iw-warning-soft)]/45',
      badgeTone: 'warning',
    },
    UNKNOWN: {
      label: 'ไม่ทราบสถานะ (Unknown)',
      border: 'border-[var(--iw-border-strong)]',
      bg: 'bg-[var(--iw-surface-2)]',
      badgeTone: 'neutral',
    },
  };

  const getCategoryIcon = (node: TopologyComponentNode) => {
    if (node.icon) return node.icon;
    const cat = node.category ?? node.tier;
    switch (cat) {
      case 'frontend':
        return <Monitor className="w-4 h-4" aria-hidden="true" />;
      case 'backend':
        return <Server className="w-4 h-4" aria-hidden="true" />;
      case 'database':
        return <Database className="w-4 h-4" aria-hidden="true" />;
      case 'scanner':
        return <Radio className="w-4 h-4" aria-hidden="true" />;
      case 'automation':
        return <Cpu className="w-4 h-4" aria-hidden="true" />;
      case 'backup':
        return <HardDrive className="w-4 h-4" aria-hidden="true" />;
      default:
        return <Activity className="w-4 h-4" aria-hidden="true" />;
    }
  };

  const getNodeId = (node: TopologyComponentNode) => node.key || node.id || node.label;
  const getNodeSummary = (node: TopologyComponentNode) =>
    node.summary || (typeof node.detail === 'string' ? node.detail : '');

  const backendNode = nodes.find(
    (n) => n.category === 'backend' || n.tier === 'backend' || n.tier === 'core'
  );
  const frontendNode = nodes.find(
    (n) => n.category === 'frontend' || n.tier === 'frontend' || n.tier === 'client'
  );
  const downstreamNodes = nodes.filter(
    (n) => n !== frontendNode && n !== backendNode
  );

  const renderNodeCard = (node: TopologyComponentNode) => {
    const nodeId = getNodeId(node);
    const cfg = stateConfig[node.state];
    const isSelected = activeSelection === nodeId;
    return (
      <button
        key={nodeId}
        type="button"
        onClick={() => onSelectNode(node)}
        data-testid={`topology-node-${nodeId}`}
        className={`w-full text-left rounded-xl border p-4 transition-all duration-200 cursor-pointer ${cfg.border} ${cfg.bg} ${
          isSelected ? 'ring-2 ring-[var(--iw-primary)] shadow-sm' : 'hover:shadow-sm'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-8 h-8 rounded-lg bg-[var(--iw-surface)] border border-[var(--iw-border)] flex items-center justify-center text-[var(--iw-primary-deep)] shrink-0">
              {getCategoryIcon(node)}
            </span>
            <span className="text-[14px] font-bold text-[var(--iw-text)] truncate">
              {node.label}
            </span>
          </div>
          <StatusBadge compact tone={cfg.badgeTone} label={cfg.label} />
        </div>
        {getNodeSummary(node) && (
          <p className="mt-2 text-[12.5px] text-[var(--iw-text-secondary)] line-clamp-2 leading-snug">
            {getNodeSummary(node)}
          </p>
        )}
      </button>
    );
  };

  return (
    <section data-testid={testId} className="iw-card p-5 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h2 className="text-[18px] font-bold text-[var(--iw-text)]">
            แผนผังโครงสร้างและสุขภาพระบบ (2D System Topology)
          </h2>
          <p className="text-[13px] text-[var(--iw-text-muted)] mt-0.5">
            คลิกที่แต่ละองค์ประกอบเพื่อตรวจสอบรายละเอียดสถานะจริงและข้อจำกัดของระบบย่อย
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--iw-text-muted)]">
          <span>ปกติ</span>
          <span aria-hidden="true">·</span>
          <span>เฝ้าระวัง</span>
          <span aria-hidden="true">·</span>
          <span>วิกฤต</span>
          <span aria-hidden="true">·</span>
          <span>ปิดใช้งาน</span>
          <span aria-hidden="true">·</span>
          <span>ไม่ทราบสถานะ</span>
        </div>
      </div>

      {/* Interactive 3-Tier Horizontal/Responsive 2D Topology */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-center">
        {/* Tier 1: Frontend */}
        <div className="xl:col-span-3">
          {frontendNode ? renderNodeCard(frontendNode) : null}
        </div>

        {/* Connector 1 */}
        <div className="hidden xl:flex xl:col-span-1 justify-center" aria-hidden="true">
          <svg width="64" height="24" viewBox="0 0 64 24" className="text-[var(--iw-primary)]">
            <line
              x1="4"
              y1="12"
              x2="56"
              y2="12"
              stroke="currentColor"
              strokeWidth="2"
              className={backendNode?.state === 'HEALTHY' ? 'iw-flow-active-line' : ''}
            />
            <polygon points="54,7 62,12 54,17" fill="currentColor" />
          </svg>
        </div>

        {/* Tier 2: Backend Core */}
        <div className="xl:col-span-3">
          {backendNode ? renderNodeCard(backendNode) : null}
        </div>

        {/* Connector 2 */}
        <div className="hidden xl:flex xl:col-span-1 justify-center" aria-hidden="true">
          <svg width="64" height="24" viewBox="0 0 64 24" className="text-[var(--iw-primary)]">
            <line
              x1="4"
              y1="12"
              x2="56"
              y2="12"
              stroke="currentColor"
              strokeWidth="2"
              className={backendNode?.state === 'HEALTHY' ? 'iw-flow-active-line' : ''}
            />
            <polygon points="54,7 62,12 54,17" fill="currentColor" />
          </svg>
        </div>

        {/* Tier 3: Subsystems Grid */}
        <div className="xl:col-span-4 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-1 gap-2.5">
          {downstreamNodes.slice(0, 4).map((node) => renderNodeCard(node))}
        </div>
      </div>

      {/* Remaining Monitored Subsystems */}
      {downstreamNodes.length > 4 && (
        <div className="pt-4 border-t border-[var(--iw-border)] space-y-2.5">
          <div className="text-[13px] font-semibold text-[var(--iw-text-secondary)]">
            ระบบย่อยเพิ่มเติมที่เชื่อมกับ Backend
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {downstreamNodes.slice(4).map((node) => renderNodeCard(node))}
          </div>
        </div>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 12. DeploymentTimeline — 7-Stage Deployment Governance Pipeline            */
/* -------------------------------------------------------------------------- */
export interface DeploymentStageItem {
  key: string;
  label: string;
  state?: 'passed' | 'active' | 'blocked' | 'pending' | 'failed';
  status?: 'pass' | 'running' | 'blocked' | 'pending' | 'fail';
  detail?: string;
}

export type DeploymentStageData = DeploymentStageItem;

function normalizeDeployStageState(
  item: DeploymentStageItem
): 'passed' | 'active' | 'blocked' | 'pending' | 'failed' {
  if (item.state) return item.state;
  if (item.status === 'pass') return 'passed';
  if (item.status === 'running') return 'active';
  if (item.status === 'fail') return 'failed';
  if (item.status === 'blocked') return 'blocked';
  return 'pending';
}

export function DeploymentTimeline({
  stages,
  title = 'ขั้นตอนมาตรฐานการอัปเดตและกู้คืนระบบ (SAM-DEV V1.4)',
  subtitle = 'แสดงสถานะตามข้อมูลจริงจากระบบ ไม่มีขั้นตอนอัตโนมัติหรือจำลองความสำเร็จ',
  testId,
}: {
  stages: DeploymentStageItem[];
  title?: string;
  subtitle?: string;
  testId?: string;
}) {
  const iconFor = (state: 'passed' | 'active' | 'blocked' | 'pending' | 'failed') => {
    if (state === 'passed') return <CheckCircle2 className="w-4 h-4 text-[var(--iw-success)]" />;
    if (state === 'active') return <Loader2 className="w-4 h-4 text-[var(--iw-primary)] animate-spin" />;
    if (state === 'failed') return <XCircle className="w-4 h-4 text-[var(--iw-error)]" />;
    if (state === 'blocked') return <Ban className="w-4 h-4 text-[var(--iw-warning)]" />;
    return <Clock className="w-4 h-4 text-[var(--iw-text-muted)]" />;
  };

  return (
    <section data-testid={testId} className="iw-card p-5 space-y-4">
      <div>
        <h3 className="text-[17px] font-bold text-[var(--iw-text)] flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-[var(--iw-primary)]" aria-hidden="true" />
          <span>{title}</span>
        </h3>
        <p className="text-[12.5px] text-[var(--iw-text-muted)] mt-0.5">{subtitle}</p>
      </div>

      <ol className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-2.5">
        {stages.map((st, idx) => {
          const resolved = normalizeDeployStageState(st);
          return (
            <li
              key={st.key}
              className={`rounded-xl border p-3 flex flex-col justify-between gap-2 ${
                resolved === 'passed'
                  ? 'bg-[var(--iw-success-soft)]/60 border-[var(--iw-success)]/35'
                  : resolved === 'active'
                    ? 'bg-[var(--iw-primary-soft)] border-[var(--iw-primary)]'
                    : resolved === 'failed'
                      ? 'bg-[var(--iw-error-soft)]/60 border-[var(--iw-error)]/40'
                      : resolved === 'blocked'
                        ? 'bg-[var(--iw-warning-soft)]/60 border-[var(--iw-warning)]/40'
                        : 'bg-[var(--iw-surface-2)] border-[var(--iw-border)]'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-mono font-semibold text-[var(--iw-text-muted)]">
                  0{idx + 1}
                </span>
                {iconFor(resolved)}
              </div>
              <div>
                <div className="text-[13px] font-bold text-[var(--iw-text)] leading-snug">
                  {st.label}
                </div>
                {st.detail && (
                  <div className="text-[11.5px] text-[var(--iw-text-secondary)] mt-1 leading-snug">
                    {st.detail}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
