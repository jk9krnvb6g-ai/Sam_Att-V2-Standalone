/**
 * ============================================================================
 * SAM_ATT V2 — ADVANCED SMART MOTION ENGINE (MASTER HOTFIX #03 FINAL)
 * File: frontend/src/components/motion/SmartMotionEngine.tsx
 * ============================================================================
 * Centralized, offline-first CSS + SVG + React motion architecture providing
 * all 12 standardized interactive components:
 * 1. AnimatedNumber
 * 2. AnimatedMetricCard
 * 3. AnimatedChart
 * 4. LiveStatusIndicator
 * 5. WorkflowStage
 * 6. AnimatedConnector
 * 7. JobProgress
 * 8. ActivityTimeline
 * 9. InteractiveTopology
 * 10. ExpandablePanel
 * 11. MotionDrawer
 * 12. MotionDialog
 *
 * Performance & Safety Guarantees:
 * - Respects OS `prefers-reduced-motion` and explicit user `motionReduced` toggle
 * - Cancels `requestAnimationFrame` on unmount (zero memory leaks)
 * - Uses IntersectionObserver to pause/defer off-screen animations where supported
 * - Compositor-only transform/opacity animations (zero WebGL / Three.js)
 * - Zero artificial progress simulation or fabricated live states
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  HelpCircle,
  Loader2,
  MinusCircle,
  XCircle,
} from 'lucide-react';
import { useTheme } from '../common/ThemeContext.tsx';
import {
  ActivityTimeline as BaseActivityTimeline,
  CenteredModal,
  StatusBadge,
  type StatusTone,
} from '../common/SharedComponents.tsx';
import {
  DetailDrawer,
  JobProgress as BaseJobProgress,
  SystemTopology,
  type MetricTone,
  type TopologyComponentNode,
} from '../workspace/IntelligentWorkspaceKit.tsx';

/* -------------------------------------------------------------------------- */
/* Internal Hook: Visibility Observer (pauses animations off-screen)          */
/* -------------------------------------------------------------------------- */
function useElementVisibility(ref: React.RefObject<HTMLElement | null>): boolean {
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setVisible(entry.isIntersecting);
        }
      },
      { threshold: 0.05 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  return visible;
}

