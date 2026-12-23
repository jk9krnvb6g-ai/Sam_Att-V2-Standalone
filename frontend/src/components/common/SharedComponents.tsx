/**
 * ============================================================================
 * ชุดคอมโพเนนต์กลางที่ใช้ร่วมกันทุกหน้า (Modern HIS Shared UI Design System)
 * ไฟล์: frontend/src/components/common/SharedComponents.tsx
 * ============================================================================
 * หลักการออกแบบ:
 * - Single-elevation flat surfaces (#FFFFFF + 1px solid #E8E4EF) บนพื้นหลัง #F8F7FC
 * - Primary Purple #8066B5 / Dark #4E3978 / Soft Lavender #F1ECFA / Light #E9DFF5
 * - Text Primary #292638 / Text Secondary #777287
 * - รองรับ Desktop-first 1440px พร้อม Responsive Tablet/Mobile โดยไม่บีบหัวข้อหรือปุ่ม
 */
import React, { useEffect, useRef, useState, useId, useCallback } from 'react';
import {
  X,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Calendar,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Info,
  Loader2,
  Inbox,
  BookmarkCheck,
  SlidersHorizontal,
  ShieldAlert,
  WifiOff,
  Search,
  RefreshCw,
  ArrowRight,
  Eye,
} from 'lucide-react';
import {
  useTheme,
  FONT_SIZE_META,
  type TableDensity,
} from './ThemeContext.tsx';
import {
  type PeriodMode,
  resolvePeriodRange,
  getCurrentBangkokDateParts,
  getFiscalYearBeForDate,
  getFiscalYearOptions,
  formatThaiDate,
} from '../../utils/thaiFormat.ts';
import { useEffectiveDatePolicy } from '../../hooks/useEffectiveDatePolicy.ts';
import { useHolidayCalendarForDate } from '../../hooks/useHolidayCalendar.ts';
import {
  resolveWorkDateHolidayMeta,
  type HolidayCalendarEntry,
} from '../../utils/holidayDateDisplay.ts';

export type PageSizeOption = 10 | 25 | 50 | 100 | 'ALL';

export interface NavViewFilter {
  nonce?: number;
  status?: string;
  reviewQueue?: 'ALL' | 'PENDING' | 'IN_PROGRESS' | 'VERIFIED';
  department?: string;
  personnelType?: string;
  periodMode?: PeriodMode;
  dailyDate?: string;
  monthValue?: string;
  yearValue?: string;
  fiscalYear?: string;
  customFrom?: string;
  customTo?: string;
  tab?: string;
}

