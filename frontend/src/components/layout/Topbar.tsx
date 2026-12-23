/**
 * ============================================================================
 * Adaptive Two-Row Sticky Top Navigation Header — Master Hotfix #11.3.1
 * ไฟล์: frontend/src/components/layout/Topbar.tsx
 * ============================================================================
 * โครงสร้าง Top Navigation + Dropdown + Full Width Content แบบ Adaptive:
 * - วัดพื้นที่ความกว้างจริงของ Header (ResizeObserver) ร่วมกับขนาดตัวอักษร (fontOffset)
 *   เพื่อปรับระดับการแสดงผลอัตโนมัติ (Full -> Compact Icon-Only -> Overflow Menu)
 * - Row 1 (56px): แบรนด์ SAM_ATT V2 · โรงพยาบาล, ค้นหาด่วน (Ctrl+K), โหมด (DEMO/PRODUCTION),
 *                 ทางลัดสุขภาพระบบ (ADMIN), ระบบอัตโนมัติ (HR/ADMIN), ช่วยเหลือ, ศูนย์แจ้งเตือน,
 *                 ลดแอนิเมชัน, ขนาดตัวอักษร A− | A | A+, สลับธีม Light/Dark,Overflow Tools, บัญชีผู้ใช้
 * - Row 2 (44px, lg+): เมนูหลัก 7 กลุ่มตามสิทธิ์ + Breadcrumb ตำแหน่งปัจจุบันชุดเดียว (ไม่ซ้ำซ้อน)
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Cpu,
  HeartHandshake,
  HelpCircle,
  LogOut,
  Menu,
  Moon,
  MoreHorizontal,
  Search,
  Sparkles,
  Sun,
  User as UserIcon,
} from 'lucide-react';
import { type AuthUser } from '../../services/api.ts';
import { RoleLabel } from '../StatusText.tsx';
import {
  DensityControl,
  FontSizeControl,
  type NavViewFilter,
} from '../common/SharedComponents.tsx';
import { useTheme } from '../common/ThemeContext.tsx';
import { NotificationCenterPopover } from './NotificationCenterPopover.tsx';
import {
  getVisibleTopNavGroups,
  resolveActiveTopNavGroupId,
  type NavViewKey,
  type SidebarUpdateBadge,
  type TopNavItem,
} from './Sidebar.tsx';

export interface TopbarProps {
  user: AuthUser;
  hospitalName?: string;
  activeView: NavViewKey;
  activeFilterTab?: string;
  breadcrumb: { groupTitle: string; itemLabel: string; subLabel?: string };
  dataMode: 'REAL' | 'DEMO';
  systemHealthState: 'OK' | 'DEGRADED' | 'UNKNOWN';
  theme: 'light' | 'dark';
  motionReduced: boolean;
  onToggleTheme: () => void;
  onToggleMotionReduced: () => void;
  onOpenMobileMenu: () => void;
  onOpenGlobalSearch: () => void;
  onOpenSystemHelp?: () => void;
  onSelectView: (view: NavViewKey, filter?: NavViewFilter) => void;
  onRequestLogout: () => void;
  updateBadge?: SidebarUpdateBadge | null;
  notificationCounts?: Partial<Record<NavViewKey, number>>;
}

export type HeaderAdaptTier = 'full' | 'compact' | 'tight';

export function resolveHeaderAdaptTier(
  measuredWidth: number,
  fontOffset: number
): HeaderAdaptTier {
  const effectiveWidth = measuredWidth - fontOffset * 28;
  if (effectiveWidth >= 1260) return 'full';
  if (effectiveWidth >= 860) return 'compact';
  return 'tight';
}

export function Topbar({
  user,
  hospitalName = 'โรงพยาบาลสามชุก',
  activeView,
  activeFilterTab,
  breadcrumb,
  dataMode,
  systemHealthState,
  theme,
  motionReduced,
  onToggleTheme,
  onToggleMotionReduced,
  onOpenMobileMenu,
  onOpenGlobalSearch,
  onOpenSystemHelp,
  onSelectView,
  onRequestLogout,
  updateBadge,
  notificationCounts,
}: TopbarProps) {
  const { fontOffset } = useTheme();
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [overflowMenuOpen, setOverflowMenuOpen] = useState(false);
  const [openDropdownGroupId, setOpenDropdownGroupId] = useState<string | null>(null);
  const [row1Width, setRow1Width] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280
  );

  const row1Ref = useRef<HTMLDivElement>(null);
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const overflowMenuRef = useRef<HTMLDivElement>(null);
  const navBarRef = useRef<HTMLDivElement>(null);
  const dropdownItemRefs = useRef<HTMLButtonElement[]>([]);

  const canSubmitDepartmentShift = Boolean(
    user.canSubmitDepartmentShift && user.departmentSubmitEligibility?.allowed
  );
  const visibleGroups = useMemo(
    () => getVisibleTopNavGroups(user.role, { canSubmitDepartmentShift }),
    [user.role, canSubmitDepartmentShift]
  );
  const activeGroupId = useMemo(
    () => resolveActiveTopNavGroupId(activeView, activeFilterTab, user.role),
    [activeView, activeFilterTab, user.role]
  );

  // Measure actual header container width dynamically via ResizeObserver
  useEffect(() => {
    const el = row1Ref.current;
    if (!el) return;
    const syncWidth = () => {
      const next = Math.round(el.getBoundingClientRect().width);
      if (next > 0) setRow1Width(next);
    };
    syncWidth();
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const w = Math.round(entry.contentRect.width);
          if (w > 0) setRow1Width(w);
        }
      });
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', syncWidth);
    return () => window.removeEventListener('resize', syncWidth);
  }, []);

  const headerTier = useMemo(
    () => resolveHeaderAdaptTier(row1Width, fontOffset),
    [row1Width, fontOffset]
  );
  const isFullHeader = headerTier === 'full';
  const isTightHeader = headerTier === 'tight';
  const showDesktopBreadcrumb = row1Width - fontOffset * 28 >= 1180;

  // Close profile menu on outside click / Escape
  useEffect(() => {
    if (!profileMenuOpen) return;
    function handleOutside(e: MouseEvent) {
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setProfileMenuOpen(false);
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [profileMenuOpen]);

  // Close overflow menu on outside click / Escape
  useEffect(() => {
    if (!overflowMenuOpen) return;
    function handleOutside(e: MouseEvent) {
      if (overflowMenuRef.current && !overflowMenuRef.current.contains(e.target as Node)) {
        setOverflowMenuOpen(false);
      }
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setOverflowMenuOpen(false);
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [overflowMenuOpen]);

  // Close Top Nav dropdown on outside click / Escape / view change
  useEffect(() => {
    if (!openDropdownGroupId) return;
    function handleOutside(e: MouseEvent) {
      if (navBarRef.current && !navBarRef.current.contains(e.target as Node)) {
        setOpenDropdownGroupId(null);
      }
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpenDropdownGroupId(null);
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [openDropdownGroupId]);

  useEffect(() => {
    setOpenDropdownGroupId(null);
    setOverflowMenuOpen(false);
  }, [activeView, activeFilterTab]);

  function isItemActive(item: TopNavItem): boolean {
    if (item.key === activeView) {
      if (!item.filterTab) return true;
      if (item.filterTab === activeFilterTab) return true;
      if (item.filterTab === 'topology' && !activeFilterTab) return true;
      return false;
    }
    return Boolean(item.matchViews?.includes(activeView));
  }

  function handleNavigateItem(item: TopNavItem) {
    setOpenDropdownGroupId(null);
    onSelectView(item.key, item.filterTab ? { tab: item.filterTab } : undefined);
  }

  function handleDropdownMenuKeyDown(e: React.KeyboardEvent, idx: number, total: number) {
    if (total <= 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      dropdownItemRefs.current[(idx + 1) % total]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      dropdownItemRefs.current[(idx - 1 + total) % total]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      dropdownItemRefs.current[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      dropdownItemRefs.current[total - 1]?.focus();
    }
  }

  const healthLabel =
    systemHealthState === 'OK'
      ? 'ระบบปกติ'
      : systemHealthState === 'DEGRADED'
        ? 'ระบบขัดข้อง'
        : 'ตรวจสถานะ';

  return (
    <header
      data-testid="iw-topbar"
      data-header-tier={headerTier}
      className="bg-[var(--iw-surface)] border-b border-[var(--iw-border)] sticky top-0 z-30 shrink-0 shadow-[var(--iw-shadow-xs)]"
    >
      {/* ====================================================================
          HEADER ROW 1: Adaptive Enterprise Brand Bar + Utilities
         ==================================================================== */}
      <div
        ref={row1Ref}
        className="iw-purple-gradient-header text-white px-3 sm:px-5 min-h-[56px] py-1.5 flex flex-nowrap items-center justify-between gap-2"
      >
        {/* Left: Mobile Trigger + Brand Identity */}
        <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            data-testid="topbar-mobile-menu-btn"
            className="lg:hidden p-2 -ml-1 text-white hover:bg-white/15 rounded-lg shrink-0 cursor-pointer"
            aria-label="เปิดเมนูนำทาง"
            title="เปิดเมนูนำทาง"
          >
            <Menu className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={() => onSelectView('dashboard')}
            className="flex items-center gap-2.5 min-w-0 text-left group cursor-pointer"
            title={`Sam_Att V2 — ระบบบริหารเวลาปฏิบัติงาน ${hospitalName}`}
          >
            <div className="w-8 h-8 rounded-lg bg-white/16 border border-white/25 text-white flex items-center justify-center group-hover:bg-white/24 transition-colors shrink-0">
              <HeartHandshake className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0 leading-tight">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-[14.5px] font-bold tracking-tight text-white whitespace-nowrap shrink-0">
                  SAM_ATT V2
                </span>
                {!isTightHeader && (
                  <span className="hidden sm:inline text-[12px] font-medium text-white/85 truncate">
                    · {hospitalName}
                  </span>
                )}
              </div>
              {isTightHeader && (
                <div className="text-[10.5px] font-medium text-white/80 truncate max-w-[140px] sm:max-w-[200px]">
                  {hospitalName}
                </div>
              )}
            </div>
          </button>
        </div>

        {/* Right: Adaptive Utility Controls (Labels collapse to Icon-Only or Overflow Menu) */}
        <div className="flex items-center gap-1.5 shrink-0">
          {/* Global Search (Ctrl+K) */}
          <button
            type="button"
            onClick={onOpenGlobalSearch}
            data-testid="topbar-global-search-btn"
            className={`h-9 rounded-lg border border-white/25 bg-white/12 text-white hover:bg-white/22 inline-flex items-center justify-center gap-2 text-[12.5px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              isFullHeader ? 'px-3' : 'w-9 px-0'
            }`}
            title="ค้นหาเมนูและข้อมูล (Ctrl+K)"
            aria-label="ค้นหาเมนูและข้อมูล (Ctrl+K)"
          >
            <Search className="w-4 h-4 shrink-0" />
            {isFullHeader && (
              <>
                <span className="text-white/95">ค้นหาเมนู</span>
                <kbd className="px-1.5 py-0.5 text-[10.5px] font-mono rounded bg-white/18 border border-white/25 text-white">
                  Ctrl+K
                </kbd>
              </>
            )}
          </button>

          {/* Environment Indicator (Always visible across all tiers) */}
          <span
            data-testid="topbar-env-badge"
            className={`inline-flex items-center gap-1.5 h-8 px-2 sm:px-2.5 rounded-md border text-[11px] font-bold tracking-wide uppercase whitespace-nowrap shrink-0 ${
              dataMode === 'DEMO'
                ? 'bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)] border-white/40'
                : 'bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)] border-white/40'
            }`}
            title={
              dataMode === 'DEMO'
                ? 'กำลังทำงานในโหมดข้อมูลตัวอย่าง (DEMO)'
                : 'กำลังทำงานบนฐานข้อมูลจริง (PRODUCTION)'
            }
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                dataMode === 'DEMO' ? 'bg-[var(--iw-warning)]' : 'bg-[var(--iw-success)]'
              }`}
              aria-hidden="true"
            />
            <span>{dataMode === 'DEMO' ? 'DEMO' : 'PRODUCTION'}</span>
          </span>

          {/* Desktop/Tablet Primary Utilities (Collapse cleanly into Overflow Menu in 'tight' tier) */}
          {!isTightHeader && (
            <>
              {/* System Health Quick Access (ADMIN ONLY) */}
              {user.role === 'ADMIN' && (
                <button
                  type="button"
                  onClick={() => onSelectView('systemHealth', { tab: 'topology' })}
                  data-testid="topbar-health-btn"
                  className={`h-9 rounded-lg border text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isFullHeader ? 'px-2.5' : 'w-9 px-0'
                  } ${
                    systemHealthState === 'OK'
                      ? 'bg-emerald-500/20 text-emerald-50 border-emerald-300/35 hover:bg-emerald-500/30'
                      : systemHealthState === 'DEGRADED'
                        ? 'bg-red-500/25 text-red-50 border-red-300/45 hover:bg-red-500/35'
                        : 'bg-white/12 text-white border-white/25 hover:bg-white/22'
                  }`}
                  title={`สุขภาพระบบ: ${healthLabel}`}
                  aria-label={`สุขภาพระบบ: ${healthLabel}`}
                >
                  <Activity className="w-4 h-4 shrink-0" />
                  {isFullHeader && <span>{healthLabel}</span>}
                </button>
              )}

              {/* Automation Quick Access (ADMIN ONLY) */}
              {user.role === 'ADMIN' && (
                <button
                  type="button"
                  onClick={() => onSelectView('automation')}
                  data-testid="topbar-automation-btn"
                  className={`h-9 rounded-lg border text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isFullHeader ? 'px-2.5' : 'w-9 px-0'
                  } ${
                    activeView === 'automation'
                      ? 'bg-white text-[var(--iw-primary-deep)] border-white'
                      : 'bg-white/12 text-white border-white/25 hover:bg-white/22'
                  }`}
                  title="ศูนย์ควบคุมระบบอัตโนมัติ"
                  aria-label="ศูนย์ควบคุมระบบอัตโนมัติ"
                >
                  <Cpu className="w-4 h-4 shrink-0" />
                  {isFullHeader && <span>ระบบอัตโนมัติ</span>}
                </button>
              )}

              {/* Global Help Icon (?) */}
              <button
                type="button"
                onClick={() => {
                  if (onOpenSystemHelp) {
                    onOpenSystemHelp();
                  } else {
                    onSelectView('userManual');
                  }
                }}
                data-testid="topbar-help-btn"
                className={`h-9 rounded-lg border border-white/25 bg-white/12 text-white hover:bg-white/22 inline-flex items-center justify-center gap-1.5 text-[12.5px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isFullHeader ? 'px-2.5' : 'w-9 px-0'
                }`}
                aria-label="คู่มือและความช่วยเหลือระบบ"
                title="คู่มือและความช่วยเหลือระบบ"
              >
                <HelpCircle className="w-4 h-4 text-white shrink-0" />
                {isFullHeader && <span>ช่วยเหลือ</span>}
              </button>
            </>
          )}

          {/* Notification Center (Always visible with badge count) */}
          <NotificationCenterPopover onNavigate={onSelectView} headerTone="gradient" />

          {/* Secondary Utilities: Inline on full/compact; cleanly grouped in Overflow Menu on tight */}
          {!isTightHeader && (
            <>
              <button
                type="button"
                onClick={onToggleMotionReduced}
                data-testid="topbar-motion-toggle"
                aria-pressed={motionReduced}
                className={`h-9 w-9 rounded-lg border inline-flex items-center justify-center transition-colors shrink-0 cursor-pointer ${
                  motionReduced
                    ? 'border-white bg-white text-[var(--iw-primary-deep)]'
                    : 'border-white/25 bg-white/12 text-white hover:bg-white/22'
                }`}
                aria-label={motionReduced ? 'เปิดแอนิเมชันปกติ' : 'ลดการเคลื่อนไหว'}
                title={motionReduced ? 'เปิดแอนิเมชันปกติ' : 'ลดการเคลื่อนไหวบนหน้าจอ'}
              >
                <Sparkles className="w-4 h-4" />
              </button>

              <FontSizeControl variant="header" />

              <button
                type="button"
                onClick={onToggleTheme}
                data-testid="topbar-theme-toggle"
                className="h-9 w-9 rounded-lg border border-white/25 bg-white/12 text-white hover:bg-white/22 inline-flex items-center justify-center transition-colors shrink-0 cursor-pointer"
                aria-label={theme === 'dark' ? 'เปลี่ยนเป็นโหมดสว่าง' : 'เปลี่ยนเป็นโหมดมืด'}
                title={theme === 'dark' ? 'เปลี่ยนเป็นโหมดสว่าง' : 'เปลี่ยนเป็นโหมดมืด'}
              >
                {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>
            </>
          )}

          {/* Adaptive Overflow Menu Button (Active in tight viewport / enlarged font tier) */}
          {isTightHeader && (
            <div className="relative" ref={overflowMenuRef}>
              <button
                type="button"
                onClick={() => {
                  setProfileMenuOpen(false);
                  setOpenDropdownGroupId(null);
                  setOverflowMenuOpen((o) => !o);
                }}
                data-testid="topbar-overflow-btn"
                aria-expanded={overflowMenuOpen}
                aria-label="เครื่องมือเพิ่มเติม"
                title="เครื่องมือและการแสดงผลเพิ่มเติม"
                className={`h-9 w-9 rounded-lg border inline-flex items-center justify-center transition-colors shrink-0 cursor-pointer ${
                  overflowMenuOpen
                    ? 'border-white bg-white text-[var(--iw-primary-deep)]'
                    : 'border-white/25 bg-white/12 text-white hover:bg-white/22'
                }`}
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>

              {overflowMenuOpen && (
                <div
                  role="menu"
                  aria-label="เครื่องมือเพิ่มเติม"
                  data-testid="topbar-overflow-menu"
                  className="absolute right-0 mt-2 w-72 max-w-[calc(100vw-1.5rem)] max-h-[80vh] overflow-y-auto rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)] shadow-lg z-50 p-2 space-y-1.5 iw-slide-up text-[var(--iw-text)]"
                >
                  {user.role === 'ADMIN' && (
                    <button
                      type="button"
                      onClick={() => {
                        setOverflowMenuOpen(false);
                        onSelectView('systemHealth', { tab: 'topology' });
                      }}
                      className="w-full px-3 py-2 rounded-lg text-left text-[13px] hover:bg-[var(--iw-surface-hover)] flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <Activity className="w-4 h-4 text-[var(--iw-primary)]" />
                        <span>สุขภาพระบบ</span>
                      </span>
                      <span
                        className={`text-[11.5px] font-semibold ${
                          systemHealthState === 'OK'
                            ? 'text-[var(--iw-success-fg)]'
                            : systemHealthState === 'DEGRADED'
                              ? 'text-[var(--iw-danger-fg)]'
                              : 'text-[var(--iw-text-muted)]'
                        }`}
                      >
                        {healthLabel}
                      </span>
                    </button>
                  )}

                  {user.role === 'ADMIN' && (
                    <button
                      type="button"
                      onClick={() => {
                        setOverflowMenuOpen(false);
                        onSelectView('automation');
                      }}
                      className="w-full px-3 py-2 rounded-lg text-left text-[13px] hover:bg-[var(--iw-surface-hover)] flex items-center gap-2 cursor-pointer"
                    >
                      <Cpu className="w-4 h-4 text-[var(--iw-primary)]" />
                      <span>ศูนย์ควบคุมระบบอัตโนมัติ</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setOverflowMenuOpen(false);
                      if (onOpenSystemHelp) onOpenSystemHelp();
                      else onSelectView('userManual');
                    }}
                    className="w-full px-3 py-2 rounded-lg text-left text-[13px] hover:bg-[var(--iw-surface-hover)] flex items-center gap-2 cursor-pointer"
                  >
                    <HelpCircle className="w-4 h-4 text-[var(--iw-primary)]" />
                    <span>คู่มือและความช่วยเหลือระบบ</span>
                  </button>

                  <div className="border-t border-[var(--iw-border)] my-1" />

                  <button
                    type="button"
                    onClick={() => {
                      onToggleTheme();
                      setOverflowMenuOpen(false);
                    }}
                    className="w-full px-3 py-2 rounded-lg text-left text-[13px] hover:bg-[var(--iw-surface-hover)] flex items-center gap-2 cursor-pointer"
                  >
                    {theme === 'dark' ? (
                      <Sun className="w-4 h-4 text-[var(--iw-warning)]" />
                    ) : (
                      <Moon className="w-4 h-4 text-[var(--iw-primary)]" />
                    )}
                    <span>{theme === 'dark' ? 'เปลี่ยนเป็นโหมดสว่าง' : 'เปลี่ยนเป็นโหมดมืด'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onToggleMotionReduced();
                      setOverflowMenuOpen(false);
                    }}
                    className="w-full px-3 py-2 rounded-lg text-left text-[13px] hover:bg-[var(--iw-surface-hover)] flex items-center gap-2 cursor-pointer"
                  >
                    <Sparkles className="w-4 h-4 text-[var(--iw-primary)]" />
                    <span>{motionReduced ? 'เปิดแอนิเมชันปกติ' : 'ลดการเคลื่อนไหว'}</span>
                  </button>

                  <div className="px-3 py-2 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-[var(--iw-text-secondary)]">
                      ขนาดตัวอักษร
                    </span>
                    <FontSizeControl variant="surface" />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* User Profile & Role Dropdown */}
          <div className="relative" ref={profileMenuRef}>
            <button
              type="button"
              onClick={() => {
                setOpenDropdownGroupId(null);
                setOverflowMenuOpen(false);
                setProfileMenuOpen((o) => !o);
              }}
              data-testid="topbar-profile-btn"
              className="h-9 px-2 rounded-lg border border-white/25 bg-white/12 hover:bg-white/22 text-white inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              aria-expanded={profileMenuOpen}
              aria-label={`บัญชีผู้ใช้: ${user.displayName}`}
              title={`${user.displayName} (${user.username})`}
            >
              <div className="w-6 h-6 rounded-md bg-white/20 text-white flex items-center justify-center shrink-0">
                <UserIcon className="w-3.5 h-3.5" />
              </div>
              {!isTightHeader && (
                <div className="hidden md:flex items-center gap-1.5 text-[12.5px] whitespace-nowrap">
                  <span className="font-semibold text-white max-w-[120px] truncate">
                    {user.displayName}
                  </span>
                  {isFullHeader && (
                    <span className="text-[11px] font-semibold px-1.5 py-0.25 rounded bg-white/18 text-white">
                      {user.role === 'ADMIN'
                        ? 'ผู้ดูแลระบบ'
                        : user.role === 'RESPONSIBLE_STAFF'
                          ? 'งานบุคคล'
                          : 'บุคลากร'}
                    </span>
                  )}
                </div>
              )}
              <ChevronDown className="w-3.5 h-3.5 text-white/80 shrink-0" />
            </button>

            {profileMenuOpen && (
              <div className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-1.5rem)] max-h-[80vh] overflow-y-auto rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)] shadow-lg z-50 iw-slide-up">
                <div className="px-4 py-3 border-b border-[var(--iw-border)] bg-[var(--iw-surface-subtle)]">
                  <div className="text-[13.5px] font-bold text-[var(--iw-text)] truncate">
                    {user.displayName}
                  </div>
                  <div className="text-[12px] text-[var(--iw-text-secondary)] mt-0.5 flex items-center justify-between gap-2">
                    <span className="font-mono">{user.username}</span>
                    <RoleLabel role={user.role} />
                  </div>
                  {user.approvedPersonId && (
                    <div className="text-[11.5px] text-[var(--iw-text-muted)] mt-1 font-mono">
                      รหัสบุคลากร: {user.approvedPersonId}
                    </div>
                  )}
                </div>
                <div className="p-1.5 space-y-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      onToggleTheme();
                      setProfileMenuOpen(false);
                    }}
                    className="w-full px-3 py-2 rounded-lg text-left text-[13px] text-[var(--iw-text)] hover:bg-[var(--iw-surface-hover)] flex items-center gap-2.5 cursor-pointer"
                  >
                    {theme === 'dark' ? (
                      <Sun className="w-4 h-4 text-[var(--iw-warning)]" />
                    ) : (
                      <Moon className="w-4 h-4 text-[var(--iw-primary)]" />
                    )}
                    <span>
                      {theme === 'dark' ? 'เปลี่ยนเป็นโหมดสว่าง' : 'เปลี่ยนเป็นโหมดมืด'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onToggleMotionReduced();
                      setProfileMenuOpen(false);
                    }}
                    className="w-full px-3 py-2 rounded-lg text-left text-[13px] text-[var(--iw-text)] hover:bg-[var(--iw-surface-hover)] flex items-center gap-2.5 cursor-pointer"
                  >
                    <Sparkles className="w-4 h-4 text-[var(--iw-primary)]" />
                    <span>
                      {motionReduced ? 'เปิดใช้แอนิเมชันปกติ' : 'ลดการเคลื่อนไหว'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      if (onOpenSystemHelp) onOpenSystemHelp();
                      else onSelectView('userManual');
                    }}
                    className="w-full px-3 py-2 rounded-lg text-left text-[13px] text-[var(--iw-text)] hover:bg-[var(--iw-surface-hover)] flex items-center gap-2.5 cursor-pointer"
                  >
                    <HelpCircle className="w-4 h-4 text-[var(--iw-primary)]" />
                    <span>คู่มือและความช่วยเหลือระบบ</span>
                  </button>
                  <div className="px-3 py-2 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] my-1 flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-semibold text-[var(--iw-text-secondary)]">
                      ขนาดตัวอักษร
                    </span>
                    <FontSizeControl variant="surface" showLevelSelector />
                  </div>
                  <div className="px-3 py-2 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] my-1">
                    <div className="text-[11.5px] font-semibold text-[var(--iw-text-secondary)] mb-1.5">
                      ความหนาแน่นของตาราง
                    </div>
                    <DensityControl compact />
                  </div>
                  <div className="my-1 border-t border-[var(--iw-border)]" />
                  <button
                    type="button"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      onRequestLogout();
                    }}
                    className="w-full px-3 py-2 rounded-lg text-left text-[13px] font-semibold text-[var(--iw-danger-fg)] hover:bg-[var(--iw-danger-soft)] flex items-center gap-2.5 cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>ออกจากระบบ</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ====================================================================
          HEADER ROW 2: 7-Group Top Navigation Bar + Single Breadcrumb (lg+)
         ==================================================================== */}
      <nav
        ref={navBarRef}
        aria-label="เมนูนำทางหลักระดับบน"
        data-testid="top-nav-row"
        className="hidden lg:flex flex-nowrap items-center justify-between gap-2 px-3 sm:px-5 min-h-[44px] py-1 border-t border-[var(--iw-border)] bg-[var(--iw-surface)]"
      >
        <div className="flex flex-wrap items-center gap-1 min-w-0">
          {visibleGroups.map((group) => {
            const GroupIcon = group.icon;
            const isGroupActive = activeGroupId === group.id;
            const isMulti = group.items.length > 1;
            const isOpen = isMulti && openDropdownGroupId === group.id;
            const groupAlertCount = group.items.reduce(
              (sum, item) =>
                sum +
                (notificationCounts?.[item.key] ?? 0) +
                (item.id === 'nav-system-workspace' ? (notificationCounts?.automation ?? 0) : 0),
              0
            );
            const hasAdminUpdate =
              user.role === 'ADMIN' &&
              group.items.some(
                (item) => item.key === 'deployment' || item.matchViews?.includes('deployment')
              ) &&
              Boolean(updateBadge?.hasUpdate);

            return (
              <div key={group.id} className="relative shrink-0">
                <button
                  type="button"
                  data-testid={`top-nav-group-${group.id}`}
                  aria-haspopup={isMulti ? 'menu' : undefined}
                  aria-expanded={isMulti ? isOpen : undefined}
                  aria-current={!isMulti && isGroupActive ? 'page' : undefined}
                  onClick={() => {
                    if (!isMulti) {
                      handleNavigateItem(group.items[0]);
                    } else {
                      setProfileMenuOpen(false);
                      setOverflowMenuOpen(false);
                      setOpenDropdownGroupId((prev) => (prev === group.id ? null : group.id));
                    }
                  }}
                  title={
                    isMulti
                      ? `${group.title} (${group.items.length} เมนู)`
                      : `${group.title} — ${group.items[0].subLabel}`
                  }
                  className={`relative min-h-[34px] py-1 rounded-lg inline-flex items-center gap-1.5 font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    fontOffset >= 8 ? 'px-2 text-[12.5px]' : 'px-2.5 xl:px-3 text-[13px]'
                  } ${
                    isGroupActive || isOpen
                      ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
                      : 'text-[var(--iw-text)] hover:bg-[var(--iw-surface-hover)] hover:text-[var(--iw-primary-deep)]'
                  }`}
                >
                  <GroupIcon
                    className={`w-4 h-4 shrink-0 ${
                      isGroupActive || isOpen
                        ? 'text-[var(--iw-primary)]'
                        : 'text-[var(--iw-text-secondary)]'
                    }`}
                  />
                  <span>{group.title}</span>
                  {groupAlertCount > 0 && (
                    <span className="px-1.5 py-0.25 rounded text-[10.5px] font-mono font-bold bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)] tabular-nums">
                      {groupAlertCount > 99 ? '99+' : groupAlertCount}
                    </span>
                  )}
                  {hasAdminUpdate && (
                    <span className="px-1.5 py-0.25 rounded text-[10px] font-bold bg-[var(--iw-primary)] text-white">
                      ใหม่
                    </span>
                  )}
                  {isMulti && (
                    <ChevronDown
                      className={`w-3.5 h-3.5 transition-transform duration-150 ${
                        isOpen ? 'rotate-180 text-[var(--iw-primary)]' : 'text-[var(--iw-text-muted)]'
                      }`}
                    />
                  )}
                  {isGroupActive && (
                    <span
                      aria-hidden="true"
                      className="absolute left-2.5 right-2.5 -bottom-[2px] h-[2px] rounded-full bg-[var(--iw-primary)]"
                    />
                  )}
                </button>

                {/* 1-Level Dropdown Menu */}
                {isMulti && isOpen && (
                  <div
                    role="menu"
                    aria-label={group.title}
                    data-testid={`top-nav-dropdown-${group.id}`}
                    className={`absolute top-full mt-1.5 w-80 max-w-[calc(100vw-1.5rem)] max-h-[75vh] overflow-y-auto rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)] shadow-lg z-50 p-1.5 space-y-0.5 iw-slide-up ${
                      group.id === 'top_system' ? 'right-0' : 'left-0'
                    }`}
                  >
                    {group.items.map((item, idx) => {
                      const ItemIcon = item.icon;
                      const active = isItemActive(item);
                      const badgeNum = notificationCounts?.[item.key] ?? 0;

                      return (
                        <button
                          key={item.id}
                          ref={(el) => {
                            if (el) dropdownItemRefs.current[idx] = el;
                          }}
                          type="button"
                          role="menuitem"
                          aria-current={active ? 'page' : undefined}
                          onClick={() => handleNavigateItem(item)}
                          onKeyDown={(e) =>
                            handleDropdownMenuKeyDown(e, idx, group.items.length)
                          }
                          className={`w-full px-3 py-2.5 rounded-lg flex items-start gap-2.5 text-left transition-colors cursor-pointer ${
                            active
                              ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
                              : 'text-[var(--iw-text)] hover:bg-[var(--iw-surface-hover)]'
                          }`}
                        >
                          <div
                            className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                              active
                                ? 'bg-[var(--iw-primary)] text-white'
                                : 'bg-[var(--iw-surface-subtle)] text-[var(--iw-text-secondary)]'
                            }`}
                          >
                            <ItemIcon className="w-4 h-4" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[13px] font-semibold leading-snug truncate">
                                {item.label}
                              </span>
                              {badgeNum > 0 && (
                                <span className="px-1.5 py-0.5 rounded text-[10.5px] font-mono font-bold bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)] tabular-nums shrink-0">
                                  {badgeNum > 99 ? '99+' : badgeNum}
                                </span>
                              )}
                              {user.role === 'ADMIN' &&
                                item.key === 'deployment' &&
                                updateBadge?.hasUpdate && (
                                  <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[var(--iw-primary)] text-white shrink-0">
                                    ใหม่
                                  </span>
                                )}
                            </div>
                            <p className="text-[11.5px] text-[var(--iw-text-secondary)] leading-snug line-clamp-1 mt-0.5">
                              {item.subLabel}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Single Concise Location Breadcrumb (shown only when Row 2 has ample room) */}
        {showDesktopBreadcrumb && (
          <nav
            aria-label="ตำแหน่งหน้าจอปัจจุบัน"
            data-testid="topbar-breadcrumb"
            className="flex items-center gap-1.5 text-[12px] text-[var(--iw-text-secondary)] whitespace-nowrap shrink-0 max-w-[280px] truncate"
          >
            <span className="text-[var(--iw-text-muted)] truncate">{breadcrumb.groupTitle}</span>
            <ChevronRight className="w-3.5 h-3.5 text-[var(--iw-text-muted)] shrink-0" aria-hidden="true" />
            <span className="font-semibold text-[var(--iw-primary-deep)] truncate">
              {breadcrumb.itemLabel}
            </span>
          </nav>
        )}
      </nav>
    </header>
  );
}