/* -------------------------------------------------------------------------- */
/* 1. AnimatedNumber — Visibility-Aware RAF Count-Up (400-800ms)              */
/* -------------------------------------------------------------------------- */
export function AnimatedNumber({
  value,
  durationMs = 560,
  format = (n: number) => n.toLocaleString('th-TH'),
  className = '',
}: {
  value: number | null | undefined;
  durationMs?: number;
  format?: (n: number) => string;
  className?: string;
}) {
  const { motionReduced } = useTheme();
  const spanRef = useRef<HTMLSpanElement | null>(null);
  const isVisible = useElementVisibility(spanRef);
  const safeTarget = typeof value === 'number' && Number.isFinite(value) ? value : null;
  const [display, setDisplay] = useState<number>(safeTarget ?? 0);
  const prevRef = useRef<number>(safeTarget ?? 0);

  useEffect(() => {
    if (safeTarget === null) return;
    if (
      motionReduced ||
      !isVisible ||
      typeof window === 'undefined' ||
      typeof window.requestAnimationFrame !== 'function'
    ) {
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
    const clampedDuration = Math.max(200, Math.min(800, durationMs));

    const tick = (now: number) => {
      const ratio = Math.min(1, (now - startedAt) / clampedDuration);
      const eased = 1 - Math.pow(1 - ratio, 3);
      setDisplay(Math.round(startVal + delta * eased));
      if (ratio < 1) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        prevRef.current = safeTarget;
        setDisplay(safeTarget);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      prevRef.current = safeTarget;
    };
  }, [safeTarget, durationMs, motionReduced, isVisible]);

  return (
    <span ref={spanRef} className={`tabular-nums ${className}`}>
      {safeTarget === null ? '—' : format(display)}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. AnimatedMetricCard — Premium KPI Card with Optional Real Sparkline      */
/* -------------------------------------------------------------------------- */
export function AnimatedMetricCard({
  label,
  value,
  numericValue,
  unit,
  subtitle,
  icon,
  tone = 'primary',
  sparkline,
  sparklineLabel,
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
  subtitle?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: MetricTone;
  sparkline?: number[];
  sparklineLabel?: string;
  loading?: boolean;
  onClick?: () => void;
  active?: boolean;
  actionLabel?: string;
  testId?: string;
}) {
  const gradientId = useId();
  const resolvedNumeric =
    numericValue !== undefined
      ? numericValue
      : typeof value === 'number' && Number.isFinite(value)
        ? value
        : null;

  const toneStyle: Record<
    string,
    { icon: string; value: string; stroke: string; accentBar: string }
  > = {
    primary: {
      icon: 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]',
      value: 'text-[var(--iw-primary-deep)]',
      stroke: 'var(--iw-primary)',
      accentBar: 'from-[var(--iw-primary)] via-[var(--iw-info)] to-[var(--iw-success)]',
    },
    brand: {
      icon: 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]',
      value: 'text-[var(--iw-primary-deep)]',
      stroke: 'var(--iw-primary)',
      accentBar: 'from-[var(--iw-primary)] via-[var(--iw-info)] to-[var(--iw-success)]',
    },
    success: {
      icon: 'bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)]',
      value: 'text-[var(--iw-success-fg)]',
      stroke: 'var(--iw-success)',
      accentBar: 'from-[var(--iw-success-accent)] to-[var(--iw-accent-teal)]',
    },
    warning: {
      icon: 'bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)]',
      value: 'text-[var(--iw-warning-fg)]',
      stroke: 'var(--iw-warning)',
      accentBar: 'from-[var(--iw-warning-accent)] to-[var(--iw-warning)]',
    },
    error: {
      icon: 'bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)]',
      value: 'text-[var(--iw-danger-fg)]',
      stroke: 'var(--iw-danger)',
      accentBar: 'from-[var(--iw-danger)] to-[var(--iw-error)]',
    },
    danger: {
      icon: 'bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)]',
      value: 'text-[var(--iw-danger-fg)]',
      stroke: 'var(--iw-danger)',
      accentBar: 'from-[var(--iw-danger)] to-[var(--iw-error)]',
    },
    special: {
      icon: 'bg-[var(--iw-special-soft)] text-[var(--iw-special-fg)]',
      value: 'text-[var(--iw-special-fg)]',
      stroke: 'var(--iw-special)',
      accentBar: 'from-[var(--iw-special)] to-[var(--iw-primary)]',
    },
    info: {
      icon: 'bg-[var(--iw-info-soft)] text-[var(--iw-info-fg)]',
      value: 'text-[var(--iw-info-fg)]',
      stroke: 'var(--iw-info)',
      accentBar: 'from-[var(--iw-info)] to-[var(--iw-accent-cyan)]',
    },
    neutral: {
      icon: 'bg-[var(--iw-surface-2)] text-[var(--iw-text-secondary)]',
      value: 'text-[var(--iw-text)]',
      stroke: 'var(--iw-neutral)',
      accentBar: 'from-[var(--iw-primary)] to-[var(--iw-info)]',
    },
    default: {
      icon: 'bg-[var(--iw-surface-2)] text-[var(--iw-text-secondary)]',
      value: 'text-[var(--iw-text)]',
      stroke: 'var(--iw-neutral)',
      accentBar: 'from-[var(--iw-primary)] to-[var(--iw-info)]',
    },
  };

  const st = toneStyle[tone || 'primary'] || toneStyle.primary;

  const sparklineCoords = (() => {
    if (!sparkline || sparkline.length < 2) return null;
    const min = Math.min(...sparkline);
    const max = Math.max(...sparkline);
    const span = max - min || 1;
    const width = 120;
    const height = 28;
    const pts = sparkline.map((v, idx) => {
      const x = (idx / (sparkline.length - 1)) * width;
      const y = height - 4 - ((v - min) / span) * (height - 8);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const linePath = `M ${pts.join(' L ')}`;
    const areaPath = `${linePath} L ${width},${height} L 0,${height} Z`;
    return { linePath, areaPath, width, height };
  })();

  const content = (
    <div className="flex flex-col justify-between h-full gap-3">
      <div
        className={`h-[3px] -mx-5 -mt-5 mb-1 rounded-t-[12px] bg-gradient-to-r ${st.accentBar} opacity-85`}
        aria-hidden="true"
      />
      <div className="flex items-start justify-between gap-3">
        <span className="text-[13px] font-semibold text-[var(--iw-text-secondary)] leading-snug">
          {label}
        </span>
        {icon && (
          <div
            className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${st.icon}`}
            aria-hidden="true"
          >
            {icon}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-end justify-between gap-2.5">
        <div className="space-y-1 min-w-[110px] flex-1">
          <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
            <span className={`text-[26px] sm:text-[28px] xl:text-[30px] font-bold tracking-tight leading-none tabular-nums ${st.value}`}>
              {loading ? (
                <span className="inline-block h-8 w-20 rounded-md bg-[var(--iw-border)] animate-pulse" />
              ) : resolvedNumeric !== null ? (
                <AnimatedNumber value={resolvedNumeric} />
              ) : value !== undefined ? (
                value
              ) : (
                '—'
              )}
            </span>
            {unit && !loading && (
              <span className="text-[12.5px] font-medium text-[var(--iw-text-muted)] whitespace-nowrap">
                {unit}
              </span>
            )}
          </div>
          {subtitle && (
            <div className="text-[12.5px] text-[var(--iw-text-muted)] leading-snug">{subtitle}</div>
          )}
        </div>

        {sparklineCoords && !loading && (
          <div className="shrink-0 iw-sparkline-enter max-w-[96px] sm:max-w-[112px]" title={sparklineLabel || 'แนวโน้มจากข้อมูลจริง'}>
            <svg
              width={sparklineCoords.width}
              height={sparklineCoords.height}
              viewBox={`0 0 ${sparklineCoords.width} ${sparklineCoords.height}`}
              aria-hidden="true"
              className="w-20 sm:w-24 h-7 overflow-visible"
            >
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={st.stroke} stopOpacity="0.28" />
                  <stop offset="100%" stopColor={st.stroke} stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d={sparklineCoords.areaPath} fill={`url(#${gradientId})`} />
              <path
                d={sparklineCoords.linePath}
                fill="none"
                stroke={st.stroke}
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
        )}
      </div>

      {onClick && (
        <div className="pt-2 border-t border-[var(--iw-border)] flex items-center justify-between text-[12px] font-semibold text-[var(--iw-primary)]">
          <span>{actionLabel || 'ดูรายละเอียด'}</span>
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
        className={`iw-glow-card iw-glow-card-interactive p-5 text-left w-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--iw-primary)] overflow-hidden ${
          active ? 'ring-2 ring-[var(--iw-primary)] border-[var(--iw-primary)] bg-[var(--iw-primary-soft)]/45' : ''
        }`}
      >
        {content}
      </button>
    );
  }

  return (
    <div data-testid={testId} className="iw-glow-card p-5 overflow-hidden">
      {content}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. AnimatedChart — Interactive Bar & Comparison Chart (Real Data Only)     */
/* -------------------------------------------------------------------------- */
export interface AnimatedChartSeriesItem {
  id: string;
  label: string;
  value: number;
  secondaryValue?: number;
  secondaryLabel?: string;
  unit?: string;
  tone?: 'primary' | 'teal' | 'cyan' | 'warning' | 'error';
  onClick?: () => void;
}

export function AnimatedChart({
  title,
  subtitle,
  items,
  emptyText = 'ยังไม่มีข้อมูลสถิติในช่วงเวลาที่เลือก',
  headerAction,
  testId,
}: {
  title: string;
  subtitle?: string;
  items: AnimatedChartSeriesItem[];
  emptyText?: string;
  headerAction?: React.ReactNode;
  testId?: string;
}) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const maxVal = Math.max(1, ...items.map((i) => Math.max(i.value, i.secondaryValue || 0)));

  const barColor: Record<NonNullable<AnimatedChartSeriesItem['tone']>, string> = {
    primary: 'bg-gradient-to-r from-[var(--iw-primary)] to-[var(--iw-info)]',
    teal: 'bg-gradient-to-r from-[var(--iw-success-accent)] to-[var(--iw-accent-teal)]',
    cyan: 'bg-gradient-to-r from-[var(--iw-info)] to-[var(--iw-accent-cyan)]',
    warning: 'bg-gradient-to-r from-[var(--iw-warning-accent)] to-[var(--iw-warning)]',
    error: 'bg-gradient-to-r from-[var(--iw-danger)] to-[var(--iw-error)]',
  };

  return (
    <section data-testid={testId} className="iw-glow-card p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[var(--iw-border)]">
        <div>
          <h3 className="text-[17px] font-bold text-[var(--iw-text)]">{title}</h3>
          {subtitle && (
            <p className="text-[12.5px] text-[var(--iw-text-muted)] mt-0.5">{subtitle}</p>
          )}
        </div>
        {headerAction && <div className="shrink-0">{headerAction}</div>}
      </div>

      {items.length === 0 ? (
        <div className="py-10 text-center text-[13.5px] text-[var(--iw-text-muted)]">
          {emptyText}
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => {
            const pct = Math.max(2, Math.min(100, Math.round((item.value / maxVal) * 100)));
            const isHovered = hoveredId === item.id;
            const fill = barColor[item.tone || 'primary'];
            const RowTag = item.onClick ? 'button' : 'div';
            return (
              <RowTag
                key={item.id}
                type={item.onClick ? 'button' : undefined}
                onClick={item.onClick}
                onMouseEnter={() => setHoveredId(item.id)}
                onMouseLeave={() => setHoveredId(null)}
                className={`w-full text-left rounded-lg p-2 -mx-2 transition-colors duration-150 ${
                  isHovered ? 'bg-[var(--iw-surface-hover)]' : ''
                } ${item.onClick ? 'cursor-pointer' : ''}`}
              >
                <div className="flex items-center justify-between gap-2 text-[13px] mb-1.5">
                  <span className="font-semibold text-[var(--iw-text)] truncate">{item.label}</span>
                  <div className="flex items-center gap-2 shrink-0 tabular-nums font-mono text-[12.5px]">
                    <span className="font-bold text-[var(--iw-text)]">
                      {item.value.toLocaleString('th-TH')}
                      {item.unit ? ` ${item.unit}` : ''}
                    </span>
                    {typeof item.secondaryValue === 'number' && (
                      <span className="text-[var(--iw-text-muted)]">
                        ({item.secondaryLabel || 'ผิดปกติ'}: {item.secondaryValue.toLocaleString('th-TH')})
                      </span>
                    )}
                  </div>
                </div>
                <div className="h-2.5 w-full rounded-full bg-[var(--iw-surface-2)] border border-[var(--iw-border)] overflow-hidden">
                  <div
                    className={`h-full rounded-full ${fill} iw-chart-bar transition-transform duration-500`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </RowTag>
            );
          })}
        </div>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. LiveStatusIndicator — Honest Real-Time Connection & Activity Dot        */
/* -------------------------------------------------------------------------- */
export type LiveIndicatorState =
  | 'live'
  | 'active'
  | 'polling'
  | 'reconnecting'
  | 'stale'
  | 'paused'
  | 'error'
  | 'offline'
  | 'idle';

export function LiveStatusIndicator({
  state,
  label,
  detail,
  testId,
}: {
  state: LiveIndicatorState;
  label: string;
  detail?: string;
  testId?: string;
}) {
  const { motionReduced } = useTheme();
  const isPulsing = !motionReduced && (state === 'live' || state === 'active' || state === 'reconnecting');

  const dotClass: Record<LiveIndicatorState, string> = {
    live: 'bg-[var(--iw-success)]',
    active: 'bg-[var(--iw-info)]',
    polling: 'bg-[var(--iw-info)]',
    reconnecting: 'bg-[var(--iw-warning)]',
    stale: 'bg-[var(--iw-warning)]',
    paused: 'bg-[var(--iw-warning)]',
    error: 'bg-[var(--iw-danger)]',
    offline: 'bg-[var(--iw-neutral)]',
    idle: 'bg-[var(--iw-neutral)]',
  };

  return (
    <span
      data-testid={testId}
      className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface-2)] text-[12px] font-semibold text-[var(--iw-text)]"
      title={detail}
    >
      <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
        {isPulsing && (
          <span className={`absolute inline-flex h-full w-full rounded-full ${dotClass[state]} iw-live-ping`} />
        )}
        <span className={`relative inline-flex rounded-full h-2.5 w-2.5 ${dotClass[state]}`} />
      </span>
      <span>{label}</span>
      {detail && <span className="text-[11px] font-normal text-[var(--iw-text-muted)] hidden sm:inline">· {detail}</span>}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* 5. WorkflowStage — Real Event-Driven Stage Node (Click to Inspect)         */
/* -------------------------------------------------------------------------- */
export type RealStageStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'SKIPPED'
  | 'NOT_APPLICABLE'
  | 'UNKNOWN';

export interface RealWorkflowStageData {
  stageId: string;
  stepNumber: number;
  label: string;
  status: RealStageStatus;
  startedAt?: string | null;
  finishedAt?: string | null;
  durationMs?: number | null;
  itemCount?: number | null;
  summary?: string | null;
  errorCode?: string | null;
  lastSequence?: number | null;
}

export function WorkflowStage({
  stage,
  selected = false,
  onSelect,
}: {
  stage: RealWorkflowStageData;
  selected?: boolean;
  onSelect?: (stage: RealWorkflowStageData) => void;
}) {
  const cfg: Record<
    RealStageStatus,
    { border: string; bg: string; badge: string; tone: StatusTone; icon: React.ReactNode }
  > = {
    RUNNING: {
      border: 'border-[var(--iw-primary)] shadow-sm',
      bg: 'bg-[var(--iw-primary-soft)]',
      badge: 'กำลังทำงาน',
      tone: 'brand',
      icon: <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--iw-primary)]" />,
    },
    COMPLETED: {
      border: 'border-[var(--iw-success)]/45',
      bg: 'bg-[var(--iw-success-soft)]/70',
      badge: 'เสร็จสิ้น',
      tone: 'success',
      icon: <CheckCircle2 className="w-3.5 h-3.5 text-[var(--iw-success)]" />,
    },
    FAILED: {
      border: 'border-[var(--iw-error)]/55',
      bg: 'bg-[var(--iw-error-soft)]/75',
      badge: 'ล้มเหลว',
      tone: 'danger',
      icon: <XCircle className="w-3.5 h-3.5 text-[var(--iw-error)]" />,
    },
    SKIPPED: {
      border: 'border-[var(--iw-warning)]/40',
      bg: 'bg-[var(--iw-warning-soft)]/50',
      badge: 'ข้ามขั้นตอน',
      tone: 'warning',
      icon: <MinusCircle className="w-3.5 h-3.5 text-[var(--iw-warning)]" />,
    },
    NOT_APPLICABLE: {
      border: 'border-[var(--iw-border)] border-dashed',
      bg: 'bg-[var(--iw-surface-2)]/60 opacity-75',
      badge: 'ไม่เกี่ยวข้อง',
      tone: 'neutral',
      icon: <MinusCircle className="w-3.5 h-3.5 text-[var(--iw-text-muted)]" />,
    },
    UNKNOWN: {
      border: 'border-[var(--iw-border-strong)] border-dashed',
      bg: 'bg-[var(--iw-surface-2)]',
      badge: 'ไม่ทราบสถานะ',
      tone: 'neutral',
      icon: <HelpCircle className="w-3.5 h-3.5 text-[var(--iw-text-muted)]" />,
    },
    PENDING: {
      border: 'border-[var(--iw-border)]',
      bg: 'bg-[var(--iw-surface-2)]',
      badge: 'รอขั้นตอน',
      tone: 'neutral',
      icon: <Clock className="w-3.5 h-3.5 text-[var(--iw-text-muted)]" />,
    },
  };

  const st = cfg[stage.status] || cfg.UNKNOWN;

  return (
    <button
      type="button"
      onClick={() => onSelect?.(stage)}
      data-testid={`workflow-stage-${stage.stageId}`}
      className={`w-full text-left rounded-xl border p-3.5 transition-all duration-150 cursor-pointer flex flex-col justify-between gap-2 ${st.border} ${st.bg} ${
        selected ? 'ring-2 ring-[var(--iw-accent-cyan)]' : 'hover:border-[var(--iw-primary)]'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11.5px] font-mono font-bold text-[var(--iw-text-secondary)]">
          {st.icon}
          <span>0{stage.stepNumber}</span>
        </span>
        <StatusBadge compact tone={st.tone} label={st.badge} />
      </div>

      <div className="space-y-1">
        <div className="text-[13.5px] font-bold text-[var(--iw-text)] leading-snug">
          {stage.label}
        </div>
        {stage.summary && (
          <p className="text-[11.5px] text-[var(--iw-text-secondary)] line-clamp-2 leading-snug">
            {stage.summary}
          </p>
        )}
      </div>

      <div className="pt-1.5 border-t border-[var(--iw-border)]/70 flex items-center justify-between gap-2 text-[11px] font-mono text-[var(--iw-text-muted)] tabular-nums">
        <span>
          {typeof stage.durationMs === 'number' ? `${stage.durationMs} ms` : '—'}
        </span>
        <span>
          {typeof stage.itemCount === 'number'
            ? `${stage.itemCount.toLocaleString('th-TH')} รายการ`
            : stage.errorCode || 'ดูรายละเอียด'}
        </span>
      </div>
    </button>
  );
}

/* -------------------------------------------------------------------------- */
/* 6. AnimatedConnector — SVG Pipeline Connector (Animates Only When Active)  */
/* -------------------------------------------------------------------------- */
export function AnimatedConnector({
  active = false,
  completed = false,
  failed = false,
}: {
  active?: boolean;
  completed?: boolean;
  failed?: boolean;
}) {
  const colorClass = failed
    ? 'text-[var(--iw-error)]'
    : active
      ? 'text-[var(--iw-accent-cyan)]'
      : completed
        ? 'text-[var(--iw-success)]'
        : 'text-[var(--iw-border-strong)]';

  return (
    <div className={`hidden xl:flex items-center justify-center shrink-0 ${colorClass}`} aria-hidden="true">
      <svg width="26" height="16" viewBox="0 0 26 16">
        <line
          x1="2"
          y1="8"
          x2="20"
          y2="8"
          stroke="currentColor"
          strokeWidth="2"
          className={active ? 'iw-flow-active-line' : ''}
        />
        <polygon points="18,4 24,8 18,12" fill="currentColor" />
      </svg>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 7, 8, 9. Re-export Unified JobProgress, ActivityTimeline, Topology         */
/* -------------------------------------------------------------------------- */
export const JobProgress = BaseJobProgress;
export const ActivityTimeline = BaseActivityTimeline;

export function InteractiveTopology(props: {
  nodes: TopologyComponentNode[];
  selectedKey?: string | null;
  selectedNodeId?: string | null;
  onSelectNode: (node: TopologyComponentNode) => void;
  testId?: string;
}) {
  return <SystemTopology {...props} />;
}

/* -------------------------------------------------------------------------- */
/* 10. ExpandablePanel — Accessible Smooth Expandable Detail Surface          */
/* -------------------------------------------------------------------------- */
export function ExpandablePanel({
  title,
  subtitle,
  badge,
  defaultOpen = false,
  children,
  testId,
}: {
  title: string;
  subtitle?: string;
  badge?: React.ReactNode;
  defaultOpen?: boolean;
  children: React.ReactNode;
  testId?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section data-testid={testId} className="iw-surface-layered overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="w-full px-5 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-[var(--iw-surface-hover)] transition-colors duration-150 cursor-pointer"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[15px] font-bold text-[var(--iw-text)]">{title}</span>
            {badge}
          </div>
          {subtitle && (
            <p className="text-[12.5px] text-[var(--iw-text-muted)] mt-0.5">{subtitle}</p>
          )}
        </div>
        <ChevronDown
          className={`w-4.5 h-4.5 text-[var(--iw-text-secondary)] shrink-0 transition-transform duration-200 ${
            open ? 'rotate-180' : ''
          }`}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div className="px-5 pb-5 pt-3 border-t border-[var(--iw-border)] iw-fade-in">
          {children}
        </div>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 11 & 12. MotionDrawer & MotionDialog — Compositor-Only Overlays (200-300ms)*/
/* -------------------------------------------------------------------------- */
export function MotionDrawer(props: React.ComponentProps<typeof DetailDrawer>) {
  return <DetailDrawer {...props} />;
}

export function MotionDialog(props: React.ComponentProps<typeof CenteredModal>) {
  return <CenteredModal {...props} />;
}
