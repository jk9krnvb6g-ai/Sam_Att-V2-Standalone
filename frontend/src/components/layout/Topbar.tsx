/**
 * ============================================================================
 * Intelligent Workspace Topbar (64px) — Master Hotfix #02
 * ไฟล์: frontend/src/components/layout/Topbar.tsx
 * ============================================================================
 * องค์ประกอบ:
 * - Breadcrumb / ตำแหน่งหน้าจอปัจจุบัน
 * - ปุ่ม Global Search (Ctrl+K)
 * - ป้ายโหมดการทำงาน (DEMO / PRODUCTION)
 * - ทางลัด System Health (เฉพาะ ADMIN)
 * - ทางลัด Automation Center (ADMIN / RESPONSIBLE_STAFF)
 * - Notification Center Popover
 * - ปุ่มลดการเคลื่อนไหว (Smart Motion Toggle)
 * - ปุ่มสลับโหมดสว่าง/มืด (Light / Dark)
 * - เมนูโปรไฟล์และบทบาทผู้ใช้
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Compass,
  Cpu,
  HeartHandshake,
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
import { NotificationCenterPopover } from './NotificationCenterPopover.tsx';
import { type NavViewKey } from './Sidebar.tsx';

export interface TopbarProps {
  user: AuthUser;
  activeView: NavViewKey;
  breadcrumb: { groupTitle: string; itemLabel: string; subLabel?: string };
  dataMode: 'REAL' | 'DEMO';
  systemHealthState: 'OK' | 'DEGRADED' | 'UNKNOWN';
  theme: 'light' | 'dark';
  motionReduced: boolean;
  onToggleTheme: () => void;
  onToggleMotionReduced: () => void;
  onOpenMobileMenu: () => void;
  onOpenGlobalSearch: () => void;
  onSelectView: (view: NavViewKey) => void;
  onRequestLogout: () => void;
}

export function Topbar({
  user,
  activeView,
  breadcrumb,
  dataMode,
  systemHealthState,
  theme,
  motionReduced,
  onToggleTheme,
  onToggleMotionReduced,
  onOpenMobileMenu,
  onOpenGlobalSearch,
  onSelectView,
  onRequestLogout,
}: TopbarProps) {
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const isStaffOrAdmin = user.role === 'ADMIN' || user.role === 'RESPONSIBLE_STAFF';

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

  return (
    <header
      data-testid="iw-topbar"
      className="bg-[var(--iw-surface)] border-b border-[var(--iw-border)] px-4 sm:px-6 h-[64px] flex items-center justify-between gap-3 sticky top-0 z-30 shrink-0"
    >
      {/* Left: Mobile Trigger + Brand (Mobile) / Breadcrumb (Desktop) */}
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          className="lg:hidden p-2 text-[var(--iw-text)] hover:bg-[var(--iw-primary-soft)] rounded-lg shrink-0 cursor-pointer"
          aria-label="เปิดเมนูนำทาง"
        >
          <Menu className="w-5 h-5" />
        </button>

        <a href="/Sam_Att/" className="lg:hidden flex items-center gap-2 shrink-0">
          <div className="w-8 h-8 rounded-lg bg-[var(--iw-primary)] text-white flex items-center justify-center shrink-0">
            <HeartHandshake className="w-4 h-4" />
          </div>
          <span className="text-[14.5px] font-bold tracking-tight text-[var(--iw-text)] whitespace-nowrap">
            โรงพยาบาลสามชุก
          </span>
        </a>

        <nav
          aria-label="ตำแหน่งหน้าจอปัจจุบัน"
          className="hidden lg:flex items-center gap-1.5 text-[13.5px] text-[var(--iw-text-secondary)] min-w-0 truncate"
        >
          <span className="truncate">{breadcrumb.groupTitle}</span>
          <ChevronRight
            className="w-3.5 h-3.5 text-[var(--iw-text-muted)] shrink-0"
            aria-hidden="true"
          />
          <span className="font-semibold text-[var(--iw-primary-deep)] truncate">
            {breadcrumb.itemLabel}
          </span>
        </nav>
      </div>

      {/* Right: Search + Environment Mode + Health + Automation + Notifications + Motion + Theme + Profile */}
      <div className="flex items-center gap-2 shrink-0">
        {/* Global Search */}
        <button
          type="button"
          onClick={onOpenGlobalSearch}
          data-testid="topbar-global-search-btn"
          className="h-9 px-2.5 sm:px-3 rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface-subtle)] text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)] hover:border-[var(--iw-primary)]/50 inline-flex items-center gap-2 text-[12.5px] transition-colors cursor-pointer"
          title="ค้นหาเมนูและเครื่องมือ (Ctrl+K)"
          aria-label="ค้นหาเมนูและเครื่องมือ"
        >
          <Search className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden xl:inline">ค้นหาเมนูและข้อมูล...</span>
          <kbd className="hidden xl:inline px-1.5 py-0.5 text-[10.5px] font-mono rounded bg-[var(--iw-surface)] border border-[var(--iw-border)]">
            Ctrl+K
          </kbd>
        </button>

        {/* Environment Indicator (DEMO vs PRODUCTION) */}
        <span
          data-testid="topbar-env-badge"
          className={`hidden sm:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border text-[11.5px] font-bold tracking-wide uppercase ${
            dataMode === 'DEMO'
              ? 'bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)] border-[var(--iw-warning)]/30'
              : 'bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)] border-[var(--iw-success)]/25'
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
            onClick={() => onSelectView('systemHealth')}
            data-testid="topbar-health-btn"
            className={`hidden md:inline-flex items-center gap-1.5 h-9 px-2.5 rounded-lg border text-[12px] font-semibold transition-colors cursor-pointer ${
              systemHealthState === 'OK'
                ? 'bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)] border-[var(--iw-success)]/25'
                : systemHealthState === 'DEGRADED'
                  ? 'bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)] border-[var(--iw-danger)]/25'
                  : 'bg-[var(--iw-surface-subtle)] text-[var(--iw-text-secondary)] border-[var(--iw-border)]'
            }`}
            title="เปิดศูนย์ตรวจสอบสุขภาพระบบ"
          >
            <Activity className="w-3.5 h-3.5 shrink-0" />
            <span>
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
            className={`h-9 px-2.5 rounded-lg border text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              activeView === 'automation'
                ? 'bg-[var(--iw-primary)] text-white border-[var(--iw-primary)]'
                : 'bg-[var(--iw-surface)] text-[var(--iw-text)] border-[var(--iw-border)] hover:bg-[var(--iw-primary-soft)] hover:text-[var(--iw-primary-deep)]'
            }`}
            title="ศูนย์ควบคุมระบบอัตโนมัติ (Automation Center)"
          >
            <Cpu className="w-4 h-4 shrink-0" />
            <span className="hidden xl:inline">ระบบอัตโนมัติ</span>
          </button>
        )}

        {/* Notification Center */}
        <NotificationCenterPopover onNavigate={onSelectView} />

        {/* Smart Motion Reduce Toggle */}
        <button
          type="button"
          onClick={onToggleMotionReduced}
          data-testid="topbar-motion-toggle"
          aria-pressed={motionReduced}
          className={`hidden sm:inline-flex h-9 w-9 rounded-lg border items-center justify-center transition-colors cursor-pointer ${
            motionReduced
              ? 'border-[var(--iw-primary)] bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
              : 'border-[var(--iw-border)] bg-[var(--iw-surface)] text-[var(--iw-text-secondary)] hover:text-[var(--iw-primary-deep)] hover:bg-[var(--iw-primary-soft)]'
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
          className="h-9 w-9 rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface)] text-[var(--iw-text-secondary)] hover:text-[var(--iw-primary-deep)] hover:bg-[var(--iw-primary-soft)] inline-flex items-center justify-center transition-colors cursor-pointer"
          aria-label={theme === 'dark' ? 'เปลี่ยนเป็นโหมดสว่าง' : 'เปลี่ยนเป็นโหมดมืด'}
          title={
            theme === 'dark' ? 'เปลี่ยนเป็นโหมดสว่าง (Light Mode)' : 'เปลี่ยนเป็นโหมดมืด (Dark Mode)'
          }
        >
          {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>

        {/* User Profile & Role Dropdown */}
        <div className="relative" ref={profileMenuRef}>
          <button
            type="button"
            onClick={() => setProfileMenuOpen((o) => !o)}
            className="h-9 pl-2.5 pr-2 rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface)] hover:bg-[var(--iw-surface-hover)] inline-flex items-center gap-2 transition-colors cursor-pointer"
            aria-expanded={profileMenuOpen}
            aria-label="เมนูบัญชีผู้ใช้"
          >
            <div className="w-6 h-6 rounded-md bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] flex items-center justify-center shrink-0">
              <UserIcon className="w-3.5 h-3.5" />
            </div>
            <div className="hidden md:flex items-center gap-2 text-[13px] whitespace-nowrap">
              <span className="font-semibold text-[var(--iw-text)] max-w-[150px] truncate">
                {user.displayName}
              </span>
              <span aria-hidden="true" className="text-[var(--iw-border)]">
                ·
              </span>
              <RoleLabel role={user.role} />
            </div>
            <ChevronDown className="w-3.5 h-3.5 text-[var(--iw-text-secondary)] shrink-0" />
          </button>

          {profileMenuOpen && (
            <div className="absolute right-0 mt-2 w-68 rounded-xl bg-[var(--iw-surface)] border border-[var(--iw-border)] shadow-xl z-50 overflow-hidden iw-slide-up">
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
                    onSelectView('workflowGuide');
                    setProfileMenuOpen(false);
                  }}
                  className="w-full px-3 py-2 rounded-lg text-left text-[13px] text-[var(--iw-text)] hover:bg-[var(--iw-surface-hover)] flex items-center gap-2.5 cursor-pointer"
                >
                  <Compass className="w-4 h-4 text-[var(--iw-primary)]" />
                  <span>ขั้นตอนการทำงานและคู่มือ</span>
                </button>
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
    </header>
  );
}
