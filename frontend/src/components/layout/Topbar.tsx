/**
 * ============================================================================
 * Two-Row Sticky Top Navigation Header — Master Hotfix #11.3.1 UI/UX Addendum
 * ไฟล์: frontend/src/components/layout/Topbar.tsx
 * ============================================================================
 * โครงสร้าง Top Navigation + Dropdown + Full Width Content:
 * - Row 1 (56px): แบรนด์ SAM_ATT V2 · โรงพยาบาลสามชุก, Breadcrumb (2xl+),
 *                 ค้นหาด่วน (Ctrl+K), โหมด (DEMO/PRODUCTION), ทางลัดสุขภาพระบบ (ADMIN),
 *                 ทางลัดระบบอัตโนมัติ (HR/ADMIN), ไอคอนช่วยเหลือระบบ (?),
 *                 ศูนย์แจ้งเตือน, ลดแอนิเมชัน, สลับธีม Light/Dark, เมนูบัญชีผู้ใช้
 * - Row 2 (44px, lg+): เมนูหลัก 7 กลุ่มตามสิทธิ์ (หน้าหลัก, ลงเวลา, บุคลากร, ตารางเวร,
 *                      งาน HR, รายงาน, จัดการระบบ) พร้อม Dropdown ระดับเดียว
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
  Search,
  Sparkles,
  Sun,
  User as UserIcon,
} from 'lucide-react';
import { type AuthUser } from '../../services/api.ts';
import { RoleLabel } from '../StatusText.tsx';
import { DensityControl, type NavViewFilter } from '../common/SharedComponents.tsx';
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

export function Topbar({
  user,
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
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [openDropdownGroupId, setOpenDropdownGroupId] = useState<string | null>(null);
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const navBarRef = useRef<HTMLDivElement>(null);
  const dropdownItemRefs = useRef<HTMLButtonElement[]>([]);

  const isStaffOrAdmin = user.role === 'ADMIN' || user.role === 'RESPONSIBLE_STAFF';
  const visibleGroups = useMemo(() => getVisibleTopNavGroups(user.role), [user.role]);
  const activeGroupId = useMemo(
    () => resolveActiveTopNavGroupId(activeView, activeFilterTab),
    [activeView, activeFilterTab]
  );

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

  return (
    <header
      data-testid="iw-topbar"
      className="bg-[var(--iw-surface)] border-b border-[var(--iw-border)] sticky top-0 z-30 shrink-0 shadow-[var(--iw-shadow-xs)]"
    >
      {/* ====================================================================
          HEADER ROW 1: Purple Enterprise Gradient Brand Bar + Utilities
         ==================================================================== */}
      <div className="iw-purple-gradient-header text-white px-4 sm:px-6 h-[56px] flex items-center justify-between gap-3">
        {/* Left: Mobile Trigger + Brand Identity + Optional Desktop Breadcrumb */}
        <div className="flex items-center gap-3 min-w-0">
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
            onClick={() =>
              onSelectView(user.role === 'GENERAL_USER' ? 'myAttendance' : 'dashboard')
            }
            className="flex items-center gap-2.5 min-w-0 text-left group cursor-pointer shrink-0"
            title="Sam_Att V2 — ระบบบริหารเวลาปฏิบัติงาน โรงพยาบาลสามชุก"
          >
            <div className="w-8 h-8 rounded-lg bg-white/18 border border-white/25 text-white flex items-center justify-center group-hover:bg-white/28 transition-colors shrink-0 shadow-xs">
              <HeartHandshake className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0 leading-tight">
              <div className="flex items-center gap-1.5 whitespace-nowrap">
                <span className="text-[14.5px] font-bold tracking-tight text-white">
                  SAM_ATT V2
                </span>
                <span className="hidden sm:inline text-[12px] font-semibold text-white/80">
                  · โรงพยาบาลสามชุก
                </span>
              </div>
              <div className="sm:hidden text-[11px] font-medium text-white/80 truncate">
                โรงพยาบาลสามชุก
              </div>
            </div>
          </button>

          <nav
            aria-label="ตำแหน่งหน้าจอปัจจุบัน"
            className="hidden 2xl:flex items-center gap-1.5 pl-3 ml-1 border-l border-white/25 text-[13px] text-white/80 min-w-0 truncate"
          >
            <span className="truncate whitespace-nowrap">{breadcrumb.groupTitle}</span>
            <ChevronRight
              className="w-3.5 h-3.5 text-white/60 shrink-0"
              aria-hidden="true"
            />
            <span className="font-semibold text-white truncate whitespace-nowrap">
              {breadcrumb.itemLabel}
            </span>
          </nav>
        </div>

        {/* Right: Search + Environment Mode + Health + Automation + Help + Notifications + Motion + Theme + Profile */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Global Search (Ctrl+K) */}
          <button
            type="button"
            onClick={onOpenGlobalSearch}
            data-testid="topbar-global-search-btn"
            className="h-9 px-2.5 sm:px-3 rounded-lg border border-white/25 bg-white/12 text-white hover:bg-white/22 inline-flex items-center gap-2 text-[12.5px] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="ค้นหาเมนูและคำสั่งด่วน (Ctrl+K)"
            aria-label="ค้นหาเมนูและข้อมูล (Ctrl+K)"
          >
            <Search className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden xl:inline text-white/95">ค้นหาเมนู...</span>
            <kbd className="hidden xl:inline px-1.5 py-0.5 text-[10.5px] font-mono rounded bg-white/18 border border-white/25 text-white">
              Ctrl+K
            </kbd>
          </button>

          {/* Environment Indicator (DEMO vs PRODUCTION) */}
          <span
            data-testid="topbar-env-badge"
            className={`hidden sm:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border text-[11px] font-bold tracking-wide uppercase whitespace-nowrap shrink-0 shadow-xs ${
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
              className={`w-1.5 h-1.5 rounded-full ${
                dataMode === 'DEMO' ? 'bg-[var(--iw-warning)]' : 'bg-[var(--iw-success)]'
              }`}
              aria-hidden="true"
            />
            {dataMode === 'DEMO' ? 'DEMO' : 'PRODUCTION'}
          </span>

          {/* System Health Quick Access (ADMIN ONLY) */}
          {user.role === 'ADMIN' && (
            <button
              type="button"
              onClick={() => onSelectView('systemHealth', { tab: 'topology' })}
              data-testid="topbar-health-btn"
              className={`hidden md:inline-flex items-center gap-1.5 h-9 px-2.5 rounded-lg border text-[12px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                systemHealthState === 'OK'
                  ? 'bg-emerald-500/20 text-emerald-50 border-emerald-300/35 hover:bg-emerald-500/30'
                  : systemHealthState === 'DEGRADED'
                    ? 'bg-red-500/25 text-red-50 border-red-300/45 hover:bg-red-500/35'
                    : 'bg-white/12 text-white border-white/25 hover:bg-white/22'
              }`}
              title="เปิดศูนย์ตรวจสอบสุขภาพระบบ (ADMIN)"
            >
              <Activity className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden xl:inline">
                {systemHealthState === 'OK'
                  ? 'ระบบปกติ'
                  : systemHealthState === 'DEGRADED'
                    ? 'ระบบขัดข้อง'
                    : 'ตรวจสถานะ'}
              </span>
            </button>
          )}

          {/* Automation Quick Access (ADMIN & RESPONSIBLE_STAFF ONLY) */}
          {isStaffOrAdmin && (
            <button
              type="button"
              onClick={() => onSelectView('automation')}
              data-testid="topbar-automation-btn"
              className={`hidden md:inline-flex h-9 px-2.5 rounded-lg border text-[12px] font-semibold items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === 'automation'
                  ? 'bg-white text-[var(--iw-primary-deep)] border-white shadow-xs'
                  : 'bg-white/12 text-white border-white/25 hover:bg-white/22'
              }`}
              title="ศูนย์ควบคุมระบบอัตโนมัติ (Automation Center)"
            >
              <Cpu className="w-4 h-4 shrink-0" />
              <span className="hidden 2xl:inline">ระบบอัตโนมัติ</span>
            </button>
          )}

          {/* Global Help Icon (?) -> Opens Center Modal */}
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
            className="h-9 px-2.5 rounded-lg border border-white/25 bg-white/15 text-white hover:bg-white/25 inline-flex items-center justify-center gap-1.5 text-[12.5px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            aria-label="คู่มือและความช่วยเหลือระบบ"
            title="คู่มือการใช้งาน ผังขั้นตอน และคำถามที่พบบ่อย"
          >
            <HelpCircle className="w-4 h-4 text-white shrink-0" />
            <span className="hidden xl:inline">ช่วยเหลือ</span>
          </button>

          {/* Notification Center */}
          <NotificationCenterPopover onNavigate={onSelectView} headerTone="gradient" />

          {/* Smart Motion Reduce Toggle */}
          <button
            type="button"
            onClick={onToggleMotionReduced}
            data-testid="topbar-motion-toggle"
            aria-pressed={motionReduced}
            className={`hidden sm:inline-flex h-9 w-9 rounded-lg border items-center justify-center transition-colors shrink-0 cursor-pointer ${
              motionReduced
                ? 'border-white bg-white text-[var(--iw-primary-deep)]'
                : 'border-white/25 bg-white/12 text-white hover:bg-white/22'
            }`}
            aria-label={motionReduced ? 'เปิดแอนิเมชันปกติ' : 'ลดการเคลื่อนไหว (Reduced Motion)'}
            title={
              motionReduced
                ? 'กำลังลดการเคลื่อนไหว (คลิกเพื่อเปิดแอนิเมชันปกติ)'
                : 'ลดการเคลื่อนไหวบนหน้าจอ (Reduced Motion)'
            }
          >
            <Sparkles className="w-4 h-4" />
          </button>

          {/* Light / Dark Theme Toggle */}
          <button
            type="button"
            onClick={onToggleTheme}
            data-testid="topbar-theme-toggle"
            className="h-9 w-9 rounded-lg border border-white/25 bg-white/12 text-white hover:bg-white/22 inline-flex items-center justify-center transition-colors shrink-0 cursor-pointer"
            aria-label={theme === 'dark' ? 'เปลี่ยนเป็นโหมดสว่าง' : 'เปลี่ยนเป็นโหมดมืด'}
            title={
              theme === 'dark'
                ? 'เปลี่ยนเป็นโหมดสว่าง (Light Mode)'
                : 'เปลี่ยนเป็นโหมดมืด (Dark Mode)'
            }
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          {/* User Profile & Role Dropdown */}
          <div className="relative" ref={profileMenuRef}>
            <button
              type="button"
              onClick={() => {
                setOpenDropdownGroupId(null);
                setProfileMenuOpen((o) => !o);
              }}
              data-testid="topbar-profile-btn"
              className="h-9 pl-2 pr-2 rounded-lg border border-white/25 bg-white/12 hover:bg-white/22 text-white inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              aria-expanded={profileMenuOpen}
              aria-label="เมนูบัญชีผู้ใช้"
              title={`${user.displayName} (${user.username})`}
            >
              <div className="w-6 h-6 rounded-md bg-white/20 text-white flex items-center justify-center shrink-0">
                <UserIcon className="w-3.5 h-3.5" />
              </div>
              <div className="hidden md:flex items-center gap-1.5 text-[12.5px] whitespace-nowrap">
                <span className="font-semibold text-white max-w-[140px] truncate">
                  {user.displayName}
                </span>
                <span aria-hidden="true" className="text-white/50">
                  ·
                </span>
                <span className="text-[11px] font-semibold px-1.5 py-0.25 rounded bg-white/18 text-white">
                  {user.role === 'ADMIN'
                    ? 'ผู้ดูแลระบบ'
                    : user.role === 'RESPONSIBLE_STAFF'
                      ? 'งานบุคคล'
                      : 'บุคลากร'}
                </span>
              </div>
              <ChevronDown className="w-3.5 h-3.5 text-white/80 shrink-0" />
            </button>

            {profileMenuOpen && (
              <div className="absolute right-0 mt-2 w-72 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)] shadow-xl z-50 overflow-hidden iw-slide-up">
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
                      {theme === 'dark' ? 'สลับเป็นโหมดสว่าง (Light)' : 'สลับเป็นโหมดมืด (Dark)'}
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
                      {motionReduced
                        ? 'เปิดใช้แอนิเมชันปกติ'
                        : 'ลดการเคลื่อนไหว (Reduced Motion)'}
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
                  <div className="px-3 py-2 rounded-lg bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] my-1">
                    <div className="text-[11.5px] font-semibold text-[var(--iw-text-secondary)] mb-1.5">
                      ความหนาแน่นของตาราง (Density)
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
          HEADER ROW 2: 7-Group Top Navigation Bar + 1-Level Dropdown (lg+)
         ==================================================================== */}
      <nav
        ref={navBarRef}
        aria-label="เมนูนำทางหลักระดับบน"
        data-testid="top-nav-row"
        className="hidden lg:flex items-center justify-between gap-3 px-4 sm:px-6 h-[44px] border-t border-[var(--iw-border)] bg-[var(--iw-surface)]"
      >
        <div className="flex items-center gap-1 min-w-0">
          {visibleGroups.map((group) => {
            const GroupIcon = group.icon;
            const isGroupActive = activeGroupId === group.id;
            const isMulti = group.items.length > 1;
            const isOpen = isMulti && openDropdownGroupId === group.id;
            const groupAlertCount = group.items.reduce(
              (sum, item) => sum + (notificationCounts?.[item.key] ?? 0),
              0
            );
            const hasAdminUpdate =
              user.role === 'ADMIN' &&
              group.items.some((item) => item.key === 'deployment') &&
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
                      setOpenDropdownGroupId((prev) => (prev === group.id ? null : group.id));
                    }
                  }}
                  title={
                    isMulti
                      ? `${group.title} (${group.items.length} เมนู)`
                      : `${group.title} — ${group.items[0].subLabel}`
                  }
                  className={`relative h-9 px-3 rounded-lg inline-flex items-center gap-1.5 text-[13px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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

                {/* 1-Level Dropdown Menu (Zero nested sub-dropdowns) */}
                {isMulti && isOpen && (
                  <div
                    role="menu"
                    aria-label={group.title}
                    data-testid={`top-nav-dropdown-${group.id}`}
                    className={`absolute top-full mt-1.5 w-80 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)] shadow-xl z-50 p-1.5 space-y-0.5 iw-slide-up ${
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

        {/* Right summary indicator for active workspace on desktop */}
        <div className="hidden xl:flex items-center gap-2 text-[12px] text-[var(--iw-text-secondary)] whitespace-nowrap shrink-0">
          <span className="text-[var(--iw-text-muted)]">{breadcrumb.groupTitle}</span>
          <ChevronRight className="w-3.5 h-3.5 text-[var(--iw-text-muted)]" aria-hidden="true" />
          <span className="font-semibold text-[var(--iw-primary-deep)]">
            {breadcrumb.itemLabel}
          </span>
        </div>
      </nav>
    </header>
  );
}