/* -------------------------------------------------------------------------- */
/* 1. PageHeader — ป้องกันการบีบหัวข้อแม้มีหลายปุ่มในหน้านั้น                    */
/* -------------------------------------------------------------------------- */
export function PageHeader({
  category,
  title,
  subtitle,
  meta,
  actions,
}: {
  category?: string;
  title: string;
  subtitle?: string;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <header className="flex flex-col gap-3 pb-4 border-b border-[var(--iw-border)]">
      <div className="flex flex-col xl:flex-row xl:items-start xl:justify-between gap-3.5">
        <div className="space-y-1 min-w-0 flex-1">
          {category && (
            <div className="text-[12px] font-semibold text-[var(--iw-primary)] tracking-wide">
              {category}
            </div>
          )}
          <h1 className="text-[24px] sm:text-[26px] font-bold text-[var(--iw-text)] tracking-tight leading-[1.24]">
            {title}
          </h1>
          {subtitle && (
            <p className="text-[13.5px] text-[var(--iw-text-secondary)] leading-relaxed max-w-3xl">
              {subtitle}
            </p>
          )}
          {meta && (
            <div className="pt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12.5px] text-[var(--iw-text-secondary)]">
              {meta}
            </div>
          )}
        </div>
        {actions && (
          <div className="flex flex-wrap items-center xl:justify-end gap-2 shrink-0 w-full xl:w-auto">
            {actions}
          </div>
        )}
      </div>
    </header>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. SectionHeader — หัวข้อหมวดย่อยที่สะอาด ชัดเจน ไม่ซ้อนกล่องซ้ำซ้อน          */
/* -------------------------------------------------------------------------- */
export function SectionHeader({
  title,
  subtitle,
  kicker,
  actions,
  className = '',
}: {
  title: string;
  subtitle?: string;
  kicker?: string;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`flex flex-col sm:flex-row sm:items-end justify-between gap-2.5 ${className}`}
    >
      <div className="min-w-0 space-y-0.5">
        {kicker && (
          <div className="text-[12px] font-semibold text-[var(--iw-primary)]">
            {kicker}
          </div>
        )}
        <h2 className="text-[18px] sm:text-[20px] font-bold text-[var(--iw-text)] leading-[1.32] tracking-tight">
          {title}
        </h2>
        {subtitle && (
          <p className="text-[13px] text-[var(--iw-text-secondary)] leading-relaxed">{subtitle}</p>
        )}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. StatusBadge — ป้ายสถานะมาตรฐาน HIS (สี + ไอคอน + ข้อความชัดเจน)            */
/* -------------------------------------------------------------------------- */
export type StatusTone =
  | 'success'
  | 'warning'
  | 'danger'
  | 'special'
  | 'info'
  | 'brand'
  | 'primary'
  | 'neutral';

export function StatusBadge({
  tone = 'neutral',
  label,
  children,
  icon,
  dot = false,
  compact = false,
}: {
  tone?: StatusTone;
  label?: React.ReactNode;
  children?: React.ReactNode;
  icon?: React.ReactNode;
  dot?: boolean;
  compact?: boolean;
}) {
  const normalizedTone = tone === 'primary' ? 'brand' : tone;
  const toneStyles: Record<Exclude<StatusTone, 'primary'>, string> = {
    success:
      'bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)] border-[var(--iw-success)]/25',
    warning:
      'bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)] border-[var(--iw-warning)]/30',
    danger:
      'bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)] border-[var(--iw-danger)]/25',
    special:
      'bg-[var(--iw-special-soft)] text-[var(--iw-special-fg)] border-[var(--iw-special)]/25',
    info: 'bg-[var(--iw-info-soft)] text-[var(--iw-info-fg)] border-[var(--iw-info)]/25',
    brand:
      'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] border-[var(--iw-primary)]/25',
    neutral:
      'bg-[var(--iw-neutral-soft)] text-[var(--iw-neutral-fg)] border-[var(--iw-border)]',
  };

  const dotColors: Record<Exclude<StatusTone, 'primary'>, string> = {
    success: 'bg-[var(--iw-success)]',
    warning: 'bg-[var(--iw-warning)]',
    danger: 'bg-[var(--iw-danger)]',
    special: 'bg-[var(--iw-special)]',
    info: 'bg-[var(--iw-info)]',
    brand: 'bg-[var(--iw-primary)]',
    neutral: 'bg-[var(--iw-neutral)]',
  };

  const DefaultIcon =
    normalizedTone === 'success'
      ? CheckCircle2
      : normalizedTone === 'warning'
        ? AlertTriangle
        : normalizedTone === 'danger'
          ? AlertCircle
          : normalizedTone === 'special'
            ? BookmarkCheck
            : normalizedTone === 'info'
              ? Info
              : null;

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border font-semibold whitespace-nowrap ${
        compact ? 'px-2 py-0.5 text-[12px]' : 'px-2.5 py-1 text-[12.5px]'
      } ${toneStyles[normalizedTone]}`}
    >
      {icon !== undefined ? (
        icon
      ) : dot ? (
        <span
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotColors[normalizedTone]}`}
          aria-hidden="true"
        />
      ) : DefaultIcon ? (
        <DefaultIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      ) : null}
      <span>{label ?? children}</span>
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. MetricStrip — แถบ KPI รวมระดับเดียว แทนกล่อง KPI แยกย่อยที่รกตา             */
/* -------------------------------------------------------------------------- */
export interface MetricStripItem {
  id?: string;
  label: string;
  value: React.ReactNode;
  unit?: string;
  sublabel?: React.ReactNode;
  subtext?: React.ReactNode;
  tone?: 'default' | 'neutral' | 'brand' | 'primary' | 'success' | 'warning' | 'danger' | 'special' | 'info';
  icon?: React.ReactNode;
  onClick?: () => void;
  active?: boolean;
  actionHint?: string;
}

export function MetricStrip({
  items,
  columns,
  variant = 'strip',
  testId,
}: {
  items: MetricStripItem[];
  columns?: 1 | 2 | 3 | 4 | 5 | 6;
  variant?: 'strip' | 'cards';
  testId?: string;
}) {
  const colCount = columns ?? Math.min(Math.max(items.length, 1), 6);

  const stripGridClass =
    colCount === 1
      ? 'grid-cols-1'
      : colCount === 2
        ? 'grid-cols-1 sm:grid-cols-2'
        : colCount === 3
          ? 'grid-cols-1 sm:grid-cols-3'
          : colCount === 4
            ? 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-4'
            : colCount === 6
              ? 'grid-cols-2 md:grid-cols-3 xl:grid-cols-6'
              : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5';

  const cardGridClass =
    colCount === 1
      ? 'grid-cols-1'
      : colCount === 2
        ? 'grid-cols-2'
        : colCount === 3
          ? 'grid-cols-2 md:grid-cols-3'
          : colCount === 4
            ? 'grid-cols-2 lg:grid-cols-4'
            : colCount === 6
              ? 'grid-cols-2 md:grid-cols-3 xl:grid-cols-6'
              : 'grid-cols-2 md:grid-cols-3 xl:grid-cols-5';

  const valueColor: Record<'default' | 'brand' | 'success' | 'warning' | 'danger' | 'special' | 'info', string> = {
    default: 'text-[var(--iw-text)]',
    brand: 'text-[var(--iw-primary-deep)]',
    success: 'text-[var(--iw-success-fg)]',
    warning: 'text-[var(--iw-warning-fg)]',
    danger: 'text-[var(--iw-danger-fg)]',
    special: 'text-[var(--iw-special-fg)]',
    info: 'text-[var(--iw-info-fg)]',
  };

  const cardBorderTone: Record<'default' | 'brand' | 'success' | 'warning' | 'danger' | 'special' | 'info', string> = {
    default: 'border-[var(--iw-border)]',
    brand: 'border-[var(--iw-primary)]/25',
    success: 'border-[var(--iw-success)]/30',
    warning: 'border-[var(--iw-warning)]/35',
    danger: 'border-[var(--iw-danger)]/30',
    special: 'border-[var(--iw-special)]/30',
    info: 'border-[var(--iw-info)]/30',
  };

  const iconChipTone: Record<'default' | 'brand' | 'success' | 'warning' | 'danger' | 'special' | 'info', string> = {
    default: 'bg-[var(--iw-neutral-soft)] text-[var(--iw-text-secondary)]',
    brand: 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]',
    success: 'bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)]',
    warning: 'bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)]',
    danger: 'bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)]',
    special: 'bg-[var(--iw-special-soft)] text-[var(--iw-special-fg)]',
    info: 'bg-[var(--iw-info-soft)] text-[var(--iw-info-fg)]',
  };

  if (variant === 'cards') {
    return (
      <section aria-label="สรุปตัวชี้วัดสำคัญ" data-testid={testId}>
        <div className={`grid ${cardGridClass} gap-3 auto-rows-fr items-stretch`}>
          {items.map((item, idx) => {
            const clickable = Boolean(item.onClick);
            const isActive = Boolean(clickable && item.active);
            const rawTone = item.tone ?? 'default';
            const normalizedTone =
              rawTone === 'primary'
                ? 'brand'
                : rawTone === 'neutral'
                  ? 'default'
                  : rawTone;
            const secondaryLine = item.sublabel ?? item.subtext;
            const Wrapper = clickable ? 'button' : 'div';
            return (
              <Wrapper
                key={item.id ?? `${item.label}-${idx}`}
                data-testid={item.id ? `kpi-card-${item.id}` : undefined}
                {...(clickable
                  ? {
                      type: 'button' as const,
                      onClick: item.onClick,
                      'aria-pressed': isActive,
                    }
                  : {})}
                className={`iw-kpi-card h-full min-w-0 rounded-xl border bg-[var(--iw-surface)] shadow-[var(--iw-shadow-xs)] text-left flex flex-col justify-between transition-all overflow-hidden ${
                  isActive
                    ? 'border-[var(--iw-primary)] bg-[var(--iw-primary-soft)]/50 ring-2 ring-[var(--iw-primary)]/30'
                    : cardBorderTone[normalizedTone]
                } ${
                  clickable
                    ? 'cursor-pointer hover:border-[var(--iw-primary)]/60 hover:bg-[var(--iw-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--iw-primary)]'
                    : ''
                }`}
              >
                <div className="flex items-start justify-between gap-2 min-h-[38px]">
                  <span className="text-[13px] font-semibold text-[var(--iw-text-secondary)] leading-snug break-words min-w-0 flex-1">
                    {item.label}
                  </span>
                  {item.icon && (
                    <span
                      className={`w-7 h-7 rounded-lg inline-flex items-center justify-center shrink-0 ${iconChipTone[normalizedTone]}`}
                      aria-hidden="true"
                    >
                      {item.icon}
                    </span>
                  )}
                </div>

                <div className="flex items-baseline gap-1.5 min-w-0 flex-wrap mt-auto">
                  <span
                    className={`text-[22px] sm:text-[24px] font-bold font-mono tabular-nums tracking-tight leading-none ${valueColor[normalizedTone]}`}
                  >
                    {item.value}
                  </span>
                  {item.unit && (
                    <span className="text-[12px] font-medium text-[var(--iw-text-secondary)] leading-none shrink-0">
                      {item.unit}
                    </span>
                  )}
                </div>

                {(secondaryLine || item.actionHint || isActive) && (
                  <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--iw-text-secondary)] min-w-0 pt-0.5">
                    <span className="truncate">{secondaryLine}</span>
                    {(item.actionHint || isActive) && (
                      <span className="text-[var(--iw-primary-deep)] font-semibold shrink-0">
                        {isActive ? 'กำลังดูรายงานนี้' : item.actionHint}
                      </span>
                    )}
                  </div>
                )}
              </Wrapper>
            );
          })}
        </div>
      </section>
    );
  }

  return (
    <section className="his-metric-strip" aria-label="สรุปตัวชี้วัดสำคัญ" data-testid={testId}>
      <div
        className={`grid ${stripGridClass} divide-y sm:divide-y-0 sm:divide-x divide-[var(--iw-border)]`}
      >
        {items.map((item, idx) => {
          const clickable = Boolean(item.onClick);
          const isActive = Boolean(clickable && item.active);
          const rawTone = item.tone ?? 'default';
          const normalizedTone =
            rawTone === 'primary'
              ? 'brand'
              : rawTone === 'neutral'
                ? 'default'
                : rawTone;
          const secondaryLine = item.sublabel ?? item.subtext;
          const Wrapper = clickable ? 'button' : 'div';
          return (
            <Wrapper
              key={item.id ?? `${item.label}-${idx}`}
              {...(clickable
                ? {
                    type: 'button' as const,
                    onClick: item.onClick,
                    'aria-pressed': isActive,
                  }
                : {})}
              className={`px-5 py-4 text-left flex flex-col justify-between gap-2 min-w-0 transition-colors ${
                clickable
                  ? isActive
                    ? 'bg-[var(--iw-primary-soft)]/70 ring-2 ring-inset ring-[var(--iw-primary)] cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--iw-primary)]'
                    : 'hover:bg-[var(--iw-surface-hover)] cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--iw-primary)]'
                  : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-[var(--iw-text-secondary)] truncate">
                  {item.label}
                </span>
                {item.icon && (
                  <span className="text-[var(--iw-primary)] shrink-0" aria-hidden="true">
                    {item.icon}
                  </span>
                )}
              </div>

              <div className="flex items-baseline gap-1.5 min-w-0">
                <span
                  className={`text-[26px] sm:text-[28px] font-bold font-mono tabular-nums tracking-tight leading-none ${valueColor[normalizedTone]}`}
                >
                  {item.value}
                </span>
                {item.unit && (
                  <span className="text-[13px] font-medium text-[var(--iw-text-secondary)]">
                    {item.unit}
                  </span>
                )}
              </div>

              {(secondaryLine || item.actionHint || isActive) && (
                <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--iw-text-secondary)] min-w-0">
                  <span className="truncate">{secondaryLine}</span>
                  {(item.actionHint || isActive) && (
                    <span className="text-[var(--iw-primary-deep)] font-semibold shrink-0 group-hover:underline">
                      {isActive ? 'กำลังกรอง · คลิกเพื่อล้าง' : item.actionHint}
                    </span>
                  )}
                </div>
              )}
            </Wrapper>
          );
        })}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 5. FilterBar — แถบตัวกรองมาตรฐานที่วางคอนโทรลเป็นระเบียบ                       */
/* -------------------------------------------------------------------------- */
export function FilterBar({
  children,
  rightSlot,
  className = '',
}: {
  children: React.ReactNode;
  rightSlot?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`his-surface px-4 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${className}`}
    >
      <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2.5 flex-1 min-w-0">
        {children}
      </div>
      {rightSlot && (
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {rightSlot}
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 6. TabBar — แถบแท็บมาตรฐาน (Underline หรือ Segmented)                          */
/* -------------------------------------------------------------------------- */
export interface TabItem<T extends string = string> {
  key: T;
  label: string;
  icon?: React.ReactNode;
  badge?: string | number;
  count?: string | number;
}

export function TabBar<T extends string>({
  tabs,
  items,
  activeKey,
  onChange,
  variant = 'underline',
  className = '',
}: {
  tabs?: TabItem<T>[];
  items?: TabItem<T>[];
  activeKey: T;
  onChange: (key: T) => void;
  variant?: 'underline' | 'segmented';
  className?: string;
}) {
  const list = tabs ?? items ?? [];

  if (variant === 'segmented') {
    return (
      <div role="tablist" className={`ent-tab-bar ${className}`}>
        {list.map((tab) => {
          const active = tab.key === activeKey;
          const badgeVal = tab.badge ?? tab.count;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onChange(tab.key)}
              className={`ent-tab-btn ${active ? 'ent-tab-btn-active' : ''}`}
            >
              {tab.icon && <span aria-hidden="true">{tab.icon}</span>}
              <span>{tab.label}</span>
              {badgeVal !== undefined && (
                <span
                  className={`font-mono text-[11.5px] px-1.5 py-0.5 rounded tabular-nums ${
                    active
                      ? 'bg-white/20 text-white'
                      : 'bg-[var(--iw-surface)] text-[var(--iw-primary-deep)] border border-[var(--iw-border)]'
                  }`}
                >
                  {badgeVal}
                </span>
              )}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div role="tablist" className={`his-tab-underline-bar ${className}`}>
      {list.map((tab) => {
        const active = tab.key === activeKey;
        const badgeVal = tab.badge ?? tab.count;
        return (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.key)}
            className={`his-tab-underline-btn ${
              active ? 'his-tab-underline-btn-active' : ''
            }`}
          >
            {tab.icon && (
              <span
                className={active ? 'text-[var(--iw-primary)]' : 'text-[var(--iw-text-secondary)]'}
                aria-hidden="true"
              >
                {tab.icon}
              </span>
            )}
            <span>{tab.label}</span>
            {badgeVal !== undefined && (
              <span
                className={`font-mono text-[11.5px] px-1.5 py-0.5 rounded tabular-nums ${
                  active
                    ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
                    : 'bg-[var(--iw-surface-subtle)] text-[var(--iw-text-secondary)] border border-[var(--iw-border)]'
                }`}
              >
                {badgeVal}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 7. EmptyState & TableEmptyState                                            */
/* -------------------------------------------------------------------------- */
export function EmptyState({
  title = 'ไม่พบข้อมูลในช่วงเวลาที่เลือก',
  description = 'ลองปรับเปลี่ยนช่วงวันที่ หรือล้างตัวกรองการค้นหาด้านบนเพื่อดูข้อมูลทั้งหมด',
  action,
  icon,
}: {
  title?: string;
  description?: string;
  action?: React.ReactNode;
  icon?: React.ReactNode;
}) {
  return (
    <div className="his-surface py-12 px-6 flex flex-col items-center justify-center text-center gap-2">
      <div className="w-11 h-11 rounded-full bg-[var(--iw-primary-soft)] flex items-center justify-center text-[var(--iw-primary)]">
        {icon || <Inbox className="w-5 h-5" aria-hidden="true" />}
      </div>
      <div className="text-[15px] font-semibold text-[var(--iw-text)] mt-1">{title}</div>
      <div className="text-[13.5px] text-[var(--iw-text-secondary)] max-w-md leading-relaxed">
        {description}
      </div>
      {action && <div className="pt-2">{action}</div>}
    </div>
  );
}

export function RequiredMark() {
  return (
    <span className="text-[var(--iw-danger-fg)] ml-1 font-bold" title="ข้อมูลจำเป็นต้องกรอก" aria-hidden="true">
      *
    </span>
  );
}

export function TableEmptyState({
  colSpan,
  title = 'ไม่พบข้อมูลในช่วงเวลาที่เลือก',
  description = 'ลองปรับเปลี่ยนช่วงวันที่ หรือล้างตัวกรองการค้นหาด้านบนเพื่อดูข้อมูลทั้งหมด',
}: {
  colSpan: number;
  title?: string;
  description?: string;
}) {
  return (
    <tr>
      <td colSpan={colSpan} className="py-12 px-4 sm:px-6 text-center">
        <div className="flex flex-col items-center justify-center gap-2 text-[var(--iw-text-secondary)]">
          <div className="w-11 h-11 rounded-full bg-[var(--iw-primary-soft)] flex items-center justify-center text-[var(--iw-primary)]">
            <Inbox className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="text-[15px] font-semibold text-[var(--iw-text)] mt-1">{title}</div>
          <div className="text-[13.5px] text-[var(--iw-text-secondary)] max-w-md">{description}</div>
        </div>
      </td>
    </tr>
  );
}

export function TableLoadingSkeleton({
  rows = 5,
  columns,
  cols,
}: {
  rows?: number;
  columns?: number;
  cols?: number;
}) {
  const colCount = Math.max(1, Math.min(cols ?? columns ?? 6, 6));
  const gridColsClass =
    colCount === 1
      ? 'grid-cols-1'
      : colCount === 2
        ? 'grid-cols-2'
        : colCount === 3
          ? 'grid-cols-3'
          : colCount === 4
            ? 'grid-cols-2 sm:grid-cols-4'
            : colCount === 5
              ? 'grid-cols-2 sm:grid-cols-5'
              : 'grid-cols-2 sm:grid-cols-6';

  return (
    <div
      className="ent-table-wrapper p-4 sm:p-5 space-y-3"
      aria-busy="true"
      aria-label="กำลังโหลดข้อมูล"
    >
      <div className="h-4 w-48 bg-[var(--iw-border)] rounded animate-pulse" />
      <div className="space-y-2.5 pt-2">
        {Array.from({ length: rows }).map((_, rIdx) => (
          <div key={rIdx} className={`grid gap-3 ${gridColsClass}`}>
            {Array.from({ length: colCount }).map((__, cIdx) => (
              <div
                key={cIdx}
                className="h-7 bg-[var(--iw-surface-2)] rounded-md animate-pulse"
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export type ModalSize = 'sm' | 'md' | 'lg' | 'xl';

const MODAL_SIZE_MAP: Record<ModalSize, string> = {
  sm: 'max-w-[460px]',
  md: 'max-w-[740px]',
  lg: 'max-w-[min(1120px,94vw)]',
  xl: 'max-w-[95vw]',
};

const activeModalStack: symbol[] = [];
const modalStackListeners = new Set<() => void>();
let modalBodyScrollLockCount = 0;
let savedBodyOverflow = '';

function notifyModalStackChanged() {
  modalStackListeners.forEach((fn) => fn());
}

function useModalStackSlot(open: boolean): { zIndex: number; isTopmost: boolean } {
  const tokenRef = useRef<symbol | null>(null);
  if (!tokenRef.current) {
    tokenRef.current = Symbol('sam-att-modal');
  }
  const [, setVersion] = useState(0);

  useEffect(() => {
    const listener = () => setVersion((v) => v + 1);
    modalStackListeners.add(listener);
    return () => {
      modalStackListeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const token = tokenRef.current!;

    if (modalBodyScrollLockCount === 0) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    modalBodyScrollLockCount += 1;

    if (!activeModalStack.includes(token)) {
      activeModalStack.push(token);
      notifyModalStackChanged();
    }

    return () => {
      modalBodyScrollLockCount = Math.max(0, modalBodyScrollLockCount - 1);
      if (modalBodyScrollLockCount === 0) {
        document.body.style.overflow = savedBodyOverflow;
      }
      const idx = activeModalStack.indexOf(token);
      if (idx !== -1) {
        activeModalStack.splice(idx, 1);
        notifyModalStackChanged();
      }
    };
  }, [open]);

  const idx = open ? activeModalStack.indexOf(tokenRef.current!) : -1;
  const effectiveIdx = idx >= 0 ? idx : 0;
  return {
    zIndex: 50 + effectiveIdx * 10,
    isTopmost: idx === -1 ? true : idx === activeModalStack.length - 1,
  };
}

export interface SharedModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  kickerText?: string;
  size?: ModalSize;
  maxWidthClass?: string;
  maxHeightClass?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  footerHint?: string;
  hideDefaultCloseButton?: boolean;
  hideFooter?: boolean;
  disableEscapeClose?: boolean;
  closeOnBackdrop?: boolean;
  closeLabel?: string;
  isDirty?: boolean;
  dirtyWarningTitle?: string;
  dirtyWarningMessage?: string;
  overlayClassName?: string;
  testId?: string;
}

export function SharedModal({
  open,
  onClose,
  title,
  subtitle,
  kickerText,
  size,
  maxWidthClass,
  maxHeightClass = 'max-h-[100dvh] sm:max-h-[90dvh]',
  children,
  footer,
  footerHint,
  hideDefaultCloseButton = false,
  hideFooter = false,
  disableEscapeClose = false,
  closeOnBackdrop = true,
  closeLabel = 'ปิดหน้าต่าง',
  isDirty = false,
  dirtyWarningTitle = 'มีการแก้ไขข้อมูลที่ยังไม่ได้บันทึก',
  dirtyWarningMessage = 'หากปิดหน้าต่างตอนนี้ ข้อมูลที่แก้ไขค้างไว้จะไม่ถูกบันทึก ต้องการละทิ้งการเปลี่ยนแปลงและปิดหน้าต่างหรือไม่?',
  overlayClassName = 'bg-slate-950/50 backdrop-blur-[1px]',
  testId,
}: SharedModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const { zIndex, isTopmost } = useModalStackSlot(open);
  const resolvedWidthClass = maxWidthClass ?? (size ? MODAL_SIZE_MAP[size] : 'max-w-4xl');

  const requestClose = useCallback(() => {
    if (disableEscapeClose) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    setConfirmDiscardOpen(false);
    onClose();
  }, [disableEscapeClose, isDirty, onClose]);

  const confirmDiscardAndClose = useCallback(() => {
    if (disableEscapeClose) return;
    setConfirmDiscardOpen(false);
    onClose();
  }, [disableEscapeClose, onClose]);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      setConfirmDiscardOpen(false);
      previousFocusRef.current =
        typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;

      const timer = window.setTimeout(() => {
        const focusables = collectFocusableElements(dialogRef.current);
        if (focusables.length > 0) {
          focusables[0].focus?.();
        } else {
          dialogRef.current?.focus?.();
        }
      }, 0);

      return () => window.clearTimeout(timer);
    }

    if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      setConfirmDiscardOpen(false);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && typeof prev.focus === 'function') {
        prev.focus();
      }
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isTopmost) return;
      if (e.key === 'Escape' && !disableEscapeClose) {
        e.preventDefault();
        if (confirmDiscardOpen) {
          setConfirmDiscardOpen(false);
        } else {
          requestClose();
        }
        return;
      }

      if (e.key === 'Tab') {
        const focusables = collectFocusableElements(dialogRef.current);
        if (focusables.length === 0) {
          e.preventDefault();
          dialogRef.current?.focus?.();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        const activeIndex = active ? focusables.indexOf(active) : -1;

        if (e.shiftKey) {
          if (activeIndex <= 0) {
            e.preventDefault();
            last.focus?.();
          }
        } else if (activeIndex === -1 || activeIndex >= focusables.length - 1) {
          e.preventDefault();
          first.focus?.();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, isTopmost, disableEscapeClose, confirmDiscardOpen, requestClose]);

  if (!open) return null;

  return (
    <div
      style={{ zIndex }}
      data-testid={testId ? `${testId}-backdrop` : undefined}
      className={`fixed inset-0 ${overlayClassName} flex items-center justify-center p-0 sm:p-4`}
      onClick={() => {
        if (closeOnBackdrop) requestClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        data-testid={testId}
        className={`bg-[var(--iw-surface)] border border-[var(--iw-border)] w-full ${resolvedWidthClass} ${maxHeightClass} max-sm:h-[100dvh] max-sm:max-h-[100dvh] max-sm:rounded-none sm:rounded-xl shadow-2xl flex flex-col overflow-hidden outline-none text-[var(--iw-text)]`}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-4 sm:px-6 py-4 bg-[var(--iw-surface-2)] border-b border-[var(--iw-border)] flex items-start justify-between gap-3 shrink-0">
          <div className="space-y-1 min-w-0">
            {kickerText && (
              <div className="text-[12px] font-semibold text-[var(--iw-primary)]">{kickerText}</div>
            )}
            <h3
              id={titleId}
              className="text-[17px] sm:text-[18px] font-bold text-[var(--iw-text)] tracking-tight"
            >
              {title}
            </h3>
            {subtitle && <p className="text-[13px] text-[var(--iw-text-secondary)]">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={requestClose}
            disabled={disableEscapeClose}
            className="p-2 rounded-lg text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)] hover:bg-[var(--iw-primary-soft)] disabled:opacity-40 transition-colors shrink-0 cursor-pointer"
            title="ปิดหน้าต่าง (Esc)"
            aria-label="ปิดหน้าต่าง"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </header>

        {confirmDiscardOpen && (
          <div
            role="alertdialog"
            aria-modal="false"
            className="px-4 sm:px-6 py-3 bg-[var(--iw-warning-soft)] border-b border-[var(--iw-warning)]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0"
          >
            <div className="flex items-start gap-2.5 text-[13px] text-[var(--iw-text)]">
              <AlertTriangle className="w-4.5 h-4.5 text-[var(--iw-warning-fg)] shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <div className="font-bold text-[var(--iw-warning-fg)]">{dirtyWarningTitle}</div>
                <div className="text-[12.5px] text-[var(--iw-text-secondary)]">{dirtyWarningMessage}</div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmDiscardOpen(false)}
                className="ent-btn-secondary h-8 px-3 text-[12.5px]"
              >
                กลับไปแก้ไขต่อ
              </button>
              <button
                type="button"
                onClick={confirmDiscardAndClose}
                className="ent-btn-danger h-8 px-3 text-[12.5px]"
              >
                ละทิ้งการเปลี่ยนแปลงและปิด
              </button>
            </div>
          </div>
        )}

        <div className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-5 text-[14px]">{children}</div>

        {!hideFooter && (
          <footer className="px-4 sm:px-6 py-3.5 bg-[var(--iw-surface-2)] border-t border-[var(--iw-border)] flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 shrink-0">
            <span className="hidden sm:inline text-[12.5px] text-[var(--iw-text-secondary)]">
              {footerHint ?? 'กดปุ่ม Esc เพื่อปิดหน้าต่าง · Tab เพื่อสลับช่องข้อมูล'}
            </span>
            <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-2.5 w-full sm:w-auto sm:ml-auto">
              {footer}
              {!hideDefaultCloseButton && (
                <button
                  type="button"
                  disabled={disableEscapeClose}
                  onClick={requestClose}
                  className="ent-btn-secondary w-full sm:w-auto"
                >
                  {closeLabel}
                </button>
              )}
            </div>
          </footer>
        )}
      </div>
    </div>
  );
}

const FOCUSABLE_TAG_NAMES = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A']);

function collectFocusableElements(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  const result: HTMLElement[] = [];
  const visit = (node: Node) => {
    if (node && (node as HTMLElement).nodeType === 1) {
      const el = node as HTMLElement & { disabled?: boolean; tabIndex?: number };
      const tag = (el.tagName || '').toUpperCase();
      const disabledAttr =
        Boolean(el.disabled) ||
        (typeof el.hasAttribute === 'function' && el.hasAttribute('disabled')) ||
        (typeof el.getAttribute === 'function' && el.getAttribute('aria-disabled') === 'true');
      const rawTabIndex =
        typeof el.getAttribute === 'function' ? el.getAttribute('tabindex') : null;
      const isNegativeTab = rawTabIndex === '-1' || el.tabIndex === -1;

      if (!disabledAttr && !isNegativeTab) {
        const isAnchorWithHref =
          tag === 'A' && typeof el.hasAttribute === 'function' && el.hasAttribute('href');
        const isNativeControl = tag !== 'A' && FOCUSABLE_TAG_NAMES.has(tag);
        const hasExplicitTabIndex = rawTabIndex !== null && rawTabIndex !== '-1';
        if (isAnchorWithHref || isNativeControl || hasExplicitTabIndex) {
          result.push(el);
        }
      }

      const children = el.childNodes;
      if (children) {
        for (let i = 0; i < children.length; i++) {
          visit(children[i]);
        }
      }
    }
  };
  visit(root);
  return result;
}

export interface CenteredModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  kickerText?: string;
  size?: ModalSize;
  maxWidthClass?: string;
  maxHeightClass?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  footerHint?: string;
  hideDefaultCloseButton?: boolean;
  closeLabel?: string;
  isDirty?: boolean;
  dirtyWarningTitle?: string;
  dirtyWarningMessage?: string;
  disableClose?: boolean;
  testId?: string;
}

export function CenteredModal({
  open,
  onClose,
  title,
  subtitle,
  kickerText,
  size = 'lg',
  maxWidthClass,
  maxHeightClass = 'max-h-[100dvh] sm:max-h-[90dvh]',
  children,
  footer,
  footerHint,
  hideDefaultCloseButton = false,
  closeLabel = 'ปิดหน้าต่าง',
  isDirty = false,
  dirtyWarningTitle = 'มีการแก้ไขข้อมูลที่ยังไม่ได้บันทึก',
  dirtyWarningMessage = 'หากปิดหน้าต่างตอนนี้ ข้อมูลที่พิมพ์ค้างไว้จะไม่ถูกบันทึก ต้องการละทิ้งการเปลี่ยนแปลงและปิดหน้าต่างหรือไม่?',
  disableClose = false,
  testId = 'centered-modal',
}: CenteredModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const { zIndex, isTopmost } = useModalStackSlot(open);
  const resolvedMaxWidth = maxWidthClass ?? MODAL_SIZE_MAP[size] ?? 'max-w-[min(1160px,95vw)]';

  const requestClose = useCallback(() => {
    if (disableClose) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    setConfirmDiscardOpen(false);
    onClose();
  }, [disableClose, isDirty, onClose]);

  const confirmDiscardAndClose = useCallback(() => {
    if (disableClose) return;
    setConfirmDiscardOpen(false);
    onClose();
  }, [disableClose, onClose]);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      setConfirmDiscardOpen(false);
      previousFocusRef.current =
        typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;

      const timer = window.setTimeout(() => {
        const focusables = collectFocusableElements(dialogRef.current);
        if (focusables.length > 0) {
          focusables[0].focus?.();
        } else {
          dialogRef.current?.focus?.();
        }
      }, 0);

      return () => window.clearTimeout(timer);
    }

    if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      setConfirmDiscardOpen(false);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && typeof prev.focus === 'function') {
        prev.focus();
      }
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isTopmost) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (confirmDiscardOpen) {
          setConfirmDiscardOpen(false);
        } else {
          requestClose();
        }
        return;
      }

      if (e.key === 'Tab') {
        const focusables = collectFocusableElements(dialogRef.current);
        if (focusables.length === 0) {
          e.preventDefault();
          dialogRef.current?.focus?.();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        const activeIndex = active ? focusables.indexOf(active) : -1;

        if (e.shiftKey) {
          if (activeIndex <= 0) {
            e.preventDefault();
            last.focus?.();
          }
        } else {
          if (activeIndex === -1 || activeIndex >= focusables.length - 1) {
            e.preventDefault();
            first.focus?.();
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, isTopmost, confirmDiscardOpen, requestClose]);

  if (!open) return null;

  return (
    <div
      style={{ zIndex }}
      data-testid={`${testId}-backdrop`}
      className="fixed inset-0 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-0 sm:p-5"
      onClick={requestClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid={testId}
        className={`bg-[var(--iw-surface)] border border-[var(--iw-border)] w-full ${resolvedMaxWidth} ${maxHeightClass} max-sm:h-[100dvh] max-sm:max-h-[100dvh] max-sm:rounded-none sm:rounded-xl shadow-2xl flex flex-col overflow-hidden outline-none text-[var(--iw-text)]`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Header */}
        <header
          data-testid={`${testId}-header`}
          className="px-4 sm:px-6 py-4 bg-[var(--iw-surface-2)] border-b border-[var(--iw-border)] flex items-start justify-between gap-3 shrink-0"
        >
          <div className="space-y-1 min-w-0">
            {kickerText && (
              <div className="text-[12px] font-semibold text-[var(--iw-primary)]">
                {kickerText}
              </div>
            )}
            <h3
              id={titleId}
              className="text-[17px] sm:text-[18.5px] font-bold text-[var(--iw-text)] tracking-tight"
            >
              {title}
            </h3>
            {subtitle && (
              <p className="text-[13px] text-[var(--iw-text-secondary)]">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            data-testid={`${testId}-close-btn`}
            onClick={requestClose}
            disabled={disableClose}
            className="p-2 rounded-lg text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)] hover:bg-[var(--iw-primary-soft)] disabled:opacity-40 transition-colors shrink-0 cursor-pointer"
            title="ปิดหน้าต่าง (Esc)"
            aria-label="ปิดหน้าต่าง"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </header>

        {/* Unsaved Changes Dirty Confirmation Banner */}
        {confirmDiscardOpen && (
          <div
            role="alertdialog"
            aria-modal="false"
            data-testid={`${testId}-dirty-confirm`}
            className="px-4 sm:px-6 py-3 bg-[var(--iw-warning-soft)] border-b border-[var(--iw-warning)]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0"
          >
            <div className="flex items-start gap-2.5 text-[13px] text-[var(--text-primary)]">
              <AlertTriangle className="w-4.5 h-4.5 text-[var(--status-warning)] shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <div className="font-bold text-[var(--status-warning)]">{dirtyWarningTitle}</div>
                <div className="text-[12.5px] text-[var(--text-secondary)]">{dirtyWarningMessage}</div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                data-testid={`${testId}-dirty-stay`}
                onClick={() => setConfirmDiscardOpen(false)}
                className="ent-btn-secondary h-8 px-3 text-[12.5px]"
              >
                กลับไปแก้ไขต่อ
              </button>
              <button
                type="button"
                data-testid={`${testId}-dirty-discard`}
                onClick={confirmDiscardAndClose}
                className="ent-btn-danger h-8 px-3 text-[12.5px]"
              >
                ละทิ้งการเปลี่ยนแปลงและปิด
              </button>
            </div>
          </div>
        )}

        {/* Scrollable Body */}
        <div
          data-testid={`${testId}-body`}
          className="p-4 sm:p-6 overflow-y-auto flex-1 text-[14px]"
        >
          {children}
        </div>

        {/* Sticky Footer */}
        <footer
          data-testid={`${testId}-footer`}
          className="px-4 sm:px-6 py-3.5 bg-[var(--iw-surface-2)] border-t border-[var(--iw-border)] flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 shrink-0"
        >
          <span className="hidden sm:inline text-[12.5px] text-[var(--iw-text-secondary)]">
            {footerHint ?? 'กดปุ่ม Esc เพื่อปิดหน้าต่าง · Tab เพื่อสลับช่องข้อมูล'}
          </span>
          <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-2.5 w-full sm:w-auto sm:ml-auto">
            {!hideDefaultCloseButton && (
              <button
                type="button"
                data-testid={`${testId}-cancel-btn`}
                disabled={disableClose}
                onClick={requestClose}
                className="ent-btn-secondary w-full sm:w-auto"
              >
                {closeLabel}
              </button>
            )}
            {footer}
          </div>
        </footer>
      </div>
    </div>
  );
}

/**
 * Backward-compatible export: routes any legacy SlideOverDrawer consumer
 * to the unified CenteredModal standard (REQ-07).
 */
export function SlideOverDrawer({
  open,
  onClose,
  title,
  subtitle,
  kickerText,
  children,
  footer,
  size = 'lg',
  testId = 'detail-centered-modal',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  kickerText?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  size?: ModalSize;
  testId?: string;
}) {
  return (
    <CenteredModal
      open={open}
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      kickerText={kickerText}
      size={size}
      footer={footer}
      testId={testId}
    >
      {children}
    </CenteredModal>
  );
}

export function SortableHeader({
  label,
  sortKey,
  activeSortKey,
  sortDir,
  onSort,
  align = 'left',
}: {
  label: string;
  sortKey: string;
  activeSortKey: string;
  sortDir: 'ASC' | 'DESC';
  onSort: (key: string) => void;
  align?: 'left' | 'right' | 'center';
}) {
  const isActive = activeSortKey === sortKey;
  const justifyClass =
    align === 'right' ? 'justify-end' : align === 'center' ? 'justify-center' : 'justify-start';

  return (
    <th
      scope="col"
      aria-sort={isActive ? (sortDir === 'ASC' ? 'ascending' : 'descending') : 'none'}
      onClick={() => onSort(sortKey)}
      className="py-2.5 px-3.5 text-[12.5px] font-semibold cursor-pointer select-none hover:bg-[var(--iw-surface-hover)] transition-colors whitespace-nowrap"
    >
      <div className={`inline-flex items-center gap-1.5 w-full ${justifyClass}`}>
        <span className={isActive ? 'text-[var(--iw-primary-deep)] font-bold' : 'text-[var(--iw-text-secondary)]'}>{label}</span>
        {isActive ? (
          sortDir === 'ASC' ? (
            <ArrowUp className="w-3.5 h-3.5 text-[var(--iw-primary)] shrink-0" aria-hidden="true" />
          ) : (
            <ArrowDown className="w-3.5 h-3.5 text-[var(--iw-primary)] shrink-0" aria-hidden="true" />
          )
        ) : (
          <ArrowUpDown className="w-3.5 h-3.5 text-[var(--iw-text-muted)]/70 shrink-0" aria-hidden="true" />
        )}
      </div>
    </th>
  );
}

export function TablePaginationBar({
  totalItems,
  currentPage,
  pageSize,
  onPageChange,
  onPageSizeChange,
  extraControls,
  showDensityControl = true,
}: {
  totalItems: number;
  currentPage: number;
  pageSize: PageSizeOption;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: PageSizeOption) => void;
  extraControls?: React.ReactNode;
  showDensityControl?: boolean;
}) {
  const numericPageSize = pageSize === 'ALL' ? Math.max(1, totalItems) : pageSize;
  const totalPages = Math.max(1, Math.ceil(totalItems / numericPageSize));
  const safePage = Math.min(currentPage, totalPages);
  const startItem = totalItems === 0 ? 0 : (safePage - 1) * numericPageSize + 1;
  const endItem = totalItems === 0 ? 0 : Math.min(totalItems, safePage * numericPageSize);

  const pageOptions: { label: string; value: PageSizeOption }[] = [
    { label: '10', value: 10 },
    { label: '25', value: 25 },
    { label: '50', value: 50 },
    { label: '100', value: 100 },
    { label: 'ทั้งหมด', value: 'ALL' },
  ];

  return (
    <div className="px-4 sm:px-5 py-3 bg-[var(--iw-surface-subtle)] border-t border-[var(--iw-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-[13px]">
      <div className="flex flex-wrap items-center justify-between sm:justify-start gap-2.5">
        <span className="text-[var(--iw-text-secondary)] font-medium">แถวต่อหน้า:</span>
        <div className="inline-flex items-center bg-[var(--iw-primary-soft)] rounded-lg p-0.5 border border-[var(--iw-border)]">
          {pageOptions.map((opt) => {
            const active = pageSize === opt.value;
            return (
              <button
                key={String(opt.value)}
                type="button"
                onClick={() => {
                  onPageSizeChange(opt.value);
                  onPageChange(1);
                }}
                className={`px-2.5 py-1 rounded-md text-[12.5px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[var(--iw-surface)] text-[var(--iw-primary-deep)] font-semibold'
                    : 'text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        {showDensityControl && (
          <>
            <span className="hidden sm:inline text-[var(--iw-border)] mx-0.5">·</span>
            <DensityControl compact />
          </>
        )}
        {extraControls && (
          <>
            <span className="hidden sm:inline text-[var(--iw-border)] mx-1">·</span>
            {extraControls}
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3">
        <span className="text-[var(--iw-text-secondary)] tabular-nums">
          แสดง <strong className="text-[var(--iw-text)]">{startItem}</strong>–
          <strong className="text-[var(--iw-text)]">{endItem}</strong> จาก{' '}
          <strong className="text-[var(--iw-primary-deep)]">{totalItems}</strong> รายการ
        </span>

        {pageSize !== 'ALL' && totalPages > 1 && (
          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => onPageChange(Math.max(1, safePage - 1))}
              className="p-1.5 rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface)] hover:bg-[var(--iw-primary-soft)] disabled:opacity-40 text-[var(--iw-text)] cursor-pointer"
              title="หน้าก่อนหน้า"
              aria-label="หน้าก่อนหน้า"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="px-2 py-1 text-[13px] tabular-nums font-semibold text-[var(--iw-text)]">
              หน้า {safePage} / {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => onPageChange(Math.min(totalPages, safePage + 1))}
              className="p-1.5 rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface)] hover:bg-[var(--iw-primary-soft)] disabled:opacity-40 text-[var(--iw-text)] cursor-pointer"
              title="หน้าถัดไป"
              aria-label="หน้าถัดไป"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function PeriodFilterBar({
  mode,
  onModeChange,
  dailyDate,
  onDailyDateChange,
  monthValue,
  onMonthValueChange,
  yearValue,
  onYearValueChange,
  fiscalYear,
  onFiscalYearChange,
  customFrom,
  onCustomFromChange,
  customTo,
  onCustomToChange,
  extraFilters,
  enforceEffectiveDateGuard = true,
}: {
  mode: PeriodMode;
  onModeChange: (m: PeriodMode) => void;
  dailyDate: string;
  onDailyDateChange: (d: string) => void;
  monthValue: string;
  onMonthValueChange: (m: string) => void;
  yearValue: string;
  onYearValueChange: (y: string) => void;
  fiscalYear?: string;
  onFiscalYearChange?: (fy: string) => void;
  customFrom: string;
  onCustomFromChange: (d: string) => void;
  customTo: string;
  onCustomToChange: (d: string) => void;
  extraFilters?: React.ReactNode;
  enforceEffectiveDateGuard?: boolean;
}) {
  const effectivePolicy = useEffectiveDatePolicy();
  const defaultFy = String(
    Math.max(
      effectivePolicy.initialFiscalYearBe,
      getFiscalYearBeForDate(getCurrentBangkokDateParts().todayYmd)
    )
  );
  const [internalFy, setInternalFy] = useState(defaultFy);
  const activeFiscalYear = fiscalYear || internalFy;
  const handleFiscalYearChange = (nextFy: string) => {
    setInternalFy(nextFy);
    onFiscalYearChange?.(nextFy);
  };

  const resolved = resolvePeriodRange({
    mode,
    dailyDate,
    monthValue,
    yearValue,
    fiscalYear: activeFiscalYear,
    customFrom,
    customTo,
    ...(enforceEffectiveDateGuard
      ? {
          effectiveDateGuard: {
            effectiveDate: effectivePolicy.effectiveDate,
            hidePreEffectiveData: effectivePolicy.hidePreEffectiveData,
          },
        }
      : {}),
  });

  const fiscalYearOptions = getFiscalYearOptions(
    enforceEffectiveDateGuard && effectivePolicy.hidePreEffectiveData
      ? effectivePolicy.effectiveDate
      : null,
    activeFiscalYear
  );

  const modes: { key: PeriodMode; label: string }[] = [
    { key: 'DAILY', label: 'รายวัน' },
    { key: 'MONTHLY', label: 'รายเดือน' },
    { key: 'FISCAL_YEAR', label: 'ปีงบประมาณ' },
    { key: 'CUSTOM', label: 'กำหนดช่วงวันที่' },
  ];

  return (
    <div className="his-surface px-4 py-3 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
      <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2.5">
        <div className="grid grid-cols-2 sm:inline-flex items-center p-1 bg-[var(--iw-primary-soft)] border border-[var(--iw-border)] rounded-lg gap-1 sm:gap-0.5">
          {modes.map((m) => (
            <button
              key={m.key}
              type="button"
              onClick={() => onModeChange(m.key)}
              className={`px-3 py-1.5 text-[13px] font-semibold rounded-md transition-colors text-center whitespace-nowrap cursor-pointer ${
                mode === m.key
                  ? 'bg-[var(--iw-primary)] text-white shadow-xs'
                  : 'text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)]'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {mode === 'DAILY' && (
          <input
            type="date"
            aria-label="เลือกวันที่"
            value={dailyDate}
            onChange={(e) => onDailyDateChange(e.target.value)}
            className="ent-input font-mono tabular-nums w-full sm:w-auto"
          />
        )}

        {mode === 'MONTHLY' && (
          <input
            type="month"
            aria-label="เลือกเดือน"
            value={monthValue}
            onChange={(e) => onMonthValueChange(e.target.value)}
            className="ent-input font-mono tabular-nums w-full sm:w-auto"
          />
        )}

        {mode === 'FISCAL_YEAR' && (
          <select
            aria-label="เลือกปีงบประมาณ"
            value={activeFiscalYear}
            onChange={(e) => handleFiscalYearChange(e.target.value)}
            className="ent-input font-mono tabular-nums w-full sm:w-auto"
          >
            {fiscalYearOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        )}

        {mode === 'YEARLY' && (
          <select
            aria-label="เลือกปี พ.ศ."
            value={yearValue}
            onChange={(e) => onYearValueChange(e.target.value)}
            className="ent-input font-mono tabular-nums w-full sm:w-auto"
          >
            {(() => {
              const currentYear = Number(getCurrentBangkokDateParts().currentYear);
              const years = Array.from({ length: 6 }, (_, i) => currentYear + 1 - i);
              if (yearValue && !years.includes(Number(yearValue))) {
                years.push(Number(yearValue));
              }
              return years.map((yr) => (
                <option key={yr} value={String(yr)}>
                  พ.ศ. {yr + 543} ({yr})
                </option>
              ));
            })()}
          </select>
        )}

        {mode === 'CUSTOM' && (
          <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
            <input
              type="date"
              aria-label="ตั้งแต่วันที่"
              value={customFrom}
              onChange={(e) => onCustomFromChange(e.target.value)}
              className="ent-input font-mono tabular-nums w-full sm:w-auto"
            />
            <span className="text-[13px] text-[var(--iw-text-secondary)] text-center">ถึง</span>
            <input
              type="date"
              aria-label="ถึงวันที่"
              value={customTo}
              onChange={(e) => onCustomToChange(e.target.value)}
              className="ent-input font-mono tabular-nums w-full sm:w-auto"
            />
          </div>
        )}

        <div className="inline-flex flex-wrap items-center gap-1.5 text-[13px] text-[var(--iw-primary-deep)] px-1.5 py-1">
          <Calendar className="w-4 h-4 text-[var(--iw-primary)] shrink-0" aria-hidden="true" />
          <span className="font-semibold truncate">{resolved.thaiPeriodLabel}</span>
          {resolved.clampedByEffectiveDate && (
            <span
              className="text-[11.5px] font-medium px-2 py-0.5 rounded bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)] border border-[var(--iw-warning)]/25"
              title={`ระบบเริ่มแสดงผลข้อมูลลงเวลาตั้งแต่ ${effectivePolicy.effectiveDateThaiLabel}`}
            >
              {resolved.fullyBeforeEffectiveDate
                ? `ก่อนวันเริ่มใช้งานระบบ (${effectivePolicy.effectiveDateThaiLabel})`
                : `แสดงผลตั้งแต่ ${effectivePolicy.effectiveDateThaiLabel}`}
            </span>
          )}
        </div>
      </div>

      {extraFilters && (
        <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2 w-full xl:w-auto">
          {extraFilters}
        </div>
      )}
    </div>
  );
}

export function NotificationBanner({
  message,
  onClose,
}: {
  message: string | null;
  onClose: () => void;
}) {
  if (!message) return null;

  return (
    <div
      role="status"
      className="border border-[var(--iw-success)]/25 bg-[var(--iw-success-soft)] px-4 sm:px-5 py-3 rounded-xl text-[13.5px] text-[var(--iw-text)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
    >
      <div className="flex items-start sm:items-center gap-2.5 font-medium">
        <CheckCircle2 className="w-5 h-5 text-[var(--iw-success-fg)] shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
        <span>{message}</span>
      </div>
      <button
        type="button"
        onClick={onClose}
        className="px-3 py-1.5 bg-[var(--iw-surface)] border border-[var(--iw-success)]/30 rounded-lg text-[13px] text-[var(--iw-success-fg)] hover:bg-[var(--iw-success)]/10 font-semibold whitespace-nowrap w-full sm:w-auto text-center cursor-pointer"
      >
        รับทราบ
      </button>
    </div>
  );
}

export function SuccessToast({
  message,
  onClose,
}: {
  message: string | null;
  onClose: () => void;
}) {
  return <NotificationBanner message={message} onClose={onClose} />;
}

export function ErrorToast({
  message,
  onClose,
}: {
  message: string | null;
  onClose: () => void;
}) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="border border-[var(--iw-danger)]/25 bg-[var(--iw-danger-soft)] px-4 sm:px-5 py-3 rounded-xl text-[13.5px] text-[var(--iw-danger-fg)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
    >
      <div className="flex items-start sm:items-center gap-2.5 font-medium">
        <AlertCircle className="w-5 h-5 text-[var(--iw-danger-fg)] shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
        <span>{message}</span>
      </div>
      <button
        type="button"
        onClick={onClose}
        className="px-3 py-1.5 bg-[var(--iw-surface)] border border-[var(--iw-danger)]/30 rounded-lg text-[13px] text-[var(--iw-danger-fg)] hover:bg-[var(--iw-danger)]/10 font-semibold whitespace-nowrap w-full sm:w-auto text-center cursor-pointer"
      >
        รับทราบ
      </button>
    </div>
  );
}

export interface FloatingToastData {
  id: string;
  variant: 'success' | 'error' | 'warning';
  message: string;
  detail?: string;
  requestId?: string;
}

export function FloatingToastStack({
  toasts,
  onDismiss,
}: {
  toasts: FloatingToastData[];
  onDismiss: (id: string) => void;
}) {
  if (!toasts || toasts.length === 0) return null;

  return (
    <div
      className="fixed top-4 right-4 left-4 sm:left-auto z-[70] flex flex-col gap-2.5 sm:w-[390px] pointer-events-none"
      aria-label="การแจ้งเตือนของระบบ"
    >
      {toasts.map((t) => {
        const isSuccess = t.variant === 'success';
        const isError = t.variant === 'error';
        const borderClass = isSuccess
          ? 'border-[var(--iw-success)]/35 bg-[var(--iw-surface)]'
          : isError
            ? 'border-[var(--iw-danger)]/35 bg-[var(--iw-surface)]'
            : 'border-[var(--iw-warning)]/35 bg-[var(--iw-surface)]';
        const iconWrapClass = isSuccess
          ? 'bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)]'
          : isError
            ? 'bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)]'
            : 'bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)]';
        const titleClass = isSuccess
          ? 'text-[var(--iw-success-fg)]'
          : isError
            ? 'text-[var(--iw-danger-fg)]'
            : 'text-[var(--iw-warning-fg)]';

        return (
          <div
            key={t.id}
            role={isError ? 'alert' : 'status'}
            aria-live={isError ? 'assertive' : 'polite'}
            className={`pointer-events-auto rounded-xl border ${borderClass} shadow-lg px-4 py-3.5 flex items-start gap-3 transition-opacity duration-150`}
          >
            <div
              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${iconWrapClass}`}
              aria-hidden="true"
            >
              {isSuccess ? (
                <CheckCircle2 className="w-4.5 h-4.5" />
              ) : isError ? (
                <AlertCircle className="w-4.5 h-4.5" />
              ) : (
                <AlertTriangle className="w-4.5 h-4.5" />
              )}
            </div>
            <div className="flex-1 min-w-0 space-y-0.5">
              <div className={`text-[13.5px] font-bold leading-snug ${titleClass}`}>
                {t.message}
              </div>
              {t.detail && (
                <div className="text-[12.5px] text-[var(--iw-text-secondary)] leading-relaxed break-words">
                  {t.detail}
                </div>
              )}
              {t.requestId && (
                <div className="text-[11px] font-mono text-[var(--iw-text-muted)] pt-0.5">
                  Ref: {t.requestId}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              className="p-1 rounded-md text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)] hover:bg-[var(--iw-primary-soft)] transition-colors shrink-0 cursor-pointer"
              aria-label="ปิดการแจ้งเตือน"
              title="ปิด"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'ยืนยัน',
  cancelLabel = 'ยกเลิก',
  variant = 'primary',
  loading = false,
  confirmDisabled = false,
  onConfirm,
  onCancel,
  children,
}: {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'primary' | 'danger' | 'warning';
  loading?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children?: React.ReactNode;
}) {
  if (!open) return null;
  const btnClass =
    variant === 'danger'
      ? 'ent-btn-danger'
      : variant === 'warning'
        ? 'min-h-[38px] px-4 py-2 rounded-lg text-[14px] font-semibold bg-[var(--iw-warning-accent)] text-white hover:opacity-90 disabled:opacity-50 inline-flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shrink-0'
        : 'ent-btn-primary';

  return (
    <SharedModal
      open={open}
      onClose={loading ? () => {} : onCancel}
      disableEscapeClose={loading}
      closeOnBackdrop={!loading}
      hideDefaultCloseButton
      title={title}
      subtitle={description}
      kickerText={variant === 'danger' || variant === 'warning' ? 'คำเตือนและการยืนยัน' : 'ยืนยันการดำเนินการ'}
      maxWidthClass="max-w-lg"
      footer={
        <>
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            className="ent-btn-secondary w-full sm:w-auto"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={loading || confirmDisabled}
            onClick={onConfirm}
            className={`${btnClass} w-full sm:w-auto`}
          >
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{confirmLabel}</span>
          </button>
        </>
      }
    >
      {children || (
        <div className="p-3.5 rounded-xl bg-[var(--iw-surface-2)] border border-[var(--iw-border)] text-[14px] text-[var(--iw-text)]">
          กรุณาตรวจสอบรายละเอียดให้ถูกต้องก่อนกดยืนยันการดำเนินการ
        </div>
      )}
    </SharedModal>
  );
}

export function WarningDialog({
  open,
  title,
  message,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  message: string;
  onClose: () => void;
  children?: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <SharedModal
      open={open}
      onClose={onClose}
      title={title}
      kickerText="แจ้งเตือนความซ้ำซ้อน / ข้อควรระวัง"
      maxWidthClass="max-w-lg"
    >
      <div className="space-y-3">
        <div className="p-4 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/25 text-[var(--iw-warning-fg)] flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
          <div className="text-[14px] font-medium leading-relaxed text-[var(--iw-text)]">{message}</div>
        </div>
        {children}
      </div>
    </SharedModal>
  );
}

export function ProgressDialog({
  open,
  title,
  stepLabel,
  stageLabel,
  percent,
  status = 'RUNNING',
  summaryText,
  errorMessage,
  details,
  onClose,
}: {
  open: boolean;
  title: string;
  stepLabel: string;
  stageLabel?: string | null;
  percent?: number | null;
  status?: 'RUNNING' | 'SUCCESS' | 'PARTIAL_SUCCESS' | 'FAILED';
  summaryText?: string | null;
  errorMessage?: string | null;
  details?: React.ReactNode;
  onClose: () => void;
}) {
  const { zIndex, isTopmost } = useModalStackSlot(open);
  useEffect(() => {
    if (!open || status === 'RUNNING') return;
    const onKey = (e: KeyboardEvent) => {
      if (isTopmost && e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, status, isTopmost, onClose]);

  if (!open) return null;
  const hasMeasuredPercent = typeof percent === 'number' && Number.isFinite(percent);
  const rawPercent = hasMeasuredPercent ? Math.max(0, Math.min(100, Math.round(percent))) : null;
  const safePercent =
    rawPercent !== null && status === 'RUNNING' ? Math.min(99, rawPercent) : rawPercent;

  return (
    <div
      style={{ zIndex }}
      className="fixed inset-0 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="progress-dialog-title"
    >
      <div className="bg-[var(--iw-surface)] border border-[var(--iw-border)] w-full max-w-lg rounded-xl shadow-lg overflow-hidden text-[var(--iw-text)]">
        <div className="px-6 py-4 bg-[var(--iw-surface-2)] border-b border-[var(--iw-border)] flex items-center justify-between">
          <div>
            <div className="text-[12px] font-semibold text-[var(--iw-primary)]">
              {stageLabel ? `สถานะการทำงาน · ${stageLabel}` : 'สถานะการทำงานของระบบ'}
            </div>
            <h3 id="progress-dialog-title" className="text-[17.5px] font-bold text-[var(--iw-text)]">
              {title}
            </h3>
          </div>
          {status !== 'RUNNING' && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)] hover:bg-[var(--iw-primary-soft)] cursor-pointer"
              aria-label="ปิดหน้าต่าง"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        <div className="p-6 space-y-4">
          <div className="flex items-center justify-between gap-3 text-[14px]">
            <div className="flex items-center gap-2.5 font-semibold text-[var(--iw-text)]">
              {status === 'RUNNING' && (
                <Loader2 className="w-4.5 h-4.5 text-[var(--iw-primary)] animate-spin shrink-0" />
              )}
              {status === 'SUCCESS' && (
                <CheckCircle2 className="w-5 h-5 text-[var(--iw-success-fg)] shrink-0" />
              )}
              {status === 'PARTIAL_SUCCESS' && (
                <AlertTriangle className="w-5 h-5 text-[var(--iw-warning-fg)] shrink-0" />
              )}
              {status === 'FAILED' && <AlertCircle className="w-5 h-5 text-[var(--iw-danger-fg)] shrink-0" />}
              <span>{stepLabel}</span>
            </div>
            {safePercent !== null ? (
              <span className="font-mono font-bold text-[var(--iw-primary-deep)] shrink-0 tabular-nums">
                {safePercent}%
              </span>
            ) : (
              <span className="text-[12.5px] font-semibold text-[var(--iw-primary-deep)] shrink-0">
                {status === 'RUNNING'
                  ? 'กำลังดำเนินการ'
                  : status === 'SUCCESS'
                    ? 'เสร็จสิ้น'
                    : status === 'PARTIAL_SUCCESS'
                      ? 'สำเร็จบางส่วน'
                      : 'ไม่สำเร็จ'}
              </span>
            )}
          </div>

          <div className="w-full h-2.5 bg-[var(--iw-surface-2)] rounded-full overflow-hidden border border-[var(--iw-border)]">
            {safePercent !== null ? (
              <div
                className={`h-full transition-all duration-300 ${
                  status === 'FAILED'
                    ? 'bg-[var(--iw-danger)]'
                    : status === 'PARTIAL_SUCCESS'
                      ? 'bg-[var(--iw-warning)]'
                      : status === 'SUCCESS'
                        ? 'bg-[var(--iw-success)]'
                        : 'bg-[var(--iw-primary)]'
                }`}
                style={{ width: `${safePercent}%` }}
              />
            ) : (
              <div
                className={`h-full w-full transition-colors ${
                  status === 'FAILED'
                    ? 'bg-[var(--iw-danger)]'
                    : status === 'PARTIAL_SUCCESS'
                      ? 'bg-[var(--iw-warning)]'
                      : status === 'SUCCESS'
                        ? 'bg-[var(--iw-success)]'
                        : 'bg-[var(--iw-primary)]/70'
                }`}
              />
            )}
          </div>

          {summaryText && status === 'SUCCESS' && (
            <div className="p-3.5 rounded-xl bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/25 text-[13.5px] text-[var(--iw-success-fg)] font-medium">
              {summaryText}
            </div>
          )}

          {summaryText && status === 'PARTIAL_SUCCESS' && (
            <div className="p-3.5 rounded-xl bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/25 text-[13.5px] text-[var(--iw-warning-fg)] font-medium">
              {summaryText}
            </div>
          )}

          {errorMessage && status === 'FAILED' && (
            <div className="p-3.5 rounded-xl bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 text-[13.5px] text-[var(--iw-danger-fg)] font-medium">
              {errorMessage}
            </div>
          )}

          {details}
        </div>

        <div className="px-6 py-3.5 bg-[var(--iw-surface-2)] border-t border-[var(--iw-border)] flex items-center justify-between gap-3">
          <span className="text-[12.5px] text-[var(--iw-text-secondary)]">
            {status === 'RUNNING'
              ? 'กำลังดำเนินการ กรุณาอย่าปิดหน้าต่าง...'
              : 'ดำเนินการเสร็จสิ้น สามารถปิดหน้าต่างนี้ได้'}
          </span>
          {status !== 'RUNNING' && (
            <button type="button" onClick={onClose} className="ent-btn-primary">
              ปิดหน้าต่าง
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 8. Intelligent Workspace Shared Library Primitives (Phase 1)               */
/* -------------------------------------------------------------------------- */

export function KpiCard({
  label,
  value,
  unit,
  subtitle,
  tone = 'default',
  icon,
  onClick,
  active = false,
  actionLabel,
  className = '',
}: {
  label: string;
  value: React.ReactNode;
  unit?: string;
  subtitle?: React.ReactNode;
  tone?: 'default' | 'brand' | 'success' | 'warning' | 'danger' | 'special' | 'info';
  icon?: React.ReactNode;
  onClick?: () => void;
  active?: boolean;
  actionLabel?: string;
  className?: string;
}) {
  const valueToneClass: Record<typeof tone, string> = {
    default: 'text-[var(--iw-text)]',
    brand: 'text-[var(--iw-primary-deep)]',
    success: 'text-[var(--iw-success-fg)]',
    warning: 'text-[var(--iw-warning-fg)]',
    danger: 'text-[var(--iw-danger-fg)]',
    special: 'text-[var(--iw-special-fg)]',
    info: 'text-[var(--iw-info-fg)]',
  };

  const Wrapper = onClick ? 'button' : 'div';
  return (
    <Wrapper
      {...(onClick
        ? { type: 'button' as const, onClick, 'aria-pressed': Boolean(active) }
        : {})}
      className={`his-surface iw-card-hover p-5 text-left flex flex-col justify-between gap-2.5 min-w-0 ${
        onClick
          ? active
            ? 'border-[var(--iw-primary)] ring-2 ring-[var(--iw-primary)]/40 bg-[var(--iw-primary-soft)]/50 cursor-pointer group'
            : 'hover:border-[var(--iw-primary)]/45 cursor-pointer group'
          : ''
      } ${className}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-semibold text-[var(--iw-text-secondary)] truncate">
          {label}
        </span>
        {icon && (
          <span
            className="w-9 h-9 rounded-lg bg-[var(--iw-primary-soft)] text-[var(--iw-primary)] flex items-center justify-center shrink-0"
            aria-hidden="true"
          >
            {icon}
          </span>
        )}
      </div>
      <div className="flex items-baseline gap-1.5 min-w-0">
        <span
          className={`text-[28px] sm:text-[30px] font-bold font-mono tabular-nums tracking-tight leading-none ${valueToneClass[tone]}`}
        >
          {value}
        </span>
        {unit && (
          <span className="text-[13px] font-medium text-[var(--iw-text-secondary)]">{unit}</span>
        )}
      </div>
      {(subtitle || actionLabel) && (
        <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--iw-text-secondary)] min-w-0 pt-0.5">
          <span className="truncate">{subtitle}</span>
          {actionLabel && (
            <span className="text-[var(--iw-primary)] font-semibold shrink-0 group-hover:underline">
              {actionLabel}
            </span>
          )}
        </div>
      )}
    </Wrapper>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder = 'ค้นหา...',
  ariaLabel = 'ค้นหาข้อมูล',
  shortcutHint,
  className = '',
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  shortcutHint?: string;
  className?: string;
}) {
  return (
    <div className={`relative flex items-center min-w-0 ${className}`}>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className="ent-input pr-14"
      />
      <div className="absolute right-2.5 flex items-center gap-1">
        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="ล้างคำค้นหา"
            className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--lavender-soft)] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        )}
        {!value && shortcutHint && (
          <kbd className="hidden sm:inline-flex px-1.5 py-0.5 text-[11px] font-mono text-[var(--text-muted)] bg-[var(--bg-canvas)] border border-[var(--border-subtle)] rounded">
            {shortcutHint}
          </kbd>
        )}
      </div>
    </div>
  );
}

export function DateRangeSelector({
  dateFrom,
  dateTo,
  onDateFromChange,
  onDateToChange,
  label = 'ช่วงวันที่',
  className = '',
}: {
  dateFrom: string;
  dateTo: string;
  onDateFromChange: (ymd: string) => void;
  onDateToChange: (ymd: string) => void;
  label?: string;
  className?: string;
}) {
  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      {label && (
        <span className="text-[12.5px] font-semibold text-[var(--text-secondary)] inline-flex items-center gap-1.5">
          <Calendar className="w-3.5 h-3.5 text-[var(--brand-primary)]" aria-hidden="true" />
          <span>{label}</span>
        </span>
      )}
      <input
        type="date"
        aria-label="ตั้งแต่วันที่"
        value={dateFrom}
        onChange={(e) => onDateFromChange(e.target.value)}
        className="ent-input font-mono tabular-nums w-auto"
      />
      <span className="text-[12.5px] text-[var(--text-secondary)]">ถึง</span>
      <input
        type="date"
        aria-label="ถึงวันที่"
        value={dateTo}
        onChange={(e) => onDateToChange(e.target.value)}
        className="ent-input font-mono tabular-nums w-auto"
      />
    </div>
  );
}

export function ProgressBar({
  percent,
  tone = 'brand',
  label,
  detail,
  indeterminate = false,
  className = '',
}: {
  percent?: number | null;
  tone?: 'brand' | 'success' | 'warning' | 'danger';
  label?: string;
  detail?: string;
  indeterminate?: boolean;
  className?: string;
}) {
  const hasRealPercent =
    !indeterminate && typeof percent === 'number' && Number.isFinite(percent);
  const clamped = hasRealPercent ? Math.max(0, Math.min(100, Math.round(percent!))) : null;

  const fillColor: Record<typeof tone, string> = {
    brand: 'bg-[var(--brand-primary)]',
    success: 'bg-[var(--status-success)]',
    warning: 'bg-[var(--status-warning)]',
    danger: 'bg-[var(--status-danger)]',
  };

  return (
    <div className={`space-y-1.5 ${className}`}>
      {(label || detail || clamped !== null) && (
        <div className="flex items-center justify-between gap-2 text-[12.5px]">
          <span className="font-medium text-[var(--text-primary)] truncate">
            {label || (clamped === null ? 'กำลังดำเนินการ...' : 'ความคืบหน้า')}
          </span>
          <span className="font-mono tabular-nums text-[var(--text-secondary)] shrink-0">
            {clamped !== null ? `${clamped}%` : detail || 'กำลังประมวลผล'}
          </span>
        </div>
      )}
      <div
        role="progressbar"
        aria-valuenow={clamped !== null ? clamped : undefined}
        aria-valuemin={0}
        aria-valuemax={100}
        className="w-full h-2 rounded-full bg-[var(--lavender-soft)] border border-[var(--border-subtle)] overflow-hidden"
      >
        {clamped !== null ? (
          <div
            className={`h-full rounded-full transition-[width] duration-200 ease-out ${fillColor[tone]}`}
            style={{ width: `${clamped}%` }}
          />
        ) : (
          <div className={`h-full rounded-full iw-indeterminate-bar ${fillColor[tone]}`} />
        )}
      </div>
    </div>
  );
}

export function SkeletonBlock({
  lines = 3,
  className = '',
}: {
  lines?: number;
  className?: string;
}) {
  return (
    <div
      className={`space-y-2.5 animate-pulse ${className}`}
      aria-busy="true"
      aria-label="กำลังโหลดเนื้อหา"
    >
      {Array.from({ length: Math.max(1, lines) }).map((_, idx) => (
        <div
          key={idx}
          className={`h-4 rounded bg-[var(--lavender-soft)] ${
            idx === lines - 1 && lines > 1 ? 'w-2/3' : 'w-full'
          }`}
        />
      ))}
    </div>
  );
}

export function ErrorState({
  title = 'ไม่สามารถโหลดข้อมูลได้',
  message,
  code,
  onRetry,
}: {
  title?: string;
  message: string;
  code?: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="his-surface py-10 px-6 flex flex-col items-center justify-center text-center gap-2.5"
    >
      <div className="w-11 h-11 rounded-full bg-[var(--status-danger-bg)] text-[var(--status-danger)] flex items-center justify-center">
        <AlertCircle className="w-5 h-5" aria-hidden="true" />
      </div>
      <div className="text-[15.5px] font-bold text-[var(--text-primary)]">{title}</div>
      <p className="text-[13.5px] text-[var(--text-secondary)] max-w-md leading-relaxed">
        {message}
      </p>
      {code && (
        <span className="text-[11.5px] font-mono text-[var(--text-muted)]">รหัสอ้างอิง: {code}</span>
      )}
      {onRetry && (
        <button type="button" onClick={onRetry} className="ent-btn-secondary mt-1">
          ลองใหม่อีกครั้ง
        </button>
      )}
    </div>
  );
}

export interface ActivityTimelineItem {
  id: string;
  title: string;
  description?: string;
  timestamp: string;
  actor?: string;
  tone?: StatusTone;
  statusLabel?: string;
}

export function ActivityTimeline({
  items,
  emptyMessage = 'ยังไม่มีประวัติกิจกรรมล่าสุด',
}: {
  items: ActivityTimelineItem[];
  emptyMessage?: string;
}) {
  if (!items || items.length === 0) {
    return (
      <div className="py-8 text-center text-[13.5px] text-[var(--text-secondary)]">
        {emptyMessage}
      </div>
    );
  }

  return (
    <ol className="relative space-y-4 pl-5 before:content-[''] before:absolute before:left-[7px] before:top-2 before:bottom-2 before:w-px before:bg-[var(--border-subtle)]">
      {items.map((item) => (
        <li key={item.id} className="relative">
          <span
            aria-hidden="true"
            className="absolute -left-[18px] top-1.5 w-2.5 h-2.5 rounded-full bg-[var(--brand-primary)] ring-4 ring-[var(--surface-card)]"
          />
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-1.5">
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  {item.title}
                </span>
                {item.statusLabel && (
                  <StatusBadge
                    tone={item.tone || 'neutral'}
                    label={item.statusLabel}
                    compact
                  />
                )}
              </div>
              {item.description && (
                <p className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
                  {item.description}
                </p>
              )}
              {item.actor && (
                <div className="text-[11.5px] text-[var(--text-muted)]">โดย: {item.actor}</div>
              )}
            </div>
            <time className="text-[12px] font-mono tabular-nums text-[var(--text-muted)] shrink-0">
              {item.timestamp}
            </time>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function JobStatusCard({
  title,
  jobId,
  status,
  statusLabel,
  statusTone,
  safetyClassLabel,
  currentStep,
  progressPercent,
  lastRunAt,
  nextRunAt,
  errorMessage,
  actions,
}: {
  title: string;
  jobId?: string;
  status: string;
  statusLabel: string;
  statusTone: StatusTone;
  safetyClassLabel?: string;
  currentStep?: string;
  progressPercent?: number | null;
  lastRunAt?: string | null;
  nextRunAt?: string | null;
  errorMessage?: string | null;
  actions?: React.ReactNode;
}) {
  const isRunning = status === 'RUNNING' || status === 'RETRYING' || status === 'QUEUED';
  return (
    <div className="his-surface p-4 sm:p-5 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[15px] font-bold text-[var(--text-primary)] truncate">{title}</h3>
            <StatusBadge tone={statusTone} label={statusLabel} compact />
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--text-secondary)]">
            {jobId && <span className="font-mono">{jobId}</span>}
            {safetyClassLabel && <span>ระดับความปลอดภัย: {safetyClassLabel}</span>}
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
      </div>

      {currentStep && (
        <div className="text-[13px] text-[var(--text-primary)]">{currentStep}</div>
      )}

      {isRunning && (
        <ProgressBar
          percent={progressPercent}
          indeterminate={progressPercent === null || progressPercent === undefined}
          tone="brand"
          label={status === 'QUEUED' ? 'รอคิวประมวลผล' : 'กำลังดำเนินการ'}
        />
      )}

      {errorMessage && (
        <div className="px-3 py-2 rounded-lg bg-[var(--status-danger-bg)] border border-[var(--status-danger)]/25 text-[12.5px] text-[var(--status-danger)]">
          {errorMessage}
        </div>
      )}

      {(lastRunAt || nextRunAt) && (
        <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--text-secondary)] font-mono tabular-nums">
          <span>รันล่าสุด: {lastRunAt || '-'}</span>
          {nextRunAt && <span>รอบถัดไป: {nextRunAt}</span>}
        </div>
      )}
    </div>
  );
}

export {
  SearchableComboBox,
  filterComboBoxOptions,
  type ComboBoxOption,
  type SearchableComboBoxProps,
} from './SearchableComboBox.tsx';

export {
  useAnimatedNumber,
  MetricCard,
  SkeletonLoader,
  SmartDataTable,
  ActionCenter,
  DetailDrawer,
  EvidenceDrawer,
  JobProgress,
  WorkflowPipeline,
  DeviceCard,
  SystemTopology,
  normalizeTopologyHealthState,
  DeploymentTimeline,
  type MetricCardTone,
  type SmartTableColumn,
  type ActionCenterItem,
  type WorkflowStageItem,
  type WorkflowStageStatus,
  type DeviceCardData,
  type TopologyNodeData,
  type TopologyHealthState,
  type DeploymentStageData,
} from '../workspace/IntelligentWorkspaceKit.tsx';

export {
  AnimatedNumber,
  AnimatedMetricCard,
  AnimatedChart,
  LiveStatusIndicator,
  WorkflowStage,
  AnimatedConnector,
  InteractiveTopology,
  ExpandablePanel,
  MotionDrawer,
  MotionDialog,
  type AnimatedChartSeriesItem,
  type LiveIndicatorState,
  type RealStageStatus,
  type RealWorkflowStageData,
} from '../motion/SmartMotionEngine.tsx';

/* -------------------------------------------------------------------------- */
/* REQ-02: WorkDateHolidayCell — แสดงวันที่ทำงานพร้อมวันเสาร์/อาทิตย์/วันหยุดสีแดง  */
/* -------------------------------------------------------------------------- */
export function WorkDateHolidayCell({
  workDate,
  personId,
  departmentName,
  holidays,
  compact = false,
  className = '',
}: {
  workDate: string | null | undefined;
  personId?: string | null;
  departmentName?: string | null;
  holidays?: ReadonlyArray<HolidayCalendarEntry> | null;
  compact?: boolean;
  className?: string;
}) {
  const calendarHolidays = useHolidayCalendarForDate(workDate, holidays);
  const meta = resolveWorkDateHolidayMeta({
    workDate,
    personId,
    departmentName,
    holidays: calendarHolidays,
  });

  if (!meta.ymd) {
    return <span className={`font-mono tabular-nums text-[var(--iw-text-muted)] ${className}`}>—</span>;
  }

  return (
    <div className={`inline-flex flex-col leading-tight ${className}`}>
      <span
        className={`font-mono tabular-nums whitespace-nowrap ${
          compact ? 'text-[12.5px]' : 'text-[13px]'
        } font-semibold ${
          meta.isSpecialRedDate ? 'text-[var(--iw-danger-fg)]' : 'text-[var(--iw-text)]'
        }`}
      >
        {formatThaiDate(meta.ymd)}
      </span>
      {meta.combinedRedLabel && (
        <span
          className="text-[11px] font-semibold text-[var(--iw-danger-fg)] truncate max-w-[190px]"
          title={meta.combinedRedLabel}
        >
          {meta.combinedRedLabel}
        </span>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* REQ-06: IconActionButton — ปุ่มไอคอนขนาดกะทัดรัดพร้อม Tooltip ภาษาไทย         */
/* รองรับ Hover, Focus-Visible และ Touch Fallback                              */
/* -------------------------------------------------------------------------- */
export function IconActionButton({
  icon,
  label,
  onClick,
  disabled = false,
  tone = 'default',
  testId,
  className = '',
}: {
  icon: React.ReactNode;
  label: string;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  tone?: 'default' | 'primary' | 'danger' | 'success';
  testId?: string;
  className?: string;
}) {
  const [touchTipOpen, setTouchTipOpen] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const toneClasses =
    tone === 'danger'
      ? 'border-[var(--iw-danger)]/35 text-[var(--iw-danger-fg)] hover:bg-[var(--iw-danger-soft)]'
      : tone === 'success'
        ? 'border-[var(--iw-success)]/35 text-[var(--iw-success-fg)] hover:bg-[var(--iw-success-soft)]'
        : tone === 'primary'
          ? 'border-[var(--iw-primary)]/35 text-[var(--iw-primary-deep)] hover:bg-[var(--iw-primary-soft)]'
          : 'border-[var(--iw-border-strong)] text-[var(--iw-text)] hover:bg-[var(--iw-surface-hover)] hover:border-[var(--iw-primary)]/50';

  return (
    <span className="relative inline-flex items-center group/act">
      <button
        type="button"
        data-testid={testId}
        disabled={disabled}
        aria-label={label}
        title={label}
        onClick={onClick}
        onTouchStart={() => {
          setTouchTipOpen(true);
          if (timerRef.current !== null) window.clearTimeout(timerRef.current);
          timerRef.current = window.setTimeout(() => setTouchTipOpen(false), 1600);
        }}
        className={`w-8 h-8 rounded-lg border bg-[var(--iw-surface)] inline-flex items-center justify-center transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--iw-primary)] ${toneClasses} ${className}`}
      >
        {icon}
      </button>
      <span
        role="tooltip"
        className={`pointer-events-none absolute bottom-full right-0 mb-1.5 z-40 whitespace-nowrap rounded-md bg-slate-900 text-white px-2 py-1 text-[11px] font-medium shadow-md transition-opacity duration-150 ${
          touchTipOpen
            ? 'opacity-100'
            : 'opacity-0 group-hover/act:opacity-100 group-focus-within/act:opacity-100'
        }`}
      >
        {label}
      </span>
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* UX-16: DensityControl — ตัวสลับความหนาแน่นของตารางข้อมูล (บันทึกลงเบราว์เซอร์) */
/* -------------------------------------------------------------------------- */
const DENSITY_OPTIONS: Array<{ value: TableDensity; label: string; title: string }> = [
  { value: 'compact', label: 'กระชับ', title: 'มุมมองกระชับ (แสดงหลายรายการในหน้าจอเดียว)' },
  { value: 'normal', label: 'มาตรฐาน', title: 'มุมมองมาตรฐาน' },
  { value: 'comfortable', label: 'โปร่ง', title: 'มุมมองโปร่ง อ่านสบายตา' },
];

export function DensityControl({
  compact = false,
  className = '',
}: {
  compact?: boolean;
  className?: string;
}) {
  const { density, setDensity } = useTheme();
  return (
    <div
      role="group"
      aria-label="ความหนาแน่นการแสดงผลตาราง"
      data-testid="table-density-control"
      className={`inline-flex items-center gap-0.5 rounded-lg border border-[var(--iw-border)] bg-[var(--iw-primary-soft)] p-0.5 ${className}`}
    >
      <SlidersHorizontal
        className="w-3.5 h-3.5 text-[var(--iw-primary)] mx-1.5 shrink-0"
        aria-hidden="true"
      />
      {DENSITY_OPTIONS.map((opt) => {
        const active = density === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            data-testid={`density-option-${opt.value}`}
            aria-pressed={active}
            title={opt.title}
            onClick={() => setDensity(opt.value)}
            className={`${
              compact ? 'px-2 py-0.5 text-[11.5px]' : 'px-2.5 py-1 text-[12px]'
            } rounded-md font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              active
                ? 'bg-[var(--iw-surface)] text-[var(--iw-primary-deep)] font-semibold shadow-xs'
                : 'text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)]'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* UX-09: ActiveFilterChips — แสดงตัวกรองที่ใช้งานอยู่พร้อมปุ่มลบและล้างทั้งหมด     */
/* -------------------------------------------------------------------------- */
export interface FilterChipItem {
  id: string;
  label: string;
  value: string;
  onRemove: () => void;
}

export function ActiveFilterChips({
  chips,
  onClearAll,
  resultCount,
  resultLabel = 'รายการ',
  className = '',
}: {
  chips: FilterChipItem[];
  onClearAll?: () => void;
  resultCount?: number;
  resultLabel?: string;
  className?: string;
}) {
  if (!chips || chips.length === 0) return null;

  return (
    <div
      data-testid="active-filter-chips"
      className={`flex flex-wrap items-center gap-2 px-3.5 py-2.5 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)] shadow-[var(--iw-shadow-xs)] ${className}`}
    >
      <span className="text-[12px] font-semibold text-[var(--iw-text-secondary)] shrink-0">
        ตัวกรองที่เลือก:
      </span>
      <div className="flex flex-wrap items-center gap-1.5 min-w-0 flex-1">
        {chips.map((chip) => (
          <span
            key={chip.id}
            data-testid={`filter-chip-${chip.id}`}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] font-medium bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] border border-[var(--iw-primary)]/25"
          >
            <span className="text-[var(--iw-text-secondary)]">{chip.label}:</span>
            <span className="font-semibold">{chip.value}</span>
            <button
              type="button"
              onClick={chip.onRemove}
              aria-label={`ลบตัวกรอง ${chip.label}: ${chip.value}`}
              title={`เอาตัวกรอง ${chip.label} ออก`}
              className="p-0.5 rounded hover:bg-[var(--iw-primary)]/15 text-[var(--iw-primary-deep)] cursor-pointer"
            >
              <X className="w-3 h-3" aria-hidden="true" />
            </button>
          </span>
        ))}
      </div>
      {typeof resultCount === 'number' && (
        <span className="text-[12px] font-mono tabular-nums text-[var(--iw-text-secondary)] shrink-0">
          พบ {resultCount.toLocaleString('th-TH')} {resultLabel}
        </span>
      )}
      {onClearAll && chips.length > 0 && (
        <button
          type="button"
          onClick={onClearAll}
          data-testid="clear-all-filter-chips-btn"
          className="text-[12px] font-semibold text-[var(--iw-primary)] hover:text-[var(--iw-primary-hover)] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
        >
          ล้างตัวกรองทั้งหมด
        </button>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* UX-14: SmartEmptyState — แยกสถานะ No Data / Search / Permission / Error     */
/* -------------------------------------------------------------------------- */
export type SmartEmptyVariant =
  | 'no-data'
  | 'no-search'
  | 'no-permission'
  | 'api-error'
  | 'loading'
  | 'connection-error';

export function SmartEmptyState({
  variant = 'no-data',
  title,
  description,
  onRetry,
  onResetFilters,
  action,
  testId = 'smart-empty-state',
}: {
  variant?: SmartEmptyVariant;
  title?: string;
  description?: string;
  onRetry?: () => void;
  onResetFilters?: () => void;
  action?: React.ReactNode;
  testId?: string;
}) {
  const presets: Record<
    SmartEmptyVariant,
    {
      defaultTitle: string;
      defaultDesc: string;
      icon: React.ReactNode;
      toneClass: string;
    }
  > = {
    'no-data': {
      defaultTitle: 'ยังไม่มีข้อมูลในช่วงเวลาที่เลือก',
      defaultDesc: 'ลองปรับช่วงวันที่หรือตรวจสอบตารางเวรในฐานข้อมูลจริง',
      icon: <Inbox className="w-5 h-5" aria-hidden="true" />,
      toneClass: 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary)]',
    },
    'no-search': {
      defaultTitle: 'ไม่พบข้อมูลที่ตรงกับคำค้นหาหรือตัวกรอง',
      defaultDesc: 'ลองเปลี่ยนคำค้นหาหรือกดปุ่มล้างตัวกรองเพื่อแสดงรายการทั้งหมด',
      icon: <Search className="w-5 h-5" aria-hidden="true" />,
      toneClass: 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary)]',
    },
    'no-permission': {
      defaultTitle: 'บัญชีของคุณไม่มีสิทธิ์เข้าถึงข้อมูลส่วนนี้',
      defaultDesc: 'สิทธิ์การใช้งานถูกจำกัดตามบทบาท (RBAC) กรุณาติดต่อผู้ดูแลระบบหากจำเป็นต้องใช้งาน',
      icon: <ShieldAlert className="w-5 h-5" aria-hidden="true" />,
      toneClass: 'bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)]',
    },
    'api-error': {
      defaultTitle: 'เกิดข้อผิดพลาดระหว่างโหลดข้อมูลจากระบบ',
      defaultDesc: 'ระบบไม่สามารถดึงข้อมูลล่าสุดได้ในขณะนี้ กรุณากดลองใหม่อีกครั้ง',
      icon: <AlertCircle className="w-5 h-5" aria-hidden="true" />,
      toneClass: 'bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)]',
    },
    loading: {
      defaultTitle: 'กำลังโหลดข้อมูลจากฐานข้อมูล...',
      defaultDesc: 'กรุณารอสักครู่ ระบบกำลังเตรียมข้อมูลล่าสุด',
      icon: <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />,
      toneClass: 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary)]',
    },
    'connection-error': {
      defaultTitle: 'ไม่สามารถเชื่อมต่อกับเซิร์ฟเวอร์หรืออุปกรณ์ได้',
      defaultDesc: 'กรุณาตรวจสอบการเชื่อมต่อเครือข่ายโรงพยาบาลแล้วลองใหม่อีกครั้ง',
      icon: <WifiOff className="w-5 h-5" aria-hidden="true" />,
      toneClass: 'bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)]',
    },
  };

  const preset = presets[variant];

  return (
    <div
      data-testid={testId}
      data-empty-variant={variant}
      className="his-surface py-10 px-6 flex flex-col items-center justify-center text-center gap-2.5"
    >
      <div className={`w-11 h-11 rounded-full flex items-center justify-center ${preset.toneClass}`}>
        {preset.icon}
      </div>
      <div className="text-[15px] font-bold text-[var(--iw-text)]">{title || preset.defaultTitle}</div>
      <p className="text-[13.5px] text-[var(--iw-text-secondary)] max-w-md leading-relaxed">
        {description || preset.defaultDesc}
      </p>
      {(onResetFilters || onRetry || action) && (
        <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
          {onResetFilters && (
            <button
              type="button"
              onClick={onResetFilters}
              className="ent-btn-secondary h-9 px-3.5 text-[13px]"
            >
              ล้างตัวกรองทั้งหมด
            </button>
          )}
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="ent-btn-primary h-9 px-3.5 text-[13px]"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>ลองใหม่อีกครั้ง</span>
            </button>
          )}
          {action}
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* UX-15: StickyActionBar — แถบปุ่มบันทึกติดล่างหน้าจอสำหรับฟอร์มแก้ไขขนาดใหญ่    */
/* -------------------------------------------------------------------------- */
export function StickyActionBar({
  open = true,
  dirtyCount,
  message = 'มีการแก้ไขข้อมูลที่ยังไม่ได้บันทึก',
  onCancel,
  onConfirm,
  confirmLabel = 'บันทึกการเปลี่ยนแปลง',
  cancelLabel = 'ยกเลิกการแก้ไข',
  loading = false,
  disabled = false,
  extraActions,
  testId = 'sticky-action-bar',
}: {
  open?: boolean;
  dirtyCount?: number;
  message?: string;
  onCancel?: () => void;
  onConfirm: () => void;
  confirmLabel?: string;
  cancelLabel?: string;
  loading?: boolean;
  disabled?: boolean;
  extraActions?: React.ReactNode;
  testId?: string;
}) {
  if (!open) return null;
  return (
    <div
      data-testid={testId}
      role="region"
      aria-label="แถบดำเนินการบันทึกข้อมูล"
      className="sticky bottom-3 z-20 rounded-xl border border-[var(--iw-primary)]/40 bg-[var(--iw-surface)]/95 backdrop-blur-md px-4 sm:px-5 py-3 shadow-[var(--iw-shadow-md)] flex flex-col sm:flex-row sm:items-center justify-between gap-3 iw-slide-up"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="w-2.5 h-2.5 rounded-full bg-[var(--iw-warning)] shrink-0" aria-hidden="true" />
        <span className="text-[13.5px] font-semibold text-[var(--iw-text)] truncate">{message}</span>
        {typeof dirtyCount === 'number' && dirtyCount > 0 && (
          <span className="px-2 py-0.5 rounded-md bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] font-mono text-[12px] font-bold tabular-nums shrink-0">
            {dirtyCount.toLocaleString('th-TH')} รายการ
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 shrink-0">
        {extraActions}
        {onCancel && (
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            className="ent-btn-secondary h-9 px-3.5 text-[13px]"
          >
            {cancelLabel}
          </button>
        )}
        <button
          type="button"
          disabled={loading || disabled}
          onClick={onConfirm}
          className="ent-btn-primary h-9 px-4 text-[13px]"
        >
          {loading && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
          <span>{confirmLabel}</span>
        </button>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* UX-17: BeforeAfterDiff — เปรียบเทียบข้อมูลก่อนและหลังแก้ไขอย่างชัดเจน            */
/* -------------------------------------------------------------------------- */
export interface BeforeAfterDiffItem {
  field: string;
  before: React.ReactNode;
  after: React.ReactNode;
}

export function BeforeAfterDiff({
  changes,
  title = 'สรุปการเปลี่ยนแปลง (ก่อนแก้ไข → หลังแก้ไข)',
  impactSummary,
  testId = 'before-after-diff',
}: {
  changes: BeforeAfterDiffItem[];
  title?: string;
  impactSummary?: string;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      className="rounded-xl border border-[var(--iw-primary)]/25 bg-[var(--iw-primary-subtle)] p-3.5 space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12.5px] font-bold text-[var(--iw-primary-deep)]">{title}</span>
        <span className="text-[11.5px] font-mono font-semibold text-[var(--iw-text-secondary)] tabular-nums">
          {changes.length} ฟิลด์ที่เปลี่ยน
        </span>
      </div>
      {changes.length === 0 ? (
        <div className="text-[12.5px] text-[var(--iw-text-secondary)] py-1">
          ยังไม่มีฟิลด์ที่เปลี่ยนแปลงจากค่าเดิม
        </div>
      ) : (
        <div className="divide-y divide-[var(--iw-border)] rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface)] overflow-hidden">
          {changes.map((c, idx) => (
            <div
              key={`${c.field}-${idx}`}
              className="px-3 py-2 grid grid-cols-1 sm:grid-cols-12 items-center gap-2 text-[12.5px]"
            >
              <span className="sm:col-span-4 font-semibold text-[var(--iw-text)]">{c.field}</span>
              <div className="sm:col-span-8 flex flex-wrap items-center gap-2 min-w-0">
                <span className="px-2 py-0.5 rounded bg-[var(--iw-neutral-soft)] text-[var(--iw-text-secondary)] font-mono line-through decoration-[var(--iw-danger)]/60">
                  {c.before || '—'}
                </span>
                <ArrowRight className="w-3.5 h-3.5 text-[var(--iw-primary)] shrink-0" aria-hidden="true" />
                <span className="px-2 py-0.5 rounded bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] font-mono font-semibold">
                  {c.after || '—'}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
      {impactSummary && (
        <div className="text-[12px] text-[var(--iw-text-secondary)] leading-relaxed">{impactSummary}</div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* UX-13: QuickPreviewPopover — Popover แสดงสรุปด่วนก่อนเปิด Modal เต็ม         */
/* -------------------------------------------------------------------------- */
export function QuickPreviewPopover({
  title,
  items,
  triggerLabel = 'ดูตัวอย่างด่วน',
  onOpenFullDetail,
  openFullDetailLabel = 'เปิดรายละเอียดเต็ม',
  testId = 'quick-preview-popover',
}: {
  title: string;
  items: Array<{ label: string; value: React.ReactNode }>;
  triggerLabel?: string;
  onOpenFullDetail?: () => void;
  openFullDetailLabel?: string;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="relative inline-flex">
      <button
        type="button"
        data-testid={`${testId}-trigger`}
        aria-expanded={open}
        aria-label={triggerLabel}
        title={triggerLabel}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((prev) => !prev);
        }}
        className="w-8 h-8 rounded-lg border border-[var(--iw-border-strong)] bg-[var(--iw-surface)] text-[var(--iw-text)] hover:bg-[var(--iw-primary-soft)] hover:text-[var(--iw-primary-deep)] inline-flex items-center justify-center transition-colors cursor-pointer"
      >
        <Eye className="w-4 h-4" aria-hidden="true" />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={title}
          data-testid={testId}
          onClick={(e) => e.stopPropagation()}
          className="absolute right-0 top-full mt-1.5 w-72 max-w-[calc(100vw-1.5rem)] max-h-[70vh] overflow-y-auto rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)] shadow-xl z-40 p-3.5 space-y-2.5 text-left iw-slide-up"
        >
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--iw-border)]">
            <span className="text-[13px] font-bold text-[var(--iw-text)] truncate">{title}</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="p-1 rounded text-[var(--iw-text-muted)] hover:text-[var(--iw-text)] cursor-pointer"
              aria-label="ปิดหน้าต่างตัวอย่าง"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="space-y-1.5 text-[12px]">
            {items.map((it, idx) => (
              <div key={idx} className="flex items-start justify-between gap-2">
                <span className="text-[var(--iw-text-secondary)] shrink-0">{it.label}</span>
                <span className="font-semibold text-[var(--iw-text)] text-right break-words">
                  {it.value}
                </span>
              </div>
            ))}
          </div>
          {onOpenFullDetail && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenFullDetail();
              }}
              className="ent-btn-soft w-full justify-center h-8 text-[12px]"
            >
              <span>{openFullDetailLabel}</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* UX-18: AttendanceAnalyticsHeatmap — แผนที่ความเข้มสถิติการลงเวลาจากข้อมูลจริง */
/* -------------------------------------------------------------------------- */
export interface AnalyticsHeatmapCell {
  key: string;
  label: string;
  count: number;
  total: number;
  rate: number;
  tone?: 'success' | 'warning' | 'danger' | 'brand';
  tooltip?: string;
  onClick?: () => void;
}

export interface AnalyticsHeatmapRow {
  id: string;
  label: string;
  subtitle?: string;
  cells: AnalyticsHeatmapCell[];
}

export function AttendanceAnalyticsHeatmap({
  title,
  subtitle,
  columns,
  rows,
  emptyText = 'ยังไม่มีข้อมูลเพียงพอสำหรับสร้างแผนที่ความเข้ม',
  testId = 'attendance-analytics-heatmap',
}: {
  title: string;
  subtitle?: string;
  columns: Array<{ key: string; label: string }>;
  rows: AnalyticsHeatmapRow[];
  emptyText?: string;
  testId?: string;
}) {
  function getIntensityStyle(cell: AnalyticsHeatmapCell): string {
    const tone = cell.tone || 'brand';
    const r = Math.max(0, Math.min(100, cell.rate));
    if (cell.count <= 0) {
      return 'bg-[var(--iw-surface-subtle)] text-[var(--iw-text-muted)] border-[var(--iw-border)]';
    }
    if (tone === 'danger') {
      if (r >= 25) return 'bg-red-600 text-white border-red-700';
      if (r >= 10) return 'bg-red-200 text-red-900 border-red-300 dark:bg-red-900/55 dark:text-red-100 dark:border-red-700';
      return 'bg-red-50 text-red-800 border-red-200 dark:bg-red-950/45 dark:text-red-200 dark:border-red-800/60';
    }
    if (tone === 'warning') {
      if (r >= 25) return 'bg-amber-600 text-white border-amber-700';
      if (r >= 10) return 'bg-amber-200 text-amber-950 border-amber-300 dark:bg-amber-900/55 dark:text-amber-100 dark:border-amber-700';
      return 'bg-amber-50 text-amber-900 border-amber-200 dark:bg-amber-950/45 dark:text-amber-200 dark:border-amber-800/60';
    }
    if (tone === 'success') {
      if (r >= 85) return 'bg-emerald-600 text-white border-emerald-700';
      if (r >= 60) return 'bg-emerald-200 text-emerald-950 border-emerald-300 dark:bg-emerald-900/55 dark:text-emerald-100 dark:border-emerald-700';
      return 'bg-emerald-50 text-emerald-900 border-emerald-200 dark:bg-emerald-950/45 dark:text-emerald-200 dark:border-emerald-800/60';
    }
    if (r >= 50) return 'bg-[#6D28D9] text-white border-[#5B21B6]';
    if (r >= 20) return 'bg-[#DDD6FE] text-[#4C1D95] border-[#C4B5FD] dark:bg-violet-900/55 dark:text-violet-100 dark:border-violet-700';
    return 'bg-[#F5F3FF] text-[#4C1D95] border-[#DDD6FE] dark:bg-violet-950/45 dark:text-violet-200 dark:border-violet-800/60';
  }

  return (
    <section
      data-testid={testId}
      className="his-surface overflow-hidden"
      aria-label={title}
    >
      <div className="px-5 py-4 border-b border-[var(--iw-border)] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-[16px] font-bold text-[var(--iw-text)]">{title}</h3>
          {subtitle && (
            <p className="text-[12.5px] text-[var(--iw-text-secondary)] mt-0.5">{subtitle}</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--iw-text-secondary)]">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-xs bg-emerald-600 inline-block" /> ปกติสูง
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-xs bg-amber-500 inline-block" /> มาสาย
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-xs bg-red-600 inline-block" /> ขาดสแกน
          </span>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="p-8 text-center text-[13.5px] text-[var(--iw-text-secondary)]">{emptyText}</div>
      ) : (
        <div className="overflow-x-auto p-4">
          <table className="w-full border-separate border-spacing-1.5 text-[12.5px]">
            <thead>
              <tr>
                <th className="text-left px-2 py-1.5 font-semibold text-[var(--iw-text-secondary)] min-w-[180px]">
                  กลุ่มงาน / หน่วยงาน
                </th>
                {columns.map((col) => (
                  <th
                    key={col.key}
                    className="text-center px-2 py-1.5 font-semibold text-[var(--iw-text-secondary)] min-w-[110px]"
                  >
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="px-2 py-1.5 font-semibold text-[var(--iw-text)]">
                    <div className="truncate max-w-[240px]" title={row.label}>
                      {row.label}
                    </div>
                    {row.subtitle && (
                      <div className="text-[11px] font-mono text-[var(--iw-text-muted)] tabular-nums">
                        {row.subtitle}
                      </div>
                    )}
                  </td>
                  {row.cells.map((cell) => {
                    const cls = `w-full px-2.5 py-2 rounded-lg border text-center transition-transform ${getIntensityStyle(
                      cell
                    )} ${cell.onClick ? 'cursor-pointer hover:scale-[1.02]' : ''}`;
                    const content = (
                      <div className="font-mono tabular-nums leading-tight">
                        <div className="font-bold text-[13px]">{cell.count.toLocaleString('th-TH')}</div>
                        <div className="text-[10.5px] opacity-90">{cell.rate.toFixed(1)}%</div>
                      </div>
                    );
                    return (
                      <td key={cell.key}>
                        {cell.onClick ? (
                          <button
                            type="button"
                            onClick={cell.onClick}
                            title={cell.tooltip || `${row.label} · ${cell.label}: ${cell.count} (${cell.rate.toFixed(1)}%)`}
                            className={cls}
                          >
                            {content}
                          </button>
                        ) : (
                          <div
                            title={cell.tooltip || `${row.label} · ${cell.label}: ${cell.count} (${cell.rate.toFixed(1)}%)`}
                            className={cls}
                          >
                            {content}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/**
 * ============================================================================
 * ปุ่มปรับขนาดตัวอักษรทั้งระบบ (Global Font Size Control — A− / A / A+)
 * ============================================================================
 * ใช้ State กลางจาก ThemeContext (Single Shared State) ร่วมกันระหว่าง Header,
 * เมนูโปรไฟล์ผู้ใช้งาน และเมนูมือถือ
 * - A− ลดขนาดตัวอักษร (ปิดใช้งานเมื่ออยู่ที่ระดับมาตรฐาน)
 * - A  คืนค่าขนาดมาตรฐาน
 * - A+ เพิ่มขนาดตัวอักษร (ปิดใช้งานเมื่ออยู่ที่ระดับสูงสุด)
 */
export function FontSizeControl({
  variant = 'header',
  showLevelSelector: _showLevelSelector = false,
  className = '',
}: {
  variant?: 'header' | 'surface';
  showLevelSelector?: boolean;
  className?: string;
}) {
  const {
    fontOffset,
    increaseFontOffset,
    decreaseFontOffset,
    resetFontOffset,
    canIncreaseFont,
    canDecreaseFont,
  } = useTheme();

  const currentMeta = FONT_SIZE_META[fontOffset];
  const isHeader = variant === 'header';

  const groupClass = isHeader
    ? 'inline-flex items-center rounded-lg border border-white/25 bg-white/10 p-0.5 gap-0.5 shrink-0'
    : 'inline-flex items-center rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface-subtle)] p-0.5 gap-0.5 shrink-0';

  const btnBase = isHeader
    ? 'inline-flex items-center justify-center rounded-md px-2 min-h-[28px] min-w-[28px] text-[12px] font-bold transition-colors focus:outline-none focus:ring-2 focus:ring-white/60 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap'
    : 'inline-flex items-center justify-center rounded-md px-2.5 min-h-[30px] min-w-[32px] text-[12px] font-bold transition-colors focus:outline-none focus:ring-2 focus:ring-[var(--iw-primary)]/40 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap';

  const btnIdle = isHeader
    ? 'text-white/95 hover:bg-white/20'
    : 'text-[var(--iw-text)] hover:bg-[var(--iw-surface)] hover:text-[var(--iw-primary-deep)]';

  const btnActiveReset = isHeader
    ? fontOffset === 0
      ? 'bg-white/25 text-white'
      : 'text-white/95 hover:bg-white/20'
    : fontOffset === 0
      ? 'bg-[var(--iw-primary)] text-white'
      : 'text-[var(--iw-text)] hover:bg-[var(--iw-surface)]';

  return (
    <div
      className={`inline-flex items-center ${className}`}
      data-testid={isHeader ? 'header-font-size-control' : 'profile-font-size-control'}
    >
      <div
        role="group"
        aria-label={`ปรับขนาดตัวอักษรทั้งระบบ (ปัจจุบัน: ${currentMeta.shortLabelThai})`}
        className={groupClass}
      >
        <button
          type="button"
          onClick={decreaseFontOffset}
          disabled={!canDecreaseFont}
          title={canDecreaseFont ? 'ลดขนาดตัวอักษร' : 'อยู่ที่ขนาดตัวอักษรมาตรฐานแล้ว'}
          aria-label="ลดขนาดตัวอักษร"
          data-testid={isHeader ? 'font-size-decrease-btn' : 'profile-font-size-decrease-btn'}
          className={`${btnBase} ${btnIdle}`}
        >
          A−
        </button>
        <button
          type="button"
          onClick={resetFontOffset}
          title={`คืนค่าขนาดตัวอักษรมาตรฐาน (ปัจจุบัน: ${currentMeta.shortLabelThai})`}
          aria-label={`คืนค่าขนาดตัวอักษรมาตรฐาน (ปัจจุบัน: ${currentMeta.shortLabelThai})`}
          aria-pressed={fontOffset === 0}
          data-testid={isHeader ? 'font-size-reset-btn' : 'profile-font-size-reset-btn'}
          className={`${btnBase} ${btnActiveReset}`}
        >
          A
        </button>
        <button
          type="button"
          onClick={increaseFontOffset}
          disabled={!canIncreaseFont}
          title={canIncreaseFont ? 'เพิ่มขนาดตัวอักษร' : 'อยู่ที่ขนาดตัวอักษรใหญ่สูงสุดแล้ว'}
          aria-label="เพิ่มขนาดตัวอักษร"
          data-testid={isHeader ? 'font-size-increase-btn' : 'profile-font-size-increase-btn'}
          className={`${btnBase} ${btnIdle}`}
        >
          A+
        </button>
      </div>
    </div>
  );
}



